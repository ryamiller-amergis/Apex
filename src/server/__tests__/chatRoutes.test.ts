/**
 * Integration-style tests for the /api/chat routes.
 *
 * - All service dependencies are mocked so no real DB or agent runner is used.
 * - The RBAC middleware is mocked with a controllable pass/block flag so each
 *   test suite can verify both the happy path and the 403 gate.
 */
import request from 'supertest';
import express, { type NextFunction, type Request, type Response } from 'express';

// ── Controllable permission flag ───────────────────────────────────────────────
// Must start with 'mock' so Jest's hoist transform allows the factory to
// reference it before the let declaration executes.
let mockPermissionGranted = true;
const mockGetAdoTokenForUser = jest.fn();
const mockReleaseAdoWriteTurn = jest.fn();
const mockRegisterChatAdoWriteTurn = jest
  .fn()
  .mockResolvedValue(mockReleaseAdoWriteTurn);

jest.mock('../middleware/rbac', () => ({
  requirePermission: (..._keys: string[]) =>
    (_req: Request, res: Response, next: NextFunction) => {
      if (mockPermissionGranted) {
        next();
      } else {
        res.status(403).json({ error: 'Forbidden', missing: _keys });
      }
    },
  requireAnyPermission: (..._keys: string[]) =>
    (_req: Request, _res: Response, next: NextFunction) => next(),
  attachPermissions: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

jest.mock('../services/chatAgentService', () => ({
  createThread: jest.fn(),
  getThread: jest.fn(),
  getThreadAsync: jest.fn(),
  listThreadSummaries: jest.fn().mockResolvedValue([]),
  searchThreadSummaries: jest.fn().mockResolvedValue([]),
  sendMessage: jest.fn(),
  subscribeToThread: jest.fn().mockReturnValue(() => {}),
  cancelRun: jest.fn(),
  recoverStaleRunningThread: jest.fn().mockResolvedValue('idle'),
  isExplicitAdoWriteIntent: jest.fn((text: string) =>
    !/^\s*(how|why|what|explain|describe)\b/i.test(text) &&
    /\b(create|update|comment|re-?parent)\b/i.test(text) &&
    /\b(ado|work item|pbi|epic)\b/i.test(text),
  ),
  skillRequiresAdoOperations: jest.fn(
    (skillPath?: string | null, skillName?: string | null) => {
      const normalized = `${skillPath ?? ''} ${skillName ?? ''}`
        .replace(/\\/g, '/')
        .toLowerCase()
        .replace(/\s+/g, '-');
      return [
        'scrum-assistant',
        'scrum-helper',
        'scrum-master-health',
        'daily-standup',
      ].some((marker) => normalized.includes(marker));
    },
  ),
  permanentlyDeleteThread: jest.fn(),
  readOutputPrd: jest.fn().mockReturnValue(null),
  writeOutputPrd: jest.fn(),
  readOutputBacklog: jest.fn().mockReturnValue(null),
  isPrdReady: jest.fn().mockReturnValue(false),
  isRepositoryReadingChatCaller: jest.fn().mockReturnValue(true),
  resolveGroundingCallerKey: jest.fn().mockReturnValue('agent-home'),
}));

const mockResolveSkillConfig = jest.fn();
jest.mock('../services/projectSettingsService', () => ({
  resolveSkillConfig: (...args: unknown[]) => mockResolveSkillConfig(...args),
}));

jest.mock('../services/wikiCatalog', () => ({
  saveWikiPage: jest.fn(),
}));

const mockIsBackgroundWorkflowThread = jest.fn().mockResolvedValue(false);
jest.mock('../services/chatThreadRepository', () => ({
  toggleFlag: jest.fn(),
  isBackgroundWorkflowThread: (...args: unknown[]) => mockIsBackgroundWorkflowThread(...args),
}));

jest.mock('../services/pgNotifyService', () => ({
  RUN_EVENT_SOURCE_INSTANCE: 'worker-a',
  replayRunEvents: jest.fn().mockResolvedValue([]),
  replayRunEventPage: jest.fn().mockResolvedValue({
    events: [],
    nextEventId: null,
    hasMore: false,
  }),
  subscribeRunEvents: jest.fn().mockReturnValue(() => {}),
}));

const mockLiveSubscribe = jest.fn().mockReturnValue(() => {});
jest.mock('../services/interactiveLiveBus', () => ({
  interactiveLiveBus: {
    subscribe: (...args: unknown[]) => mockLiveSubscribe(...args),
    publish: jest.fn(),
    isEnabled: jest.fn().mockReturnValue(false),
    init: jest.fn(),
    shutdown: jest.fn(),
  },
}));

jest.mock('../services/featureFlagService', () => ({
  isFeatureEnabled: jest.fn().mockResolvedValue(false),
}));

const mockGetMenuConfig = jest.fn();
jest.mock('../services/menuSettingsService', () => ({
  getMenuConfig: (...args: unknown[]) => mockGetMenuConfig(...args),
}));

const mockAssertCallerCanUseMcpServer = jest.fn();
jest.mock('../services/mcpServerReadService', () => ({
  assertCallerCanUseMcpServer: (...args: unknown[]) =>
    mockAssertCallerCanUseMcpServer(...args),
}));

const mockGetUserPermissions = jest.fn().mockResolvedValue(new Set(['mcp-servers:view']));
jest.mock('../services/rbacService', () => ({
  getUserPermissions: (...args: unknown[]) => mockGetUserPermissions(...args),
}));

const mockDurableRetry = jest.fn();
jest.mock('../services/durableInteractiveTurnService', () => {
  class DurableInteractiveTurnError extends Error {
    constructor(
      readonly code: string,
      readonly status: number,
    ) {
      super(code);
      this.name = 'DurableInteractiveTurnError';
    }
  }
  return {
    DurableInteractiveTurnError,
    durableInteractiveTurnService: {
      retry: (...args: unknown[]) => mockDurableRetry(...args),
    },
  };
});

jest.mock('../utils/requestUser', () => ({
  getUserId: jest.fn().mockReturnValue('user-1'),
}));

jest.mock('../services/adoUserToken', () => ({
  getAdoTokenForUser: (...args: unknown[]) =>
    mockGetAdoTokenForUser(...args),
}));

jest.mock('../services/chatAdoWriteAuth', () => ({
  registerChatAdoWriteTurn: (...args: unknown[]) =>
    mockRegisterChatAdoWriteTurn(...args),
}));

let mockIsSuperAdmin = false;
jest.mock('../utils/superAdmin', () => ({
  isSuperAdminRequest: jest.fn(() => mockIsSuperAdmin),
}));

const mockGetUserGroupIds = jest.fn().mockResolvedValue([]);
jest.mock('../services/groupService', () => ({
  getUserGroupIds: (...args: unknown[]) => mockGetUserGroupIds(...args),
}));

const mockResolveThreadAccess = jest.fn();
const mockCanWriteThread = jest.fn();
const mockPrepareAssistedInterviewTurn = jest.fn().mockResolvedValue({ internalContext: null });
const mockPrepareAutonomousInterviewTurn = jest.fn().mockResolvedValue({ internalContext: null });

jest.mock('../services/interviewOrchestratorService', () => ({
  prepareAssistedInterviewTurn: (...args: unknown[]) => mockPrepareAssistedInterviewTurn(...args),
  prepareAutonomousInterviewTurn: (...args: unknown[]) => mockPrepareAutonomousInterviewTurn(...args),
}));

jest.mock('../services/threadAccessService', () => ({
  resolveThreadAccess: (...args: unknown[]) => mockResolveThreadAccess(...args),
  canWriteThread: (...args: unknown[]) => mockCanWriteThread(...args),
}));

import chatRouter, {
  buildStreamStatusEvent,
  buildRunStatusResponse,
  formatRunEventSse,
  shouldAssignRunEventSseId,
  shouldForwardPgRunEvent,
} from '../routes/chat';
import * as chatAgentService from '../services/chatAgentService';
import { isFeatureEnabled } from '../services/featureFlagService';
import { McpServerError } from '../services/mcpServerErrors';
import type {
  AgentRunEventEnvelope,
  ChatThread,
  ChatThreadSearchResult,
  ChatThreadSummary,
} from '../../shared/types/chat';

const mockChatService = chatAgentService as jest.Mocked<typeof chatAgentService>;

// ── App factory ────────────────────────────────────────────────────────────────

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    (req as Request & { user?: { profile: { oid: string } } }).user = {
      profile: { oid: 'user-1' },
    };
    next();
  });
  app.use('/api/chat', chatRouter);
  return app;
}

