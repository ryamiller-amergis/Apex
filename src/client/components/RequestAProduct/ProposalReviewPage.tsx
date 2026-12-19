import React, { useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  PRODUCT_REQUEST_AI_PREFERENCES,
  PRODUCT_REQUEST_AI_PREFERENCE_LABELS,
  type ProductRequestStatus,
} from '../../../shared/types/productRequest';
import { ACCEPTANCE_DISCLAIMER, type ProductProposalContent } from '../../../shared/types/productRequestProposal';
import { FILE_OMISSION_TEXT } from '../../../shared/types/productRequestEvaluation';
import { emptyProposal, validateProposal } from '../../../shared/utils/productRequestProposal';
import { postJson, ProductRequestApiError } from '../../hooks/useProductRequests';
import type { Scenario } from './DecisionStudio';
import {
  useAdminProductRequest,
  useAskClarification,
  useDeclineRequest,
  useReconcileProvisioning,
  useRetryProvisioning,
  useRunEvaluation,
  useSaveProposalDraft,
  useSendProposal,
  type AdminRequestView,
  type EvaluationOptions,
} from '../../hooks/useProductRequestAdmin';
import { EvaluationRun, evaluationIssue, evaluationQuestions } from './EvaluationRun';
import { DecisionCanvas } from './DecisionCanvas';
import { DiscoveryBrief } from './DiscoveryBrief';
import { ProposalEditPanel } from './ProposalEditPanel';
import { ProposalView } from './ProposalView';
import { requesterProposal } from '../../../shared/utils/deliveryPlan';
import { ProposalWorkspace, ReviewFrame } from './ProposalWorkspace';
import sheet from './ProposalWorkspace.module.css';
import { ProvisionProjectDialog } from './ProvisionProjectDialog';
import { ProvisionStatus } from './ProvisionStatus';
import {
  ADMIN_STATUS_LABELS,
  AUDIENCE_LABELS,
  DATA_SENSITIVITY_LABELS,
  EVALUATION_STATUS_LABELS,
  REQUEST_TYPE_LABELS,
  formatDate,
} from './labels';
import styles from './RequestAProduct.module.css';

const DRAFT_EDITABLE: readonly ProductRequestStatus[] = [
  'submitted',
  'awaiting_requester_review',
  'changes_requested',
  'accepted',
];
const DECLINABLE: readonly ProductRequestStatus[] = ['submitted', 'awaiting_requester_review', 'changes_requested'];

const ANSWER_LABELS: Array<[string, string]> = [
  ['request', 'What they want to build'],
  ['problem', 'Problem'],
  ['existingSolution', 'What they use today'],
  ['audience', 'Who will use it'],
  ['dataSensitivity', 'Data sensitivity'],
  ['aiPreference', 'AI features in the proposed product'],
  ['requestType', 'Request type'],
  ['advantage', 'Advantage'],
  ['constraints', 'Constraints'],
  ['budget', 'Budget'],
  ['targetDate', 'Target date'],
  ['existingSystemStack', 'Existing stack'],
];

const ANSWER_OPTIONS: Record<string, Record<string, string>> = {
  dataSensitivity: DATA_SENSITIVITY_LABELS,
  audience: AUDIENCE_LABELS,
  requestType: REQUEST_TYPE_LABELS,
};

const FILE_READINESS_TEXT = {
  ...FILE_OMISSION_TEXT,
  'file-text-not-approved': 'File text needs admin approval.',
  'context-limit': 'This file does not fit within the AI text limit.',
};

const MAX_TEXT = 4000;
const REASON_PROMPT = '[Add the reason for this decision]';
const textSchema = z.object({
  text: z.string().trim().min(1, 'Enter some text.').max(MAX_TEXT, `Use ${MAX_TEXT} characters or fewer.`)
    .refine((text) => !text.includes(REASON_PROMPT), 'Replace the prompt with the reason for declining.'),
});
type TextValues = z.infer<typeof textSchema>;

function errorText(error: unknown): string {
  if (error instanceof ProductRequestApiError) {
    const details = Array.isArray(error.body.errors) ? ` ${error.body.errors.join('. ')}` : '';
    return `${error.body.error ?? 'The action did not complete.'}${details}`;
  }
  return 'The action did not complete. Try again.';
}

