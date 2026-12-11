import { randomUUID } from 'node:crypto';
import express from 'express';
import pg from 'pg';
import request from 'supertest';
import { getSuperAdminEmails } from '../../src/server/utils/superAdmin';
import { createScratchDatabase, type ScratchDatabase } from './support/scratch-db';

// Keep the real queue, step adapters, output bindings, notifications, and workflow checkpoints.
// The test supplies worker replies and terminal events; it does not start a Cursor worker.
const replies = new Map<string, string>();
jest.mock('../../src/server/services/chatAgentService', () => ({
  createThread: async () => ({ id: randomUUID(), workspaceDir: 'mock-cursor-workspace' }),
  getThread: async (id: string) => ({ messages: [{ role: 'agent', text: replies.get(id) ?? '' }] }),
  hydrateThread: async () => undefined,
  isOutputWorkspaceReadable: () => true,
  readOutputValidationScorecard: () => null,
  readOutputValidationScorecardMd: () => null,
}));
jest.mock('../../src/server/services/admissionGovernorService', () => ({ runAdmissionCycle: jest.fn() }));
jest.mock('../../src/server/services/cursorCloudAgentClient', () => ({
  launchCloudAgent: jest.fn(),
  getCloudAgentRun: jest.fn(),
}));
jest.mock('../../src/server/services/skillCatalogGitHub', () => ({ getPullRequestStatus: async () => 'open' }));
jest.mock('../../src/server/services/teamsBotService', () => ({ sendTeamsNotification: jest.fn() }));
jest.mock('../../src/server/services/telemetry', () => ({ trackEvent: jest.fn(), trackAgentError: jest.fn() }));

const project = 'Requirement workflow';
const user = 'requirement-test-user';
const repo = 'example/requirement';
const issue = { title: 'Export filtered releases', body: 'Export only releases matching the selected filters.' };
const child = { title: 'Handle empty exports', body: 'Include the header even when there are no matches.' };
const specFile = { path: 'spec/SPEC-export-releases.md', markdown: '# Specification\nPreserve the selected release filters.' };
const planFiles = [
  { path: 'tasks/export-plan.md', markdown: '# Plan\nPass the selected filters to the export query.' },
  { path: 'tasks/export-todo.md', markdown: '# Tasks\n- [ ] Verify the filtered query.' },
];
const spec = JSON.stringify({ files: [specFile] });
const plan = JSON.stringify({ files: planFiles });
const qa = 'QA plan: use Playwright to check matching releases and an empty export.';
const marked = (payload: string) => `\`\`\`json\n${payload}\n\`\`\`\nREADY FOR APPROVAL`;
const issueUrl = (number: number) => `https://github.com/${repo}/issues/${number}`;
const prUrl = `https://github.com/${repo}/pull/503`;
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const diff = 'diff --git a/export.ts b/export.ts\n+exportFilteredReleases();';
const review = `Reviewed ${prUrl} at ${headSha}. Playwright reported passed; CI is still running.`;
const fileLinks = [specFile, ...planFiles].map(file => `https://github.com/${repo}/blob/${headSha}/${file.path}`);
const prBody = `Playwright: passed\n${fileLinks.map(link => `[Approved document](${link})`).join('\n')}`;

let scratch: ScratchDatabase;
let client: pg.Client;
let pool: pg.Pool;
let engine: typeof import('../../src/server/services/playbookEngine/runtime');
let events: typeof import('../../src/server/services/playbookTerminalEventService');
let advance: typeof import('../../src/server/services/playbookAdvanceService');
let stepRuns: typeof import('../../src/server/services/playbookSteps/stepRuns');
let cloud: typeof import('../../src/server/services/cloudAgentService');
let cursor: jest.Mocked<typeof import('../../src/server/services/cursorCloudAgentClient')>;
let definitionId: string;
const app = express();
const github = jest.fn<Promise<Response>, Parameters<typeof fetch>>();
const oldFetch = global.fetch;
const oldToken = process.env.GITHUB_TOKEN;
const oldDatabaseUrl = process.env.DATABASE_URL;

