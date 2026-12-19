import { useState } from 'react';
import type { IntakeEvaluation } from '../../../shared/types/productRequestEvaluation';
import type { ProductProposalContent } from '../../../shared/types/productRequestProposal';
import { formatCost, formatDuration } from '../../../shared/utils/productRequestProposal';
import type { AdminRequestView, EvaluationRunView } from '../../hooks/useProductRequestAdmin';
import { RECOMMENDATION_LABELS } from './ProposalView';
import styles from './RequestAProduct.module.css';
import sheet from './ProposalView.module.css';

function excerpt(value: string, limit: number) {
  const text = value.replace(/\s*\[P\d+[^\]]*\]/g, '').trim();
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit);
  const end = prefix.lastIndexOf('. ');
  const space = prefix.lastIndexOf(' ');
  return end > 45 ? prefix.slice(0, end + 1) : `${prefix.slice(0, space > 0 ? space : limit)}…`;
}

// Older evaluations have prose instead of option cards. Preserve the wording
// and split only explicitly numbered alternatives, never infer costs or scores.
function comparison(evaluation: IntakeEvaluation) {
  if (evaluation.decision) return evaluation.decision.options;
  const text = evaluation.assessment?.alternatives?.trim() ?? '';
  if (!text.startsWith('(1)')) return [];
  const parts = text.split(/(?:^|\s)\(\d+\)\s+/).filter(Boolean);
  if (parts.length < 2) return [];
  return parts.slice(0, 3).map((part, index) => {
    const colon = part.indexOf(':');
    const named = colon > 0 && colon < 80;
    const [benefit, tradeoff = ''] = (named ? part.slice(colon + 1) : part).split(
      /(?=Challenges include|Trade-?offs?:|Disadvantages:)/i,
    );
    return { name: named ? part.slice(0, colon) : `Option ${index + 1}`, benefit, tradeoff };
  });
}

