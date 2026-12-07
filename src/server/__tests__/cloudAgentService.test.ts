const mockDevSessionFindFirst = jest.fn();
const mockAgentRunFindFirst = jest.fn();
const mockRequestCancel = jest.fn();
const mockMarkTerminal = jest.fn();
const mockVendorCancel = jest.fn();
const mockUpdateSet = jest.fn();
const mockUpdateWhere = jest.fn();
const mockLinkWorkItemToPullRequest = jest.fn();
const mockTransitionWorkItemForPullRequest = jest.fn();
const mockAddAdoWorkItemHyperlink = jest.fn();
const mockPrepareCloudAgentKickoff = jest.fn();
const mockAlignCloudAgentPullRequest = jest.fn();
const mockGetAdoPullRequestStatus = jest.fn();
const mockGetGithubPullRequestStatus = jest.fn();
const mockTrackEvent = jest.fn();
const mockBuildLocalDevContext = jest.fn().mockResolvedValue({ files: [] });
const mockPersistLeftoverWork = jest.fn(async () => ({ firstWrite: true }));
const mockWriteLeftoverWorkToAdo = jest.fn(async () => undefined);
const mockRecordCloudAgentUsage = jest.fn();
const mockCreateNotification = jest.fn().mockResolvedValue({});
const mockLoadSkillBundle = jest.fn().mockResolvedValue(null);

jest.mock('../db/drizzle', () => ({
  db: {
    query: {
      devSessions: { findFirst: (...args: unknown[]) => mockDevSessionFindFirst(...args) },
      agentRuns: { findFirst: (...args: unknown[]) => mockAgentRunFindFirst(...args) },
      appUsers: { findFirst: jest.fn().mockResolvedValue(null) },
    },
    select: jest.fn(),
    update: () => ({
      set: (...setArgs: unknown[]) => {
        mockUpdateSet(...setArgs);
        return {
          where: (...whereArgs: unknown[]) => {
            const result = mockUpdateWhere(...whereArgs);
            const pending = result instanceof Promise ? result : Promise.resolve(result);
            return Object.assign(pending, { returning: () => pending });
          },
        };
      },
    }),
    transaction: jest.fn(),
  },
}));
jest.mock('../services/agentRunLifecycleService', () => ({
  enqueue: jest.fn(),
  captureCloudAgentIdentity: jest.fn(),
  requestCancel: (...args: unknown[]) => mockRequestCancel(...args),
  markTerminal: (...args: unknown[]) => mockMarkTerminal(...args),
}));
jest.mock('../services/telemetry', () => ({
  trackEvent: (...args: unknown[]) => mockTrackEvent(...args),
}));
jest.mock('../services/myWorkSessionLogger', () => ({
  logMyWorkSession: jest.fn(),
}));
jest.mock('../services/featureFlagService', () => ({
  isFeatureEnabled: jest.fn().mockResolvedValue(true),
}));
jest.mock('../services/projectSettingsService', () => ({
  getSkillConfig: jest.fn().mockResolvedValue(null),
}));
jest.mock('../services/cloudAgentDeliverySettings', () => ({
  getCloudAgentDelivery: jest.fn().mockResolvedValue({
    targetBranch: null,
    requiredReviewers: [],
  }),
}));
jest.mock('../services/localDevContextService', () => ({
  buildLocalDevContext: (...args: unknown[]) => mockBuildLocalDevContext(...args),
}));
jest.mock('../services/agentRunReaperService', () => ({
  resolveAgentRunHardLimitMs: jest.fn().mockReturnValue(7_200_000),
}));
jest.mock('../services/cursorCloudAgentClient', () => ({
  launchCloudAgent: jest.fn(),
  getCloudAgentRun: jest.fn(),
  streamCloudAgentRun: jest.fn(),
  cancelCursorCloudAgentRun: (...args: unknown[]) => mockVendorCancel(...args),
}));
jest.mock('../services/notificationService', () => ({
  createNotification: (...args: unknown[]) => mockCreateNotification(...args),
}));
jest.mock('../services/cloudAgentUsageService', () => ({
  recordCloudAgentUsage: (...args: unknown[]) => mockRecordCloudAgentUsage(...args),
}));
jest.mock('../services/cloudAgentSkillBundle', () => ({
  loadCloudAgentSkillBundle: (...args: unknown[]) => mockLoadSkillBundle(...args),
}));
jest.mock('../services/workItemPrLinkService', () => ({
  ...jest.requireActual('../services/workItemPrLinkService'),
  linkWorkItemToPullRequest: (...args: unknown[]) => mockLinkWorkItemToPullRequest(...args),
}));

import {
  applyCloudAgentCompletion,
  buildCloudAgentPrompt,
  cancelCloudAgentRun,
  steerCloudAgentRun,
  CloudAgentConflictError,
  cloudAgentPreIdentityTimeoutAt,
  evaluateCloudAgentEligibility,
  getCloudAgentActivityStream,
  getCloudAgentRunStatus,
  reconcileRunningCloudAgentRuns,
  startCloudAgentRun,
  warmContinuationForWorkItem,
  type CloudAgentServiceDeps,
} from '../services/cloudAgentService';
import type { RunCheckResult } from '../../shared/types/agentRunLifecycle';
import { shouldClaimAllChecksPassed } from '../../shared/utils/runCheckResults';
import { getSkillConfig } from '../services/projectSettingsService';
import { getCloudAgentDelivery } from '../services/cloudAgentDeliverySettings';

const eligibleItem = {
  workItemType: 'Feature',
  state: 'Committed',
  tags: 'apex; wave-1',
};

describe('cloudAgentPreIdentityTimeoutAt', () => {
  it('gives each later claimed run its own two-minute launch window', () => {
    const now = Date.parse('2026-10-05T13:00:00.000Z');

    expect(cloudAgentPreIdentityTimeoutAt(0, now)).toBe('2026-10-05T13:02:00.000Z');
    expect(cloudAgentPreIdentityTimeoutAt(1, now)).toBe('2026-10-05T13:04:00.000Z');
    expect(cloudAgentPreIdentityTimeoutAt(2, now)).toBe('2026-10-05T13:06:00.000Z');
  });
});

describe('evaluateCloudAgentEligibility (VT-01 / VT-02 / VT-05 / VT-11)', () => {
  it('allows a start when flag, skill settings, and uniqueness are satisfied', () => {
    expect(evaluateCloudAgentEligibility({
      flagEnabled: true,
      project: 'MaxView',
      skillProvider: 'ado',
      skillRepo: 'MaxView',
      skillBranch: 'main',
      hasLiveRun: false,
    })).toEqual({ allowed: true });
  });

  it('rejects when the rollout flag is off', () => {
    expect(evaluateCloudAgentEligibility({
      flagEnabled: false,
      project: 'MaxView',
      skillProvider: 'ado',
      skillRepo: 'MaxView',
      skillBranch: 'main',
      hasLiveRun: false,
    })).toEqual({
      allowed: false,
      reason: 'Cloud Development is not enabled for this project.',
    });
  });

  it('rejects app-native projects before skill checks', () => {
    expect(evaluateCloudAgentEligibility({
      flagEnabled: true,
      project: 'Apex',
      skillProvider: 'ado',
      skillRepo: 'Apex',
      skillBranch: 'main',
      hasLiveRun: false,
    }).reason).toMatch(/Azure DevOps-configured projects/);
  });

  it('names the missing skillRepo field', () => {
    expect(evaluateCloudAgentEligibility({
      flagEnabled: true,
      project: 'MaxView',
      skillProvider: 'ado',
      skillRepo: '',
      skillBranch: 'main',
      hasLiveRun: false,
    })).toEqual({
      allowed: false,
      reason: 'Skill settings are incomplete: skillRepo is not set.',
    });
  });

  it('rejects a second live implementation run on the same work item', () => {
    expect(evaluateCloudAgentEligibility({
      flagEnabled: true,
      project: 'MaxView',
      skillProvider: 'github',
      skillRepo: 'org/repo',
      skillBranch: 'main',
      hasLiveRun: true,
    })).toEqual({
      allowed: false,
      reason: 'A Cloud Agent run is already in progress on this work item.',
    });
  });

  it('rejects GitHub-backed projects because the worker only publishes to Azure Repos', () => {
    expect(evaluateCloudAgentEligibility({
      flagEnabled: true,
      project: 'MaxView',
      skillProvider: 'github',
      skillRepo: 'org/repo',
      skillBranch: 'main',
      hasLiveRun: false,
    })).toEqual({
      allowed: false,
      reason: 'Cloud Development supports Azure Repos only. GitHub repositories are not supported yet.',
    });
  });
});

const SESSION_ID = 'session-1';
const USER_ID = 'user-1';
const RUN_ID = 'run-1';

afterAll(async () => {
  // Completion wakes the queue on the next turn. Let pending pumps observe an empty queue
  // before Jest discards this suite's DB double.
  const { db } = jest.requireMock('../db/drizzle') as { db: { select: jest.Mock } };
  db.select.mockReturnValue({ from: () => ({ where: () => ({ orderBy: async () => [] }) }) });
  await new Promise<void>((resolve) => setImmediate(resolve));
});

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    authorId: USER_ID,
    project: 'MaxView',
    currentRunId: RUN_ID,
    currentRunPrUrl: null,
    currentRunPrStatus: 'none',
    ...overrides,
  };
}

function run(overrides: Record<string, unknown> = {}) {
  return {
    id: RUN_ID,
    threadId: SESSION_ID,
    status: 'running',
    projectId: 'MaxView',
    lane: 'cloud-agent',
    dispatchMessageId: 'cursor-run-1',
    cloudAgentIdentity: 'bc-agent-1',
    cloudAgentManaged: true,
    cloudJobName: 'apex-cursor-worker',
    cloudJobExecutionName: 'cursor-run-1',
    cloudBranchName: 'feature/apex-42-abc123',
    cloudPrUrl: null,
    cloudPrStatus: 'none',
    cancelRequested: false,
    cancelState: null,
    terminalReason: null,
    checkResults: null,
    createdAt: '2026-09-28T14:00:00.000Z',
    ...overrides,
  };
}