describe('chat run-event SSE transport', () => {
  const envelope = {
    eventId: 'event-1',
    threadId: 'thread-1',
    runId: 'run-1',
    sourceInstance: 'worker-a',
    sequence: 1,
    timestamp: '2026-07-14T12:00:00.000Z',
    type: 'status',
    phase: 'implementation',
    status: 'running',
    detail: 'Implementing',
    event: { type: 'status', status: 'running' },
  } as AgentRunEventEnvelope;

  it('writes the durable event id as the SSE id', () => {
    expect(formatRunEventSse(envelope)).toBe(
      `id: event-1\ndata: ${JSON.stringify({
        ...envelope.event,
        runId: 'run-1',
        eventTimestamp: envelope.timestamp,
        semanticPhase: 'implementation',
        semanticStatus: 'running',
        semanticDetail: 'Implementing',
      })}\n\n`,
    );
  });

  it('suppresses the owner worker PostgreSQL echo', () => {
    expect(shouldForwardPgRunEvent(envelope, 'worker-a')).toBe(false);
    expect(shouldForwardPgRunEvent({ ...envelope, sourceInstance: 'worker-b' }, 'worker-a')).toBe(true);
  });

  it('assigns reconnect cursors only to persisted run events', () => {
    expect(shouldAssignRunEventSseId(envelope)).toBe(true);
    expect(shouldAssignRunEventSseId({
      ...envelope,
      type: 'token',
      event: { type: 'token', text: 'ephemeral' },
    })).toBe(false);
    expect(shouldAssignRunEventSseId({
      ...envelope,
      type: 'token',
      event: {
        type: 'token',
        text: 'durable',
        streamOffset: 0,
        streamEndOffset: 7,
      },
    })).toBe(true);
    expect(shouldAssignRunEventSseId({
      ...envelope,
      type: 'token',
      event: {
        type: 'token',
        text: 'bad',
        streamOffset: -1,
        streamEndOffset: 0,
      },
    })).toBe(false);
    expect(shouldAssignRunEventSseId({
      ...envelope,
      type: 'token',
      event: {
        type: 'token',
        text: 'bad',
        streamOffset: Number.NaN,
        streamEndOffset: 0,
      },
    })).toBe(false);
  });

  it('PBI-002 AC-0 advertises event-driven authority in the initial stream status', () => {
    expect(buildStreamStatusEvent('running', true)).toEqual({
      type: 'status',
      status: 'running',
      eventDrivenTermination: true,
    });
    expect(buildStreamStatusEvent('running', false)).toEqual({
      type: 'status',
      status: 'running',
      eventDrivenTermination: false,
    });
  });

  it('exposes watchdog health and persisted progress without using heartbeat as progress', () => {
    const now = Date.parse('2026-07-14T12:10:00.000Z');
    expect(buildRunStatusResponse({
      id: 'run-1',
      status: 'running',
      lastError: 'No meaningful progress for more than 2 minutes',
      createdAt: '2026-07-14T12:00:00.000Z',
      startedAt: '2026-07-14T12:00:00.000Z',
      heartbeatAt: '2026-07-14T12:09:59.000Z',
      progressAt: '2026-07-14T12:05:00.000Z',
      progressLabel: 'Running focused tests',
      progressPhase: 'testing',
      timeoutAt: '2026-07-14T14:00:00.000Z',
    }, now, {
      heartbeatTimeoutMs: 5 * 60_000,
      queuedTimeoutMs: 90_000,
      progressStaleMs: 2 * 60_000,
      progressAbortMs: 10 * 60_000,
      inFlightToolMaxMs: 15 * 60_000,
      longRunMs: 30 * 60_000,
      hardLimitMs: 2 * 60 * 60_000,
    })).toMatchObject({
      runId: 'run-1',
      health: 'progress_stale',
      progressAt: '2026-07-14T12:05:00.000Z',
      progressLabel: 'Running focused tests',
      progressPhase: 'testing',
      elapsedMs: 10 * 60_000,
    });
  });
});

// ── Permission gate: chat:view ─────────────────────────────────────────────────

describe('chat routes — chat:view permission gate', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockChatService.listThreadSummaries.mockResolvedValue([]);
  });

  it('passes through to the handler when the user has chat:view', async () => {
    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 403 when the user lacks chat:view', async () => {
    mockPermissionGranted = false;

    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'Forbidden', missing: ['chat:view'] });
  });

  it('gates every sub-route — POST /threads also returns 403 without permission', async () => {
    mockPermissionGranted = false;

    const res = await request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { project: 'proj', repo: 'repo' } });

    expect(res.status).toBe(403);
  });
});

// ── Handler behaviour (with permission) ───────────────────────────────────────

describe('GET /api/chat/threads', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
  });

  it('returns 200 with an empty thread list', async () => {
    mockChatService.listThreadSummaries.mockResolvedValue([]);

    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 500 when listThreadSummaries throws', async () => {
    mockChatService.listThreadSummaries.mockRejectedValue(new Error('DB error'));

    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(500);
  });
});

