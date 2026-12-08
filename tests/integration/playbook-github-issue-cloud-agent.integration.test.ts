import pg from 'pg';
import { createScratchDatabase, type ScratchDatabase } from './support/scratch-db';
import type { PlaybookStepExecutionContext } from '../../src/server/services/playbookSteps/stepRuns';

const launch = jest.fn();
const observe = jest.fn();
const flag = jest.fn();
const finished = jest.fn();
const ado = jest.fn(() => { throw new Error('Unexpected Azure DevOps call'); });
jest.mock('../../src/server/services/cursorCloudAgentClient', () => ({
  launchCloudAgent: (...args: unknown[]) => launch(...args),
  getCloudAgentRun: (...args: unknown[]) => observe(...args),
}));
jest.mock('../../src/server/services/featureFlagService', () => ({
  isFeatureEnabled: (...args: unknown[]) => flag(...args),
}));
jest.mock('../../src/server/services/azureDevOps', () => ({ AzureDevOpsService: ado }));
jest.mock('../../src/server/services/skillCatalogGitHub', () => ({ getPullRequestStatus: async () => 'open' }));
jest.mock('../../src/server/services/cloudAgentUsageService', () => ({ recordCloudAgentUsage: async () => undefined }));
jest.mock('../../src/server/services/telemetry', () => ({ trackEvent: jest.fn() }));
jest.mock('../../src/server/services/skillSignalService', () => ({ emitSkillSignalLater: jest.fn() }));
jest.mock('../../src/server/services/playbookApexEventService', () => ({
  publishPlaybookApexEvent: (...args: unknown[]) => finished(...args),
}));

let scratch: ScratchDatabase;
let client: pg.Client;
let execute: typeof import('../../src/server/services/playbookSteps/cloudAgentAdapter').executeCloudAgentStep;
let begin: typeof import('../../src/server/services/playbookSteps/stepRuns').beginStepRun;
let cloud: typeof import('../../src/server/services/cloudAgentService');
let output: typeof import('../../src/server/services/playbookSteps/cloudAgentCompletion').cloudAgentCompletionOutput;
let pool: pg.Pool;
let version: string;
let settings: string;
const user = 'github-playbook-runner';

beforeAll(async () => {
  scratch = await createScratchDatabase('issuecloud');
  process.env.DATABASE_URL = scratch.connectionString;
  client = new pg.Client({ connectionString: scratch.connectionString });
  await client.connect();
  // Load App Service's connection pool only after selecting the disposable database.
  /* eslint-disable @typescript-eslint/no-require-imports */
  pool = require('../../src/server/db').default;
  execute = require('../../src/server/services/playbookSteps/cloudAgentAdapter').executeCloudAgentStep;
  begin = require('../../src/server/services/playbookSteps/stepRuns').beginStepRun;
  cloud = require('../../src/server/services/cloudAgentService');
  output = require('../../src/server/services/playbookSteps/cloudAgentCompletion').cloudAgentCompletionOutput;
  /* eslint-enable @typescript-eslint/no-require-imports */
  await client.query('INSERT INTO app_users (oid, display_name) VALUES ($1, $1)', [user]);
  await client.query(`UPDATE project_skill_settings SET is_default=false WHERE project='Apex'`);
  settings = (await client.query(`INSERT INTO project_skill_settings
    (project, skill_provider, skill_repo, skill_branch, friendly_name, is_default)
    VALUES ('Apex','github','acme/Apex','skills','Issue target',true) RETURNING id`)).rows[0].id;
  await client.query(`INSERT INTO project_cloud_agent_delivery(settings_id, target_branch, required_reviewers)
    VALUES ($1,'release','["Release team"]')`, [settings]);
  const definition = (await client.query(`INSERT INTO playbook_definitions(project,name,created_by)
    VALUES ('Apex','GH delivery test',$1) RETURNING id`, [user])).rows[0].id;
  version = (await client.query(`INSERT INTO playbook_definition_versions
    (definition_id,version_number,graph,status,published_by,published_at)
    VALUES ($1,1,'{"nodes":[],"edges":[]}', 'published',$2,now()) RETURNING id`, [definition, user])).rows[0].id;
}, 600_000);