function makeDeps(overrides: Partial<CloudAgentServiceDeps> = {}): CloudAgentServiceDeps {
  return {
    isFeatureEnabled: jest.fn().mockResolvedValue(true),
    getSkillConfig: jest.fn().mockResolvedValue(null),
    launchCloudAgent: jest.fn(),
    getCloudAgentRun: jest.fn(),
    streamCloudAgentRun: jest.fn(),
    cancelCursorCloudAgentRun: mockVendorCancel,
    linkWorkItemToPullRequest: mockLinkWorkItemToPullRequest,
    transitionWorkItemForPullRequest: mockTransitionWorkItemForPullRequest,
    addAdoWorkItemHyperlink: mockAddAdoWorkItemHyperlink,
    prepareCloudAgentKickoff: mockPrepareCloudAgentKickoff,
    alignCloudAgentPullRequest: mockAlignCloudAgentPullRequest,
    getAdoPullRequestStatus: mockGetAdoPullRequestStatus,
    getGithubPullRequestStatus: mockGetGithubPullRequestStatus,
    retryWithBackoff: async <T>(fn: () => Promise<T>) => fn(),
    buildPrompt: jest.fn().mockResolvedValue('prompt'),
    persistLeftoverWork: mockPersistLeftoverWork,
    writeLeftoverWorkToAdo: mockWriteLeftoverWorkToAdo,
    openCloudAgentPullRequest: jest.fn(),
    findWorkItemPullRequest: jest.fn().mockResolvedValue(null),
    ...overrides,
  } as unknown as CloudAgentServiceDeps;
}

describe('getCloudAgentActivityStream', () => {
  it('opens the vendor stream with the stored agent and run identities', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    const stream = (async function* () {
      yield {
        id: '1:status:RUNNING',
        kind: 'status' as const,
        title: 'Cloud agent running',
      };
    })();
    const streamCloudAgentRun = jest.fn().mockReturnValue(stream);

    const activity = await getCloudAgentActivityStream(
      SESSION_ID,
      USER_ID,
      RUN_ID,
      makeDeps({ streamCloudAgentRun }),
    );
    const events = [];
    for await (const event of activity) events.push(event);
    expect(events).toEqual([{
      id: '1:status:RUNNING',
      kind: 'status',
      title: 'Cloud agent running',
    }]);
    expect(streamCloudAgentRun).toHaveBeenCalledWith({
      project: 'MaxView',
      cloudAgentId: 'bc-agent-1',
      cursorRunId: 'cursor-run-1',
    });
  });

  it('does not open a pull request after the streamed agent completes', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session({ workItemId: 42, currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(run({
      status: 'running',
      executionSnapshot: {
        provider: 'ado',
        repository: 'MaxView',
        cloudAgent: {
          workItemId: 42,
          workItemTitle: 'Implement login',
          baseBranch: 'development',
          initiatorName: 'Jane Developer',
          initiatorEmail: 'jane@example.com',
        },
      },
    }));
    mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'completed' }) });
    const opened = 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9';
    const openCloudAgentPullRequest = jest.fn().mockResolvedValue(opened);
    const stream = (async function* () {
      yield {
        id: 'status:finished',
        kind: 'status' as const,
        title: 'Finished',
        status: 'completed' as const,
      };
    })();

    const activity = await getCloudAgentActivityStream(
      SESSION_ID,
      USER_ID,
      RUN_ID,
      makeDeps({
        streamCloudAgentRun: jest.fn().mockReturnValue(stream),
        getCloudAgentRun: jest.fn().mockResolvedValue({
          status: 'finished',
          prUrl: null,
          resultText: null,
          branchName: 'feature/apex-42-abc',
          summary: 'Added the login form.',
          settled: true,
        }),
        openCloudAgentPullRequest,
      }),
      'user-token',
    );
    const events = [];
    for await (const event of activity) events.push(event);

    expect(events).toEqual([expect.objectContaining({ status: 'completed' })]);
    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
  });

  it('does not expose a stream for another user or a replaced run', async () => {
    mockDevSessionFindFirst.mockResolvedValueOnce(undefined);

    await expect(getCloudAgentActivityStream(
      SESSION_ID,
      'other-user',
      RUN_ID,
      makeDeps(),
    )).rejects.toMatchObject({ status: 404 });

    mockDevSessionFindFirst.mockResolvedValueOnce(session({ currentRunId: 'run-2' }));
    await expect(getCloudAgentActivityStream(
      SESSION_ID,
      USER_ID,
      RUN_ID,
      makeDeps(),
    )).rejects.toMatchObject({ status: 409 });
  });

  it('requires the cloud identity before opening the stream', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({ cloudAgentIdentity: null }));

    await expect(getCloudAgentActivityStream(
      SESSION_ID,
      USER_ID,
      RUN_ID,
      makeDeps(),
    )).rejects.toMatchObject({ status: 409 });
  });
});

describe('startCloudAgentRun Resume prompt (TBI-007 DoD-1)', () => {
  it('appends prior leftover work to the dispatched snapshot, clears it at enqueue, and keeps the API response unchanged', async () => {
    const { db: mockedDb } = jest.requireMock('../db/drizzle') as {
      db: {
        select: jest.Mock;
        transaction: jest.Mock;
      };
    };
    const { enqueue: mockEnqueue } = jest.requireMock('../services/agentRunLifecycleService') as {
      enqueue: jest.Mock;
    };
    const txSet = jest.fn();
    const txWhere = jest.fn().mockResolvedValue(undefined);
    const priorSummary = {
      failingChecks: ['e2e'],
      missingPr: true,
      incompleteAcceptanceCriteria: ['AC-9'],
    };

    mockedDb.select.mockReturnValueOnce({
      from: () => ({ where: jest.fn().mockResolvedValue([]) }),
    });
    mockedDb.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        execute: jest.fn().mockResolvedValue(undefined),
        select: jest.fn(() => ({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: jest.fn().mockResolvedValue([session({
                  leftoverWork: priorSummary,
                  currentRunId: null,
                })]),
              }),
            }),
          }),
        })),
        insert: jest.fn(),
        update: jest.fn(() => ({
          set: (...args: unknown[]) => {
            txSet(...args);
            return { where: txWhere };
          },
        })),
      };
      return callback(tx);
    });
    mockEnqueue.mockResolvedValueOnce({ runId: 'run-resume' });
    mockUpdateWhere.mockResolvedValueOnce([{ id: 'run-resume' }]);
    mockAgentRunFindFirst.mockResolvedValueOnce(undefined);

    const buildPrompt = jest.fn().mockResolvedValue('base execution prompt');
    const result = await startCloudAgentRun({
      userId: USER_ID,
      project: 'MaxView',
      workItemId: 42,
      item: eligibleItem,
      customPrompt: 'Keep the public API stable.',
    }, makeDeps({
      getSkillConfig: jest.fn().mockResolvedValue({
        skillProvider: 'ado',
        skillRepo: 'MaxView',
        skillBranch: 'main',
        developmentSkillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
      }),
      buildPrompt,
    }));

    expect(result).toEqual({ sessionId: SESSION_ID, runId: 'run-resume' });
    expect(mockPrepareCloudAgentKickoff).toHaveBeenCalledWith({
      project: 'MaxView',
      workItemId: 42,
      workItemType: 'Feature',
      state: 'Committed',
    });
    expect(mockEnqueue).toHaveBeenCalledWith(expect.objectContaining({
      snapshot: expect.objectContaining({
        prompt: expect.stringMatching(
          /base execution prompt[\s\S]*Additional instructions from the developer who started this run:\nKeep the public API stable\.[\s\S]*Failing check: e2e[\s\S]*No pull request was opened[\s\S]*AC-9/,
        ),
        skillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
        cloudAgent: expect.objectContaining({
          skillName: 'dev-orchestrator',
          branchName: 'feat/42-wi-42',
          customPrompt: 'Keep the public API stable.',
          pullRequestAuthorId: USER_ID,
          delivery: 'implementation',
        }),
      }),
    }));
    expect(buildPrompt).toHaveBeenCalledWith(expect.objectContaining({
      apexOpensPullRequest: true,
    }));
    expect(txSet).toHaveBeenCalledWith(expect.objectContaining({
      currentRunId: 'run-resume',
      leftoverWork: null,
    }));
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      ownerInstance: 'apex-cloud-agent',
    }));
  });

  it('fails the claimed run when the Cursor agent cannot be recorded', async () => {
    const { db: mockedDb } = jest.requireMock('../db/drizzle') as {
      db: { select: jest.Mock; transaction: jest.Mock };
    };
    const { enqueue: mockEnqueue, captureCloudAgentIdentity } = jest.requireMock(
      '../services/agentRunLifecycleService',
    ) as { enqueue: jest.Mock; captureCloudAgentIdentity: jest.Mock };
    mockedDb.select.mockReturnValueOnce({
      from: () => ({ where: jest.fn().mockResolvedValue([]) }),
    });
    mockedDb.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        execute: jest.fn().mockResolvedValue(undefined),
        select: jest.fn(() => ({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: jest.fn().mockResolvedValue([session({
                currentRunId: null,
                leftoverWork: null,
              })]),
              }),
            }),
          }),
        })),
        insert: jest.fn(),
        update: jest.fn(() => ({
          set: () => ({ where: jest.fn().mockResolvedValue(undefined) }),
        })),
      };
      return callback(tx);
    });
    mockEnqueue.mockResolvedValueOnce({ runId: 'run-stranded' });
    mockUpdateWhere.mockResolvedValueOnce([{ id: 'run-stranded' }]);
    mockAgentRunFindFirst.mockResolvedValueOnce({
      id: 'run-stranded',
      status: 'queued',
      cloudAgentIdentity: null,
      devSessionId: SESSION_ID,
      executionSnapshot: {
        prompt: 'base execution prompt',
        model: 'composer-2.5',
        projectId: 'MaxView',
        repository: 'MaxView',
        provider: 'ado',
        threadId: SESSION_ID,
        cloudAgent: { baseBranch: 'main', workItemId: 42 },
      },
    });
    captureCloudAgentIdentity.mockRejectedValueOnce(new Error('db write failed'));
    mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'failed' }) });
    const cancelCursorCloudAgentRun = jest.fn().mockResolvedValue(undefined);
    const setImmediateSpy = jest.spyOn(global, 'setImmediate').mockImplementation(
      (() => ({})) as unknown as typeof setImmediate,
    );

    try {
      const result = await startCloudAgentRun({
        userId: USER_ID,
        project: 'MaxView',
        workItemId: 42,
        item: eligibleItem,
      }, makeDeps({
        getSkillConfig: jest.fn().mockResolvedValue({
          skillProvider: 'ado',
          skillRepo: 'MaxView',
          skillBranch: 'main',
        }),
        buildPrompt: jest.fn().mockResolvedValue('base execution prompt'),
        launchCloudAgent: jest.fn().mockResolvedValue({
          cloudAgentId: 'bc-1',
          cursorRunId: 'cursor-run-1',
          jobName: 'cursor-sdk',
        }),
        cancelCursorCloudAgentRun,
      }));

      expect(result).toEqual({ sessionId: SESSION_ID, runId: 'run-stranded' });
      expect(cancelCursorCloudAgentRun).toHaveBeenCalledWith({
        project: 'MaxView',
        cloudAgentId: 'bc-1',
        cursorRunId: 'cursor-run-1',
      });
      expect(mockMarkTerminal).toHaveBeenCalledWith('run-stranded', expect.objectContaining({
        status: 'failed',
        detail: 'db write failed',
      }));
    } finally {
      setImmediateSpy.mockRestore();
    }
  });

  it('fails a claimed run with the dispatch fence when identity was stored before the status move', async () => {
    const { db: mockedDb } = jest.requireMock('../db/drizzle') as {
      db: { select: jest.Mock; transaction: jest.Mock };
    };
    const { enqueue: mockEnqueue, captureCloudAgentIdentity } = jest.requireMock(
      '../services/agentRunLifecycleService',
    ) as { enqueue: jest.Mock; captureCloudAgentIdentity: jest.Mock };
    mockedDb.select.mockReturnValueOnce({
      from: () => ({ where: jest.fn().mockResolvedValue([]) }),
    });
    mockedDb.transaction.mockImplementationOnce(async (callback: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        execute: jest.fn().mockResolvedValue(undefined),
        select: jest.fn(() => ({
          from: () => ({
            where: () => ({
              orderBy: () => ({
                limit: jest.fn().mockResolvedValue([session({
                  currentRunId: null,
                  leftoverWork: null,
                })]),
              }),
            }),
          }),
        })),
        insert: jest.fn(),
        update: jest.fn(() => ({
          set: () => ({ where: jest.fn().mockResolvedValue(undefined) }),
        })),
      };
      return callback(tx);
    });
    mockEnqueue.mockResolvedValueOnce({ runId: 'run-fenced' });
    mockUpdateWhere.mockResolvedValueOnce([{ id: 'run-fenced' }]);
    mockAgentRunFindFirst.mockResolvedValueOnce({
      id: 'run-fenced',
      status: 'queued',
      cloudAgentIdentity: null,
      devSessionId: SESSION_ID,
      executionSnapshot: {
        prompt: 'base execution prompt',
        model: 'composer-2.5',
        projectId: 'MaxView',
        repository: 'MaxView',
        provider: 'ado',
        threadId: SESSION_ID,
        cloudAgent: { baseBranch: 'main', workItemId: 42 },
      },
    });
    captureCloudAgentIdentity.mockResolvedValueOnce({
      ok: false,
      conflict: true,
      reason: 'race_or_illegal',
      run: {
        status: 'queued',
        cloudAgentIdentity: 'bc-1',
        dispatchMessageId: 'cursor-run-1',
      },
    });
    mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'failed' }) });
    const cancelCursorCloudAgentRun = jest.fn().mockResolvedValue(undefined);
    const setImmediateSpy = jest.spyOn(global, 'setImmediate').mockImplementation(
      (() => ({})) as unknown as typeof setImmediate,
    );

    try {
      await startCloudAgentRun({
        userId: USER_ID,
        project: 'MaxView',
        workItemId: 42,
        item: eligibleItem,
      }, makeDeps({
        getSkillConfig: jest.fn().mockResolvedValue({
          skillProvider: 'ado',
          skillRepo: 'MaxView',
          skillBranch: 'main',
        }),
        buildPrompt: jest.fn().mockResolvedValue('base execution prompt'),
        launchCloudAgent: jest.fn().mockResolvedValue({
          cloudAgentId: 'bc-1',
          cursorRunId: 'cursor-run-1',
          jobName: 'cursor-sdk',
        }),
        cancelCursorCloudAgentRun,
      }));

      expect(mockMarkTerminal).toHaveBeenCalledWith('run-fenced', expect.objectContaining({
        status: 'failed',
        dispatchMessageId: 'cursor-run-1',
      }));
      expect(cancelCursorCloudAgentRun).toHaveBeenCalledWith({
        project: 'MaxView',
        cloudAgentId: 'bc-1',
        cursorRunId: 'cursor-run-1',
      });
    } finally {
      setImmediateSpy.mockRestore();
    }
  });
});

