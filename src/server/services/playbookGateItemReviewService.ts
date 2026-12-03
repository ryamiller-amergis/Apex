/**
 * Per-item confidence & Accept / Edit / Reject review storage for Playbook approval gates.
 *
 * Preserves the single `suspendStepRun` / `resumeStepRun` engine invariant: item reviews are
 * persisted on `playbook_gate_item_reviews` and resolved atomically when the reviewer submits
 * the gate decision, emitting Skill Learning signals (`subjectType: 'playbook_step'`) for every
 * reviewed item so edits, rejections, and missing-context flags feed back into Skill Learning.
 */
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { playbookGateItemReviews, playbookRuns, playbookStepRuns } from '../db/schema';
import { emitSkillSignal } from './skillSignalService';
import {
  PLAYBOOK_GATE_ITEM_CONFIDENCES,
  type PlaybookGateItemConfidence,
  type PlaybookGateItemDecisionInput,
  type PlaybookGateItemDisposition,
  type PlaybookGateItemReviewRecord,
  type PlaybookGateReviewItemInput,
  type PlaybookGateReviewSummary,
} from '../../shared/types/playbook';

const CONFIDENCE_SET: ReadonlySet<string> = new Set(PLAYBOOK_GATE_ITEM_CONFIDENCES);
const DECIDED_DISPOSITIONS = new Set<Exclude<PlaybookGateItemDisposition, 'pending'>>([
  'accepted',
  'edited',
  'rejected',
  'missing_context',
]);
const MAX_REASON_NOTE_LEN = 500;

export class PlaybookGateItemReviewValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PlaybookGateItemReviewValidationError';
  }
}

export interface NormalizedGateReviewItem {
  itemKey: string;
  category: string;
  label: string;
  originalValue: unknown;
  confidence: PlaybookGateItemConfidence;
  sourceCitation: string | null;
  skillPath: string | null;
}

export interface FinalizedGateReviewItem {
  itemKey: string;
  category: string;
  label: string;
  /** Human-edited value when disposition === 'edited', otherwise originalValue. */
  value: unknown;
  originalValue: unknown;
  editedValue: unknown | null;
  disposition: PlaybookGateItemDisposition;
  confidence: PlaybookGateItemConfidence;
  sourceCitation: string | null;
  reasonCode: string | null;
  reasonNote: string | null;
}

export interface ApplyGateItemReviewsResult {
  reviewedItems: FinalizedGateReviewItem[];
  reviewSummary: PlaybookGateReviewSummary;
}

function normalizeConfidence(value: unknown): PlaybookGateItemConfidence {
  if (typeof value === 'string' && CONFIDENCE_SET.has(value)) {
    return value as PlaybookGateItemConfidence;
  }
  return 'medium';
}

export function normalizeGateReviewItems(rawItems: unknown): NormalizedGateReviewItem[] {
  if (!Array.isArray(rawItems)) return [];
  const seen = new Set<string>();
  const normalized: NormalizedGateReviewItem[] = [];

  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const item = raw as Partial<PlaybookGateReviewItemInput> & { originalValue?: unknown };
    const itemKey = typeof item.itemKey === 'string' && item.itemKey.trim()
      ? item.itemKey.trim()
      : `item-${i + 1}`;
    if (seen.has(itemKey)) continue;
    seen.add(itemKey);

    const label = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : itemKey;
    const category = typeof item.category === 'string' && item.category.trim()
      ? item.category.trim()
      : 'general';
    const originalValue = item.value !== undefined ? item.value : (item.originalValue ?? '');
    const sourceCitation = typeof item.sourceCitation === 'string' && item.sourceCitation.trim()
      ? item.sourceCitation.trim()
      : null;
    const skillPath = typeof item.skillPath === 'string' && item.skillPath.trim()
      ? item.skillPath.trim()
      : null;

    normalized.push({
      itemKey,
      category,
      label,
      originalValue,
      confidence: normalizeConfidence(item.confidence),
      sourceCitation,
      skillPath,
    });
  }
  return normalized;
}