describe('GET /api/chat/threads — search (PBI-001)', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockChatService.listThreadSummaries.mockResolvedValue([]);
    mockChatService.searchThreadSummaries.mockResolvedValue([]);
  });

  it('AC-0 / TC-PBI-001-001: q>=2 returns matching threads with match context', async () => {
    mockChatService.searchThreadSummaries.mockResolvedValue([
      {
        id: 't-notif',
        userId: 'user-1',
        title: 'Notifications',
        status: 'idle',
        kickoff: { project: 'Apex', repo: 'AI-Pilot' },
        flagged: false,
        createdAt: '2026-07-01T00:00:00.000Z',
        lastActivityAt: '2026-07-10T00:00:00.000Z',
        titleOnly: false,
        match: {
          messageId: 'msg-1',
          role: 'agent',
          snippet: '...use in-app notifications for this...',
          matchedAt: '2026-07-10T12:00:00.000Z',
        },
      },
    ] as ChatThreadSearchResult[]);

    const res = await request(buildApp()).get('/api/chat/threads?q=notif');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].match).toMatchObject({
      messageId: 'msg-1',
      role: 'agent',
      matchedAt: '2026-07-10T12:00:00.000Z',
    });
    expect(res.body[0].match.snippet.toLowerCase()).toContain('notif');
    expect(mockChatService.searchThreadSummaries).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ term: 'notif' }),
    );
    expect(mockChatService.listThreadSummaries).not.toHaveBeenCalled();
  });

  it('AC-1 / TC-PBI-001-002: search failure returns non-2xx with no partial body', async () => {
    mockChatService.searchThreadSummaries.mockRejectedValue(new Error('search boom'));

    const res = await request(buildApp()).get('/api/chat/threads?q=design');

    expect(res.status).toBe(500);
    expect(Array.isArray(res.body)).toBe(false);
    expect(res.body).toMatchObject({ error: expect.any(String) });
    expect(res.body.match).toBeUndefined();
  });

  it('AC-2 / BR-003: single-character q does not search; returns summary list', async () => {
    mockChatService.listThreadSummaries.mockResolvedValue([
      {
        id: 't1',
        userId: 'user-1',
        title: 'Summary',
        status: 'idle',
        kickoff: { project: 'Apex', repo: 'AI-Pilot' },
        flagged: false,
        createdAt: '2026-07-01T00:00:00.000Z',
        lastActivityAt: '2026-07-10T00:00:00.000Z',
      },
    ] as ChatThreadSummary[]);

    const res = await request(buildApp()).get('/api/chat/threads?q=a');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].match).toBeUndefined();
    expect(mockChatService.searchThreadSummaries).not.toHaveBeenCalled();
    expect(mockChatService.listThreadSummaries).toHaveBeenCalled();
  });

  it('A-009 / VT-04: omitted q uses summary list path unchanged', async () => {
    mockChatService.listThreadSummaries.mockResolvedValue([]);

    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(200);
    expect(mockChatService.searchThreadSummaries).not.toHaveBeenCalled();
    expect(mockChatService.listThreadSummaries).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ limit: 50, offset: 0 }),
    );
  });

  it('AC-3 / BR-001: search is invoked with caller userId only (cross-user exclusion at query layer)', async () => {
    mockChatService.searchThreadSummaries.mockResolvedValue([]);

    await request(buildApp()).get('/api/chat/threads?q=notif');

    expect(mockChatService.searchThreadSummaries).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ term: 'notif' }),
    );
  });

  it('passes project and flaggedOnly through to search', async () => {
    await request(buildApp()).get(
      '/api/chat/threads?q=notif&project=Apex&flaggedOnly=true',
    );

    expect(mockChatService.searchThreadSummaries).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({
        term: 'notif',
        project: 'Apex',
        flaggedOnly: true,
      }),
    );
  });
});

describe('GET /api/chat/threads — messagePreview for history labels', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
  });

  it('returns messagePreview so the client can render "PillLabel - description" labels', async () => {
    mockChatService.listThreadSummaries.mockResolvedValue([
      {
        id: 't1',
        userId: 'user-1',
        title: 'App Knowledge - what does auth look like',
        status: 'idle',
        kickoff: { project: 'P', repo: 'R', pillLabel: 'App Knowledge' },
        messagePreview: 'what does auth look like',
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActivityAt: '2026-01-01T00:00:00.000Z',
      },
    ] as ChatThreadSearchResult[]);

    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].messagePreview).toBe('what does auth look like');
    expect(res.body[0].kickoff.pillLabel).toBe('App Knowledge');
  });

  it('includes title fallback when messagePreview is absent', async () => {
    mockChatService.listThreadSummaries.mockResolvedValue([
      {
        id: 't2',
        userId: 'user-1',
        title: 'App Knowledge - describe the login flow',
        status: 'idle',
        kickoff: { project: 'P', repo: 'R', pillLabel: 'App Knowledge' },
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActivityAt: '2026-01-01T00:00:00.000Z',
      },
    ] as ChatThreadSearchResult[]);

    const res = await request(buildApp()).get('/api/chat/threads');

    expect(res.status).toBe(200);
    expect(res.body[0].title).toBe('App Knowledge - describe the login flow');
    expect(res.body[0].messagePreview).toBeUndefined();
  });
});

describe('GET /api/chat/threads — project filter', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockChatService.listThreadSummaries.mockResolvedValue([]);
  });

  it('passes project query param to listThreadSummaries', async () => {
    await request(buildApp()).get('/api/chat/threads?project=MyProject');

    expect(mockChatService.listThreadSummaries).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ project: 'MyProject' }),
    );
  });

  it('does not pass project when query param is absent', async () => {
    await request(buildApp()).get('/api/chat/threads');

    expect(mockChatService.listThreadSummaries).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ project: undefined }),
    );
  });
});

describe('POST /api/chat/threads', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
  });

  it.each([
    { harnessArea: ' product-intake ' },
    { harnessArea: ['product-intake'] },
    { harnessArea: 'agent-home', productIntake: { requestId: 'r', evaluationId: null } },
  ])('rejects forged Product Intake threads before creation (%#)', async ({ harnessArea, ...fields }) => {
    await request(buildApp()).post('/api/chat/threads')
      .send({ harnessArea, kickoff: { project: 'Apex', repo: 'repo', ...fields } }).expect(400);
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });

  it('returns 400 when kickoff.project is missing', async () => {
    const res = await request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { repo: 'repo' } });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'kickoff.project is required' });
  });

  it('returns 400 when kickoff.repo is missing', async () => {
    const res = await request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { project: 'proj' } });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'kickoff.repo is required' });
  });
});

