import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ChatThread } from '../../../shared/types/chat';
import { db } from '../../db/drizzle';
import { chatThreads, productProposalDecisions } from '../../db/schema';
import { isPlatformAdmin } from '../../utils/rbacHelpers';
import { registerAreaHooks } from '../chatHarness/areaHooks';
import { resolveAreaProfile } from '../chatHarness/areaProfileResolver';
import { HarnessProfileError } from '../chatHarness/areaProfiles';
import { CustomToolRegistryError, type CustomToolExecutionContext, type CustomToolProposalRecord } from '../chatHarness/customToolRegistry';
import { evaluationFramework, PRODUCT_REQUEST_PROJECT_ID } from './evaluationAdapter';
import { defaultEvaluationInputs, evaluationRunService } from './evaluationRuns';
import { cacheCanvas, readCanvas } from './canvasCache';
import { canvasOutput } from './canvasContract';
import { composeCanvas } from './decisionPreview';
import { reviewService } from './reviewService';
import { listScreenshots } from './screenshotService';

const AREA = 'product-intake';
const denied = { rejectReason: 'You have read-only access to this chat' } as const;
type ThreadBinding = Pick<ChatThread, 'userId' | 'kickoff'> & { harnessArea?: string | null };

/** Never infer access from the selected project, a chat role, or requester ownership. */
async function adminBinding(userId: string, thread: ThreadBinding) {
  const binding = thread.kickoff.productIntake;
  if (thread.userId !== userId || thread.harnessArea !== AREA || thread.kickoff.project !== PRODUCT_REQUEST_PROJECT_ID
    || !binding || !z.guid().safeParse(binding.requestId).success || !(await isPlatformAdmin(userId))) return null;
  return binding;
}

export async function verifyProposalThread(userId: string, thread: ThreadBinding) {
  const binding = await adminBinding(userId, thread);
  if (!binding) return null;
  const scope = await evaluationRunService.proposalScope(binding.requestId);
  return scope.ok && scope.evaluationId === binding.evaluationId ? { ...binding, revision: scope.revision } : null;
}

/** Recheck a queued turn or tool call against persisted ownership and current approval. */
export async function currentProposalBinding(threadId: string, userId: string) {
  const thread = await db.query.chatThreads.findFirst({
    where: and(eq(chatThreads.id, threadId), eq(chatThreads.userId, userId), eq(chatThreads.harnessArea, AREA)),
    columns: { userId: true, kickoff: true, harnessArea: true },
  });
  return thread ? verifyProposalThread(userId, thread) : null;
}

/**
 * The model supplies replacement fields. The frozen turn and thread determine every ID.
 * A valid edit goes straight to the working draft (never to the requester). The suggestion row
 * stays as the audit record. If the apply step fails, the suggestion remains ready for manual apply.
 */
export async function recordProposalEdit(record: CustomToolProposalRecord, revision: number | undefined) {
  const binding = await currentProposalBinding(record.threadId, record.userId);
  if (!binding || !binding.revision || record.area !== AREA || record.projectId !== PRODUCT_REQUEST_PROJECT_ID
    || revision !== binding.revision || typeof record.args.instruction !== 'string') {
    throw new CustomToolRegistryError('STALE_PROPOSAL', 'Reopen the saved proposal before requesting an edit.', 403);
  }
  const result = await evaluationRunService.startSuggestion({
    requestId: binding.requestId,
    requestedBy: record.userId,
    instruction: record.args.instruction,
    changes: record.args.changes,
    baseRevision: revision,
    expectedEvaluationId: binding.evaluationId,
  });
  if (!result.ok) {
    if (result.reason === 'edit-in-progress') {
      throw new CustomToolRegistryError('EDIT_NOT_STAGED', 'Review or discard the existing suggestion first.');
    }
    if (result.reason === 'invalid-edit') {
      throw new CustomToolRegistryError('INVALID_TOOL_ARGS', 'Supply only changed proposal fields with complete, valid values. For a planned draft, include updated delivery with scope or estimate changes. Match stages to phases in order and coverage to a phase or Unresolved.');
    }
    throw new CustomToolRegistryError('EDIT_NOT_STAGED', 'The suggestion could not be staged. Check the saved proposal.');
  }
  if (result.status !== 'ready') {
    throw new CustomToolRegistryError('EDIT_NOT_STAGED', 'The suggestion could not be prepared. Try the request again.');
  }
  const applied = await reviewService.applySuggestion({
    requestId: binding.requestId,
    suggestionId: result.suggestionId,
    actor: record.userId,
  });
  if (!applied.ok) {
    throw new CustomToolRegistryError('STALE_PROPOSAL', 'The saved draft changed while Apex was preparing this edit. Ask again.', 403);
  }
  return {
    proposalId: result.suggestionId,
    appliedMessage: `Draft updated to revision ${applied.revision}. Nothing was sent to the requester. In one or two sentences, tell the admin what changed.`,
  };
}