async function post(path: string, body: Record<string, unknown>, status: number) {
  const response = await request(app).post(path).send({ project, ...body });
  if (response.status !== status) throw new Error(`POST ${path}: ${response.status} ${response.text}`);
  return response.body;
}

beforeAll(async () => {
  scratch = await createScratchDatabase('reqtopr');
  process.env.DATABASE_URL = scratch.connectionString;
  process.env.GITHUB_TOKEN = 'fake-test-token';
  global.fetch = github;
  client = new pg.Client({ connectionString: scratch.connectionString });
  await client.connect();
  // Load the app after selecting the disposable database; Drizzle binds its pool on import.
  /* eslint-disable @typescript-eslint/no-require-imports */
  pool = require('../../src/server/db').default;
  engine = require('../../src/server/services/playbookEngine/runtime');
  events = require('../../src/server/services/playbookTerminalEventService');
  advance = require('../../src/server/services/playbookAdvanceService');
  stepRuns = require('../../src/server/services/playbookSteps/stepRuns');
  cloud = require('../../src/server/services/cloudAgentService');
  cursor = require('../../src/server/services/cursorCloudAgentClient');
  const router = require('../../src/server/routes/playbooks').default;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const email = getSuperAdminEmails()[0];
  app.use(express.json(), (req, _res, next) => {
    req.user = { profile: { oid: user, upn: email } };
    next();
  }, router);
  await client.query('INSERT INTO app_users (oid,display_name,email) VALUES ($1,$1,$2)', [user, email]);
  await client.query(`INSERT INTO project_menu_settings (project,enabled_views) VALUES ($1,'["playbooks"]')`, [project]);
  // Installing an editable draft does not launch a cloud agent or require a delivery repository.
  await client.query(`UPDATE feature_flags SET enabled=false WHERE key='my-work-cloud-agent'`);
  const installed = await post('/templates/agent-skills-to-pr/install', {}, 201);
  expect(installed.definition.templateVersion).toBe(5);
  definitionId = installed.definition.id;
  const settings = await client.query(`INSERT INTO project_skill_settings
    (project,skill_provider,skill_repo,skill_branch,friendly_name,is_default)
    VALUES ($1,'github',$2,'main','Issue target',true) RETURNING id`, [project, repo]);
  await client.query(`INSERT INTO project_cloud_agent_delivery (settings_id,target_branch) VALUES ($1,'main')`,
    [settings.rows[0].id]);
  await client.query(`UPDATE feature_flags SET enabled=(key='my-work-cloud-agent')
    WHERE key IN ('my-work-cloud-agent','ai-runs-v2-transport')`);
  await client.query(`INSERT INTO feature_flag_rules(flag_id,type,value)
    SELECT id,'project',$1 FROM feature_flags WHERE key='my-work-cloud-agent'`, [project]);

  await post(`/definitions/${definitionId}/publish`, { expectedDraftUpdatedAt: installed.draft.updatedAt }, 201);
}, 600_000);

beforeEach(() => {
  replies.clear();
  github.mockReset().mockRejectedValue(new Error('Unexpected HTTP request; no live calls are allowed.'));
  cursor.launchCloudAgent.mockReset();
  cursor.getCloudAgentRun.mockReset();
});

