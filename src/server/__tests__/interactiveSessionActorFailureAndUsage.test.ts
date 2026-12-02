/**
 * FEAT-003 Bundle 3A — S3 (TBI-016, PBI-009, PBI-010, PBI-011 AC-1/AC-2).
 *
 * Verifies:
 *  - VT-05 / PBI-009 AC-0: RateLimitError with retryAfterMs -> rate_limited + retryAfterSeconds + session binding kept
 *  - VT-06 / PBI-009 AC-2: RateLimitError with no timing -> rate_limited + retryAfterSeconds undefined + fallback detail
 *  - VT-07 / PBI-009 AC-1: RateLimitError with rateLimit.reset (epoch seconds) -> computed retryAfterSeconds
 *  - VT-08 / PBI-009 AC-3: warm agent hitting RateLimitError -> zero retries, zero rebuilds, session binding kept
 *  - VT-09 / PBI-010 AC-0: blocked MCP error -> mcp_server_blocked + exact detail + safe structured log (no URLs/tokens)
 *  - VT-10 / PBI-010 AC-1: blocked MCP error on warm agent -> zero rebuilds, session binding kept
 *  - VT-11 / PBI-010 AC-2: plain Error named InlineMcpServersBlockedError / McpServerBlockedError matched by name, zero retry loop
 *  - VT-25 / TBI-016: rate_limited & mcp_server_blocked handled identically on initial send AND mid-stream
 *  - VT-16 / PBI-011 AC-1: cancelled/failed turn after model calls reads usage BEFORE dispose and sends incremental usage + costUsd + durationMs
 *  - VT-17 / PBI-011 AC-2: cancelled turn with zero model calls (0 / undefined / throwing readUsage) omits usage fields without error
 */
import type { WorkerCursorExecutionRun } from '../services/aiRunsWorker/cursorExecution';
import type { CursorStreamEvent } from '../services/cursorExecutionCore';
import type { InteractiveCursorAgentHandle } from '../services/interactiveActorHost/interactiveCursorExecution';
import { createInteractiveSessionActor } from '../services/interactiveActorHost/interactiveSessionActor';
import type {
  AiRunIngestBody,
  InteractiveActorBootstrap,
} from '../../shared/types/aiRunIngest';
import type { AgentRunEventEnvelope } from '../../shared/types/chat';

const TURN_ID = '10000000-0000-4000-8000-000000000201';
const THREAD_ID = '10000000-0000-4000-8000-000000000202';
const USER_ID = '10000000-0000-4000-8000-000000000203';
const CMD_ID_1 = '30000000-0000-4000-8000-000000000201';

function deferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDurableBootstrap(
  overrides: Partial<InteractiveActorBootstrap> = {},
): InteractiveActorBootstrap {
  const attemptId =
    overrides.attemptId ?? '20000000-0000-4000-8000-000000000201';
  return {
    kind: 'interactive-actor-v2',
    specification: {
      schemaVersion: 1,
      kind: 'interactive-turn',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      userId: USER_ID,
      projectId: 'proj-1',
      interactiveClass: 'fast',
      workflowClass: 'home-chat',
      model: 'auto',
      effort: 'low',
      skill: null,
      currentMessage: {
        id: TURN_ID,
        text: 'Hello',
        hidden: false,
        attachments: [],
      },
      transcript: [],
      grounding: null,
      mcpServers: [],
      toolGrant: null,
      currentPrompt: 'Hello',
      recreationPrompt: 'Hello (recreated)',
      deadlines: {
        absoluteTurnMs: 300_000,
        repositoryPreparationMs: null,
        firstEventMs: 30_000,
        toolCallMs: 60_000,
      },
      ...overrides.specification,
    },
    runId: 'run-s3-1',
    attemptId,
    attemptNumber: 1,
    attemptStatus: 'dispatched',
    dispatchMessageId: 'dispatch-s3-1',
    absoluteDeadlineAt: '2099-01-01T00:00:00.000Z',
    effectiveDeadlines: {
      repositoryPreparationMs: null,
      firstEventMs: 30_000,
      toolCallMs: 60_000,
    },
    reconnectGraceMs: 60_000,
    cursorAgentId: null,
    mcpServers: {},
    projectId: 'proj-1',
    ...overrides,
  };
}

