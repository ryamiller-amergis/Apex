import { v4 as uuidv4 } from 'uuid';
import type {
  AgentRunEventEnvelope,
  AgentRunEventStatus,
  AgentRunEventType,
  AgentRunPhase,
  SseEvent,
  SsePhaseEvent,
} from '../../shared/types/chat';
import type { ExecutionSnapshot } from '../../shared/types/agentRunLifecycle';

export type CursorAssistantBlock =
  | { type: 'text'; text: string; groupId?: string; group_id?: string }
  | {
      type: 'tool_use';
      id?: string;
      name: string;
      input?: unknown;
      groupId?: string;
      group_id?: string;
    };

export const HEARTBEAT_SILENCE_MS = 1_500;
export const HEARTBEAT_STATUS_DETAIL = 'Still working';
export const HEARTBEAT_THINKING_DETAIL = 'Thinking…';
export const INTERACTIVE_THINKING_DETAIL = HEARTBEAT_THINKING_DETAIL;

export type CursorStreamEvent =
  | {
      type: 'assistant';
      message: { content: CursorAssistantBlock[] };
    }
  | { type: 'thinking'; text?: string; thinking_duration_ms?: number }
  | {
      type: 'tool_call';
      name?: string;
      call_id?: string;
      status?: string;
      args?: unknown;
      result?: unknown;
    }
  | { type: string; [key: string]: unknown };

/**
 * Token counts as reported by the Cursor runtime (`@cursor/sdk` `TokenUsage`).
 * Structural rather than an SDK import so the worker/actor hosts stay decoupled.
 */
export interface CursorTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Optional runtime-reported cost in USD for this execution. */
  costUsd?: number;
}

/**
 * Extracts cumulative cost in cents from an SDK `agent.getUsage()` / `readUsage()`
 * payload (`{ cost?: { chargedCents?: number; rawCostCents?: number } }`).
 * Prefers `chargedCents` when positive and falls back to `rawCostCents` so
 * plan-included usage still reflects actual model cost.
 */
export function extractSdkCumulativeCostCents(usageResult: unknown): number | undefined {
  if (!usageResult || typeof usageResult !== 'object') return undefined;
  const raw = usageResult as Record<string, unknown>;
  const cost = raw.cost;
  if (!cost || typeof cost !== 'object') return undefined;
  const costObj = cost as Record<string, unknown>;
  const charged =
    typeof costObj.chargedCents === 'number' && Number.isFinite(costObj.chargedCents) && costObj.chargedCents >= 0
      ? costObj.chargedCents
      : undefined;
  const rawCents =
    typeof costObj.rawCostCents === 'number' && Number.isFinite(costObj.rawCostCents) && costObj.rawCostCents >= 0
      ? costObj.rawCostCents
      : undefined;
  if (charged !== undefined && charged > 0) return charged;
  if (rawCents !== undefined && rawCents > 0) return rawCents;
  return undefined;
}

/**
 * Computes incremental turn cost in USD from a cumulative SDK `readUsage()`
 * response and the previous cumulative cents recorded on a warm agent handle.
 */
export function computeTurnCostFromSdkUsage(
  usageResult: unknown,
  previousCumulativeCents?: number,
): { costUsd?: number; cumulativeCostCents?: number } {
  const cumulative = extractSdkCumulativeCostCents(usageResult);
  if (cumulative === undefined) {
    return previousCumulativeCents !== undefined
      ? { cumulativeCostCents: previousCumulativeCents }
      : {};
  }
  const baseline =
    previousCumulativeCents !== undefined && cumulative >= previousCumulativeCents
      ? previousCumulativeCents
      : 0;
  const deltaCents = Math.max(0, cumulative - baseline);
  return {
    ...(deltaCents > 0 ? { costUsd: deltaCents / 100 } : {}),
    cumulativeCostCents: cumulative,
  };
}

/** Fields a worker may attach to a terminal ingest when the runtime reported usage. */
export function tokenFieldsForTerminalIngest(
  usage: CursorTokenUsage | undefined,
  costUsdOverride?: number,
): {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
} {
  const resolvedCost =
    costUsdOverride !== undefined && Number.isFinite(costUsdOverride) && costUsdOverride > 0
      ? costUsdOverride
      : usage?.costUsd !== undefined && Number.isFinite(usage.costUsd) && usage.costUsd > 0
        ? usage.costUsd
        : undefined;
  if (!usage) {
    return resolvedCost !== undefined ? { costUsd: resolvedCost } : {};
  }
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    ...(resolvedCost !== undefined ? { costUsd: resolvedCost } : {}),
  };
}

