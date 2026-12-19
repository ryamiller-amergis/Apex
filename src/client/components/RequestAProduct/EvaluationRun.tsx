import React from 'react';
import { FILE_OMISSION_TEXT, type FileContextLabel, type IntakeEvaluation } from '../../../shared/types/productRequestEvaluation';
import type { EvaluationRunView } from '../../hooks/useProductRequestAdmin';
import { ProposalView, RECOMMENDATION_LABELS } from './ProposalView';
import { AUDIENCE_LABELS, EVALUATION_STATUS_LABELS, formatDate } from './labels';
import styles from './RequestAProduct.module.css';

const ERROR_CATEGORY_TEXT: Record<string, string> = {
  'ai-not-allowed': 'AI is not allowed for this request. Review it by hand.',
  'dispatch-failed': 'The evaluation could not be queued.',
  'run-failed': 'The evaluation run failed.',
  'invalid-output': 'Apex could not verify the AI response.',
  'run-timeout': 'The AI did not finish in time.',
};

export function evaluationIssue(run: EvaluationRunView): string {
  const category = run.errorCategory ?? '';
  const detail = run.failureDetail;
  // Older attempts contain a generic format error and duplicate retry instructions.
  if (category === 'invalid-output' && detail && !detail.startsWith('The Bedrock response')) return detail;
  return ERROR_CATEGORY_TEXT[category] ?? detail ?? 'The evaluation did not finish.';
}

const NOT_APPLIED_TEXT: Record<string, string> = {
  'manual-draft': 'This result did not replace the draft because the draft was edited by hand.',
  'stale-result': 'A newer evaluation or a sent version replaced this result.',
};

const DELIVERY_LABELS: Record<IntakeEvaluation['deliveryApproach'], string> = {
  'full-code': 'Custom development',
  'low-code-config': 'Low-code configuration',
  'rent-and-wrap': 'Rent and integrate',
  'handoff-specialist': 'Hand off to a specialist',
};

const LANE_LABELS: Record<IntakeEvaluation['recommendedLane'], string> = {
  'greenfield-prototype': 'New prototype',
  'fix-existing': 'Improve an existing system',
  'committed-product': 'Committed product',
  'low-code-solution': 'Low-code solution',
  'platform-feature': 'Platform feature',
  none: 'No delivery path recommended',
};

const HOSTING_LABELS: Record<IntakeEvaluation['hostingRecommendation'], string> = {
  'apex-managed-aws': 'AWS managed by Apex',
  'azure-existing': 'Existing Azure environment',
  'vendor-hosted': 'Hosted by the vendor',
  'client-or-onprem': 'Client environment or on premises',
  undecided: 'Undecided',
};

export function evaluationQuestions(run?: EvaluationRunView): string[] {
  const result = run?.result;
  const questions = [...(result?.questions ?? []), ...(result?.evaluation?.clarifyingQuestions ?? [])];
  return [...new Set(questions.map((q) => q.trim()).filter(Boolean))];
}