describe('POST /api/chat/threads — happy path', () => {
  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveSkillConfig.mockResolvedValue(null);
  });

  it('creates a thread and returns threadId', async () => {
    mockChatService.createThread.mockResolvedValue({
      id: 'new-thread-id',
      userId: 'user-1',
      kickoff: { project: 'MaxView', repo: 'MaxView', pillLabel: 'App Knowledge' },
      messages: [],
      status: 'idle',
      workspaceDir: '/tmp/ws',
      flagged: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastActivityAt: '2026-01-01T00:00:00.000Z',
    } as ChatThread);

    const kickoff = {
      project: 'MaxView',
      repo: 'MaxView',
      pillLabel: 'App Knowledge',
      skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
    };

    const res = await request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff, skipAutoKickoff: true });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ threadId: 'new-thread-id' });
    expect(mockChatService.createThread).toHaveBeenCalledWith(
      'user-1',
      kickoff,
      { skipAutoKickoff: true, harness: { area: 'agent-home', version: 1 } },
    );
  });

  it('fills a missing provider from project settings, then from an owner/repo name', async () => {
    mockChatService.createThread.mockResolvedValue({ id: 'new-thread-id' } as ChatThread);

    mockResolveSkillConfig.mockResolvedValueOnce({ project: 'MaxView', skillProvider: 'ado' });
    await request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { project: 'MaxView', repo: 'MaxView' }, skipAutoKickoff: true });

    mockResolveSkillConfig.mockResolvedValueOnce(null);
    await request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { project: 'Apex', repo: 'owner/Apex' }, skipAutoKickoff: true });

    expect(mockChatService.createThread.mock.calls.map(([, kickoff]) => kickoff.skillProvider)).toEqual([
      'ado',
      'github',
    ]);
  });

  it('AC-1 / VT-04: discards client effort and module before deriving Interview', async () => {
    mockResolveSkillConfig.mockResolvedValue({
      id: 'settings-1',
      project: 'MaxView',
      interviewSkillPath: '/.cursor/skills/grill-with-docs/SKILL.md',
    });
    mockChatService.createThread.mockResolvedValue({
      id: 'interview-thread',
    } as ChatThread);

    const res = await request(buildApp())
      .post('/api/chat/threads')
      .send({
        kickoff: {
          project: 'MaxView',
          repo: 'MaxView',
          skillPath: '/.cursor/skills/grill-with-docs/SKILL.md',
          effort: 'high',
          agentModule: 'technical',
        },
      });

    expect(res.status).toBe(201);
    expect(mockChatService.createThread).toHaveBeenCalledWith(
      'user-1',
      {
        project: 'MaxView',
        repo: 'MaxView',
        skillPath: '/.cursor/skills/grill-with-docs/SKILL.md',
        agentModule: 'interview',
      },
      { skipAutoKickoff: false, harness: { area: 'interview', version: 1 } },
    );
  });
});

// ── Home pill admission on thread creation (FEAT-002 / TBI-005) ──────────────