afterAll(async () => {
  await engine?.closeEngineStore();
  await pool?.end();
  await client?.end();
  await scratch?.drop();
  global.fetch = oldFetch;
  if (oldToken === undefined) delete process.env.GITHUB_TOKEN;
  else process.env.GITHUB_TOKEN = oldToken;
  if (oldDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = oldDatabaseUrl;
});

async function step(runId: string, id: string) {
  const { rows } = await client.query(`SELECT s.*, a.thread_id FROM playbook_step_runs s
    LEFT JOIN agent_runs a ON a.id=s.agent_run_id WHERE s.run_id=$1 AND s.step_id=$2`, [runId, id]);
  if (!rows[0]) throw new Error(`Workflow did not reach ${id} in ${runId}`);
  return rows[0];
}

async function finishTurn(runId: string, id: string, reply?: string) {
  const row = await step(runId, id);
  expect(row.status).toBe('suspended');
  if (reply !== undefined) {
    replies.set(row.thread_id, reply);
    // The test worker completes its queued turn. Cloud delivery instead uses real reconciliation.
    await client.query(`UPDATE agent_runs SET status='completed' WHERE id=$1`, [row.agent_run_id]);
  }
  return events.handleTerminalAgentRunEvent({
    runId: row.agent_run_id, threadId: row.thread_id, eventId: randomUUID(), sourceInstance: 'test-worker',
    timestamp: new Date().toISOString(), sequence: 1, type: 'done', phase: 'completion',
    status: 'completed', event: { type: 'done' },
  });
}

async function readyForDecision(related: boolean) {
  // No run input, work item, or issue number: the requirement comes from the user's chat turn.
  const { runId } = await post('/runs', { definitionId }, 201);
  const intake = await step(runId, 'intake');
  expect(intake.output_inline).toMatchObject({ assigneeUserId: user, handoffToGate: 'approve' });
  const proposal = { ...issue, children: related ? [child] : [] };
  const markedProposal = `Proposed release export:\n\`\`\`json\n${JSON.stringify(proposal)}\n\`\`\`\nREADY FOR APPROVAL`;
  // Even a well-formed proposal on the seeded opening turn is not the person's requirement.
  await finishTurn(runId, 'intake', related ? markedProposal : 'Which change would you like to make?');
  expect((await step(runId, 'intake')).status).toBe('suspended');
  await post(`/runs/${runId}/steps/${intake.id}/interactive-turn`, { message: issue.body }, 202);
  if (related) {
    await finishTurn(runId, 'intake', '```json\n{"title":"Missing the issue body"}\n```\nREADY FOR APPROVAL');
    expect((await step(runId, 'intake')).output_inline.proposalReason).toMatch(/body/);
    await post(`/runs/${runId}/steps/${intake.id}/interactive-turn`, { message: 'Include the acceptance criteria.' }, 202);
  }
  await finishTurn(runId, 'intake', markedProposal);
  expect(JSON.parse((await step(runId, 'intake')).output_inline.output)).toEqual(proposal);
  const gate = await step(runId, 'approve');
  expect(gate.status).toBe('suspended');
  await advance.advanceStalledRuns();
  expect(github).not.toHaveBeenCalled();
  expect(cursor.launchCloudAgent).not.toHaveBeenCalled();
  expect((await client.query('SELECT step_id FROM playbook_step_runs WHERE run_id=$1 ORDER BY created_at', [runId]))
    .rows.map(s => s.step_id)).toEqual(['intake', 'approve']);
  return { runId, decide: (decision: string) => post(`/runs/${runId}/steps/${gate.id}/decision`, { decision }, 200) };
}

async function readyForDocumentDecision(runId: string, stepId: 'spec' | 'plan') {
  await finishTurn(runId, stepId, marked(stepId === 'spec' ? spec : plan));
  const task = await step(runId, stepId);
  expect(task.status).toBe('suspended');
  expect(task.output_inline).toMatchObject({
    assigneeUserId: user, proposalOk: true, proposalReportMd: expect.stringContaining(stepId === 'spec' ? specFile.path : planFiles[0].path),
  });
  return (decision: string, feedback?: string) =>
    post(`/runs/${runId}/steps/${task.id}/interactive-decision`, { decision, feedback }, 200);
}

function mockPullRequestEvidence() {
  github
    .mockResolvedValueOnce(Response.json({
      number: 503, body: prBody, html_url: prUrl,
      head: { sha: headSha }, base: { sha: baseSha },
    }));
  for (const { markdown } of [specFile, ...planFiles]) {
    github.mockResolvedValueOnce(Response.json({ type: 'file', encoding: 'base64', content: Buffer.from(markdown).toString('base64') }));
  }
  github
    .mockResolvedValueOnce(new Response(diff))
    .mockResolvedValueOnce(Response.json({
      total_count: 1, check_runs: [{ name: 'CI', status: 'in_progress' }],
    }));
}

async function expectNoPlanning(runId: string) {
  expect((await client.query(`SELECT step_id FROM playbook_step_runs
    WHERE run_id=$1 AND step_id IN ('plan','qa','deliver','pr-evidence','pr-review','report')`, [runId])).rows).toEqual([]);
  expect(cursor.launchCloudAgent).not.toHaveBeenCalled();
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function waitForBlockedCheckpointClaims(count: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const { rows } = await client.query<{ blocked: number }>(`SELECT count(*)::int AS blocked
      FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'
        AND query ILIKE '%mastra_workflow_snapshot%FOR UPDATE%'`);
    if (rows[0].blocked >= count) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(`Expected ${count} resume callers to wait for the checkpoint lock.`);
}

it.each([
  { name: 'one issue', numbers: [137] },
  { name: 'a primary and related issue', numbers: [211, 389] },
])('delivers $name with approved files and automated QA in one PR', async ({ numbers }) => {
  const { runId, decide } = await readyForDecision(numbers.length > 1);
  const items = [issue, child].slice(0, numbers.length);
  // These numbers originate only in GitHub's replies, not the proposal or any step output fixture.
  for (const number of numbers) github.mockResolvedValueOnce(Response.json({ number }));
  expect(await decide('approved')).toMatchObject({ outcome: 'recorded' });
  expect(await decide('approved')).toMatchObject({ outcome: 'already-decided' });
  expect(github).toHaveBeenCalledTimes(numbers.length);
  github.mock.calls.forEach(([url, opts], i) => {
    expect(String(url)).toBe(`https://api.github.com/repos/${repo}/issues`);
    expect(opts?.method).toBe('POST');
    expect(JSON.parse(String(opts?.body))).toMatchObject({ title: items[i].title, body: expect.stringContaining(items[i].body) });
  });
  const links = numbers.map(issueUrl);
  const filed = (await step(runId, 'issues')).output_inline;
  expect(filed).toMatchObject({ issueNumber: numbers[0], issueUrl: links[0] });
  for (const link of links) expect(filed.issueLinks).toContain(link);
  expect((await step(runId, 'spec')).input_inline.prompt).toContain(filed.issueLinks);
  const decideSpec = await readyForDocumentDecision(runId, 'spec');
  await advance.advanceStalledRuns();
  await expectNoPlanning(runId);
  expect(await decideSpec('approved')).toMatchObject({ outcome: 'recorded' });
  expect(await decideSpec('approved')).toMatchObject({ outcome: 'already-decided' });
  const planPrompt = (await step(runId, 'plan')).input_inline.prompt;
  expect(planPrompt).toContain(spec);
  expect(planPrompt).toContain(filed.issueLinks);
  const decidePlan = await readyForDocumentDecision(runId, 'plan');
  expect(cursor.launchCloudAgent).not.toHaveBeenCalled();
  await decidePlan('approved');
  const qaPrompt = (await step(runId, 'qa')).input_inline.prompt;
  for (const text of [spec, plan, filed.issueLinks]) expect(qaPrompt).toContain(text);
  expect(cursor.launchCloudAgent).not.toHaveBeenCalled();

  cursor.launchCloudAgent.mockResolvedValue({ cloudAgentId: `cursor-${runId}`, cursorRunId: `turn-${runId}`, jobName: 'cursor-sdk' });
  const pump = jest.spyOn(cloud, 'pumpCloudAgentQueue'); // Await the fire-and-forget pump without polling.
  try {
    await finishTurn(runId, 'qa', qa);
    expect(pump).toHaveBeenCalled();
    await pump.mock.results[0].value;
  } finally { pump.mockRestore(); }
  expect(cursor.launchCloudAgent).toHaveBeenCalledTimes(1);
  const [delivery] = cursor.launchCloudAgent.mock.calls[0];
  expect(delivery).toMatchObject({ skillRepo: repo, skillBranch: 'main', autoCreatePr: true, workItemTitle: `${repo}#${numbers[0]}` });
  for (const document of [specFile, ...planFiles]) expect(delivery.prompt).toContain(JSON.stringify(document));
  for (const text of [qa, ...links]) expect(delivery.prompt).toContain(text);
  expect(delivery.prompt).toContain('Link the filed issues and approved documents');
  expect(delivery.prompt).toContain('focused Playwright and real-database tests');
  mockPullRequestEvidence();
  cursor.getCloudAgentRun.mockResolvedValue({ status: 'finished', resultText: null, branchName: 'cursor/requirement', prUrl });
  await cloud.reconcileRunningCloudAgentRuns();
  await finishTurn(runId, 'deliver');
  expect((await step(runId, 'deliver')).output_inline.pullRequestUrl).toBe(prUrl);
  const { result } = (await step(runId, 'pr-evidence')).output_inline;
  expect(JSON.parse(result)).toMatchObject({
    headSha, baseSha, diff, body: prBody, diffStatus: 'complete', verifiedDocuments: fileLinks,
    checksSummary: { pending: 1 },
  });
  const reviewStep = await step(runId, 'pr-review');
  expect(reviewStep.status).toBe('suspended');
  for (const text of [spec, qa, prUrl, result]) expect(reviewStep.input_inline.prompt).toContain(text);
  await finishTurn(runId, 'pr-review', review);
  expect((await step(runId, 'pr-review')).output_inline.output).toBe(review);
  const report = await step(runId, 'report');
  const notice = await client.query('SELECT title,body FROM notifications WHERE id=$1 AND user_id=$2', [report.output_inline.notificationId, user]);
  expect(notice.rows[0].title).toContain(`#${numbers[0]}`);
  expect(notice.rows[0].body.match(/https:\/\/github\.com\/[^\s]+\/pull\/\d+/g)).toEqual([prUrl]);
  for (const link of links) expect(notice.rows[0].body).toContain(link);
  const completed = await client.query('SELECT step_id,status FROM playbook_step_runs WHERE run_id=$1 ORDER BY created_at', [runId]);
  expect(completed.rows).toEqual([
    'intake', 'approve', 'decision', 'issues', 'spec', 'plan', 'qa', 'deliver',
    'pr-created', 'pr-evidence', 'pr-review', 'report',
  ]
    .map(step_id => ({ step_id, status: 'completed' })));
  expect((await client.query('SELECT status FROM playbook_runs WHERE id=$1', [runId])).rows[0].status).toBe('completed');
  expect(cursor.launchCloudAgent).toHaveBeenCalledTimes(1);
  expect(github.mock.calls.slice(numbers.length).map(([url, opts]) => [String(url), opts?.method])).toEqual([
    [`https://api.github.com/repos/${repo}/pulls/503`, 'GET'],
    ...[specFile, ...planFiles].map(({ path }) => [`https://api.github.com/repos/${repo}/contents/${path}?ref=${headSha}`, 'GET']),
    [`https://api.github.com/repos/${repo}/compare/${baseSha}...${headSha}`, 'GET'],
    [`https://api.github.com/repos/${repo}/commits/${headSha}/check-runs?per_page=100`, 'GET'],
  ]);
}, 60_000);

it('retries delivery after the service key is configured without filing the issue again', async () => {
  const { runId, decide } = await readyForDecision(false);
  github.mockResolvedValueOnce(Response.json({ number: 137 }));
  await decide('approved');
  await (await readyForDocumentDecision(runId, 'spec'))('approved');
  await (await readyForDocumentDecision(runId, 'plan'))('approved');

  const keyError = 'CURSOR_GITHUB_PLAYBOOK_SERVICE_API_KEY is not set on the server.';
  cursor.launchCloudAgent.mockRejectedValueOnce(new Error(keyError));
  const pump = jest.spyOn(cloud, 'pumpCloudAgentQueue');
  try {
    await finishTurn(runId, 'qa', qa);
    await pump.mock.results[0].value;
    const delivery = await step(runId, 'deliver');
    const { rows } = await client.query('SELECT status, last_error FROM agent_runs WHERE id=$1', [delivery.agent_run_id]);
    expect(rows[0]).toEqual({ status: 'failed', last_error: keyError });
    await events.handleTerminalAgentRunEvent({
      runId: delivery.agent_run_id, threadId: delivery.thread_id, eventId: randomUUID(), sourceInstance: 'test-worker',
      timestamp: new Date().toISOString(), sequence: 1, type: 'error', phase: 'completion',
      status: 'failed', event: { type: 'error', error: keyError },
    });
    expect((await step(runId, 'deliver')).status).toBe('failed_retryable');

    cursor.launchCloudAgent.mockResolvedValueOnce({
      cloudAgentId: `cursor-${runId}`, cursorRunId: `turn-${runId}`, jobName: 'cursor-sdk',
    });
    await post(`/runs/${runId}/steps/${delivery.id}/retry`, {}, 200);
    await pump.mock.results[1].value;
    expect(cursor.launchCloudAgent).toHaveBeenCalledTimes(2);
    const [first, retried] = cursor.launchCloudAgent.mock.calls;
    expect(retried[0]).toMatchObject({
      cursorCredential: 'github-playbook-service', prompt: first[0].prompt,
    });
    for (const document of [specFile, ...planFiles]) expect(retried[0].prompt).toContain(JSON.stringify(document));
    for (const text of [qa, issueUrl(137)]) expect(retried[0].prompt).toContain(text);
    expect((await step(runId, 'deliver')).agent_run_id).not.toBe(delivery.agent_run_id);
    expect(github).toHaveBeenCalledTimes(1);
  } finally {
    pump.mockRestore();
  }

  mockPullRequestEvidence();
  cursor.getCloudAgentRun.mockResolvedValue({ status: 'finished', resultText: null, branchName: 'cursor/retry', prUrl });
  await cloud.reconcileRunningCloudAgentRuns();
  await finishTurn(runId, 'deliver');
  expect((await step(runId, 'deliver')).output_inline.pullRequestUrl).toBe(prUrl);
  await finishTurn(runId, 'pr-review', review);
}, 60_000);

it('skips an overlapping plan resume and recovers delivery from the saved QA plan once', async () => {
  const { runId, decide } = await readyForDecision(false);
  github.mockResolvedValueOnce(Response.json({ number: 137 }));
  await decide('approved');
  await (await readyForDocumentDecision(runId, 'spec'))('approved');
  const decidePlan = await readyForDocumentDecision(runId, 'plan');

  // Hold the winner before it creates the QA row, so the loser cannot rely on that row.
  const checkpointLock = await pool.connect();
  const enteringQA = deferred();
  const releaseQA = deferred();
  const begin = stepRuns.beginStepRun;
  const intercept = jest.spyOn(stepRuns, 'beginStepRun').mockImplementation(async input => {
    if (input.runId === runId && input.stepId === 'qa') {
      enteringQA.resolve();
      await releaseQA.promise;
    }
    return begin(input);
  });
  let planApproval: ReturnType<typeof decidePlan> | undefined;
  let sweep: ReturnType<typeof advance.advanceStalledRuns> | undefined;
  try {
    // Both callers must read the same suspension and reach the engine's PostgreSQL claim.
    await checkpointLock.query('BEGIN');
    try {
      const { rowCount } = await checkpointLock.query(`SELECT 1 FROM playbook_engine.mastra_workflow_snapshot
        WHERE workflow_name=$1 AND run_id=$2 FOR UPDATE`, [`apex-playbook-${runId}`, runId]);
      expect(rowCount).toBe(1);
      planApproval = decidePlan('approved');
      await waitForBlockedCheckpointClaims(1);
      sweep = advance.advanceStalledRuns();
      await waitForBlockedCheckpointClaims(2);
    } finally {
      await checkpointLock.query('ROLLBACK');
    }

    await Promise.race([
      enteringQA.promise,
      planApproval.then(() => { throw new Error('The plan approval did not reach QA.'); }),
    ]);
    expect(await sweep).toBe(0);
    expect(await advance.advanceStalledRuns()).toBe(0);
    expect((await client.query('SELECT status FROM playbook_runs WHERE id=$1', [runId])).rows[0].status).toBe('running');
  } finally {
    checkpointLock.release();
    releaseQA.resolve();
    intercept.mockRestore();
    await Promise.all([planApproval, sweep]);
  }

  // Save the QA output but skip the terminal handler's advance, simulating a restart at that point.
  const qaRow = await step(runId, 'qa');
  expect(qaRow.status).toBe('suspended');
  expect(qaRow.input_inline.prompt).toContain(plan);
  await client.query(`UPDATE agent_runs SET status='completed' WHERE id=$1`, [qaRow.agent_run_id]);
  expect(await stepRuns.resumeStepRun({ stepRunId: qaRow.id, output: { output: qa } })).toBe(true);

  // A stale request for plan must not resume the QA checkpoint inside the same branch.
  expect(await advance.advanceRun(runId, 'plan')).toEqual({ advanced: false, reason: 'resume-deferred' });
  cursor.launchCloudAgent.mockResolvedValue({ cloudAgentId: `cursor-${runId}`, cursorRunId: `turn-${runId}`, jobName: 'cursor-sdk' });
  const pump = jest.spyOn(cloud, 'pumpCloudAgentQueue');
  try {
    expect(await advance.advanceStalledRuns()).toBe(1);
    expect(await advance.advanceStalledRuns()).toBe(0);
    expect(pump).toHaveBeenCalledTimes(1);
    await pump.mock.results[0].value;
  } finally {
    pump.mockRestore();
  }
  const delivery = await step(runId, 'deliver');
  expect(delivery.status).toBe('suspended');
  expect(delivery.input_inline.prompt).toContain(qa);
  expect(cursor.launchCloudAgent).toHaveBeenCalledTimes(1);
  expect(github).toHaveBeenCalledTimes(1);
  // A completed delivery with no PR link cannot supply a diff for review.
  await client.query(`UPDATE agent_runs SET status='completed' WHERE id=$1`, [delivery.agent_run_id]);
  await finishTurn(runId, 'deliver');
  expect((await step(runId, 'no-pr')).status).toBe('completed');
  expect((await client.query(`SELECT step_id FROM playbook_step_runs
    WHERE run_id=$1 AND step_id IN ('pr-evidence','pr-review','report')`, [runId])).rows).toEqual([]);
  expect(github).toHaveBeenCalledTimes(1);
}, 60_000);

it('keeps the existing issues and lets the requester revise the spec before any planning starts', async () => {
  const { runId, decide } = await readyForDecision(false);
  github.mockResolvedValueOnce(Response.json({ number: 619 }));
  await decide('approved');
  const decideSpec = await readyForDocumentDecision(runId, 'spec');
  expect(await decideSpec('rejected', 'Preserve the current sort order.')).toMatchObject({ outcome: 'recorded' });
  const draft = await step(runId, 'spec');
  expect(draft.output_inline).toMatchObject({ proposalOk: false, rejectedRevisions: 1 });
  await post(`/runs/${runId}/steps/${draft.id}/interactive-decision`, { decision: 'approved' }, 400);
  await advance.advanceStalledRuns();
  await expectNoPlanning(runId);
  expect(github).toHaveBeenCalledTimes(1);
  const revised = JSON.stringify({ files: [{ ...specFile, markdown: `${specFile.markdown}\nPreserve the current sort order.` }] });
  await finishTurn(runId, 'spec', marked(revised));
  expect(await decideSpec('approved')).toMatchObject({ outcome: 'recorded' });
  expect((await step(runId, 'plan')).input_inline.prompt).toContain(revised);
}, 60_000);

it('does not file issues or dispatch delivery after a rejection, even on redelivery or a sweep', async () => {
  const { runId, decide } = await readyForDecision(true);
  // A working provider must not receive the rejected proposal. A network failure is not a guard.
  github.mockResolvedValueOnce(Response.json({ number: 601 })).mockResolvedValueOnce(Response.json({ number: 617 }));
  expect(await decide('rejected')).toMatchObject({ outcome: 'recorded' });
  expect(await decide('approved')).toMatchObject({ outcome: 'already-decided' });
  await advance.advanceStalledRuns();
  expect(github).not.toHaveBeenCalled();
  expect(cursor.launchCloudAgent).not.toHaveBeenCalled();
  expect((await step(runId, 'declined')).status).toBe('completed');
  expect((await client.query(`SELECT step_id FROM playbook_step_runs
    WHERE run_id=$1 AND step_id IN ('issues','spec','spec-review','spec-decision','spec-declined','plan','qa','deliver','report')`, [runId])).rows).toEqual([]);
}, 60_000);
