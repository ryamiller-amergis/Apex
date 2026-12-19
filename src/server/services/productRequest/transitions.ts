/**
 * Request a Product (V1) — pure transition rules.
 *
 * No database, network, or clock access happens here. Callers load the current
 * row inside a transaction, call one of these functions, and write the result.
 * Spec: design-docs/request-a-product.md (Status contract, AGR-01..AGR-04, ADO-01..ADO-03, EVAL-04).
 */
import type {
  EvaluationStatus,
  MembershipState,
  ProductRequestStatus,
  ProjectDecision,
  ProvisioningState,
  TransitionRejection,
  TransitionResult,
} from '../../../shared/types/productRequest';

type Rejected = { ok: false; reason: TransitionRejection };

const fail = (reason: TransitionRejection): Rejected => ({ ok: false, reason });

const SENDABLE: readonly ProductRequestStatus[] = ['submitted', 'awaiting_requester_review', 'changes_requested', 'accepted'];
const DECLINABLE: readonly ProductRequestStatus[] = ['submitted', 'awaiting_requester_review', 'changes_requested'];

// ── Request status (AGR-02, AGR-04) ──────────────────────────────────────────

/**
 * Admin sends a version. An accepted version may be superseded only before provisioning starts.
 * A sent version always needs fresh acceptance.
 */
export function sendVersion(input: {
  status: ProductRequestStatus;
  provisioningStarted: boolean;
}): TransitionResult<{ status: 'awaiting_requester_review' }> {
  if (!SENDABLE.includes(input.status)) return fail('invalid-status');
  if (input.status === 'accepted' && input.provisioningStarted) return fail('provisioning-started');
  return { ok: true, next: { status: 'awaiting_requester_review' } };
}

/** Admin closes the request before acceptance. A reason is required. */
export function declineRequest(input: {
  status: ProductRequestStatus;
  reason: string;
}): TransitionResult<{ status: 'declined' }> {
  if (!DECLINABLE.includes(input.status)) return fail('invalid-status');
  if (input.reason.trim().length === 0) return fail('reason-required');
  return { ok: true, next: { status: 'declined' } };
}

/**
 * Requester accepts the sent version. A repeat accept of the same active, accepted version
 * returns the recorded outcome (duplicate: true) and records nothing new.
 */
export function acceptVersion(input: {
  status: ProductRequestStatus;
  versionId: string;
  activeVersionId: string | null;
  acceptedVersionIds: readonly string[];
}): { ok: true; next: { status: 'accepted' }; duplicate: boolean } | Rejected {
  const isRecordedAccept =
    input.status === 'accepted' &&
    input.activeVersionId === input.versionId &&
    input.acceptedVersionIds.includes(input.versionId);
  if (isRecordedAccept) return { ok: true, next: { status: 'accepted' }, duplicate: true };

  if (input.activeVersionId === null || input.versionId !== input.activeVersionId) return fail('stale-version');
  if (input.status !== 'awaiting_requester_review') return fail('invalid-status');
  return { ok: true, next: { status: 'accepted' }, duplicate: false };
}

interface RequesterReview {
  status: ProductRequestStatus;
  versionId: string;
  activeVersionId: string | null;
}

function reviewConflict(input: RequesterReview): Rejected | null {
  if (input.status !== 'awaiting_requester_review') return fail('invalid-status');
  if (input.activeVersionId === null || input.versionId !== input.activeVersionId) return fail('stale-version');
  return null;
}

/** Requester declines the active version and closes the request. */
export function declineVersion(input: RequesterReview): TransitionResult<{ status: 'declined' }> {
  return reviewConflict(input) ?? { ok: true, next: { status: 'declined' } };
}

/** Requester asks for changes to the active version. A comment is required. */
export function requestChanges(input: RequesterReview & { comment: string }): TransitionResult<{ status: 'changes_requested' }> {
  const conflict = reviewConflict(input);
  if (conflict) return conflict;
  if (input.comment.trim().length === 0) return fail('comment-required');
  return { ok: true, next: { status: 'changes_requested' } };
}

// ── Provisioning eligibility (ADO-01, ADO-03) ────────────────────────────────

/**
 * Only the active, accepted version that calls for a new project may start provisioning.
 * The server runs this check before any ADO call.
 */
