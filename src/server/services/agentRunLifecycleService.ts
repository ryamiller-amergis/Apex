/**
 * Formal Agent Run Lifecycle deep module (FEAT-001 / TBI-001 / PBI-001).
 *
 * Owns enqueue, legal transitions, frozen execution snapshots, dispatch fencing,
 * and terminal idempotency on the DB-authoritative `agent_runs` queue (BR-001).
 * No public HTTP surface — callers are internal services (admission FEAT-002,
 * worker ingest FEAT-004).
 */
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'crypto';
import { db } from '../db/drizzle';
import { agentRuns, playbookStepRuns } from '../db/schema';
import {
  AGENT_RUN_TERMINAL_STATUSES,
  isAgentRunTerminalReason,
  isAgentRunTerminalStatus,
  type AgentRunCancelState,
  type AgentRunExecutionSnapshot,
  type AgentRunLane,
  type AgentRunStatus,
  type AgentRunTerminalReason,
  type AgentRunWorkflowClass,
  type ExecutionSnapshot,
  type RunCheckResult,
} from '../../shared/types/agentRunLifecycle';
import {
  finalizeReconciledAgentRun,
  nextRunEventSequence,
  notifyRunEvent,
  RUN_EVENT_SOURCE_INSTANCE,
} from './pgNotifyService';
import type { AgentRunEventEnvelope } from '../../shared/types/chat';
import {
  runAdmissionCycle,
  type AdmissionReason,
} from './admissionGovernorService';
import { notifyOutbox } from './aiRunV2/outboxRepository';
import {
  applyTerminalRunEffects,
  bestEffortDeactivateGrounding,
  deactivateTerminalGrounding,
  type TerminalGroundingDeactivator,
} from './agentRunTerminalEffects';
import { workerTierTelemetry } from './workerTierTelemetry';
import { deriveWorkerCursorExecutionFields } from './cursorExecutionSpecification';

const QUEUED_PROGRESS_LABEL = 'Queued — waiting for available worker';

/**
 * Existing terminal finalizer contract. It owns the atomic terminal CAS,
 * durable event persistence, and post-commit PostgreSQL fan-out.
 */
export type TerminalCompletionHandler = (input: {
  runId: string;
  threadId: string;
  status: 'completed' | 'failed' | 'cancelled';
  detail: string;
  events: AgentRunEventEnvelope[];
  dispatchMessageId?: string;
  terminalReason?: AgentRunTerminalReason;
}) => Promise<boolean>;

export type { TerminalGroundingDeactivator };

export class AgentRunLifecycleConflictError extends Error {
  readonly code = 'AGENT_RUN_LIFECYCLE_CONFLICT';

  constructor(message: string) {
    super(message);
    this.name = 'AgentRunLifecycleConflictError';
  }
}