export function validateGateItemDecisions(raw: unknown): PlaybookGateItemDecisionInput[] {
  if (!Array.isArray(raw)) {
    throw new PlaybookGateItemReviewValidationError('itemReviews must be an array.');
  }
  const results: PlaybookGateItemDecisionInput[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PlaybookGateItemReviewValidationError('Each item review must be an object.');
    }
    const record = entry as Record<string, unknown>;
    const itemKey = typeof record.itemKey === 'string' ? record.itemKey.trim() : '';
    if (!itemKey) {
      throw new PlaybookGateItemReviewValidationError('Each item review requires a non-empty itemKey.');
    }
    const disposition = record.disposition;
    if (typeof disposition !== 'string' || !DECIDED_DISPOSITIONS.has(disposition as Exclude<PlaybookGateItemDisposition, 'pending'>)) {
      throw new PlaybookGateItemReviewValidationError(
        `Invalid disposition "${String(disposition)}" for item "${itemKey}".`
      );
    }
    const reasonCode = typeof record.reasonCode === 'string' && record.reasonCode.trim()
      ? record.reasonCode.trim()
      : null;
    const reasonNote = typeof record.reasonNote === 'string' && record.reasonNote.trim()
      ? record.reasonNote.trim()
      : null;
    if (reasonNote && reasonNote.length > MAX_REASON_NOTE_LEN) {
      throw new PlaybookGateItemReviewValidationError(
        `Reason note for item "${itemKey}" exceeds ${MAX_REASON_NOTE_LEN} characters.`
      );
    }
    results.push({
      itemKey,
      disposition: disposition as Exclude<PlaybookGateItemDisposition, 'pending'>,
      ...(record.editedValue !== undefined ? { editedValue: record.editedValue } : {}),
      reasonCode,
      reasonNote,
    });
  }
  return results;
}

export async function seedGateReviewItems(
  stepRunId: string,
  rawItems: unknown,
): Promise<number> {
  const items = normalizeGateReviewItems(rawItems);
  if (items.length === 0) return 0;

  const inserted = await db
    .insert(playbookGateItemReviews)
    .values(
      items.map((item) => ({
        stepRunId,
        itemKey: item.itemKey,
        category: item.category,
        label: item.label,
        originalValue: item.originalValue,
        confidence: item.confidence,
        sourceCitation: item.sourceCitation,
        skillPath: item.skillPath,
        disposition: 'pending' as const,
      })),
    )
    .onConflictDoNothing({
      target: [playbookGateItemReviews.stepRunId, playbookGateItemReviews.itemKey],
    })
    .returning({ id: playbookGateItemReviews.id });

  return inserted.length;
}

export async function listGateReviewItemsByStepRunId(
  stepRunId: string,
  fallbackInlineReviewItems?: unknown,
): Promise<PlaybookGateItemReviewRecord[]> {
  const rows = await db
    .select()
    .from(playbookGateItemReviews)
    .where(eq(playbookGateItemReviews.stepRunId, stepRunId))
    .orderBy(asc(playbookGateItemReviews.createdAt), asc(playbookGateItemReviews.itemKey));

  if (rows.length > 0) {
    return rows.map((row) => ({
      id: row.id,
      stepRunId: row.stepRunId,
      itemKey: row.itemKey,
      category: row.category,
      label: row.label,
      originalValue: row.originalValue,
      editedValue: row.editedValue ?? null,
      confidence: row.confidence,
      sourceCitation: row.sourceCitation ?? null,
      skillPath: row.skillPath ?? null,
      disposition: row.disposition,
      reasonCode: row.reasonCode ?? null,
      reasonNote: row.reasonNote ?? null,
      reviewedBy: row.reviewedBy ?? null,
      reviewedAt: row.reviewedAt ?? null,
    }));
  }

  return normalizeGateReviewItems(fallbackInlineReviewItems).map((item) => ({
    stepRunId,
    itemKey: item.itemKey,
    category: item.category,
    label: item.label,
    originalValue: item.originalValue,
    editedValue: null,
    confidence: item.confidence,
    sourceCitation: item.sourceCitation,
    skillPath: item.skillPath,
    disposition: 'pending' as const,
    reasonCode: null,
    reasonNote: null,
    reviewedBy: null,
    reviewedAt: null,
  }));
}

