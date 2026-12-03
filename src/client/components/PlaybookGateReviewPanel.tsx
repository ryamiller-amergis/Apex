import React, { useMemo, useState } from 'react';
import { ChevronDown, Clock, ShieldCheck, UserCheck, Users } from 'lucide-react';
import {
  PLAYBOOK_GATE_ITEM_CONFIDENCES,
  PLAYBOOK_GATE_NOTE_MAX,
} from '../../shared/types/playbook';
import type {
  PlaybookGateItemConfidence,
  PlaybookGateItemReviewRecord,
  PlaybookRunDetail,
  PlaybookStepRun,
} from '../../shared/types/playbook';
import {
  PlaybookRunApiError,
  usePlaybookGate,
  usePlaybookGateDecision,
} from '../hooks/usePlaybookRuns';
import { MarkdownWithMermaid } from './MarkdownWithMermaid';
import { readableMarkdown } from '../utils/htmlToMarkdown';
import {
  buildInitialItemDrafts,
  collectItemDecisions,
  PlaybookGateItemReviewList,
  type GateItemDraftMap,
} from './PlaybookGateItemReviewList';
import styles from './PlaybookGateReviewPanel.module.css';

type DecisionMutation = ReturnType<typeof usePlaybookGateDecision>;

export function formatGateDeadline(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const when = at.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const minutes = Math.round((at.getTime() - now) / 60_000);
  if (minutes <= 0) return `Past due since ${when}`;
  const left = minutes < 60
    ? `${minutes} min`
    : minutes < 48 * 60
      ? `${Math.round(minutes / 60)} h`
      : `${Math.round(minutes / 1440)} days`;
  return `Due in ${left} · ${when}`;
}

const CONFIDENCE_SET: ReadonlySet<string> = new Set(PLAYBOOK_GATE_ITEM_CONFIDENCES);

function inlineReviewItemsFor(
  stepRunId: string,
  rawItems: unknown,
): PlaybookGateItemReviewRecord[] {
  if (!Array.isArray(rawItems)) return [];
  const items: PlaybookGateItemReviewRecord[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const itemKey = typeof entry.itemKey === 'string' && entry.itemKey.trim()
      ? entry.itemKey.trim()
      : `item-${i + 1}`;
    const confidence: PlaybookGateItemConfidence =
      typeof entry.confidence === 'string' && CONFIDENCE_SET.has(entry.confidence)
        ? (entry.confidence as PlaybookGateItemConfidence)
        : 'medium';
    items.push({
      stepRunId,
      itemKey,
      category: typeof entry.category === 'string' && entry.category.trim() ? entry.category.trim() : 'general',
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : itemKey,
      originalValue: entry.value !== undefined ? entry.value : (entry.originalValue ?? ''),
      editedValue: null,
      confidence,
      sourceCitation: typeof entry.sourceCitation === 'string' && entry.sourceCitation.trim()
        ? entry.sourceCitation.trim()
        : null,
      skillPath: typeof entry.skillPath === 'string' && entry.skillPath.trim()
        ? entry.skillPath.trim()
        : null,
      disposition: 'pending',
      reasonCode: null,
      reasonNote: null,
      reviewedBy: null,
      reviewedAt: null,
    });
  }
  return items;
}

