/**
 * FEAT-001 Steps S5 (TBI-003 / PBI-004), S6 (TBI-001 / PBI-001 / PBI-002),
 * and S7 (TBI-006 / PBI-005).
 *
 * Covers Verification Tests:
 *  - VT-01..VT-04: Healthy warm turns survive past 12s, 12s probe removed,
 *                  single warm-first-event-timeout rebuild at effective deadline
 *  - VT-05..VT-09: sdk-reconnecting pause/suppress/grace-cap/resume/generation-guard/cancel/deadline
 *  - VT-12..VT-15: Real recreateReason + rawCode on every rebuild, never 'unknown'
 *  - VT-20..VT-23: Host-crash resume, orphaned running run closed once, failed resume fallback,
 *                  and per-thread isolation on a shared replacement replica
 */
import type { WorkerCursorExecutionRun } from '../services/aiRunsWorker/cursorExecution';
import {
  HEARTBEAT_STATUS_DETAIL,
  HEARTBEAT_THINKING_DETAIL,
  type CursorStreamEvent,
} from '../services/cursorExecutionCore';
import { AdapterResumeStalledError } from '../services/cursorSdkAdapter/types';
import type {
  AdapterConnectionStateEvent,
  InteractiveCursorAgentHandle,
  InteractiveSendOptions,
} from '../services/interactiveActorHost/interactiveCursorExecution';
import * as interactiveSessionActorModule from '../services/interactiveActorHost/interactiveSessionActor';
import {
  createInteractiveSessionActor,
  INTERACTIVE_THINKING_DETAIL,
  type KnownHarnessRecreateReason,
} from '../services/interactiveActorHost/interactiveSessionActor';
import type {
  AiRunIngestBody,
  InteractiveActorBootstrap,
} from '../../shared/types/aiRunIngest';
import type { AgentRunEventEnvelope } from '../../shared/types/chat';

const TURN_ID = '10000000-0000-4000-8000-000000000301';
const THREAD_A = '10000000-0000-4000-8000-000000000302';
const THREAD_B = '10000000-0000-4000-8000-000000000309';
const USER_ID = '10000000-0000-4000-8000-000000000303';
const CMD_CANCEL_1 = '30000000-0000-4000-8000-000000000301';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

class ControllableStream {
  private readonly queue: Array<IteratorResult<CursorStreamEvent>> = [];
  private readonly waiters: Array<{
    resolve: (res: IteratorResult<CursorStreamEvent>) => void;
    reject: (err: unknown) => void;
  }> = [];
  private ended = false;
  private failure: unknown = undefined;
  private hasFailure = false;

  push(event: CursorStreamEvent): void {
    if (this.ended) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve({ value: event, done: false });
    } else {
      this.queue.push({ value: event, done: false });
    }
  }

  finish(): void {
    if (this.ended) return;
    this.ended = true;
    while (this.waiters.length > 0) {
      this.waiters.shift()!.resolve({ value: undefined, done: true });
    }
  }

  fail(error: unknown): void {
    if (this.ended) return;
    this.ended = true;
    this.hasFailure = true;
    this.failure = error;
    while (this.waiters.length > 0) {
      this.waiters.shift()!.reject(error);
    }
  }

  toRun(onCancel?: () => void): WorkerCursorExecutionRun {
    const waitDeferred = deferred<{ status: string }>();
    const origFinish = this.finish.bind(this);
    this.finish = () => {
      origFinish();
      waitDeferred.resolve({ status: 'finished' });
    };
    const origFail = this.fail.bind(this);
    this.fail = (err: unknown) => {
      origFail(err);
      waitDeferred.reject(err);
    };
    return {
      supports: (cap) => cap === 'stream' || cap === 'cancel',
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: (): Promise<IteratorResult<CursorStreamEvent>> => {
            if (this.queue.length > 0) {
              return Promise.resolve(this.queue.shift()!);
            }
            if (this.hasFailure) {
              return Promise.reject(this.failure);
            }
            if (this.ended) {
              return Promise.resolve({ value: undefined, done: true });
            }
            return new Promise<IteratorResult<CursorStreamEvent>>(
              (resolve, reject) => {
                this.waiters.push({ resolve, reject });
              },
            );
          },
          return: (): Promise<IteratorResult<CursorStreamEvent>> => {
            this.ended = true;
            return Promise.resolve({ value: undefined, done: true });
          },
        }),
      }),
      wait: () => waitDeferred.promise,
      cancel: async () => {
        onCancel?.();
        origFinish();
        waitDeferred.resolve({ status: 'cancelled' });
      },
    };
  }
}

function makeImmediateOkRun(text = 'ok'): WorkerCursorExecutionRun {
  return {
    supports: (cap) => cap === 'stream' || cap === 'cancel',
    async *stream(): AsyncIterable<CursorStreamEvent> {
      yield {
        type: 'assistant',
        message: { content: [{ type: 'text', text }] },
      };
      yield { type: 'apex_turn_end' };
    },
    wait: async () => ({ status: 'finished' }),
    cancel: async () => {},
  };
}