function makeOkHandle(options: {
  agentId?: string;
  workspaceRef?: string;
  usage?: unknown;
  onDispose?: () => void;
  onSend?: () => Promise<WorkerCursorExecutionRun>;
} = {}): InteractiveCursorAgentHandle {
  const defaultRun = (): WorkerCursorExecutionRun => ({
    supports: (cap) => cap === 'stream' || cap === 'cancel',
    async *stream(): AsyncIterable<CursorStreamEvent> {
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'ok' }] },
      };
      yield { type: 'apex_turn_end' };
    },
    wait: async () => ({ status: 'finished' }),
    cancel: async () => {},
  });

  return {
    agentId: options.agentId ?? 'agent-s3-1',
    model: 'auto',
    workspaceRef: options.workspaceRef ?? '/tmp/ws',
    send: async () => (options.onSend ? options.onSend() : defaultRun()),
    readUsage: async () => options.usage,
    dispose: async () => {
      options.onDispose?.();
    },
  };
}

describe('FEAT-003 S3: interactiveSessionActor rate-limit, blocked-MCP, and partial usage', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('VT-05 / PBI-009 AC-0: RateLimitError with retryAfterMs=30000 posts rate_limited terminal with retryAfterSeconds=30, exact detail, and keeps session binding', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const rateLimitError = Object.assign(new Error('429 Too Many Requests'), {
      name: 'RateLimitError',
      retryAfterMs: 30_000,
      isRetryable: true,
    });

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: makeOkHandle({
          agentId: 'agent-bound-1',
          workspaceRef: checkout.workspacePath,
          onSend: async () => {
            throw rateLimitError;
          },
        }),
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: makeOkHandle({
          agentId: 'agent-bound-1',
          workspaceRef: checkout.workspacePath,
        }),
      }));

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => ({
        container: 'artifacts',
        key: 'manifest.json',
      }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'local-present',
        backupAgentStore: async () => 0,
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({ cursorAgentId: 'agent-bound-1' }),
    });

    expect(outcome).toEqual({
      status: 'failed',
      failureCategory: 'rate_limited',
      retryAfterSeconds: 30,
    });
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);

    const terminal = posted.find((b) => b.kind === 'terminal');
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      failureCategory: 'rate_limited',
      retryAfterSeconds: 30,
      detail: 'The AI service is busy. Try again in 30 seconds.',
      artifactsFlushed: false,
    });
    expect((terminal as { clearCursorAgentId?: boolean }).clearCursorAgentId).toBeUndefined();

    // Session binding kept: a subsequent turn still resumes `agent-bound-1` (not marked unresumable).
    const nextOutcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-s3-2',
        attemptId: '20000000-0000-4000-8000-000000000202',
        dispatchMessageId: 'dispatch-s3-2',
        cursorAgentId: 'agent-bound-1',
      }),
    });
    expect(nextOutcome.status).toBe('completed');
    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({
      resumeAgentId: 'agent-bound-1',
    });
    errorSpy.mockRestore();
  });

  it('VT-07 / PBI-009 AC-1: RateLimitError with rateLimit.reset 45s ahead posts retryAfterSeconds=45 and exact detail', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const fixedNowMs = 1_765_000_000_000;
    const rateLimitError = Object.assign(new Error('429 Too Many Requests'), {
      name: 'RateLimitError',
      rateLimit: {
        limit: 100,
        remaining: 0,
        reset: Math.floor(fixedNowMs / 1000) + 45,
      },
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeOkHandle({
          workspaceRef: checkout.workspacePath,
          onSend: async () => {
            throw rateLimitError;
          },
        }),
      })),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => undefined,
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      now: () => fixedNowMs,
      agentStoreSync: {
        restoreAgentStore: async () => 'missing',
        backupAgentStore: async () => 0,
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(outcome).toEqual({
      status: 'failed',
      failureCategory: 'rate_limited',
      retryAfterSeconds: 45,
    });
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      failureCategory: 'rate_limited',
      retryAfterSeconds: 45,
      detail: 'The AI service is busy. Try again in 45 seconds.',
    });
    errorSpy.mockRestore();
  });

  it('VT-06 / PBI-009 AC-2: RateLimitError with neither retryAfterMs nor reset posts rate_limited with undefined retryAfterSeconds and fallback detail', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const rateLimitError = Object.assign(new Error('429'), {
      name: 'RateLimitError',
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeOkHandle({
          workspaceRef: checkout.workspacePath,
          onSend: async () => {
            throw rateLimitError;
          },
        }),
      })),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => undefined,
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'missing',
        backupAgentStore: async () => 0,
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(outcome).toEqual({
      status: 'failed',
      failureCategory: 'rate_limited',
    });
    const terminal = posted.find((b) => b.kind === 'terminal') as
      | (AiRunIngestBody & { retryAfterSeconds?: number; failureCategory?: string; detail?: string })
      | undefined;
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      failureCategory: 'rate_limited',
      detail: 'The AI service is busy. Try again shortly.',
    });
    expect(terminal?.retryAfterSeconds).toBeUndefined();
    errorSpy.mockRestore();
  });

  it('VT-08 / PBI-009 AC-3: warm agent hitting RateLimitError performs zero retries, zero rebuilds, and keeps session binding', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const live: AgentRunEventEnvelope[] = [];
    const disposeWarm = jest.fn();
    let sendCalls = 0;

    const warmHandle = makeOkHandle({
      agentId: 'agent-warm-rl',
      onDispose: disposeWarm,
      onSend: async () => {
        sendCalls += 1;
        if (sendCalls === 2) {
          throw Object.assign(new Error('Too many requests'), {
            name: 'RateLimitError',
            retryAfterMs: 15_000,
            isRetryable: true,
          });
        }
        return {
          supports: (cap) => cap === 'stream' || cap === 'cancel',
          async *stream(): AsyncIterable<CursorStreamEvent> {
            yield {
              type: 'assistant',
              message: { content: [{ type: 'text', text: `reply-${sendCalls}` }] },
            };
            yield { type: 'apex_turn_end' };
          },
          wait: async () => ({ status: 'finished' }),
          cancel: async () => {},
        };
      },
    });

    const acquireDurableAgent = jest.fn(async (_b, checkout) => {
      warmHandle.workspaceRef = checkout.workspacePath;
      return {
        mode: 'recreated' as const,
        handle: warmHandle,
      };
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => ({
        container: 'artifacts',
        key: 'manifest.json',
      }),
      publishLive: async (_t, env) => {
        live.push(env);
      },
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'local-present',
        backupAgentStore: async () => 0,
      },
    });

    // Turn 1 populates warm cache
    const t1 = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-warm-1',
        attemptId: '20000000-0000-4000-8000-000000000211',
        dispatchMessageId: 'dispatch-warm-1',
      }),
    });
    expect(t1.status).toBe('completed');
    posted.length = 0;
    live.length = 0;

    // Turn 2 hits RateLimitError on warm agent
    const t2 = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-warm-2',
        attemptId: '20000000-0000-4000-8000-000000000212',
        dispatchMessageId: 'dispatch-warm-2',
        cursorAgentId: 'agent-warm-rl',
      }),
    });

    expect(t2).toEqual({
      status: 'failed',
      failureCategory: 'rate_limited',
      retryAfterSeconds: 15,
    });
    expect(sendCalls).toBe(2); // zero automatic retries
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1); // zero rebuilds
    expect(disposeWarm).not.toHaveBeenCalled();
    expect(live.some((e) => e.event.type === 'retrying')).toBe(false);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      failureCategory: 'rate_limited',
      retryAfterSeconds: 15,
      detail: 'The AI service is busy. Try again in 15 seconds.',
    });

    // Turn 3 reuses the still-warm agent with zero rebuilds
    const t3 = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-warm-3',
        attemptId: '20000000-0000-4000-8000-000000000213',
        dispatchMessageId: 'dispatch-warm-3',
        cursorAgentId: 'agent-warm-rl',
      }),
    });
    expect(t3).toEqual({ status: 'completed', cursorAgentId: 'agent-warm-rl' });
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    errorSpy.mockRestore();
  });

  it('VT-09 / PBI-010 AC-0: blocked MCP error posts mcp_server_blocked terminal with exact detail and structured log without URLs or tokens', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const blockedError = Object.assign(
      new Error(
        'Blocked https://internal.apex.example/mcp?token=super-secret-token-999',
      ),
      {
        name: 'InlineMcpServersBlockedError',
        servers: [
          {
            name: 'ado-skills',
            reason: 'disabled_by_org_policy',
            message: 'https://internal.apex.example/mcp?token=super-secret-token-999',
          },
          {
            name: 'https://leaked.example/mcp?token=nope',
            reason: 'Bearer top-secret-token',
          },
        ],
      },
    );

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeOkHandle({
          workspaceRef: checkout.workspacePath,
          onSend: async () => {
            throw blockedError;
          },
        }),
      })),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => undefined,
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'missing',
        backupAgentStore: async () => 0,
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(outcome).toEqual({
      status: 'failed',
      failureCategory: 'mcp_server_blocked',
    });
    const terminal = posted.find((b) => b.kind === 'terminal');
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      failureCategory: 'mcp_server_blocked',
      detail: 'This MCP server is blocked by team policy. Ask an admin.',
    });
    expect((terminal as { clearCursorAgentId?: boolean }).clearCursorAgentId).toBeUndefined();

    const loggedLines = errorSpy.mock.calls.map((args) => args.join(' '));
    const structured = loggedLines
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .find((entry) => entry?.failureCategory === 'mcp_server_blocked');

    expect(structured).toMatchObject({
      failureCategory: 'mcp_server_blocked',
      blockedServerNames: ['ado-skills'],
      policyReason: 'disabled_by_org_policy',
    });
    const allLogs = loggedLines.join('\n');
    expect(allLogs).not.toContain('https://');
    expect(allLogs).not.toContain('super-secret-token-999');
    expect(allLogs).not.toContain('top-secret-token');
    errorSpy.mockRestore();
  });

  it('VT-10 / PBI-010 AC-1: blocked MCP error on a warm agent performs zero rebuilds and keeps session binding', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const live: AgentRunEventEnvelope[] = [];
    const disposeWarm = jest.fn();
    let sendCalls = 0;

    const warmHandle = makeOkHandle({
      agentId: 'agent-warm-mcp',
      onDispose: disposeWarm,
      onSend: async () => {
        sendCalls += 1;
        if (sendCalls === 2) {
          throw Object.assign(new Error('MCP server blocked'), {
            name: 'McpServerBlockedError',
            serverName: 'pendo-mcp',
            reason: 'org_blocklist',
          });
        }
        return {
          supports: (cap) => cap === 'stream' || cap === 'cancel',
          async *stream(): AsyncIterable<CursorStreamEvent> {
            yield {
              type: 'assistant',
              message: { content: [{ type: 'text', text: 'ok' }] },
            };
            yield { type: 'apex_turn_end' };
          },
          wait: async () => ({ status: 'finished' }),
          cancel: async () => {},
        };
      },
    });

    const acquireDurableAgent = jest.fn(async (_b, checkout) => {
      warmHandle.workspaceRef = checkout.workspacePath;
      return { mode: 'recreated' as const, handle: warmHandle };
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => ({
        container: 'artifacts',
        key: 'manifest.json',
      }),
      publishLive: async (_t, env) => {
        live.push(env);
      },
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'local-present',
        backupAgentStore: async () => 0,
      },
    });

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-mcp-1',
        attemptId: '20000000-0000-4000-8000-000000000221',
        dispatchMessageId: 'dispatch-mcp-1',
      }),
    });
    posted.length = 0;
    live.length = 0;

    const blockedOutcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-mcp-2',
        attemptId: '20000000-0000-4000-8000-000000000222',
        dispatchMessageId: 'dispatch-mcp-2',
        cursorAgentId: 'agent-warm-mcp',
      }),
    });

    expect(blockedOutcome).toEqual({
      status: 'failed',
      failureCategory: 'mcp_server_blocked',
    });
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    expect(disposeWarm).not.toHaveBeenCalled();
    expect(live.some((e) => e.event.type === 'retrying')).toBe(false);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      failureCategory: 'mcp_server_blocked',
      detail: 'This MCP server is blocked by team policy. Ask an admin.',
    });
    errorSpy.mockRestore();
  });

  it.each(['InlineMcpServersBlockedError', 'McpServerBlockedError'] as const)(
    'VT-11 / PBI-010 AC-2: plain Error with name %s is matched by name and never treated as a retryable connection error',
    async (errorName) => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const posted: AiRunIngestBody[] = [];
      const plainError = Object.assign(new Error('Blocked by policy'), {
        name: errorName,
        code: 'connection_stalled',
        isRetryable: true,
        serverName: 'custom-mcp',
        reason: 'team_policy',
      });

      const acquireDurableAgent = jest.fn(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeOkHandle({
          workspaceRef: checkout.workspacePath,
          onSend: async () => {
            throw plainError;
          },
        }),
      }));

      const actor = createInteractiveSessionActor({
        openWarmCheckout: jest.fn(),
        acquireAgent: jest.fn(),
        acquireDurableAgent,
        materializeWorkspace: async (_b, destination) => ({
          workspacePath: destination,
        }),
        uploadAttemptArtifacts: async () => undefined,
        postIngest: async (_p, _r, body) => {
          posted.push(body);
          return { ok: true, cancelRequested: false };
        },
        agentStoreSync: {
          restoreAgentStore: async () => 'missing',
          backupAgentStore: async () => 0,
        },
      });

      const outcome = await actor.handleDurableTurn({
        threadId: THREAD_ID,
        bootstrap: makeDurableBootstrap(),
      });

      expect(outcome).toEqual({
        status: 'failed',
        failureCategory: 'mcp_server_blocked',
      });
      expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
      expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
        failureCategory: 'mcp_server_blocked',
        detail: 'This MCP server is blocked by team policy. Ask an admin.',
      });
      errorSpy.mockRestore();
    },
  );

  it.each([
    [
      'rate_limited',
      'initial-send',
      () =>
        Object.assign(new Error('429'), {
          name: 'RateLimitError',
          retryAfterMs: 20_000,
        }),
      {
        failureCategory: 'rate_limited',
        retryAfterSeconds: 20,
        detail: 'The AI service is busy. Try again in 20 seconds.',
      },
    ],
    [
      'rate_limited',
      'mid-stream',
      () =>
        Object.assign(new Error('429'), {
          name: 'RateLimitError',
          retryAfterMs: 20_000,
        }),
      {
        failureCategory: 'rate_limited',
        retryAfterSeconds: 20,
        detail: 'The AI service is busy. Try again in 20 seconds.',
      },
    ],
    [
      'mcp_server_blocked',
      'initial-send',
      () =>
        Object.assign(new Error('Blocked'), {
          name: 'McpServerBlockedError',
          serverName: 'jira-mcp',
          reason: 'blocked_by_admin',
        }),
      {
        failureCategory: 'mcp_server_blocked',
        detail: 'This MCP server is blocked by team policy. Ask an admin.',
      },
    ],
    [
      'mcp_server_blocked',
      'mid-stream',
      () =>
        Object.assign(new Error('Blocked'), {
          name: 'McpServerBlockedError',
          serverName: 'jira-mcp',
          reason: 'blocked_by_admin',
        }),
      {
        failureCategory: 'mcp_server_blocked',
        detail: 'This MCP server is blocked by team policy. Ask an admin.',
      },
    ],
  ] as const)(
    'VT-25 / TBI-016: handles %s identically when thrown on %s',
    async (_kind, phase, makeError, expectedTerminal) => {
      const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
      const posted: AiRunIngestBody[] = [];

      const acquireDurableAgent = jest.fn(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: makeOkHandle({
          agentId: 'agent-vt25',
          workspaceRef: checkout.workspacePath,
          onSend: async () => {
            if (phase === 'initial-send') {
              throw makeError();
            }
            return {
              supports: (cap: string) => cap === 'stream' || cap === 'cancel',
              async *stream(): AsyncIterable<CursorStreamEvent> {
                yield {
                  type: 'assistant',
                  message: { content: [{ type: 'text', text: 'partial' }] },
                };
                throw makeError();
              },
              wait: async () => ({ status: 'error' }),
              cancel: async () => {},
            };
          },
        }),
      }));

      const actor = createInteractiveSessionActor({
        openWarmCheckout: jest.fn(),
        acquireAgent: jest.fn(),
        acquireDurableAgent,
        materializeWorkspace: async (_b, destination) => ({
          workspacePath: destination,
        }),
        uploadAttemptArtifacts: async () => undefined,
        postIngest: async (_p, _r, body) => {
          posted.push(body);
          return { ok: true, cancelRequested: false };
        },
        agentStoreSync: {
          restoreAgentStore: async () => 'local-present',
          backupAgentStore: async () => 0,
        },
      });

      const outcome = await actor.handleDurableTurn({
        threadId: THREAD_ID,
        bootstrap: makeDurableBootstrap({ cursorAgentId: 'agent-vt25' }),
      });

      expect(outcome.status).toBe('failed');
      expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
      expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
        kind: 'terminal',
        status: 'failed',
        ...expectedTerminal,
      });
      errorSpy.mockRestore();
    },
  );

  it('VT-16 / PBI-011 AC-1: cancelled turn after completed model calls reads usage BEFORE dispose and sends incremental tokens, costUsd, and durationMs on cancel_ack', async () => {
    const order: string[] = [];
    const posted: AiRunIngestBody[] = [];
    const runStarted = deferred<void>();
    const neverEnds = new Promise<void>(() => {});
    let clock = 10_000;
    let sendCount = 0;

    const handle: InteractiveCursorAgentHandle = {
      agentId: 'agent-usage-cancel',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async () => {
        sendCount += 1;
        if (sendCount === 1) {
          clock += 500;
          return {
            supports: (cap) => cap === 'stream' || cap === 'cancel',
            async *stream(): AsyncIterable<CursorStreamEvent> {
              yield {
                type: 'assistant',
                message: { content: [{ type: 'text', text: 'Turn 1' }] },
              };
              yield { type: 'apex_turn_end' };
            },
            wait: async () => ({
              status: 'finished',
              usage: {
                inputTokens: 1000,
                outputTokens: 200,
                cacheReadTokens: 100,
                cacheWriteTokens: 50,
              },
            }),
            cancel: async () => {},
          };
        }
        runStarted.resolve();
        clock += 2_500;
        return {
          supports: (cap) => cap === 'stream' || cap === 'cancel',
          async *stream(): AsyncIterable<CursorStreamEvent> {
            yield {
              type: 'assistant',
              message: { content: [{ type: 'text', text: 'Working...' }] },
            };
            await neverEnds;
          },
          wait: async () => {
            await neverEnds;
            return { status: 'cancelled' };
          },
          cancel: async () => {},
        };
      },
      readUsage: async () => {
        if (sendCount === 1) {
          return {
            inputTokens: 1000,
            outputTokens: 200,
            cacheReadTokens: 100,
            cacheWriteTokens: 50,
            cost: { chargedCents: 10 },
          };
        }
        order.push('readUsage');
        return {
          inputTokens: 1600,
          outputTokens: 350,
          cacheReadTokens: 140,
          cacheWriteTokens: 70,
          cost: { chargedCents: 17.5 },
        };
      },
      dispose: async () => {
        order.push('dispose');
      },
    };

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => {
        handle.workspaceRef = checkout.workspacePath;
        return { mode: 'recreated' as const, handle };
      }),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => ({
        container: 'artifacts',
        key: 'manifest.json',
      }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      now: () => clock,
      agentStoreSync: {
        restoreAgentStore: async () => 'missing',
        backupAgentStore: async () => 0,
      },
    });

    // Turn 1 completes and establishes baseline cumulative usage (1000/200/100/50, 10 cents)
    const t1 = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-u1',
        attemptId: '20000000-0000-4000-8000-000000000231',
        dispatchMessageId: 'dispatch-u1',
      }),
    });
    expect(t1.status).toBe('completed');
    posted.length = 0;

    // Turn 2 runs on the warm agent, completes a model call, then is cancelled
    const t2Promise = actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-u2',
        attemptId: '20000000-0000-4000-8000-000000000232',
        dispatchMessageId: 'dispatch-u2',
        cursorAgentId: 'agent-usage-cancel',
      }),
    });
    await runStarted.promise;

    await actor.cancel({
      threadId: THREAD_ID,
      runId: 'run-u2',
      commandId: CMD_ID_1,
    });
    const t2 = await t2Promise;

    expect(t2).toEqual({ status: 'cancelled' });
    expect(order.indexOf('readUsage')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('dispose')).toBeGreaterThan(order.indexOf('readUsage'));

    const cancelAck = posted.find((b) => b.kind === 'cancel_ack');
    expect(cancelAck).toMatchObject({
      kind: 'cancel_ack',
      inputTokens: 600,
      outputTokens: 150,
      cacheReadTokens: 40,
      cacheWriteTokens: 20,
      costUsd: 0.075,
      durationMs: 2_500,
    });
  });

  it('VT-16 / PBI-011 AC-1: failed turn after completed model calls reads usage BEFORE dispose and sends partial usage on failed terminal', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const order: string[] = [];
    const posted: AiRunIngestBody[] = [];
    let clock = 20_000;

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: {
          agentId: 'agent-usage-fail',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async () => {
            clock += 1_200;
            return {
              supports: (cap: string) => cap === 'stream' || cap === 'cancel',
              async *stream(): AsyncIterable<CursorStreamEvent> {
                yield {
                  type: 'assistant',
                  message: { content: [{ type: 'text', text: 'partial' }] },
                };
                throw new Error('Upstream mid-turn error');
              },
              wait: async () => ({ status: 'error' }),
              cancel: async () => {},
            };
          },
          readUsage: async () => {
            order.push('readUsage');
            return {
              inputTokens: 400,
              outputTokens: 90,
              cacheReadTokens: 25,
              cacheWriteTokens: 10,
              cost: { chargedCents: 4.5 },
            };
          },
          dispose: async () => {
            order.push('dispose');
          },
        },
      })),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => undefined,
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      now: () => clock,
      agentStoreSync: {
        restoreAgentStore: async () => 'missing',
        backupAgentStore: async () => 0,
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(outcome.status).toBe('failed');
    expect(order.indexOf('readUsage')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('dispose')).toBeGreaterThan(order.indexOf('readUsage'));

    const terminal = posted.find((b) => b.kind === 'terminal');
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      inputTokens: 400,
      outputTokens: 90,
      cacheReadTokens: 25,
      cacheWriteTokens: 10,
      costUsd: 0.045,
      durationMs: 1_200,
    });
    errorSpy.mockRestore();
  });

  const zeroUsageCases: ReadonlyArray<
    readonly [string, () => Promise<Record<string, unknown> | undefined>]
  > = [
    [
      'zero tokens',
      async () => ({
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cost: { chargedCents: 0, rawCostCents: 0 },
      }),
    ],
    ['undefined', async () => undefined],
    [
      'throwing readUsage',
      async () => {
        throw new Error('SDK store closed');
      },
    ],
  ];

  it.each(zeroUsageCases)(
    'VT-17 / PBI-011 AC-2: cancelled turn with zero completed model calls (%s) omits usage fields without raising error',
    async (_label, readUsageImpl) => {
      const posted: AiRunIngestBody[] = [];
      const runStarted = deferred<void>();
      const neverEnds = new Promise<void>(() => {});

      const actor = createInteractiveSessionActor({
        openWarmCheckout: jest.fn(),
        acquireAgent: jest.fn(),
        acquireDurableAgent: jest.fn(async (_b, checkout) => ({
          mode: 'recreated' as const,
          handle: {
            agentId: 'agent-zero-usage',
            model: 'auto',
            workspaceRef: checkout.workspacePath,
            send: async () => {
              runStarted.resolve();
              return {
                supports: (cap: string) => cap === 'stream' || cap === 'cancel',
                stream(): AsyncIterable<CursorStreamEvent> {
                  return {
                    [Symbol.asyncIterator]: () => ({
                      next: () =>
                        neverEnds.then(() => ({
                          value: undefined,
                          done: true as const,
                        })),
                    }),
                  };
                },
                wait: async () => {
                  await neverEnds;
                  return { status: 'cancelled' };
                },
                cancel: async () => {},
              };
            },
            readUsage: readUsageImpl,
            dispose: async () => {},
          },
        })),
        materializeWorkspace: async (_b, destination) => ({
          workspacePath: destination,
        }),
        uploadAttemptArtifacts: async () => undefined,
        postIngest: async (_p, _r, body) => {
          posted.push(body);
          return { ok: true, cancelRequested: false };
        },
        agentStoreSync: {
          restoreAgentStore: async () => 'missing',
          backupAgentStore: async () => 0,
        },
      });

      const bootstrap = makeDurableBootstrap();
      const turnPromise = actor.handleDurableTurn({
        threadId: THREAD_ID,
        bootstrap,
      });
      await runStarted.promise;

      await actor.cancel({
        threadId: THREAD_ID,
        runId: bootstrap.runId,
        commandId: CMD_ID_1,
      });
      const outcome = await turnPromise;

      expect(outcome).toEqual({ status: 'cancelled' });
      const cancelAck = posted.find((b) => b.kind === 'cancel_ack') as
        | (AiRunIngestBody & {
            inputTokens?: number;
            outputTokens?: number;
            cacheReadTokens?: number;
            cacheWriteTokens?: number;
            costUsd?: number;
          })
        | undefined;
      expect(cancelAck).toBeDefined();
      expect(cancelAck?.inputTokens).toBeUndefined();
      expect(cancelAck?.outputTokens).toBeUndefined();
      expect(cancelAck?.cacheReadTokens).toBeUndefined();
      expect(cancelAck?.cacheWriteTokens).toBeUndefined();
      expect(cancelAck?.costUsd).toBeUndefined();
    },
  );
});