const InlineTextForm: React.FC<{
  id: string;
  label: string;
  submitLabel: string;
  pending: boolean;
  questions?: string[];
  initialText?: string;
  'data-testid'?: string;
  onCancel: () => void;
  onSubmit: (text: string) => Promise<boolean>;
}> = ({ id, label, submitLabel, pending, questions, initialText, 'data-testid': testId, onSubmit, onCancel }) => {
  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    setFocus,
    reset,
    formState: { errors },
  } = useForm<TextValues>({
    resolver: zodResolver(textSchema),
    defaultValues: { text: initialText ?? '' },
  });
  const addQuestion = (question: string) => {
    const current = getValues('text').trimEnd();
    if (current.split('\n').includes(question)) return setFocus('text');
    setValue('text', current ? `${current}\n${question}` : question, {
      shouldDirty: true,
      shouldValidate: true,
    });
    setFocus('text');
  };
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={handleSubmit(async ({ text }) => {
        if (await onSubmit(text)) reset();
      })}
      data-testid={testId ?? id}
    >
      {questions && questions.length > 0 && (
        <div>
          <h3 className={styles.subheading}>Suggested questions</h3>
          <p className={styles.hint}>Add questions to your message. You can edit them before sending.</p>
          <ul className={styles.questionList}>
            {questions.map((question, index) => (
              <li key={question}>
                <span>{question}</span>
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={pending}
                  data-testid={`${id}-use-question-${index}`}
                  onClick={() => addQuestion(question)}
                >
                  Use question
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className={styles.field}>
        <label htmlFor={`${id}-text`}>{label}</label>
        <textarea
          id={`${id}-text`}
          rows={4}
          aria-invalid={Boolean(errors.text)}
          data-testid={`${id}-textarea`}
          {...register('text')}
        />
        {errors.text && (
          <p role="alert" className={styles.error}>
            {errors.text.message}
          </p>
        )}
      </div>
      <div className={styles.actions}>
        <button
          type="submit"
          className={styles.primaryButton}
          disabled={pending}
          data-testid={`${id}-submit`}
        >
          {submitLabel}
        </button>
        <button
          type="button"
          className={styles.ghostButton}
          disabled={pending}
          onClick={onCancel}
          data-testid={`${id}-cancel`}
        >
          Cancel
        </button>
      </div>
    </form>
  );
};

interface EvaluationControlsProps {
  data: AdminRequestView;
  aiBlocked: boolean;
  pending: boolean;
  onEvaluate: (options: EvaluationOptions) => void;
  onReviewDraft: () => void;
}

const EvaluationControls: React.FC<EvaluationControlsProps> = ({
  data,
  aiBlocked,
  pending,
  onEvaluate,
  onReviewDraft,
}) => {
  const latest = data.evaluationRuns[0];
  const inFlight = latest?.status === 'pending' || latest?.status === 'running';
  const canEvaluate = !aiBlocked && data.status === 'submitted';
  const assessmentSaved = Boolean(latest?.result?.evaluation?.assessment);
  const canRetryProposal =
    canEvaluate &&
    latest?.status === 'failed' &&
    assessmentSaved &&
    latest.errorCategory !== 'request-changed' &&
    (!latest.allowFileText || data.fileTextApproved);
  const replaceLegacy = canEvaluate && inFlight && latest.bedrockModelId === null;
  const disabled = pending || (inFlight && !replaceLegacy);
  const hasFiles = data.attachments.length > 0;
  const files = data.attachments.map((file) => ({
    file,
    review: data.fileReview?.find((label) => label.attachmentId === file.id),
  }));
  const readyCount = files.filter(({ review }) => review?.status === 'included').length;
  const evaluate = (allowFileText: boolean) =>
    onEvaluate({
      allowFileText,
      ...(replaceLegacy ? { replaceLegacy: true } : {}),
    });
  const attachmentAction = !data.fileTextApproved
    ? 'Approve and evaluate with attachments'
    : latest?.status === 'failed'
      ? 'Re-evaluate with approved attachments'
      : 'Evaluate with approved attachments';
  const formAction = replaceLegacy ? 'Run with Bedrock' : latest ? 'Run evaluation again' : 'Run evaluation';

  return (
    <>
      {aiBlocked ? (
        <p className={styles.notice} data-testid="evaluation-run-error">
          AI is not allowed for this request. Review it by hand.
        </p>
      ) : latest?.status === 'failed' ? (
        <div role="status" className={styles.notice} data-testid="evaluation-run-error">
          <strong>{assessmentSaved ? 'Assessment saved. No new draft.' : 'Evaluation incomplete'}</strong>
          <p>
            {evaluationIssue(latest)}{' '}
            {data.draft ? 'Your current draft is unchanged.' : 'Your request and any attachments are saved.'}
          </p>
          {canRetryProposal ? (
            <button
              type="button"
              className={styles.primaryButton}
              disabled={pending}
              data-testid="retry-proposal-only-btn"
              onClick={() =>
                onEvaluate({
                  allowFileText: latest.allowFileText,
                  retryProposalFrom: latest.id,
                })
              }
            >
              Retry proposal only
            </button>
          ) : (
            canEvaluate &&
            latest.errorCategory === 'invalid-output' && (
              <p>
                {data.fileTextApproved
                  ? 'Run the evaluation again with the approved attachments. No upload is needed.'
                  : 'Run the evaluation again or write the draft below.'}
              </p>
            )
          )}
        </div>
      ) : inFlight ? (
        <div role="status" className={styles.notice}>
          {replaceLegacy
            ? 'This evaluation uses the previous document worker. You can replace it with a Bedrock evaluation.'
            : assessmentSaved
              ? 'Apex is preparing the proposal. The canvas will open when it is ready.'
              : latest.status === 'pending'
                ? 'The evaluation is queued. This page updates when it finishes.'
                : 'The evaluation is running. This page updates when it finishes.'}
        </div>
      ) : latest?.result?.notAppliedReason === 'manual-draft' && data.draft && canEvaluate ? (
        <div role="status" className={`${styles.notice} ${styles.rowBetween}`}>
          <strong>Apex kept your edits. The AI proposal is in the full evaluation.</strong>
          <a
            className={styles.backLink}
            href="#draft-heading"
            onClick={onReviewDraft}
            data-testid="review-current-draft-link"
          >
            Review current draft
          </a>
        </div>
      ) : !latest && canEvaluate && hasFiles ? (
        <p className={styles.notice} role="status">
          <strong>{EVALUATION_STATUS_LABELS.awaiting_ai_review}</strong> · No evaluation has started. Review the
          attachments and choose what AI can use.
        </p>
      ) : (
        !latest && <p className={styles.hint}>No evaluation has run yet.</p>
      )}
      {(hasFiles || canEvaluate) && (
        <details
          className={styles.reviewTools}
          open={!assessmentSaved || latest.status === 'failed' || (hasFiles && !data.fileTextApproved)}
        >
          <summary>
            {hasFiles
              ? `Attachments (${files.length})${canEvaluate ? ' and evaluation controls' : ''}`
              : 'Evaluation controls'}
          </summary>
          {hasFiles && (
            <div className={styles.attachmentReview}>
              <div className={styles.rowBetween}>
                <h3>Attachments</h3>
                {!aiBlocked && (
                  <strong>
                    {readyCount} of {files.length} ready for AI
                  </strong>
                )}
              </div>
              <ul className={styles.fileList} data-testid="review-attachments">
                {files.map(({ file, review }) => (
                  <li key={file.id} className={styles.fileItem}>
                    <div>
                      <a
                        href={`/api/product-requests/admin/${data.id}/attachments/${file.id}`}
                        download
                        data-testid={`review-attachment-download-${file.id}`}
                      >
                        {file.fileName}
                      </a>{' '}
                      <span className={styles.hint}>{Math.ceil(file.byteSize / 1024)} KB</span>
                    </div>
                    {aiBlocked ? (
                      <span className={styles.hint}>Manual review only</span>
                    ) : review?.status === 'included' ? (
                      <span className={styles.readyLabel}>
                        Ready for AI
                        {review.truncated && ' · Text will be shortened to fit'}
                      </span>
                    ) : (
                      <span className={styles.hint}>
                        {review ? FILE_READINESS_TEXT[review.reason] : 'File readiness unavailable.'}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
              {canEvaluate && (
                <p className={styles.hint}>
                  {readyCount === 0
                    ? 'No attachment text is ready for AI. You can evaluate the request without attachments.'
                    : 'Approval lets AI use readable text from these unchanged attachments for evaluation, reruns and AI edits, and for private questions.'}{' '}
                  {files.some(({ file }) => /\.xlsx$/i.test(file.fileName)) &&
                    'Excel includes visible worksheet values. Verify dates and cached formula results. '}
                  Choose “Evaluate without attachments” to withdraw approval for future use.
                </p>
              )}
            </div>
          )}
          {canEvaluate && (
            <div className={styles.actions}>
              {hasFiles && (
                <button
                  type="button"
                  className={styles.ghostButton}
                  disabled={disabled}
                  onClick={() => evaluate(false)}
                  data-testid="run-without-attachments"
                >
                  Evaluate without attachments
                </button>
              )}
              <button
                type="button"
                className={canRetryProposal ? styles.ghostButton : styles.primaryButton}
                disabled={disabled || (hasFiles && readyCount === 0)}
                onClick={() => evaluate(hasFiles)}
                data-testid="run-evaluation"
              >
                {hasFiles ? attachmentAction : formAction}
              </button>
            </div>
          )}
        </details>
      )}
    </>
  );
};

/** Platform Admin review of one request: evaluation, draft, AI edits, send, decline, and project. */
export const ProposalReviewPage: React.FC<{
  requestId: string;
  onBack: () => void;
}> = ({ requestId, onBack }) => {
  const detail = useAdminProductRequest(requestId);
  const runEvaluation = useRunEvaluation(requestId);
  const askClarification = useAskClarification(requestId);
  const saveDraft = useSaveProposalDraft(requestId);
  const send = useSendProposal(requestId);
  const decline = useDeclineRequest(requestId);
  const retryProvisioning = useRetryProvisioning(requestId);
  const reconcileProvisioning = useReconcileProvisioning(requestId);

  const [editing, setEditing] = useState(false);
  const [action, setAction] = useState<'brief' | 'route' | 'question' | 'decline' | null>(null);
  const showQuestions = action === 'question';
  const showDecline = action === 'decline';
  const discovery = action === 'brief' || action === 'route';
  const [preparing, setPreparing] = useState(false);
  const [preview, setPreview] = useState<{
    content: ProductProposalContent; revision: number; evaluationId: string | null; prepared: boolean; editing?: boolean;
  } | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const toolsRef = useRef<HTMLDetailsElement>(null);
  const [showProvision, setShowProvision] = useState(false);
  const [message, setMessage] = useState<{
    kind: 'error' | 'status';
    text: string;
    staleDraft?: boolean;
  } | null>(null);
  const provisionTriggerRef = useRef<HTMLButtonElement>(null);

  if (detail.isPending)
    return (
      <p role="status" className={styles.hint}>
        Loading…
      </p>
    );
  if (detail.isError || !detail.data) {
    return (
      <section className={styles.panel}>
        <p role="alert" className={styles.error}>
          {detail.error instanceof ProductRequestApiError && detail.error.status === 403
            ? 'Only Platform Admins can review product requests.'
            : 'This request could not be loaded.'}
        </p>
        <button
          type="button"
          className={styles.ghostButton}
          onClick={onBack}
          data-testid="review-error-back-btn"
        >
          Back to the queue
        </button>
      </section>
    );
  }

  const data: AdminRequestView = detail.data;
  const latestRun = data.evaluationRuns[0];
  const aiBlocked = data.answers.dataSensitivity === 'regulated' || latestRun?.errorCategory === 'ai-not-allowed';
  const canEdit = DRAFT_EDITABLE.includes(data.status) && !data.provisioning;
  const preparingDraft = runEvaluation.isPending || latestRun?.status === 'running' || latestRun?.status === 'pending';
  const workspace = canEdit && !editing && !preparingDraft && data.draft;
  const previewing = canEdit && !preparingDraft && !!preview;
  const activeVersion = data.versions.find((v) => v.id === data.activeProposalVersionId) ?? null;
  const canProvision =
    data.status === 'accepted' &&
    !data.provisioning &&
    activeVersion?.content.projectDecision.decision === 'new-project';
  const thread = data.messages.filter((m) => m.kind !== 'decline_reason');
  const lastMessage = thread[thread.length - 1];
  const newReply = lastMessage?.kind === 'clarification_reply' &&
    (!latestRun || Date.parse(lastMessage.createdAt) > Date.parse(latestRun.createdAt));
  const evaluation = latestRun?.result?.evaluation;
  const submitted = data.status === 'submitted';
  const preliminary = canEdit && submitted && !data.draft && !editing && !preparingDraft && evaluation;
  const openDraft = () => {
    document.getElementById('draft-heading')?.focus();
  };
  const prepareProposal = () => {
    setEditing(true);
    requestAnimationFrame(openDraft);
  };
  const openTools = (next: 'question' | 'decline' | null) => {
    setAction(next);
    if (!next && toolsRef.current) toolsRef.current.open = true;
    requestAnimationFrame(() => {
      if (!next) return toolsRef.current?.querySelector('summary')?.focus();
      const input = document.getElementById(next === 'question' ? 'ask-clarification-form-text' : 'decline-form-text');
      input?.focus();
      if (input instanceof HTMLTextAreaElement) {
        const start = input.value.indexOf(REASON_PROMPT);
        if (start !== -1) input.setSelectionRange(start, start + REASON_PROMPT.length);
      }
    });
  };

  const run = async (action: () => Promise<unknown>, success?: string): Promise<boolean> => {
    setMessage(null);
    try {
      await action();
      if (success) setMessage({ kind: 'status', text: success });
      return true;
    } catch (error) {
      const staleDraft = error instanceof ProductRequestApiError && error.body.code === 'stale-revision';
      setMessage({ kind: 'error', text: errorText(error), staleDraft });
      return false;
    }
  };

  const saveContent = async (content: ProductProposalContent) => {
    const ok = await run(() => saveDraft.mutateAsync({ baseRevision: 0, content }), 'Draft saved.');
    if (ok) setEditing(false);
    return ok;
  };

  const questions = aiBlocked || newReply ? [] : evaluationQuestions(latestRun);
  const draft = data.draft?.content;
  const revision = data.draft?.revision ?? 0;
  const evaluationId = latestRun?.id ?? null;
  const recommendation = latestRun?.status === 'clarification_needed' && data.draft?.fromAi
    ? evaluation?.verdict : draft?.recommendation ?? evaluation?.verdict;
  const declineReason = draft?.recommendation === 'decline'
    ? [draft.rationale, draft.nextStep].filter(Boolean).join('\n\n')
    : recommendation === 'needs-clarification' && questions.length
      ? `We cannot confirm the scope of ${data.title} yet. Before we reconsider it, please help us answer this question: ${questions[0]}`
      : REASON_PROMPT;
  const alternative = draft?.options?.[0];
  const declineForm = showDecline && DECLINABLE.includes(data.status) && (
    <InlineTextForm
      id="decline-form"
      data-testid="decline-form"
      label="Reason shown to the requester"
      initialText={`Thank you for submitting ${data.title}. We will not proceed with this request.\n\n${declineReason}${
        alternative ? `\n\nAn alternative to consider is ${alternative.name}: ${alternative.benefit}` : ''
      }`}
      onCancel={() => setAction(null)}
      submitLabel="Confirm decline"
      pending={decline.isPending}
      onSubmit={async (text) => {
        const ok = await run(() => decline.mutateAsync({ reason: text }), 'The request was declined.');
        if (ok) setAction(null);
        return ok;
      }}
    />
  );

  const approve = async (scenario: Scenario) => {
    setAction(null);
    setMessage(null);
    if (draft && !scenario) {
      setPreview({ content: requesterProposal(draft, data.draft?.planningRates?.start, data.answers), revision, evaluationId, prepared: false });
    } else {
      setPreparing(true);
      const ok = await run(async () => {
        const { content } = await postJson<{ content: ProductProposalContent }>(
          `/api/product-requests/admin/${data.id}/prepare-proposal`,
          { revision, evaluationId, canvasId: scenario?.id ?? null },
        );
        setPreview({ content, revision, evaluationId, prepared: true });
      });
      setPreparing(false);
      if (!ok) return;
    }
    requestAnimationFrame(openDraft);
  };
  const outdated = preview && (preview.revision !== revision || preview.evaluationId !== evaluationId);
  const requesterPreview = previewing && (preview.editing ? (
    <div className={sheet.paper}>
      <ProposalEditPanel
        draft={preview}
        previewOnly
        pending={false}
        data-testid="requester-preview-edit-form"
        onCancel={() => setPreview({ ...preview, editing: false })}
        onSave={async (content) => {
          setPreview({ ...preview, content, editing: false, prepared: true });
          requestAnimationFrame(openDraft);
          return true;
        }}
      />
    </div>
  ) : (
    <section className={sheet.paper} data-testid="requester-preview">
      <div className={styles.rowBetween}>
        <strong>Requester preview · {data.requesterName}</strong>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.ghostButton}
            disabled={send.isPending}
            onClick={() => setPreview(null)}
            data-testid="requester-preview-back-btn"
          >
            Back to draft
          </button>
          <button
            type="button"
            className={styles.ghostButton}
            disabled={send.isPending || !!outdated}
            onClick={() => setPreview({ ...preview, editing: true })}
            data-testid="requester-preview-edit-btn"
          >
            Edit before sending
          </button>
          <button type="button" className={styles.primaryButton} data-testid="send-proposal"
            disabled={send.isPending || !!outdated || data.suggestions.some((s) => s.status === 'pending' || s.status === 'ready')}
            onClick={async () => {
              const sent = await run(() => send.mutateAsync({
                draftRevision: preview.revision, evaluationId: preview.evaluationId,
                ...(preview.prepared ? { content: preview.content } : {}),
              }), 'Proposal sent. Waiting for the requester to review it.');
              if (sent) setPreview(null);
            }}
          >
            Send to requester
          </button>
        </div>
      </div>
      {outdated && <p className={styles.notice} role="alert">The draft or evaluation changed. Return to review the latest version.</p>}
      <p className={styles.hint}>
        Only the proposal below will be shared. The requester must accept it before work can proceed.{' '}
        {preview.prepared && (draft?.delivery ? 'Your private delivery plan stays unchanged. ' : 'Sending also saves this copy as your working draft. ')}
        {data.activeProposalVersionId && 'This replaces the current version and requires a new decision.'}
      </p>
      <ProposalView proposal={preview.content} />
      <p className={styles.notice}>{ACCEPTANCE_DISCLAIMER}</p>
    </section>
  ));

  const decisions = (scenario: Scenario | undefined, locked: boolean) => {
    const needsAnswer = !scenario && recommendation === 'needs-clarification';
    const blocked = scenario ? scenario.blocked : !recommendation || needsAnswer || recommendation === 'decline' ||
      (draft ? !validateProposal(draft, 'send').ok : aiBlocked || !evaluation?.assessment);
    const busy = locked || decline.isPending || askClarification.isPending;
    return (
      <div className={sheet.decisionBar}>
        <div className={sheet.tools} role="group" aria-label="Review decision">
          {(workspace || preliminary) && (
            <button type="button" className={styles.primaryButton} data-testid="preview-proposal"
              disabled={busy || scenario === undefined || blocked}
              onClick={() => scenario !== undefined && void approve(scenario)}>
              Approve &amp; send proposal
            </button>
          )}
          {submitted && (
            <button
              type="button"
              className={needsAnswer ? styles.primaryButton : styles.ghostButton}
              disabled={busy}
              aria-expanded={showQuestions}
              data-testid="request-clarification-toggle"
              onClick={() => showQuestions ? setAction(null) : openTools('question')}
            >
              Request clarification
            </button>
          )}
          {DECLINABLE.includes(data.status) && (
            <button type="button" className={`${styles.ghostButton} ${sheet.decline}`} data-testid="decline-toggle"
              disabled={busy} aria-expanded={showDecline}
              onClick={() => showDecline ? setAction(null) : openTools('decline')}>
              Decline request
            </button>
          )}
        </div>
        {newReply && submitted && !aiBlocked && (
          <div className={styles.notice}>
            <strong>Requester replied</strong>
            <p>{lastMessage.body}</p>
            <button
              type="button"
              className={styles.ghostButton}
              disabled={busy}
              data-testid="re-evaluate-with-reply-btn"
              onClick={() => void run(() => runEvaluation.mutateAsync({ allowFileText: !!data.fileTextApproved }))}
            >
              Re-evaluate with reply{data.fileTextApproved ? ' and approved files' : ' · intake only'}
            </button>
          </div>
        )}
        {preparing ? <p role="status">Preparing the requester preview. Nothing has been sent.</p> :
          needsAnswer || scenario?.blocked ? (
            <p className={styles.hint}>Confirm the open decision with the requester or ask Apex to update the canvas with a proposed solution.</p>
          ) : (workspace || preliminary) && !blocked && (
            <p className={styles.hint}>You’ll review the proposal before sending it. Approval does not create a project.</p>
          )}
        {declineForm}
        {submitted && showQuestions && (
          <InlineTextForm
            id="ask-clarification-form"
            data-testid="ask-clarification-form"
            label="Ask the requester a question"
            submitLabel="Send question"
            initialText={questions[0] ?? (draft?.successCriteria
              ? `Would this meet your needs for ${data.title}? ${draft.successCriteria}` : '')}
            questions={questions}
            pending={askClarification.isPending}
            onCancel={() => setAction(null)}
            onSubmit={async (text) => {
              const ok = await run(() => askClarification.mutateAsync({ question: text }), 'Question sent.');
              if (ok) setAction(null);
              return ok;
            }}
          />
        )}
      </div>
    );
  };

  const discoveryActions = (
    <>
      <div className={sheet.tools} role="group" aria-label="Assessment actions">
        <button
          type="button"
          className={styles.ghostButton}
          aria-expanded={action === 'brief'}
          data-testid="start-discovery-btn"
          onClick={() => setAction(action === 'brief' ? null : 'brief')}
        >
          Start discovery
        </button>
        {!aiBlocked && (
          <button
            type="button"
            className={styles.ghostButton}
            aria-expanded={action === 'route'}
            data-testid="route-to-project-btn"
            onClick={() => setAction(action === 'route' ? null : 'route')}
          >
            Route to existing project
          </button>
        )}
      </div>
      {discovery && (
        <DiscoveryBrief data={data} route={action === 'route'} manual={aiBlocked} onRoute={() => setAction('route')} />
      )}
    </>
  );

  return (
    <div className={styles.reviewLayout} data-testid="proposal-review-page">
      <section
        className={workspace || preliminary ? styles.reviewStudio : styles.panel}
        aria-labelledby="review-heading"
      >
        <div className={styles.rowBetween}>
          <h1 id="review-heading" className={styles.title}>
            {data.title}
          </h1>
          <span className={styles.statusBadge} data-testid="review-status">
            {ADMIN_STATUS_LABELS[data.status]}
          </span>
        </div>
        <p className={styles.hint}>
          {data.requesterName}, {data.department}. Submitted {formatDate(data.submittedAt)}.
        </p>
        {message && (
          <div
            role={message.kind === 'error' ? 'alert' : 'status'}
            className={message.kind === 'error' ? styles.error : styles.notice}
            data-testid="review-message"
          >
            <p>{message.text}</p>
            {message.staleDraft && (
              <button
                type="button"
                className={styles.ghostButton}
                data-testid="load-latest-draft-btn"
                onClick={() => {
                  setEditing(false);
                  setPreview(null);
                  setResetKey((key) => key + 1);
                  setMessage(null);
                  void detail.refetch();
                }}
              >
                Load the latest draft
              </button>
            )}
          </div>
        )}
        {!workspace && !preliminary && !preparingDraft && !editing && DECLINABLE.includes(data.status) && decisions(null, false)}
        {preliminary && (
          <ReviewFrame
            data={data}
            aiBlocked={aiBlocked}
            decisions={decisions}
            preparing={preparing}
            preview={previewing}
            disabled={false}
            onTurnFinished={() => void detail.refetch()}
            onSources={() => openTools(null)}
            footer={discoveryActions}
            actions={
              <>
                <button type="button" className={sheet.link} data-testid="edit-draft" disabled={preparing} onClick={prepareProposal}>
                  Write the draft by hand
                </button>
                {!aiBlocked && (
                  <button
                    type="button"
                    className={styles.ghostButton}
                    disabled={preparing}
                    onClick={() => {
                      if (data.attachments.length && !data.fileTextApproved) {
                        openTools(null);
                        return;
                      }
                      void run(() => runEvaluation.mutateAsync({ allowFileText: !!data.fileTextApproved }));
                    }}
                  >
                    {data.fileTextApproved
                      ? 'Re-evaluate with approved files'
                      : data.attachments.length
                        ? 'Review files'
                        : 'Re-evaluate'}
                  </button>
                )}
              </>
            }
          >
            {requesterPreview || <div className={sheet.paper}>
              <DecisionCanvas data={data} run={latestRun} evaluation={preliminary} />
            </div>}
          </ReviewFrame>
        )}
        {workspace && (
          <ProposalWorkspace
            key={resetKey}
            data={data}
            draft={workspace}
            preview={requesterPreview}
            decisions={decisions}
            preparing={preparing}
            onSources={() => openTools(null)}
            onTurnFinished={() => void detail.refetch()}
            aiBlocked={aiBlocked}
            run={run}
          />
        )}
      </section>
      {!previewing && (
        <>
          <details
            className={styles.panel}
            ref={toolsRef}
            open={
              (!workspace && !preliminary) ||
              !evaluation ||
              preparingDraft ||
              latestRun?.status === 'failed' ||
              !!latestRun?.result?.notAppliedReason ||
              aiBlocked
            }
          >
            <summary className={styles.draftHeading}>
              Intake, sources and review tools
              {thread.length > 0 &&
                ` · ${thread[thread.length - 1].kind === 'clarification_reply' ? 'Requester replied' : 'Question sent'}`}
            </summary>
            <details className={styles.reviewTools} open={!evaluation && !workspace}>
              <summary>Submitted answers</summary>
              <dl className={styles.summaryGrid}>
                {ANSWER_LABELS.map(([key, label]) => {
                  const answer = data.answers[key];
                  if (typeof answer !== 'string' || answer === '') return null;
                  const preference =
                    key === 'aiPreference' && PRODUCT_REQUEST_AI_PREFERENCES.find((option) => option === answer);
                  const value = preference
                    ? PRODUCT_REQUEST_AI_PREFERENCE_LABELS[preference]
                    : (ANSWER_OPTIONS[key]?.[answer] ?? answer);
                  return (
                    <React.Fragment key={key}>
                      <dt>{label}</dt>
                      <dd>{value}</dd>
                    </React.Fragment>
                  );
                })}
              </dl>
            </details>

            <section className={styles.panel} aria-labelledby="evaluation-heading" data-testid="review-evaluation">
              <h2 id="evaluation-heading" className={evaluation ? 'sr-only' : styles.heading}>
                AI evaluation
              </h2>
              {evaluation && !preparingDraft &&
                !preliminary &&
                (!workspace ? (
                  <DecisionCanvas data={data} run={latestRun} evaluation={evaluation} />
                ) : (
                  <details className={styles.reviewTools}>
                    <summary>Assessment and alternatives</summary>
                    <DecisionCanvas data={data} run={latestRun} evaluation={evaluation} />
                  </details>
                ))}
              {submitted && !preliminary && !preparingDraft && discoveryActions}
              <EvaluationControls
                data={data}
                aiBlocked={aiBlocked}
                pending={runEvaluation.isPending || preparing}
                onReviewDraft={openDraft}
                onEvaluate={(options) => void run(() => runEvaluation.mutateAsync(options))}
              />
              {latestRun && <EvaluationRun key={latestRun.id} run={latestRun} open showQuestions={false} />}
              {data.evaluationRuns.length > 1 && (
                <details className={styles.reviewTools}>
                  <summary>Earlier attempts ({data.evaluationRuns.length - 1})</summary>
                  {data.evaluationRuns.slice(1).map((item) => (
                    <EvaluationRun key={item.id} run={item} open={false} showQuestions />
                  ))}
                </details>
              )}
              {thread.length > 0 && (
                <details className={styles.reviewTools} open={showQuestions}>
                  <summary>
                    {thread[thread.length - 1].kind === 'clarification_reply' ? 'Requester replied' : 'Question sent'} ·
                    View history
                  </summary>
                  <ul className={styles.bulletList} data-testid="clarification-thread">
                    {thread.map((m) => (
                      <li key={m.id}>
                        <strong>{m.kind === 'clarification_question' ? 'Asked' : 'Requester replied'}:</strong> {m.body}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          </details>
          {canEdit && !workspace && !preliminary && !preparingDraft && (
            <section id="draft-heading" tabIndex={-1} className={styles.panel} data-testid="review-draft">
              {editing ? (
                <ProposalEditPanel
                  draft={
                    evaluation
                      ? {
                          revision: 0,
                          content: {
                            ...emptyProposal(),
                            recommendation: evaluation.verdict,
                          },
                        }
                      : null
                  }
                  pending={saveDraft.isPending}
                  data-testid="proposal-edit-form"
                  onSave={saveContent}
                  onCancel={() => setEditing(false)}
                />
              ) : (
                <button
                  className={styles.ghostButton}
                  type="button"
                  data-testid="edit-draft"
                  onClick={prepareProposal}
                  disabled={preparingDraft}
                >
                  Write the draft by hand
                </button>
              )}
            </section>
          )}

          {(data.versions.length > 0 || data.decisions.length > 0) && (
            <section className={styles.panel} aria-labelledby="history-heading" data-testid="review-history">
              <h2 id="history-heading" className={styles.heading}>
                Sent versions
              </h2>
              {data.versions.map((version) => {
                const decisions = data.decisions.filter((d) => d.proposalVersionId === version.id);
                return (
                  <details
                    key={version.id}
                    className={styles.history}
                    open={!workspace && version.id === data.activeProposalVersionId}
                  >
                    <summary>
                      Version {version.versionNumber}, sent {formatDate(version.sentAt)}
                      {version.id === data.activeProposalVersionId ? ' (current)' : ''}
                    </summary>
                    {decisions.map((d) => (
                      <p key={d.id} className={styles.notice} data-testid="review-decision">
                        {d.decision === 'accepted'
                          ? 'Accepted'
                          : d.decision === 'changes_requested'
                            ? 'Changes requested'
                            : 'Declined'}{' '}
                        on {formatDate(d.decidedAt)}
                        {d.comment ? `: ${d.comment}` : ''}
                      </p>
                    ))}
                    <ProposalView proposal={version.content} data-testid={`sent-version-${version.versionNumber}`} />
                  </details>
                );
              })}
            </section>
          )}

          {canProvision && (
            <section className={styles.panel} aria-labelledby="provision-heading">
              <h2 id="provision-heading" className={styles.heading}>
                Azure DevOps project
              </h2>
              <p className={styles.hint}>The requester accepted a proposal that needs a new project.</p>
              <button
                ref={provisionTriggerRef}
                type="button"
                className={styles.primaryButton}
                onClick={() => setShowProvision(true)}
                data-testid="open-provision-dialog"
              >
                Create Azure DevOps project
              </button>
            </section>
          )}
          {data.provisioning && (
            <ProvisionStatus
              operation={data.provisioning}
              pending={retryProvisioning.isPending || reconcileProvisioning.isPending}
              onRetry={(projectName) =>
                void run(() => retryProvisioning.mutateAsync(projectName ? { projectName } : {}))
              }
              onReconcile={() => void run(() => reconcileProvisioning.mutateAsync())}
            />
          )}
          {showProvision && (
            <ProvisionProjectDialog
              requestId={requestId}
              data-testid="provision-project-dialog"
              onClose={() => {
                setShowProvision(false);
                requestAnimationFrame(() => provisionTriggerRef.current?.focus());
              }}
            />
          )}

          <div className={styles.actions}>
            <button type="button" className={styles.ghostButton} onClick={onBack} data-testid="review-back">
              Back to the queue
            </button>
          </div>
        </>
      )}
    </div>
  );
};