const AssessmentList: React.FC<{ title: string; items: string[] }> = ({ title, items }) =>
  items.length === 0 ? null : (
    <div>
      <h4 className={styles.subheading}>{title}</h4>
      <ul className={styles.bulletList}>
        {items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    </div>
  );

interface EvaluationSummaryProps {
  evaluation: IntakeEvaluation;
  files: FileContextLabel[];
  preliminary: boolean;
}

const EvaluationSummary: React.FC<EvaluationSummaryProps> = ({ evaluation, files, preliminary }) => {
  const { assessment, buildBuyRentSummary, rationale, deliveryApproach, recommendedLane, hostingRecommendation } = evaluation;
  const review = assessment?.citationReview;
  const uncitedFiles = files.filter(
    (file) => file.status === 'included' && review?.uncitedAttachmentIds.includes(file.attachmentId),
  );
  return (
    <div className={styles.assessment} data-testid="evaluation-summary">
      {review && (
        <section className={styles.notice} data-testid="citation-review">
          <h3>Check document references</h3>
          <p>Apex kept the assessment. Check these items against the original files before sending a proposal.</p>
          <AssessmentList title="Files without a matching citation" items={uncitedFiles.map((file) => file.fileName)} />
          <AssessmentList title="Findings without a matching passage" items={review.unsupportedFindings} />
          {review.malformedCount > 0 && <p>Incomplete references omitted: {review.malformedCount}.</p>}
        </section>
      )}
      <div className={styles.notice}>
        <div className={styles.rowBetween}>
          <h3>
            {preliminary ? 'Preliminary assessment' : 'Recommendation'}: {RECOMMENDATION_LABELS[evaluation.verdict]}
          </h3>
          <span className={styles.hint}>Admin review only</span>
        </div>
        <ul className={styles.steps}>
          <li>Confidence: {evaluation.confidence}</li>
          <li>Priority: {evaluation.priority}</li>
          <li>Risk: {evaluation.risk}</li>
        </ul>
        <p>{buildBuyRentSummary?.trim() || 'This evaluation did not include a summary.'}</p>
        <p>
          <strong>Rationale:</strong> {rationale?.trim() || 'This evaluation did not include a rationale.'}
        </p>
      </div>
      {assessment && (
        <>
          <details className={styles.history}>
            <summary>Business case and requirements ({assessment.requirements.length})</summary>
            <p>{assessment.businessCase}</p>
            <AssessmentList title="Requirements" items={assessment.requirements} />
          </details>
          {assessment.evidence.length > 0 && (
            <details className={styles.history} data-testid="document-findings">
              <summary>Document findings ({assessment.evidence.length})</summary>
              {assessment.evidence.map(({ attachmentId, page, quote, finding }, index) => {
                const source = files.find((file) => file.attachmentId === attachmentId && file.status === 'included');
                return (
                  <figure key={`${attachmentId}-${index}`} className={styles.finding}>
                    <figcaption>
                      <strong>{finding}</strong>
                      <span className={styles.hint}>
                        {source?.fileName ?? 'Source unavailable'}
                        {page != null && ` · Page ${page}`}
                      </span>
                    </figcaption>
                    <blockquote>{quote}</blockquote>
                  </figure>
                );
              })}
            </details>
          )}
        </>
      )}
      <details className={styles.history}>
        <summary>Technical approach, delivery and costs</summary>
        <dl className={styles.summaryGrid}>
          <dt>Approach</dt>
          <dd>{DELIVERY_LABELS[deliveryApproach] ?? 'Not specified'}</dd>
          <dt>Recommended path</dt>
          <dd>{LANE_LABELS[recommendedLane] ?? 'Not specified'}</dd>
          {assessment && (
            <>
              <dt>Technical approach</dt>
              <dd>{assessment.technicalApproach}</dd>
              <dt>Alternatives</dt>
              <dd>{assessment.alternatives}</dd>
              <dt>Delivery plan</dt>
              <dd>{assessment.deliveryPlan}</dd>
              <dt>Financial analysis</dt>
              <dd>{assessment.financialAnalysis}</dd>
            </>
          )}
          {evaluation.existingOverlap && (
            <>
              <dt>Existing solutions</dt>
              <dd>{evaluation.existingOverlap}</dd>
            </>
          )}
          {evaluation.reuseOpportunity && (
            <>
              <dt>What to reuse</dt>
              <dd>{evaluation.reuseOpportunity}</dd>
            </>
          )}
        </dl>
      </details>
      {assessment && (
        <details className={styles.history}>
          <summary>Risks and assumptions</summary>
          <div className={styles.assessmentLists}>
            <AssessmentList title="Risks" items={assessment.risks} />
            <AssessmentList title="Assumptions" items={assessment.assumptions} />
          </div>
        </details>
      )}
      <details className={styles.history}>
        <summary>Technical and operational details</summary>
        <dl className={styles.summaryGrid}>
          <dt>Audience</dt>
          <dd>{AUDIENCE_LABELS[evaluation.audience] ?? 'Not specified'}</dd>
          <dt>Hosting</dt>
          <dd>{HOSTING_LABELS[hostingRecommendation] ?? 'Not specified'}</dd>
          <dt>Operational owner</dt>
          <dd>{evaluation.operationalOwner || 'Not specified'}</dd>
          <dt>Tools</dt>
          <dd>{evaluation.recommendedTooling?.join(', ') || 'Not specified'}</dd>
          <dt>Technology change</dt>
          <dd>{evaluation.techVelocity}</dd>
          <dt>Benefit of a native solution</dt>
          <dd>{evaluation.nativeBenefit}</dd>
          <dt>Data leaves the tenant</dt>
          <dd>{evaluation.dataLeavesTenant ? 'Yes' : 'No'}</dd>
          <dt>Design interview</dt>
          <dd>{evaluation.entersInterviewFlow ? 'Recommended' : 'Not recommended'}</dd>
        </dl>
      </details>
    </div>
  );
};

interface EvaluationRunProps {
  run: EvaluationRunView;
  open: boolean;
  showQuestions: boolean;
}

/** Only the run snapshot describes prior file use. Current approval can change independently. */
export const EvaluationRun: React.FC<EvaluationRunProps> = ({ run, open, showQuestions }) => {
  const evaluation = run.result?.evaluation;
  const completed = run.status === 'draft_ready' || run.status === 'clarification_needed';
  const inFlight = run.status === 'pending' || run.status === 'running';
  const status = evaluation && run.status === 'failed' ? 'assessment_ready' : run.status;
  return (
    <details className={styles.history} open={open && !evaluation} data-testid="evaluation-run">
      <summary>
        {evaluation && 'Full evaluation · '}
        Attempt {run.attemptNumber}: <span data-testid="evaluation-run-status">{EVALUATION_STATUS_LABELS[status]}</span> (
        {formatDate(run.createdAt)})
      </summary>
      {!open && run.status === 'failed' && <p className={styles.hint}>{evaluationIssue(run)}</p>}
      <h4 className={styles.subheading}>
        {run.retryProposalFrom ? 'Attachments used in the saved assessment' : 'Attachments for this attempt'}
      </h4>
      {run.fileContext.length > 0 ? (
        <ul className={styles.bulletList} data-testid="evaluation-file-context">
          {run.fileContext.map((file) => (
            <li key={file.attachmentId}>
              <strong>{file.fileName}:</strong>{' '}
              {file.status === 'included'
                ? `${completed || evaluation || run.errorCategory === 'invalid-output' ? 'sent to AI as reference text' : 'prepared as reference text'}${file.truncated ? ' (shortened to fit)' : ''}`
                : `not reviewed by AI. ${FILE_OMISSION_TEXT[file.reason]}`}
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.hint}>
          {!run.allowFileText
            ? 'Evaluation without attachment text.'
            : inFlight
              ? 'Waiting for file details.'
              : 'No file details recorded.'}
        </p>
      )}
      {evaluation && !inFlight ? (
        <EvaluationSummary evaluation={evaluation} files={run.fileContext} preliminary={run.status === 'clarification_needed'} />
      ) : (
        completed && <p className={styles.notice}>This attempt has no recorded summary or rationale.</p>
      )}
      {showQuestions && <AssessmentList title="Questions for the requester" items={evaluationQuestions(run)} />}
      {run.result?.draftApplied === false && run.result.notAppliedReason && (
        <p className={styles.notice}>
          {NOT_APPLIED_TEXT[run.result.notAppliedReason] ?? 'This result did not replace the draft.'}
        </p>
      )}
      {run.result?.notAppliedReason === 'manual-draft' && run.result.proposal && (
        <details className={styles.history}>
          <summary>View the AI proposal separately</summary>
          <ProposalView proposal={run.result.proposal} data-testid="unapplied-proposal" />
        </details>
      )}
    </details>
  );
};