/** Legal edges for worker-aware lifecycle (BR-002). */
const ALLOWED_TRANSITIONS: Record<AgentRunStatus, ReadonlySet<AgentRunStatus>> = {
  queued: new Set(['dispatched', 'cancelled', 'failed']),
  dispatched: new Set(['running', 'failed', 'cancelled']),
  running: new Set(['completed', 'failed', 'cancelled']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
};

export type AgentRunLifecycleRow = {
  id: string;
  threadId: string;
  status: string;
  projectId: string | null;
  lane: AgentRunLane | null;
  queuedAt: string | null;
  dispatchedAt: string | null;
  dispatchMessageId: string | null;
  executionSnapshot: AgentRunExecutionSnapshot | null;
  cancelRequested: boolean;
  cancelState: AgentRunCancelState | null;
  terminalReason: AgentRunTerminalReason | null;
  timeoutAt: string | null;
  ownerInstance: string | null;
  updatedAt: string;
  devSessionId: string | null;
  /** Set when this run implements one build task. Null for every other workflow. */
  buildTaskId: string | null;
  workflowClass: AgentRunWorkflowClass | null;
  cloudAgentIdentity: string | null;
  cloudAgentManaged: boolean;
  /** Suite-level pre-PR outcomes reported by the run; null when it reported nothing. */
  checkResults: RunCheckResult[] | null;
};

export type LifecycleResult =
  | { ok: true; run: AgentRunLifecycleRow }
  | { ok: false; conflict: true; run: AgentRunLifecycleRow | null; reason: string };

export interface EnqueueAgentRunInput {
  threadId: string;
  projectId: string;
  snapshot: ExecutionSnapshot;
  /** Required for queued status by agent_runs_non_terminal_timeout_at_check. */
  timeoutAt: string;
  lane?: AgentRunLane;
  ownerInstance?: string | null;
  runId?: string;
  devSessionId?: string | null;
  /** Person who asked for the run. Cloud Agent cost rows attribute spend to this id. */
  requestedByUserId?: string | null;
  /** Optional link to build_tasks. No other enqueue behavior changes. */
  buildTaskId?: string | null;
  workflowClass?: AgentRunWorkflowClass | null;
  executor?: { insert: typeof db.insert };
  /** A transaction owner can publish the queued event only after commit, never on rollback. */
  afterCommit?: (publishQueued: () => Promise<void>) => void;
}

export interface TransitionOptions {
  expectedFrom?: AgentRunStatus | AgentRunStatus[];
  dispatchMessageId?: string;
  terminalReason?: AgentRunTerminalReason;
  lastError?: string | null;
  ownerInstance?: string | null;
}

export interface MarkTerminalInput {
  status: Extract<AgentRunStatus, 'completed' | 'failed' | 'cancelled'>;
  terminalReason?: AgentRunTerminalReason;
  dispatchMessageId?: string;
  detail?: string;
  events?: AgentRunEventEnvelope[];
  /**
   * Suite-level unit/e2e/WCAG outcomes reported with this terminal write.
   * Captured best-effort after the durable status write — never gates completion.
   */
  checkResults?: RunCheckResult[];
  /** Injected for tests; defaults to durable event persist + NOTIFY fan-out. */
  completionHandler?: TerminalCompletionHandler;
  /** Injected for tests; defaults to best-effort background grounding cleanup. */
  deactivateGrounding?: TerminalGroundingDeactivator;
}

export function isLegalAgentRunTransition(from: AgentRunStatus, to: AgentRunStatus): boolean {
  if (from === to) return true;
  return ALLOWED_TRANSITIONS[from]?.has(to) ?? false;
}

/**
 * The lane is authoritative for lifecycle partitioning. A legacy row remains
 * in-process even if historical data happens to contain a dispatch identity.
 */
export function isLegacyInProcessAgentRun(row: {
  lane?: string | null;
  dispatchMessageId?: string | null;
}): boolean {
  return row.lane !== 'background';
}

/** Worker-aware lifecycle / reaper clocks apply only to the bounded background lane. */
export function shouldApplyWorkerLifecycle(row: {
  lane?: string | null;
  dispatchMessageId?: string | null;
}): boolean {
  return row.lane === 'background';
}

function mapRow(row: typeof agentRuns.$inferSelect): AgentRunLifecycleRow {
  return {
    id: row.id,
    threadId: row.threadId,
    status: row.status,
    projectId: row.projectId ?? null,
    lane: (row.lane as AgentRunLane | null) ?? null,
    queuedAt: row.queuedAt ?? null,
    dispatchedAt: row.dispatchedAt ?? null,
    dispatchMessageId: row.dispatchMessageId ?? null,
    executionSnapshot: row.executionSnapshot ?? null,
    cancelRequested: row.cancelRequested ?? false,
    cancelState: (row.cancelState as AgentRunCancelState | null) ?? null,
    terminalReason: (row.terminalReason as AgentRunTerminalReason | null) ?? null,
    timeoutAt: row.timeoutAt ?? null,
    ownerInstance: row.ownerInstance ?? null,
    updatedAt: row.updatedAt,
    devSessionId: row.devSessionId ?? null,
    buildTaskId: row.buildTaskId ?? null,
    workflowClass: (row.workflowClass as AgentRunWorkflowClass | null) ?? null,
    cloudAgentIdentity: row.cloudAgentIdentity ?? null,
    cloudAgentManaged: row.cloudAgentManaged ?? false,
    checkResults: row.checkResults ?? null,
  };
}

function logTransition(fields: Record<string, string | null | undefined>): void {
  // Never log snapshot / prompt / workspace content (PBI-001 security NFR).
  console.info('[agent-run-lifecycle]', JSON.stringify(fields));
}

function workerTelemetryContext(run: {
  id: string;
  projectId: string | null;
  lane: AgentRunLane | null;
  dispatchMessageId: string | null;
}): {
  runId: string;
  project?: string;
  lane?: string;
  dispatchMessageId?: string;
} {
  return {
    runId: run.id,
    ...(run.projectId ? { project: run.projectId } : {}),
    ...(run.lane ? { lane: run.lane } : {}),
    ...(run.dispatchMessageId
      ? { dispatchMessageId: run.dispatchMessageId }
      : {}),
  };
}

function emitWorkerTelemetry(emit: () => void): void {
  try {
    emit();
  } catch {
    // Telemetry must never affect lifecycle durability.
  }
}

async function publishQueuedEvent(
  runId: string,
  threadId: string,
  lane: AgentRunLane,
  timestamp: string,
): Promise<void> {
  const envelope: AgentRunEventEnvelope = {
    eventId: randomUUID(),
    threadId,
    runId,
    sourceInstance: RUN_EVENT_SOURCE_INSTANCE,
    sequence: nextRunEventSequence(runId),
    timestamp,
    type: 'phase',
    phase: 'queued',
    status: 'pending',
    detail: QUEUED_PROGRESS_LABEL,
    event: {
      type: 'phase',
      phase: 'queued',
      status: 'pending',
      detail: QUEUED_PROGRESS_LABEL,
      runId,
      eventTimestamp: timestamp,
    },
  };
  try {
    await notifyRunEvent(envelope, { persist: true });
  } catch {
    console.error('[agent-run-lifecycle] queued event publish failed', JSON.stringify({
      runId,
      lane,
    }));
  }
}

async function attemptAdmission(
  reason: AdmissionReason,
  fields: {
    runId: string;
    projectId: string | null;
    lane: AgentRunLane | null;
  },
): Promise<void> {
  try {
    await runAdmissionCycle(reason);
  } catch {
    // The lifecycle write is already durable. Admission is best-effort here
    // and the S5 safety sweep is responsible for retrying missed triggers.
    console.error('[agent-run-lifecycle]', JSON.stringify({
      ...fields,
      reason,
      status: 'admission_failed',
    }));
  }
}

async function loadRun(runId: string): Promise<AgentRunLifecycleRow | null> {
  const row = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, runId),
  });
  return row ? mapRow(row) : null;
}