describe('POST /api/chat/threads — Home pill admission (TBI-005)', () => {
  const allowedSkillPill = {
    label: 'App Knowledge',
    skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
    allowedUserIds: ['user-1'],
    allowedGroupIds: [],
  };
  const restrictedSkillPill = {
    label: 'Release Manager',
    skillPath: '/.cursor/skills/release-manager/SKILL.md',
    allowedUserIds: ['user-2'],
    allowedGroupIds: [],
  };
  const restrictedMcpPill = {
    label: 'Twilio Docs',
    transport: 'http',
    url: 'https://mcp.twilio.com/docs',
    mcpServerName: 'twilio-docs',
    allowedUserIds: [],
    allowedGroupIds: ['group-platform'],
  };

  function configWith(pills: {
    quickSkillPills?: unknown[];
    quickMcpPills?: unknown[];
  }) {
    return {
      id: 'settings-1',
      project: 'MaxView',
      quickSkillPills: pills.quickSkillPills ?? [],
      quickMcpPills: pills.quickMcpPills ?? [],
    };
  }

  function post(kickoff: Record<string, unknown>) {
    return request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { project: 'MaxView', repo: 'MaxView', ...kickoff } });
  }

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockIsSuperAdmin = false;
    mockGetUserGroupIds.mockResolvedValue([]);
    mockChatService.createThread.mockResolvedValue({ id: 'new-thread-id' } as ChatThread);
  });

  afterEach(() => {
    mockIsSuperAdmin = false;
    mockResolveSkillConfig.mockResolvedValue(null);
  });

  it('VT-09 / PBI-005 AC-0: creates the thread when the kickoff names a skill pill the caller is allowed on', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({ quickSkillPills: [allowedSkillPill, restrictedSkillPill] }),
    );

    const res = await post({ skillPath: allowedSkillPill.skillPath });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ threadId: 'new-thread-id' });
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });

  it('VT-10 / PBI-005 AC-1 / TBI-005 DoD-0: denies a disallowed MCP pill named directly and persists nothing', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({ quickMcpPills: [restrictedMcpPill] }),
    );

    const res = await post({ mcpPill: restrictedMcpPill });

    expect(res.status).toBe(403);
    expect(res.body.error).toEqual(expect.any(String));
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });

  it('PBI-005 AC-1: allows the MCP pill when the caller is a live member of an allow-listed group', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({ quickMcpPills: [restrictedMcpPill] }),
    );
    mockGetUserGroupIds.mockResolvedValue(['group-platform']);

    const res = await post({ mcpPill: restrictedMcpPill });

    expect(res.status).toBe(201);
    expect(mockGetUserGroupIds).toHaveBeenCalledWith('user-1');
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });

  it('VT-11 / PBI-005 AC-2: denies an unmatched skillPath when the caller is allowed on zero configured pills', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({ quickSkillPills: [restrictedSkillPill] }),
    );

    const res = await post({ skillPath: '/.cursor/skills/not-configured/SKILL.md' });

    expect(res.status).toBe(403);
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });

  it('VT-12 / PBI-005 AC-3 / TBI-005 DoD-3: Platform Admin may start any configured pill', async () => {
    mockIsSuperAdmin = true;
    mockResolveSkillConfig.mockResolvedValue(
      configWith({
        quickSkillPills: [restrictedSkillPill],
        quickMcpPills: [restrictedMcpPill],
      }),
    );

    const skillRes = await post({ skillPath: restrictedSkillPill.skillPath });
    const mcpRes = await post({ mcpPill: restrictedMcpPill });
    const pillessRes = await post({});

    expect(skillRes.status).toBe(201);
    expect(mcpRes.status).toBe(201);
    expect(pillessRes.status).toBe(201);
    expect(mockChatService.createThread).toHaveBeenCalledTimes(3);
  });

  it('VT-13 / PBI-006 AC-0 AC-1 / TBI-005 DoD-1: denies a pill-less start with an explicit no-available-skills explanation', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({
        quickSkillPills: [restrictedSkillPill],
        quickMcpPills: [restrictedMcpPill],
      }),
    );

    const res = await post({});

    expect(res.status).toBe(403);
    expect(res.body.error).toMatch(/no available Home skills/i);
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });

  it('VT-14 / PBI-006 AC-2 / TBI-005 DoD-2: creates a pill-less thread when the project configures no pills', async () => {
    mockResolveSkillConfig.mockResolvedValue(configWith({}));

    const res = await post({});

    expect(res.status).toBe(201);
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });

  it('PBI-006 AC-2: a null skill config keeps legacy pill-less starts working', async () => {
    mockResolveSkillConfig.mockResolvedValue(null);

    const res = await post({});

    expect(res.status).toBe(201);
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });

  it('PBI-003 BR-008: a configured Interview skill starts even when the caller is allowed on no Home pill', async () => {
    mockResolveSkillConfig.mockResolvedValue({
      ...configWith({
        quickSkillPills: [restrictedSkillPill],
        quickMcpPills: [restrictedMcpPill],
      }),
      interviewSkillPath: '/.cursor/skills/grill-with-docs/SKILL.md',
    });

    const res = await post({ skillPath: '/.cursor/skills/grill-with-docs/SKILL.md' });

    expect(res.status).toBe(201);
    expect(mockGetUserGroupIds).not.toHaveBeenCalled();
    expect(mockChatService.createThread).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ agentModule: 'interview' }),
      { skipAutoKickoff: false, harness: { area: 'interview', version: 1 } },
    );
  });

  it('PBI-003 BR-008: other non-Home modules also bypass Home pill admission', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({
        quickSkillPills: [restrictedSkillPill],
        quickMcpPills: [restrictedMcpPill],
      }),
    );

    const adrRes = await post({ assistantType: 'adr' });
    const devRes = await post({ mode: 'development' });
    const standupRes = await post({ mode: 'standup-participant' });

    expect([adrRes.status, devRes.status, standupRes.status]).toEqual([201, 201, 201]);
    expect(mockGetUserGroupIds).not.toHaveBeenCalled();
  });

  it('TBI-005 DoD-0: a configured Home pill is still enforced when its path also maps to a module', async () => {
    const sharedPath = '/.cursor/skills/grill-with-docs/SKILL.md';
    mockResolveSkillConfig.mockResolvedValue({
      ...configWith({
        quickSkillPills: [{ ...restrictedSkillPill, skillPath: sharedPath }],
      }),
      interviewSkillPath: sharedPath,
    });

    const res = await post({ skillPath: sharedPath });

    expect(res.status).toBe(403);
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });

  it('PBI-006 AC-3: pill-less start stays allowed when the caller is allowed on at least one configured pill', async () => {
    mockResolveSkillConfig.mockResolvedValue(
      configWith({
        quickSkillPills: [allowedSkillPill, restrictedSkillPill],
        quickMcpPills: [restrictedMcpPill],
      }),
    );

    const res = await post({});

    expect(res.status).toBe(201);
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/chat/threads — integration connection kickoff', () => {
  function post(kickoff: Record<string, unknown>) {
    return request(buildApp())
      .post('/api/chat/threads')
      .send({ kickoff: { project: 'MaxView', repo: 'MaxView', ...kickoff } });
  }

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockIsSuperAdmin = false;
    mockGetUserGroupIds.mockResolvedValue([]);
    mockChatService.createThread.mockResolvedValue({ id: 'new-thread-id' } as ChatThread);
    mockResolveSkillConfig.mockResolvedValue({
      id: 'settings-1',
      project: 'MaxView',
      quickSkillPills: [{
        label: 'App Knowledge',
        skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
        allowedUserIds: ['user-1'],
        allowedGroupIds: [],
      }],
      quickMcpPills: [],
    });
    (isFeatureEnabled as jest.Mock).mockResolvedValue(true);
    mockGetMenuConfig.mockResolvedValue({
      project: 'MaxView',
      enabledViews: ['mcp-servers'],
      updatedBy: null,
    });
    mockAssertCallerCanUseMcpServer.mockResolvedValue(undefined);
    mockGetUserPermissions.mockResolvedValue(new Set(['mcp-servers:view']));
  });

  afterEach(() => {
    mockIsSuperAdmin = false;
    mockResolveSkillConfig.mockResolvedValue(null);
    (isFeatureEnabled as jest.Mock).mockResolvedValue(false);
  });

  it('refuses an integration kickoff when the caller is not on the connection allow-list', async () => {
    mockAssertCallerCanUseMcpServer.mockRejectedValue(
      new McpServerError(403, 'You cannot use this connection', 'NOT_ALLOWED'),
    );

    const res = await post({
      assistantType: 'mcp-server',
      mcpServerId: 'conn-clerk',
    });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_ALLOWED');
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });

  it('creates an integration thread when the caller is allowed on that connection', async () => {
    const res = await post({
      assistantType: 'mcp-server',
      mcpServerId: 'conn-clerk',
    });

    expect(res.status).toBe(201);
    expect(mockGetUserPermissions).toHaveBeenCalledWith('user-1', 'MaxView');
    expect(mockAssertCallerCanUseMcpServer).toHaveBeenCalledWith({
      project: 'MaxView',
      connectionId: 'conn-clerk',
      userId: 'user-1',
    });
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });

  it('creates an MCP-server thread without Home pill admission', async () => {
    mockResolveSkillConfig.mockResolvedValue({
      id: 'settings-1',
      project: 'MaxView',
      quickSkillPills: [{
        label: 'App Knowledge',
        skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
        allowedUserIds: ['user-2'],
        allowedGroupIds: [],
      }],
      quickMcpPills: [],
    });

    const res = await post({
      assistantType: 'mcp-server',
      mcpServerId: 'conn-clerk',
    });

    expect(res.status).toBe(201);
    expect(mockGetUserGroupIds).not.toHaveBeenCalled();
    expect(mockChatService.createThread).toHaveBeenCalledTimes(1);
  });

  it('refuses an integration kickoff without mcp-servers:view', async () => {
    mockGetUserPermissions.mockResolvedValue(new Set(['chat:view']));

    const res = await post({
      assistantType: 'mcp-server',
      mcpServerId: 'conn-clerk',
    });

    expect(res.status).toBe(403);
    expect(res.body.missing).toEqual(['mcp-servers:view']);
    expect(mockAssertCallerCanUseMcpServer).not.toHaveBeenCalled();
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });
});

describe('Home pill admission is creation-only (PBI-007 / TBI-005 DoD-4)', () => {
  const threadId = 'owned-thread-id';
  const revokedSkillPill = {
    label: 'App Knowledge',
    skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
    allowedUserIds: ['user-2'],
    allowedGroupIds: [],
  };
  const ownedThread = {
    id: threadId,
    userId: 'user-1',
    kickoff: {
      project: 'MaxView',
      repo: 'MaxView',
      skillPath: revokedSkillPill.skillPath,
    },
    messages: [],
    status: 'idle',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  } as ChatThread;

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockIsSuperAdmin = false;
    mockGetUserGroupIds.mockResolvedValue([]);
    // The admin removed user-1 from the pill's allow-list after the thread existed.
    mockResolveSkillConfig.mockResolvedValue({
      id: 'settings-1',
      project: 'MaxView',
      quickSkillPills: [revokedSkillPill],
      quickMcpPills: [],
    });
    mockResolveThreadAccess.mockResolvedValue({ thread: ownedThread, access: 'owner' });
    mockCanWriteThread.mockResolvedValue(true);
    mockChatService.sendMessage.mockResolvedValue({ route: 'legacy' });
  });

  afterEach(() => {
    mockResolveSkillConfig.mockResolvedValue(null);
  });

  it('VT-15 / PBI-007 AC-0: the owner can still send on the existing thread after allow-list removal', async () => {
    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Keep going' });

    expect(res.status).toBe(202);
    expect(mockChatService.sendMessage).toHaveBeenCalled();
    expect(mockGetUserGroupIds).not.toHaveBeenCalled();
  });

  it('PBI-007 AC-3: reopening and reading the existing owned thread is unaffected', async () => {
    const res = await request(buildApp()).get(`/api/chat/threads/${threadId}`);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(threadId);
    expect(mockGetUserGroupIds).not.toHaveBeenCalled();
  });

  it('PBI-007 AC-1: a non-owner is still denied by the existing ownership rules', async () => {
    mockResolveThreadAccess.mockResolvedValue(null);

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Let me in' });

    expect(res.status).toBe(404);
    expect(mockChatService.sendMessage).not.toHaveBeenCalled();
  });

  it('VT-16 / PBI-007 AC-2: a fresh thread on the same pill is denied after allow-list removal', async () => {
    const res = await request(buildApp())
      .post('/api/chat/threads')
      .send({
        kickoff: {
          project: 'MaxView',
          repo: 'MaxView',
          skillPath: revokedSkillPill.skillPath,
        },
      });

    expect(res.status).toBe(403);
    expect(mockChatService.createThread).not.toHaveBeenCalled();
  });
});