describe('Cloud Agent work-item PR integration (PBI-009 / TBI-008)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockBuildLocalDevContext.mockResolvedValue({ files: [] });
    mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'completed' }) });
    mockDevSessionFindFirst.mockResolvedValue(session({ workItemId: 123 }));
    mockPersistLeftoverWork.mockResolvedValue({ firstWrite: true });
    mockLinkWorkItemToPullRequest.mockResolvedValue({
      mechanism: 'ab-mention',
      verified: true,
    });
    mockAddAdoWorkItemHyperlink.mockResolvedValue(undefined);
    mockGetAdoPullRequestStatus.mockResolvedValue('open');
    mockGetGithubPullRequestStatus.mockResolvedValue('open');
  });

  it('AC-0 / DoD-0: tells the agent the branch, pull request, and AB# mention', async () => {
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
      workItemTitle: 'Shift Scheduler',
    });

    expect(prompt).toContain('Work on branch `feature/apex-123-shift-scheduler` and no other branch.');
    expect(prompt).toContain('Open a pull request titled `Work item 123: Shift Scheduler`');
    expect(prompt).toContain('Add the pull request label `apex-cloud-agent`');
    expect(prompt).toContain('Name the work item as AB#123');
    expect(prompt).toContain('Do not move this work item or its backlog items to In Pull Request.');
    expect(prompt).not.toContain('Do not open a pull request.');
  });

  it('tells a Playbook agent to push the branch and leave the pull request to Apex', async () => {
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
      workItemTitle: 'Shift Scheduler',
      targetBranch: 'develop',
      apexOpensPullRequest: true,
    });

    expect(prompt).toContain('Do not open a pull request: Apex opens it when you finish.');
    expect(prompt).toContain('<pr-description>');
    expect(prompt).toContain('Name the work item as AB#123');
    expect(prompt).not.toContain('Open a pull request titled');
    expect(prompt).not.toContain('Open the pull request into');
  });

  it('names a bug branch and tells the agent to merge into the configured branch', async () => {
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 11855,
      workItemTitle: 'Timecards manage page',
      workItemType: 'Production issue',
      targetBranch: 'development',
      createdByName: 'Avery Chen',
      createdByEmail: 'avery@example.com',
    });

    expect(prompt).toContain('Create branch `bug/11855-timecards-manage-page` from `development`.');
    expect(prompt).toContain('Open the pull request into `development` and no other branch.');
    expect(prompt).toContain('Make the git author and committer Avery Chen <avery@example.com>');
  });

  it('makes the commit author the pull request author when Apex opens the pull request', async () => {
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
      workItemTitle: 'Shift Scheduler',
      targetBranch: 'develop',
      apexOpensPullRequest: true,
      createdByName: 'Jane Developer',
      createdByEmail: 'jane@example.com',
    });

    expect(prompt).toContain('Make the git author and committer Jane Developer <jane@example.com>, the pull request author.');
  });

  it('tells the agent to open the pull request with the description skeleton', async () => {
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
      workItemTitle: 'Shift Scheduler',
    });

    expect(prompt).toContain('Open a pull request titled `Work item 123: Shift Scheduler`');
    expect(prompt).toContain('Add the pull request label `apex-cloud-agent`');
    expect(prompt).toContain('#### What does this PR do?');
    expect(prompt).toContain('#### How should this be manually tested?');
  });

  it('includes project development skill and model defaults in the kickoff prompt', async () => {
    (getSkillConfig as jest.Mock).mockResolvedValueOnce({
      developmentSkillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
      developmentModel: null,
    });
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
    });
    expect(prompt.startsWith('/dev-orchestrator\n')).toBe(true);
    expect(prompt).toContain('This project is configured to use the **dev-orchestrator**');
    expect(prompt).toContain('`.cursor/skills/dev-orchestrator/SKILL.md`');
    expect(prompt).toContain('Default model: `composer-2.5`');
  });

  it('states the fallback plainly when the project has no development skill', async () => {
    (getSkillConfig as jest.Mock).mockResolvedValueOnce(null);
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
    });
    expect(prompt.startsWith('/')).toBe(false);
    expect(prompt).toContain('No development skill is configured for this project.');
    expect(prompt).not.toContain('This project is configured to use');
  });

  it('includes a configured development model override in the kickoff prompt', async () => {
    (getSkillConfig as jest.Mock).mockResolvedValueOnce({
      developmentSkillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
      developmentModel: 'claude-sonnet-4-6',
    });
    const prompt = await buildCloudAgentPrompt({
      project: 'MaxView',
      workItemId: 123,
    });
    expect(prompt).toContain('Model override: `claude-sonnet-4-6`');
  });

  it('puts the chosen skill in the prompt so the agent does not look for it in its clone', async () => {
    (getSkillConfig as jest.Mock).mockResolvedValueOnce({
      skillProvider: 'ado',
      skillRepo: 'MaxView',
      skillBranch: 'main',
      developmentSkillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
      developmentModel: null,
    });
    mockLoadSkillBundle.mockResolvedValueOnce({
      skillName: 'dev-orchestrator',
      files: [
        { path: 'SKILL.md', content: '# Orchestrator' },
        { path: 'coordinator.md', content: 'Coordinate.' },
      ],
      omitted: [],
    });

    const prompt = await buildCloudAgentPrompt({ project: 'MaxView', workItemId: 123 });

    expect(prompt).toContain('## Skill loaded by Apex');
    expect(prompt).toContain('<skill-file path="coordinator.md">');
    expect(prompt).toContain('Apex loaded the skill below');
    expect(prompt).not.toContain('Load the skill from the repository');
    expect(prompt.startsWith('/dev-orchestrator')).toBe(false);
  });

  it('stops the launch when a chosen skill cannot be read from the skill repository', async () => {
    (getSkillConfig as jest.Mock).mockResolvedValueOnce({
      skillProvider: 'ado',
      skillRepo: 'MaxView',
      skillBranch: 'main',
      developmentSkillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
      developmentModel: null,
    });
    mockLoadSkillBundle.mockRejectedValueOnce(new Error('item not found'));

    await expect(buildCloudAgentPrompt({ project: 'MaxView', workItemId: 123 }))
      .rejects.toThrow(/could not be read from MaxView \(main\): item not found/);
  });

  it('falls back to the repository when the unconfigured default skill cannot be read', async () => {
    (getSkillConfig as jest.Mock).mockResolvedValueOnce({
      skillProvider: 'ado',
      skillRepo: 'MaxView',
      skillBranch: 'main',
    });
    mockLoadSkillBundle.mockRejectedValueOnce(new Error('item not found'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const prompt = await buildCloudAgentPrompt({ project: 'MaxView', workItemId: 123 });
      expect(prompt).toContain('No development skill is configured for this project.');
      expect(prompt).not.toContain('## Skill loaded by Apex');
    } finally {
      warn.mockRestore();
    }
  });

  it('AC-3 / DoD-2: persists completion without linking when no PR exists', async () => {
    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: null,
    }, makeDeps());

    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      currentRunPrUrl: null,
    }));
    expect(mockLinkWorkItemToPullRequest).not.toHaveBeenCalled();
    expect(mockTransitionWorkItemForPullRequest).not.toHaveBeenCalled();
    expect(mockRecordCloudAgentUsage).toHaveBeenCalledWith(expect.objectContaining({
      runId: RUN_ID,
      project: 'MaxView',
      status: 'completed',
    }));
    expect(mockAlignCloudAgentPullRequest).not.toHaveBeenCalled();
  });

  it('uses the frozen run repository context to link a reported PR', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session({ workItemId: 123 }));
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: run({
        status: 'completed',
        executionSnapshot: {
          provider: 'github',
          repository: 'amergis/MaxView',
        },
      }),
    });

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: 'https://github.com/amergis/MaxView/pull/42',
    }, makeDeps());

    expect(mockLinkWorkItemToPullRequest).toHaveBeenCalledWith({
      provider: 'github',
      project: 'MaxView',
      repo: 'amergis/MaxView',
      prUrl: 'https://github.com/amergis/MaxView/pull/42',
      workItemId: 123,
      runId: RUN_ID,
      sessionId: SESSION_ID,
    });
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledWith('MaxView', 123);
    expect(mockAlignCloudAgentPullRequest).not.toHaveBeenCalled();
  });

  it('does not roll back terminal persistence when external linking fails', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation();
    mockDevSessionFindFirst.mockResolvedValue(session({ workItemId: 123 }));
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: run({
        status: 'completed',
        executionSnapshot: { provider: 'ado', repository: 'MaxView' },
      }),
    });
    mockLinkWorkItemToPullRequest.mockRejectedValue(new Error('ADO unavailable'));

    await expect(applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/42',
    }, makeDeps())).resolves.toBeUndefined();

    expect(mockMarkTerminal).toHaveBeenCalled();
    expect(mockUpdateWhere).toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(
      '[cloud-agent] work-item PR write exhausted retries',
      expect.stringContaining('ADO unavailable'),
    );
    expect(mockTrackEvent).toHaveBeenCalledWith(
      'cloud_agent_run.work_item_reference_failed',
      expect.objectContaining({ runId: RUN_ID, sessionId: SESSION_ID }),
    );
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledTimes(1);
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledWith('MaxView', 123);
    errorLog.mockRestore();
  });
});