/**
 * Capture reported check outcomes on a run that is already durably terminal.
 *
 * The `check_results IS NULL` predicate makes the first write win, so a retry
 * or a second reporter never overwrites what the run first reported. A failure
 * here is logged and swallowed: the terminal status is already committed and
 * the capture must not undo it (TBI-005 NFR).
 *
 * Returns the refreshed row when this call wrote the results, else null.
 */
async function captureCheckResults(
  runId: string,
  checkResults: RunCheckResult[],
): Promise<AgentRunLifecycleRow | null> {
  try {
    const updated = await db
      .update(agentRuns)
      .set({ checkResults, updatedAt: new Date().toISOString() })
      .where(and(eq(agentRuns.id, runId), sql`${agentRuns.checkResults} IS NULL`))
      .returning();
    return updated.length > 0 ? mapRow(updated[0]) : null;
  } catch {
    // Never log outcome content (PBI-006 security NFR).
    console.error('[agent-run-lifecycle]', JSON.stringify({
      runId,
      reason: 'check_results_capture_error',
    }));
    return null;
  }
}

/**
 * Create one queued worker-lane `agent_runs` row with a frozen execution snapshot (AC-a, AC-d).
 */
export async function enqueue(input: EnqueueAgentRunInput): Promise<{ runId: string }> {
  const nowIso = new Date().toISOString();
  const runId = input.runId ?? randomUUID();
  const lane: AgentRunLane = input.lane ?? 'background';

  // Deep-freeze snapshot at enqueue — callers mutating the input object later must not affect storage.
  const frozenSnapshot: ExecutionSnapshot = {
    prompt: input.snapshot.prompt,
    model: input.snapshot.model,
    workspaceRef: input.snapshot.workspaceRef,
    ...(input.snapshot.checkoutRef
      ? { checkoutRef: input.snapshot.checkoutRef }
      : {}),
    ...(input.snapshot.mirrorRef
      ? { mirrorRef: input.snapshot.mirrorRef }
      : {}),
    ...(input.snapshot.groundedSha
      ? { groundedSha: input.snapshot.groundedSha }
      : {}),
    ...(input.snapshot.repository
      ? { repository: input.snapshot.repository }
      : {}),
    ...(input.snapshot.provider
      ? { provider: input.snapshot.provider }
      : {}),
    ...(input.snapshot.cloudAgent
      ? {
          cloudAgent: {
            ...(input.snapshot.cloudAgent.workItemId != null
              ? { workItemId: input.snapshot.cloudAgent.workItemId }
              : {}),
            ...(input.snapshot.cloudAgent.workItemTitle
              ? { workItemTitle: input.snapshot.cloudAgent.workItemTitle }
              : {}),
            ...(input.snapshot.cloudAgent.branchName
              ? { branchName: input.snapshot.cloudAgent.branchName }
              : {}),
            baseBranch: input.snapshot.cloudAgent.baseBranch,
            ...(input.snapshot.cloudAgent.initiatorName
              ? { initiatorName: input.snapshot.cloudAgent.initiatorName }
              : {}),
            ...(input.snapshot.cloudAgent.initiatorEmail
              ? { initiatorEmail: input.snapshot.cloudAgent.initiatorEmail }
              : {}),
            ...(input.snapshot.cloudAgent.skillName
              ? { skillName: input.snapshot.cloudAgent.skillName }
              : {}),
            ...(input.snapshot.cloudAgent.customPrompt
              ? { customPrompt: input.snapshot.cloudAgent.customPrompt }
              : {}),
            ...(input.snapshot.cloudAgent.userTokenInstance
              ? { userTokenInstance: input.snapshot.cloudAgent.userTokenInstance }
              : {}),
            ...(input.snapshot.cloudAgent.pullRequestAuthorId
              ? { pullRequestAuthorId: input.snapshot.cloudAgent.pullRequestAuthorId }
              : {}),
            ...(input.snapshot.cloudAgent.delivery
              ? { delivery: input.snapshot.cloudAgent.delivery }
              : {}),
            ...(input.snapshot.cloudAgent.cursorCredential === 'github-playbook-service'
              ? { cursorCredential: input.snapshot.cloudAgent.cursorCredential }
              : {}),
            ...(input.snapshot.cloudAgent.opensPullRequest === true
              ? { opensPullRequest: true as const }
              : {}),
            ...(input.snapshot.cloudAgent.guidedJobId
              ? { guidedJobId: input.snapshot.cloudAgent.guidedJobId }
              : {}),
            ...(input.snapshot.cloudAgent.task
              ? { task: input.snapshot.cloudAgent.task }
              : {}),
            ...(input.snapshot.cloudAgent.images?.length
              ? {
                  images: input.snapshot.cloudAgent.images.map((image) => ({
                    name: image.name,
                    mimeType: image.mimeType,
                    data: image.data,
                  })),
                }
              : {}),
            ...(input.snapshot.cloudAgent.bugWorkItemId != null
              ? { bugWorkItemId: input.snapshot.cloudAgent.bugWorkItemId }
              : {}),
            ...(input.snapshot.cloudAgent.bugUrl
              ? { bugUrl: input.snapshot.cloudAgent.bugUrl }
              : {}),
          },
        }
      : {}),
    workflowClass: input.snapshot.workflowClass,
    skillPath: input.snapshot.skillPath,
    ...(input.snapshot.effort !== undefined
      ? { effort: input.snapshot.effort }
      : {}),
    ...(input.snapshot.skillContent !== undefined
      ? { skillContent: input.snapshot.skillContent }
      : {}),
    ...(input.snapshot.skillSha256 !== undefined
      ? { skillSha256: input.snapshot.skillSha256 }
      : {}),
    ...(input.snapshot.playbookAgentPolicy !== undefined
      ? { playbookAgentPolicy: input.snapshot.playbookAgentPolicy }
      : {}),
    projectId: input.snapshot.projectId,
    threadId: input.snapshot.threadId,
    ...(lane === 'cloud-agent'
      ? {}
      : (() => {
          const derived = deriveWorkerCursorExecutionFields(input.snapshot);
          return {
            requestId: input.snapshot.requestId ?? runId,
            toolAllowlist:
              input.snapshot.toolAllowlist !== undefined
                ? input.snapshot.toolAllowlist
                : derived.toolAllowlist,
            disallowedTools:
              input.snapshot.disallowedTools !== undefined
                ? [...input.snapshot.disallowedTools]
                : [...derived.disallowedTools],
            settingSources:
              input.snapshot.settingSources !== undefined
                ? [...input.snapshot.settingSources]
                : [...derived.settingSources],
            sandbox:
              input.snapshot.sandbox !== undefined
                ? { ...input.snapshot.sandbox }
                : { ...derived.sandbox },
          };
        })()),
  };

  const executor = input.executor ?? db;
  await executor.insert(agentRuns).values({
    id: runId,
    threadId: input.threadId,
    status: 'queued',
    projectId: input.projectId,
    lane,
    queuedAt: nowIso,
    executionSnapshot: frozenSnapshot,
    timeoutAt: input.timeoutAt,
    ownerInstance: input.ownerInstance ?? null,
    cancelRequested: false,
    progressPhase: 'queued',
    progressLabel: QUEUED_PROGRESS_LABEL,
    heartbeatAt: nowIso,
    startedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
    ...(input.devSessionId ? { devSessionId: input.devSessionId } : {}),
    ...(input.requestedByUserId ? { requestedByUserId: input.requestedByUserId } : {}),
    ...(input.buildTaskId ? { buildTaskId: input.buildTaskId } : {}),
    ...(input.workflowClass ? { workflowClass: input.workflowClass } : {}),
  });

  logTransition({
    runId,
    projectId: input.projectId,
    lane,
    fromStatus: null,
    toStatus: 'queued',
    dispatchMessageId: null,
  });
  const publishQueued = () => publishQueuedEvent(runId, input.threadId, lane, nowIso);
  if (input.afterCommit) input.afterCommit(publishQueued);
  else await publishQueued();

  if (lane === 'background') {
    await attemptAdmission('enqueue', {
      runId,
      projectId: input.projectId,
      lane,
    });
  }

  return { runId };
}