const GateDecisionButtons: React.FC<{
  decision: DecisionMutation;
  reviewItems?: readonly PlaybookGateItemReviewRecord[];
  onOpenDetails?: () => void;
}> = ({ decision, reviewItems = [], onOpenDetails }) => {
  const [note, setNote] = useState('');
  const [drafts, setDrafts] = useState<GateItemDraftMap>(() => buildInitialItemDrafts(reviewItems));
  const decide = (value: 'approved' | 'rejected') => {
    const itemReviews = reviewItems.length > 0 ? collectItemDecisions(reviewItems, drafts) : [];
    decision.mutate({
      decision: value,
      ...(note.trim() ? { comment: note.trim() } : {}),
      ...(itemReviews.length > 0 ? { itemReviews } : {}),
    });
  };
  return (
    <>
      {reviewItems.length > 0 ? (
        <PlaybookGateItemReviewList
          data-testid="playbook-gate-item-review-list"
          items={reviewItems}
          drafts={drafts}
          disabled={decision.isPending}
          onChange={setDrafts}
        />
      ) : null}
      <label className={styles.note}>
        <span>Note for the next steps (optional)</span>
        <textarea
          value={note}
          onChange={(event) => setNote(event.target.value)}
          maxLength={PLAYBOOK_GATE_NOTE_MAX}
          rows={3}
          placeholder="For example: Go with Option B."
          disabled={decision.isPending}
          data-testid="playbook-gate-note"
        />
      </label>
      <div className={styles.actions} role="group" aria-label="Approval decision">
        <button
          type="button"
          className={styles.approve}
          onClick={() => decide('approved')}
          disabled={decision.isPending}
          data-testid="playbook-gate-approve"
        >
          {decision.isPending ? 'Saving…' : 'Approve'}
        </button>
        <button
          type="button"
          className={styles.reject}
          onClick={() => decide('rejected')}
          disabled={decision.isPending}
          data-testid="playbook-gate-reject"
        >
          Reject
        </button>
        {onOpenDetails ? (
          <button
            type="button"
            className={styles.details}
            onClick={onOpenDetails}
            data-testid="playbook-gate-open-details"
          >
            Open details
          </button>
        ) : null}
      </div>
      {decision.isError && (
        <p className={styles.error} role="alert" data-testid="playbook-gate-decision-error">
          {decision.error.message}
        </p>
      )}
    </>
  );
};

