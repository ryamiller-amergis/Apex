/**
 * Request a Product (V1) — pure transition rules (plan Task 2).
 * Covers the status contract in design-docs/request-a-product.md and
 * requirements AGR-01..AGR-04, ADO-01, ADO-03, and EVAL-04 (transition side only).
 */
import {
  acceptVersion,
  advanceEvaluation,
  canApplyEvaluationResult,
  canStartProvisioning,
  completeIfAllMembersConfirmed,
  declineRequest,
  declineVersion,
  reconcileCreation,
  requestChanges,
  retryProvisioning,
  sendVersion,
  startEvaluationAttempt,
} from '../services/productRequest/transitions';

describe('sendVersion (AGR-02, AGR-04)', () => {
  it('moves a submitted request to awaiting requester review', () => {
    expect(sendVersion({ status: 'submitted', provisioningStarted: false })).toEqual({
      ok: true,
      next: { status: 'awaiting_requester_review' },
    });
  });

  it('accepts a revision after changes were requested', () => {
    expect(sendVersion({ status: 'changes_requested', provisioningStarted: false })).toEqual({
      ok: true,
      next: { status: 'awaiting_requester_review' },
    });
  });

  it('supersedes an accepted version before provisioning starts (needs fresh acceptance)', () => {
    expect(sendVersion({ status: 'accepted', provisioningStarted: false })).toEqual({
      ok: true,
      next: { status: 'awaiting_requester_review' },
    });
  });

  it('refuses to supersede an accepted version once provisioning has started', () => {
    expect(sendVersion({ status: 'accepted', provisioningStarted: true })).toEqual({
      ok: false,
      reason: 'provisioning-started',
    });
  });

  it('refuses to send from draft, declined, or awaiting states it does not own', () => {
    expect(sendVersion({ status: 'draft', provisioningStarted: false })).toMatchObject({ ok: false, reason: 'invalid-status' });
    expect(sendVersion({ status: 'declined', provisioningStarted: false })).toMatchObject({ ok: false, reason: 'invalid-status' });
  });
});

describe('declineRequest (AGR-02)', () => {
  it('closes a request before acceptance', () => {
    expect(declineRequest({ status: 'awaiting_requester_review', reason: 'Out of budget year' })).toEqual({
      ok: true,
      next: { status: 'declined' },
    });
  });

  it('requires a non-blank reason', () => {
    expect(declineRequest({ status: 'submitted', reason: '   ' })).toEqual({ ok: false, reason: 'reason-required' });
  });

  it('cannot decline an accepted request', () => {
    expect(declineRequest({ status: 'accepted', reason: 'Changed mind' })).toMatchObject({ ok: false, reason: 'invalid-status' });
  });
});

describe('acceptVersion (AGR-03, AGR-04)', () => {
  const awaiting = { status: 'awaiting_requester_review' as const, activeVersionId: 'v2', acceptedVersionIds: [] as string[] };

  it('accepts the active version while awaiting review', () => {
    expect(acceptVersion({ ...awaiting, versionId: 'v2' })).toEqual({
      ok: true,
      next: { status: 'accepted' },
      duplicate: false,
    });
  });

  it('returns a conflict for a stale version', () => {
    expect(acceptVersion({ ...awaiting, versionId: 'v1' })).toEqual({ ok: false, reason: 'stale-version' });
  });

  it('returns a conflict for a version that was never sent', () => {
    expect(acceptVersion({ ...awaiting, activeVersionId: null, versionId: 'v9' })).toEqual({
      ok: false,
      reason: 'stale-version',
    });
  });

  it('refuses to accept while changes are pending', () => {
    expect(acceptVersion({ ...awaiting, status: 'changes_requested', versionId: 'v2' })).toMatchObject({
      ok: false,
      reason: 'invalid-status',
    });
  });

  it('returns the recorded outcome for a duplicate accept without a new decision', () => {
    expect(
      acceptVersion({ status: 'accepted', activeVersionId: 'v2', acceptedVersionIds: ['v2'], versionId: 'v2' }),
    ).toEqual({ ok: true, next: { status: 'accepted' }, duplicate: true });
  });
});