export interface CaptureCloudAgentIdentityInput {
  cloudAgentIdentity: string;
  cursorRunId: string;
  jobName: string;
  branchName?: string;
  timeoutAt: string;
}

/**
 * Writes the once-written vendor identity, flips managed, fences with the
 * Cursor run id, and moves queued → dispatched → running.
 */
export async function captureCloudAgentIdentity(
  runId: string,
  input: CaptureCloudAgentIdentityInput,
): Promise<LifecycleResult> {
  const existing = await loadRun(runId);
  if (!existing) {
    return { ok: false, conflict: true, run: null, reason: 'run_not_found' };
  }

  const nowIso = new Date().toISOString();
  if (!existing.cloudAgentIdentity) {
    const updated = await db
      .update(agentRuns)
      .set({
        cloudAgentIdentity: input.cloudAgentIdentity,
        cloudAgentManaged: true,
        dispatchMessageId: input.cursorRunId,
        cloudJobName: input.jobName,
        cloudJobExecutionName: input.cursorRunId,
        cloudBranchName: input.branchName ?? null,
        timeoutAt: input.timeoutAt,
        updatedAt: nowIso,
      })
      .where(and(
        eq(agentRuns.id, runId),
        sql`${agentRuns.cloudAgentIdentity} IS NULL`,
        sql`${agentRuns.status} IN ('queued', 'dispatched', 'running')`,
        eq(agentRuns.cancelRequested, false),
      ))
      .returning();
    if (updated.length === 0) {
      const latest = await loadRun(runId);
      const cancelled = !latest
        || isAgentRunTerminalStatus(latest.status)
        || latest.cancelRequested;
      return {
        ok: false,
        conflict: true,
        run: latest,
        reason: cancelled ? 'run_cancelled' : 'identity_already_set',
      };
    }
  }

  if (existing.status === 'queued') {
    const dispatched = await transition(runId, 'dispatched', {
      expectedFrom: 'queued',
      dispatchMessageId: input.cursorRunId,
    });
    if (!dispatched.ok) return dispatched;
  }

  const current = await loadRun(runId);
  if (current?.status === 'dispatched') {
    return transition(runId, 'running', {
      expectedFrom: 'dispatched',
      dispatchMessageId: input.cursorRunId,
    });
  }

  return { ok: true, run: current ?? existing };
}