const GateCard: React.FC<{
  gateStep: PlaybookStepRun;
  subject: string;
  mode: string;
  pooled: boolean;
  deadline: string | null;
  floating: boolean;
  wide?: boolean;
  'data-testid': string;
  children: React.ReactNode;
}> = ({ gateStep, subject, mode, pooled, deadline, floating, wide = false, 'data-testid': testId, children }) => {
  const [minimized, setMinimized] = useState(false);
  const due = deadline ? formatGateDeadline(deadline) : '';
  const ModeIcon = pooled ? Users : UserCheck;

  if (floating && minimized) {
    return (
      <button
        type="button"
        className={styles.pill}
        onClick={() => setMinimized(false)}
        aria-label={`Approval needed: ${subject}`}
        data-testid="playbook-gate-expand"
      >
        <ShieldCheck size={15} aria-hidden />
        Approval needed
        {due ? <span className={styles.pillDue}>{due.split(' · ')[0]}</span> : null}
      </button>
    );
  }

  return (
    <section
      className={`${styles.card} ${floating ? styles.floating : ''} ${floating && wide ? styles.floatingWide : ''}`}
      aria-labelledby={`gate-title-${gateStep.id}`}
      data-testid={testId}
    >
      <header className={styles.header}>
        <span className={styles.icon} aria-hidden><ShieldCheck size={16} /></span>
        <div className={styles.headText}>
          <span className={styles.eyebrow}>Approval needed</span>
          <h3 id={`gate-title-${gateStep.id}`} className={styles.subject}>{subject}</h3>
        </div>
        {floating ? (
          <button
            type="button"
            className={styles.minimize}
            onClick={() => setMinimized(true)}
            aria-label="Minimize approval"
            title="Minimize"
            data-testid="playbook-gate-minimize"
          >
            <ChevronDown size={16} aria-hidden />
          </button>
        ) : null}
      </header>
      <div className={styles.meta}>
        <span className={styles.metaItem} data-testid="playbook-gate-mode">
          <ModeIcon size={13} aria-hidden />
          {mode}
        </span>
        {due ? (
          <span
            className={styles.metaItem}
            data-tone={due.startsWith('Past due') ? 'late' : undefined}
            data-testid="playbook-gate-deadline"
          >
            <Clock size={13} aria-hidden />
            {due}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
};

const ReportPreview: React.FC<{ report: string | null | undefined }> = ({ report }) => (report ? (
  <div className={styles.preview} data-testid="playbook-gate-report">
    <MarkdownWithMermaid content={readableMarkdown(report)} />
  </div>
) : null);

export const PlaybookGateReviewPanel: React.FC<{
  project: string;
  run: PlaybookRunDetail;
  /** Floating sits over the live run graph and can be minimized. Card sits in the page flow. */
  variant?: 'card' | 'floating';
  /** What the agent wrote before this approval, shown so the decision can be made from the card. */
  report?: string | null;
  onOpenDetails?: (stepRunId: string) => void;
  'data-testid'?: string;
}> = ({ project, run, variant = 'card', report, onOpenDetails, ...rest }) => {
  const gateStep = run.steps.find(
    (step) => step.stepId === run.suspension?.stepId && step.status === 'suspended',
  );
  const isApprovalGate = run.suspension?.reason === 'approval_gate';
  // The pool is written at suspend time, so its presence is what distinguishes a gate the
  // schema-rendered endpoint can describe from one only the initiator decides.
  const isPooled = Boolean(gateStep?.gatePoolKey);
  const gate = usePlaybookGate(
    project,
    isApprovalGate && isPooled ? run.runId : null,
    isPooled ? gateStep?.id ?? null : null,
  );
  const decision = usePlaybookGateDecision(project, run.runId, gateStep?.id ?? '');
  const gateStepId = gateStep?.id ?? '';
  const inlineRawItems = gateStep?.inputInline?.reviewItems;
  const inlineReviewItems = useMemo(
    () => (gateStepId ? inlineReviewItemsFor(gateStepId, inlineRawItems) : []),
    [gateStepId, inlineRawItems],
  );
  if (!isApprovalGate || !gateStep) return null;

  const testId = rest['data-testid'] ?? 'playbook-gate-detail';
  const floating = variant === 'floating';
  const openDetails = onOpenDetails ? () => onOpenDetails(gateStep.id) : undefined;

  // A gate with no resolved approver pool is decided by the run's initiator. It skips the
  // schema-rendered endpoint, which needs `gatedStepId` and a pool and would otherwise answer 404
  // or a render error for a gate the initiator is in fact allowed to decide.
  if (!isPooled) {
    const subject = typeof gateStep.inputInline?.subject === 'string'
      ? gateStep.inputInline.subject
      : `Review ${gateStep.stepId}`;
    return (
      <GateCard
        key={gateStep.id}
        gateStep={gateStep}
        subject={subject}
        mode="Decided by the person who started this run"
        pooled={false}
        deadline={gateStep.expiresAt ?? null}
        floating={floating}
        wide={inlineReviewItems.length > 0}
        data-testid={testId}
      >
        <ReportPreview report={report} />
        <GateDecisionButtons
          key={`${gateStep.id}-${inlineReviewItems.length}`}
          decision={decision}
          reviewItems={inlineReviewItems}
          onOpenDetails={openDetails}
        />
      </GateCard>
    );
  }

  if (gate.isPending) {
    return <p className={styles.status} data-testid="playbook-gate-loading">Loading approval details…</p>;
  }
  if (gate.isError) {
    const malformed = gate.error instanceof PlaybookRunApiError && gate.error.status === 409;
    return (
      <div className={styles.status} role="alert" data-testid="playbook-gate-render-error">
        {malformed
          ? 'The resolved inputs could not be rendered. Approval is unavailable.'
          : 'You cannot view this approval gate.'}
      </div>
    );
  }
  if (!gate.data) return null;

  const pooledReviewItems = gate.data.reviewItems && gate.data.reviewItems.length > 0
    ? gate.data.reviewItems
    : inlineReviewItems;

  return (
    <GateCard
      key={gateStep.id}
      gateStep={gateStep}
      subject={gate.data.subject}
      mode={gate.data.approvalMode === 'all_required' ? 'All approvers required' : 'Any one approver'}
      pooled
      deadline={gate.data.deadline ?? gateStep.expiresAt ?? null}
      floating={floating}
      wide={pooledReviewItems.length > 0}
      data-testid={testId}
    >
      <ReportPreview report={report} />
      <fieldset className={styles.inputs} data-testid="playbook-gate-resolved-inputs">
        <legend>What the next step will use</legend>
        {gate.data.hasInputFields ? (
          <dl>
            {gate.data.fields.map((field) => (
              <div key={field.path} className={styles.field} data-testid={`playbook-gate-field-${field.path}`}>
                <dt>{field.label}</dt>
                <dd>{field.value || 'Empty'}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p data-testid="playbook-gate-empty-inputs">This step has no input fields.</p>
        )}
      </fieldset>
      {gate.data.canDecide ? (
        <GateDecisionButtons
          key={`${gateStep.id}-${pooledReviewItems.length}`}
          decision={decision}
          reviewItems={pooledReviewItems}
          onOpenDetails={openDetails}
        />
      ) : (
        <p className={styles.recorded} data-testid="playbook-gate-decision-recorded">Your decision is recorded.</p>
      )}
    </GateCard>
  );
};