describe('chat thread lifecycle', () => {
  const threadId = 'lifecycle-thread-id';
  const kickoff = {
    project: 'MaxView',
    repo: 'MaxView',
    pillLabel: 'App Knowledge',
    skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
  };

  const createdThread = {
    id: threadId,
    userId: 'user-1',
    kickoff,
    messages: [],
    status: 'idle',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  };

  const listedSummary = {
    id: threadId,
    userId: 'user-1',
    title: 'App Knowledge - How does auth work?',
    status: 'idle',
    kickoff,
    messagePreview: 'How does auth work?',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({
      thread: createdThread,
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
  });

  it('create -> list -> delete -> list empty', async () => {
    const app = buildApp();

    mockChatService.createThread.mockResolvedValue(createdThread as ChatThread);

    const createRes = await request(app)
      .post('/api/chat/threads')
      .send({ kickoff, skipAutoKickoff: true });

    expect(createRes.status).toBe(201);
    expect(createRes.body).toEqual({ threadId });

    mockChatService.listThreadSummaries.mockResolvedValue([listedSummary] as ChatThreadSummary[]);

    const listRes = await request(app).get('/api/chat/threads?project=MaxView');

    expect(listRes.status).toBe(200);
    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0].id).toBe(threadId);
    expect(listRes.body[0].kickoff.pillLabel).toBe('App Knowledge');
    expect(listRes.body[0].messagePreview).toBe('How does auth work?');

    mockChatService.permanentlyDeleteThread.mockResolvedValue(undefined);

    const deleteRes = await request(app).delete(`/api/chat/threads/${threadId}`);

    expect(deleteRes.status).toBe(200);
    expect(deleteRes.body).toEqual({ ok: true });
    expect(mockChatService.permanentlyDeleteThread).toHaveBeenCalledWith(threadId);

    mockChatService.listThreadSummaries.mockResolvedValue([]);

    const listAfterDeleteRes = await request(app).get('/api/chat/threads?project=MaxView');

    expect(listAfterDeleteRes.status).toBe(200);
    expect(listAfterDeleteRes.body).toEqual([]);
  });
});

describe('GET /api/chat/threads/:id/run-status feature-flag rollback split', () => {
  const thread = {
    id: 'thread-retire',
    userId: 'user-1',
    kickoff: { project: 'Apex', repo: 'AI-Pilot' },
    messages: [],
    status: 'running',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  } as ChatThread;

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({ thread, access: 'owner' });
  });

  it('TBI-003 DoD-4 returns 404 in event-driven mode without querying legacy status', async () => {
    jest.mocked(isFeatureEnabled).mockResolvedValue(true);

    const response = await request(buildApp())
      .get('/api/chat/threads/thread-retire/run-status');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Run status polling is disabled' });
  });
});

describe('POST /api/chat/threads/:id/messages — stale running self-heal', () => {
  const threadId = 'stuck-thread-id';
  const runningThread = {
    id: threadId,
    userId: 'user-1',
    kickoff: { project: 'Apex', repo: 'Apex' },
    messages: [],
    status: 'running',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({
      thread: runningThread,
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
  });

  it('delegates stale recovery to the legacy send callback', async () => {
    mockChatService.sendMessage.mockResolvedValue({ route: 'legacy' });

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Continue' });

    expect(res.status).toBe(202);
    expect(mockChatService.recoverStaleRunningThread).not.toHaveBeenCalled();
    expect(mockChatService.sendMessage).toHaveBeenCalled();
  });

  it('returns 409 when a live run is still active', async () => {
    mockChatService.sendMessage.mockRejectedValue(
      Object.assign(new Error('Agent is already running'), { status: 409 }),
    );

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Continue' });

    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Agent is already running' });
    expect(mockChatService.sendMessage).toHaveBeenCalled();
    expect(mockChatService.recoverStaleRunningThread).not.toHaveBeenCalled();
  });
});

describe('POST /api/chat/threads/:id/messages — background document threads', () => {
  const threadId = 'validation-thread-id';

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({
      thread: {
        id: threadId,
        userId: 'user-1',
        kickoff: { project: 'Apex', repo: 'Apex' },
        messages: [],
        status: 'idle',
        workspaceDir: '/tmp/ws',
        flagged: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        lastActivityAt: '2026-01-01T00:00:00.000Z',
      },
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
  });

  afterEach(() => {
    mockIsBackgroundWorkflowThread.mockResolvedValue(false);
  });

  it('refuses a chat turn on a thread owned by a document job', async () => {
    mockIsBackgroundWorkflowThread.mockResolvedValue(true);

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'what is on the home page?' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('BACKGROUND_WORKFLOW_THREAD');
    expect(mockIsBackgroundWorkflowThread).toHaveBeenCalledWith(threadId);
    expect(mockChatService.sendMessage).not.toHaveBeenCalled();
  });

  it('accepts a chat turn on an ordinary thread', async () => {
    mockChatService.sendMessage.mockResolvedValue({ route: 'legacy' });

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'what is on the home page?' });

    expect(res.status).toBe(202);
    expect(mockChatService.sendMessage).toHaveBeenCalled();
  });
});

