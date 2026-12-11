/**
 * The suspend/resume primitive, and the only place a step run's status is written.
 *
 * BR-008 says a human approval gate and an agent-step completion share one primitive. The interview
 * called that the strongest single reason the engine earns its place, so it is worth being literal
 * about: `approval-gate` and `cursor-agent` call the same `suspendStepRun` and the same
 * `resumeStepRun` here, and differ only in what causes the resume. Two parallel suspension
 * mechanisms would mean the reconciliation sweep in FEAT-005 has to cover both, and it will only
 * ever be written against one.
 *
 * Every state move is a conditional update guarded on the status the caller expects to find. That
 * is what makes resume idempotent: a duplicate approval, or a terminal agent-run event delivered
 * twice, affects zero rows and is reported as "already moved" rather than advancing the run a
 * second time. At-least-once delivery is the normal case, not the exceptional one.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../../db/drizzle';
import { playbookRuns, playbookStepRuns } from '../../db/schema';
import { executeIssueSetOnce, isIssueSet, issueSetOwnerWhere } from './issueSetExecution';
import { assertSuspendedRunCapacity } from '../playbookGuardService';
import { notifyPlaybookRunChanged } from '../playbookRunNotifyService';
import { emitSkillSignalLater, type SkillSignalInput } from '../skillSignalService';
import {
  createPlaybookStepOutputStore,
  inlineOutputMaxBytes,
  playbookStepOutputSizeBytes,
  type PersistedPlaybookStepOutput,
} from '../playbookStepOutputStore';

function signalRunChanged(runId: string): void {
  void notifyPlaybookRunChanged(runId).catch(() => {});
}
import type {
  PlaybookGraph,
  PlaybookStepRun,
  PlaybookStepRunStatus,
} from '../../../shared/types/playbook';

/** What an adapter reports back after executing. */
export type PlaybookStepOutcome =
  | { kind: 'completed'; output?: Record<string, unknown> }
  | { kind: 'suspended'; expiresAt: string; agentRunId?: string };

/** Everything an adapter is given. Adapters read this and touch no global state. */
export interface PlaybookStepExecutionContext {
  runId: string;
  stepRunId: string;
  stepId: string;
  stepType: string;
  project: string;
  /** Every step executes as the run's initiator, never a service principal (BR-003). */
  initiatorUserId: string;
  config: Record<string, unknown>;
  graph?: PlaybookGraph;
}

export type PlaybookStepAdapter = (
  context: PlaybookStepExecutionContext
) => Promise<PlaybookStepOutcome>;

