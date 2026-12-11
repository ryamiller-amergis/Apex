import pg from 'pg';
import type { PlaybookGraph } from '../../src/shared/types/playbook';
import { createScratchDatabase, type ScratchDatabase } from './support/scratch-db';

jest.mock('../../src/server/utils/superAdminUser', () => ({ isSuperAdminUserId: async () => true }));
jest.mock('../../src/server/services/telemetry', () => ({ trackEvent: jest.fn(), trackAgentError: jest.fn() }));
jest.mock('../../src/server/services/skillSignalService', () => ({ emitSkillSignalLater: jest.fn() }));
jest.mock('../../src/server/services/playbookRunNotifyService', () => ({ notifyPlaybookRunChanged: async () => undefined }));

let scratch: ScratchDatabase;
let client: pg.Client;
let pool: pg.Pool;
let advance: typeof import('../../src/server/services/playbookAdvanceService');
let runtime: typeof import('../../src/server/services/playbookEngine/runtime');
let rows: typeof import('../../src/server/services/playbookSteps/stepRuns');
let receipts: typeof import('../../src/server/services/githubIssueReceipts');
let actions: typeof import('../../src/server/services/playbookRunActionService');
let version: string;
const user = 'issue-replay-user';
const project = 'Issue replay';
const proposal = JSON.stringify({ title: 'Release checklist', body: 'Approved issue.' });
const graph: PlaybookGraph = {
  nodes: [
    { id: 'approve', stepType: 'approval-gate', config: { subject: 'Publish?' } },
    { id: 'publish', stepType: 'connector', config: { integration: 'github', operation: 'create-issue-set', parameters: { proposal } } },
    { id: 'report', stepType: 'connector', config: { integration: 'teams', operation: 'send-message',
      parameters: { body: '${steps.publish.issueUrl}' } } },
  ],
  edges: [{ from: 'approve', to: 'publish' }, { from: 'publish', to: 'report' }],
};
const json = (body: unknown) => Response.json(body);
const originalFetch = global.fetch;
const savedToken = process.env.GITHUB_TOKEN;
const fetchMock = jest.fn();
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

beforeAll(async () => {
  scratch = await createScratchDatabase('issuereplay');
  process.env.DATABASE_URL = scratch.connectionString;
  process.env.GITHUB_TOKEN = 'fake-token-no-network';
  global.fetch = fetchMock;
  client = new pg.Client({ connectionString: scratch.connectionString });
  await client.connect();
  /* eslint-disable @typescript-eslint/no-require-imports -- bind the pool only after creating the disposable DB */
  pool = require('../../src/server/db').default;
  advance = require('../../src/server/services/playbookAdvanceService');
  runtime = require('../../src/server/services/playbookEngine/runtime');
  rows = require('../../src/server/services/playbookSteps/stepRuns');
  receipts = require('../../src/server/services/githubIssueReceipts');
  actions = require('../../src/server/services/playbookRunActionService');
  /* eslint-enable @typescript-eslint/no-require-imports */
  await client.query('INSERT INTO app_users (oid,display_name) VALUES ($1,$1)', [user]);
  await client.query(`INSERT INTO project_skill_settings(project,skill_provider,skill_repo,skill_branch,friendly_name,is_default)
    VALUES ($1,'github','acme/Apex','main','Issue target',true)`, [project]);
  const definition = (await client.query(`INSERT INTO playbook_definitions(project,name,created_by)
    VALUES ($1,'Issue replay',$2) RETURNING id`, [project, user])).rows[0].id;
  version = (await client.query(`INSERT INTO playbook_definition_versions
    (definition_id,version_number,graph,status,published_by,published_at)
    VALUES ($1,1,$2,'published',$3,now()) RETURNING id`, [definition, graph, user])).rows[0].id;
}, 600_000);

