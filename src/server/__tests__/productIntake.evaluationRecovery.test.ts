/**
 * Request a Product (V1) — late and retried AI results (plan Task 9, EVAL-04).
 * The database paths are covered in tests/integration/productIntake.evaluation.test.ts.
 */
import { decideDraftUpdate } from '../services/productRequest/proposalDraft';

describe('decideDraftUpdate (EVAL-04)', () => {
  const latest = { runAttemptNumber: 2, latestAttemptNumber: 2, requestStatus: 'submitted' as const };

  it('applies the latest result when there is no draft yet', () => {
    expect(decideDraftUpdate({ ...latest, existingDraft: null })).toEqual({ apply: true });
  });

  it('replaces an AI draft from an older attempt with the latest result', () => {
    expect(decideDraftUpdate({ ...latest, existingDraft: { sourceEvaluationRunId: 'run-1' } })).toEqual({ apply: true });
  });

  it('records but does not apply a late result from an older attempt', () => {
    expect(decideDraftUpdate({ ...latest, runAttemptNumber: 1, existingDraft: { sourceEvaluationRunId: 'run-2' } }))
      .toEqual({ apply: false, reason: 'stale-result' });
  });

  it('never replaces a draft a Platform Admin wrote or edited', () => {
    expect(decideDraftUpdate({ ...latest, existingDraft: { sourceEvaluationRunId: null } }))
      .toEqual({ apply: false, reason: 'manual-draft' });
  });

  it('never applies a result after a version was sent or a decision was made', () => {
    for (const requestStatus of ['awaiting_requester_review', 'changes_requested', 'accepted', 'declined'] as const) {
      expect(decideDraftUpdate({ ...latest, requestStatus, existingDraft: null })).toEqual({ apply: false, reason: 'stale-result' });
    }
  });
});