describe('steerCloudAgentRun', () => {
  const mockSteer = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockSteer.mockResolvedValue('delivered');
  });

  it('sends the message to the running Cursor run and returns the outcome', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());

    const result = await steerCloudAgentRun(SESSION_ID, USER_ID, 'Use the existing helper', makeDeps({
      steerCursorCloudAgentRun: mockSteer,
    }));

    expect(result).toEqual({ ok: true, outcome: 'delivered' });
    expect(mockSteer).toHaveBeenCalledWith({
      project: 'MaxView',
      cloudAgentId: 'bc-agent-1',
      cursorRunId: 'cursor-run-1',
      prompt: 'Use the existing helper',
    });
  });

  it('rejects a run that has already finished', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'completed' }));

    await expect(steerCloudAgentRun(SESSION_ID, USER_ID, 'hi', makeDeps({
      steerCursorCloudAgentRun: mockSteer,
    }))).rejects.toThrow('already finished');
    expect(mockSteer).not.toHaveBeenCalled();
  });

  it('rejects a run that has not started on Cursor yet', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'queued', cloudAgentIdentity: null, dispatchMessageId: null }));

    await expect(steerCloudAgentRun(SESSION_ID, USER_ID, 'hi', makeDeps({
      steerCursorCloudAgentRun: mockSteer,
    }))).rejects.toThrow('has not started yet');
    expect(mockSteer).not.toHaveBeenCalled();
  });

  it('reports an account that cannot steer cloud runs as a conflict', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    mockSteer.mockResolvedValue('unavailable');

    await expect(steerCloudAgentRun(SESSION_ID, USER_ID, 'hi', makeDeps({
      steerCursorCloudAgentRun: mockSteer,
    }))).rejects.toThrow('cannot send messages');
  });

  it('does not reveal another developer\'s session', async () => {
    mockDevSessionFindFirst.mockResolvedValue(undefined);

    await expect(steerCloudAgentRun(SESSION_ID, 'other-user', 'hi', makeDeps({
      steerCursorCloudAgentRun: mockSteer,
    }))).rejects.toMatchObject({ status: 404 });
    expect(mockSteer).not.toHaveBeenCalled();
  });
});

describe('cancelCloudAgentRun (PBI-004)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockVendorCancel.mockResolvedValue(undefined);
  });

  it('AC-0: finalizes a running run as durably cancelled with forced_cancel', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    mockRequestCancel.mockResolvedValue({
      ok: true,
      run: run({ cancelRequested: true, cancelState: 'requested' }),
    });
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: run({ status: 'cancelled', terminalReason: 'forced_cancel' }),
    });

    const result = await cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps());

    expect(result).toEqual({ ok: true, status: 'cancelled' });
    expect(mockVendorCancel).toHaveBeenCalledWith({
      project: 'MaxView',
      cloudAgentId: 'bc-agent-1',
      cursorRunId: 'cursor-run-1',
    });
    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'cancelled',
      terminalReason: 'forced_cancel',
      dispatchMessageId: 'cursor-run-1',
    }));
    expect(mockRecordCloudAgentUsage).toHaveBeenCalledWith(expect.objectContaining({
      runId: RUN_ID,
      project: 'MaxView',
      status: 'cancelled',
    }));
  });

  it('AC-0: finalizes a dispatched run that has no vendor identity yet', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({
      status: 'dispatched',
      cloudAgentIdentity: null,
      dispatchMessageId: null,
    }));
    mockRequestCancel.mockResolvedValue({
      ok: true,
      run: run({
        status: 'dispatched',
        cloudAgentIdentity: null,
        dispatchMessageId: null,
        cancelRequested: true,
      }),
    });
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: run({
        status: 'cancelled',
        terminalReason: 'forced_cancel',
        cloudAgentIdentity: null,
        dispatchMessageId: null,
      }),
    });

    const result = await cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps());

    expect(result).toEqual({ ok: true, status: 'cancelled' });
    expect(mockVendorCancel).not.toHaveBeenCalled();
    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.not.objectContaining({
      dispatchMessageId: expect.anything(),
    }));
    expect(mockRecordCloudAgentUsage).not.toHaveBeenCalled();
  });

  it('AC-0: a failed vendor cancellation still finalizes the Apex row as cancelled', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    mockRequestCancel.mockResolvedValue({ ok: true, run: run({ cancelRequested: true }) });
    mockVendorCancel.mockRejectedValue(new Error('cursor 503'));
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: run({ status: 'cancelled', terminalReason: 'forced_cancel' }),
    });

    const result = await cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps());

    expect(result).toEqual({ ok: true, status: 'cancelled' });
    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'cancelled',
      terminalReason: 'forced_cancel',
    }));
  });

  it('AC-2: a queued run is cancelled immediately by requestCancel alone', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({
      status: 'queued',
      cloudAgentIdentity: null,
      dispatchMessageId: null,
    }));
    mockRequestCancel.mockResolvedValue({
      ok: true,
      run: run({
        status: 'cancelled',
        terminalReason: 'forced_cancel',
        cloudAgentIdentity: null,
        dispatchMessageId: null,
      }),
    });

    const result = await cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps());

    expect(result).toEqual({ ok: true, status: 'cancelled' });
    expect(mockVendorCancel).not.toHaveBeenCalled();
    expect(mockMarkTerminal).not.toHaveBeenCalled();
  });

  it('stops the Cursor agent when a queued cancel already has an identity', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'queued' }));
    mockRequestCancel.mockResolvedValue({
      ok: true,
      run: run({
        status: 'cancelled',
        terminalReason: 'forced_cancel',
      }),
    });

    const result = await cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps());

    expect(result).toEqual({ ok: true, status: 'cancelled' });
    expect(mockVendorCancel).toHaveBeenCalledWith({
      project: 'MaxView',
      cloudAgentId: 'bc-agent-1',
      cursorRunId: 'cursor-run-1',
    });
    expect(mockMarkTerminal).not.toHaveBeenCalled();
  });

  it('AC-1: rejects a run that is already terminal before cancel is attempted', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'completed' }));

    await expect(cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps()))
      .rejects.toThrow(CloudAgentConflictError);
    expect(mockRequestCancel).not.toHaveBeenCalled();
    expect(mockMarkTerminal).not.toHaveBeenCalled();
  });

  it('AC-1: rejects when requestCancel loses a race to a completing run', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    mockRequestCancel.mockResolvedValue({
      ok: false,
      conflict: true,
      run: run({ status: 'completed' }),
      reason: 'cancel_race',
    });

    await expect(cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps()))
      .rejects.toThrow('The Cloud Agent run is already finished.');
    expect(mockMarkTerminal).not.toHaveBeenCalled();
  });

  it('AC-1: rejects when requestCancel observes a run that finished as completed', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    mockRequestCancel.mockResolvedValue({ ok: true, run: run({ status: 'completed' }) });

    await expect(cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps()))
      .rejects.toThrow(CloudAgentConflictError);
    expect(mockMarkTerminal).not.toHaveBeenCalled();
  });

  it('AC-1: does not overwrite a terminal result when markTerminal loses the race', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run());
    mockRequestCancel.mockResolvedValue({ ok: true, run: run({ cancelRequested: true }) });
    mockMarkTerminal.mockResolvedValue({
      ok: false,
      conflict: true,
      run: run({ status: 'completed' }),
      reason: 'already_terminal:completed',
    });

    await expect(cancelCloudAgentRun(SESSION_ID, USER_ID, makeDeps()))
      .rejects.toThrow('The Cloud Agent run is already finished.');
  });

  it('AC-1: rejects a session owned by another user', async () => {
    mockDevSessionFindFirst.mockResolvedValue(undefined);

    await expect(cancelCloudAgentRun(SESSION_ID, 'other-user', makeDeps()))
      .rejects.toMatchObject({ message: 'Session not found', status: 404 });
    expect(mockRequestCancel).not.toHaveBeenCalled();
  });
});