function readTokenUsage(value: unknown): CursorTokenUsage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  const num = (key: string): number => (typeof raw[key] === 'number' && Number.isFinite(raw[key] as number)
    ? Math.max(0, raw[key] as number)
    : 0);
  const usage: CursorTokenUsage = {
    inputTokens: num('inputTokens'),
    outputTokens: num('outputTokens'),
    cacheReadTokens: num('cacheReadTokens'),
    cacheWriteTokens: num('cacheWriteTokens'),
  };
  // A turn that reported nothing is indistinguishable from an all-zero payload;
  // treat both as "no usage" so the caller can fall back to its estimate.
  const total = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return total > 0 ? usage : undefined;
}

function addTokenUsage(
  a: CursorTokenUsage | undefined,
  b: CursorTokenUsage | undefined,
): CursorTokenUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

export interface CursorExecutionWaitResult {
  status: string;
  result?: string;
  error?: unknown;
  /** Cumulative usage across turns; absent when the runtime reported none. */
  usage?: unknown;
}

export class CursorExecutionWaitError extends Error {
  constructor(
    public readonly cause: unknown,
    public readonly usage?: CursorTokenUsage,
    /** Raw stream error text; sanitize before persisting or displaying. */
    public readonly terminalStatusMessage?: string,
  ) {
    super(cause instanceof Error ? cause.message : 'Cursor run wait failed');
    this.name = 'CursorExecutionWaitError';
  }
}

/**
 * Minimal structural contract shared by the in-process Cursor SDK adapter and
 * the background worker host. Keeping SDK construction outside this module
 * lets the worker open only its frozen, ready workspace.
 */
export interface CursorExecutionRun {
  supports(capability: string): boolean;
  stream(): AsyncIterable<CursorStreamEvent>;
  wait(): Promise<CursorExecutionWaitResult>;
  cancel?(): Promise<void>;
}

export interface CursorTurnEndResult {
  text: string;
  usage?: CursorTokenUsage;
}

export interface CursorTurnEndMonitor {
  observe(update: unknown): void;
  completion: Promise<CursorTurnEndResult>;
}

/**
 * Captures Cursor's authoritative `turn-ended` delta and the final answer text
 * that preceded it. Tool calls reset the text segment so progress narration is
 * not persisted as the answer.
 */
export function createCursorTurnEndMonitor(): CursorTurnEndMonitor {
  let text = '';
  let settled = false;
  let resolve!: (result: CursorTurnEndResult) => void;
  const completion = new Promise<CursorTurnEndResult>((done) => {
    resolve = done;
  });

  return {
    observe(update: unknown) {
      if (
        !update ||
        typeof update !== 'object' ||
        !('type' in update)
      ) {
        return;
      }
      const delta = update as {
        type?: unknown;
        text?: unknown;
        usage?: unknown;
      };
      if (delta.type === 'text-delta' && typeof delta.text === 'string') {
        text += delta.text;
      } else if (delta.type === 'tool-call-started') {
        text = '';
      } else if (delta.type === 'turn-ended' && !settled) {
        settled = true;
        resolve({ text, usage: readTokenUsage(delta.usage) });
      }
    },
    completion,
  };
}

async function* streamUntilTurnEnd(
  stream: AsyncIterable<CursorStreamEvent>,
  turnEnd: Promise<CursorTurnEndResult>,
  /** After the stream ends, a late turn end is accepted until this settles. */
  afterStreamEnd?: () => Promise<unknown>,
): AsyncGenerator<CursorStreamEvent> {
  const iterator = stream[Symbol.asyncIterator]();
  let next = iterator.next();
  let streamedText = '';
  try {
    while (true) {
      let outcome = await Promise.race([
        next.then((result) => ({ kind: 'stream' as const, result })),
        turnEnd.then((result) => ({ kind: 'turn-end' as const, result })),
      ]);
      if (outcome.kind === 'stream' && outcome.result.done && afterStreamEnd) {
        const late = await Promise.race([
          turnEnd,
          afterStreamEnd().then(() => null),
        ]);
        if (late) outcome = { kind: 'turn-end' as const, result: late };
      }
      if (outcome.kind === 'turn-end') {
        const remainingText = outcome.result.text.startsWith(streamedText)
          ? outcome.result.text.slice(streamedText.length)
          : outcome.result.text;
        if (remainingText) {
          yield {
            type: 'assistant',
            message: {
              content: [{ type: 'text', text: remainingText }],
            },
          };
        }
        yield {
          type: 'apex_turn_end',
          text: outcome.result.text,
          usage: outcome.result.usage,
        };
        return;
      }
      if (outcome.result.done) return;
      if (outcome.result.value.type === 'assistant') {
        const content = (
          outcome.result.value as {
            message?: { content?: CursorAssistantBlock[] };
          }
        ).message?.content ?? [];
        if (content.some((block) => block.type === 'tool_use')) {
          streamedText = '';
        } else {
          streamedText += content
            .filter(
              (block): block is Extract<CursorAssistantBlock, { type: 'text' }> =>
                block.type === 'text',
            )
            .map((block) => block.text)
            .join('');
        }
      } else if (
        outcome.result.value.type === 'tool_call' &&
        (outcome.result.value as { status?: unknown }).status === 'running'
      ) {
        streamedText = '';
      }
      yield outcome.result.value;
      next = iterator.next();
    }
  } finally {
    void iterator.return?.().catch(() => {});
  }
}