afterAll(async () => {
  global.fetch = originalFetch;
  if (savedToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = savedToken;
  await runtime?.closeEngineStore();
  await pool?.end();
  await client?.end();
  await scratch?.drop();
});
beforeEach(() => fetchMock.mockReset());

async function step(runId: string, id = 'publish') {
  return (await client.query(`SELECT id,status,output_inline,github_issue_receipts FROM playbook_step_runs
    WHERE run_id=$1 AND step_id=$2`, [runId, id])).rows[0];
}
async function approvedRun() {
  const runId = (await client.query(`INSERT INTO playbook_runs(project,definition_version_id,initiator_user_id)
    VALUES ($1,$2,$3) RETURNING id`, [project, version, user])).rows[0].id;
  const start = await advance.beginRun({ runId, project, initiatorUserId: user, definitionVersionId: version, graph });
  if (start.error) throw start.error;
  expect(start.endedAs).toBe('suspended');
  await rows.resumeStepRun({ stepRunId: (await step(runId, 'approve')).id, output: { decision: 'approved' } });
  return runId as string;
}
async function expireOwner(id: string) {
  // Simulate a dead publisher without waiting for wall time. The parked engine snapshot stays real.
  await client.query(`UPDATE playbook_step_runs SET expires_at=now()-interval '1 second' WHERE id=$1`, [id]);
}

it('skips a live owner, then reconciles its accepted POST once and ignores its late completion', async () => {
  const runId = await approvedRun();
  const interrupted = deferred<void>();
  const late = deferred<void>();
  const park = rows.failStepRunForHuman;
  const intercept = jest.spyOn(rows, 'failStepRunForHuman').mockImplementationOnce(async input => {
    interrupted.resolve();
    await late.promise;
    return park(input);
  });
  let body: string;
  fetchMock.mockImplementationOnce(async (_url, init) => {
    body = JSON.parse(init.body).body;
    throw new Error('GitHub accepted the POST; response socket closed');
  });
  const first = advance.advanceRun(runId, 'approve');
  await interrupted.promise;
  try {
    const active = await step(runId);
    expect(await advance.advanceRun(runId)).toEqual({ advanced: false, reason: 'step-open' });
    expect(await runtime.resumeRunOnEngine(graph, { runId, project, initiatorUserId: user }, 'publish'))
      .toMatchObject({ endedAs: 'suspended' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await step(runId)).status).toBe('running');
    await expireOwner(active.id);
    fetchMock.mockResolvedValueOnce(json([{ body: body!, number: 41 }]));
    await Promise.all([advance.advanceRun(runId), advance.advanceRun(runId)]);
    const result = await step(runId);
    expect(result.id).toBe(active.id);
    expect(result.status).toBe('completed');
    expect(result.output_inline.issueNumber).toBe(41);
    expect((await step(runId, 'report')).output_inline.parameters.body).toBe('https://github.com/acme/Apex/issues/41');
    late.resolve();
    await first;
    expect((await step(runId)).output_inline).toEqual(result.output_inline);
    expect(fetchMock.mock.calls.map(([, options]) => options.method)).toEqual(['POST', 'GET']);
  } finally { intercept.mockRestore(); late.resolve(); await first; }
}, 60_000);

it('parks a crash after reserve but before POST, then a human can adopt the verified issue on the same step', async () => {
  const runId = await approvedRun();
  const reserved = deferred<void>();
  const dead = deferred<void>();
  const change = receipts.changeIssueReceipts;
  const intercept = jest.spyOn(receipts, 'changeIssueReceipts').mockImplementationOnce(async (...args) => {
    const result = await change(...args);
    reserved.resolve();
    await dead.promise;
    return result;
  });
  const first = advance.advanceRun(runId, 'approve');
  await reserved.promise;
  try {
    const active = await step(runId);
    const { marker, since } = active.github_issue_receipts.items['0'];
    expect(fetchMock).not.toHaveBeenCalled();
    await expireOwner(active.id);
    fetchMock.mockResolvedValueOnce(json([]));
    await advance.advanceStalledRuns();
    const parked = await step(runId);
    expect(parked.status).toBe('failed_retryable');
    expect(parked.output_inline.error).toContain(marker);
    expect(parked.output_inline.error).toContain('If you confirm no issue was created');
    await advance.advanceStalledRuns();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(json([{ body: `Approved issue.\n<!-- apex-issue-set:${marker} -->`, number: 55 }]));
    await actions.retryPlaybookStep({ runId, project, stepRunId: active.id, actorUserId: user });
    await advance.advanceStalledRuns();
    expect((await step(runId, 'report')).output_inline.parameters.body).toBe('https://github.com/acme/Apex/issues/55');
    expect((await client.query('SELECT status FROM playbook_runs WHERE id=$1', [runId])).rows[0].status).toBe('completed');
    expect(fetchMock.mock.calls.map(([url, opts]) => [url.searchParams.get('since'), opts.method]))
      .toEqual([[since, 'GET'], [since, 'GET']]);
    dead.resolve();
    await first;
    expect(fetchMock).toHaveBeenCalledTimes(2); // The stale owner cannot send even its previously reserved POST.
  } finally { intercept.mockRestore(); dead.resolve(); await first; }
}, 60_000);

it('does not retry or park an unrelated abandoned connector', async () => {
  const runId = await approvedRun();
  await rows.beginStepRun({ runId, stepId: 'report', stepType: 'connector', inputInline: graph.nodes[2].config });
  expect(await advance.advanceRun(runId)).toEqual({ advanced: false, reason: 'step-open' });
  expect((await step(runId, 'report')).status).toBe('running');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('parks a running legacy row without an engine checkpoint instead of sweeping it repeatedly', async () => {
  const runId = await approvedRun();
  await rows.beginStepRun({ runId, stepId: 'publish', stepType: 'connector', inputInline: graph.nodes[1].config });
  expect(await advance.advanceRun(runId)).toMatchObject({ endedAs: 'suspended' });
  const parked = await step(runId);
  expect(parked.status).toBe('failed_retryable');
  expect(parked.output_inline.error).toContain('no saved workflow checkpoint');
  expect(await advance.advanceRun(runId)).toEqual({ advanced: false, reason: 'step-not-completed' });
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each(['before begin', 'after completion'])('continues from the durable engine checkpoint %s', async boundary => {
  const runId = await approvedRun();
  const stopped = deferred<void>();
  const release = deferred<void>();
  const begin = rows.beginStepRun;
  const complete = rows.completeStepRun;
  const pause = async () => { stopped.resolve(); await release.promise; };
  const intercept = boundary === 'before begin'
    ? jest.spyOn(rows, 'beginStepRun').mockImplementationOnce(async input => { await pause(); return begin(input); })
    : jest.spyOn(rows, 'completeStepRun').mockImplementationOnce(async input => { await complete(input); await pause(); });
  fetchMock.mockResolvedValueOnce(json({ number: 73 }));
  const first = advance.advanceRun(runId, 'approve');
  await stopped.promise;
  try {
    if (boundary === 'after completion') {
      const saved = await step(runId);
      expect(saved.status).toBe('completed');
      await expireOwner(saved.id);
    } else {
      expect(await step(runId)).toBeUndefined();
    }
    expect(await advance.advanceRun(runId)).toMatchObject({ endedAs: 'completed' });
    expect((await step(runId, 'report')).output_inline.parameters.body).toBe('https://github.com/acme/Apex/issues/73');
    release.resolve();
    await first;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally { intercept.mockRestore(); release.resolve(); await first; }
}, 60_000);