const passedCheck = (kind: RunCheckResult['kind']): RunCheckResult => ({
  kind,
  outcome: 'passed',
});
const failedCheck = (kind: RunCheckResult['kind']): RunCheckResult => ({
  kind,
  outcome: 'failed',
});

const linkableSession = (overrides: Record<string, unknown> = {}) =>
  session({ workItemId: 42, ...overrides });

const linkableRun = (overrides: Record<string, unknown> = {}) =>
  run({
    executionSnapshot: { provider: 'ado', repository: 'MaxView' },
    ...overrides,
  });

describe('getCloudAgentRunStatus check projection (TBI-005 DoD-0/DoD-1/DoD-2; PBI-006 AC-0/AC-1/AC-2)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'completed' }) });
    mockPersistLeftoverWork.mockResolvedValue({ firstWrite: true });
    mockLinkWorkItemToPullRequest.mockResolvedValue({ mechanism: 'ab-mention', verified: true });
  });

  it('PBI-006 AC-0: Given all suites passed and a PR exists, when the session is read, then the summary reports a PR and no failing checks', async () => {
    const checkResults = [passedCheck('unit'), passedCheck('e2e'), passedCheck('wcag')];
    mockDevSessionFindFirst.mockResolvedValue(session({ currentRunPrUrl: 'https://pr/1' }));
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'completed', checkResults }));

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary).toEqual({
      runId: RUN_ID,
      status: 'completed',
      cloudAgentId: 'bc-agent-1',
      branchName: 'feature/apex-42-abc123',
      createdAt: '2026-09-28T14:00:00.000Z',
      prUrl: 'https://pr/1',
      prStatus: 'open',
      finishedWithoutPr: false,
      terminalReason: null,
      checkResults,
      failingChecks: [],
      lastError: null,
    });
    expect(shouldClaimAllChecksPassed(summary!.checkResults, summary!.finishedWithoutPr)).toBe(true);
  });

  it('PBI-006 AC-1: Given mixed outcomes and a PR exists, when the session is read, then the PR is reported alongside the failing kinds', async () => {
    const checkResults = [passedCheck('unit'), failedCheck('e2e'), failedCheck('wcag')];
    mockDevSessionFindFirst.mockResolvedValue(session({ currentRunPrUrl: 'https://pr/2' }));
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'completed', checkResults }));

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary).toEqual(expect.objectContaining({
      prUrl: 'https://pr/2',
      finishedWithoutPr: false,
      checkResults,
      failingChecks: ['e2e', 'wcag'],
    }));
    expect(shouldClaimAllChecksPassed(summary!.checkResults, summary!.finishedWithoutPr)).toBe(false);
  });

  it('PBI-006 AC-2 / TBI-005 DoD-2: Given a completed run with no PR, when the session is read, then it stays terminal and claims no passing checks', async () => {
    const checkResults = [passedCheck('unit'), passedCheck('e2e'), passedCheck('wcag')];
    mockDevSessionFindFirst.mockResolvedValue(session({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'completed', checkResults }));

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary).toEqual(expect.objectContaining({
      status: 'completed',
      prUrl: null,
      finishedWithoutPr: true,
      failingChecks: [],
    }));
    expect(shouldClaimAllChecksPassed(summary!.checkResults, summary!.finishedWithoutPr)).toBe(false);
  });

  it('TBI-005 DoD-0: Given a run reported no results, when the session is read, then checkResults is null and no failing kinds are claimed', async () => {
    mockDevSessionFindFirst.mockResolvedValue(session({ currentRunPrUrl: 'https://pr/3' }));
    mockAgentRunFindFirst.mockResolvedValue(run({ status: 'completed', checkResults: null }));

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary).toEqual(expect.objectContaining({
      checkResults: null,
      failingChecks: [],
      lastError: null,
    }));
  });

  it('exposes lastError when a cloud run failed before or during launch', async () => {
    const message = 'Service-account validation for Azure DevOps repositories is not yet implemented';
    mockDevSessionFindFirst.mockResolvedValue(session());
    mockAgentRunFindFirst.mockResolvedValue(run({
      status: 'failed',
      lastError: message,
      cloudAgentIdentity: null,
      dispatchMessageId: null,
    }));

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary).toEqual(expect.objectContaining({
      status: 'failed',
      lastError: message,
    }));
  });

  it('TBI-005 DoD-0: Given a live run observed terminal by the poll adapter, when the summary is projected, then it carries the check fields without parsed results', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'running' }));
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'finished',
        prUrl: 'https://pr/4',
        resultText: 'unit tests passed, e2e failed',
      }),
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps);

    expect(summary).toEqual(expect.objectContaining({
      status: 'completed',
      prUrl: 'https://pr/4',
      checkResults: null,
      failingChecks: [],
    }));
    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.not.objectContaining({
      checkResults: expect.anything(),
    }));
  });

  it('does not open the pull request itself once the branch is pushed', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({
      status: 'running',
      executionSnapshot: {
        provider: 'ado',
        repository: 'MaxView',
        cloudAgent: {
          workItemId: 42,
          workItemTitle: 'Implement login',
          baseBranch: 'development',
          initiatorName: 'Jane Developer',
          initiatorEmail: 'jane@example.com',
        },
      },
    }));
    mockGetAdoPullRequestStatus.mockResolvedValue('open');
    const opened = 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9';
    const openCloudAgentPullRequest = jest.fn().mockResolvedValue(opened);
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'running',
        prUrl: null,
        resultText: null,
        branchName: 'feature/apex-42-abc',
        summary: 'Added the login form.',
        settled: true,
      }),
      openCloudAgentPullRequest,
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps, 'user-token');

    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    expect(summary).toEqual(expect.objectContaining({
      status: 'running',
      prUrl: null,
    }));
  });

  it('leaves a pushed branch alone until the run has settled', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'running' }));
    const openCloudAgentPullRequest = jest.fn();
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'running',
        prUrl: null,
        branchName: 'feature/apex-42-abc',
        settled: false,
      }),
      openCloudAgentPullRequest,
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps, 'user-token');

    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    expect(mockMarkTerminal).not.toHaveBeenCalled();
    expect(summary).toEqual(expect.objectContaining({ status: 'running' }));
  });

  it('completes without a pull request when the agent changed no files', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({
      status: 'running',
      cloudBranchName: 'feature/apex-42-abc',
    }));
    const openCloudAgentPullRequest = jest.fn();
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'finished',
        prUrl: null,
        resultText: 'The agent finished without changing files.',
        branchName: null,
        noChanges: true,
      }),
      openCloudAgentPullRequest,
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps, 'user-token');

    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    expect(summary).toEqual(expect.objectContaining({
      status: 'completed',
      prUrl: null,
      finishedWithoutPr: true,
    }));
  });

  it('waits for Cursor to open the pull request when the finished run pushed a branch', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'running' }));
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'finished',
        prUrl: null,
        branchName: 'feature/apex-42-abc',
        settled: true,
      }),
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps);

    expect(mockMarkTerminal).not.toHaveBeenCalled();
    expect(mockPersistLeftoverWork).not.toHaveBeenCalled();
    expect(summary).toEqual(expect.objectContaining({
      status: 'running',
      prUrl: null,
    }));
  });

  it('completes a still-running agent once its pull request is open in Azure DevOps', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'running' }));
    mockGetAdoPullRequestStatus.mockResolvedValue('open');
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'running',
        prUrl: null,
        branchName: 'feature/apex-42-abc',
        agentFinished: false,
      }),
      findWorkItemPullRequest: jest.fn().mockResolvedValue(
        'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9',
      ),
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps);

    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
    }));
    expect(summary).toEqual(expect.objectContaining({
      status: 'completed',
      prUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9',
    }));
  });

  it('picks up the autoCreatePR url on a later poll of the same finished run', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'running' }));
    mockGetAdoPullRequestStatus.mockResolvedValue('open');
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'finished',
        prUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9',
        branchName: 'feature/apex-42-abc',
        settled: true,
      }),
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps);

    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
    }));
    expect(summary).toEqual(expect.objectContaining({
      status: 'completed',
      prUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9',
      finishedWithoutPr: false,
    }));
  });

  it('completes without a pull request once the wait for Cursor runs out', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({ currentRunPrUrl: null }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({
      status: 'running',
      executionSnapshot: {
        provider: 'ado',
        repository: 'MaxView',
        cloudAgent: {
          workItemId: 42,
          baseBranch: 'main',
          pullRequestPendingSince: new Date(Date.now() - 11 * 60_000).toISOString(),
        },
      },
    }));
    const deps = makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue({
        status: 'finished',
        prUrl: null,
        branchName: 'feature/apex-42-abc',
        settled: true,
      }),
    });

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, deps);

    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
    }));
    expect(summary).toEqual(expect.objectContaining({
      status: 'completed',
      prUrl: null,
      finishedWithoutPr: true,
    }));
  });
});