function makeDurableBootstrap(
  overrides: Partial<InteractiveActorBootstrap> = {},
): InteractiveActorBootstrap {
  const threadId = overrides.specification?.threadId ?? THREAD_A;
  const attemptId =
    overrides.attemptId ?? '20000000-0000-4000-8000-000000000301';
  const nowIso = new Date(Date.now() + 300_000).toISOString();
  return {
    kind: 'interactive-actor-v2',
    specification: {
      schemaVersion: 1,
      kind: 'interactive-turn',
      turnId: TURN_ID,
      threadId,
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
      currentPrompt: 'Hello (current)',
      recreationPrompt: 'Hello (bounded handoff)',
      deadlines: {
        absoluteTurnMs: 300_000,
        repositoryPreparationMs: null,
        firstEventMs: 45_000,
        toolCallMs: 60_000,
      },
      ...overrides.specification,
    },
    runId: 'run-r1',
    attemptId,
    attemptNumber: 1,
    attemptStatus: 'dispatched',
    dispatchMessageId: 'dispatch-r1',
    absoluteDeadlineAt: overrides.absoluteDeadlineAt ?? nowIso,
    effectiveDeadlines: {
      repositoryPreparationMs: null,
      firstEventMs: 45_000,
      toolCallMs: 60_000,
    },
    reconnectGraceMs: 60_000,
    cursorAgentId: null,
    mcpServers: {},
    projectId: 'proj-1',
    ...overrides,
  };
}

function parseStructuredLogs(
  spy: jest.SpyInstance,
): Array<Record<string, unknown>> {
  const entries: Array<Record<string, unknown>> = [];
  for (const call of spy.mock.calls) {
    const raw = call.join(' ');
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        entries.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore non-JSON log lines.
    }
  }
  return entries;
}