export interface CursorExecutionEventSink {
  publish(event: SseEvent, envelope: AgentRunEventEnvelope): Promise<void> | void;
}

export interface CursorExecutionHooks {
  beforeStreamEvent?(): Promise<void> | void;
  onFirstStreamEvent?(): Promise<void> | void;
  onStreamComplete?(): Promise<void> | void;
  onReasoningSegment?(text: string): Promise<void> | void;
  onToolUse?(input: {
    key: string;
    name: string;
    args: unknown;
    phase: AgentRunPhase;
  }): Promise<void> | void;
  onToolUsePublished?(input: {
    key: string;
    name: string;
    args: unknown;
    phase: AgentRunPhase;
  }): Promise<void> | void;
  onThinkingProgress?(input: {
    firstFragment: boolean;
    durationMs?: number;
  }): Promise<void> | void;
  onToolStatus?(input: {
    key: string;
    callId?: string;
    name: string;
    status: 'running' | 'completed' | 'error';
    args: unknown;
    result: unknown;
    phase: AgentRunPhase;
  }): Promise<void> | void;
  onHeartbeat?(): Promise<void> | void;
  onSummaryCompleted?(input: {
    text: string;
    fallback: boolean;
  }): Promise<void> | void;
}

export interface StreamWithHeartbeatOptions {
  silenceMs?: number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

/**
 * Outermost stream wrapper for BR-011 / PBI-002.
 * Keeps one pending `iterator.next()` and races it against a silence timer;
 * yields `{ type: 'apex_heartbeat' }` every `silenceMs` until a real event
 * arrives or the inner stream finishes, throws, or returns.
 */
export async function* streamWithHeartbeat(
  stream: AsyncIterable<CursorStreamEvent>,
  options: StreamWithHeartbeatOptions = {},
): AsyncGenerator<CursorStreamEvent, void, void> {
  const silenceMs = options.silenceMs ?? HEARTBEAT_SILENCE_MS;
  if (!(silenceMs > 0)) {
    for await (const item of stream) {
      yield item;
    }
    return;
  }
  const schedule =
    options.schedule
    ?? ((callback: () => void, delayMs: number) => {
      const timer = setTimeout(callback, delayMs);
      return () => clearTimeout(timer);
    });

  const iterator = stream[Symbol.asyncIterator]();
  let pendingNext: Promise<IteratorResult<CursorStreamEvent>> | null = null;
  let cancelTimer: (() => void) | null = null;

  const stopTimer = (): void => {
    const cancel = cancelTimer;
    cancelTimer = null;
    if (cancel) cancel();
  };

  const armTimer = (): Promise<{ kind: 'heartbeat' }> =>
    new Promise((resolve) => {
      cancelTimer = schedule(() => {
        cancelTimer = null;
        resolve({ kind: 'heartbeat' });
      }, silenceMs);
    });

  try {
    pendingNext = iterator.next();
    while (true) {
      const timerPromise = armTimer();
      const outcome = await Promise.race([
        pendingNext.then((result) => ({ kind: 'item' as const, result })),
        timerPromise,
      ]);
      stopTimer();
      if (outcome.kind === 'heartbeat') {
        yield { type: 'apex_heartbeat' };
        continue;
      }
      if (outcome.result.done) {
        pendingNext = null;
        return;
      }
      yield outcome.result.value;
      pendingNext = iterator.next();
    }
  } finally {
    stopTimer();
    void iterator.return?.().catch(() => {});
  }
}

export class ThinkingPhaseCoalescer {
  private startedAt: number | null = null;
  private reportedDurationMs = 0;

  constructor(private readonly now: () => number = Date.now) {}

  observe(fragment: { text?: string; durationMs?: number }): boolean {
    const isFirstFragment = this.startedAt === null;
    if (isFirstFragment) this.startedAt = this.now();
    if (typeof fragment.durationMs === 'number') {
      this.reportedDurationMs = Math.max(this.reportedDurationMs, fragment.durationMs);
    }
    return isFirstFragment;
  }