describe('Cloud Agent PR write-back and host status (PBI-007 / TBI-006)', () => {
  const adoPrUrl = 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/42';
  const githubPrUrl = 'https://github.com/amergis/MaxView/pull/42';
  const immediateThreeAttemptRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockDevSessionFindFirst.mockResolvedValue(linkableSession());
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: linkableRun({ status: 'completed' }),
    });
    mockPersistLeftoverWork.mockResolvedValue({ firstWrite: true });
    mockLinkWorkItemToPullRequest.mockResolvedValue({
      mechanism: 'native-link',
      verified: true,
    });
    mockGetAdoPullRequestStatus.mockResolvedValue('open');
    mockGetGithubPullRequestStatus.mockResolvedValue('open');
    mockAddAdoWorkItemHyperlink.mockResolvedValue(undefined);
  });

  it('PBI-007 AC-1 / TBI-006 DoD-0/DoD-2 / VT-03: transient ADO link write retries and succeeds', async () => {
    mockLinkWorkItemToPullRequest
      .mockRejectedValueOnce(new Error('temporary one'))
      .mockRejectedValueOnce(new Error('temporary two'))
      .mockResolvedValueOnce({ mechanism: 'native-link', verified: true });

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: adoPrUrl,
    }, makeDeps({ retryWithBackoff: immediateThreeAttemptRetry }));

    expect(mockLinkWorkItemToPullRequest).toHaveBeenCalledTimes(3);
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledTimes(1);
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledWith('MaxView', 42);
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      currentRunPrUrl: adoPrUrl,
      currentRunPrStatus: 'open',
    }));
  });

  it('PBI-007 AC-1 / VT-04: retries exhausted, completion resolves, currentRunPrUrl/prStatus persist, error logged', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation();
    mockLinkWorkItemToPullRequest.mockRejectedValue(new Error('ADO unavailable'));

    await expect(applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: adoPrUrl,
    }, makeDeps({ retryWithBackoff: immediateThreeAttemptRetry }))).resolves.toBeUndefined();

    expect(mockLinkWorkItemToPullRequest).toHaveBeenCalledTimes(3);
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      currentRunPrUrl: adoPrUrl,
      currentRunPrStatus: 'open',
    }));
    expect(errorLog).toHaveBeenCalledWith(
      '[cloud-agent] work-item PR write exhausted retries',
      expect.stringContaining('ADO unavailable'),
    );
    errorLog.mockRestore();
  });

  it('keeps the recorded pull request when a later completion observed none', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({
      currentRunPrUrl: adoPrUrl,
      currentRunPrStatus: 'open',
    }));

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: null,
    }, makeDeps());

    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      cloudPrUrl: adoPrUrl,
      cloudPrStatus: 'open',
    }));
    expect(mockUpdateSet).not.toHaveBeenCalledWith(expect.objectContaining({
      currentRunPrUrl: null,
    }));
    expect(mockPersistLeftoverWork).toHaveBeenCalledWith(expect.objectContaining({
      summary: null,
    }));
  });

  it('PBI-007 AC-1 / TBI-006 DoD-0: GitHub completion verifies AB# and retries the ADO hyperlink write', async () => {
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: linkableRun({
        status: 'completed',
        executionSnapshot: { provider: 'github', repository: 'amergis/MaxView' },
      }),
    });
    mockAddAdoWorkItemHyperlink
      .mockRejectedValueOnce(new Error('temporary'))
      .mockResolvedValueOnce(undefined);

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: githubPrUrl,
    }, makeDeps({ retryWithBackoff: immediateThreeAttemptRetry }));

    expect(mockLinkWorkItemToPullRequest).toHaveBeenCalledTimes(1);
    expect(mockAddAdoWorkItemHyperlink).toHaveBeenCalledTimes(2);
    expect(mockAddAdoWorkItemHyperlink).toHaveBeenLastCalledWith(
      'MaxView',
      42,
      githubPrUrl,
      'Implementation PR',
    );
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledTimes(1);
    expect(mockTransitionWorkItemForPullRequest).toHaveBeenCalledWith('MaxView', 42);
  });

  it('still records the pull request when the work item state update fails', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation();
    mockTransitionWorkItemForPullRequest.mockRejectedValueOnce(new Error('state down'));

    await expect(applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: adoPrUrl,
    }, makeDeps())).resolves.toBeUndefined();

    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      currentRunPrUrl: adoPrUrl,
      currentRunPrStatus: 'open',
    }));
    expect(warning).toHaveBeenCalledWith(
      '[cloud-agent] work item state update failed',
      expect.stringContaining('state down'),
    );
    warning.mockRestore();
  });

  it('PBI-007 AC-2 / TBI-006 DoD-1 / VT-05: ADO status active=>open in summary', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({
      currentRunPrUrl: adoPrUrl,
      currentRunPrStatus: 'open',
    }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'completed' }));
    mockGetAdoPullRequestStatus.mockResolvedValue('open');

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(mockGetAdoPullRequestStatus).toHaveBeenCalledWith('MaxView', 'MaxView', 42);
    expect(mockGetGithubPullRequestStatus).not.toHaveBeenCalled();
    expect(summary?.prStatus).toBe('open');
  });

  it.each([
    ['open', 'open'],
    ['abandoned', 'abandoned'],
    ['merged', 'merged'],
  ] as const)('PBI-007 AC-0 / TBI-006 DoD-1: GitHub %s maps through the injected lookup', async (hostStatus, expected) => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({
      currentRunPrUrl: githubPrUrl,
      currentRunPrStatus: 'open',
    }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({
      status: 'completed',
      executionSnapshot: { provider: 'github', repository: 'amergis/MaxView' },
    }));
    mockGetGithubPullRequestStatus.mockResolvedValue(hostStatus);

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary?.prStatus).toBe(expected);
    if (hostStatus === 'merged') {
      expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
        currentRunPrStatus: 'merged',
      }));
    }
  });

  it('BR-006 / TBI-006 DoD-1: cached merged status skips the host lookup', async () => {
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({
      currentRunPrUrl: githubPrUrl,
      currentRunPrStatus: 'merged',
    }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({
      status: 'completed',
      cloudPrUrl: githubPrUrl,
      cloudPrStatus: 'merged',
      executionSnapshot: { provider: 'github', repository: 'amergis/MaxView' },
    }));

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary?.prStatus).toBe('merged');
    expect(mockGetGithubPullRequestStatus).not.toHaveBeenCalled();
    expect(mockGetAdoPullRequestStatus).not.toHaveBeenCalled();
  });

  it.each([
    ['malformed URL', 'not-a-pr-url', undefined],
    ['host failure', githubPrUrl, new Error('GitHub unavailable')],
  ])('BR-006 / VT-05: %s returns the cached last-known status', async (_case, prUrl, failure) => {
    const warning = jest.spyOn(console, 'warn').mockImplementation();
    mockDevSessionFindFirst.mockResolvedValue(linkableSession({
      currentRunPrUrl: prUrl,
      currentRunPrStatus: 'open',
    }));
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({
      status: 'completed',
      executionSnapshot: { provider: 'github', repository: 'amergis/MaxView' },
    }));
    if (failure) mockGetGithubPullRequestStatus.mockRejectedValue(failure);

    const summary = await getCloudAgentRunStatus(SESSION_ID, USER_ID, makeDeps());

    expect(summary?.prStatus).toBe('open');
    expect(warning).toHaveBeenCalledWith(
      '[cloud-agent] PR status refresh failed',
      expect.any(String),
    );
    warning.mockRestore();
  });
});

describe('applyCloudAgentCompletion check forwarding (TBI-005 DoD-0; TBI-005 NFR)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'completed' }) });
    mockDevSessionFindFirst.mockResolvedValue(linkableSession());
    mockAgentRunFindFirst.mockResolvedValue(linkableRun({ status: 'completed' }));
    mockLinkWorkItemToPullRequest.mockResolvedValue({ mechanism: 'ab-mention', verified: true });
    mockPersistLeftoverWork.mockResolvedValue({ firstWrite: true });
    mockWriteLeftoverWorkToAdo.mockResolvedValue(undefined);
  });

  it('TBI-005 DoD-0: Given a completion reports suite outcomes, when it is applied, then the results are forwarded to the terminal write', async () => {
    const checkResults = [passedCheck('unit'), failedCheck('e2e'), passedCheck('wcag')];

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: 'https://pr/5',
      checkResults,
    }, makeDeps());

    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
      checkResults,
    }));
  });

  it('TBI-005 NFR / PBI-006 AC-1: Given row failures are reported, when the completion is applied, then the PR url is still written to the session', async () => {
    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: 'https://pr/6',
      checkResults: [failedCheck('unit'), failedCheck('e2e'), failedCheck('wcag')],
    }, makeDeps());

    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      currentRunPrUrl: 'https://pr/6',
    }));
    expect(mockUpdateWhere).toHaveBeenCalled();
  });

  it('TBI-005 DoD-0: Given no structured results are available, when the completion is applied, then no check results are forwarded', async () => {
    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: null,
    }, makeDeps());

    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.not.objectContaining({
      checkResults: expect.anything(),
    }));
  });

  it('TBI-007 DoD-0: persists a summary from checks, PR, and incomplete criteria', async () => {
    const checkResults = [failedCheck('e2e'), passedCheck('wcag')];
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: linkableRun({ status: 'completed', checkResults }),
    });

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: null,
      checkResults,
      incompleteAcceptanceCriteria: ['AC-7'],
    }, makeDeps());

    const summary = {
      failingChecks: ['e2e'],
      missingPr: true,
      incompleteAcceptanceCriteria: ['AC-7'],
    };
    expect(mockPersistLeftoverWork).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      project: 'MaxView',
      summary,
    });
    expect(mockWriteLeftoverWorkToAdo).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      project: 'MaxView',
      workItemId: 42,
      runId: RUN_ID,
      summary,
    });
  });

  it('PBI-008 AC-2: clean completion persists null and makes no ADO call', async () => {
    const checkResults = [passedCheck('unit'), passedCheck('e2e'), passedCheck('wcag')];
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: linkableRun({ status: 'completed', checkResults }),
    });

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: 'https://pr/clean',
      checkResults,
      incompleteAcceptanceCriteria: [],
    }, makeDeps());

    expect(mockPersistLeftoverWork).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      project: 'MaxView',
      summary: null,
    });
    expect(mockWriteLeftoverWorkToAdo).not.toHaveBeenCalled();
  });

  it('TBI-007 DoD-2: sequential retry does not append ADO when leftover persist is not firstWrite', async () => {
    mockPersistLeftoverWork.mockResolvedValue({ firstWrite: false });
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: linkableRun({
        status: 'completed',
        checkResults: [failedCheck('unit')],
      }),
    });

    await applyCloudAgentCompletion({
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed',
      prUrl: 'https://pr/retry',
      checkResults: [failedCheck('unit')],
    }, makeDeps());

    expect(mockPersistLeftoverWork).toHaveBeenCalled();
    expect(mockWriteLeftoverWorkToAdo).not.toHaveBeenCalled();
  });

  it('TBI-007 DoD-2: simultaneous completion callbacks append ADO only for the persist winner', async () => {
    mockPersistLeftoverWork
      .mockResolvedValueOnce({ firstWrite: true })
      .mockResolvedValueOnce({ firstWrite: false });
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: linkableRun({
        status: 'completed',
        checkResults: [failedCheck('e2e')],
      }),
    });
    const payload = {
      runId: RUN_ID,
      sessionId: SESSION_ID,
      project: 'MaxView',
      status: 'completed' as const,
      prUrl: null,
      checkResults: [failedCheck('e2e')],
    };

    await Promise.all([
      applyCloudAgentCompletion(payload, makeDeps()),
      applyCloudAgentCompletion(payload, makeDeps()),
    ]);

    expect(mockPersistLeftoverWork).toHaveBeenCalledTimes(2);
    expect(mockWriteLeftoverWorkToAdo).toHaveBeenCalledTimes(1);
  });
});

