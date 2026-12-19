import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProductRequestStatus } from '../../shared/types/productRequest';
import type { ProductProposalContent } from '../../shared/types/productRequestProposal';
import type { FileContextLabel, IntakeEvaluation } from '../../shared/types/productRequestEvaluation';
import { apiFetch, postJson } from './useProductRequests';

const BASE = '/api/product-requests/admin';
const ADMIN_KEY = ['product-requests-admin'] as const;
const POLL_MS = 3000;

export interface QueueItem {
  id: string;
  title: string;
  requesterName: string;
  department: string;
  status: ProductRequestStatus;
  submittedAt: string | null;
  updatedAt: string;
  evaluationStatus: string | null;
}

export interface EvaluationRunView {
  id: string;
  attemptNumber: number;
  status: 'pending' | 'running' | 'draft_ready' | 'clarification_needed' | 'failed';
  bedrockModelId: string | null;
  errorCategory: string | null;
  failureDetail: string | null;
  allowFileText: boolean;
  retryProposalFrom?: string;
  fileContext: FileContextLabel[];
  result: {
    evaluation?: IntakeEvaluation;
    proposal?: ProductProposalContent;
    questions?: string[];
    draftApplied?: boolean;
    notAppliedReason?: string | null;
  } | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SuggestionView {
  id: string;
  instruction: string;
  baseRevision: number;
  status: 'pending' | 'ready' | 'failed' | 'applied' | 'discarded' | 'stale';
  content: ProductProposalContent | null;
  failureDetail: string | null;
  createdAt: string;
}

export interface MembershipView {
  email: string;
  displayName: string;
  roles: string[];
  state: 'pending' | 'confirmed' | 'failed';
  error?: string;
}

export interface ProvisioningView {
  id: string;
  proposalVersionId: string;
  status: 'creating_project' | 'creation_unknown' | 'adding_members' | 'complete' | 'failed';
  projectName: string | null;
  organization: string | null;
  adoProjectUrl: string | null;
  membership: MembershipView[];
  lastErrorCategory: string | null;
  updatedAt: string;
}

export interface ScreenshotView {
  id: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  description: string;
  createdAt: string;
}

type PlanningRates = import('../../shared/utils/deliveryPlan').PlanningRates;

export interface AdminRequestView {
  id: string;
  title: string;
  requesterOid: string;
  requesterName: string;
  department: string;
  status: ProductRequestStatus;
  answers: Record<string, unknown>;
  submittedAt: string | null;
  activeProposalVersionId: string | null;
  attachments: Array<{ id: string; fileName: string; contentType: string; byteSize: number; createdAt: string }>;
  /** Admin-only screenshots for Ask Apex. The description is model text, not requester input. */
  screenshots: ScreenshotView[];
  fileTextApproved?: boolean;
  /** Readiness for the current attachments, not the file context of a past evaluation. */
  fileReview?: FileContextLabel[];
  evaluationRuns: EvaluationRunView[];
  draft: { revision: number; content: ProductProposalContent; fromAi: boolean; updatedAt: string; planningRates?: PlanningRates } | null;
  revisions?: { revision: number; updatedAt: string; previous: ProductProposalContent | null }[];
  suggestions: SuggestionView[];
  versions: Array<{ id: string; versionNumber: number; content: ProductProposalContent; sentBy: string; sentAt: string }>;
  decisions: Array<{ id: string; proposalVersionId: string; decision: 'accepted' | 'changes_requested' | 'declined'; comment: string | null; decidedBy: string; decidedAt: string }>;
  messages: Array<{ id: string; kind: string; body: string; authorOid: string; createdAt: string }>;
  provisioning: ProvisioningView | null;
}

export interface ResolvedMemberView {
  status: 'resolved' | 'unresolved';
  email: string | null;
  displayName: string;
  roles: string[];
  reason?: 'no-email' | 'not-in-organization';
}

export interface ProvisioningPreview {
  ok: true;
  proposalVersionId: string;
  organization: string;
  projectName: string;
  visibility: 'private';
  members: ResolvedMemberView[];
}

/** Work that finishes in the background; the detail view polls until it settles. */
export function hasWorkInFlight(view: AdminRequestView | undefined): boolean {
  if (!view) return false;
  const latestRun = view.evaluationRuns[0];
  if (latestRun && (latestRun.status === 'pending' || latestRun.status === 'running')) return true;
  if (view.suggestions.some((s) => s.status === 'pending')) return true;
  const provisioning = view.provisioning?.status;
  return provisioning === 'creating_project' || provisioning === 'adding_members';
}

export function useProductRequestQueue() {
  return useQuery<QueueItem[]>({
    queryKey: [...ADMIN_KEY, 'queue'],
    queryFn: () => apiFetch(`${BASE}/queue`),
  });
}

export function useAdminProductRequest(id: string) {
  return useQuery<AdminRequestView>({
    queryKey: [...ADMIN_KEY, id],
    queryFn: () => apiFetch(`${BASE}/${id}`),
    refetchInterval: (query) => (hasWorkInFlight(query.state.data) ? POLL_MS : false),
  });
}

function useAdminCommand<TInput, TResult = unknown>(id: string, run: (input: TInput) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation<TResult, Error, TInput>({
    mutationFn: run,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: [...ADMIN_KEY, 'queue'] });
      // Keep the action pending until the next action can use the new draft revision.
      return qc.invalidateQueries({ queryKey: [...ADMIN_KEY, id] });
    },
  });
}

