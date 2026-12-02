/**
 * TBI-003 (DoD-0, DoD-1, DoD-2, NFR) & PBI-002 (AC-0, AC-1, AC-2, AC-3):
 * RED -> GREEN suite for `summary` normalization, grouped tool-request `groupId`,
 * `streamWithHeartbeat` (1.5 s quiet status), and terminal usage forwarding.
 */
import {
  createCursorRunEventEnvelope,
  executeCursorExecutionCore,
  HEARTBEAT_SILENCE_MS,
  HEARTBEAT_STATUS_DETAIL,
  HEARTBEAT_THINKING_DETAIL,
  INTERACTIVE_THINKING_DETAIL,
  streamWithHeartbeat,
  tokenFieldsForTerminalIngest,
  type CursorExecutionRun,
  type CursorStreamEvent,
} from '../services/cursorExecutionCore';
import type { ExecutionSnapshot } from '../../shared/types/agentRunLifecycle';
import type { AgentRunEventEnvelope, SseEvent } from '../../shared/types/chat';

const baseSnapshot: ExecutionSnapshot = {
  prompt: 'Inspect service',
  model: 'composer-2.5',
  workspaceRef: '/ws/core-test',
  workflowClass: 'agent_home_chat',
  skillPath: '',
  projectId: 'Apex',
  threadId: 'thread-core-1',
};