describe('reconcileRunningCloudAgentRuns', () => {
  const PR_URL = 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/9';
  let setImmediateSpy: jest.SpyInstance;

  function mockLiveRows(rows: unknown[]) {
    const { db: mockedDb } = jest.requireMock('../db/drizzle') as {
      db: { select: jest.Mock };
    };
    mockedDb.select.mockReturnValue({
      from: () => ({
        where: jest.fn().mockResolvedValue(rows),
      }),
    });
  }

  function liveExecution(overrides: Record<string, unknown> = {}) {
    return {
      id: RUN_ID,
      projectId: 'MaxView',
      threadId: SESSION_ID,
      devSessionId: SESSION_ID,
      cloudAgentIdentity: 'container-agent-exec-1',
      dispatchMessageId: 'cursor-run-1',
      ...overrides,
    };
  }

  function observation(overrides: Record<string, unknown> = {}) {
    return {
      status: 'running',
      prUrl: null,
      resultText: null,
      branchName: 'feature/apex-42-abc123',
      baseBranch: 'main',
      summary: null,
      ...overrides,
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    const { db: mockedDb } = jest.requireMock('../db/drizzle') as {
      db: { select: jest.Mock };
    };
    mockedDb.select.mockReset();
    setImmediateSpy = jest.spyOn(global, 'setImmediate').mockImplementation(
      (() => ({})) as unknown as typeof setImmediate,
    );
    mockMarkTerminal.mockResolvedValue({
      ok: true,
      run: run({
        status: 'completed',
        devSessionId: SESSION_ID,
        executionSnapshot: { provider: 'ado', repository: 'MaxView' },
      }),
    });
    mockDevSessionFindFirst.mockResolvedValue(session({ workItemId: 123 }));
    mockPersistLeftoverWork.mockResolvedValue({ firstWrite: true });
    mockLinkWorkItemToPullRequest.mockResolvedValue({ mechanism: 'native-link', verified: true });
    mockAlignCloudAgentPullRequest.mockResolvedValue(undefined);
    mockGetAdoPullRequestStatus.mockResolvedValue('open');
  });

  afterEach(() => {
    setImmediateSpy.mockRestore();
  });

  it.each([null, 'https://github.com/acme/other-repo/pull/42'])(
    'does not complete GitHub issue delivery without a matching pull request (%s)', async (prUrl) => {
      const executionSnapshot = {
        provider: 'github', repository: 'acme/Apex',
        cloudAgent: { delivery: 'github-issue', opensPullRequest: true, baseBranch: 'release' },
      };
      mockLiveRows([liveExecution({ projectId: 'Apex', executionSnapshot })]);
      mockMarkTerminal.mockResolvedValue({ ok: true, run: run({ status: 'failed', executionSnapshot }) });
      mockDevSessionFindFirst.mockResolvedValue(session({ project: 'Apex', workItemId: null }));
      const deps = makeDeps({
        getCloudAgentRun: jest.fn().mockResolvedValue(observation({ status: 'finished', noChanges: !prUrl, prUrl })),
      });

      await reconcileRunningCloudAgentRuns(deps);

      expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({ status: 'failed', detail: expect.stringContaining('acme/Apex') }));
      expect(deps.findWorkItemPullRequest).not.toHaveBeenCalled();
      expect(deps.openCloudAgentPullRequest).not.toHaveBeenCalled();
      expect(deps.linkWorkItemToPullRequest).not.toHaveBeenCalled();
      expect(deps.writeLeftoverWorkToAdo).not.toHaveBeenCalled();
      expect(deps.transitionWorkItemForPullRequest).not.toHaveBeenCalled();
    },
  );

  it('completes a finished run when Azure DevOps already has the pull request', async () => {
    mockLiveRows([liveExecution({
      executionSnapshot: {
        repository: 'MaxView',
        cloudAgent: { workItemId: 11855, branchName: 'bug/11855-timecards', baseBranch: 'development' },
      },
    })]);
    const findWorkItemPullRequest = jest.fn().mockResolvedValue(
      'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/11855',
    );
    await reconcileRunningCloudAgentRuns(makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue(observation({
        status: 'running',
        agentFinished: true,
        prUrl: null,
      })),
      findWorkItemPullRequest,
    }));

    expect(findWorkItemPullRequest).toHaveBeenCalledWith({
      project: 'MaxView',
      repo: 'MaxView',
      workItemId: 11855,
      sourceBranch: 'bug/11855-timecards',
    });
    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
    }));
  });

  it('completes a finished execution from its log line and frees the slot', async () => {
    mockLiveRows([liveExecution()]);
    const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
      status: 'finished',
      prUrl: PR_URL,
    }));
    const openCloudAgentPullRequest = jest.fn();

    await reconcileRunningCloudAgentRuns(makeDeps({
      getCloudAgentRun,
      openCloudAgentPullRequest,
    }));

    expect(getCloudAgentRun).toHaveBeenCalledWith({
      project: 'MaxView',
      cloudAgentId: 'container-agent-exec-1',
      cursorRunId: 'cursor-run-1',
    });
    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
      dispatchMessageId: 'cursor-run-1',
    }));
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({
      cloudPrUrl: PR_URL,
    }));
    expect(setImmediateSpy).toHaveBeenCalled();
  });

  it('leaves a succeeded execution alone when the branch was pushed and the pull request is missing', async () => {
    mockLiveRows([liveExecution()]);
    const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
      status: 'finished',
      prUrl: null,
      branchName: 'feature/apex-42-abc123',
    }));
    const openCloudAgentPullRequest = jest.fn();

    await reconcileRunningCloudAgentRuns(makeDeps({
      getCloudAgentRun,
      openCloudAgentPullRequest,
    }));

    expect(mockMarkTerminal).not.toHaveBeenCalled();
    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
  });

  it('completes a pushed branch with no pull request once the wait for Cursor runs out', async () => {
    mockLiveRows([liveExecution({
      executionSnapshot: {
        provider: 'ado',
        repository: 'MaxView',
        cloudAgent: {
          workItemId: 42,
          baseBranch: 'main',
          pullRequestPendingSince: new Date(Date.now() - 11 * 60_000).toISOString(),
        },
      },
    })]);
    const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
      status: 'finished',
      prUrl: null,
      branchName: 'feature/apex-42-abc123',
    }));

    await reconcileRunningCloudAgentRuns(makeDeps({ getCloudAgentRun }));

    expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
      status: 'completed',
      dispatchMessageId: 'cursor-run-1',
    }));
  });

  describe('Playbook runs, where Apex opens the pull request as the Playbook author', () => {
    function playbookExecution() {
      return liveExecution({
        executionSnapshot: {
          provider: 'ado',
          repository: 'MaxView',
          cloudAgent: {
            workItemId: 42,
            workItemTitle: 'Add search',
            workItemType: 'Feature',
            branchName: 'feat/42-add-search',
            baseBranch: 'main',
            pullRequestAuthorId: 'author-oid',
          },
        },
      });
    }

    it('opens the pull request with the author token once the branch is pushed', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: 'feat/42-add-search',
        resultText: 'Done.\n<pr-description>Adds search.</pr-description>',
      }));
      const openCloudAgentPullRequest = jest.fn().mockResolvedValue(PR_URL);
      const getStoredAdoTokenForUser = jest.fn().mockResolvedValue('author-token');

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest,
        getStoredAdoTokenForUser,
      }));

      expect(getStoredAdoTokenForUser).toHaveBeenCalledWith('author-oid');
      expect(openCloudAgentPullRequest).toHaveBeenCalledWith(expect.objectContaining({
        project: 'MaxView',
        repo: 'MaxView',
        sourceBranch: 'feat/42-add-search',
        targetBranch: 'main',
        workItemId: 42,
        adoUserToken: 'author-token',
        summary: expect.stringContaining('<pr-description>Adds search.</pr-description>'),
      }));
      expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
        status: 'completed',
      }));
      const prWrite = mockUpdateSet.mock.invocationCallOrder[
        mockUpdateSet.mock.calls.findIndex((call) =>
          (call[0] as { cloudPrUrl?: string }).cloudPrUrl === PR_URL)
      ];
      expect(prWrite).toBeLessThan(mockMarkTerminal.mock.invocationCallOrder[0]);
      expect(mockCreateNotification).not.toHaveBeenCalled();
    });

    it('opens the pull request on the planned branch when Cursor reports none', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: null,
      }));
      const openCloudAgentPullRequest = jest.fn().mockResolvedValue(PR_URL);

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest,
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));

      expect(openCloudAgentPullRequest).toHaveBeenCalledWith(expect.objectContaining({
        sourceBranch: 'feat/42-add-search',
        adoUserToken: 'author-token',
      }));
      expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
        status: 'completed',
      }));
    });

    it('opens the pull request when Cursor reports no changes but the planned branch has commits', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: null,
        noChanges: true,
      }));
      const openCloudAgentPullRequest = jest.fn().mockResolvedValue(PR_URL);
      const getBranchAheadCount = jest.fn().mockResolvedValue(1);
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest,
        getBranchAheadCount,
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));
      warn.mockRestore();

      expect(getBranchAheadCount).toHaveBeenCalledWith({
        project: 'MaxView',
        repo: 'MaxView',
        branch: 'feat/42-add-search',
        targetBranch: 'main',
      });
      expect(openCloudAgentPullRequest).toHaveBeenCalledWith(expect.objectContaining({
        sourceBranch: 'feat/42-add-search',
        targetBranch: 'main',
        adoUserToken: 'author-token',
      }));
      expect(mockMarkTerminal).toHaveBeenCalledWith(RUN_ID, expect.objectContaining({
        status: 'completed',
      }));
    });

    it.each([
      ['has no commits ahead of the target', 0],
      ['is not on the remote', null],
    ])('opens no pull request when Cursor reports no changes and the branch %s', async (_name, ahead) => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: null,
        noChanges: true,
      }));
      const openCloudAgentPullRequest = jest.fn();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest,
        getBranchAheadCount: jest.fn().mockResolvedValue(ahead),
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));
      warn.mockRestore();

      expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    });

    it('opens no pull request when the branch check itself fails and Cursor reports no changes', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: null,
        noChanges: true,
      }));
      const openCloudAgentPullRequest = jest.fn();
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest,
        getBranchAheadCount: jest.fn().mockRejectedValue(new Error('TF401019')),
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));
      warn.mockRestore();

      expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    });

    it('opens it with the service account and tells the author when their token no longer redeems', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: 'feat/42-add-search',
      }));
      const openCloudAgentPullRequest = jest.fn().mockResolvedValue(PR_URL);

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest,
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue(null),
      }));

      expect(openCloudAgentPullRequest).toHaveBeenCalledWith(expect.objectContaining({
        adoUserToken: null,
        allowServiceAccount: true,
      }));
      expect(mockCreateNotification).toHaveBeenCalledWith(
        'author-oid',
        {
          type: 'system',
          title: 'Sign in to Apex to own your Playbook pull requests',
          body: 'A Playbook pull request was opened by the Apex service account because your Azure DevOps sign-in has expired. Open Apex to renew it.',
          link: '/playbooks',
        },
        { dedupeKey: `pr-author-fallback:${RUN_ID}` },
      );
    });

    it('names My Work in the sign-in notice when that feature started the run', async () => {
      mockLiveRows([liveExecution({
        executionSnapshot: {
          provider: 'ado',
          repository: 'MaxView',
          cloudAgent: {
            workItemId: 42,
            branchName: 'feat/42-add-search',
            baseBranch: 'main',
            pullRequestAuthorId: 'author-oid',
            delivery: 'implementation',
          },
        },
      })]);
      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun: jest.fn().mockResolvedValue(observation({
          status: 'finished',
          branchName: 'feat/42-add-search',
        })),
        openCloudAgentPullRequest: jest.fn().mockResolvedValue(PR_URL),
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue(null),
      }));

      expect(mockCreateNotification).toHaveBeenCalledWith(
        'author-oid',
        expect.objectContaining({
          title: 'Sign in to Apex to own your My Work pull requests',
          link: '/my-work',
        }),
        { dedupeKey: `pr-author-fallback:${RUN_ID}` },
      );
    });

    it('adds the project required reviewers when Apex opens the pull request', async () => {
      mockLiveRows([playbookExecution()]);
      (getSkillConfig as jest.Mock).mockResolvedValueOnce({ id: 'settings-1' });
      (getCloudAgentDelivery as jest.Mock).mockResolvedValueOnce({
        targetBranch: 'develop',
        requiredReviewers: ['Release Approvers'],
      });
      const openCloudAgentPullRequest = jest.fn().mockResolvedValue(PR_URL);

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun: jest.fn().mockResolvedValue(observation({
          status: 'finished',
          branchName: 'feat/42-add-search',
        })),
        openCloudAgentPullRequest,
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));

      expect(openCloudAgentPullRequest).toHaveBeenCalledWith(expect.objectContaining({
        targetBranch: 'develop',
        adoUserToken: 'author-token',
        requiredReviewers: ['Release Approvers'],
      }));
    });

    it('keeps waiting when the pull request could not be opened', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: 'feat/42-add-search',
      }));

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest: jest.fn().mockRejectedValue(new Error('TF401019')),
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));

      expect(mockMarkTerminal).not.toHaveBeenCalled();
    });

    it('keeps waiting when Cursor reports no branch and the pull request could not be opened', async () => {
      mockLiveRows([playbookExecution()]);
      const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
        status: 'finished',
        branchName: null,
      }));

      await reconcileRunningCloudAgentRuns(makeDeps({
        getCloudAgentRun,
        openCloudAgentPullRequest: jest.fn().mockRejectedValue(new Error('TF401019')),
        getStoredAdoTokenForUser: jest.fn().mockResolvedValue('author-token'),
      }));

      expect(mockMarkTerminal).not.toHaveBeenCalled();
    });
  });

  it('leaves a still-running execution alone', async () => {
    mockLiveRows([liveExecution()]);
    const getCloudAgentRun = jest.fn().mockResolvedValue(observation());
    const openCloudAgentPullRequest = jest.fn();

    await reconcileRunningCloudAgentRuns(makeDeps({
      getCloudAgentRun,
      openCloudAgentPullRequest,
    }));

    expect(getCloudAgentRun).toHaveBeenCalledTimes(1);
    expect(mockMarkTerminal).not.toHaveBeenCalled();
    expect(openCloudAgentPullRequest).not.toHaveBeenCalled();
    expect(mockPersistLeftoverWork).not.toHaveBeenCalled();
    expect(setImmediateSpy).not.toHaveBeenCalled();
  });

  it('does not write a run again after it has left the live set', async () => {
    const getCloudAgentRun = jest.fn().mockResolvedValue(observation({
      status: 'finished',
      prUrl: PR_URL,
    }));
    const deps = makeDeps({ getCloudAgentRun });

    mockLiveRows([liveExecution()]);
    await reconcileRunningCloudAgentRuns(deps);
    mockLiveRows([]);
    await reconcileRunningCloudAgentRuns(deps);

    expect(mockMarkTerminal).toHaveBeenCalledTimes(1);
    expect(mockPersistLeftoverWork).toHaveBeenCalledTimes(1);
  });

  it('does not write side effects when completion loses the terminal race', async () => {
    mockLiveRows([liveExecution()]);
    mockMarkTerminal.mockResolvedValue({
      ok: false,
      conflict: true,
      run: run({ status: 'completed', devSessionId: SESSION_ID }),
      reason: 'already_terminal:completed',
    });

    await reconcileRunningCloudAgentRuns(makeDeps({
      getCloudAgentRun: jest.fn().mockResolvedValue(observation({
        status: 'finished',
        prUrl: PR_URL,
      })),
    }));

    expect(mockMarkTerminal).toHaveBeenCalledTimes(1);
    expect(mockPersistLeftoverWork).not.toHaveBeenCalled();
    expect(mockUpdateSet).toHaveBeenCalledTimes(1);
    expect(mockUpdateSet).toHaveBeenCalledWith(expect.objectContaining({ cloudPrUrl: PR_URL }));
    expect(mockUpdateSet).not.toHaveBeenCalledWith(expect.objectContaining({ cloudPrStatus: expect.anything() }));
    expect(setImmediateSpy).not.toHaveBeenCalled();
  });

  it('continues with the next execution when one Azure read fails', async () => {
    mockLiveRows([
      liveExecution(),
      liveExecution({ id: 'run-2', dispatchMessageId: 'cursor-run-2' }),
    ]);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const getCloudAgentRun = jest.fn()
      .mockRejectedValueOnce(new Error('execution logs unavailable'))
      .mockResolvedValueOnce(observation({ status: 'failed', resultText: 'Container CLI run failed.' }));

    await reconcileRunningCloudAgentRuns(makeDeps({ getCloudAgentRun }));

    expect(mockMarkTerminal).toHaveBeenCalledTimes(1);
    expect(mockMarkTerminal).toHaveBeenCalledWith('run-2', expect.objectContaining({
      status: 'failed',
      detail: 'Container CLI run failed.',
      dispatchMessageId: 'cursor-run-2',
    }));
    warn.mockRestore();
  });
});