describe('requester decline', () => {
  const review = { status: 'awaiting_requester_review' as const, activeVersionId: 'v2', versionId: 'v2' };

  it('closes only the version under review, without requiring a reason', () => {
    expect(declineVersion(review)).toEqual({ ok: true, next: { status: 'declined' } });
  });

  it.each([null, 'v3'])('rejects an absent or superseded version (active: %s)', (activeVersionId) => {
    expect(declineVersion({ ...review, activeVersionId })).toEqual({ ok: false, reason: 'stale-version' });
  });

  it.each(['draft', 'submitted', 'changes_requested', 'accepted', 'declined'] as const)('rejects status %s', (status) => {
    expect(declineVersion({ ...review, status })).toEqual({ ok: false, reason: 'invalid-status' });
  });
});

describe('requestChanges (AGR-03)', () => {
  const awaiting = { status: 'awaiting_requester_review' as const, activeVersionId: 'v2' };

  it('moves to changes_requested with a comment', () => {
    expect(requestChanges({ ...awaiting, versionId: 'v2', comment: 'Cut the phase 3 scope' })).toEqual({
      ok: true,
      next: { status: 'changes_requested' },
    });
  });

  it('requires a non-blank comment', () => {
    expect(requestChanges({ ...awaiting, versionId: 'v2', comment: '  ' })).toEqual({ ok: false, reason: 'comment-required' });
  });

  it('rejects a stale version', () => {
    expect(requestChanges({ ...awaiting, versionId: 'v1', comment: 'x' })).toEqual({ ok: false, reason: 'stale-version' });
  });
});

describe('canStartProvisioning (ADO-01, ADO-03)', () => {
  const eligible = {
    status: 'accepted' as const,
    projectDecision: 'new-project' as const,
    acceptedVersionId: 'v2',
    activeVersionId: 'v2',
    hasAcceptDecisionForVersion: true,
    existingOperation: false,
  };

  it('allows creation for an accepted, new-project version', () => {
    expect(canStartProvisioning(eligible)).toEqual({ ok: true, next: { state: 'creating_project' } });
  });

  it('does not allow creation when the accepted plan needs no new project', () => {
    expect(canStartProvisioning({ ...eligible, projectDecision: 'no-new-project' })).toEqual({
      ok: false,
      reason: 'not-eligible',
    });
  });

  it('does not allow creation before acceptance', () => {
    expect(canStartProvisioning({ ...eligible, status: 'awaiting_requester_review' })).toMatchObject({
      ok: false,
      reason: 'not-eligible',
    });
  });

  it('never starts provisioning for a declined request', () => {
    expect(canStartProvisioning({ ...eligible, status: 'declined' })).toEqual({ ok: false, reason: 'not-eligible' });
  });

  it('does not allow creation for a superseded version', () => {
    expect(canStartProvisioning({ ...eligible, activeVersionId: 'v3' })).toEqual({ ok: false, reason: 'stale-version' });
  });

  it('reports an existing operation so a second confirm starts nothing new', () => {
    expect(canStartProvisioning({ ...eligible, existingOperation: true })).toEqual({ ok: false, reason: 'already-started' });
  });
});

describe('provisioning retry and reconciliation (ADO-03)', () => {
  it('retries membership only when the project id is already recorded', () => {
    expect(retryProvisioning({ state: 'failed', adoProjectId: 'proj-1' })).toEqual({
      ok: true,
      next: { state: 'adding_members', mode: 'members-only', adoProjectId: 'proj-1' },
    });
  });

  it('creates again only when no project was recorded', () => {
    expect(retryProvisioning({ state: 'failed', adoProjectId: null })).toEqual({
      ok: true,
      next: { state: 'creating_project', mode: 'create', adoProjectId: null },
    });
  });

  it('will not retry creation while the outcome is unknown', () => {
    expect(retryProvisioning({ state: 'creation_unknown', adoProjectId: null })).toEqual({
      ok: false,
      reason: 'reconcile-required',
    });
  });

  it('resumes membership when reconciliation finds the project', () => {
    expect(reconcileCreation({ found: true, adoProjectId: 'proj-7' })).toEqual({
      ok: true,
      next: { state: 'adding_members', adoProjectId: 'proj-7' },
    });
  });

  it('allows a fresh create when reconciliation finds no project', () => {
    expect(reconcileCreation({ found: false })).toEqual({ ok: true, next: { state: 'failed', adoProjectId: null } });
  });

  it('completes only when every required membership is confirmed', () => {
    expect(completeIfAllMembersConfirmed(['confirmed', 'confirmed'])).toEqual({ ok: true, next: { state: 'complete' } });
    expect(completeIfAllMembersConfirmed(['confirmed', 'pending'])).toEqual({ ok: true, next: { state: 'adding_members' } });
    expect(completeIfAllMembersConfirmed(['confirmed', 'failed'])).toEqual({ ok: true, next: { state: 'failed' } });
  });

  it('does not report complete for an empty member list', () => {
    expect(completeIfAllMembersConfirmed([])).toEqual({ ok: false, reason: 'no-members' });
  });
});

