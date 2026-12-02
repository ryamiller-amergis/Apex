/**
 * FEAT-007 / TBI-010 + TBI-011 — interactive session actor.
 *
 * Verifies the host-level invariants that are unit-testable without Dapr/Redis:
 *  - per-thread single-activation turn serialization (BR-015, VT-03 substitute)
 *  - warm grounded checkout reuse + live Agent cache across turns
 *  - immediate live "Starting agent…" phase before checkout/SDK
 *  - LIVE token fan-out to Redis (ephemeral) + first-token/turn telemetry
 *  - DURABLE final assistant message via ingest, delivered live with same id
 *  - cooperative cancellation via a heartbeat's ingest `cancelRequested` (BR-018)
 *  - stale-fence abort before further writes (BR-018)
 *  - graceful completion when Redis (publishLive) is unconfigured
 */
import { AiRunCallbackError, AiRunFenceConflictError } from '../services/aiRunsWorker/callbackClient';
import type { WorkerCursorExecutionRun } from '../services/aiRunsWorker/cursorExecution';
import type { CursorStreamEvent } from '../services/cursorExecutionCore';
import type {
  InteractiveCursorAgentHandle,
  InteractiveSendOptions,
} from '../services/interactiveActorHost/interactiveCursorExecution';
import {
  createInteractiveSessionActor,
  INTERACTIVE_LOADING_CODE_DETAIL,
  INTERACTIVE_STARTING_DETAIL,
  INTERACTIVE_THINKING_DETAIL,
  type InteractiveActorDependencies,
  type InteractiveTurnRequest,
} from '../services/interactiveActorHost/interactiveSessionActor';
import type { WorkerTierTelemetry } from '../services/workerTierTelemetry';
import type { ExecutionSnapshot } from '../../shared/types/agentRunLifecycle';
import type { AiRunIngestBody, AiRunIngestResponse } from '../../shared/types/aiRunIngest';
import type { AgentRunEventEnvelope } from '../../shared/types/chat';

function makeSnapshot(
  threadId = 't1',
  overrides: Partial<ExecutionSnapshot> = {},
): ExecutionSnapshot {
  return {
    prompt: 'hello',
    model: 'auto',
    workspaceRef: '/warm/checkout',
    workflowClass: 'agent_home_chat',
    skillPath: 'skills/app-knowledge',
    projectId: 'proj-1',
    threadId,
    ...overrides,
  };
}

function makeRequest(overrides: Partial<InteractiveTurnRequest> = {}): InteractiveTurnRequest {
  const threadId = overrides.threadId ?? 't1';
  return {
    runId: 'run-1',
    threadId,
    projectId: 'proj-1',
    dispatchMessageId: 'dispatch-1',
    snapshot: makeSnapshot(threadId, overrides.snapshot),
    cursorAgentId: null,
    ...overrides,
  };
}

interface FakeAgentOptions {
  tokens?: string[];
  toolCall?: boolean;
  toolName?: string;
  agentId?: string | null;
  waitGate?: Promise<void>;
  onCancel?: () => void;
  onSend?: (sendOptions?: InteractiveSendOptions) => void;
  model?: string;
  workspaceRef?: string;
  waitStatus?: string;
  waitResult?: string;
  waitError?: { message: string };
  terminalStatusMessage?: string;
  waitThrows?: Error;
}

function makeAgentHandle(options: FakeAgentOptions = {}): InteractiveCursorAgentHandle {
  const run: WorkerCursorExecutionRun = {
    supports: (capability: string) =>
      capability === 'stream' || capability === 'cancel',
    async *stream(): AsyncIterable<CursorStreamEvent> {
      if (options.toolCall) {
        yield { type: 'tool_call', name: options.toolName ?? 'ReadFile', status: 'running' };
      }
      for (const text of options.tokens ?? []) {
        yield { type: 'assistant', message: { content: [{ type: 'text', text }] } };
      }
      if (options.terminalStatusMessage) {
        yield {
          type: 'status',
          status: options.waitStatus ?? 'ERROR',
          message: options.terminalStatusMessage,
        };
      }
    },
    async wait() {
      if (options.waitGate) await options.waitGate;
      if (options.waitThrows) throw options.waitThrows;
      return {
        status: options.waitStatus ?? 'finished',
        result: options.waitResult,
        error: options.waitError,
      };
    },
    cancel: async () => {
      options.onCancel?.();
    },
  };
  return {
    agentId: options.agentId ?? null,
    model: options.model ?? 'auto',
    workspaceRef: options.workspaceRef ?? '/warm/checkout',
    send: async (_prompt, sendOptions) => {
      options.onSend?.(sendOptions);
      for (const text of options.tokens ?? []) {
        await sendOptions?.onDelta?.({ type: 'text-delta', text });
      }
      if ((options.tokens?.length ?? 0) > 0) {
        await sendOptions?.onDelta?.({ type: 'turn-ended' });
      }
      return run;
    },
    dispose: async () => {},
  };
}