/**
 * Atomic, legality-checked (and optionally fenced) status transition.
 * Zero-row updates yield conflict without mutating the row (AC-b / VT-02 / VT-05).
 */
export async function transition(
  runId: string,
  to: AgentRunStatus,
  options: TransitionOptions = {},
): Promise<LifecycleResult> {
  const existing = await loadRun(runId);
  if (!existing) {
    return { ok: false, conflict: true, run: null, reason: 'run_not_found' };
  }

  const fromStatus = existing.status as AgentRunStatus;
  if (!isLegalAgentRunTransition(fromStatus, to)) {
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: `illegal_transition:${fromStatus}->${to}`,
    };
  }

  if (fromStatus === to) {
    return { ok: true, run: existing };
  }

  if (options.expectedFrom) {
    const expected = Array.isArray(options.expectedFrom)
      ? options.expectedFrom
      : [options.expectedFrom];
    if (!expected.includes(fromStatus)) {
      return {
        ok: false,
        conflict: true,
        run: existing,
        reason: `expected_from_mismatch:${fromStatus}`,
      };
    }
  }

  if (to === 'dispatched' && !options.dispatchMessageId) {
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: 'dispatch_identity_required',
    };
  }

  if (options.terminalReason && !isAgentRunTerminalStatus(to)) {
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: 'terminal_reason_requires_terminal_status',
    };
  }

  // Fence: once a dispatch identity exists, fenced transitions must present the matching token (BR-005 / VT-05).
  const requiresFence =
    Boolean(existing.dispatchMessageId)
    && (to === 'running' || AGENT_RUN_TERMINAL_STATUSES.has(to) || to === 'dispatched');
  if (requiresFence) {
    if (options.dispatchMessageId === undefined) {
      return {
        ok: false,
        conflict: true,
        run: existing,
        reason: 'fence_required',
      };
    }
    if (options.dispatchMessageId !== existing.dispatchMessageId) {
      return {
        ok: false,
        conflict: true,
        run: existing,
        reason: 'fence_mismatch',
      };
    }
  }

  if (options.terminalReason && !isAgentRunTerminalReason(options.terminalReason)) {
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: 'invalid_terminal_reason',
    };
  }

  const nowIso = new Date().toISOString();
  const setValues: Record<string, unknown> = {
    status: to,
    updatedAt: nowIso,
  };

  if (to === 'dispatched') {
    setValues.dispatchedAt = nowIso;
    if (options.dispatchMessageId) {
      setValues.dispatchMessageId = options.dispatchMessageId;
    }
  }

  // The reaper measures the worker progress timeout from progress_at, falling
  // back to started_at until the worker reports meaningful progress. Enqueue
  // stamps started_at, so leaving it alone bills the queue wait to the worker:
  // a run that waited longer than that timeout is failed on the first reap
  // after it starts, however healthy it is. queued_at keeps the enqueue time.
  if (to === 'running') {
    setValues.startedAt = nowIso;
  }

  if (options.ownerInstance !== undefined) {
    setValues.ownerInstance = options.ownerInstance;
  }
  if (options.lastError !== undefined) {
    setValues.lastError = options.lastError;
  }
  if (options.terminalReason) {
    setValues.terminalReason = options.terminalReason;
  }
  if (isAgentRunTerminalStatus(to)) {
    // Domain terminal — clear cooperative cancel latch if still set.
    setValues.cancelRequested = existing.cancelRequested;
  }

  const fromClause = options.expectedFrom
    ? Array.isArray(options.expectedFrom)
      ? options.expectedFrom
      : [options.expectedFrom]
    : [fromStatus];

  const conditions = [
    eq(agentRuns.id, runId),
    sql`${agentRuns.status} IN (${sql.join(fromClause.map((s) => sql`${s}`), sql`, `)})`,
  ];

  if (existing.dispatchMessageId && options.dispatchMessageId) {
    conditions.push(eq(agentRuns.dispatchMessageId, options.dispatchMessageId));
  }

  const updated = await db
    .update(agentRuns)
    .set(setValues)
    .where(and(...conditions))
    .returning();

  if (updated.length === 0) {
    const latest = await loadRun(runId);
    return {
      ok: false,
      conflict: true,
      run: latest,
      reason: 'race_or_illegal',
    };
  }

  const run = mapRow(updated[0]);
  logTransition({
    runId,
    projectId: run.projectId,
    lane: run.lane,
    fromStatus,
    toStatus: to,
    dispatchMessageId: run.dispatchMessageId,
    terminalReason: run.terminalReason,
  });
  return { ok: true, run };
}