/** A scenario changes only the current admin's comparison, never the shared draft. */
export async function renderPrivateCanvas(context: CustomToolExecutionContext, revision: number | undefined) {
  const { threadId, userId, projectId, args } = context;
  const binding = await currentProposalBinding(threadId, userId);
  if (!binding || binding.revision !== revision || projectId !== PRODUCT_REQUEST_PROJECT_ID) {
    throw new CustomToolRegistryError('STALE_CANVAS', 'Reopen the current assessment.', 403);
  }
  const scope = { ...binding, userId };
  const review = await evaluationRunService.reviewContext(binding);
  if (!review || review.turn.revision !== revision) {
    throw new CustomToolRegistryError('STALE_CANVAS', 'The assessment changed. Refresh before updating the canvas.', 403);
  }
  try {
    const previous = await readCanvas(scope);
    const canvas = composeCanvas(review, canvasOutput.parse(args), previous ?? {
      web: [], assumptions: '', publicQuery: '',
    });
    if (!await cacheCanvas(scope, canvas, false)) throw new Error('Cache unavailable');
    return {
      status: revision === 0
        ? 'Private canvas updated. Nothing was sent. Briefly summarize the changes.'
        : 'Private canvas updated. Saved proposal unchanged.',
      warnings: canvas.brief.warnings,
    };
  } catch {
    throw new CustomToolRegistryError('CANVAS_UNAVAILABLE', 'Could not update the private canvas. The previous version is unchanged.', 503);
  }
}

export async function openProposalThread(requestId: string, userId: string) {
  if (!z.guid().safeParse(requestId).success || !(await isPlatformAdmin(userId))) {
    return { ok: false, reason: 'not-found' } as const;
  }
  const scope = await evaluationRunService.proposalScope(requestId);
  if (!scope.ok) return scope;
  const resolved = await resolveAreaProfile(AREA, PRODUCT_REQUEST_PROJECT_ID).catch((error: unknown) => {
    if (error instanceof HarnessProfileError && error.code === 'missing-model') return null;
    throw error;
  });
  if (!resolved) return { ok: false, reason: 'not-configured', message: 'Configure a default chat model for Apex.' } as const;
  const { profile, model } = resolved;
  const binding = { requestId, evaluationId: scope.evaluationId };
  const threadId = await db.transaction(async (tx) => {
    // Serialize simultaneous opens across app instances. No local workspace or auto-kickoff.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${AREA}:${userId}:${requestId}`}, 0))`);
    const [existing] = await tx.select({ id: chatThreads.id }).from(chatThreads)
      .where(and(
        eq(chatThreads.userId, userId),
        eq(chatThreads.harnessArea, AREA),
        sql`${chatThreads.kickoff}->>'project' = ${PRODUCT_REQUEST_PROJECT_ID}`,
        sql`${chatThreads.kickoff}->'productIntake' = ${JSON.stringify(binding)}::jsonb`,
      )).limit(1);
    if (existing) return existing.id;
    const id = randomUUID();
    await tx.insert(chatThreads).values({
      id, userId, harnessArea: AREA, harnessVersion: profile.version,
      kickoff: { project: PRODUCT_REQUEST_PROJECT_ID, repo: '', productIntake: binding, model },
    });
    return id;
  });
  return { ok: true, threadId, model } as const;
}

async function groundProposal(userId: string, thread: ChatThread) {
  const binding = await adminBinding(userId, thread);
  if (!binding) return denied;
  const decisions = productProposalDecisions;
  const [turn, feedback, screenshots] = await Promise.all([
    evaluationRunService.proposalTurn(binding),
    db.select({ decision: decisions.decision, comment: decisions.comment, decidedAt: decisions.decidedAt })
      .from(decisions).where(eq(decisions.requestId, binding.requestId)).orderBy(desc(decisions.decidedAt)).limit(12),
    listScreenshots(binding.requestId, db),
  ]);
  if (!turn) return denied;
  const cached = await readCanvas({ ...binding, userId, revision: turn.revision }).catch(() => null);
  const privateCanvas = cached && {
    inputs: cached.inputs, assumptions: cached.assumptions, web: cached.web,
    warnings: cached.brief.warnings,
  };
  // Reuse the skill's decision and evidence criteria, not the full scoring and routing workflow.
  const reviewCriteria = evaluationFramework(defaultEvaluationInputs.loadSkill()).split('## The Evaluation Framework')[0].trim();
  // Screenshot descriptions are model text written from admin images. They are not requester statements.
  const adminScreenshots = {
    note: 'Written by a vision model from admin-uploaded screenshots. Cite as an admin screenshot, not as requester input.',
    items: screenshots.map((s) => ({ fileName: s.fileName, description: s.description, addedAt: s.createdAt })),
  };
  return { productIntake: { revision: turn.revision, context: JSON.stringify({ reviewCriteria, ...turn, feedback, privateCanvas, adminScreenshots }) } };
}

registerAreaHooks(AREA, {
  beforeSend: ({ userId, thread, attachments, skill }) =>
    attachments.length || skill ? denied : groundProposal(userId, thread),
  beforeRetry: ({ userId, thread }) => groundProposal(userId, thread),
});