  flush(at = this.now()): SsePhaseEvent | null {
    if (this.startedAt === null) return null;
    const durationMs = Math.max(0, at - this.startedAt, this.reportedDurationMs);
    this.startedAt = null;
    this.reportedDurationMs = 0;
    return {
      type: 'phase',
      phase: 'analysis',
      status: 'completed',
      detail: 'Analysis completed',
      durationMs,
    };
  }
}

function inferRunEventType(event: SseEvent): AgentRunEventType {
  if (event.type === 'tool_call' || event.type === 'tool_status') return 'tool';
  if (event.type === 'thinking') return 'phase';
  return event.type;
}

function inferRunEventPhase(event: SseEvent): AgentRunPhase {
  if (event.type === 'phase') return event.phase;
  if (event.type === 'health' || event.type === 'done') return 'completion';
  if (event.type === 'summary') return 'analysis';
  if (event.type === 'tool_call' || event.type === 'tool_status') {
    const toolName = event.toolName.toLowerCase();
    if (/test|jest|vitest|playwright/.test(toolName)) return 'testing';
    if (/type.?check|tsc/.test(toolName)) return 'typecheck';
    if (/push|git/.test(toolName)) return 'push';
  }
  if (event.type === 'thinking') return 'analysis';
  return 'implementation';
}

function inferRunEventStatus(event: SseEvent): AgentRunEventStatus {
  if (event.type === 'phase') return event.status;
  if (event.type === 'summary') {
    if (event.status === 'error') return 'failed';
    if (event.status === 'completed' || event.status === 'fallback') return 'completed';
    return 'running';
  }
  if (event.type === 'health') {
    return event.health === 'worker_lost'
      || event.health === 'hard_timeout'
      || event.health === 'never_claimed'
      || event.health === 'progress_timeout'
      ? 'failed'
      : 'running';
  }
  if (event.type === 'error') return 'failed';
  if (event.type === 'done') return 'completed';
  if (event.type === 'status') return event.status === 'running' ? 'running' : 'completed';
  if (event.type === 'tool_status') {
    return event.status === 'error'
      ? 'failed'
      : event.status === 'completed'
        ? 'completed'
        : 'running';
  }
  return 'running';
}

const TERMINAL_DETAIL_MAX_CHARS = 2_000;

export function sanitizeCursorTerminalDetail(detail: string): string {
  const normalizedControls = [...detail]
    .map((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 31 || codePoint === 127 ? ' ' : character;
    })
    .join('');
  return normalizedControls
    .replace(
      /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|redis):\/\/\S+/gi,
      '[redacted-connection-string]',
    )
    .replace(
      /\b(?:Server|Data Source|Host)=[^;\s]+;(?:[^;\r\n]+;){1,10}/gi,
      '[redacted-connection-string]',
    )
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(
      /\b(token|password|passwd|secret|credential|api[_-]?key|connection[_-]?string)\s*[=:]\s*[^\s;]+/gi,
      '$1=[redacted]',
    )
    .replace(/:\/\/[^/\s@:]+:[^/\s@]+@/g, '://[redacted]@')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TERMINAL_DETAIL_MAX_CHARS);
}

function inferRunEventDetail(event: SseEvent): string | undefined {
  let detail: string | undefined;
  if (event.type === 'phase' || event.type === 'health') detail = event.detail;
  else if (event.type === 'tool_call' || event.type === 'tool_status') {
    const nestedSource = event.type === 'tool_status' ? event.args : event.input;
    const nestedName = nestedSource
      && typeof nestedSource === 'object'
      && !Array.isArray(nestedSource)
      && typeof (nestedSource as Record<string, unknown>).toolName === 'string'
      ? String((nestedSource as Record<string, unknown>).toolName)
      : undefined;
    const label = nestedName ? `${event.toolName}:${nestedName}` : event.toolName;
    detail = `${label} ${event.type === 'tool_status' ? event.status : 'started'}`;
  } else if (event.type === 'error') detail = event.error;
  else if (event.type === 'retrying') {
    detail = `Retrying (${event.attempt}/${event.maxAttempts})`;
  } else if (event.type === 'summary') {
    detail = `Summary ${event.status}`;
  } else if (event.type === 'done') detail = 'Run completed';
  if (!detail) return undefined;
  if (event.type === 'error') return sanitizeCursorTerminalDetail(detail);
  return detail.replace(/\s+/g, ' ').trim().slice(0, 500);
}

export function createCursorRunEventEnvelope(input: {
  eventId?: string;
  threadId: string;
  runId: string;
  sourceInstance: string;
  sequence: number;
  timestamp?: string;
  event: SseEvent;
  phase?: AgentRunPhase;
  ephemeral?: boolean;
}): AgentRunEventEnvelope {
  return {
    eventId: input.eventId ?? uuidv4(),
    threadId: input.threadId,
    runId: input.runId,
    sourceInstance: input.sourceInstance,
    sequence: input.sequence,
    timestamp: input.timestamp ?? new Date().toISOString(),
    type: inferRunEventType(input.event),
    phase: input.phase ?? inferRunEventPhase(input.event),
    status: inferRunEventStatus(input.event),
    detail: inferRunEventDetail(input.event),
    ...(input.ephemeral ? { ephemeral: true } : {}),
    event: input.event,
  };
}

const TOOL_TARGET_KEYS = [
  'path',
  'repoPath',
  'repo_path',
  'repositoryPath',
  'repository_path',
  'file_path',
  'file',
  'target_file',
  'target_directory',
  'targetDirectory',
  'glob',
  'glob_pattern',
  'globPattern',
  'pattern',
  'query',
  'search_term',
  'description',
  'command',
];

