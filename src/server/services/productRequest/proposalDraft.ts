/**
 * Request a Product (V1) — when an AI result may become the working draft (EVAL-04, AGR-01).
 *
 * A draft written or edited by a Platform Admin has no source run. AI results never replace it.
 * An AI draft from an older attempt may be replaced by the latest attempt while the request is
 * still submitted. Results that cannot apply are still recorded on their run.
 */
import type { ProductRequestStatus } from '../../../shared/types/productRequest';
import { canApplyEvaluationResult } from './transitions';

export type DraftDecision =
  | { apply: true }
  | { apply: false; reason: 'stale-result' | 'manual-draft' };

export function decideDraftUpdate(input: {
  runAttemptNumber: number;
  latestAttemptNumber: number;
  requestStatus: ProductRequestStatus;
  existingDraft: { sourceEvaluationRunId: string | null } | null;
}): DraftDecision {
  const latest = canApplyEvaluationResult(input);
  if (!latest.ok) return { apply: false, reason: 'stale-result' };
  if (input.existingDraft && input.existingDraft.sourceEvaluationRunId === null) {
    return { apply: false, reason: 'manual-draft' };
  }
  return { apply: true };
}