export function canStartProvisioning(input: {
  status: ProductRequestStatus;
  projectDecision: ProjectDecision;
  acceptedVersionId: string;
  activeVersionId: string | null;
  hasAcceptDecisionForVersion: boolean;
  existingOperation: boolean;
}): TransitionResult<{ state: 'creating_project' }> {
  if (input.status !== 'accepted') return fail('not-eligible');
  if (input.projectDecision !== 'new-project') return fail('not-eligible');
  if (input.activeVersionId === null || input.acceptedVersionId !== input.activeVersionId) return fail('stale-version');
  if (!input.hasAcceptDecisionForVersion) return fail('not-eligible');
  if (input.existingOperation) return fail('already-started');
  return { ok: true, next: { state: 'creating_project' } };
}

// ── Provisioning retry and reconciliation (ADO-03) ───────────────────────────

/**
 * Retry a failed operation. Membership-only retry is used when the project id is recorded.
 * A creation whose outcome is unknown must be reconciled first.
 */
export function retryProvisioning(input: {
  state: ProvisioningState;
  adoProjectId: string | null;
}):
  | { ok: true; next: { state: 'adding_members'; mode: 'members-only'; adoProjectId: string } }
  | { ok: true; next: { state: 'creating_project'; mode: 'create'; adoProjectId: null } }
  | Rejected {
  if (input.state === 'creation_unknown') return fail('reconcile-required');
  if (input.state !== 'failed') return fail('invalid-status');
  if (input.adoProjectId !== null) {
    return { ok: true, next: { state: 'adding_members', mode: 'members-only', adoProjectId: input.adoProjectId } };
  }
  return { ok: true, next: { state: 'creating_project', mode: 'create', adoProjectId: null } };
}

/**
 * Resolve an unknown creation outcome. A found project resumes membership.
 * A missing project allows a fresh create on the next retry.
 */
export function reconcileCreation(
  input: { found: true; adoProjectId: string } | { found: false },
): { ok: true; next: { state: 'adding_members'; adoProjectId: string } | { state: 'failed'; adoProjectId: null } } {
  if (input.found) return { ok: true, next: { state: 'adding_members', adoProjectId: input.adoProjectId } };
  return { ok: true, next: { state: 'failed', adoProjectId: null } };
}

/**
 * Operation completes only when every required membership is confirmed.
 * Any failed membership marks the operation failed. Pending memberships keep it in progress.
 */
export function completeIfAllMembersConfirmed(
  members: readonly MembershipState[],
): TransitionResult<{ state: 'complete' | 'adding_members' | 'failed' }> {
  if (members.length === 0) return fail('no-members');
  if (members.includes('failed')) return { ok: true, next: { state: 'failed' } };
  if (members.includes('pending')) return { ok: true, next: { state: 'adding_members' } };
  return { ok: true, next: { state: 'complete' } };
}

// ── Evaluation attempts (EVAL-04) ────────────────────────────────────────────

const EVALUATION_STEPS: Readonly<Record<EvaluationStatus, readonly EvaluationStatus[]>> = {
  // A run that cannot be queued, or whose result arrives before it is marked running, leaves pending directly.
  pending: ['running', 'draft_ready', 'clarification_needed', 'failed'],
  running: ['draft_ready', 'clarification_needed', 'failed'],
  draft_ready: [],
  clarification_needed: [],
  failed: [],
};

/**
 * Start a new run. Allowed when none exists or the latest run has finished: after a failure,
 * a clarification request, or a draft the admin wants to evaluate again. A run in flight blocks it.
 */
export function startEvaluationAttempt(input: {
  latestAttemptNumber: number;
  latestStatus: EvaluationStatus | null;
}): TransitionResult<{ attemptNumber: number; status: 'pending' }> {
  if (input.latestStatus === 'pending' || input.latestStatus === 'running') return fail('invalid-status');
  return { ok: true, next: { attemptNumber: input.latestAttemptNumber + 1, status: 'pending' } };
}

/** One step forward in a run. Skipped or reversed steps are refused. */
export function advanceEvaluation(input: {
  from: EvaluationStatus;
  to: EvaluationStatus;
}): TransitionResult<{ status: EvaluationStatus }> {
  if (!EVALUATION_STEPS[input.from].includes(input.to)) return fail('invalid-status');
  return { ok: true, next: { status: input.to } };
}

/**
 * A run result may update the draft only when it comes from the latest attempt
 * and no version was sent yet. Later results are recorded but not shown as the draft.
 */
export function canApplyEvaluationResult(input: {
  runAttemptNumber: number;
  latestAttemptNumber: number;
  requestStatus: ProductRequestStatus;
}): { ok: true } | Rejected {
  if (input.runAttemptNumber !== input.latestAttemptNumber) return fail('stale-result');
  if (input.requestStatus !== 'submitted') return fail('stale-result');
  return { ok: true };
}