describe('FEAT-001 S5/S6/S7: interactiveSessionActor reconnect, deadlines, recreate reasons, and crash resume', () => {
  const BASE_TIME = 1_765_000_000_000;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(BASE_TIME);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('re-exports shared INTERACTIVE_THINKING_DETAIL equal to HEARTBEAT_THINKING_DETAIL', () => {
    expect(INTERACTIVE_THINKING_DETAIL).toBe(HEARTBEAT_THINKING_DETAIL);
    expect(INTERACTIVE_THINKING_DETAIL).toBe('Thinking…');
  });

  it('VT-04: removes INTERACTIVE_WARM_FIRST_EVENT_PROBE_MS export and does not abort/rebuild a healthy turn past 12s', async () => {
    expect(
      'INTERACTIVE_WARM_FIRST_EVENT_PROBE_MS' in interactiveSessionActorModule,
    ).toBe(false);

    const posted: AiRunIngestBody[] = [];
    const sentPrompts: string[] = [];
    const turn2Stream = new ControllableStream();
    const turn2Started = deferred<void>();
    const onCancel = jest.fn();
    let sendCount = 0;

    const warmHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt04',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async (prompt, opts) => {
        sentPrompts.push(prompt);
        sendCount += 1;
        if (sendCount === 1) return makeImmediateOkRun('turn-1');
        opts?.onConnectionState?.({ state: 'connected' });
        turn2Started.resolve();
        return turn2Stream.toRun(onCancel);
      },
      dispose: async () => {},
    };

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
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      durableHeartbeatMs: 60_000,
    });

    // Turn 1 warms the cache
    await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt04-1',
        attemptId: '20000000-0000-4000-8000-000000000401',
        dispatchMessageId: 'dispatch-vt04-1',
      }),
    });
    posted.length = 0;
    sentPrompts.length = 0;

    // Turn 2 runs on the warm agent and crosses the 12-second mark cleanly
    const turn2Promise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt04-2',
        attemptId: '20000000-0000-4000-8000-000000000402',
        dispatchMessageId: 'dispatch-vt04-2',
        cursorAgentId: 'agent-vt04',
      }),
    });
    await turn2Started.promise;

    await jest.advanceTimersByTimeAsync(15_000);
    expect(onCancel).not.toHaveBeenCalled();
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);

    turn2Stream.push({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Healthy past 12s' }] },
    });
    turn2Stream.push({ type: 'apex_turn_end' });
    turn2Stream.finish();

    const outcome = await turn2Promise;
    expect(outcome).toEqual({ status: 'completed', cursorAgentId: 'agent-vt04' });
    expect(sentPrompts).toEqual(['Hello (current)']);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      stageTimings: expect.objectContaining({ agentMode: 'warm' }),
    });
  });

  it('VT-01: warm agent on a healthy connection with first event at 18s completes as warm with zero rebuilds and no rebuild prompt', async () => {
    const posted: AiRunIngestBody[] = [];
    const sentPrompts: string[] = [];
    const turn2Stream = new ControllableStream();
    const turn2Started = deferred<void>();
    let sendCount = 0;

    const warmHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt01',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async (prompt, opts) => {
        sentPrompts.push(prompt);
        sendCount += 1;
        if (sendCount === 1) return makeImmediateOkRun('turn-1');
        opts?.onConnectionState?.({ state: 'connected' });
        turn2Started.resolve();
        return turn2Stream.toRun();
      },
      dispose: async () => {},
    };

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
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      durableHeartbeatMs: 60_000,
    });

    await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt01-1',
        attemptId: '20000000-0000-4000-8000-000000000411',
        dispatchMessageId: 'dispatch-vt01-1',
      }),
    });
    posted.length = 0;
    sentPrompts.length = 0;

    const turn2Promise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt01-2',
        attemptId: '20000000-0000-4000-8000-000000000412',
        dispatchMessageId: 'dispatch-vt01-2',
        cursorAgentId: 'agent-vt01',
      }),
    });
    await turn2Started.promise;

    await jest.advanceTimersByTimeAsync(18_000);
    turn2Stream.push({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Answer at 18s' }] },
    });
    turn2Stream.push({ type: 'apex_turn_end' });
    turn2Stream.finish();

    const outcome = await turn2Promise;
    expect(outcome).toEqual({ status: 'completed', cursorAgentId: 'agent-vt01' });
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    expect(sentPrompts).toEqual(['Hello (current)']);
    const terminal = posted.find((b) => b.kind === 'terminal') as
      | (AiRunIngestBody & {
          recreateReason?: string;
          stageTimings?: { agentMode?: string; recreateReason?: string };
        })
      | undefined;
    expect(terminal?.stageTimings?.agentMode).toBe('warm');
    expect(terminal?.recreateReason).toBeUndefined();
    expect(terminal?.stageTimings?.recreateReason).toBeUndefined();
  });

  it('VT-02 & VT-13: warm agent silent until effective firstEventMs (45s) rebuilds once with warm-first-event-timeout, logs rawCode, and arms fresh first-event timer (second silence -> hard_timeout)', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const sentPrompts: string[] = [];
    const turn2Started = deferred<void>();
    const rebuildSendStarted = deferred<void>();
    const hungStream1 = new ControllableStream();
    const rebuiltStream = new ControllableStream();
    let warmSendCount = 0;

    const warmHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt02-warm',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async (prompt) => {
        sentPrompts.push(prompt);
        warmSendCount += 1;
        if (warmSendCount === 1) return makeImmediateOkRun('turn-1');
        turn2Started.resolve();
        return hungStream1.toRun();
      },
      dispose: async () => {},
    };

    const rebuiltHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt02-rebuilt',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async (prompt) => {
        sentPrompts.push(prompt);
        rebuildSendStarted.resolve();
        return rebuiltStream.toRun();
      },
      dispose: async () => {},
    };

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => {
        warmHandle.workspaceRef = checkout.workspacePath;
        return { mode: 'recreated' as const, handle: warmHandle };
      })
      .mockImplementationOnce(async (_b, checkout) => {
        rebuiltHandle.workspaceRef = checkout.workspacePath;
        return { mode: 'recreated' as const, handle: rebuiltHandle };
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
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      durableHeartbeatMs: 60_000,
    });

    await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt02-1',
        attemptId: '20000000-0000-4000-8000-000000000421',
        dispatchMessageId: 'dispatch-vt02-1',
      }),
    });
    posted.length = 0;
    sentPrompts.length = 0;
    logSpy.mockClear();

    const turn2Promise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt02-2',
        attemptId: '20000000-0000-4000-8000-000000000422',
        dispatchMessageId: 'dispatch-vt02-2',
        cursorAgentId: 'agent-vt02-warm',
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 45_000,
          toolCallMs: 60_000,
        },
      }),
    });
    await turn2Started.promise;

    // 44s: still waiting on the warm agent (no rebuild yet)
    await jest.advanceTimersByTimeAsync(44_000);
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);

    // 45s: effective first-event deadline passes -> single rebuild
    await jest.advanceTimersByTimeAsync(1_000);
    await rebuildSendStarted.promise;
    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(sentPrompts).toEqual(['Hello (current)', 'Hello (bounded handoff)']);

    // Rebuilt agent has a fresh 45s timer; advancing 44s does not fail yet
    await jest.advanceTimersByTimeAsync(44_000);
    // Advancing past the rebuilt agent's 45s deadline triggers hard_timeout, NOT a 2nd rebuild
    await jest.advanceTimersByTimeAsync(1_000);

    const outcome = await turn2Promise;
    expect(outcome).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);

    const terminal = posted.find((b) => b.kind === 'terminal');
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      failureCategory: 'hard_timeout',
      detail: 'Interactive first event deadline exceeded',
      recreateReason: 'warm-first-event-timeout',
      stageTimings: expect.objectContaining({
        agentMode: 'recreated',
        recreateReason: 'warm-first-event-timeout',
      }),
    });

    const logs = parseStructuredLogs(logSpy);
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: 'InteractiveAgentReconnecting',
        runId: 'run-vt02-2',
        threadId: THREAD_A,
        recreateReason: 'warm-first-event-timeout',
        rawCode: 'warm_first_event_timeout',
      }),
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: 'InteractiveAgentAcquired',
        runId: 'run-vt02-2',
        threadId: THREAD_A,
        mode: 'recreated',
        recreateReason: 'warm-first-event-timeout',
        rawCode: 'warm_first_event_timeout',
      }),
    );
  });

  it('VT-03: SDK reports no connection state; first event at 20s is treated as connected and not rebuilt', async () => {
    const posted: AiRunIngestBody[] = [];
    const turn2Stream = new ControllableStream();
    const turn2Started = deferred<void>();
    let sendCount = 0;

    const warmHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt03',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async () => {
        sendCount += 1;
        if (sendCount === 1) return makeImmediateOkRun('turn-1');
        // Never invokes opts.onConnectionState (cloud agent / stateless SDK)
        turn2Started.resolve();
        return turn2Stream.toRun();
      },
      dispose: async () => {},
    };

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
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      durableHeartbeatMs: 60_000,
    });

    await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt03-1',
        attemptId: '20000000-0000-4000-8000-000000000431',
        dispatchMessageId: 'dispatch-vt03-1',
      }),
    });
    posted.length = 0;

    const turn2Promise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt03-2',
        attemptId: '20000000-0000-4000-8000-000000000432',
        dispatchMessageId: 'dispatch-vt03-2',
        cursorAgentId: 'agent-vt03',
      }),
    });
    await turn2Started.promise;

    await jest.advanceTimersByTimeAsync(20_000);
    turn2Stream.push({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Stateless answer at 20s' }] },
    });
    turn2Stream.push({ type: 'apex_turn_end' });
    turn2Stream.finish();

    const outcome = await turn2Promise;
    expect(outcome).toEqual({ status: 'completed', cursorAgentId: 'agent-vt03' });
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      stageTimings: expect.objectContaining({ agentMode: 'warm' }),
    });
  });

  it('VT-05 & VT-07: reconnecting attempt 2 emits live retrying, suppresses 1.5s heartbeats, pauses first-event timer; connected restores phase, emits running phase immediately, and resumes remaining first-event budget', async () => {
    const live: AgentRunEventEnvelope[] = [];
    const posted: AiRunIngestBody[] = [];
    const turn2Stream = new ControllableStream();
    const turn2Started = deferred<void>();
    const rebuildStarted = deferred<void>();
    let capturedOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;
    let sendCount = 0;

    const warmHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt05-warm',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async (_prompt, opts) => {
        sendCount += 1;
        if (sendCount === 1) return makeImmediateOkRun('turn-1');
        capturedOnConn = opts?.onConnectionState;
        turn2Started.resolve();
        return turn2Stream.toRun();
      },
      dispose: async () => {},
    };

    const rebuiltHandle: InteractiveCursorAgentHandle = {
      agentId: 'agent-vt05-rebuilt',
      model: 'auto',
      workspaceRef: '/tmp/ws',
      send: async () => {
        rebuildStarted.resolve();
        return makeImmediateOkRun('rebuilt-ok');
      },
      dispose: async () => {},
    };

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => {
        warmHandle.workspaceRef = checkout.workspacePath;
        return { mode: 'recreated' as const, handle: warmHandle };
      })
      .mockImplementationOnce(async (_b, checkout) => {
        rebuiltHandle.workspaceRef = checkout.workspacePath;
        return { mode: 'recreated' as const, handle: rebuiltHandle };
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
      durableHeartbeatMs: 60_000,
    });

    await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt05-1',
        attemptId: '20000000-0000-4000-8000-000000000451',
        dispatchMessageId: 'dispatch-vt05-1',
      }),
    });
    live.length = 0;
    posted.length = 0;

    const turn2Promise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt05-2',
        attemptId: '20000000-0000-4000-8000-000000000452',
        dispatchMessageId: 'dispatch-vt05-2',
        cursorAgentId: 'agent-vt05-warm',
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 45_000,
          toolCallMs: 60_000,
        },
        reconnectGraceMs: 60_000,
      }),
    });
    await turn2Started.promise;
    expect(capturedOnConn).toBeDefined();

    // Spend 10s of the 45s first-event budget (35s remaining)
    await jest.advanceTimersByTimeAsync(10_000);
    const liveCountBeforeReconnect = live.length;

    // VT-07: SDK emits reconnecting attempt 2
    capturedOnConn!({ state: 'reconnecting', attempt: 2 });
    await Promise.resolve();

    expect(live.slice(liveCountBeforeReconnect).map((e) => e.event)).toContainEqual({
      type: 'retrying',
      attempt: 2,
      maxAttempts: 0,
      reason: 'sdk-reconnecting',
    });

    // Advance 50s while reconnecting (well past 1.5s heartbeat and past original 45s first-event deadline,
    // still inside 60s reconnectGraceMs): ZERO synthetic phase heartbeats, ZERO first-event timeout!
    const liveCountAfterRetrying = live.length;
    await jest.advanceTimersByTimeAsync(50_000);
    const liveDuringReconnect = live
      .slice(liveCountAfterRetrying)
      .map((e) => e.event);
    expect(liveDuringReconnect.filter((e) => e.type === 'phase')).toEqual([]);
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);

    // VT-05: SDK reports connected -> clears reconnecting label immediately with Thinking…
    const liveCountBeforeConnected = live.length;
    capturedOnConn!({ state: 'connected' });
    await Promise.resolve();

    expect(live.slice(liveCountBeforeConnected).map((e) => e.event)).toContainEqual({
      type: 'phase',
      phase: 'analysis',
      status: 'running',
      detail: HEARTBEAT_THINKING_DETAIL,
    });

    // First-event timer resumed with exact 35s remainder:
    // At +34s (not yet 35s) -> no rebuild yet
    await jest.advanceTimersByTimeAsync(34_000);
    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);

    // At +35s -> remaining budget expires -> triggers warm-first-event-timeout rebuild
    await jest.advanceTimersByTimeAsync(1_000);
    await rebuildStarted.promise;
    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);

    const outcome = await turn2Promise;
    expect(outcome).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-vt05-rebuilt',
    });
  });

  it('VT-05 (post-first-event): connected after sdk-reconnecting emits Still working when first event was already seen', async () => {
    const live: AgentRunEventEnvelope[] = [];
    const stream = new ControllableStream();
    const sendStarted = deferred<void>();
    let capturedOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: 'agent-vt05-post',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async (_prompt: string, opts?: InteractiveSendOptions) => {
            capturedOnConn = opts?.onConnectionState;
            sendStarted.resolve();
            return stream.toRun();
          },
          dispose: async () => {},
        },
      })),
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
      postIngest: async () => ({ ok: true, cancelRequested: false }),
      durableHeartbeatMs: 60_000,
    });

    const turnPromise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt05-post',
        cursorAgentId: 'agent-vt05-post',
      }),
    });
    await sendStarted.promise;

    // First real event arrives
    stream.push({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Part 1 ' }] },
    });
    await jest.advanceTimersByTimeAsync(100);

    // Mid-turn reconnect -> connected should emit Still working
    capturedOnConn!({ state: 'reconnecting', attempt: 1 });
    await jest.advanceTimersByTimeAsync(2_000);
    const beforeConnected = live.length;
    capturedOnConn!({ state: 'connected' });
    await Promise.resolve();

    expect(live.slice(beforeConnected).map((e) => e.event)).toContainEqual({
      type: 'phase',
      phase: 'analysis',
      status: 'running',
      detail: HEARTBEAT_STATUS_DETAIL,
    });

    stream.push({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Part 2' }] },
    });
    stream.push({ type: 'apex_turn_end' });
    stream.finish();

    const outcome = await turnPromise;
    expect(outcome.status).toBe('completed');
  });

  it('VT-06 (cap) & VT-06/VT-12 (grace expiry): caps wait at remaining absolute budget (20s < 60s), and rebuilds with connection-lost + sdk_reconnect_grace_expired when grace runs out first', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    // (a) Cap at 20s remaining absolute budget when reconnectGraceMs is 60s
    {
      const stream = new ControllableStream();
      const sendStarted = deferred<void>();
      let capturedOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;
      const acquireDurableAgent = jest.fn(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: 'agent-vt06-cap',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async (_p: string, opts?: InteractiveSendOptions) => {
            capturedOnConn = opts?.onConnectionState;
            sendStarted.resolve();
            return stream.toRun();
          },
          dispose: async () => {},
        },
      }));

      const actor = createInteractiveSessionActor({
        openWarmCheckout: jest.fn(),
        acquireAgent: jest.fn(),
        acquireDurableAgent,
        materializeWorkspace: async (_b, destination) => ({
          workspacePath: destination,
        }),
        uploadAttemptArtifacts: async () => undefined,
        postIngest: async () => ({ ok: true, cancelRequested: false }),
        durableHeartbeatMs: 60_000,
      });

      const turnPromise = actor.handleDurableTurn({
        threadId: THREAD_A,
        bootstrap: makeDurableBootstrap({
          runId: 'run-vt06-cap',
          attemptId: '20000000-0000-4000-8000-000000000461',
          absoluteDeadlineAt: new Date(BASE_TIME + 20_000).toISOString(),
          reconnectGraceMs: 60_000,
          cursorAgentId: 'agent-vt06-cap',
        }),
      });
      await sendStarted.promise;

      capturedOnConn!({ state: 'reconnecting', attempt: 1 });
      // Wait is capped at the 20s left in absolute budget (NOT 60s!)
      await jest.advanceTimersByTimeAsync(20_000);
      const outcome = await turnPromise;
      expect(outcome).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
      expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    }

    // (b) Grace expires while absolute budget remains -> rebuilds with connection-lost + rawCode
    {
      logSpy.mockClear();
      const posted: AiRunIngestBody[] = [];
      const hungStream = new ControllableStream();
      const sendStarted = deferred<void>();
      const rebuiltSendStarted = deferred<void>();
      let capturedOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;

      const acquireDurableAgent = jest
        .fn()
        .mockImplementationOnce(async (_b, checkout) => ({
          mode: 'resumed' as const,
          handle: {
            agentId: 'agent-vt06-dropped',
            model: 'auto',
            workspaceRef: checkout.workspacePath,
            send: async (_p: string, opts?: InteractiveSendOptions) => {
              capturedOnConn = opts?.onConnectionState;
              sendStarted.resolve();
              return hungStream.toRun();
            },
            dispose: async () => {},
          },
        }))
        .mockImplementationOnce(async (_b, checkout) => ({
          mode: 'recreated' as const,
          handle: {
            agentId: 'agent-vt06-rebuilt',
            model: 'auto',
            workspaceRef: checkout.workspacePath,
            send: async () => {
              rebuiltSendStarted.resolve();
              return makeImmediateOkRun('Recovered after grace expiry');
            },
            dispose: async () => {},
          },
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
        durableHeartbeatMs: 60_000,
      });

      const turnPromise = actor.handleDurableTurn({
        threadId: THREAD_A,
        bootstrap: makeDurableBootstrap({
          runId: 'run-vt06-rebuild',
          attemptId: '20000000-0000-4000-8000-000000000462',
          absoluteDeadlineAt: new Date(Date.now() + 180_000).toISOString(),
          reconnectGraceMs: 20_000,
          cursorAgentId: 'agent-vt06-dropped',
        }),
      });
      await sendStarted.promise;

      capturedOnConn!({ state: 'reconnecting', attempt: 1 });
      await jest.advanceTimersByTimeAsync(19_999);
      expect(acquireDurableAgent).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(1);
      await rebuiltSendStarted.promise;

      const outcome = await turnPromise;
      expect(outcome).toEqual({
        status: 'completed',
        cursorAgentId: 'agent-vt06-rebuilt',
      });
      expect(acquireDurableAgent).toHaveBeenCalledTimes(2);

      const terminal = posted.find((b) => b.kind === 'terminal');
      expect(terminal).toMatchObject({
        kind: 'terminal',
        status: 'completed',
        recreateReason: 'connection-lost',
        stageTimings: expect.objectContaining({
          agentMode: 'recreated',
          recreateReason: 'connection-lost',
        }),
      });

      const logs = parseStructuredLogs(logSpy);
      expect(logs).toContainEqual(
        expect.objectContaining({
          event: 'InteractiveAgentReconnecting',
          runId: 'run-vt06-rebuild',
          threadId: THREAD_A,
          recreateReason: 'connection-lost',
          rawCode: 'sdk_reconnect_grace_expired',
          waitedMs: 20_000,
        }),
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          event: 'InteractiveAgentAcquired',
          runId: 'run-vt06-rebuild',
          threadId: THREAD_A,
          mode: 'recreated',
          recreateReason: 'connection-lost',
          rawCode: 'sdk_reconnect_grace_expired',
        }),
      );
    }
  });

  it('VT-08: ignores late connected callback from replaced agent after grace expiry (generation guard)', async () => {
    const live: AgentRunEventEnvelope[] = [];
    const oldStream = new ControllableStream();
    const newStream = new ControllableStream();
    const oldSendStarted = deferred<void>();
    const newSendStarted = deferred<void>();
    let oldOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;
    let newOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: 'agent-vt08-old',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async (_p: string, opts?: InteractiveSendOptions) => {
            oldOnConn = opts?.onConnectionState;
            oldSendStarted.resolve();
            return oldStream.toRun();
          },
          dispose: async () => {},
        },
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: {
          agentId: 'agent-vt08-new',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async (_p: string, opts?: InteractiveSendOptions) => {
            newOnConn = opts?.onConnectionState;
            newSendStarted.resolve();
            return newStream.toRun();
          },
          dispose: async () => {},
        },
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
      publishLive: async (_t, env) => {
        live.push(env);
      },
      postIngest: async () => ({ ok: true, cancelRequested: false }),
      durableHeartbeatMs: 60_000,
    });

    const turnPromise = actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt08',
        reconnectGraceMs: 10_000,
        cursorAgentId: 'agent-vt08-old',
      }),
    });
    await oldSendStarted.promise;

    // Trigger grace expiry on old agent
    oldOnConn!({ state: 'reconnecting', attempt: 1 });
    await jest.advanceTimersByTimeAsync(10_000);
    await newSendStarted.promise;
    expect(newOnConn).toBeDefined();

    // Put the NEW agent into sdk-reconnecting too, then fire a stale connected from the OLD agent
    newOnConn!({ state: 'reconnecting', attempt: 1 });
    await Promise.resolve();
    const liveBeforeStale = live.length;

    oldOnConn!({ state: 'connected' });
    await Promise.resolve();

    // Stale connected from old agent must be ignored: no running phase event emitted,
    // and new agent remains in sdk-reconnecting (heartbeats still suppressed)
    expect(live.slice(liveBeforeStale)).toEqual([]);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(
      live.slice(liveBeforeStale).filter((e) => e.event.type === 'phase'),
    ).toEqual([]);

    // Now the NEW agent reports connected and completes
    newOnConn!({ state: 'connected' });
    newStream.push({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'New agent finished' }] },
    });
    newStream.push({ type: 'apex_turn_end' });
    newStream.finish();

    const outcome = await turnPromise;
    expect(outcome).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-vt08-new',
    });
  });

  it('VT-09: cancel and absolute deadline both end a turn in sdk-reconnecting and clear both timers', async () => {
    // Subcase A: cancel during sdk-reconnecting
    {
      const posted: AiRunIngestBody[] = [];
      const stream = new ControllableStream();
      const sendStarted = deferred<void>();
      let capturedOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;
      const acquireDurableAgent = jest.fn(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: 'agent-vt09-cancel',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async (_p: string, opts?: InteractiveSendOptions) => {
            capturedOnConn = opts?.onConnectionState;
            sendStarted.resolve();
            return stream.toRun();
          },
          dispose: async () => {},
        },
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
        durableHeartbeatMs: 60_000,
      });

      const turnPromise = actor.handleDurableTurn({
        threadId: THREAD_A,
        bootstrap: makeDurableBootstrap({
          runId: 'run-vt09-cancel',
          attemptId: '20000000-0000-4000-8000-000000000491',
          reconnectGraceMs: 60_000,
          cursorAgentId: 'agent-vt09-cancel',
        }),
      });
      await sendStarted.promise;

      capturedOnConn!({ state: 'reconnecting', attempt: 1 });
      await jest.advanceTimersByTimeAsync(2_000);

      const disposition = await actor.cancel({
        threadId: THREAD_A,
        runId: 'run-vt09-cancel',
        commandId: CMD_CANCEL_1,
      });
      expect(disposition).toBe('cancelled');

      const outcome = await turnPromise;
      expect(outcome).toEqual({ status: 'cancelled' });
      expect(posted.some((b) => b.kind === 'cancel_ack')).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
      expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    }

    // Subcase B: absolute deadline expires during sdk-reconnecting
    {
      const posted: AiRunIngestBody[] = [];
      const stream = new ControllableStream();
      const sendStarted = deferred<void>();
      let capturedOnConn: ((event: AdapterConnectionStateEvent) => void) | undefined;
      const acquireDurableAgent = jest.fn(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: 'agent-vt09-deadline',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async (_p: string, opts?: InteractiveSendOptions) => {
            capturedOnConn = opts?.onConnectionState;
            sendStarted.resolve();
            return stream.toRun();
          },
          dispose: async () => {},
        },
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
        durableHeartbeatMs: 60_000,
      });

      const turnPromise = actor.handleDurableTurn({
        threadId: THREAD_A,
        bootstrap: makeDurableBootstrap({
          runId: 'run-vt09-deadline',
          attemptId: '20000000-0000-4000-8000-000000000492',
          absoluteDeadlineAt: new Date(Date.now() + 15_000).toISOString(),
          reconnectGraceMs: 60_000,
          cursorAgentId: 'agent-vt09-deadline',
        }),
      });
      await sendStarted.promise;

      capturedOnConn!({ state: 'reconnecting', attempt: 1 });
      await jest.advanceTimersByTimeAsync(15_000);

      const outcome = await turnPromise;
      expect(outcome).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
      expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
        status: 'failed',
        failureCategory: 'hard_timeout',
      });
      expect(jest.getTimerCount()).toBe(0);
      expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    }
  });

  it('VT-14: pre-first-event send drop rebuild records connection-lost + rawCode and never unknown', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: 'agent-vt14-dropped',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async () => {
            throw Object.assign(new Error('transport dropped'), {
              code: 'connection_stalled',
            });
          },
          dispose: async () => {},
        },
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: {
          agentId: 'agent-vt14-fresh',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async () => makeImmediateOkRun('Recovered from send drop'),
          dispose: async () => {},
        },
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
      durableHeartbeatMs: 60_000,
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt14',
        cursorAgentId: 'agent-vt14-dropped',
      }),
    });

    expect(outcome).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-vt14-fresh',
    });

    const terminal = posted.find((b) => b.kind === 'terminal') as
      | (AiRunIngestBody & {
          recreateReason?: string;
          stageTimings?: { recreateReason?: string };
        })
      | undefined;
    expect(terminal?.recreateReason).toBe('connection-lost');
    expect(terminal?.recreateReason).not.toBe('unknown');
    expect(terminal?.stageTimings?.recreateReason).toBe('connection-lost');

    const logs = parseStructuredLogs(logSpy);
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: 'InteractiveAgentReconnecting',
        runId: 'run-vt14',
        recreateReason: 'connection-lost',
        rawCode: 'connection_stalled',
      }),
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        event: 'InteractiveAgentAcquired',
        runId: 'run-vt14',
        mode: 'recreated',
        recreateReason: 'connection-lost',
        rawCode: 'connection_stalled',
      }),
    );
  });

  it('VT-15: KnownHarnessRecreateReason excludes unknown at compile time and brand-new turn never writes unknown', async () => {
    // Compile-time check: 'unknown' is not assignable to KnownHarnessRecreateReason
    // @ts-expect-error 'unknown' must be rejected by KnownHarnessRecreateReason
    const invalidReason: KnownHarnessRecreateReason = 'unknown';
    expect(invalidReason).toBe('unknown');

    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: {
          agentId: 'agent-vt15-new',
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async () => makeImmediateOkRun('First turn'),
          dispose: async () => {},
        },
      })),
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
      durableHeartbeatMs: 60_000,
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt15',
        cursorAgentId: null,
      }),
    });

    expect(outcome.status).toBe('completed');
    const terminal = posted.find((b) => b.kind === 'terminal') as
      | (AiRunIngestBody & {
          recreateReason?: string;
          stageTimings?: { recreateReason?: string };
        })
      | undefined;
    expect(terminal?.recreateReason).not.toBe('unknown');
    expect(terminal?.recreateReason).toBeUndefined();
    expect(terminal?.stageTimings?.recreateReason).not.toBe('unknown');
    expect(terminal?.stageTimings?.recreateReason).toBeUndefined();
  });

  it('VT-20: simulated host exit with an orphaned running run resumes on replacement replica, closes orphaned run once, and keeps binding', async () => {
    const posted: AiRunIngestBody[] = [];
    const closeOrphanedRun = jest.fn();
    const restoredThreads: string[] = [];

    // Simulate SDK store state persisted on Turn 1 before the original host replica crashed mid-Turn-2
    const persistedStore = new Map<
      string,
      { agentId: string; orphanedRunningRunId: string | null }
    >([
      [
        THREAD_A,
        { agentId: 'agent-survived-crash', orphanedRunningRunId: 'run-orphaned-1' },
      ],
    ]);

    // Brand-new replacement actor instance (empty in-memory warm cache)
    const replacementActor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout, opts) => {
        const stored = persistedStore.get(THREAD_A);
        expect(opts.resumeAgentId).toBe('agent-survived-crash');
        // SDK 1.5.3 closes the orphaned running run once on resume
        if (stored?.orphanedRunningRunId) {
          closeOrphanedRun(stored.orphanedRunningRunId);
          stored.orphanedRunningRunId = null;
        }
        return {
          mode: 'resumed' as const,
          handle: {
            agentId: opts.resumeAgentId!,
            model: 'auto',
            workspaceRef: checkout.workspacePath,
            send: async () => makeImmediateOkRun('Continued after host crash'),
            dispose: async () => {},
          },
        };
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
      agentStoreSync: {
        restoreAgentStore: async (threadId) => {
          restoredThreads.push(threadId);
          return 'restored';
        },
        backupAgentStore: async () => 1,
      },
      durableHeartbeatMs: 60_000,
    });

    const outcome = await replacementActor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt20-next',
        attemptId: '20000000-0000-4000-8000-000000000501',
        cursorAgentId: 'agent-survived-crash',
      }),
    });

    expect(outcome).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-survived-crash',
    });
    expect(restoredThreads).toEqual([THREAD_A]);
    expect(closeOrphanedRun).toHaveBeenCalledTimes(1);
    expect(closeOrphanedRun).toHaveBeenCalledWith('run-orphaned-1');

    const terminal = posted.find((b) => b.kind === 'terminal') as
      | (AiRunIngestBody & {
          cursorAgentId?: string | null;
          clearCursorAgentId?: boolean;
          stageTimings?: { agentMode?: string };
        })
      | undefined;
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'completed',
      cursorAgentId: 'agent-survived-crash',
      stageTimings: expect.objectContaining({ agentMode: 'resumed' }),
    });
    expect(terminal?.clearCursorAgentId).toBeUndefined();
  });

  it('VT-21: stored agent that cannot resume (stalled or throwing resume) clears binding and rebuilds with bounded handoff', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const sentPrompts: string[] = [];

    const acquireDurableAgent = jest
      .fn()
      .mockRejectedValueOnce(new AdapterResumeStalledError('agent-corrupt-1'))
      .mockImplementationOnce(async (_b, checkout, opts) => {
        expect(opts.resumeAgentId).toBeNull();
        return {
          mode: 'recreated' as const,
          handle: {
            agentId: 'agent-rebuilt-vt21',
            model: 'auto',
            workspaceRef: checkout.workspacePath,
            send: async (prompt: string) => {
              sentPrompts.push(prompt);
              return makeImmediateOkRun('Rebuilt cleanly');
            },
            dispose: async () => {},
          },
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
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'restored',
        backupAgentStore: async () => 1,
      },
      durableHeartbeatMs: 60_000,
    });

    const failedResume = await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt21-1',
        attemptId: '20000000-0000-4000-8000-000000000511',
        cursorAgentId: 'agent-corrupt-1',
      }),
    });
    expect(failedResume.status).toBe('failed');
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      clearCursorAgentId: true,
    });

    posted.length = 0;

    // Next turn rebuilds with bounded handoff even if stale binding were still passed
    const rebuilt = await actor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt21-2',
        attemptId: '20000000-0000-4000-8000-000000000512',
        dispatchMessageId: 'dispatch-vt21-2',
        cursorAgentId: 'agent-corrupt-1',
      }),
    });
    expect(rebuilt).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-rebuilt-vt21',
    });
    expect(sentPrompts).toEqual(['Hello (bounded handoff)']);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      cursorAgentId: 'agent-rebuilt-vt21',
      recreateReason: 'connection-lost',
      stageTimings: expect.objectContaining({
        agentMode: 'recreated',
        recreateReason: 'connection-lost',
      }),
    });

    // Also verify a non-stalled resume error clears the binding too
    const errorPosted: AiRunIngestBody[] = [];
    const errorActor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async () => {
        throw new Error('Corrupted SQLite store');
      }),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => undefined,
      postIngest: async (_p, _r, body) => {
        errorPosted.push(body);
        return { ok: true, cancelRequested: false };
      },
      agentStoreSync: {
        restoreAgentStore: async () => 'restored',
        backupAgentStore: async () => 0,
      },
      durableHeartbeatMs: 60_000,
    });

    const errOutcome = await errorActor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt21-err',
        attemptId: '20000000-0000-4000-8000-000000000513',
        cursorAgentId: 'agent-corrupt-2',
      }),
    });
    expect(errOutcome.status).toBe('failed');
    expect(errorPosted.find((b) => b.kind === 'terminal')).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      clearCursorAgentId: true,
    });
    errorSpy.mockRestore();
  });

  it('VT-22: simulated host exit with no orphaned run resumes cleanly with no extra close step', async () => {
    const closeOrphanedRun = jest.fn();
    const posted: AiRunIngestBody[] = [];

    const replacementActor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (_b, checkout, opts) => ({
        mode: 'resumed' as const,
        handle: {
          agentId: opts.resumeAgentId!,
          model: 'auto',
          workspaceRef: checkout.workspacePath,
          send: async () => makeImmediateOkRun('Clean resume'),
          cancel: async () => {
            closeOrphanedRun();
          },
          dispose: async () => {},
        },
      })),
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
        restoreAgentStore: async () => 'restored',
        backupAgentStore: async () => 1,
      },
      durableHeartbeatMs: 60_000,
    });

    const outcome = await replacementActor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt22',
        attemptId: '20000000-0000-4000-8000-000000000521',
        cursorAgentId: 'agent-clean-resume',
      }),
    });

    expect(outcome).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-clean-resume',
    });
    expect(closeOrphanedRun).not.toHaveBeenCalled();
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      cursorAgentId: 'agent-clean-resume',
      stageTimings: expect.objectContaining({ agentMode: 'resumed' }),
    });
  });

  it('VT-23: two users threads on the same replacement replica remain isolated (resuming Thread A reads only Thread A binding and store)', async () => {
    const restoredCalls: Array<{ threadId: string; workspacePath: string }> = [];
    const acquiredCalls: Array<{
      threadId: string;
      resumeAgentId: string | null | undefined;
      workspacePath: string;
    }> = [];

    const replacementActor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent: jest.fn(async (bootstrap, checkout, opts) => {
        acquiredCalls.push({
          threadId: bootstrap.specification.threadId,
          resumeAgentId: opts.resumeAgentId,
          workspacePath: checkout.workspacePath,
        });
        return {
          mode: 'resumed' as const,
          handle: {
            agentId: opts.resumeAgentId!,
            model: 'auto',
            workspaceRef: checkout.workspacePath,
            send: async () =>
              makeImmediateOkRun(
                `Reply for ${bootstrap.specification.threadId}`,
              ),
            dispose: async () => {},
          },
        };
      }),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: async () => ({
        container: 'artifacts',
        key: 'manifest.json',
      }),
      postIngest: async () => ({ ok: true, cancelRequested: false }),
      agentStoreSync: {
        restoreAgentStore: async (threadId, workspacePath) => {
          restoredCalls.push({ threadId, workspacePath });
          return 'restored';
        },
        backupAgentStore: async () => 1,
      },
      durableHeartbeatMs: 60_000,
    });

    // Thread B runs first on the shared replacement replica
    const outcomeB = await replacementActor.handleDurableTurn({
      threadId: THREAD_B,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt23-b',
        attemptId: '20000000-0000-4000-8000-000000000531',
        dispatchMessageId: 'dispatch-vt23-b',
        cursorAgentId: 'agent-user-b',
        specification: {
          ...makeDurableBootstrap().specification,
          threadId: THREAD_B,
          userId: 'user-b',
        },
      }),
    });
    expect(outcomeB).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-user-b',
    });

    restoredCalls.length = 0;
    acquiredCalls.length = 0;

    // Now Thread A resumes on the same replacement replica
    const outcomeA = await replacementActor.handleDurableTurn({
      threadId: THREAD_A,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt23-a',
        attemptId: '20000000-0000-4000-8000-000000000532',
        dispatchMessageId: 'dispatch-vt23-a',
        cursorAgentId: 'agent-user-a',
        specification: {
          ...makeDurableBootstrap().specification,
          threadId: THREAD_A,
          userId: 'user-a',
        },
      }),
    });
    expect(outcomeA).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-user-a',
    });

    expect(restoredCalls).toHaveLength(1);
    expect(restoredCalls[0]!.threadId).toBe(THREAD_A);
    expect(restoredCalls[0]!.workspacePath).toContain(THREAD_A);
    expect(restoredCalls[0]!.workspacePath).not.toContain(THREAD_B);

    expect(acquiredCalls).toHaveLength(1);
    expect(acquiredCalls[0]).toEqual({
      threadId: THREAD_A,
      resumeAgentId: 'agent-user-a',
      workspacePath: restoredCalls[0]!.workspacePath,
    });
  });
});
