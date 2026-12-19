import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProductRequestStatus } from '../../shared/types/productRequest';
import type { ProductProposalContent } from '../../shared/types/productRequestProposal';

/** One requester-visible request. Status and answers only. No owner or storage fields. */
export interface ProductRequestListItem {
  id: string;
  title: string;
  status: ProductRequestStatus;
  createdAt: string;
  submittedAt: string | null;
}

export interface ProductRequestAttachment {
  id: string;
  fileName: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

export interface SentProposalVersion {
  id: string;
  versionNumber: number;
  content: ProductProposalContent;
  sentAt: string;
}

export interface ProposalDecision {
  proposalVersionId: string;
  decision: 'accepted' | 'changes_requested' | 'declined';
  comment: string | null;
  decidedAt: string;
}

export interface ProductRequestMessage {
  id: string;
  kind: 'clarification_question' | 'clarification_reply' | 'decline_reason';
  body: string;
  createdAt: string;
}

export interface ProductRequestDetail {
  id: string;
  status: ProductRequestStatus;
  answers: Record<string, unknown>;
  submittedAt: string | null;
  attachments: ProductRequestAttachment[];
  /** Present once the request is submitted. Sent versions only; never the internal draft. */
  activeProposalVersionId?: string | null;
  versions?: SentProposalVersion[];
  decisions?: ProposalDecision[];
  messages?: ProductRequestMessage[];
  project?: { url: string } | null;
}

export interface RejectedUpload {
  fileName: string;
  reason: string;
}

export interface UploadResult {
  added: ProductRequestAttachment[];
  rejected: RejectedUpload[];
}

export class ProductRequestApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: { error?: string; errors?: Record<string, string> | string[]; code?: string; currentRevision?: number; names?: string[] },
  ) {
    super(body.error ?? `Request failed with status ${status}`);
    this.name = 'ProductRequestApiError';
  }
}

export async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'include', ...init });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as ProductRequestApiError['body'];
    throw new ProductRequestApiError(res.status, body);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const LIST_KEY = ['product-requests'] as const;

export function useProductRequestList() {
  return useQuery<ProductRequestListItem[]>({
    queryKey: LIST_KEY,
    queryFn: () => apiFetch('/api/product-requests'),
  });
}

export function useProductRequestDetail(id: string | null) {
  return useQuery<ProductRequestDetail>({
    queryKey: [...LIST_KEY, id],
    queryFn: () => apiFetch(`/api/product-requests/${id}`),
    enabled: id !== null,
  });
}

export function useCreateProductRequestDraft() {
  const qc = useQueryClient();
  return useMutation<{ id: string; status: ProductRequestStatus; answers: Record<string, unknown> }, Error, void>({
    mutationFn: () => apiFetch('/api/product-requests', { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: LIST_KEY }),
  });
}

export function useSaveProductRequestDraft(id: string) {
  const qc = useQueryClient();
  return useMutation<unknown, Error, Record<string, unknown>>({
    mutationFn: (answers) =>
      apiFetch(`/api/product-requests/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(answers),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [...LIST_KEY, id] }),
  });
}

export function useSubmitProductRequest(id: string) {
  const qc = useQueryClient();
  return useMutation<
    { id: string; status: ProductRequestStatus; duplicate: boolean },
    Error,
    { submissionIntentKey: string }
  >({
    mutationFn: ({ submissionIntentKey }) =>
      apiFetch(`/api/product-requests/${id}/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionIntentKey }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: LIST_KEY });
      void qc.invalidateQueries({ queryKey: [...LIST_KEY, id] });
    },
  });
}

export function useUploadProductRequestFiles(id: string) {
  const qc = useQueryClient();
  return useMutation<UploadResult, Error, File[]>({
    mutationFn: (files) => {
      const form = new FormData();
      for (const file of files) form.append('files', file);
      return apiFetch(`/api/product-requests/${id}/attachments`, { method: 'POST', body: form });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: [...LIST_KEY, id] }),
  });
}

export const postJson = <T>(url: string, body: unknown): Promise<T> =>
  apiFetch<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function useRequesterDecision<TInput>(id: string, path: string) {
  const qc = useQueryClient();
  return useMutation<unknown, Error, TInput>({
    mutationFn: (input) => postJson(`/api/product-requests/${id}/${path}`, input),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: LIST_KEY });
    },
  });
}

/** Accept the version the requester is looking at. A newer version returns 409. */
export function useAcceptProposal(id: string) {
  return useRequesterDecision<{ proposalVersionId: string }>(id, 'accept');
}

export function useRequestProposalChanges(id: string) {
  return useRequesterDecision<{ proposalVersionId: string; comment: string }>(id, 'request-changes');
}

export function useDeclineProposal(id: string) {
  return useRequesterDecision<{ proposalVersionId: string; comment?: string }>(id, 'decline');
}

export function useReplyToClarification(id: string) {
  return useRequesterDecision<{ body: string }>(id, 'clarification-reply');
}

export function useRemoveProductRequestAttachment(id: string) {
  const qc = useQueryClient();
  return useMutation<void, Error, string>({
    mutationFn: (attachmentId) =>
      apiFetch(`/api/product-requests/${id}/attachments/${attachmentId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [...LIST_KEY, id] }),
  });
}