const SHELL_ENV_RE =
  /(?:GITHUB_TOKEN|GITHUB_PAT|GH_SKILL_TOKEN|ADO_PAT|CURSOR_API_KEY|REDIS_URL|DATABASE_URL|Authorization|Bearer|Basic\s+[A-Za-z0-9+/=]+)/i;

function cursorToolTarget(input: Record<string, unknown>): string | undefined {
  for (const key of TOOL_TARGET_KEYS) {
    const value = input[key];
    if (typeof value !== 'string') continue;
    const trimmed = value.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    if (key === 'command') {
      if (SHELL_ENV_RE.test(trimmed)) continue;
      return trimmed.length > 96 ? `${trimmed.slice(0, 96)}…` : trimmed;
    }
    if (trimmed.length > 160) continue;
    return trimmed;
  }
  return undefined;
}

export function summarizeCursorToolInput(input: unknown): unknown {
  if (input === null || input === undefined) return undefined;
  if (Array.isArray(input)) return { itemCount: input.length };
  if (typeof input === 'object') {
    const obj = input as Record<string, unknown>;
    if (typeof obj.toolName === 'string' || typeof obj.providerIdentifier === 'string') {
      return {
        ...(typeof obj.providerIdentifier === 'string'
          ? { providerIdentifier: obj.providerIdentifier.slice(0, 120) }
          : {}),
        ...(typeof obj.toolName === 'string' ? { toolName: obj.toolName.slice(0, 120) } : {}),
        args: summarizeCursorToolInput(obj.args),
      };
    }
    const target = cursorToolTarget(obj);
    return {
      keys: Object.keys(obj).slice(0, 20),
      ...(target ? { target } : {}),
    };
  }
  return { type: typeof input };
}

function summarizeCursorToolResult(result: unknown): string | undefined {
  if (typeof result !== 'string') return undefined;
  return result.length === 0
    ? 'Completed with no output'
    : `Completed with ${result.length} characters of output`;
}

export function inferCursorToolPhase(toolName: string, input: unknown): AgentRunPhase {
  const diagnostic = `${toolName} ${JSON.stringify(input ?? '')}`.toLowerCase();
  if (/\b(npm ci|npm install|pnpm install|yarn install)\b/.test(diagnostic)) {
    return 'dependencies';
  }
  if (/\b(jest|vitest|playwright|pytest|dotnet test|npm test)\b/.test(diagnostic)) {
    return 'testing';
  }
  if (/\b(tsc|typecheck|type-check)\b/.test(diagnostic)) return 'typecheck';
  if (/\bgit\s+push\b/.test(diagnostic)) return 'push';
  return 'implementation';
}

export interface ExecuteCursorExecutionCoreInput {
  snapshot: Readonly<ExecutionSnapshot>;
  run: CursorExecutionRun;
  context: {
    runId: string;
    sourceInstance: string;
  };
  sink: CursorExecutionEventSink;
  hooks?: CursorExecutionHooks;
  thinkingPhase?: ThinkingPhaseCoalescer;
  nextSequence: () => number;
  createEventId?: () => string;
  now?: () => string;
  /** Abort when the model repeats the exact same tool call this many times. */
  maxIdenticalToolCalls?: number;
  /** Authoritative end-of-turn signal captured from Cursor's onDelta callback. */
  turnEnd?: Promise<CursorTurnEndResult>;
  /** How long a run may take to settle after turn end before it is cancelled. */
  turnEndSettleMs?: number;
  /**
   * Fail when the stream ends and, within `turnEndSettleMs`, neither a turn
   * end arrives nor `wait()` settles. A dropped Cursor connection can leave
   * `wait()` pending forever.
   */
  failIfStreamEndsBeforeTurnEnd?: boolean;
  /** Silence threshold in ms for synthetic phase heartbeat events (defaults to 1500 ms). */
  heartbeatSilenceMs?: number;
  /**
   * Optional predicate checked on each heartbeat tick; when it returns `true`,
   * the synthetic phase heartbeat is skipped.
   */
  shouldSuppressHeartbeat?: () => boolean;
}

export class CursorStreamClosedBeforeTurnEndError extends Error {
  constructor() {
    super('Cursor stream closed before the turn finished');
    this.name = 'CursorStreamClosedBeforeTurnEndError';
  }
}