describe('cursorExecutionCore summary, tool groups, heartbeat, and usage (TBI-003 / PBI-002)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('TBI-003 DoD-0 / VT-19: normalizes summary running, completed, error, and fallback events without leaking summary text onto the event stream', async () => {
    const published: Array<{ event: SseEvent; envelope: AgentRunEventEnvelope }> = [];
    const completedSummaries: Array<{ text: string; fallback: boolean }> = [];

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        yield { type: 'summary', status: 'running' };
        yield {
          type: 'summary',
          status: 'completed',
          summary: 'Confidential summary text of 200 turns',
        };
        yield {
          type: 'summary',
          status: 'completed',
          fallback: true,
          summary: 'Trimmed fallback transcript',
        };
        yield { type: 'summary', status: 'error' };
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Reply ready.' }] },
        };
      },
      wait: async () => ({ status: 'finished', result: 'Reply ready.' }),
    };

    let seq = 0;
    await executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-sum-1', sourceInstance: 'test' },
      sink: {
        publish: (event, envelope) => {
          published.push({ event, envelope });
        },
      },
      hooks: {
        onSummaryCompleted: (payload) => {
          completedSummaries.push(payload);
        },
      },
      nextSequence: () => ++seq,
    });

    const summaryEvents = published
      .map((entry) => entry.event)
      .filter((event) => event.type === 'summary');
    expect(summaryEvents).toEqual([
      { type: 'summary', status: 'running' },
      { type: 'summary', status: 'completed' },
      { type: 'summary', status: 'fallback' },
      { type: 'summary', status: 'error' },
    ]);
    expect(JSON.stringify(published)).not.toContain('Confidential summary text');
    expect(JSON.stringify(published)).not.toContain('Trimmed fallback transcript');
    expect(completedSummaries).toEqual([
      { text: 'Confidential summary text of 200 turns', fallback: false },
      { text: 'Trimmed fallback transcript', fallback: true },
    ]);

    const fallbackEnvelope = createCursorRunEventEnvelope({
      threadId: 'thread-core-1',
      runId: 'run-sum-1',
      sourceInstance: 'test',
      sequence: 99,
      event: { type: 'summary', status: 'fallback' },
    });
    expect(fallbackEnvelope.status).toBe('completed');
  });

  it('TBI-003 DoD-0 / VT-20: preserves groupId on grouped tool_call and tool_status events', async () => {
    const published: SseEvent[] = [];

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        yield {
          type: 'assistant',
          group_id: 'step-group-7',
          message: {
            content: [
              { type: 'tool_use', id: 'call-a', name: 'read', input: { path: 'a.ts' } },
              { type: 'tool_use', id: 'call-b', name: 'grep', input: { pattern: 'foo' } },
            ],
          },
        };
        yield {
          type: 'tool_call',
          call_id: 'call-a',
          group_id: 'step-group-7',
          name: 'read',
          status: 'completed',
          args: { path: 'a.ts' },
          result: 'contents',
        };
        yield {
          type: 'tool_call',
          call_id: 'call-b',
          group_id: 'step-group-7',
          name: 'grep',
          status: 'completed',
          args: { pattern: 'foo' },
          result: '1 match',
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    await executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-grp-1', sourceInstance: 'test' },
      sink: {
        publish: (event) => {
          published.push(event);
        },
      },
      nextSequence: () => ++seq,
    });

    const toolCalls = published.filter((e) => e.type === 'tool_call');
    const toolStatuses = published.filter((e) => e.type === 'tool_status');
    expect(toolCalls).toHaveLength(2);
    expect(toolStatuses).toHaveLength(2);
    expect(toolCalls.map((e) => (e as { groupId?: string }).groupId)).toEqual([
      'step-group-7',
      'step-group-7',
    ]);
    expect(toolStatuses.map((e) => (e as { groupId?: string }).groupId)).toEqual([
      'step-group-7',
      'step-group-7',
    ]);
  });

  it('PBI-002 AC-0 / TBI-003 DoD-1 / VT-21 / VT-25: emits a Still working phase event at 1.5 s and 3.0 s of silence without calling hooks.onHeartbeat or leaking message text', async () => {
    jest.useFakeTimers();
    expect(HEARTBEAT_SILENCE_MS).toBe(1_500);

    let releaseSecondChunk!: () => void;
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve;
    });

    const published: Array<{ event: SseEvent; envelope: AgentRunEventEnvelope }> = [];
    const onHeartbeat = jest.fn();

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Secret first token' }] },
        };
        await secondChunkGate;
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: ' and final token' }] },
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execution = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-hb-1', sourceInstance: 'test' },
      sink: {
        publish: (event, envelope) => {
          published.push({ event, envelope });
        },
      },
      hooks: { onHeartbeat },
      nextSequence: () => ++seq,
    });

    await jest.advanceTimersByTimeAsync(0);
    expect(onHeartbeat).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1_500);
    const after1500 = published.filter(
      (p) => p.event.type === 'phase' && p.event.detail === HEARTBEAT_STATUS_DETAIL,
    );
    expect(after1500).toHaveLength(1);
    expect(onHeartbeat).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1_500);
    const after3000 = published.filter(
      (p) => p.event.type === 'phase' && p.event.detail === HEARTBEAT_STATUS_DETAIL,
    );
    expect(after3000).toHaveLength(2);
    expect(onHeartbeat).toHaveBeenCalledTimes(1);

    for (const hb of after3000) {
      expect(hb.event).toEqual({
        type: 'phase',
        phase: 'implementation',
        status: 'running',
        detail: 'Still working',
      });
      expect(hb.envelope.ephemeral).toBe(true);
      expect(JSON.stringify(hb)).not.toContain('Secret first token');
    }

    releaseSecondChunk();
    await execution;
  });

  it('PBI-002 AC-2 / VT-23: emits zero heartbeat events when tokens arrive every 500 ms', async () => {
    jest.useFakeTimers();
    const published: SseEvent[] = [];

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        for (let i = 0; i < 6; i += 1) {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 500);
          });
          yield {
            type: 'assistant',
            message: { content: [{ type: 'text', text: `chunk-${i} ` }] },
          };
        }
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execution = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-hb-chatty', sourceInstance: 'test' },
      sink: { publish: (event) => { published.push(event); } },
      nextSequence: () => ++seq,
    });

    for (let i = 0; i < 6; i += 1) {
      await jest.advanceTimersByTimeAsync(500);
    }
    await execution;

    const heartbeats = published.filter(
      (event) =>
        event.type === 'phase'
        && (event.detail === HEARTBEAT_STATUS_DETAIL || event.detail === HEARTBEAT_THINKING_DETAIL),
    );
    expect(heartbeats).toHaveLength(0);
  });

  it('TBI-004 / VT-16: interactive turn before first stream event emits Thinking… on 1.5 s silence', async () => {
    jest.useFakeTimers();
    expect(HEARTBEAT_THINKING_DETAIL).toBe('Thinking\u2026');
    expect(INTERACTIVE_THINKING_DETAIL).toBe(HEARTBEAT_THINKING_DETAIL);

    let releaseFirstEvent!: () => void;
    const firstEventGate = new Promise<void>((resolve) => {
      releaseFirstEvent = resolve;
    });

    const published: Array<{ event: SseEvent; envelope: AgentRunEventEnvelope }> = [];
    const onFirstStreamEvent = jest.fn();

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        await firstEventGate;
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Answer ready.' }] },
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execution = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-vt16', sourceInstance: 'test' },
      sink: {
        publish: (event, envelope) => {
          published.push({ event, envelope });
        },
      },
      hooks: { onFirstStreamEvent },
      nextSequence: () => ++seq,
    });

    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    expect(onFirstStreamEvent).not.toHaveBeenCalled();
    expect(published).toHaveLength(1);
    expect(published[0].event).toEqual({
      type: 'phase',
      phase: 'analysis',
      status: 'running',
      detail: HEARTBEAT_THINKING_DETAIL,
    });
    expect(published[0].envelope.ephemeral).toBe(true);
    expect(
      published.some((p) => p.event.type === 'phase' && p.event.detail === HEARTBEAT_STATUS_DETAIL),
    ).toBe(false);

    releaseFirstEvent();
    await execution;
    expect(onFirstStreamEvent).toHaveBeenCalledTimes(1);
  });

  it('TBI-004 / VT-17: emits Still working on 1.5 s silence after a tool event has arrived', async () => {
    jest.useFakeTimers();

    let releaseFirstEvent!: () => void;
    const firstEventGate = new Promise<void>((resolve) => {
      releaseFirstEvent = resolve;
    });
    let releaseCompletion!: () => void;
    const completionGate = new Promise<void>((resolve) => {
      releaseCompletion = resolve;
    });

    const published: Array<{ event: SseEvent; envelope: AgentRunEventEnvelope }> = [];

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        await firstEventGate;
        yield {
          type: 'tool_call',
          call_id: 'call-vt17',
          name: 'read_file',
          status: 'running',
          args: { path: 'src/index.ts' },
        };
        await completionGate;
        yield {
          type: 'tool_call',
          call_id: 'call-vt17',
          name: 'read_file',
          status: 'completed',
          args: { path: 'src/index.ts' },
          result: 'ok',
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execution = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-vt17', sourceInstance: 'test' },
      sink: {
        publish: (event, envelope) => {
          published.push({ event, envelope });
        },
      },
      nextSequence: () => ++seq,
    });

    // Silence before first event -> Thinking…
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    expect(published[0].event).toEqual({
      type: 'phase',
      phase: 'analysis',
      status: 'running',
      detail: HEARTBEAT_THINKING_DETAIL,
    });

    // Tool event arrives, then 1.5 s of silence -> Still working
    releaseFirstEvent();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);

    const postToolHeartbeats = published.filter(
      (p) => p.event.type === 'phase' && p.event.detail === HEARTBEAT_STATUS_DETAIL,
    );
    expect(postToolHeartbeats).toHaveLength(1);
    expect(postToolHeartbeats[0].event).toEqual({
      type: 'phase',
      phase: 'implementation',
      status: 'running',
      detail: HEARTBEAT_STATUS_DETAIL,
    });
    expect(postToolHeartbeats[0].envelope.ephemeral).toBe(true);

    releaseCompletion();
    await execution;
  });

  it('TBI-004 / VT-18: first stream event arriving at or before the heartbeat tick never flashes Still working', async () => {
    jest.useFakeTimers();

    // Case 1: first stream event arrives right at the 1.5 s tick (before heartbeat fires).
    const publishedAtTick: SseEvent[] = [];
    const runAtTick: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, HEARTBEAT_SILENCE_MS);
        });
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Live on tick.' }] },
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execAtTick = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run: runAtTick,
      context: { runId: 'run-vt18-a', sourceInstance: 'test' },
      sink: { publish: (event) => { publishedAtTick.push(event); } },
      nextSequence: () => ++seq,
    });

    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    await execAtTick;

    expect(publishedAtTick).toEqual([{ type: 'token', text: 'Live on tick.' }]);

    // Case 2: heartbeat ticks just before the first event resolves; detail must be Thinking…, never Still working.
    const publishedJustAfterTick: SseEvent[] = [];
    let releaseEvent!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseEvent = resolve;
    });
    const runAfterTick: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        await gate;
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Live right after tick.' }] },
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    const execAfterTick = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run: runAfterTick,
      context: { runId: 'run-vt18-b', sourceInstance: 'test' },
      sink: { publish: (event) => { publishedJustAfterTick.push(event); } },
      nextSequence: () => ++seq,
    });

    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    releaseEvent();
    await execAfterTick;

    const firstLiveIndex = publishedJustAfterTick.findIndex((e) => e.type === 'token');
    expect(firstLiveIndex).toBeGreaterThanOrEqual(0);
    const eventsBeforeFirstLive = publishedJustAfterTick.slice(0, firstLiveIndex);
    expect(
      eventsBeforeFirstLive.some(
        (e) => e.type === 'phase' && e.detail === HEARTBEAT_STATUS_DETAIL,
      ),
    ).toBe(false);
    expect(eventsBeforeFirstLive).toEqual([
      {
        type: 'phase',
        phase: 'analysis',
        status: 'running',
        detail: HEARTBEAT_THINKING_DETAIL,
      },
    ]);
  });

  it('TBI-004 / VT-19: background worker turn before first event uses the same Thinking… heartbeat with no interactive-only behavior', async () => {
    jest.useFakeTimers();

    const workerSnapshot: ExecutionSnapshot = {
      ...baseSnapshot,
      workflowClass: 'development',
      skillPath: '.cursor/skills/dev-orchestrator/SKILL.md',
    };

    let releaseFirstEvent!: () => void;
    const firstEventGate = new Promise<void>((resolve) => {
      releaseFirstEvent = resolve;
    });
    let releaseFinish!: () => void;
    const finishGate = new Promise<void>((resolve) => {
      releaseFinish = resolve;
    });

    const published: Array<{ event: SseEvent; envelope: AgentRunEventEnvelope }> = [];

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        await firstEventGate;
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Worker progress.' }] },
        };
        await finishGate;
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execution = executeCursorExecutionCore({
      snapshot: workerSnapshot,
      run,
      context: { runId: 'run-vt19-worker', sourceInstance: 'worker-host' },
      sink: {
        publish: (event, envelope) => {
          published.push({ event, envelope });
        },
      },
      nextSequence: () => ++seq,
    });

    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    expect(published).toHaveLength(1);
    expect(published[0].event).toEqual({
      type: 'phase',
      phase: 'analysis',
      status: 'running',
      detail: HEARTBEAT_THINKING_DETAIL,
    });
    expect(published[0].envelope.ephemeral).toBe(true);

    releaseFirstEvent();
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);

    const stillWorkingEvents = published.filter(
      (p) => p.event.type === 'phase' && p.event.detail === HEARTBEAT_STATUS_DETAIL,
    );
    expect(stillWorkingEvents).toHaveLength(1);
    expect(stillWorkingEvents[0].event).toEqual({
      type: 'phase',
      phase: 'implementation',
      status: 'running',
      detail: HEARTBEAT_STATUS_DETAIL,
    });

    releaseFinish();
    await execution;
  });

  it('TBI-004: shouldSuppressHeartbeat skips heartbeat phase emission while true and resumes when false', async () => {
    jest.useFakeTimers();

    let suppress = true;
    let releaseFirstEvent!: () => void;
    const firstEventGate = new Promise<void>((resolve) => {
      releaseFirstEvent = resolve;
    });
    let releaseFinish!: () => void;
    const finishGate = new Promise<void>((resolve) => {
      releaseFinish = resolve;
    });

    const published: SseEvent[] = [];
    const beforeStreamEvent = jest.fn();

    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        await firstEventGate;
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Resumed output.' }] },
        };
        await finishGate;
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const execution = executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-suppress-hb', sourceInstance: 'test' },
      sink: { publish: (event) => { published.push(event); } },
      hooks: { beforeStreamEvent },
      shouldSuppressHeartbeat: () => suppress,
      nextSequence: () => ++seq,
    });

    // Suppressed before first event: 2 ticks -> zero heartbeats emitted, beforeStreamEvent still runs.
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS * 2);
    expect(published).toHaveLength(0);
    expect(beforeStreamEvent).toHaveBeenCalledTimes(2);

    // Un-suppress before first event -> Thinking… emitted on next tick.
    suppress = false;
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    expect(published).toEqual([
      {
        type: 'phase',
        phase: 'analysis',
        status: 'running',
        detail: HEARTBEAT_THINKING_DETAIL,
      },
    ]);

    // First stream event arrives, then suppress again -> no Still working while suppressed.
    releaseFirstEvent();
    await jest.advanceTimersByTimeAsync(0);
    suppress = true;
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS * 2);
    expect(
      published.filter((e) => e.type === 'phase' && e.detail === HEARTBEAT_STATUS_DETAIL),
    ).toHaveLength(0);

    // Un-suppress after first event -> Still working resumes.
    suppress = false;
    await jest.advanceTimersByTimeAsync(HEARTBEAT_SILENCE_MS);
    expect(
      published.filter((e) => e.type === 'phase' && e.detail === HEARTBEAT_STATUS_DETAIL),
    ).toEqual([
      {
        type: 'phase',
        phase: 'implementation',
        status: 'running',
        detail: HEARTBEAT_STATUS_DETAIL,
      },
    ]);

    releaseFinish();
    await execution;
  });

  it('PBI-002 AC-3 / VT-24: emits zero heartbeat events after the turn ends and leaves no pending timer', async () => {
    jest.useFakeTimers();
    const published: SseEvent[] = [];

    const stream = streamWithHeartbeat(
      (async function* (): AsyncGenerator<CursorStreamEvent> {
        yield {
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Complete.' }] },
        };
      })(),
      { silenceMs: 1_500 },
    );

    const collected: CursorStreamEvent[] = [];
    for await (const item of stream) {
      collected.push(item);
    }
    expect(collected).toHaveLength(1);
    expect(jest.getTimerCount()).toBe(0);

    await jest.advanceTimersByTimeAsync(5_000);
    expect(published).toHaveLength(0);
  });

  it('TBI-003 DoD-2 / VT-26: produces exact token fields for terminal ingest so AI Cost Analytics records usage', async () => {
    const run: CursorExecutionRun = {
      supports: () => true,
      stream: async function* (): AsyncGenerator<CursorStreamEvent> {
        yield {
          type: 'usage',
          usage: {
            inputTokens: 400,
            outputTokens: 125,
            cacheReadTokens: 50,
            cacheWriteTokens: 20,
          },
        };
      },
      wait: async () => ({ status: 'finished' }),
    };

    let seq = 0;
    const result = await executeCursorExecutionCore({
      snapshot: baseSnapshot,
      run,
      context: { runId: 'run-usage-1', sourceInstance: 'test' },
      sink: { publish: () => {} },
      nextSequence: () => ++seq,
    });

    expect(tokenFieldsForTerminalIngest(result.usage)).toEqual({
      inputTokens: 400,
      outputTokens: 125,
      cacheReadTokens: 50,
      cacheWriteTokens: 20,
    });
  });
});