afterAll(async () => {
  await pool?.end();
  await client?.end();
  await scratch?.drop();
});

async function step(): Promise<PlaybookStepExecutionContext> {
  const runId = (await client.query(`INSERT INTO playbook_runs(project,definition_version_id,initiator_user_id,status)
    VALUES ('Apex',$1,$2,'running') RETURNING id`, [version, user])).rows[0].id;
  const stepRunId = (await client.query(`INSERT INTO playbook_step_runs(run_id,step_id,step_type,status)
    VALUES ($1,'fix','cloud-agent','running') RETURNING id`, [runId])).rows[0].id;
  return {
    project: 'Apex', initiatorUserId: user, runId, stepRunId, stepId: 'fix', stepType: 'cloud-agent',
    config: { source: 'github-issue', issueNumber: 23, issueUrl: 'https://github.com/acme/Apex/issues/23', prompt: 'Approved spec.\nApproved plan.', model: 'node-model' },
  };
}

it('commits one session and agent under concurrent replay, then delivers the native PR from the saved job', async () => {
  const context = await step();
  flag.mockResolvedValue(true);
  const pump = cloud.pumpCloudAgentQueue;
  const paused = jest.spyOn(cloud, 'pumpCloudAgentQueue').mockResolvedValue(undefined);
  let agentRunId: string;
  try {
    const executeFromEngine = async () => {
      const current = await begin({
        runId: context.runId, stepId: context.stepId, stepType: context.stepType, inputInline: context.config,
      });
      expect(current.id).toBe(context.stepRunId);
      return execute({ ...context, stepRunId: current.id });
    };
    const [first, replay] = await Promise.all([executeFromEngine(), executeFromEngine()]);
    expect(first.kind).toBe('suspended');
    expect(replay).toEqual(first);
    await expect(executeFromEngine()).resolves.toEqual(first);
    if (first.kind !== 'suspended' || !first.agentRunId) throw new Error('Missing queued agent');
    agentRunId = first.agentRunId;
    expect(flag).toHaveBeenCalledWith('my-work-cloud-agent', { project: 'Apex', userId: user });
    const saved = await client.query(`SELECT s.status, d.work_item_id, d.current_run_id, a.execution_snapshot
      FROM playbook_step_runs s JOIN agent_runs a ON s.agent_run_id=a.id
      JOIN dev_sessions d ON d.id=a.dev_session_id AND d.id::text=s.resume_token WHERE s.id=$1`, [context.stepRunId]);
    expect(saved.rows).toHaveLength(1);
    expect(saved.rows[0]).toMatchObject({
      status: 'suspended', work_item_id: null, current_run_id: agentRunId,
      execution_snapshot: {
        model: 'node-model', provider: 'github', repository: 'acme/Apex',
        cloudAgent: {
          delivery: 'github-issue',
          cursorCredential: 'github-playbook-service',
          baseBranch: 'release',
          opensPullRequest: true,
        },
      },
    });
    expect(saved.rows[0].execution_snapshot.prompt).toContain(context.config.prompt);
    expect(saved.rows[0].execution_snapshot.prompt).toContain('Release team');
    expect(saved.rows[0].execution_snapshot.cloudAgent).not.toHaveProperty('pullRequestAuthorId');
    expect((await client.query('SELECT id FROM dev_sessions WHERE author_id=$1', [user])).rowCount).toBe(1);
  } finally {
    paused.mockRestore();
  }
  launch.mockResolvedValue({ cloudAgentId: 'sdk-agent', cursorRunId: 'sdk-turn', jobName: 'cursor-sdk' });
  await pump();
  await pump();
  expect(launch).toHaveBeenCalledTimes(1);
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({
    skillRepo: 'acme/Apex', skillProvider: 'github', skillBranch: 'release',
    cursorCredential: 'github-playbook-service', autoCreatePr: true, workItemId: undefined,
  }));
  const prUrl = 'https://github.com/acme/Apex/pull/42';
  observe.mockResolvedValue({ status: 'running', branchName: 'cursor/issue-23', prUrl });
  await cloud.reconcileRunningCloudAgentRuns();
  expect((await client.query('SELECT status FROM agent_runs WHERE id=$1', [agentRunId])).rows[0].status)
    .not.toBe('completed');
  observe.mockResolvedValue({ status: 'finished', branchName: 'cursor/issue-23', prUrl });
  await cloud.reconcileRunningCloudAgentRuns();
  expect(observe).toHaveBeenCalledWith({
    project: 'Apex', cloudAgentId: 'sdk-agent', cursorRunId: 'sdk-turn',
    cursorCredential: 'github-playbook-service',
  });
  expect(await output(agentRunId)).toEqual({ runId: agentRunId, status: 'completed', pullRequestUrl: prUrl });
  expect(finished).toHaveBeenCalledWith(expect.objectContaining({
    sourceRunId: context.runId, data: expect.objectContaining({ status: 'completed', pullRequestUrl: prUrl }),
  }));
  expect((await client.query('SELECT status,cloud_branch_name FROM agent_runs WHERE id=$1', [agentRunId])).rows[0])
    .toEqual({ status: 'completed', cloud_branch_name: 'cursor/issue-23' });
  expect(ado).not.toHaveBeenCalled();
});