/**
 * Synchronous cancel for queued; cooperative flag for dispatched/running (BR-002).
 */
export async function requestCancel(runId: string): Promise<LifecycleResult> {
  const existing = await loadRun(runId);
  if (!existing) {
    return { ok: false, conflict: true, run: null, reason: 'run_not_found' };
  }

  if (isAgentRunTerminalStatus(existing.status)) {
    return { ok: true, run: existing };
  }

  if (existing.status === 'queued') {
    const result = await markTerminal(runId, {
      status: 'cancelled',
      terminalReason: 'forced_cancel',
      detail: 'Cancelled before dispatch',
      ...(existing.dispatchMessageId
        ? { dispatchMessageId: existing.dispatchMessageId }
        : {}),
    });
    if (result.ok && result.run.lane === 'background') {
      emitWorkerTelemetry(() => {
        workerTierTelemetry.cancellation(workerTelemetryContext(result.run));
      });
    }
    return result;
  }

  const nowIso = new Date().toISOString();
  const updated = await db
    .update(agentRuns)
    .set({
      cancelRequested: true,
      cancelState: 'requested',
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(agentRuns.id, runId),
        sql`${agentRuns.status} IN ('dispatched', 'running')`,
      ),
    )
    .returning();

  if (updated.length === 0) {
    const latest = await loadRun(runId);
    return { ok: false, conflict: true, run: latest, reason: 'cancel_race' };
  }

  const run = mapRow(updated[0]);
  logTransition({
    runId,
    projectId: run.projectId,
    lane: run.lane,
    fromStatus: existing.status,
    toStatus: existing.status,
    dispatchMessageId: run.dispatchMessageId,
    terminalReason: null,
  });
  if (run.lane === 'background') {
    emitWorkerTelemetry(() => {
      workerTierTelemetry.cancellation(workerTelemetryContext(run));
    });
  }
  return { ok: true, run };
}