describe('POST /api/chat/threads/:id/messages — cached grounding delegation', () => {
  const threadId = 'cached-grounding-thread-id';
  const idleThread = {
    id: threadId,
    userId: 'user-1',
    kickoff: {
      project: 'Apex',
      repo: 'AI-Pilot',
      skillPath: '/.cursor/skills/app-knowledge/SKILL.md',
    },
    messages: [],
    status: 'idle',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({
      thread: idleThread,
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
    mockChatService.sendMessage.mockImplementation(
      async (_threadId, _text, _model, _attachments, options) => {
        options?.onLegacySettled?.();
        return { route: 'legacy' };
      },
    );
    mockGetAdoTokenForUser.mockResolvedValue('user-ado-token');
    mockRegisterChatAdoWriteTurn.mockResolvedValue(mockReleaseAdoWriteTurn);
  });

  it('accepts the turn and passes its selected skill to repository grounding', async () => {
    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({
        text: 'Summarize the sprint',
        skill: {
          name: 'Scrum Assistant',
          path: '/.cursor/skills/scrum-assistant/SKILL.md',
        },
      });

    expect(res.status).toBe(202);
    expect(mockChatService.sendMessage).toHaveBeenCalledWith(
      threadId,
      'Summarize the sprint',
      undefined,
      [],
      expect.objectContaining({
        turnSkill: {
          name: 'Scrum Assistant',
          path: '/.cursor/skills/scrum-assistant/SKILL.md',
        },
        legacyCompletion: 'detach',
        turnIdPolicy: 'required',
      }),
    );
    expect(mockRegisterChatAdoWriteTurn).toHaveBeenCalledWith({
      threadId,
      userId: 'user-1',
      project: 'Apex',
      token: 'user-ado-token',
      isSuperAdmin: false,
    });
  });

  it('registers a per-user ADO context for an explicit App Knowledge write request', async () => {
    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Create a PBI in ADO for the login error' });

    expect(res.status).toBe(202);
    expect(mockGetAdoTokenForUser).toHaveBeenCalledTimes(1);
    expect(mockRegisterChatAdoWriteTurn).toHaveBeenCalledWith({
      threadId,
      userId: 'user-1',
      project: 'Apex',
      token: 'user-ado-token',
      isSuperAdmin: false,
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(mockReleaseAdoWriteTurn).toHaveBeenCalledTimes(1);
  });

  it('rejects an explicit ADO write when authorization fails', async () => {
    mockRegisterChatAdoWriteTurn.mockRejectedValueOnce(
      Object.assign(new Error('Missing workitems permission'), { status: 403 }),
    );

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Update ADO work item 123' });

    expect(res.status).toBe(403);
    expect(mockChatService.sendMessage).not.toHaveBeenCalled();
  });

  it('does not acquire an ADO token for informational questions', async () => {
    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'How do I create a PBI in ADO?' });

    expect(res.status).toBe(202);
    expect(mockGetAdoTokenForUser).not.toHaveBeenCalled();
    expect(mockRegisterChatAdoWriteTurn).not.toHaveBeenCalled();
  });
});

describe('VT-ASSIST-6 — assisted messages prepare specialist context before sendMessage', () => {
  const threadId = 'assisted-interview-thread';
  const baText = 'Cashiers need a faster close.';
  const idleThread = {
    id: threadId,
    userId: 'user-1',
    kickoff: {
      project: 'Apex',
      repo: 'AI-Pilot',
      skillPath: '.cursor/skills/grill-with-docs/SKILL.md',
    },
    messages: [],
    status: 'idle',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActivityAt: '2026-01-01T00:00:00.000Z',
  };

  function threadWithMode(mode: 'human_led' | 'multi_agent_assisted' | null) {
    return {
      ...idleThread,
      kickoff: {
        ...idleThread.kickoff,
        ...(mode
          ? { playbookInterview: { snapshot: { mode } } }
          : {}),
      },
    };
  }

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockPrepareAssistedInterviewTurn.mockResolvedValue({ internalContext: null });
    mockPrepareAutonomousInterviewTurn.mockResolvedValue({ internalContext: null });
    mockResolveThreadAccess.mockResolvedValue({
      thread: idleThread,
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
    mockChatService.sendMessage.mockResolvedValue({ route: 'legacy' });
  });

  it('prepares a multi-agent interview and sends the BA text with internal context', async () => {
    const internalContext = [
      '<<<INTERNAL_SPECIALIST_CONTEXT>>>',
      '{"findings":["Close is slow"]}',
      '<<<END_INTERNAL_SPECIALIST_CONTEXT>>>',
    ].join('\n');
    mockPrepareAutonomousInterviewTurn.mockResolvedValue({ internalContext });
    mockResolveThreadAccess.mockResolvedValue({
      thread: threadWithMode('multi_agent_assisted'),
      access: 'owner',
    });

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: baText });

    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true });
    expect(mockPrepareAutonomousInterviewTurn).toHaveBeenCalledWith({
      mainThreadId: threadId,
      answerText: baText,
    });
    expect(mockPrepareAssistedInterviewTurn).not.toHaveBeenCalled();
    expect(mockChatService.sendMessage).toHaveBeenCalledWith(
      threadId,
      baText,
      undefined,
      [],
      expect.objectContaining({
        internalContext,
        turnIdPolicy: 'required',
        legacyCompletion: 'detach',
      }),
    );
  });

  it('sends an ordinary or human-led message immediately and does not prepare a review', async () => {
    mockResolveThreadAccess.mockResolvedValue({
      thread: threadWithMode('human_led'),
      access: 'owner',
    });

    const res = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: baText });

    expect(res.status).toBe(202);
    expect(mockPrepareAutonomousInterviewTurn).not.toHaveBeenCalled();
    expect(mockPrepareAssistedInterviewTurn).not.toHaveBeenCalled();
    expect(mockChatService.sendMessage).toHaveBeenCalledWith(
      threadId,
      baText,
      undefined,
      [],
      expect.objectContaining({
        turnSkill: undefined,
        turnIdPolicy: 'required',
        legacyCompletion: 'detach',
      }),
    );
    const sentOptions = mockChatService.sendMessage.mock.calls[0]?.[4] as { internalContext?: string } | undefined;
    expect(sentOptions?.internalContext).toBeUndefined();
  });
});