it('leaves no queued work when the suspension write fails; retry can park the same step', async () => {
  const context = await step();
  const count = async () => (await client.query('SELECT id FROM dev_sessions WHERE author_id=$1', [user])).rowCount;
  const before = await count();
  const queuedEvents = async () => (await client.query(`SELECT event_id FROM agent_run_events WHERE phase='queued'`)).rowCount;
  const eventsBefore = await queuedEvents();
  flag.mockResolvedValue(true);
  // The Azure DevOps reviewer field is optional for native GitHub App delivery.
  await client.query(`UPDATE project_cloud_agent_delivery SET required_reviewers='[]' WHERE settings_id=$1`, [settings]);
  await client.query(`CREATE FUNCTION refuse_park() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'injected suspension failure'; END $$;
    CREATE TRIGGER refuse_park BEFORE UPDATE ON playbook_step_runs FOR EACH ROW
    WHEN (NEW.status='suspended') EXECUTE FUNCTION refuse_park()`);
  try {
    await expect(execute(context)).rejects.toThrow();
    expect(await count()).toBe(before);
    expect(await queuedEvents()).toBe(eventsBefore);
  } finally {
    await client.query('DROP TRIGGER refuse_park ON playbook_step_runs; DROP FUNCTION refuse_park()');
  }
  const pump = jest.spyOn(cloud, 'pumpCloudAgentQueue').mockResolvedValue(undefined);
  try {
    await expect(execute(context)).resolves.toMatchObject({ kind: 'suspended' });
    expect(await count()).toBe((before ?? 0) + 1);
  } finally {
    pump.mockRestore();
  }
});

it('does not deliver to a different repository that has the same issue number', async () => {
  flag.mockResolvedValue(true);
  const context = await step();
  await expect(execute({ ...context, config: { ...context.config, issueUrl: 'https://github.com/acme/other/issues/23' } }))
    .rejects.toThrow(/approved GitHub issue does not match/);
});

it('requires the rollout flag and a GitHub default, not any available GitHub repository', async () => {
  flag.mockResolvedValue(false);
  await expect(execute(await step())).rejects.toThrow(/not enabled/);
  flag.mockResolvedValue(true);
  await client.query(`UPDATE project_cloud_agent_delivery SET target_branch=NULL WHERE settings_id=$1`, [settings]);
  await expect(execute(await step())).rejects.toThrow(/merge branch/);
  await client.query(`INSERT INTO project_skill_settings
    (project, skill_provider, skill_repo, skill_branch, friendly_name, is_default)
    VALUES ('Apex','github','acme/NotTheDefault','main','Other repo',false)`);
  await client.query(`UPDATE project_skill_settings SET skill_provider='ado' WHERE id=$1`, [settings]);
  await expect(execute(await step())).rejects.toThrow(/default GitHub repository/);
  expect(ado).not.toHaveBeenCalled();
});
