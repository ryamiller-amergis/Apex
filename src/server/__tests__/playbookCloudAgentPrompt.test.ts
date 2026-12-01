/**
 * A cloud-agent step's prompt reaches the agent, and a long one is cut rather than refused.
 */
const startCloudAgentRun = jest.fn();
jest.mock('../services/cloudAgentService', () => ({
  startCloudAgentRun: (...args: unknown[]) => startCloudAgentRun(...args),
  CloudAgentConflictError: class extends Error {},
  CloudAgentEligibilityError: class extends Error {},
}));
jest.mock('../db/drizzle', () => {
  const chain: Record<string, unknown> = {};
  for (const name of ['from', 'innerJoin', 'where']) chain[name] = () => chain;
  chain.limit = () => Promise.resolve([{ createdBy: 'author-1' }]);
  return {
    db: {
      select: () => chain,
      query: { appUsers: { findFirst: jest.fn().mockResolvedValue({ email: 'dev@example.com' }) } },
    },
  };
});
jest.mock('../services/azureDevOps', () => ({ AzureDevOpsService: jest.fn() }));
jest.mock('../utils/superAdmin', () => ({ isSuperAdminEmail: () => false }));
jest.mock('../services/playbookSteps/stepRuns', () => ({
  failStepRun: jest.fn(),
  suspendStepRun: jest.fn().mockResolvedValue(undefined),
}));

import { executeCloudAgentStep } from '../services/playbookSteps/cloudAgentAdapter';
import type { PlaybookStepExecutionContext } from '../services/playbookSteps/stepRuns';
import {
  PLAYBOOK_CLOUD_AGENT_PROMPT_MAX_CHARS,
  playbookCloudAgentPrompt,
} from '../../shared/utils/cloudAgentLaunch';

function context(config: Record<string, unknown>): PlaybookStepExecutionContext {
  return {
    runId: 'run-1',
    stepRunId: 'step-run-1',
    stepId: 'fix',
    project: 'MaxView',
    initiatorUserId: 'user-1',
    config: { workItemId: 4821, workItemType: 'Production Bug', state: 'New', ...config },
  } as unknown as PlaybookStepExecutionContext;
}

beforeEach(() => {
  jest.clearAllMocks();
  startCloudAgentRun.mockResolvedValue({ runId: 'agent-run-1', sessionId: 'session-1' });
});

describe('cloud-agent step prompt', () => {
  it('passes the prompt to the cloud agent', async () => {
    await executeCloudAgentStep(context({ prompt: '# Investigation\nThe cache key drops the tenant.' }));

    expect(startCloudAgentRun).toHaveBeenCalledWith(expect.objectContaining({
      workItemId: 4821,
      playbookPrompt: '# Investigation\nThe cache key drops the tenant.',
    }));
  });

  it('sends no prompt when the step has none', async () => {
    await executeCloudAgentStep(context({}));

    expect(startCloudAgentRun.mock.calls[0][0]).not.toHaveProperty('playbookPrompt');
  });
});

describe('playbookCloudAgentPrompt', () => {
  it('keeps a report far longer than the start dialog allows', () => {
    const report = 'x'.repeat(20_000);
    expect(playbookCloudAgentPrompt(report)).toBe(report);
  });

  it('cuts text past the limit and says so', () => {
    const cut = playbookCloudAgentPrompt('y'.repeat(PLAYBOOK_CLOUD_AGENT_PROMPT_MAX_CHARS + 10));
    expect(cut?.endsWith('\n[truncated]')).toBe(true);
    expect(cut?.length).toBe(PLAYBOOK_CLOUD_AGENT_PROMPT_MAX_CHARS + '\n[truncated]'.length);
  });

  it('treats blank text as no prompt', () => {
    expect(playbookCloudAgentPrompt('   ')).toBeNull();
  });
});