function DraftEstimates({ proposal }: { proposal: ProductProposalContent }) {
  if (proposal.recommendation === 'decline') return null;
  const { deliveryTime, oneTimeCost, recurringCost, phases } = proposal;
  return (
    <div data-testid="decision-estimates">
      <h3 className={styles.subheading}>Draft estimates</h3>
      <div className={styles.estimateGrid}>
        {[
          { label: 'Delivery', estimate: deliveryTime, value: formatDuration(deliveryTime) },
          { label: 'One-time cost', estimate: oneTimeCost, value: formatCost(oneTimeCost) },
          { label: 'Recurring cost', estimate: recurringCost, value: formatCost(recurringCost) },
        ].map(({ label, estimate, value }) => (
          <details key={label} className={styles.estimate}>
            <summary>
              {label}
              <strong>
                {estimate.status === 'estimated'
                  ? value
                  : estimate.status === 'not-estimated'
                    ? 'Not yet estimated'
                    : 'Not applicable'}
              </strong>
            </summary>
            <p>{estimate.status === 'estimated' ? estimate.basis : value}</p>
          </details>
        ))}
      </div>
      {phases.length > 0 && (
        <ol className={styles.timeline} aria-label="Delivery phases">
          {phases.map((phase, index) => (
            <li key={index}>
              <details>
                <summary>{phase.name || `Phase ${index + 1}`}</summary>
                <ul className={styles.bulletList}>
                  {phase.deliverables.map((text, i) => (
                    <li key={i}>{text}</li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

interface DecisionCanvasProps {
  data: AdminRequestView;
  run: EvaluationRunView;
  evaluation: IntakeEvaluation;
}

export function DecisionCanvas({ data, run, evaluation }: DecisionCanvasProps) {
  const [selection, setSelection] = useState(0);
  const { assessment, decision, verdict, confidence, risk, priority } = evaluation;
  const discovery = verdict === 'needs-clarification';
  const options = comparison(evaluation);
  const active = options[selection] ?? options[0];
  const evidence = assessment?.evidence ?? [];
  const sources = run.fileContext.filter((file) => file.status === 'included');
  const figures = evidence.filter(({ finding }) => /(?:[$€£]\s*\d|\b(?:USD|EUR|GBP)\s*\d)/i.test(finding)).slice(0, 2);
  const draft = run.result?.draftApplied && data.draft?.fromAi ? data.draft.content : undefined;
  const nextStep =
    decision?.nextStep ||
    draft?.nextStep ||
    (discovery
      ? 'Compare the options and confirm the business decision before committing to delivery.'
      : verdict === 'decline'
        ? 'Review the rationale before declining the request.'
        : 'Check scope, costs and assumptions before sharing a proposal.');
  return (
    <article className={sheet.document} aria-labelledby="decision-heading" data-testid="decision-canvas">
      <section className={sheet.summary}>
        <span className={sheet.eyebrow}>{discovery ? 'Open decision' : 'Recommended direction'}</span>
        <h2 id="decision-heading">
          {discovery ? 'Compare the options before committing' : RECOMMENDATION_LABELS[verdict]}
        </h2>
        <p className={sheet.lead}>{evaluation.buildBuyRentSummary || evaluation.rationale}</p>
        <dl className={sheet.facts}>
          {['budget', 'targetDate'].map((key) => {
            const value = data.answers[key];
            if (typeof value !== 'string' || !value.trim()) return null;
            return (
              <div key={key}>
                <dt>{key === 'budget' ? 'Requested budget' : 'Target date'}</dt>
                <dd>{value}</dd>
              </div>
            );
          })}
        </dl>
        <dl className={sheet.numbers}>
          <div>
            <dt>Options</dt>
            <dd>{options.length || 'Open'}</dd>
          </div>
          <div>
            <dt>Confidence</dt>
            <dd>{confidence}</dd>
          </div>
          <div>
            <dt>Risk · {priority} priority</dt>
            <dd>{risk}</dd>
          </div>
          <div>
            <dt>{sources.length ? `${sources.length} of ${run.fileContext.length} files` : 'Sources'}</dt>
            <dd>{sources.length ? `${evidence.length} citations` : 'Intake only'}</dd>
          </div>
        </dl>
      </section>
      <section className={sheet.decision}>
        <span className={sheet.eyebrow}>Next step</span>
        <strong>{nextStep}</strong>
        {discovery && evaluation.clarifyingQuestions?.[0] && (
          <p>
            <b>Open question:</b> {evaluation.clarifyingQuestions[0]}
          </p>
        )}
        {discovery && (
          <small>No proposal has been prepared. Review the options privately before asking the requester.</small>
        )}
      </section>
      {active && (
        <section className={sheet.options}>
          <h3>Options to compare</h3>
          <table className={sheet.comparison} aria-label="Options to compare">
            <thead>
              <tr>
                <th scope="col">Approach</th>
                <th scope="col">Benefit</th>
                <th scope="col">Tradeoff</th>
              </tr>
            </thead>
            <tbody>
              {options.map((option, index) => (
                <tr key={index} data-selected={active === option || undefined}>
                  <th scope="row">
                    <button
                      type="button"
                      aria-pressed={active === option}
                      onClick={() => setSelection(index)}
                      data-testid={`decision-canvas-option-${index}`}
                    >
                      {option.name}
                    </button>
                  </th>
                  <td>{excerpt(option.benefit, 115)}</td>
                  <td>{option.tradeoff ? excerpt(option.tradeoff, 115) : 'Verify during review'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className={sheet.inspector} aria-live="polite">
            <strong>{active.name}</strong>
            <p>{active.benefit}</p>
            {active.tradeoff && <small>{active.tradeoff}</small>}
          </div>
        </section>
      )}
      {assessment?.financialAnalysis && (
        <section className={sheet.approach}>
          <h3>Cost and business impact</h3>
          <p>{assessment.financialAnalysis}</p>
          {discovery && <small>These are assessment findings, not a priced proposal.</small>}
        </section>
      )}
      {assessment?.citationReview && (
        <p className={styles.notice}>Check unmatched references in the full evaluation before sending a proposal.</p>
      )}
      {figures.length > 0 && (
        <div className={styles.figures}>
          {figures.map(({ finding, attachmentId, page, quote }, index) => (
            <details key={index}>
              <summary>{excerpt(finding, 185)}</summary>
              <p className={styles.hint}>
                {sources.find((file) => file.attachmentId === attachmentId)?.fileName ?? 'Source unavailable'}
                {page != null && ` · Page ${page}`}
              </p>
              <blockquote>{quote}</blockquote>
            </details>
          ))}
        </div>
      )}
      {assessment?.deliveryPlan && (
        <details className={sheet.notes}>
          <summary>Delivery and dependencies</summary>
          <p>{assessment.deliveryPlan}</p>
          <p>{assessment.technicalApproach}</p>
        </details>
      )}
      {draft && <DraftEstimates proposal={draft} />}
      {decision && decision.internalChecks.length > 0 && (
        <details className={styles.checks}>
          <summary>Platform team checks ({decision.internalChecks.length})</summary>
          <ul className={styles.bulletList}>
            {decision.internalChecks.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </details>
      )}
    </article>
  );
}