describe('warmContinuationForWorkItem', () => {
  const snapshot = {
    skillPath: '.cursor/skills/implement/SKILL.md',
    model: 'claude-sonnet',
    cloudAgent: { branchName: 'feature/wi-42-add-export' },
  };
  const source = {
    cloudAgentIdentity: 'agent-42',
    executionSnapshot: snapshot as never,
  };

  it('continues the earlier cloud agent on its branch when skill and model match', () => {
    expect(warmContinuationForWorkItem({
      source,
      skillPath: '.cursor/skills/implement/SKILL.md',
      model: 'claude-sonnet',
    })).toEqual({ ok: true, cloudAgentId: 'agent-42', branchName: 'feature/wi-42-add-export' });
  });

  it('starts a new agent when the skill or model changed', () => {
    expect(warmContinuationForWorkItem({
      source,
      skillPath: '.cursor/skills/other/SKILL.md',
      model: 'claude-sonnet',
    })).toEqual({ ok: false, reason: 'the skill or model changed' });
    expect(warmContinuationForWorkItem({
      source,
      skillPath: '.cursor/skills/implement/SKILL.md',
      model: 'gpt-5',
    })).toEqual({ ok: false, reason: 'the skill or model changed' });
  });

  it('starts a new agent when the run never got a cloud agent', () => {
    expect(warmContinuationForWorkItem({
      source: { cloudAgentIdentity: null, executionSnapshot: snapshot as never },
      skillPath: snapshot.skillPath,
      model: snapshot.model,
    })).toEqual({ ok: false, reason: 'the run has no cloud agent' });
  });

  it('starts a new agent when the run has no saved branch', () => {
    expect(warmContinuationForWorkItem({
      source: {
        cloudAgentIdentity: 'agent-42',
        executionSnapshot: { ...snapshot, cloudAgent: {} } as never,
      },
      skillPath: snapshot.skillPath,
      model: snapshot.model,
    })).toEqual({ ok: false, reason: 'the run has no branch' });
  });
});