const DEFAULT_TURN_END_SETTLE_MS = 5_000;

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(() => true, () => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface CursorExecutionResult {
  text: string;
  waitResult: CursorExecutionWaitResult;
  completedOnTurnEnd?: boolean;
  /**
   * The turn completed but neither cancel() nor wait() settled, so the run
   * may still be live on Cursor's side.
   */
  runLeftUnsettled?: boolean;
  terminalStatusMessage?: string;
  /**
   * Real token counts from the runtime, covering the full prompt the model saw
   * (system prompt, skill, grounding, history, tool output). Absent when the
   * runtime reported no usage — callers should fall back to an estimate.
   */
  usage?: CursorTokenUsage;
}

/**
 * Execute one Cursor run attempt from an immutable snapshot and normalize all
 * SDK stream output into Apex's existing durable/SSE event vocabulary.
 *
 * The core intentionally owns no database, SSE, workspace, or SDK-agent
 * lifecycle concerns. Hosts provide those through the sink and hooks.
 */
export async function executeCursorExecutionCore(
  input: ExecuteCursorExecutionCoreInput,
): Promise<CursorExecutionResult> {
  const {
    snapshot,
    run,
    context,
    sink,
    hooks = {},
    nextSequence,
    createEventId = uuidv4,
    now = () => new Date().toISOString(),
    maxIdenticalToolCalls = 8,
  } = input;
  const thinkingPhase = input.thinkingPhase ?? new ThinkingPhaseCoalescer();
  let textBuffer = '';
  let firstStreamEventSeen = false;
  let anonymousToolUseCount = 0;
  let streamedUsage: CursorTokenUsage | undefined;
  let completedOnTurnEnd = false;
  let runLeftUnsettled = false;
  let turnEndWait: Promise<CursorExecutionWaitResult> | null = null;
  let terminalStatusMessage: string | undefined;
  const identicalToolCallCounts = new Map<string, number>();
  let thinkingSeq = 0;
  let currentPhase: AgentRunPhase = 'analysis';

  const publish = async (
    event: SseEvent,
    phase?: AgentRunPhase,
    ephemeral = false,
  ): Promise<void> => {
    const envelope = createCursorRunEventEnvelope({
      eventId: createEventId(),
      threadId: snapshot.threadId,
      runId: context.runId,
      sourceInstance: context.sourceInstance,
      sequence: nextSequence(),
      timestamp: now(),
      event,
      phase,
      ephemeral,
    });
    await sink.publish(event, envelope);
  };

  const flushThinkingPhase = async (): Promise<void> => {
    const phaseEvent = thinkingPhase.flush();
    if (phaseEvent) await publish(phaseEvent);
  };

  const turnEndSettleMs = input.turnEndSettleMs ?? DEFAULT_TURN_END_SETTLE_MS;
  const streamEnd: {
    wait?: Promise<CursorExecutionWaitResult>;
    settled?: boolean;
  } = {};
  const waitAfterStreamEnd = async (): Promise<void> => {
    streamEnd.wait ??= run.wait();
    streamEnd.settled = await settlesWithin(streamEnd.wait, turnEndSettleMs);
  };

  if (run.supports('stream')) {
    const baseStream = input.turnEnd
      ? streamUntilTurnEnd(
          run.stream(),
          input.turnEnd,
          input.failIfStreamEndsBeforeTurnEnd ? waitAfterStreamEnd : undefined,
        )
      : run.stream();
    const stream = streamWithHeartbeat(baseStream, {
      silenceMs: input.heartbeatSilenceMs ?? HEARTBEAT_SILENCE_MS,
    });
    for await (const event of stream) {
      await hooks.beforeStreamEvent?.();
      if (event.type === 'apex_heartbeat') {
        if (input.shouldSuppressHeartbeat?.()) {
          continue;
        }
        await publish(
          {
            type: 'phase',
            phase: currentPhase,
            status: 'running',
            detail: firstStreamEventSeen
              ? HEARTBEAT_STATUS_DETAIL
              : HEARTBEAT_THINKING_DETAIL,
          },
          currentPhase,
          true,
        );
        continue;
      }
      if (!firstStreamEventSeen) {
        firstStreamEventSeen = true;
        await hooks.onFirstStreamEvent?.();
      }

      if (event.type === 'apex_turn_end') {
        const turnEndEvent = event as {
          type: 'apex_turn_end';
          text?: unknown;
          usage?: unknown;
        };
        if (typeof turnEndEvent.text === 'string' && turnEndEvent.text.trim()) {
          textBuffer = turnEndEvent.text;
        }
        streamedUsage =
          readTokenUsage(turnEndEvent.usage) ?? streamedUsage;
        // Cursor drops a cancelled run's turn from the agent's conversation, so
        // only cancel a run that does not settle on its own after turn end.
        turnEndWait = streamEnd.wait ?? run.wait();
        const settled = await settlesWithin(turnEndWait, turnEndSettleMs);
        if (!settled && input.failIfStreamEndsBeforeTurnEnd) {
          // On a dropped connection neither cancel() nor wait() may ever
          // settle; the turn already has its answer, so stop waiting on them.
          if (run.cancel && run.supports('cancel')) {
            await settlesWithin(run.cancel(), turnEndSettleMs);
          }
          if (!(await settlesWithin(turnEndWait, turnEndSettleMs))) {
            turnEndWait = Promise.resolve({ status: 'cancelled' });
            runLeftUnsettled = true;
          }
        } else if (!settled && run.cancel && run.supports('cancel')) {
          try {
            await run.cancel();
          } catch {
            // Best-effort — the turn already produced the answer.
          }
        }
        completedOnTurnEnd = true;
        break;
      } else if (event.type === 'assistant') {
        const assistantEvent = event as {
          type: 'assistant';
          groupId?: unknown;
          group_id?: unknown;
          modelCallId?: unknown;
          model_call_id?: unknown;
          message: { content: CursorAssistantBlock[] };
        };
        const toolBlocks = assistantEvent.message.content.filter(
          (b): b is Extract<CursorAssistantBlock, { type: 'tool_use' }> =>
            b.type === 'tool_use',
        );
        const explicitAssistantGroupId =
          typeof assistantEvent.groupId === 'string' && assistantEvent.groupId.trim()
            ? assistantEvent.groupId.trim()
            : typeof assistantEvent.group_id === 'string' && assistantEvent.group_id.trim()
              ? assistantEvent.group_id.trim()
              : typeof assistantEvent.modelCallId === 'string' && assistantEvent.modelCallId.trim()
                ? assistantEvent.modelCallId.trim()
                : typeof assistantEvent.model_call_id === 'string' && assistantEvent.model_call_id.trim()
                  ? assistantEvent.model_call_id.trim()
                  : toolBlocks.length > 1
                    ? `tool-group:${nextSequence()}`
                    : undefined;
        for (const block of assistantEvent.message.content) {
          if (block.type === 'text') {
            await flushThinkingPhase();
            currentPhase = 'implementation';
            textBuffer += block.text;
            for (const textChunk of block.text.match(/[\s\S]{1,3000}/g) ?? []) {
              await publish({ type: 'token', text: textChunk });
            }
            await hooks.onHeartbeat?.();
          } else if (block.type === 'tool_use') {
            await flushThinkingPhase();
            if (textBuffer.trim()) {
              await hooks.onReasoningSegment?.(textBuffer.trim());
              textBuffer = '';
            }
            let serializedInput = '';
            try {
              serializedInput = JSON.stringify(block.input ?? null);
            } catch {
              serializedInput = String(block.input);
            }
            const toolCallSignature = `${block.name}\n${serializedInput}`;
            const identicalCallCount =
              (identicalToolCallCounts.get(toolCallSignature) ?? 0) + 1;
            identicalToolCallCounts.set(toolCallSignature, identicalCallCount);
            if (
              maxIdenticalToolCalls > 0 &&
              identicalCallCount > maxIdenticalToolCalls
            ) {
              throw new Error(
                `The agent repeated ${block.name} with the same input too many times. ` +
                  'Start a new chat or rephrase the request.',
              );
            }
            const key = typeof block.id === 'string'
              ? block.id
              : `tool_use:${block.name}:${anonymousToolUseCount++}`;
            const phase = inferCursorToolPhase(block.name, block.input);
            currentPhase = phase;
            const blockGroupId =
              typeof block.groupId === 'string' && block.groupId.trim()
                ? block.groupId.trim()
                : typeof block.group_id === 'string' && block.group_id.trim()
                  ? block.group_id.trim()
                  : explicitAssistantGroupId;
            await hooks.onToolUse?.({
              key,
              name: block.name,
              args: block.input,
              phase,
            });
            await publish({
              type: 'tool_call',
              toolName: block.name,
              input: summarizeCursorToolInput(block.input),
              ...(blockGroupId ? { groupId: blockGroupId } : {}),
            }, phase);
            await hooks.onToolUsePublished?.({
              key,
              name: block.name,
              args: block.input,
              phase,
            });
            await hooks.onHeartbeat?.();
          }
        }
      } else if (event.type === 'status') {
        const statusEvent = event as {
          status?: unknown;
          message?: unknown;
        };
        const status = String(statusEvent.status ?? '').toUpperCase();
        if (['FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED'].includes(status)) {
          terminalStatusMessage =
            status !== 'FINISHED' && typeof statusEvent.message === 'string'
              ? statusEvent.message
              : undefined;
          break;
        }
      } else if (event.type === 'thinking') {
        currentPhase = 'analysis';
        const thinkingEvent = event as {
          type: 'thinking';
          text?: string;
          thinking_duration_ms?: number;
        };
        const firstFragment = thinkingPhase.observe({
          durationMs: thinkingEvent.thinking_duration_ms,
        });
        await hooks.onThinkingProgress?.({
          firstFragment,
          durationMs: thinkingEvent.thinking_duration_ms,
        });
        const piece = typeof thinkingEvent.text === 'string' ? thinkingEvent.text : '';
        if (piece.trim()) {
          // Pieces split words, so the spacing is kept; `seq` lets clients drop repeats.
          thinkingSeq += 1;
          await publish({ type: 'thinking', text: piece, seq: thinkingSeq });
        } else if (firstFragment) {
          await publish({ type: 'thinking', text: 'Analyzing' });
        }
        await hooks.onHeartbeat?.();
      } else if (event.type === 'tool_call') {
        const toolCallEvent = event as {
          type: 'tool_call';
          name?: string;
          call_id?: string;
          group_id?: unknown;
          groupId?: unknown;
          modelCallId?: unknown;
          model_call_id?: unknown;
          status?: string;
          args?: unknown;
          result?: unknown;
        };
        await flushThinkingPhase();
        const status: 'running' | 'completed' | 'error' =
          toolCallEvent.status === 'completed' || toolCallEvent.status === 'error'
            ? toolCallEvent.status
            : 'running';
        if (status === 'running' && textBuffer.trim()) {
          await hooks.onReasoningSegment?.(textBuffer.trim());
          textBuffer = '';
        }
        const name = toolCallEvent.name ?? '';
        const key = toolCallEvent.call_id || toolCallEvent.name || 'unknown';
        const phase = inferCursorToolPhase(name, toolCallEvent.args);
        currentPhase = phase;
        const groupId =
          typeof toolCallEvent.groupId === 'string' && toolCallEvent.groupId.trim()
            ? toolCallEvent.groupId.trim()
            : typeof toolCallEvent.group_id === 'string' && toolCallEvent.group_id.trim()
              ? toolCallEvent.group_id.trim()
              : typeof toolCallEvent.modelCallId === 'string' && toolCallEvent.modelCallId.trim()
                ? toolCallEvent.modelCallId.trim()
                : typeof toolCallEvent.model_call_id === 'string' && toolCallEvent.model_call_id.trim()
                  ? toolCallEvent.model_call_id.trim()
                  : undefined;
        await hooks.onToolStatus?.({
          key,
          callId: toolCallEvent.call_id,
          name,
          status,
          args: toolCallEvent.args,
          result: toolCallEvent.result,
          phase,
        });
        await publish({
          type: 'tool_status',
          toolName: name,
          callId: toolCallEvent.call_id ?? '',
          status,
          args: summarizeCursorToolInput(toolCallEvent.args),
          result: summarizeCursorToolResult(toolCallEvent.result),
          ...(groupId ? { groupId } : {}),
        }, phase);
        await hooks.onHeartbeat?.();
      } else if (event.type === 'summary') {
        const summaryEvent = event as {
          type: 'summary';
          status?: unknown;
          fallback?: unknown;
          summary?: unknown;
          text?: unknown;
        };
        const fallback = summaryEvent.fallback === true;
        const rawStatus = summaryEvent.status;
        const normalizedStatus: 'running' | 'completed' | 'error' | 'fallback' =
          rawStatus === 'error'
            ? 'error'
            : rawStatus === 'completed' || rawStatus === 'fallback'
              ? fallback || rawStatus === 'fallback'
                ? 'fallback'
                : 'completed'
              : 'running';
        await publish({
          type: 'summary',
          status: normalizedStatus,
        }, 'analysis');
        if (normalizedStatus === 'completed' || normalizedStatus === 'fallback') {
          const summaryText =
            typeof summaryEvent.summary === 'string'
              ? summaryEvent.summary
              : typeof summaryEvent.text === 'string'
                ? summaryEvent.text
                : '';
          await hooks.onSummaryCompleted?.({
            text: summaryText,
            fallback: normalizedStatus === 'fallback',
          });
        }
        await hooks.onHeartbeat?.();
      } else if (event.type === 'usage') {
        // Emitted once per turn at turn end. Summing turns gives the run total
        // when `wait()` does not carry a cumulative snapshot.
        streamedUsage = addTokenUsage(
          streamedUsage,
          readTokenUsage((event as { usage?: unknown }).usage),
        );
      }
    }
    await hooks.onStreamComplete?.();
  }

  await flushThinkingPhase();
  if (!turnEndWait && input.failIfStreamEndsBeforeTurnEnd) {
    if (streamEnd.settled === undefined) await waitAfterStreamEnd();
    turnEndWait = streamEnd.wait ?? null;
    if (!streamEnd.settled) {
      if (run.cancel && run.supports('cancel')) {
        await settlesWithin(run.cancel(), turnEndSettleMs);
      }
      throw new CursorExecutionWaitError(
        new CursorStreamClosedBeforeTurnEndError(),
        streamedUsage,
        terminalStatusMessage,
      );
    }
  }
  let waitResult: CursorExecutionWaitResult;
  try {
    waitResult = await (turnEndWait ?? run.wait());
  } catch (error) {
    throw new CursorExecutionWaitError(error, streamedUsage, terminalStatusMessage);
  }
  return {
    text: textBuffer,
    waitResult,
    completedOnTurnEnd,
    ...(runLeftUnsettled ? { runLeftUnsettled } : {}),
    terminalStatusMessage,
    // `wait()` reports cumulative usage for the whole run; the summed stream
    // events are the fallback for runtimes that only emit per-turn events.
    usage: readTokenUsage(waitResult.usage) ?? streamedUsage,
  };
}