describe('POST /api/chat/threads/:id/messages — durable admission boundary', () => {
  const threadId = '10000000-0000-4000-8000-000000000001';
  const turnId = '20000000-0000-4000-8000-000000000001';
  const runId = '50000000-0000-4000-8000-000000000001';
  const idleThread = {
    id: threadId,
    userId: 'user-1',
    kickoff: { project: 'Apex', repo: 'Apex' },
    messages: [],
    status: 'idle',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-09-23T12:00:00.000Z',
    lastActivityAt: '2026-09-23T12:00:00.000Z',
  } as const;

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({
      thread: idleThread,
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
  });

  it('awaits durable admission and returns the accepted durable identity', async () => {
    mockChatService.sendMessage.mockResolvedValue({
      route: 'durable',
      response: {
        turnId,
        runId,
        status: 'queued',
        interactiveClass: 'fast',
      },
    });

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ turnId, text: 'Hello' });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      turnId,
      runId,
      status: 'queued',
      interactiveClass: 'fast',
    });
    expect(mockChatService.sendMessage).toHaveBeenCalledWith(
      threadId,
      'Hello',
      undefined,
      [],
      expect.objectContaining({
        turnId,
        turnIdPolicy: 'required',
        legacyCompletion: 'detach',
      }),
    );
  });

  it('keeps the legacy response compatible when turnId is omitted', async () => {
    mockChatService.sendMessage.mockResolvedValue({
      route: 'legacy',
    });

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Old client' });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({ ok: true });
  });

  it('returns the stable enabled-path validation error instead of a legacy response', async () => {
    mockChatService.sendMessage.mockRejectedValue(
      Object.assign(new Error('INVALID_TURN_ID'), {
        status: 400,
        code: 'INVALID_TURN_ID',
      }),
    );

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ text: 'Missing turn identity' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'INVALID_TURN_ID' });
  });

  it('does not run stale legacy recovery before durable admission', async () => {
    mockResolveThreadAccess.mockResolvedValue({
      thread: { ...idleThread, status: 'running' },
      access: 'owner',
    });
    mockChatService.sendMessage.mockResolvedValue({
      route: 'durable',
      response: {
        turnId,
        runId,
        status: 'queued',
        interactiveClass: 'fast',
      },
    });

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ turnId, text: 'Network retry' });

    expect(response.status).toBe(202);
    expect(response.body.runId).toBe(runId);
    expect(mockChatService.recoverStaleRunningThread).not.toHaveBeenCalled();
  });

  it('passes the authorized non-owner requester instead of the thread owner', async () => {
    mockResolveThreadAccess.mockResolvedValue({
      thread: { ...idleThread, userId: 'thread-owner' },
      access: 'read',
    });
    mockCanWriteThread.mockResolvedValue(true);
    mockChatService.sendMessage.mockResolvedValue({
      route: 'durable',
      response: {
        turnId,
        runId,
        status: 'queued',
        interactiveClass: 'fast',
      },
    });

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ turnId, text: 'Authorized approver send' });

    expect(response.status).toBe(202);
    expect(mockChatService.sendMessage).toHaveBeenCalledWith(
      threadId,
      'Authorized approver send',
      undefined,
      [],
      expect.objectContaining({
        requesterUserId: 'user-1',
      }),
    );
  });

  it('returns a terminal idempotent status for delayed duplicate requests', async () => {
    mockChatService.sendMessage.mockResolvedValue({
      route: 'durable',
      response: {
        turnId,
        runId,
        status: 'completed',
        interactiveClass: 'fast',
      },
    });

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/messages`)
      .send({ turnId, text: 'Delayed retry' });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      turnId,
      runId,
      status: 'completed',
      interactiveClass: 'fast',
    });
  });
});

describe('POST /api/chat/threads/:id/runs/:runId/retry', () => {
  const threadId = '10000000-0000-4000-8000-000000000001';
  const runId = '50000000-0000-4000-8000-000000000001';
  const turnId = '20000000-0000-4000-8000-000000000001';
  const idleThread = {
    id: threadId,
    userId: 'user-1',
    kickoff: { project: 'Apex', repo: 'Apex' },
    messages: [],
    status: 'idle',
    workspaceDir: '/tmp/ws',
    flagged: false,
    createdAt: '2026-09-23T12:00:00.000Z',
    lastActivityAt: '2026-09-23T12:00:00.000Z',
  } as const;

  beforeEach(() => {
    mockPermissionGranted = true;
    jest.clearAllMocks();
    mockResolveThreadAccess.mockResolvedValue({
      thread: idleThread,
      access: 'owner',
    });
    mockCanWriteThread.mockResolvedValue(true);
    mockDurableRetry.mockReset();
  });

  it('returns 404 when the thread is inaccessible', async () => {
    mockResolveThreadAccess.mockResolvedValue(null);

    const response = await request(buildApp()).post(
      `/api/chat/threads/${threadId}/runs/${runId}/retry`,
    );

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Thread not found' });
    expect(mockDurableRetry).not.toHaveBeenCalled();
  });

  it('returns 404 for a malformed run id', async () => {
    const response = await request(buildApp()).post(
      `/api/chat/threads/${threadId}/runs/not-a-uuid/retry`,
    );

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Thread not found' });
    expect(mockDurableRetry).not.toHaveBeenCalled();
  });

  it('returns 404 when the service cannot see the run on the thread', async () => {
    mockDurableRetry.mockRejectedValue(
      Object.assign(new Error('Thread not found'), { status: 404 }),
    );

    const response = await request(buildApp()).post(
      `/api/chat/threads/${threadId}/runs/${runId}/retry`,
    );

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Thread not found' });
  });

  it('returns 409 RUN_NOT_RETRYABLE for a nonfailed run', async () => {
    const { DurableInteractiveTurnError } = jest.requireMock(
      '../services/durableInteractiveTurnService',
    ) as {
      DurableInteractiveTurnError: new (
        code: string,
        status: number,
      ) => Error & { code: string; status: number };
    };
    mockDurableRetry.mockRejectedValue(
      new DurableInteractiveTurnError('RUN_NOT_RETRYABLE', 409),
    );

    const response = await request(buildApp()).post(
      `/api/chat/threads/${threadId}/runs/${runId}/retry`,
    );

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: 'RUN_NOT_RETRYABLE' });
  });

  it('returns 409 THREAD_ACTIVE_TURN when another run is active on the thread', async () => {
    const { DurableInteractiveTurnError } = jest.requireMock(
      '../services/durableInteractiveTurnService',
    ) as {
      DurableInteractiveTurnError: new (
        code: string,
        status: number,
      ) => Error & { code: string; status: number };
    };
    mockDurableRetry.mockRejectedValue(
      new DurableInteractiveTurnError('THREAD_ACTIVE_TURN', 409),
    );

    const response = await request(buildApp()).post(
      `/api/chat/threads/${threadId}/runs/${runId}/retry`,
    );

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: 'THREAD_ACTIVE_TURN' });
  });

  it('returns exact 429 codes for user caps', async () => {
    const { DurableInteractiveTurnError } = jest.requireMock(
      '../services/durableInteractiveTurnService',
    ) as {
      DurableInteractiveTurnError: new (
        code: string,
        status: number,
      ) => Error & { code: string; status: number };
    };
    mockDurableRetry.mockRejectedValue(
      new DurableInteractiveTurnError('USER_INTERACTIVE_LIMIT', 429),
    );

    const response = await request(buildApp()).post(
      `/api/chat/threads/${threadId}/runs/${runId}/retry`,
    );

    expect(response.status).toBe(429);
    expect(response.body).toEqual({ error: 'USER_INTERACTIVE_LIMIT' });
  });

  it('returns the accepted durable identity without accepting text', async () => {
    mockDurableRetry.mockResolvedValue({
      turnId,
      runId,
      status: 'queued',
      interactiveClass: 'fast',
    });

    const response = await request(buildApp())
      .post(`/api/chat/threads/${threadId}/runs/${runId}/retry`)
      .send({ text: 'should be ignored' });

    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      turnId,
      runId,
      status: 'queued',
      interactiveClass: 'fast',
    });
    expect(mockDurableRetry).toHaveBeenCalledWith({
      threadId,
      runId,
      userId: 'user-1',
      toolGrant: undefined,
    });

  });
});