function makeTelemetry(): WorkerTierTelemetry {
  return {
    interactiveFirstToken: jest.fn(),
    interactiveTurn: jest.fn(),
    interactiveInflight: jest.fn(),
    interactiveShed: jest.fn(),
    interactiveActorHealth: jest.fn(),
    interactiveReplay: jest.fn(),
    interactiveStage: jest.fn(),
    interactiveHeartbeats: jest.fn(),
  } as unknown as WorkerTierTelemetry;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface LiveCapture {
  publishLive: (
    threadId: string,
    envelope: AgentRunEventEnvelope,
  ) => Promise<void>;
  live: AgentRunEventEnvelope[];
}

function captureLive(): LiveCapture {
  const live: AgentRunEventEnvelope[] = [];
  return {
    live,
    publishLive: async (_threadId, envelope) => {
      live.push(envelope);
    },
  };
}

describe('interactiveSessionActor', () => {
  it('publishes Starting agent… before checkout / agent acquisition', async () => {
    const order: string[] = [];
    const { publishLive, live } = captureLive();
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => {
        order.push('checkout');
        return { workspacePath: '/warm/checkout' };
      }),
      acquireAgent: jest.fn(async () => {
        order.push('acquire');
        return makeAgentHandle({ tokens: ['ok'] });
      }),
      postIngest: async (): Promise<AiRunIngestResponse> => ({
        ok: true,
        cancelRequested: false,
      }),
      publishLive: async (threadId, envelope) => {
        if (envelope.event.type === 'phase') order.push('phase');
        await publishLive(threadId, envelope);
      },
    };

    await createInteractiveSessionActor(deps).handleTurn(makeRequest());

    expect(order[0]).toBe('phase');
    expect(order.indexOf('phase')).toBeLessThan(order.indexOf('checkout'));
    expect(order.indexOf('checkout')).toBeLessThan(order.indexOf('acquire'));
    const starting = live.find(
      (e) =>
        e.event.type === 'phase'
        && e.event.detail === INTERACTIVE_STARTING_DETAIL,
    );
    expect(starting).toBeDefined();
  });

  it('streams tokens live to Redis (ephemeral) and posts the durable final message + terminal', async () => {
    const posted: AiRunIngestBody[] = [];
    const telemetry = makeTelemetry();
    const { publishLive, live } = captureLive();
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => makeAgentHandle({ tokens: ['hi ', 'there'], agentId: 'agent-1' })),
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      }),
      publishLive,
      telemetry,
    };

    const actor = createInteractiveSessionActor(deps);
    const outcome = await actor.handleTurn(makeRequest());

    expect(outcome.status).toBe('completed');
    if (outcome.status === 'completed') {
      expect(outcome.cursorAgentId).toBe('agent-1');
    }

    // Tokens ride Redis (ephemeral) — NOT durable ingest.
    expect(posted.some((b) => b.kind === 'progress' && b.event?.type === 'token')).toBe(
      false,
    );
    const liveTokens = live.filter((e) => e.event.type === 'token');
    expect(liveTokens.map((e) => (e.event as { text: string }).text).join('')).toBe(
      'hi there',
    );

    // Final assistant message is durable (ingest) AND delivered live with the
    // SAME message id so the client de-dupes the live copy vs replay.
    const durableMessage = posted.find(
      (b) => b.kind === 'progress' && b.event?.type === 'message',
    );
    const liveMessage = live.find((e) => e.event.type === 'message');
    expect(durableMessage).toBeDefined();
    expect(liveMessage).toBeDefined();
    const durableId = (durableMessage as { event: { message: { id: string; text: string } } })
      .event.message;
    const liveId = (liveMessage!.event as { message: { id: string } }).message;
    expect(durableId.text).toBe('hi there');
    expect(liveId.id).toBe(durableId.id);

    const terminal = posted.find((b) => b.kind === 'terminal' && b.status === 'completed');
    expect(terminal).toEqual(
      expect.objectContaining({
        kind: 'terminal',
        status: 'completed',
        cursorAgentId: 'agent-1',
      }),
    );
    expect(telemetry.interactiveFirstToken).toHaveBeenCalledTimes(1);
    expect(telemetry.interactiveTurn).toHaveBeenCalledTimes(1);
    expect(telemetry.interactiveStage).toHaveBeenCalled();
  });

  it('completes durably when Redis (publishLive) is unconfigured', async () => {
    const posted: AiRunIngestBody[] = [];
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => makeAgentHandle({ tokens: ['answer'] })),
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      }),
      // no publishLive → default no-op fan-out
    };

    const actor = createInteractiveSessionActor(deps);
    const outcome = await actor.handleTurn(makeRequest());

    expect(outcome.status).toBe('completed');
    // The durable answer + terminal still land even with no live bus.
    expect(
      posted.some((b) => b.kind === 'progress' && b.event?.type === 'message'),
    ).toBe(true);
    expect(posted.some((b) => b.kind === 'terminal' && b.status === 'completed')).toBe(
      true,
    );
  });

  it('cooperatively cancels the turn when a heartbeat reports cancelRequested', async () => {
    const posted: AiRunIngestBody[] = [];
    const onCancel = jest.fn();
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => makeAgentHandle({ toolCall: true, onCancel })),
      // heartbeat on every sink event so cancellation is observed immediately.
      heartbeatMs: 0,
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        posted.push(body);
        // A progress heartbeat surfaces an operator/user stop.
        return { ok: true, cancelRequested: body.kind === 'progress' };
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    const outcome = await actor.handleTurn(makeRequest());

    expect(outcome.status).toBe('cancelled');
    expect(onCancel).toHaveBeenCalled();
    expect(posted.some((b) => b.kind === 'cancel_ack')).toBe(true);
    expect(posted.some((b) => b.kind === 'terminal' && b.status === 'completed')).toBe(
      false,
    );
  });

  it('does not surface Interactive turn failed when Stop races ahead of the heartbeat', async () => {
    const posted: AiRunIngestBody[] = [];
    const { publishLive, live } = captureLive();
    const onCancel = jest.fn();
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => makeAgentHandle({ toolCall: true, onCancel })),
      heartbeatMs: 0,
      publishLive,
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        posted.push(body);
        if (body.kind === 'progress') {
          // Mimic cancelRun terminalizing before the actor observes cancelRequested.
          throw new AiRunCallbackError(
            'Cannot apply progress to cancelled run',
            409,
            'AI_RUN_ILLEGAL_TRANSITION',
          );
        }
        return { ok: true, cancelRequested: false };
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    const outcome = await actor.handleTurn(makeRequest());

    expect(outcome.status).toBe('cancelled');
    expect(onCancel).toHaveBeenCalled();
    expect(posted.some((b) => b.kind === 'cancel_ack')).toBe(true);
    expect(live.some((e) => e.event.type === 'error')).toBe(false);
    expect(live.some((e) => e.event.type === 'done')).toBe(true);
  });

  it('aborts the turn on a stale dispatch fence before any further write', async () => {
    const posted: AiRunIngestBody[] = [];
    const onCancel = jest.fn();
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => makeAgentHandle({ toolCall: true, onCancel })),
      heartbeatMs: 0,
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        if (body.kind === 'progress') {
          throw new AiRunFenceConflictError('stale dispatch fence');
        }
        posted.push(body);
        return { ok: true, cancelRequested: false };
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    const outcome = await actor.handleTurn(makeRequest());

    expect(outcome.status).toBe('fence-conflict');
    expect(onCancel).toHaveBeenCalled();
    expect(posted.some((b) => b.kind === 'terminal' && b.status === 'completed')).toBe(
      false,
    );
  });

  it('surfaces a specific, redacted failure reason on a fatal turn error', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const { publishLive, live } = captureLive();
    const fatal = Object.assign(new Error('spawn bash ENOENT'), { code: 'ENOENT' });
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => {
        throw fatal;
      }),
      publishLive,
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    await expect(actor.handleTurn(makeRequest())).rejects.toThrow();

    const liveError = live.find((e) => e.event.type === 'error');
    expect(liveError?.event).toMatchObject({ type: 'error', errorCode: 'fatal' });
    const surfaced = (liveError?.event as { error: string }).error;
    expect(surfaced).toContain('Interactive turn failed');
    expect(surfaced).toContain('ENOENT');

    const terminal = posted.find(
      (b) => b.kind === 'terminal' && b.status === 'failed',
    );
    expect(terminal).toBeDefined();
    expect((terminal as { detail?: string }).detail).toContain('ENOENT');

    errorSpy.mockRestore();
  });

  it('redacts secret-bearing fatal error messages to the error class only', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const posted: AiRunIngestBody[] = [];
    const { publishLive } = captureLive();
    const secret = new Error('Authorization: Bearer sk-supersecrettoken12345');
    const deps: InteractiveActorDependencies = {
      openWarmCheckout: jest.fn(async () => ({ workspacePath: '/warm/checkout' })),
      acquireAgent: jest.fn(async () => {
        throw secret;
      }),
      publishLive,
      postIngest: jest.fn(async (_p, _r, body): Promise<AiRunIngestResponse> => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    await expect(actor.handleTurn(makeRequest())).rejects.toThrow();

    const terminal = posted.find(
      (b) => b.kind === 'terminal' && b.status === 'failed',
    );
    const detail = (terminal as { detail?: string }).detail ?? '';
    expect(detail).toContain('Interactive turn failed');
    expect(detail).not.toContain('Bearer');
    expect(detail).not.toContain('supersecrettoken');

    errorSpy.mockRestore();
  });

  it('serializes turns per thread, reuses checkout, and reuses the live Agent cache', async () => {
    const gate = deferred();
    const startOrder: string[] = [];
    const openWarmCheckout = jest.fn(async () => ({ workspacePath: '/warm/checkout' }));
    const sendCounts: number[] = [];
    let call = 0;
    const sharedHandle = makeAgentHandle({
      tokens: ['ok'],
      agentId: 'agent-1',
      onSend: () => {
        call += 1;
        startOrder.push(`turn-${call}`);
        sendCounts.push(call);
      },
    });
    // First send blocks until the gate resolves so we can observe serialization.
    const originalSend = sharedHandle.send;
    sharedHandle.send = async (prompt) => {
      const run = await originalSend(prompt);
      if (call === 1) {
        const gatedWait = run.wait.bind(run);
        run.wait = async () => {
          await gate.promise;
          return gatedWait();
        };
      }
      return run;
    };

    const acquireAgent = jest.fn(async () => sharedHandle);
    const deps: InteractiveActorDependencies = {
      openWarmCheckout,
      acquireAgent,
      postIngest: async (): Promise<AiRunIngestResponse> => ({
        ok: true,
        cancelRequested: false,
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    const first = actor.handleTurn(makeRequest({ runId: 'run-1' }));
    const second = actor.handleTurn(makeRequest({ runId: 'run-2' }));

    // Wait until the first turn has acquired + sent (blocked on wait gate).
    for (let i = 0; i < 50 && sendCounts.length === 0; i += 1) {
      await Promise.resolve();
    }
    expect(acquireAgent).toHaveBeenCalledTimes(1);
    // Second turn must still be queued behind the first (BR-015).
    expect(sendCounts).toEqual([1]);

    gate.resolve();
    const [firstOutcome, secondOutcome] = await Promise.all([first, second]);

    expect(firstOutcome.status).toBe('completed');
    expect(secondOutcome.status).toBe('completed');
    expect(startOrder).toEqual(['turn-1', 'turn-2']);
    // Warm checkout opened once and reused across both turns.
    expect(openWarmCheckout).toHaveBeenCalledTimes(1);
    // Live Agent acquired once; second turn is a cache hit (send only).
    expect(acquireAgent).toHaveBeenCalledTimes(1);
    expect(sendCounts).toEqual([1, 2]);
  });

  it('invalidates the live Agent and checkout when workspaceRef changes', async () => {
    const disposeCheckout = jest.fn(async () => {});
    const disposeAgent = jest.fn(async () => {});
    const openWarmCheckout = jest.fn(async (_threadId, snapshot) => ({
      workspacePath: snapshot.workspaceRef,
      dispose: disposeCheckout,
    }));
    const acquireAgent = jest.fn(
      async (snapshot: Readonly<ExecutionSnapshot>) =>
        makeAgentHandle({
          tokens: ['ok'],
          agentId: 'agent-1',
          model: snapshot.model,
          workspaceRef: snapshot.workspaceRef,
          onSend: () => {},
        }),
    );
    // Override dispose on returned handles.
    acquireAgent.mockImplementation(async (snapshot: Readonly<ExecutionSnapshot>) => {
      const handle = makeAgentHandle({
        tokens: ['ok'],
        agentId: 'agent-x',
        model: snapshot.model,
        workspaceRef: snapshot.workspaceRef,
      });
      handle.dispose = disposeAgent;
      return handle;
    });

    const deps: InteractiveActorDependencies = {
      openWarmCheckout,
      acquireAgent,
      postIngest: async (): Promise<AiRunIngestResponse> => ({
        ok: true,
        cancelRequested: false,
      }),
    };

    const actor = createInteractiveSessionActor(deps);
    await actor.handleTurn(
      makeRequest({
        runId: 'run-1',
        snapshot: makeSnapshot('t1', { workspaceRef: '/warm/a' }),
      }),
    );
    await actor.handleTurn(
      makeRequest({
        runId: 'run-2',
        snapshot: makeSnapshot('t1', { workspaceRef: '/warm/b' }),
      }),
    );

    expect(openWarmCheckout).toHaveBeenCalledTimes(2);
    expect(acquireAgent).toHaveBeenCalledTimes(2);
    expect(disposeAgent).toHaveBeenCalled();
    expect(disposeCheckout).toHaveBeenCalled();
  });
});

describe('interactiveSessionActor durable turns (Task 4 remediation)', () => {
  const TURN_ID = '10000000-0000-4000-8000-000000000001';
  const THREAD_ID = '10000000-0000-4000-8000-000000000002';
  const USER_ID = '10000000-0000-4000-8000-000000000003';

  function makeDurableBootstrap(
    overrides: Partial<
      import('../../shared/types/aiRunIngest').InteractiveActorBootstrap
    > = {},
  ): import('../../shared/types/aiRunIngest').InteractiveActorBootstrap {
    const attemptId =
      overrides.attemptId ?? '20000000-0000-4000-8000-000000000003';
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
      },
      runId: 'run-durable-1',
      attemptId,
      attemptNumber: 1,
      attemptStatus: 'dispatched',
      dispatchMessageId: 'dispatch-durable-1',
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

  it('reuses one thread workspace and the warm Agent across durable turns', async () => {
    const destinations: string[] = [];
    const dispose = jest.fn(async () => {});
    const materializeWorkspace = jest.fn(
      async (_bootstrap, destination: string) => {
        destinations.push(destination);
        return {
          workspacePath: destination,
          dispose,
        };
      },
    );
    const uploadAttemptArtifacts = jest.fn(async () => ({
      container: 'artifacts',
      key: 'runs/r/attempts/1/manifest.json',
    }));
    const posted: AiRunIngestBody[] = [];
    const acquireAgent = jest.fn(async (_s, checkout) =>
      makeAgentHandle({
        tokens: ['ok'],
        agentId: 'agent-1',
        workspaceRef: checkout.workspacePath,
      }),
    );

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent,
      materializeWorkspace,
      uploadAttemptArtifacts,
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const first = makeDurableBootstrap({
      attemptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    const second = makeDurableBootstrap({
      attemptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      dispatchMessageId: 'dispatch-durable-2',
      runId: 'run-durable-2',
    });

    await actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap: first });
    await actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap: second });

    expect(materializeWorkspace).toHaveBeenCalledTimes(2);
    expect(destinations[0]).toEqual(destinations[1]);
    expect(destinations[0]).toContain('apex-interactive-thread');
    expect(destinations[0]).toContain(THREAD_ID);
    expect(acquireAgent).toHaveBeenCalledTimes(1);
    expect(dispose).not.toHaveBeenCalled();
  });

  it('re-acquires the Agent with the updated checkout reader when Brainstorm sources are attached mid-session without deleting the thread workspace', async () => {
    const disposeWorkspace = jest.fn(async () => {});
    const disposeFirstAgent = jest.fn(async () => {});
    const materializeWorkspace = jest.fn(async (_bootstrap, destination: string) => ({
      workspacePath: destination,
      dispose: disposeWorkspace,
    }));
    const uploadAttemptArtifacts = jest.fn(async () => ({
      container: 'artifacts',
      key: 'runs/r/attempts/1/manifest.json',
    }));
    let acquireCount = 0;
    const acquireDurableAgent = jest.fn(async (_bootstrap, checkout, options) => {
      acquireCount += 1;
      const handle = makeAgentHandle({
        tokens: ['ok'],
        agentId: 'agent-1',
        workspaceRef: checkout.workspacePath,
      });
      if (acquireCount === 1) {
        handle.dispose = disposeFirstAgent;
      }
      return {
        mode: options.resumeAgentId ? ('resumed' as const) : ('recreated' as const),
        handle,
      };
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace,
      uploadAttemptArtifacts,
      postIngest: async () => ({ ok: true, cancelRequested: false }),
    });

    const first = makeDurableBootstrap({
      attemptId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    const second = makeDurableBootstrap({
      attemptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      dispatchMessageId: 'dispatch-durable-2',
      runId: 'run-durable-2',
      cursorAgentId: 'agent-1',
      specification: {
        ...first.specification,
        workflowClass: 'brainstorm',
        brainstorm: {
          sessionId: '6235c06e-fe38-4ba2-a39f-8815bd5b66de',
          creatorContext: { displayName: 'Ryan', roles: [], groups: [], bio: null },
          sourceLimits: { workspaceMaxBytes: 1_000_000, maxConcurrentClones: 3, inactivityMs: 60_000 },
          sources: {
            readRoots: [
              {
                kind: 'project-repository',
                sourceId: '3c0076d1-02bf-4914-bbd1-cdbc37b854f1',
                displayName: 'Amego',
                provider: 'ado',
                project: 'Amego',
                repository: 'Amego',
                commitSha: 'f'.repeat(40),
                workspacePath: '/tmp/amego',
              },
            ],
            mcpServers: [],
            unavailableSources: [],
            instructions: '',
          },
          artifact: { type: null, version: 0, markdown: '' },
          intent: { kind: 'chat' },
        },
      },
    });

    await actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap: first });
    await actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap: second });

    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({ resumeAgentId: 'agent-1' });
    expect(disposeFirstAgent).toHaveBeenCalledTimes(1);
    // The thread workspace must stay intact so the newly mounted sources are not deleted.
    expect(disposeWorkspace).not.toHaveBeenCalled();
  });

  it('sends each turn its own tool proxy URLs when the warm Agent is reused', async () => {
    const handle = makeAgentHandle({ tokens: ['ok'], agentId: 'agent-1' });
    const send = jest.spyOn(handle, 'send');
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) => {
        handle.workspaceRef = checkout.workspacePath;
        return handle;
      }),
      materializeWorkspace: jest.fn(async (_bootstrap, destination: string) => ({
        workspacePath: destination,
        dispose: async () => {},
      })),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async () => ({ ok: true, cancelRequested: false }),
    });
    const toolsFor = (token: string) => ({
      'ado-skills': { url: `https://apex.example/api/internal/ai-runs/r/tools/ado-skills?token=${token}` },
    });

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({ mcpServers: toolsFor('first') }),
    });
    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        attemptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        dispatchMessageId: 'dispatch-durable-2',
        runId: 'run-durable-2',
        mcpServers: toolsFor('second'),
      }),
    });

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][1]).toMatchObject({ mcpServers: toolsFor('first') });
    expect(send.mock.calls[1][1]).toMatchObject({ mcpServers: toolsFor('second') });
  });

  it('retries an MCP follow-up when the first draft does not call a tool', async () => {
    const first = makeAgentHandle({
      tokens: ['Here is SQL you can run.'],
      agentId: 'agent-mcp',
    });
    const secondRun: WorkerCursorExecutionRun = {
      supports: (capability: string) =>
        capability === 'stream' || capability === 'cancel',
      async *stream(): AsyncIterable<CursorStreamEvent> {
        yield {
          type: 'assistant',
          message: {
            content: [{
              type: 'tool_use',
              id: 'tool-call-1',
              name: 'list_users',
              input: {},
            }],
          },
        };
        yield {
          type: 'assistant',
          message: {
            content: [{
              type: 'text',
              text: '42 users had their latest sign-in today.',
            }],
          },
        };
        yield { type: 'apex_turn_end' };
      },
      wait: async () => ({ status: 'finished' }),
      cancel: async () => {},
    };
    const sentPrompts: string[] = [];
    let sendCount = 0;
    const handle: InteractiveCursorAgentHandle = {
      ...first,
      send: async (prompt, options) => {
        sentPrompts.push(prompt);
        sendCount += 1;
        if (sendCount === 1) return first.send(prompt, options);
        return secondRun;
      },
    };
    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) => {
        handle.workspaceRef = checkout.workspacePath;
        return handle;
      }),
      materializeWorkspace: jest.fn(async (_bootstrap, destination: string) => ({
        workspacePath: destination,
        dispose: async () => {},
      })),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });
    const base = makeDurableBootstrap();
    const descriptor = {
      kind: 'internal-proxy' as const,
      serverName: 'mcp-server' as const,
      connectionId: '30000000-0000-4000-8000-000000000004',
      boundUserId: USER_ID,
      enableRepoBrowse: false as const,
    };

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: {
        ...base,
        specification: {
          ...base.specification,
          currentMessage: {
            ...base.specification.currentMessage,
            text: "Count users whose last_sign_in_at falls on today's date.",
          },
          transcript: [
            {
              id: '40000000-0000-4000-8000-000000000001',
              role: 'user',
              text: 'How many people logged in today?',
              timestamp: '2026-10-23T21:13:22.371-04:00',
            },
            {
              id: '40000000-0000-4000-8000-000000000002',
              role: 'agent',
              text: 'The connected server does not expose a login-events report.',
              timestamp: '2026-10-23T21:13:46.749-04:00',
            },
          ],
          mcpServers: [descriptor],
        },
        mcpServers: {
          'mcp-server': { url: 'https://apex.example/mcp?token=test' },
        },
      },
    });

    expect(sentPrompts).toHaveLength(2);
    expect(sentPrompts[1]).toContain('Discard that draft');
    expect(sentPrompts[1]).toContain(
      "Count users whose last_sign_in_at falls on today's date.",
    );
    const progressTypes = posted.flatMap((body) =>
      body.kind === 'progress' && body.event ? [body.event.type] : [],
    );
    expect(progressTypes).toContain('tool_call');
    const messages = posted
      .filter((body) => body.kind === 'progress' && body.event?.type === 'message')
      .map((body) => body.kind === 'progress' && body.event?.type === 'message'
        ? body.event.message.text
        : '');
    expect(messages).toContain('42 users had their latest sign-in today.');
    expect(messages).not.toContain('Here is SQL you can run.');
  });

  it('marks guided interview replies and rebuilds the Agent when the phase changes', async () => {
    const posted: AiRunIngestBody[] = [];
    const acquireDurableAgent = jest.fn(async (bootstrap, checkout) => ({
      mode: 'recreated' as const,
      handle: {
        ...makeAgentHandle({
          tokens: ['What happens today?'],
          agentId: 'agent-1',
          workspaceRef: checkout.workspacePath,
        }),
        interviewPhase: bootstrap.specification.guidedInterview?.phase ?? null,
      },
    }));
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: async () => ({ container: 'artifacts', key: 'manifest.json' }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });
    const guidedTurn = (phase: 'product' | 'technical') => {
      const base = makeDurableBootstrap();
      return {
        ...base,
        specification: {
          ...base.specification,
          workflowClass: 'interview' as const,
          guidedInterview: {
            phase,
            turn: {
              phase: phase === 'product' ? ('discovery' as const) : ('technical' as const),
              question: 1,
              total: phase === 'product' ? 6 : 5,
              topic: 'Topic',
              marker: phase === 'product'
                ? '[[interview-phase:discovery:1:6]]'
                : '[[interview-phase:technical:1:5]]',
              instruction: 'Ask one question.',
            },
          },
        },
      };
    };

    await actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap: guidedTurn('product') });
    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: {
        ...guidedTurn('product'),
        attemptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        dispatchMessageId: 'dispatch-durable-2',
        runId: 'run-durable-2',
      },
    });
    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: {
        ...guidedTurn('technical'),
        attemptId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        dispatchMessageId: 'dispatch-durable-3',
        runId: 'run-durable-3',
      },
    });

    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    const replies = posted.flatMap((body) =>
      body.kind === 'progress' && body.event?.type === 'message'
        ? [body.event.message.text]
        : [],
    );
    expect(replies[0]).toBe(
      '[[interview-phase:discovery:1:6]]\n\nWhat happens today?\n\nSkip — decide later',
    );
    expect(replies[2]).toBe('[[interview-phase:technical:1:5]]\n\nWhat happens today?');
  });

  describe('idle thread workspaces', () => {
    const OTHER_THREAD_ID = '10000000-0000-4000-8000-000000000009';

    function makeTwoThreadActor(options: {
      onMaterialize?: (
        threadId: string,
        reclaimDisk: (() => Promise<void>) | undefined,
      ) => Promise<void>;
    } = {}) {
      let clock = 1_000_000;
      const events: string[] = [];
      const agentOptions = new Map<string, FakeAgentOptions>();
      const threadOf = (destination: string): string =>
        destination.includes(OTHER_THREAD_ID) ? OTHER_THREAD_ID : THREAD_ID;
      const actor = createInteractiveSessionActor({
        openWarmCheckout: jest.fn(),
        acquireAgent: jest.fn(async (_s, checkout) => {
          const opts: FakeAgentOptions = {
            tokens: ['ok'],
            workspaceRef: checkout.workspacePath,
          };
          agentOptions.set(threadOf(checkout.workspacePath), opts);
          return makeAgentHandle(opts);
        }),
        materializeWorkspace: async (_bootstrap, destination, _signal, materializeOptions) => {
          const threadId = threadOf(destination);
          events.push(`materialize:${threadId}`);
          await options.onMaterialize?.(threadId, materializeOptions?.reclaimDisk);
          return {
            workspacePath: destination,
            dispose: async () => {
              events.push(`release:${threadId}`);
            },
          };
        },
        uploadAttemptArtifacts: jest.fn(async () => ({
          container: 'artifacts',
          key: 'runs/r/attempts/1/manifest.json',
        })),
        postIngest: async () => ({ ok: true, cancelRequested: false }),
        now: () => clock,
      });
      const turn = (threadId: string, attempt: string, sha?: string) => {
        const base = makeDurableBootstrap({
          attemptId: `${attempt}0000000-0000-4000-8000-000000000000`,
          dispatchMessageId: `dispatch-${attempt}`,
          runId: `run-${attempt}`,
        });
        const bootstrap = sha
          ? {
              ...base,
              specification: {
                ...base.specification,
                grounding: {
                  provider: 'github' as const,
                  project: 'proj-1',
                  repository: 'owner/repo',
                  sha,
                  profileId: 'profile-1',
                },
              },
            }
          : base;
        return actor.handleDurableTurn({ threadId, bootstrap });
      };
      return {
        actor,
        events,
        agentOptions,
        turn,
        advance: (ms: number) => {
          clock += ms;
        },
      };
    }

    it('releases a workspace idle past the cache TTL before the next checkout', async () => {
      const harness = makeTwoThreadActor();
      await harness.turn(OTHER_THREAD_ID, 'a');
      harness.advance(11 * 60_000);
      await harness.turn(THREAD_ID, 'b');

      expect(harness.events).toEqual([
        `materialize:${OTHER_THREAD_ID}`,
        `release:${OTHER_THREAD_ID}`,
        `materialize:${THREAD_ID}`,
      ]);
    });

    it('keeps a recently used workspace until a checkout asks to reclaim disk', async () => {
      const harness = makeTwoThreadActor({
        onMaterialize: async (threadId, reclaimDisk) => {
          if (threadId === THREAD_ID) await reclaimDisk?.();
        },
      });
      await harness.turn(OTHER_THREAD_ID, 'a');
      harness.advance(60_000);
      await harness.turn(THREAD_ID, 'b');

      expect(harness.events).toEqual([
        `materialize:${OTHER_THREAD_ID}`,
        `materialize:${THREAD_ID}`,
        `release:${OTHER_THREAD_ID}`,
      ]);
    });

    it("releases the thread's own worktree from an earlier commit before checking out the new one", async () => {
      const harness = makeTwoThreadActor();
      await harness.turn(THREAD_ID, 'a', '1'.repeat(40));
      await harness.turn(THREAD_ID, 'b', '2'.repeat(40));

      expect(harness.events).toEqual([
        `materialize:${THREAD_ID}`,
        `release:${THREAD_ID}`,
        `materialize:${THREAD_ID}`,
      ]);
    });

    it('never releases the workspace of a thread whose turn is running', async () => {
      const gate = deferred();
      const harness = makeTwoThreadActor({
        onMaterialize: async (threadId, reclaimDisk) => {
          if (threadId === THREAD_ID) await reclaimDisk?.();
        },
      });
      await harness.turn(OTHER_THREAD_ID, 'a');
      const cachedOptions = harness.agentOptions.get(OTHER_THREAD_ID);
      if (!cachedOptions) throw new Error('expected a cached agent');
      cachedOptions.waitGate = gate.promise;
      harness.advance(11 * 60_000);

      const running = harness.turn(OTHER_THREAD_ID, 'c');
      await new Promise((resolve) => setTimeout(resolve, 20));
      await harness.turn(THREAD_ID, 'b');
      gate.resolve();
      await running;

      expect(harness.events).not.toContain(`release:${OTHER_THREAD_ID}`);
    });
  });

  it('ignores a repeated dispatch for an attempt that already started', async () => {
    const materializeWorkspace = jest.fn(async (_bootstrap, destination: string) => ({
      workspacePath: destination,
    }));
    const acquireAgent = jest.fn(async (_s, checkout) =>
      makeAgentHandle({ tokens: ['ok'], workspaceRef: checkout.workspacePath }),
    );
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent,
      materializeWorkspace,
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async () => ({ ok: true, cancelRequested: false }),
    });
    const bootstrap = makeDurableBootstrap();

    const [first, second] = await Promise.all([
      actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap }),
      actor.handleDurableTurn({ threadId: THREAD_ID, bootstrap }),
    ]);

    expect(first.status).toBe('completed');
    expect(second).toEqual({ status: 'duplicate' });
    expect(materializeWorkspace).toHaveBeenCalledTimes(1);
    expect(acquireAgent).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'an expired absolute deadline',
      { absoluteDeadlineAt: '2000-01-01T00:00:00.000Z' },
      { detail: 'Interactive absolute deadline exceeded', failureCategory: 'hard_timeout' },
    ],
    [
      'invalid effective deadlines',
      {
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 0,
          toolCallMs: 60_000,
        },
      },
      { detail: 'Interactive effective deadlines are missing or invalid' },
    ],
  ])('posts a failed terminal for %s instead of throwing', async (_label, overrides, expected) => {
    const posted: AiRunIngestBody[] = [];
    const materializeWorkspace = jest.fn();
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      materializeWorkspace,
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(overrides),
    });

    expect(outcome.status).toBe('failed');
    expect(posted).toEqual([
      expect.objectContaining({
        kind: 'terminal',
        status: 'failed',
        artifactsFlushed: false,
        ...expected,
      }),
    ]);
    expect(materializeWorkspace).not.toHaveBeenCalled();
  });

  it('posts completed terminal with artifactManifestRef only after upload succeeds', async () => {
    const posted: AiRunIngestBody[] = [];
    const manifestRef = {
      container: 'artifacts',
      key: 'runs/r/attempts/1/manifest.json',
    };
    const uploadAttemptArtifacts = jest.fn(async () => manifestRef);

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: [],
          agentId: 'agent-1',
          workspaceRef: checkout.workspacePath,
          waitStatus: 'FINISHED',
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
        dispose: async () => {},
      }),
      uploadAttemptArtifacts,
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(uploadAttemptArtifacts).toHaveBeenCalledTimes(1);
    const terminal = posted.find((b) => b.kind === 'terminal');
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'completed',
      artifactsFlushed: true,
      artifactManifestRef: manifestRef,
      stageTimings: {
        workspaceMs: expect.any(Number),
        agentAcquireMs: expect.any(Number),
        agentMode: 'recreated',
        workerTurnMs: expect.any(Number),
      },
    });
  });

  it('publishes a live label for each startup step of a grounded durable turn', async () => {
    const { publishLive, live } = captureLive();
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: ['ok'],
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
        dispose: async () => {},
      }),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async () => ({ ok: true, cancelRequested: false }),
      publishLive,
    });
    const base = makeDurableBootstrap();

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: {
        ...base,
        specification: {
          ...base.specification,
          grounding: {
            provider: 'github' as const,
            project: 'proj-1',
            repository: 'owner/repo',
            sha: 'a'.repeat(40),
            profileId: 'profile-1',
          },
        },
      },
    });

    const labels = live
      .filter((e) => e.event.type === 'phase')
      .map((e) => (e.event as { detail?: string }).detail);
    expect(labels).toEqual([
      INTERACTIVE_LOADING_CODE_DETAIL,
      INTERACTIVE_STARTING_DETAIL,
      INTERACTIVE_THINKING_DETAIL,
    ]);
  });

  function makeSendFailureActor(sendError: Error) {
    const { publishLive, live } = captureLive();
    const posted: AiRunIngestBody[] = [];
    const sentPrompts: string[] = [];
    let acquisitions = 0;
    const acquireAgent = jest.fn(async (_s, checkout, _options) => {
      acquisitions += 1;
      const handle = makeAgentHandle({
        tokens: ['ok'],
        agentId: `agent-${acquisitions}`,
        workspaceRef: checkout.workspacePath,
      });
      const failFirst = acquisitions === 1;
      return {
        ...handle,
        send: async (prompt: string, options?: Parameters<typeof handle.send>[1]) => {
          sentPrompts.push(prompt);
          if (failFirst) throw sendError;
          return handle.send(prompt, options);
        },
      };
    });
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent,
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
        dispose: async () => {},
      }),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      publishLive,
    });
    return { actor, acquireAgent, live, posted, sentPrompts };
  }

  it('reconnects once with a fresh Agent when send drops before any event', async () => {
    const { actor, acquireAgent, live, posted, sentPrompts } = makeSendFailureActor(
      Object.assign(new Error('Connection stalled'), {
        name: 'NetworkError',
        code: 'connection_stalled',
        isRetryable: true,
      }),
    );

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({ cursorAgentId: 'agent-prior' }),
    });

    expect(outcome.status).toBe('completed');
    expect(acquireAgent).toHaveBeenCalledTimes(2);
    expect(acquireAgent.mock.calls[1][2]).toMatchObject({ resumeAgentId: null });
    expect(sentPrompts).toEqual(['Hello', 'Hello (recreated)']);
    expect(live.some((e) => e.event.type === 'retrying')).toBe(true);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      cursorAgentId: 'agent-2',
      stageTimings: { agentMode: 'recreated' },
    });
  });

  it('does not retry a rate-limited send', async () => {
    const { actor, acquireAgent, posted } = makeSendFailureActor(
      Object.assign(new Error('Too many requests'), {
        name: 'RateLimitError',
        isRetryable: true,
      }),
    );

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(outcome.status).toBe('failed');
    expect(acquireAgent).toHaveBeenCalledTimes(1);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'failed',
    });
  });

  it('never claims artifactsFlushed when collect/upload is skipped', async () => {
    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: ['done'],
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      // uploadAttemptArtifacts intentionally omitted
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      actor.handleDurableTurn({
        threadId: THREAD_ID,
        bootstrap: makeDurableBootstrap(),
      }),
    ).resolves.toEqual({ status: 'failed' });

    const completed = posted.find(
      (b) => b.kind === 'terminal' && b.status === 'completed',
    );
    expect(completed).toBeUndefined();
    const failed = posted.find(
      (b) => b.kind === 'terminal' && b.status === 'failed',
    );
    expect(failed).toMatchObject({ artifactsFlushed: false });
  });

  it('persists the safe Cursor terminal error instead of an opaque status', async () => {
    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: [],
          waitStatus: 'ERROR',
          terminalStatusMessage: 'Custom tool schema is invalid',
          waitError: { message: 'less useful wait error' },
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      actor.handleDurableTurn({
        threadId: THREAD_ID,
        bootstrap: makeDurableBootstrap(),
      }),
    ).resolves.toEqual({ status: 'failed' });

    expect(posted.find((body) => body.kind === 'terminal')).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      detail:
        'Interactive turn failed: Error: Interactive turn ended with status: error: Custom tool schema is invalid',
    });
  });

  it('masks connection strings in a persisted Cursor terminal error', async () => {
    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: [],
          waitStatus: 'ERROR',
          terminalStatusMessage: 'Could not reach postgres://apex:hunter2@db.internal:5432/apex',
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(
      actor.handleDurableTurn({
        threadId: THREAD_ID,
        bootstrap: makeDurableBootstrap(),
      }),
    ).resolves.toEqual({ status: 'failed' });

    const terminal = posted.find((body) => body.kind === 'terminal');
    expect(terminal).toMatchObject({
      kind: 'terminal',
      status: 'failed',
      detail:
        'Interactive turn failed: Error: Interactive turn ended with status: error: Could not reach [redacted-connection-string]',
    });
  });

  it('reports the Cursor stream error when wait throws', async () => {
    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: [],
          terminalStatusMessage: 'Could not reach postgres://apex:hunter2@db.internal:5432/apex',
          waitThrows: new Error('socket hang up'),
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    jest.spyOn(console, 'error').mockImplementation(() => {});
    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    const terminal = posted.find((body) => body.kind === 'terminal');
    expect(terminal).toMatchObject({ kind: 'terminal', status: 'failed' });
    expect((terminal as { detail: string }).detail).toContain(
      'Could not reach [redacted-connection-string]',
    );
  });

  it('arms the tool deadline timer and fails with tool_timeout (not cancelled)', async () => {
    const posted: AiRunIngestBody[] = [];
    let cancelCalled = false;
    const waitGate = deferred();
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          toolCall: true,
          tokens: [],
          waitGate: waitGate.promise,
          workspaceRef: checkout.workspacePath,
          onCancel: () => {
            cancelCalled = true;
            waitGate.resolve();
          },
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const bootstrap = makeDurableBootstrap({
      absoluteDeadlineAt: new Date(Date.now() + 120_000).toISOString(),
      effectiveDeadlines: {
        repositoryPreparationMs: null,
        firstEventMs: 60_000,
        toolCallMs: 40,
      },
    });

    const turnPromise = actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap,
    });

    // Wait until a tool timer has been armed (clamped toolCallMs).
    let toolTimerCb: (() => void) | undefined;
    for (let i = 0; i < 100 && !toolTimerCb; i += 1) {
      await new Promise((r) => setImmediate(r));
      for (const call of setTimeoutSpy.mock.calls) {
        const delay = call[1];
        if (typeof delay === 'number' && delay > 0 && delay <= 40) {
          toolTimerCb = call[0] as () => void;
          break;
        }
      }
    }
    expect(toolTimerCb).toBeDefined();
    toolTimerCb!();

    const outcome = await turnPromise;
    expect(outcome).toEqual({
      status: 'failed',
      failureCategory: 'tool_timeout',
    });
    expect(cancelCalled).toBe(true);
    const terminal = posted.find((b) => b.kind === 'terminal');
    expect(terminal).toMatchObject({
      status: 'failed',
      failureCategory: 'tool_timeout',
      artifactsFlushed: false,
    });
    setTimeoutSpy.mockRestore();
  }, 15_000);

  it('lets a shell step run for the rest of the turn instead of the MCP stall limit', async () => {
    const waitGate = deferred();
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          toolCall: true,
          toolName: 'shell',
          tokens: [],
          waitGate: waitGate.promise,
          workspaceRef: checkout.workspacePath,
          onCancel: () => waitGate.resolve(),
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async () => ({ ok: true, cancelRequested: false }),
    });

    const turnPromise = actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        absoluteDeadlineAt: new Date(Date.now() + 120_000).toISOString(),
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 60_000,
          toolCallMs: 40,
        },
      }),
    });

    const longTimers: Array<{ delay: number; cb: () => void }> = [];
    for (let i = 0; i < 100 && longTimers.length < 2; i += 1) {
      await new Promise((r) => setImmediate(r));
      longTimers.length = 0;
      for (const call of setTimeoutSpy.mock.calls) {
        const delay = call[1];
        if (typeof delay === 'number' && delay > 60_000) {
          longTimers.push({ delay, cb: call[0] as () => void });
        }
      }
    }
    expect(longTimers.length).toBeGreaterThanOrEqual(2);
    // Both timers count down to the same deadline and tie when armed in the same
    // millisecond; the shell timer is armed later, so ties go to the later one.
    const shellTimer = longTimers.reduce((shorter, timer) =>
      timer.delay <= shorter.delay ? timer : shorter,
    );
    shellTimer.cb();
    await expect(turnPromise).resolves.toEqual({
      status: 'failed',
      failureCategory: 'tool_timeout',
    });
    setTimeoutSpy.mockRestore();
  }, 15_000);

  it('heartbeats from the start of a durable turn until it ends', async () => {
    const posted: AiRunIngestBody[] = [];
    const waitGate = deferred();
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: ['ok'],
          waitGate: waitGate.promise,
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      durableHeartbeatMs: 20,
    });

    const turn = actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });
    try {
      for (let i = 0; i < 100 && posted.length === 0; i += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(posted[0]).toMatchObject({ kind: 'heartbeat', attemptId: expect.any(String) });
      await new Promise((resolve) => setTimeout(resolve, 90));
    } finally {
      waitGate.resolve();
      await turn;
    }

    const beats = posted.filter((body) => body.kind === 'heartbeat').length;
    expect(beats).toBeGreaterThanOrEqual(3);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(posted.filter((body) => body.kind === 'heartbeat')).toHaveLength(beats);
  });

  it('reports the longest heartbeat gap and failed heartbeats when a durable turn ends', async () => {
    const telemetry = makeTelemetry();
    let clock = 0;
    let heartbeatCalls = 0;
    const waitGate = deferred();
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: ['ok'],
          waitGate: waitGate.promise,
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async (_p, _r, body) => {
        if (body.kind === 'heartbeat') {
          heartbeatCalls += 1;
          clock += 1_000;
          if (heartbeatCalls === 2) throw new Error('ingest unavailable');
        }
        return { ok: true, cancelRequested: false };
      },
      durableHeartbeatMs: 20,
      now: () => clock,
      telemetry,
    });

    const turn = actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });
    for (let i = 0; i < 200 && heartbeatCalls < 3; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    waitGate.resolve();
    await turn;

    expect(telemetry.interactiveHeartbeats).toHaveBeenCalledTimes(1);
    const [context, measurements] = jest.mocked(telemetry.interactiveHeartbeats).mock.calls[0]!;
    expect(context).toMatchObject({ lane: 'ai-runs-interactive' });
    expect(measurements.failed).toBe(1);
    expect(measurements.sent).toBeGreaterThanOrEqual(3);
    expect(measurements.maxGapMs).toBeGreaterThanOrEqual(2_000);
  });

  it('fails with hard_timeout when the Cursor run never settles past the absolute deadline', async () => {
    const posted: AiRunIngestBody[] = [];
    let cancelCalled = false;
    const neverSettles = new Promise<void>(() => {});
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: ['pong'],
          waitGate: neverSettles,
          workspaceRef: checkout.workspacePath,
          onCancel: () => {
            cancelCalled = true;
          },
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        absoluteDeadlineAt: new Date(Date.now() + 100).toISOString(),
      }),
    });

    expect(outcome).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
    expect(cancelCalled).toBe(true);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'failed',
      detail: 'Interactive absolute deadline exceeded',
      failureCategory: 'hard_timeout',
      artifactsFlushed: false,
    });
  }, 15_000);

  it('reports a first-event timeout separately from the absolute deadline', async () => {
    const posted: AiRunIngestBody[] = [];
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          waitGate: new Promise<void>(() => {}),
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 50,
          toolCallMs: 60_000,
        },
      }),
    });

    expect(outcome).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'failed',
      detail: 'Interactive first event deadline exceeded',
      failureCategory: 'hard_timeout',
    });
  }, 15_000);

  it('times out a stalled Agent resume and recreates instead of resuming it next turn', async () => {
    const posted: AiRunIngestBody[] = [];
    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(() => new Promise<never>(() => {}))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeAgentHandle({
          tokens: ['Back again'],
          agentId: 'agent-new',
          workspaceRef: checkout.workspacePath,
        }),
      }));
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: async () => ({ container: 'artifacts', key: 'manifest.json' }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });
    const deadlines = {
      repositoryPreparationMs: null,
      firstEventMs: 50,
      toolCallMs: 60_000,
    };

    const stalled = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        cursorAgentId: 'agent-stuck',
        effectiveDeadlines: deadlines,
      }),
    });
    expect(stalled).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      detail: 'Interactive first event deadline exceeded',
    });

    const next = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        attemptId: '20000000-0000-4000-8000-000000000009',
        dispatchMessageId: 'dispatch-durable-2',
        cursorAgentId: 'agent-stuck',
        effectiveDeadlines: { ...deadlines, firstEventMs: 30_000 },
      }),
    });
    expect(next.status).toBe('completed');
    expect(acquireDurableAgent.mock.calls[0][2]).toEqual({ resumeAgentId: 'agent-stuck' });
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({ resumeAgentId: null });
  }, 15_000);

  it('fails a turn that goes silent after its first event', async () => {
    const posted: AiRunIngestBody[] = [];
    const silentRun: WorkerCursorExecutionRun = {
      supports: (capability: string) =>
        capability === 'stream' || capability === 'cancel',
      async *stream(): AsyncIterable<CursorStreamEvent> {
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Thinking' }] } };
        await new Promise<never>(() => {});
      },
      wait: () => new Promise<never>(() => {}),
      cancel: async () => {},
    };
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) => ({
        ...makeAgentHandle({ workspaceRef: checkout.workspacePath }),
        send: async () => silentRun,
      })),
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 100,
          toolCallMs: 60_000,
        },
      }),
    });

    expect(outcome).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      detail: 'Interactive turn went silent',
      failureCategory: 'hard_timeout',
    });
  }, 15_000);

  it('keeps the answer but drops an Agent whose run never stopped', async () => {
    const posted: AiRunIngestBody[] = [];
    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeAgentHandle({
          tokens: ['First answer'],
          agentId: 'agent-unsettled',
          waitGate: new Promise<void>(() => {}),
          workspaceRef: checkout.workspacePath,
        }),
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeAgentHandle({
          tokens: ['Second answer'],
          agentId: 'agent-new',
          workspaceRef: checkout.workspacePath,
        }),
      }));
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: async () => ({ container: 'artifacts', key: 'manifest.json' }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const first = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });
    expect(first).toEqual({ status: 'completed', cursorAgentId: null });
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      cursorAgentId: null,
    });

    const next = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        attemptId: '20000000-0000-4000-8000-000000000011',
        dispatchMessageId: 'dispatch-durable-4',
        cursorAgentId: 'agent-unsettled',
      }),
    });
    expect(next.status).toBe('completed');
    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({ resumeAgentId: null });
  }, 25_000);

  it('recreates instead of resuming an Agent whose turn went silent', async () => {
    const silentRun: WorkerCursorExecutionRun = {
      supports: (capability: string) =>
        capability === 'stream' || capability === 'cancel',
      async *stream(): AsyncIterable<CursorStreamEvent> {
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Thinking' }] } };
        await new Promise<never>(() => {});
      },
      wait: () => new Promise<never>(() => {}),
      cancel: async () => {},
    };
    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          ...makeAgentHandle({ agentId: 'agent-quiet', workspaceRef: checkout.workspacePath }),
          send: async () => silentRun,
        },
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeAgentHandle({
          tokens: ['Back again'],
          agentId: 'agent-new',
          workspaceRef: checkout.workspacePath,
        }),
      }));
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: async () => ({ container: 'artifacts', key: 'manifest.json' }),
      postIngest: async () => ({ ok: true, cancelRequested: false }),
    });

    const silent = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        cursorAgentId: 'agent-quiet',
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 100,
          toolCallMs: 60_000,
        },
      }),
    });
    expect(silent).toEqual({ status: 'failed', failureCategory: 'hard_timeout' });

    const next = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        attemptId: '20000000-0000-4000-8000-000000000010',
        dispatchMessageId: 'dispatch-durable-3',
        cursorAgentId: 'agent-quiet',
      }),
    });
    expect(next.status).toBe('completed');
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({ resumeAgentId: null });
  }, 15_000);

  it('fails when the Cursor stream closes before the turn finishes, even if dispose hangs', async () => {
    const posted: AiRunIngestBody[] = [];
    const closedRun: WorkerCursorExecutionRun = {
      supports: (capability: string) =>
        capability === 'stream' || capability === 'cancel',
      async *stream(): AsyncIterable<CursorStreamEvent> {
        yield { type: 'assistant', message: { content: [{ type: 'text', text: 'Partial' }] } };
      },
      wait: () => new Promise<never>(() => {}),
      cancel: async () => {},
    };
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) => ({
        ...makeAgentHandle({ workspaceRef: checkout.workspacePath }),
        send: async () => closedRun,
        dispose: () => new Promise<void>(() => {}),
      })),
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: jest.fn(),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });

    expect(outcome).toEqual({ status: 'failed' });
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'failed',
      detail: 'Interactive turn failed: Cursor stream closed before the turn finished',
    });
  }, 25_000);

  it('dual-publishes Redis live + durable progress with shared offsets; flush before message/terminal', async () => {
    const posted: AiRunIngestBody[] = [];
    const { publishLive, live } = captureLive();
    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(async (_s, checkout) =>
        makeAgentHandle({
          tokens: ['hello'],
          agentId: 'agent-shared',
          workspaceRef: checkout.workspacePath,
        }),
      ),
      materializeWorkspace: async (_b, destination) => ({
        workspacePath: destination,
      }),
      uploadAttemptArtifacts: jest.fn(async () => ({
        container: 'artifacts',
        key: 'runs/r/attempts/1/manifest.json',
      })),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
      publishLive,
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap(),
    });
    expect(outcome.status).toBe('completed');

    const durableTokens = posted.filter(
      (b): b is Extract<AiRunIngestBody, { kind: 'progress' }> & {
        event: { type: 'token'; text: string; streamOffset: number; streamEndOffset: number };
        eventId: string;
      } =>
        b.kind === 'progress'
        && b.event?.type === 'token'
        && typeof b.eventId === 'string'
        && typeof b.event.streamOffset === 'number'
        && typeof b.event.streamEndOffset === 'number',
    );
    expect(durableTokens.length).toBeGreaterThan(0);
    for (const body of durableTokens) {
      expect(body.eventId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(body.event.streamOffset).toBeGreaterThanOrEqual(0);
    }

    const liveTokens = live.filter((e) => e.event.type === 'token');
    expect(liveTokens.length).toBeGreaterThan(0);
    const liveById = new Map(liveTokens.map((e) => [e.eventId, e]));
    for (const body of durableTokens) {
      const shared = liveById.get(body.eventId);
      expect(shared).toBeDefined();
      expect(shared!.event).toEqual(
        expect.objectContaining({
          type: 'token',
          text: body.event.text,
          streamOffset: body.event.streamOffset,
          streamEndOffset: body.event.streamEndOffset,
        }),
      );
    }

    const tokenIdx = posted.findIndex(
      (b) => b.kind === 'progress' && b.event?.type === 'token',
    );
    const messageIdx = posted.findIndex(
      (b) => b.kind === 'progress' && b.event?.type === 'message',
    );
    const terminalIdx = posted.findIndex((b) => b.kind === 'terminal');
    expect(tokenIdx).toBeGreaterThanOrEqual(0);
    expect(messageIdx).toBeGreaterThan(tokenIdx);
    expect(terminalIdx).toBeGreaterThan(messageIdx);
  });

  it('auto-recreates once with warm-first-event-timeout when a warm cached Agent produces zero events by effectiveDeadlines.firstEventMs', async () => {
    const posted: AiRunIngestBody[] = [];
    const live: AgentRunEventEnvelope[] = [];
    const cancelHungWarmRun = jest.fn(async () => {});
    const disposeWarmHandle = jest.fn(async () => {});

    const hungZeroEventRun: WorkerCursorExecutionRun = {
      supports: (capability: string) =>
        capability === 'stream' || capability === 'cancel',
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<never>(() => {}),
        }),
      }),
      wait: () => new Promise<never>(() => {}),
      cancel: cancelHungWarmRun,
    };

    let warmSendCount = 0;
    const warmBase = makeAgentHandle({
      tokens: ['Q1 ready'],
      agentId: 'agent-warm-wedged',
    });
    const warmHandle: InteractiveCursorAgentHandle = {
      ...warmBase,
      dispose: disposeWarmHandle,
      send: jest.fn(async (prompt, opts) => {
        warmSendCount += 1;
        if (warmSendCount === 1) {
          return warmBase.send(prompt, opts);
        }
        return hungZeroEventRun;
      }),
    };

    const recreatedPrompts: string[] = [];
    const freshBase = makeAgentHandle({
      tokens: ['Q2 recovered cleanly'],
      agentId: 'agent-recreated-fresh',
    });
    const freshHandle: InteractiveCursorAgentHandle = {
      ...freshBase,
      send: jest.fn(async (prompt, opts) => {
        recreatedPrompts.push(prompt);
        return freshBase.send(prompt, opts);
      }),
    };

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: { ...warmHandle, workspaceRef: checkout.workspacePath },
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: { ...freshHandle, workspaceRef: checkout.workspacePath },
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
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    // Turn 1 populates the warm cache.
    const turn1 = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-q1',
        attemptId: '20000000-0000-4000-8000-000000000021',
        dispatchMessageId: 'dispatch-q1',
      }),
    });
    expect(turn1).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-warm-wedged',
    });

    posted.length = 0;
    live.length = 0;

    // Turn 2 hits the warm handle, stalls with zero events until firstEventMs, and auto-recreates in-turn.
    const turn2 = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-q2',
        attemptId: '20000000-0000-4000-8000-000000000022',
        dispatchMessageId: 'dispatch-q2',
        cursorAgentId: 'agent-warm-wedged',
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 40,
          toolCallMs: 60_000,
        },
      }),
    });

    expect(turn2).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-recreated-fresh',
    });
    expect(cancelHungWarmRun).toHaveBeenCalled();
    expect(disposeWarmHandle).toHaveBeenCalled();
    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({ resumeAgentId: null });
    expect(recreatedPrompts).toEqual(['Hello (recreated)']);
    expect(live.map((e) => e.event)).toContainEqual({
      type: 'retrying',
      attempt: 1,
      maxAttempts: 1,
      reason: 'reconnecting',
    });
    const retryingIdx = live.findIndex(
      (e) => e.event.type === 'retrying' && e.event.reason === 'reconnecting',
    );
    const thinkingAfterRetry = live
      .slice(retryingIdx + 1)
      .find(
        (e) =>
          e.event.type === 'phase' &&
          e.event.phase === 'analysis' &&
          e.event.status === 'running',
      );
    expect(thinkingAfterRetry).toBeDefined();
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      cursorAgentId: 'agent-recreated-fresh',
      recreateReason: 'warm-first-event-timeout',
      stageTimings: expect.objectContaining({
        agentMode: 'recreated',
        recreateReason: 'warm-first-event-timeout',
      }),
    });
  }, 15_000);

  it('auto-recreates once with warm-first-event-timeout when a resumed Agent produces zero events by effectiveDeadlines.firstEventMs', async () => {
    const posted: AiRunIngestBody[] = [];
    const live: AgentRunEventEnvelope[] = [];
    const cancelHungResumedRun = jest.fn(async () => {});

    const hungZeroEventRun: WorkerCursorExecutionRun = {
      supports: (capability: string) =>
        capability === 'stream' || capability === 'cancel',
      stream: () => ({
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<never>(() => {}),
        }),
      }),
      wait: () => new Promise<never>(() => {}),
      cancel: cancelHungResumedRun,
    };

    const acquireDurableAgent = jest
      .fn()
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'resumed' as const,
        handle: {
          ...makeAgentHandle({
            agentId: 'agent-resumed-wedged',
            workspaceRef: checkout.workspacePath,
          }),
          send: async () => hungZeroEventRun,
        },
      }))
      .mockImplementationOnce(async (_b, checkout) => ({
        mode: 'recreated' as const,
        handle: makeAgentHandle({
          tokens: ['Recovered from wedged resume'],
          agentId: 'agent-recreated-after-resume',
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
      publishLive: async (_t, env) => {
        live.push(env);
      },
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    const outcome = await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-resumed-stall',
        cursorAgentId: 'agent-resumed-wedged',
        effectiveDeadlines: {
          repositoryPreparationMs: null,
          firstEventMs: 40,
          toolCallMs: 60_000,
        },
      }),
    });

    expect(outcome).toEqual({
      status: 'completed',
      cursorAgentId: 'agent-recreated-after-resume',
    });
    expect(cancelHungResumedRun).toHaveBeenCalled();
    expect(acquireDurableAgent.mock.calls[0][2]).toEqual({
      resumeAgentId: 'agent-resumed-wedged',
    });
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({ resumeAgentId: null });
    expect(live.map((e) => e.event)).toContainEqual({
      type: 'retrying',
      attempt: 1,
      maxAttempts: 1,
      reason: 'reconnecting',
    });
    const retryingIdx = live.findIndex(
      (e) => e.event.type === 'retrying' && e.event.reason === 'reconnecting',
    );
    const thinkingAfterRetry = live
      .slice(retryingIdx + 1)
      .find(
        (e) =>
          e.event.type === 'phase' &&
          e.event.phase === 'analysis' &&
          e.event.status === 'running',
      );
    expect(thinkingAfterRetry).toBeDefined();
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      recreateReason: 'warm-first-event-timeout',
      stageTimings: expect.objectContaining({
        agentMode: 'recreated',
        recreateReason: 'warm-first-event-timeout',
      }),
    });
  }, 15_000);

  it('VT-16: reuses the warm cached Agent when bootstrap.disallowedTools matches (order- and duplicate-independent)', async () => {
    const disposeFirstAgent = jest.fn(async () => {});
    const posted: AiRunIngestBody[] = [];
    const acquireDurableAgent = jest.fn(async (_bootstrap, checkout) => {
      const handle = makeAgentHandle({
        tokens: ['ok'],
        agentId: 'agent-warm-disallowed',
        workspaceRef: checkout.workspacePath,
      });
      handle.dispose = disposeFirstAgent;
      return { mode: 'recreated' as const, handle };
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: async () => ({ container: 'artifacts', key: 'manifest.json' }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt16-same-1',
        attemptId: '30000000-0000-4000-8000-000000000001',
        dispatchMessageId: 'dispatch-vt16-same-1',
        disallowedTools: ['shell', 'task'],
      }),
    });
    posted.length = 0;

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt16-same-2',
        attemptId: '30000000-0000-4000-8000-000000000002',
        dispatchMessageId: 'dispatch-vt16-same-2',
        cursorAgentId: 'agent-warm-disallowed',
        disallowedTools: ['task', 'shell', 'task'],
      }),
    });

    expect(acquireDurableAgent).toHaveBeenCalledTimes(1);
    expect(disposeFirstAgent).not.toHaveBeenCalled();
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      stageTimings: expect.objectContaining({ agentMode: 'warm' }),
    });
  });

  it('VT-16: bypasses warm cache reuse and re-acquires when bootstrap.disallowedTools changes between turns', async () => {
    const disposeFirstAgent = jest.fn(async () => {});
    const posted: AiRunIngestBody[] = [];
    let acquireCount = 0;
    const acquireDurableAgent = jest.fn(async (_bootstrap, checkout, options) => {
      acquireCount += 1;
      const handle = makeAgentHandle({
        tokens: ['ok'],
        agentId: acquireCount === 1 ? 'agent-1' : 'agent-2',
        workspaceRef: checkout.workspacePath,
      });
      if (acquireCount === 1) {
        handle.dispose = disposeFirstAgent;
      }
      return {
        mode: options.resumeAgentId ? ('resumed' as const) : ('recreated' as const),
        handle,
      };
    });

    const actor = createInteractiveSessionActor({
      openWarmCheckout: jest.fn(),
      acquireAgent: jest.fn(),
      acquireDurableAgent,
      materializeWorkspace: async (_b, destination) => ({ workspacePath: destination }),
      uploadAttemptArtifacts: async () => ({ container: 'artifacts', key: 'manifest.json' }),
      postIngest: async (_p, _r, body) => {
        posted.push(body);
        return { ok: true, cancelRequested: false };
      },
    });

    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt16-change-1',
        attemptId: '30000000-0000-4000-8000-000000000011',
        dispatchMessageId: 'dispatch-vt16-change-1',
        disallowedTools: ['shell'],
      }),
    });
    posted.length = 0;

    const updatedDisallowed = [
      'shell',
      'read',
      'grep',
      'glob',
      'ls',
      'semSearch',
      'task',
    ];
    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt16-change-2',
        attemptId: '30000000-0000-4000-8000-000000000012',
        dispatchMessageId: 'dispatch-vt16-change-2',
        cursorAgentId: 'agent-1',
        disallowedTools: updatedDisallowed,
      }),
    });

    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(acquireDurableAgent.mock.calls[1][0].disallowedTools).toEqual(
      updatedDisallowed,
    );
    expect(acquireDurableAgent.mock.calls[1][2]).toEqual({
      resumeAgentId: 'agent-1',
    });
    expect(disposeFirstAgent).toHaveBeenCalledTimes(1);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      stageTimings: expect.objectContaining({ agentMode: 'resumed' }),
    });

    // Turn 3 with the same updated list should now hit the warm cache for agent-2.
    posted.length = 0;
    await actor.handleDurableTurn({
      threadId: THREAD_ID,
      bootstrap: makeDurableBootstrap({
        runId: 'run-vt16-change-3',
        attemptId: '30000000-0000-4000-8000-000000000013',
        dispatchMessageId: 'dispatch-vt16-change-3',
        cursorAgentId: 'agent-2',
        disallowedTools: [...updatedDisallowed].reverse(),
      }),
    });

    expect(acquireDurableAgent).toHaveBeenCalledTimes(2);
    expect(posted.find((b) => b.kind === 'terminal')).toMatchObject({
      status: 'completed',
      stageTimings: expect.objectContaining({ agentMode: 'warm' }),
    });
  });
});
