import React, { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ACCEPTANCE_DISCLAIMER } from '../../../shared/types/productRequestProposal';
import {
  ProductRequestApiError,
  useAcceptProposal,
  useDeclineProposal,
  useProductRequestDetail,
  useReplyToClarification,
  useRequestProposalChanges,
  type ProductRequestDetail,
} from '../../hooks/useProductRequests';
import { ProposalView } from './ProposalView';
import { STATUS_LABELS, formatDate, submittedReviewText } from './labels';
import styles from './RequestAProduct.module.css';

const MAX_TEXT = 4000;
const comment = z.string().trim().max(MAX_TEXT, `Use ${MAX_TEXT} characters or fewer.`);
const commentSchema = z.object({ text: comment.min(1, 'Enter a comment.') });
const optionalCommentSchema = z.object({ text: comment });
type CommentValues = z.infer<typeof commentSchema>;

function errorText(error: unknown): string {
  if (error instanceof ProductRequestApiError && error.body.error) return error.body.error;
  return 'The action did not complete. Try again.';
}

/** The last clarification question still waiting for a reply. */
function openQuestion(detail: ProductRequestDetail) {
  const thread = (detail.messages ?? []).filter((m) => m.kind === 'clarification_question' || m.kind === 'clarification_reply');
  const last = thread[thread.length - 1];
  return detail.status === 'submitted' && last?.kind === 'clarification_question' ? last : null;
}

const TextForm: React.FC<{
  label: string;
  submitLabel: string;
  pending: boolean;
  testId: string;
  'data-testid'?: string;
  optional?: boolean;
  onCancel?: () => void;
  /** Resolves true when the text was accepted; the field clears only then. */
  onSubmit: (text: string) => Promise<boolean>;
}> = ({ label, submitLabel, pending, testId, 'data-testid': dataTestId, optional, onCancel, onSubmit }) => {
  const { register, handleSubmit, reset, formState: { errors, isSubmitting } } = useForm<CommentValues>({
    resolver: zodResolver(optional ? optionalCommentSchema : commentSchema),
    defaultValues: { text: '' },
  });
  const resolvedTestId = dataTestId ?? testId;
  const fieldId = `${resolvedTestId}-text`;
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={handleSubmit(async ({ text }) => {
        if (await onSubmit(text)) reset();
      })}
      data-testid={resolvedTestId}
    >
      <div className={styles.field}>
        <label htmlFor={fieldId}>{label}</label>
        <textarea id={fieldId} rows={3} readOnly={pending || isSubmitting} aria-invalid={Boolean(errors.text)} data-testid={`${resolvedTestId}-textarea`} {...register('text')} />
        {errors.text && <p role="alert" className={styles.error}>{errors.text.message}</p>}
      </div>
      <div className={styles.actions}>
        {onCancel && <button type="button" className={styles.ghostButton} disabled={pending || isSubmitting} onClick={onCancel} data-testid={`${resolvedTestId}-cancel`}>Cancel</button>}
        <button type="submit" className={styles.primaryButton} disabled={pending || isSubmitting} data-testid={`${resolvedTestId}-submit`}>{submitLabel}</button>
      </div>
    </form>
  );
};