export class PlaybookStepRunNotFoundError extends Error {
  constructor(stepRunId: string) {
    super(`No playbook step run with id ${stepRunId}.`);
    this.name = 'PlaybookStepRunNotFoundError';
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

async function persistOutput(
  stepRunId: string,
  output: Record<string, unknown> | undefined,
  completedAt: string
): Promise<PersistedPlaybookStepOutput | null> {
  if (!output) return null;
  if (playbookStepOutputSizeBytes(output) <= inlineOutputMaxBytes()) {
    return { outputInline: output, outputBlobRef: null };
  }
  const [context] = await db
    .select({
      project: playbookRuns.project,
      runId: playbookStepRuns.runId,
      stepId: playbookStepRuns.stepId,
      stepType: playbookStepRuns.stepType,
    })
    .from(playbookStepRuns)
    .innerJoin(playbookRuns, eq(playbookStepRuns.runId, playbookRuns.id))
    .where(eq(playbookStepRuns.id, stepRunId))
    .limit(1);
  if (!context) throw new PlaybookStepRunNotFoundError(stepRunId);

  return createPlaybookStepOutputStore().persist({
    project: context.project,
    runId: context.runId,
    stepRunId,
    stepId: context.stepId,
    stepType: context.stepType,
    completedAt,
    output,
  });
}

async function deleteUnreferencedOutput(
  stepRunId: string,
  stored: PersistedPlaybookStepOutput | null
): Promise<void> {
  if (!stored?.outputBlobRef) return;
  const [current] = await db
    .select({ outputBlobRef: playbookStepRuns.outputBlobRef })
    .from(playbookStepRuns)
    .where(eq(playbookStepRuns.id, stepRunId))
    .limit(1);
  if (
    current?.outputBlobRef?.key === stored.outputBlobRef.key
    && current.outputBlobRef.sha256 === stored.outputBlobRef.sha256
  ) {
    return;
  }
  await createPlaybookStepOutputStore().delete(stored.outputBlobRef).catch(() => {});
}

/** Creates the row for a step about to execute, and marks it running in the same insert. */
export async function beginStepRun(input: {
  runId: string;
  stepId: string;
  stepType: string;
  inputInline?: Record<string, unknown>;
}): Promise<PlaybookStepRun> {
  const [row] = await db
    .insert(playbookStepRuns)
    .values({
      runId: input.runId,
      stepId: input.stepId,
      stepType: input.stepType,
      status: 'running',
      inputInline: input.inputInline,
      startedAt: nowIso(),
    })
    .onConflictDoUpdate({
      target: [playbookStepRuns.runId, playbookStepRuns.stepId],
      set: {
        status: 'running',
        inputInline: input.inputInline,
        startedAt: nowIso(),
        updatedAt: nowIso(),
      },
      setWhere: eq(playbookStepRuns.status, 'pending'),
    })
    .returning();

  if (!row && ((input.stepType === 'cloud-agent' && input.inputInline?.source === 'github-issue')
      || isIssueSet(input.stepType, input.inputInline))) {
    // The engine can replay its step body after the insert or the suspension committed.
    // The conditional upsert returns nothing in either case. Keep the original stepRunId.
    const prior = await db.query.playbookStepRuns.findFirst({
      where: and(eq(playbookStepRuns.runId, input.runId), eq(playbookStepRuns.stepId, input.stepId)),
    });
    if (!prior) throw new Error(`Step "${input.stepId}" no longer exists on run ${input.runId}.`);
    return prior as unknown as PlaybookStepRun;
  }
  return row as unknown as PlaybookStepRun;
}

/** Overwrites the stored config after bindings are resolved, so later readers see real values. */
export async function recordStepInput(input: {
  stepRunId: string;
  inputInline: Record<string, unknown>;
}): Promise<void> {
  await db
    .update(playbookStepRuns)
    .set({ inputInline: input.inputInline, updatedAt: nowIso() })
    .where(eq(playbookStepRuns.id, input.stepRunId));
}

/** Persists a future step's resolved inputs so a preceding gate can render them. */
export async function prepareStepRun(input: {
  runId: string;
  stepId: string;
  stepType: string;
  inputInline: Record<string, unknown>;
}): Promise<void> {
  await db.insert(playbookStepRuns).values({
    runId: input.runId,
    stepId: input.stepId,
    stepType: input.stepType,
    status: 'pending',
    inputInline: input.inputInline,
  }).onConflictDoNothing();
}

/**
 * Parks a step.
 *
 * `expiresAt` is required rather than optional, which is BR-005 expressed in a signature: a
 * suspension with no deadline is a run that waits forever, and the reconciliation sweep finds
 * nothing to end because its index is over `expires_at`. Making the caller pass one means the rule
 * cannot be forgotten at the one call site that matters.
 */
interface StepSuspension {
  stepRunId: string;
  expiresAt: string;
  agentRunId?: string;
  resumeToken?: string;
}

export async function suspendStepRun(input: StepSuspension): Promise<void> {
  /*
   * The run is loaded first because two things here need it: TBI-023's suspended-run ceiling is
   * per project, and the run's own status has to follow the step's. A parked step whose run still
   * reads `running` would make both concurrency counters lie — every suspension would count
   * against the active cap and none against the ceiling, which is exactly the collision the two
   * separate counters exist to avoid.
   */
  const [context] = await db
    .select({
      runId: playbookStepRuns.runId,
      project: playbookRuns.project,
      stepStatus: playbookStepRuns.status,
    })
    .from(playbookStepRuns)
    .innerJoin(playbookRuns, eq(playbookStepRuns.runId, playbookRuns.id))
    .where(eq(playbookStepRuns.id, input.stepRunId))
    .limit(1);

  if (!context) {
    throw new PlaybookStepRunNotFoundError(input.stepRunId);
  }

  // Admission, before any write: a refused suspension must leave the step exactly as it was.
  await assertSuspendedRunCapacity(context.project, context.runId);

  await writeSuspension(db, input, context.runId);
  signalRunChanged(context.runId);
}

async function writeSuspension(executor: Pick<typeof db, 'update'>, input: StepSuspension, runId: string): Promise<void> {
  const updated = await executor
    .update(playbookStepRuns)
    .set({
      status: 'suspended',
      expiresAt: input.expiresAt,
      ...(input.agentRunId ? { agentRunId: input.agentRunId } : {}),
      ...(input.resumeToken ? { resumeToken: input.resumeToken } : {}),
      updatedAt: nowIso(),
    })
    .where(
      and(
        eq(playbookStepRuns.id, input.stepRunId),
        // Only a step that is actually executing may be parked. Suspending an already-suspended
        // step would silently extend its deadline, which is how a gate outlives the thing it gates.
        eq(playbookStepRuns.status, 'running')
      )
    )
    .returning({ id: playbookStepRuns.id });

  if (updated.length === 0) {
    throw new PlaybookStepRunNotFoundError(input.stepRunId);
  }

  await executor
    .update(playbookRuns)
    .set({ status: 'suspended', updatedAt: nowIso() })
    .where(and(eq(playbookRuns.id, runId), eq(playbookRuns.status, 'running')));
}

type StepTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The queue pump cannot see the job until its waiting step commits. Replays use that same row. */
export async function suspendStepRunWithQueuedAgent(
  input: Pick<StepSuspension, 'stepRunId' | 'expiresAt'> & { runId: string; project: string },
  enqueueAgent: (tx: StepTransaction) => Promise<{ runId: string; sessionId: string }>,
): Promise<PlaybookStepOutcome> {
  const outcome = await db.transaction(async (tx): Promise<PlaybookStepOutcome> => {
    const [step] = await tx.select({
      status: playbookStepRuns.status, agentRunId: playbookStepRuns.agentRunId, expiresAt: playbookStepRuns.expiresAt,
    }).from(playbookStepRuns)
      .where(and(eq(playbookStepRuns.id, input.stepRunId), eq(playbookStepRuns.runId, input.runId)))
      .for('update');
    if (step?.status === 'completed') return { kind: 'completed' };
    if (step?.status === 'suspended' && step.agentRunId && step.expiresAt) {
      return { kind: 'suspended', agentRunId: step.agentRunId, expiresAt: new Date(step.expiresAt).toISOString() };
    }
    if (step?.status !== 'running') throw new PlaybookStepRunNotFoundError(input.stepRunId);
    await assertSuspendedRunCapacity(input.project, input.runId, tx);
    const agent = await enqueueAgent(tx);
    await writeSuspension(tx, { ...input, agentRunId: agent.runId, resumeToken: agent.sessionId }, input.runId);
    return { kind: 'suspended', agentRunId: agent.runId, expiresAt: input.expiresAt };
  });
  signalRunChanged(input.runId);
  return outcome;
}

/**
 * Advances a suspended step. Returns false when it had already moved.
 *
 * The false return is the whole idempotence story, and it is deliberately not an error: a duplicate
 * approval submission and a redelivered terminal agent-run event are both ordinary, and TBI-018's
 * definition of done asks for a no-op rather than something that "corrupts state". The caller
 * decides whether to care; nothing here treats it as a problem.
 */
export async function resumeStepRun(input: {
  stepRunId: string;
  output?: Record<string, unknown>;
  /** Complete only this chat turn and remove its correlation in the same update. */
  expectedTurnRunId?: string;
  /** Approve this version of an idle interactive draft, not a revision in progress. */
  expectedIdleDraft?: Record<string, unknown>;
}): Promise<boolean> {
  const completedAt = nowIso();
  const stored = await persistOutput(input.stepRunId, input.output, completedAt);
  // The sweep retries a suspended step, or advances a running run. Commit both transitions
  // together so a restart cannot strand a completed step on a still-suspended run.
  const runId = await db.transaction(async tx => {
    const [moved] = await tx.update(playbookStepRuns).set({
      status: 'completed',
      ...(input.expectedTurnRunId ? { agentRunId: null } : {}),
      ...(stored ? { outputInline: stored.outputInline, outputBlobRef: stored.outputBlobRef } : {}),
      completedAt,
      updatedAt: completedAt,
    }).where(and(
      eq(playbookStepRuns.id, input.stepRunId),
      eq(playbookStepRuns.status, 'suspended'),
      input.expectedTurnRunId ? eq(playbookStepRuns.agentRunId, input.expectedTurnRunId) : undefined,
      input.expectedIdleDraft ? isNull(playbookStepRuns.agentRunId) : undefined,
      input.expectedIdleDraft ? eq(playbookStepRuns.outputInline, input.expectedIdleDraft) : undefined,
    )).returning({ runId: playbookStepRuns.runId });
    if (!moved) return null;
    await tx.update(playbookRuns)
      .set({ status: 'running', updatedAt: completedAt })
      .where(and(eq(playbookRuns.id, moved.runId), eq(playbookRuns.status, 'suspended')));
    return moved.runId;
  });
  if (!runId) {
    await deleteUnreferencedOutput(input.stepRunId, stored);
    return false;
  }
  signalRunChanged(runId);
  return true;
}

/** Marks a step finished. Used by non-suspending steps, which complete in the same tick they start. */
export async function completeStepRun(input: {
  stepRunId: string;
  output?: Record<string, unknown>;
}): Promise<void> {
  const completedAt = nowIso();
  const stored = await persistOutput(input.stepRunId, input.output, completedAt);
  const updated = await db
    .update(playbookStepRuns)
    .set({
      status: 'completed',
      ...(stored
        ? { outputInline: stored.outputInline, outputBlobRef: stored.outputBlobRef }
        : {}),
      completedAt,
      updatedAt: nowIso(),
    })
    .where(
      and(
        eq(playbookStepRuns.id, input.stepRunId),
        issueSetOwnerWhere(input.stepRunId),
        inArray(playbookStepRuns.status, ['pending', 'running'])
      )
    )
    .returning({ id: playbookStepRuns.id, runId: playbookStepRuns.runId });

  if (updated.length === 0) {
    await deleteUnreferencedOutput(input.stepRunId, stored);
    throw new PlaybookStepRunNotFoundError(input.stepRunId);
  }
  signalRunChanged(updated[0].runId);
}

/**
 * Completes a step only if it is still open. Returns false when it had already moved.
 *
 * The same shape as `resumeStepRun`'s conditional update, and for a related reason. Adapters own
 * their own status writes — `notify` completes its row, `approval-gate` and `cursor-agent` suspend
 * theirs — so by the time the orchestrator sees a `completed` outcome the row usually already says
 * so. Calling `completeStepRun` there would throw on the ordinary path.
 *
 * It exists rather than the orchestrator simply trusting the adapter because an adapter that
 * reports `completed` without writing a row leaves the step stuck at `running`, and a step stuck at
 * `running` stalls the run at the next advance with nothing to show why.
 */
export async function completeStepRunIfOpen(input: {
  stepRunId: string;
  output?: Record<string, unknown>;
}): Promise<boolean> {
  const completedAt = nowIso();
  const stored = await persistOutput(input.stepRunId, input.output, completedAt);
  const updated = await db
    .update(playbookStepRuns)
    .set({
      status: 'completed',
      ...(stored
        ? { outputInline: stored.outputInline, outputBlobRef: stored.outputBlobRef }
        : {}),
      completedAt,
      updatedAt: nowIso(),
    })
    .where(
      and(
        eq(playbookStepRuns.id, input.stepRunId),
        inArray(playbookStepRuns.status, ['pending', 'running'])
      )
    )
    .returning({ id: playbookStepRuns.id, runId: playbookStepRuns.runId });

  if (updated.length > 0) signalRunChanged(updated[0].runId);
  else await deleteUnreferencedOutput(input.stepRunId, stored);
  return updated.length > 0;
}

/**
 * Marks a step failed.
 *
 * `retryable` writes `failed_retryable`, which exists on steps but not on runs. It is what a live
 * agent step becomes when the process dies mid-turn: Cursor work cannot resume mid-turn, so the
 * step is parked for a person to retry rather than failing the whole run or being retried
 * automatically, which is what the ADR's exit criterion asks for.
 */
export async function failStepRun(input: {
  stepRunId: string;
  retryable?: boolean;
  reason?: string;
}): Promise<void> {
  const status: PlaybookStepRunStatus = input.retryable ? 'failed_retryable' : 'failed';

  const updated = await db
    .update(playbookStepRuns)
    .set({
      status,
      ...(input.reason ? { outputInline: { error: input.reason } } : {}),
      completedAt: nowIso(),
      updatedAt: nowIso(),
    })
    .where(
      and(
        eq(playbookStepRuns.id, input.stepRunId),
        issueSetOwnerWhere(input.stepRunId),
        inArray(playbookStepRuns.status, ['pending', 'running', 'suspended'])
      )
    )
    .returning({ runId: playbookStepRuns.runId, stepId: playbookStepRuns.stepId });

  if (!updated[0]) return;
  signalRunChanged(updated[0].runId);
  const step = updated[0];
  emitSkillSignalLater(`playbook step ${input.stepRunId}`, () =>
    stepFailureSignal(input.stepRunId, step, status, input.reason));
}

async function stepFailureSignal(
  stepRunId: string,
  step: { runId: string; stepId: string },
  status: PlaybookStepRunStatus,
  reason: string | undefined,
): Promise<SkillSignalInput | null> {
  const run = await db.query.playbookRuns.findFirst({
    where: eq(playbookRuns.id, step.runId),
    columns: { project: true },
  });
  if (!run) return null;
  return {
    project: run.project,
    surface: 'playbook',
    subjectType: 'playbook_step',
    subjectId: stepRunId,
    kind: 'run_failed',
    metadata: { runId: step.runId, stepId: step.stepId, status, reason: reason ?? null },
  };
}

/**
 * Parks a step for a person and suspends its run, in one transaction. Returns false when there was
 * no open step to park.
 *
 * TBI-035's refusal has two halves and neither is useful alone. A step at `failed_retryable` whose
 * run still reads `running` is a run the engine keeps advancing, straight past the step the refusal
 * exists to stop; a run at `suspended` with no parked step is a run nobody can explain. Both moves
 * are conditional for the same reason every other move in this file is — a step that has already
 * gone terminal is left as it is, and a run that has already completed, been cancelled or expired
 * is not brought back to life.
 *
 * Nothing here retries. `failed_retryable` names what a person may do next, not something this
 * code will do on their behalf.
 */
export async function failStepRunForHuman(input: {
  stepRunId: string;
  reason: string;
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const parked = await tx
      .update(playbookStepRuns)
      .set({
        status: 'failed_retryable',
        outputInline: { error: input.reason },
        completedAt: nowIso(),
        updatedAt: nowIso(),
      })
      .where(
        and(
          eq(playbookStepRuns.id, input.stepRunId),
          issueSetOwnerWhere(input.stepRunId),
          inArray(playbookStepRuns.status, ['pending', 'running', 'suspended'])
        )
      )
      .returning({ id: playbookStepRuns.id, runId: playbookStepRuns.runId });

    // Absent or already terminal: the run is not the caller's to move on the strength of a step
    // this call did not park.
    if (parked.length === 0) return false;

    await tx
      .update(playbookRuns)
      .set({ status: 'suspended', updatedAt: nowIso() })
      .where(
        and(
          eq(playbookRuns.id, parked[0].runId),
          inArray(playbookRuns.status, ['running', 'suspended'])
        )
      );

    return true;
  });
}

export async function getStepRun(stepRunId: string): Promise<PlaybookStepRun | null> {
  const row = await db.query.playbookStepRuns.findFirst({
    where: eq(playbookStepRuns.id, stepRunId),
  });
  return (row as unknown as PlaybookStepRun) ?? null;
}

/** An old/incomplete engine snapshot cannot establish where to continue. Don't keep sweeping a
 * running row forever or replay another connector to reach it. A live publisher retains its claim. */
export async function parkIssueSetWithoutCheckpoint(runId: string, stepId: string): Promise<void> {
  const step = await db.query.playbookStepRuns.findFirst({
    where: and(eq(playbookStepRuns.runId, runId), eq(playbookStepRuns.stepId, stepId),
      eq(playbookStepRuns.stepType, 'connector'), eq(playbookStepRuns.status, 'running')),
    columns: { id: true, inputInline: true },
  });
  if (!step || !isIssueSet('connector', step.inputInline)) return;
  await executeIssueSetOnce(step.id, async completed => {
    if (!completed) await failStepRunForHuman({
      stepRunId: step.id,
      reason: 'Issue publication has no saved workflow checkpoint. Apex did not resend any issues. ' +
        'Verify the approved issues in GitHub before cancelling this run and continuing with any missing work.',
    });
  });
}

/** Turns a deadline in milliseconds into the absolute instant the sweep will compare against. */
export function deadlineFromNow(deadlineMs: number): string {
  return new Date(Date.now() + deadlineMs).toISOString();
}