export async function listGateReviewItemsForRunStep(input: {
  project: string;
  runId: string;
  stepRunId: string;
}): Promise<PlaybookGateItemReviewRecord[] | null> {
  const [stepRow] = await db
    .select({
      stepRunId: playbookStepRuns.id,
      inputInline: playbookStepRuns.inputInline,
    })
    .from(playbookStepRuns)
    .innerJoin(playbookRuns, eq(playbookStepRuns.runId, playbookRuns.id))
    .where(
      and(
        eq(playbookRuns.project, input.project),
        eq(playbookRuns.id, input.runId),
        eq(playbookStepRuns.id, input.stepRunId),
      ),
    )
    .limit(1);

  if (!stepRow) return null;
  const inlineItems = (stepRow.inputInline as { reviewItems?: unknown } | null)?.reviewItems;
  return listGateReviewItemsByStepRunId(stepRow.stepRunId, inlineItems);
}

export function summarizeGateItemReviews(
  items: ReadonlyArray<Pick<PlaybookGateItemReviewRecord, 'disposition'>>,
): PlaybookGateReviewSummary {
  const summary: PlaybookGateReviewSummary = {
    total: items.length,
    accepted: 0,
    edited: 0,
    rejected: 0,
    missingContext: 0,
    pending: 0,
  };
  for (const item of items) {
    if (item.disposition === 'accepted') summary.accepted += 1;
    else if (item.disposition === 'edited') summary.edited += 1;
    else if (item.disposition === 'rejected') summary.rejected += 1;
    else if (item.disposition === 'missing_context') summary.missingContext += 1;
    else summary.pending += 1;
  }
  return summary;
}

export async function applyGateItemReviews(input: {
  project: string;
  runId: string;
  stepRunId: string;
  stepId: string;
  actorId: string;
  reviews: readonly PlaybookGateItemDecisionInput[];
  fallbackInlineReviewItems?: unknown;
}): Promise<ApplyGateItemReviewsResult | null> {
  if (input.fallbackInlineReviewItems) {
    await seedGateReviewItems(input.stepRunId, input.fallbackInlineReviewItems);
  }

  const now = new Date().toISOString();
  for (const review of input.reviews) {
    await db
      .update(playbookGateItemReviews)
      .set({
        disposition: review.disposition,
        editedValue: review.disposition === 'edited' ? (review.editedValue ?? null) : null,
        reasonCode: review.reasonCode ?? null,
        reasonNote: review.reasonNote ?? null,
        reviewedBy: input.actorId,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(playbookGateItemReviews.stepRunId, input.stepRunId),
          eq(playbookGateItemReviews.itemKey, review.itemKey),
        ),
      );
  }

  const allItems = await listGateReviewItemsByStepRunId(input.stepRunId);
  if (allItems.length === 0) return null;

  const reviewedKeys = new Set(input.reviews.map((r) => r.itemKey));
  for (const item of allItems) {
    if (!reviewedKeys.has(item.itemKey) || item.disposition === 'pending') continue;
    emitSkillSignal({
      project: input.project,
      surface: 'playbook',
      subjectType: 'playbook_step',
      subjectId: `${input.stepRunId}:${item.itemKey}`,
      kind: item.disposition === 'accepted' ? 'accepted' : 'rejected',
      actorId: input.actorId,
      comment: item.reasonNote ?? item.reasonCode ?? null,
      provenance: item.skillPath ? { skillPath: item.skillPath } : undefined,
      metadata: {
        runId: input.runId,
        stepRunId: input.stepRunId,
        stepId: input.stepId,
        itemKey: item.itemKey,
        category: item.category,
        disposition: item.disposition,
        confidence: item.confidence,
        sourceCitation: item.sourceCitation,
        reasonCode: item.reasonCode,
        reasonNote: item.reasonNote,
        edited: item.disposition === 'edited',
      },
      idempotencyKey: `playbook:gate-item:${input.stepRunId}:${item.itemKey}:${input.actorId}`,
    });
  }

  const reviewedItems: FinalizedGateReviewItem[] = allItems.map((item) => ({
    itemKey: item.itemKey,
    category: item.category,
    label: item.label,
    value: item.disposition === 'edited' && item.editedValue !== null
      ? item.editedValue
      : item.originalValue,
    originalValue: item.originalValue,
    editedValue: item.editedValue,
    disposition: item.disposition,
    confidence: item.confidence,
    sourceCitation: item.sourceCitation,
    reasonCode: item.reasonCode,
    reasonNote: item.reasonNote,
  }));

  return {
    reviewedItems,
    reviewSummary: summarizeGateItemReviews(allItems),
  };
}