/**
 * Idempotent terminal write; invokes completion handler only on first win (VT-06).
 * The existing finalizer owns the fenced status CAS, durable event persistence,
 * and post-commit fan-out.
 */
export async function markTerminal(
  runId: string,
  input: MarkTerminalInput,
): Promise<LifecycleResult> {
  const existing = await loadRun(runId);
  if (!existing) {
    return { ok: false, conflict: true, run: null, reason: 'run_not_found' };
  }

  if (isAgentRunTerminalStatus(existing.status)) {
    // Idempotent retry — skip completion but retry best-effort cleanup (BR-008).
    if (existing.status === input.status) {
      await bestEffortDeactivateGrounding(
        existing,
        input.deactivateGrounding ?? deactivateTerminalGrounding,
      );
      // A retry may still fill results a prior best-effort capture missed.
      if (input.checkResults && !existing.checkResults) {
        const captured = await captureCheckResults(runId, input.checkResults);
        if (captured) return { ok: true, run: captured };
      }
      return { ok: true, run: existing };
    }
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: `already_terminal:${existing.status}`,
    };
  }

  const fromStatus = existing.status as AgentRunStatus;
  if (!isLegalAgentRunTransition(fromStatus, input.status)) {
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: `illegal_transition:${fromStatus}->${input.status}`,
    };
  }

  if (input.terminalReason && !isAgentRunTerminalReason(input.terminalReason)) {
    return {
      ok: false,
      conflict: true,
      run: existing,
      reason: 'invalid_terminal_reason',
    };
  }

  if (existing.dispatchMessageId) {
    if (!input.dispatchMessageId) {
      return { ok: false, conflict: true, run: existing, reason: 'fence_required' };
    }
    if (input.dispatchMessageId !== existing.dispatchMessageId) {
      return { ok: false, conflict: true, run: existing, reason: 'fence_mismatch' };
    }
  }

  const handler = input.completionHandler ?? finalizeReconciledAgentRun;
  const won = await handler({
    runId,
    threadId: existing.threadId,
    status: input.status,
    detail: input.detail ?? input.status,
    events: input.events ?? [],
    dispatchMessageId: input.dispatchMessageId,
    terminalReason: input.terminalReason,
  });

  const latest = await loadRun(runId);
  if (!won) {
    if (latest && latest.status === input.status) {
      return { ok: true, run: latest };
    }
    return {
      ok: false,
      conflict: true,
      run: latest,
      reason: 'terminal_race_or_illegal',
    };
  }
  if (!latest || latest.status !== input.status) {
    return {
      ok: false,
      conflict: true,
      run: latest,
      reason: 'completion_handler_did_not_finalize',
    };
  }

  const captured = input.checkResults
    ? await captureCheckResults(runId, input.checkResults)
    : null;

  // The completion handler persisted the terminal events and idled the thread
  // inside the transaction that wrote the terminal row, so the shared effects
  // path must not publish a second copy.
  await applyTerminalRunEffects({
    run: {
      runId,
      threadId: latest.threadId,
      projectId: latest.projectId,
      lane: latest.lane,
      status: input.status,
      fromStatus,
      terminalReason: latest.terminalReason ?? input.terminalReason ?? null,
      dispatchMessageId: latest.dispatchMessageId,
    },
    detail: input.detail,
    terminalEventsPersisted: true,
    deactivateGrounding: input.deactivateGrounding ?? deactivateTerminalGrounding,
  });

  if (latest.lane === 'cloud-agent' && latest.projectId) {
    try {
      const finished = await db.query.agentRuns.findFirst({
        where: eq(agentRuns.id, runId),
        columns: { cloudPrUrl: true, requestedByUserId: true },
      });
      const [owner] = await db
        .select({ runId: playbookStepRuns.runId })
        .from(playbookStepRuns)
        .where(eq(playbookStepRuns.agentRunId, runId))
        .limit(1);
      const { publishPlaybookApexEvent } = await import('./playbookApexEventService');
      await publishPlaybookApexEvent({
        project: latest.projectId,
        type: 'cloud-agent.run-finished',
        entityId: runId,
        actorUserId: finished?.requestedByUserId ?? null,
        ...(owner?.runId ? { sourceRunId: owner.runId } : {}),
        data: {
          status: input.status,
          pullRequestUrl: finished?.cloudPrUrl ?? null,
          ...(owner?.runId ? { playbookRunId: owner.runId } : {}),
        },
      });
    } catch (error) {
      console.error('[playbook-event] cloud-agent.run-finished', error);
    }
  }

  if (
    latest.lane === 'background'
    && (fromStatus === 'dispatched' || fromStatus === 'running')
  ) {
    await attemptAdmission('slot-release', {
      runId,
      projectId: latest.projectId,
      lane: latest.lane,
    });
  } else if (
    latest.lane === 'ai-runs-interactive'
    && (fromStatus === 'dispatched' || fromStatus === 'running')
    && typeof (db as { execute?: unknown }).execute === 'function'
  ) {
    await notifyOutbox(db, {
      outboxId: 'interactive-slot-release',
      runId,
    }).catch(() => undefined);
  }
  return { ok: true, run: captured ?? latest };
}

/**
 * Read-only snapshot accessor for tests / callers verifying immutability (AC-d).
 */
export async function getExecutionSnapshot(
  runId: string,
): Promise<AgentRunExecutionSnapshot | null> {
  const run = await loadRun(runId);
  return run?.executionSnapshot ?? null;
}

export async function getAgentRunLifecycle(runId: string): Promise<AgentRunLifecycleRow | null> {
  return loadRun(runId);
}
