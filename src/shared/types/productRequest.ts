/**
 * Request a Product (V1) — shared status vocabulary.
 * Spec: design-docs/request-a-product.md (Status contract).
 */

export const PRODUCT_REQUEST_STATUSES = [
  'draft',
  'submitted',
  'awaiting_requester_review',
  'changes_requested',
  'accepted',
  'declined',
] as const;
export type ProductRequestStatus = (typeof PRODUCT_REQUEST_STATUSES)[number];

export const EVALUATION_STATUSES = [
  'pending',
  'running',
  'draft_ready',
  'clarification_needed',
  'failed',
] as const;
export type EvaluationStatus = (typeof EVALUATION_STATUSES)[number];

export const PROVISIONING_STATES = [
  'creating_project',
  'adding_members',
  'complete',
  'failed',
  'creation_unknown',
] as const;
export type ProvisioningState = (typeof PROVISIONING_STATES)[number];

export const PRODUCT_REQUEST_AUDIENCES = ['internal', 'external', 'mixed'] as const;
export type ProductRequestAudience = (typeof PRODUCT_REQUEST_AUDIENCES)[number];

/** Must match .cursor/skills/product-intake-evaluation/SKILL.md. */
export const PRODUCT_REQUEST_DATA_SENSITIVITIES = [
  'none',
  'internal-only',
  'employee-pii',
  'candidate-pii',
  'client-customer-pii',
  'regulated',
] as const;
export type ProductRequestDataSensitivity = (typeof PRODUCT_REQUEST_DATA_SENSITIVITIES)[number];

export const PRODUCT_REQUEST_TYPES = [
  'new-app',
  'change-existing',
  'internal-tool',
  'integration',
  'reporting',
  'other',
] as const;
export type ProductRequestType = (typeof PRODUCT_REQUEST_TYPES)[number];

export const PRODUCT_REQUEST_AI_PREFERENCES = ['yes', 'no', 'not-sure'] as const;
export type ProductRequestAiPreference = (typeof PRODUCT_REQUEST_AI_PREFERENCES)[number];
export const PRODUCT_REQUEST_AI_PREFERENCE_LABELS: Record<ProductRequestAiPreference, string> = {
  yes: 'Yes',
  no: 'No',
  'not-sure': 'Not sure',
};

/** Questionnaire answers after validation. Optional text is undefined when left empty. */
export interface ProductRequestQuestionnaire {
  title: string;
  requesterName: string;
  department: string;
  request: string;
  problem: string;
  audience: ProductRequestAudience;
  dataSensitivity: ProductRequestDataSensitivity;
  existingSolution: string;
  aiPreference?: ProductRequestAiPreference;
  advantage?: string;
  constraints?: string;
  budget?: string;
  targetDate?: string;
  requestType?: ProductRequestType;
  existingSystemStack?: string;
}

export type ProjectDecision = 'new-project' | 'no-new-project';

export type MembershipState = 'confirmed' | 'pending' | 'failed';

/** Why a transition was refused. The API maps these to HTTP conflicts or validation errors. */
export type TransitionRejection =
  | 'invalid-status'
  | 'stale-version'
  | 'comment-required'
  | 'reason-required'
  | 'provisioning-started'
  | 'not-eligible'
  | 'already-started'
  | 'reconcile-required'
  | 'no-members'
  | 'stale-result';

export type TransitionResult<TNext> = { ok: true; next: TNext } | { ok: false; reason: TransitionRejection };