describe('evaluation attempts (EVAL-04)', () => {
  it('starts the first attempt as attempt 1', () => {
    expect(startEvaluationAttempt({ latestAttemptNumber: 0, latestStatus: null })).toEqual({
      ok: true,
      next: { attemptNumber: 1, status: 'pending' },
    });
  });

  it('starts a new attempt after a failure or a clarification request', () => {
    expect(startEvaluationAttempt({ latestAttemptNumber: 2, latestStatus: 'failed' })).toEqual({
      ok: true,
      next: { attemptNumber: 3, status: 'pending' },
    });
    expect(startEvaluationAttempt({ latestAttemptNumber: 1, latestStatus: 'clarification_needed' })).toEqual({
      ok: true,
      next: { attemptNumber: 2, status: 'pending' },
    });
  });

  it('starts a new attempt when an admin evaluates a finished draft again', () => {
    expect(startEvaluationAttempt({ latestAttemptNumber: 1, latestStatus: 'draft_ready' })).toEqual({
      ok: true,
      next: { attemptNumber: 2, status: 'pending' },
    });
  });

  it('does not start a new attempt while one is still in flight', () => {
    expect(startEvaluationAttempt({ latestAttemptNumber: 1, latestStatus: 'running' })).toEqual({
      ok: false,
      reason: 'invalid-status',
    });
    expect(startEvaluationAttempt({ latestAttemptNumber: 1, latestStatus: 'pending' })).toEqual({
      ok: false,
      reason: 'invalid-status',
    });
  });

  it('follows pending to running to a finished state', () => {
    expect(advanceEvaluation({ from: 'pending', to: 'running' })).toEqual({ ok: true, next: { status: 'running' } });
    expect(advanceEvaluation({ from: 'running', to: 'draft_ready' })).toEqual({ ok: true, next: { status: 'draft_ready' } });
    expect(advanceEvaluation({ from: 'running', to: 'failed' })).toEqual({ ok: true, next: { status: 'failed' } });
  });

  it('lets a run that could not be queued fail from pending', () => {
    expect(advanceEvaluation({ from: 'pending', to: 'failed' })).toEqual({ ok: true, next: { status: 'failed' } });
  });

  it('rejects a skipped or reversed step', () => {
    expect(advanceEvaluation({ from: 'draft_ready', to: 'running' })).toEqual({ ok: false, reason: 'invalid-status' });
  });

  it('applies a result only from the latest attempt while the request is still submitted', () => {
    expect(
      canApplyEvaluationResult({ runAttemptNumber: 2, latestAttemptNumber: 2, requestStatus: 'submitted' }),
    ).toEqual({ ok: true });
  });

  it('records but does not apply a late result from an older attempt', () => {
    expect(
      canApplyEvaluationResult({ runAttemptNumber: 1, latestAttemptNumber: 2, requestStatus: 'submitted' }),
    ).toEqual({ ok: false, reason: 'stale-result' });
  });

  it('does not apply a result once a version was sent or a decision was made', () => {
    expect(
      canApplyEvaluationResult({ runAttemptNumber: 2, latestAttemptNumber: 2, requestStatus: 'awaiting_requester_review' }),
    ).toEqual({ ok: false, reason: 'stale-result' });
  });
});