/** What the requester sees after submitting: sent versions only, never the internal draft (REV-03). */
export const RequestStatusView: React.FC<{ requestId: string; onBack: () => void }> = ({ requestId, onBack }) => {
  const [reviewForm, setReviewForm] = useState<{ versionId: string; kind: 'changes' | 'decline' } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);
  const detail = useProductRequestDetail(requestId);
  const accept = useAcceptProposal(requestId);
  const decline = useDeclineProposal(requestId);
  const requestChanges = useRequestProposalChanges(requestId);
  const reply = useReplyToClarification(requestId);

  if (detail.isPending) return <p role="status" className={styles.hint}>Loading…</p>;
  if (detail.isError || !detail.data) {
    return (
      <section className={styles.panel}>
        <p role="alert" className={styles.error}>This request could not be loaded.</p>
        <button type="button" className={styles.ghostButton} onClick={onBack} data-testid="request-status-error-back-btn">Back to my requests</button>
      </section>
    );
  }

  const data = detail.data;
  const title = typeof data.answers.title === 'string' && data.answers.title ? data.answers.title : 'Untitled request';
  const versions = data.versions ?? [];
  const active = versions.find((v) => v.id === data.activeProposalVersionId) ?? null;
  const olderVersions = versions.filter((v) => v.id !== active?.id);
  const question = openQuestion(data);
  const declineReasons = (data.messages ?? []).filter((m) => m.kind === 'decline_reason');
  const declineReason = data.status === 'declined' ? declineReasons[declineReasons.length - 1] : undefined;
  const acceptedDecision = active ? (data.decisions ?? []).find((d) => d.proposalVersionId === active.id && d.decision === 'accepted') : undefined;
  const declinedDecision = active ? data.decisions?.find((d) => d.proposalVersionId === active.id && d.decision === 'declined') : undefined;
  const form = reviewForm && reviewForm.versionId === active?.id ? reviewForm.kind : null;
  const busy = submitting || accept.isPending || requestChanges.isPending || decline.isPending;

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setSubmitting(true);
    setActionError(null);
    try {
      await action();
      setReviewForm(null);
      return true;
    } catch (error) {
      if (error instanceof ProductRequestApiError && error.status === 409) setReviewForm(null);
      setActionError(errorText(error));
      return false;
    } finally {
      // Keep all decisions disabled until the refreshed status or version is available.
      await detail.refetch({ cancelRefetch: false });
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  return (
    <section className={styles.panel} aria-labelledby="request-status-heading" data-testid="request-status-view">
      <div className={styles.rowBetween}>
        <h2 id="request-status-heading" className={styles.heading}>{title}</h2>
        <span className={styles.statusBadge} data-testid="request-status">{STATUS_LABELS[data.status]}</span>
      </div>
      <p className={styles.hint}>Submitted {formatDate(data.submittedAt)}</p>

      {actionError && <p role="alert" className={styles.error} data-testid="request-action-error">{actionError}</p>}

      {data.status === 'submitted' && !question && (
        <p className={styles.notice}>
          {submittedReviewText(data.answers.dataSensitivity === 'regulated', data.attachments.length > 0)}{' '}
          You will get a notification when the team needs more information or has a proposal ready.
        </p>
      )}

      {question && (
        <div className={styles.notice} data-testid="clarification-question">
          <p><strong>The Apex team asked:</strong> {question.body}</p>
          <TextForm
            label="Your answer"
            submitLabel="Send answer"
            pending={submitting || reply.isPending}
            testId="clarification-reply-form"
            data-testid="clarification-reply-form"
            onSubmit={(text) => run(() => reply.mutateAsync({ body: text }))}
          />
        </div>
      )}

      {declineReason && (
        <div className={styles.notice} data-testid="decline-reason">
          <p><strong>The Apex team declined this request.</strong></p>
          <p>{declineReason.body}</p>
        </div>
      )}

      {data.status === 'declined' && active && declinedDecision && (
        <div className={styles.notice} data-testid="proposal-declined">
          <p>You declined version {active.versionNumber} on {formatDate(declinedDecision.decidedAt)}. This request is closed.</p>
          {declinedDecision.comment && <p>Your comment: {declinedDecision.comment}</p>}
        </div>
      )}

      {active && (
        <>
          <h3 className={styles.heading}>Proposal version {active.versionNumber}</h3>
          <p className={styles.hint}>Sent {formatDate(active.sentAt)}</p>
          <ProposalView proposal={active.content} />

          {data.status === 'awaiting_requester_review' && (
            <div className={styles.decisionBox} data-testid="proposal-decision">
              <p className={styles.hint} data-testid="acceptance-disclaimer">{ACCEPTANCE_DISCLAIMER}</p>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={busy}
                  onClick={() => setReviewForm(form === 'decline' ? null : { kind: 'decline', versionId: active.id })}
                  aria-expanded={form === 'decline'}
                  data-testid="decline-proposal"
                >
                  Decline
                </button>
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={busy}
                  onClick={() => setReviewForm(form === 'changes' ? null : { kind: 'changes', versionId: active.id })}
                  aria-expanded={form === 'changes'}
                  data-testid="request-changes-toggle"
                >
                  Ask for changes
                </button>
                <button
                  type="button"
                  className={styles.primaryButton}
                  disabled={busy || form === 'decline'}
                  onClick={() => void run(() => accept.mutateAsync({ proposalVersionId: active.id }))}
                  data-testid="accept-proposal"
                >
                  Accept proposal
                </button>
              </div>
              {form === 'decline' && (
                <div className={styles.notice}>
                  <p>Decline version {active.versionNumber}? This closes the request. You cannot undo this decision.</p>
                  <TextForm
                    label="Comment for the Apex team (optional)"
                    submitLabel="Confirm decline"
                    pending={busy}
                    testId="decline-proposal-form"
                    data-testid="decline-proposal-form"
                    optional
                    onCancel={() => setReviewForm(null)}
                    onSubmit={(text) => run(() => decline.mutateAsync({ proposalVersionId: active.id, comment: text || undefined }))}
                  />
                </div>
              )}
              {form === 'changes' && (
                <TextForm
                  label="What should change?"
                  submitLabel="Send change request"
                  pending={busy}
                  testId="request-changes-form"
                  data-testid="request-changes-form"
                  onSubmit={(text) => run(() => requestChanges.mutateAsync({ proposalVersionId: active.id, comment: text }))}
                />
              )}
            </div>
          )}

          {data.status === 'changes_requested' && (
            <p className={styles.notice}>You asked for changes. The Apex team will send a new version.</p>
          )}

          {data.status === 'accepted' && (
            <div className={styles.notice} data-testid="proposal-accepted">
              <p>You accepted version {active.versionNumber} on {formatDate(acceptedDecision?.decidedAt)}.</p>
              {data.project ? (
                <p>
                  Your Azure DevOps project is ready:{' '}
                  <a href={data.project.url} target="_blank" rel="noreferrer" data-testid="ado-project-link">Open the project</a>
                </p>
              ) : null}
            </div>
          )}
        </>
      )}

      {olderVersions.length > 0 && (
        <details className={styles.history}>
          <summary>Earlier versions ({olderVersions.length})</summary>
          {olderVersions.map((version) => (
            <div key={version.id} className={styles.historyItem}>
              <h4 className={styles.subheading}>Version {version.versionNumber}, sent {formatDate(version.sentAt)}</h4>
              <ProposalView proposal={version.content} data-testid={`proposal-version-${version.versionNumber}`} />
            </div>
          ))}
        </details>
      )}

      <div className={styles.actions}>
        <button type="button" className={styles.ghostButton} onClick={onBack} data-testid="back-to-my-requests">Back to my requests</button>
      </div>
    </section>
  );
};