export interface EvaluationOptions {
  allowFileText: boolean;
  replaceLegacy?: boolean;
  retryProposalFrom?: string;
}

export function useRunEvaluation(id: string) {
  return useAdminCommand<EvaluationOptions>(id, (input) => postJson(`${BASE}/${id}/evaluation`, input));
}

export function useAskClarification(id: string) {
  return useAdminCommand<{ question: string }>(id, (input) => postJson(`${BASE}/${id}/clarification`, input));
}

/** Adds one PNG or JPEG screenshot for Ask Apex. The server reads it and saves the description. */
export function useAddScreenshot(id: string) {
  return useAdminCommand<File, { screenshot: ScreenshotView }>(id, (file) => {
    const form = new FormData();
    form.append('file', file);
    return apiFetch(`${BASE}/${id}/screenshots`, { method: 'POST', body: form });
  });
}

export function useSaveProposalDraft(id: string) {
  return useAdminCommand<{ baseRevision: number } & (
    { content: ProductProposalContent; planningRates?: PlanningRates } | { restoreRevision: number }
  ), { ok: true; revision: number }>(id, (input) =>
    apiFetch(`${BASE}/${id}/draft`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }));
}

/** Open or resume the admin's thread. Only the harness handles chat commands and history. */
export function useProposalThread(data: AdminRequestView, enabled: boolean) {
  return useQuery<{ threadId: string; model: string | null }>({
    queryKey: ['product-intake-thread', data.id, data.evaluationRuns[0]?.id, !!data.fileTextApproved],
    queryFn: () => postJson(`${BASE}/${data.id}/assistant-thread`, {}),
    enabled,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
}

export function useApplySuggestion(id: string) {
  return useAdminCommand<string>(id, (suggestionId) => postJson(`${BASE}/${id}/suggestions/${suggestionId}/apply`, {}));
}

export function useDiscardSuggestion(id: string) {
  return useAdminCommand<string>(id, (suggestionId) => postJson(`${BASE}/${id}/suggestions/${suggestionId}/discard`, {}));
}

export function useSendProposal(id: string) {
  return useAdminCommand<{ draftRevision: number; evaluationId: string | null; content?: ProductProposalContent }>(
    id, (input) => postJson(`${BASE}/${id}/send`, input),
  );
}

export function useDeclineRequest(id: string) {
  return useAdminCommand<{ reason: string }>(id, (input) => postJson(`${BASE}/${id}/decline`, input));
}

export function useProvisioningPreview(id: string, enabled: boolean) {
  return useQuery<ProvisioningPreview>({
    queryKey: [...ADMIN_KEY, id, 'provisioning-preview'],
    queryFn: () => apiFetch(`${BASE}/${id}/provisioning/preview`),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

export function useStartProvisioning(id: string) {
  return useAdminCommand<{ proposalVersionId: string; projectName: string }>(id, (input) => postJson(`${BASE}/${id}/provisioning`, input));
}

export function useRetryProvisioning(id: string) {
  return useAdminCommand<{ projectName?: string }>(id, (input) => postJson(`${BASE}/${id}/provisioning/retry`, input));
}

export function useReconcileProvisioning(id: string) {
  return useAdminCommand<void>(id, () => postJson(`${BASE}/${id}/provisioning/reconcile`, {}));
}
