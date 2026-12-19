import type { ProductRequestStatus } from '../../../shared/types/productRequest';

export const STATUS_LABELS: Record<ProductRequestStatus, string> = {
  draft: 'Draft',
  submitted: 'Submitted',
  awaiting_requester_review: 'Waiting for your review',
  changes_requested: 'Changes requested',
  accepted: 'Accepted',
  declined: 'Declined',
};

/** The same statuses from the Platform Admin side. */
export const ADMIN_STATUS_LABELS: Record<ProductRequestStatus, string> = {
  ...STATUS_LABELS,
  awaiting_requester_review: 'Waiting for requester',
};

export const EVALUATION_STATUS_LABELS: Record<string, string> = {
  awaiting_ai_review: 'Awaiting AI review',
  pending: 'Queued',
  running: 'Running',
  assessment_ready: 'Assessment ready · No new draft',
  draft_ready: 'Draft ready',
  clarification_needed: 'Ready for discovery',
  failed: 'Failed',
};

export const DATA_SENSITIVITY_LABELS: Record<string, string> = {
  none: 'None',
  'internal-only': 'Internal data only',
  'employee-pii': 'Employee personal data',
  'candidate-pii': 'Candidate personal data',
  'client-customer-pii': 'Client or customer personal data',
  regulated: 'Regulated data',
};

export const REQUEST_TYPE_LABELS: Record<string, string> = {
  'new-app': 'New application',
  'change-existing': 'Change to an existing system',
  'internal-tool': 'Internal tool',
  integration: 'Integration',
  reporting: 'Reporting',
  other: 'Other',
};

export const AUDIENCE_LABELS: Record<string, string> = {
  internal: 'Internal staff',
  external: 'External users',
  mixed: 'Internal and external users',
};

export function submittedReviewText(regulated: boolean, hasAttachments: boolean): string {
  if (regulated) return 'The Apex team reviews regulated requests and attachments by hand, without AI.';
  if (hasAttachments) return 'A Platform Admin reviews your attachments before deciding whether to include readable text in an AI evaluation.';
  return 'The Apex team is reviewing your request.';
}

export const formatDate = (value: string | null | undefined): string =>
  value ? new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
