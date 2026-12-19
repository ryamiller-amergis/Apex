import React, { useState } from 'react';
import type {
  CostRange,
  ProductProposalContent,
} from '../../../shared/types/productRequestProposal';
import {
  formatCost,
  formatDuration,
  proposalCostTotal,
} from '../../../shared/utils/productRequestProposal';
import sheet from './ProposalView.module.css';

type Estimates = Partial<
  Pick<ProductProposalContent, 'deliveryTime' | 'oneTimeCost' | 'recurringCost'>
>;
type Years = 1 | 3;

function totalLabel(total: CostRange | null, estimates: Estimates) {
  if (total)
    return formatCost({ status: 'estimated', range: total, basis: '' });
  const { oneTimeCost: setup, recurringCost: running } = estimates;
  if (
    setup?.status === 'not-applicable' &&
    running?.status === 'not-applicable'
  )
    return 'Not applicable';
  if (
    setup?.status === 'estimated' &&
    running?.status === 'estimated' &&
    setup.range.currency !== running.range.currency
  )
    return 'Different currencies';
  return 'Not yet estimated';
}

function figures({ deliveryTime, oneTimeCost, recurringCost }: Estimates) {
  return [
    [
      'one-time-cost',
      'One-time cost',
      oneTimeCost,
      oneTimeCost && formatCost(oneTimeCost),
    ],
    [
      'recurring-cost',
      'Recurring cost',
      recurringCost,
      recurringCost && formatCost(recurringCost),
    ],
    [
      'delivery-time',
      'Delivery time',
      deliveryTime,
      deliveryTime && formatDuration(deliveryTime),
    ],
  ] as const;
}

const EstimateNotes: React.FC<{
  estimates: Estimates;
  open?: boolean;
  option?: string;
}> = ({ estimates, open, option }) => (
  <details className={sheet.notes} open={open}>
    <summary>
      {option ? `Estimate details for ${option}` : 'How the estimates work'}
    </summary>
    {figures(estimates).map(([key, label, estimate, value]) => (
      <p key={key}>
        <strong>{label}:</strong> {value ?? 'Not yet estimated'}
        {estimate?.status === 'estimated' &&
          estimate.basis &&
          ` · ${estimate.basis}`}
      </p>
    ))}
  </details>
);

interface PeriodProps {
  years: Years;
  onYears: (years: Years) => void;
}

const Period: React.FC<PeriodProps> = ({ years, onYears }) => (
  <div role="group" aria-label="Cost period" className={sheet.period}>
    {([1, 3] as const).map((n) => (
      <button
        type="button"
        key={n}
        aria-pressed={years === n}
        onClick={() => onYears(n)}
        data-testid={`proposal-comparison-period-${n}`}
      >
        {n === 1 ? 'First year' : '3 years'}
      </button>
    ))}
  </div>
);

interface ProposalMetricsProps extends PeriodProps {
  proposal: ProductProposalContent;
  changed?: boolean;
}

export const ProposalMetrics: React.FC<ProposalMetricsProps> = ({
  proposal,
  years,
  onYears,
  changed,
}) => {
  const total = proposalCostTotal(proposal, years);
  return (
    <>
      <dl className={sheet.numbers}>
        {figures(proposal).map(([key, label, estimate, value]) => (
          <div key={key} data-testid={`proposal-${key}`}>
            <dt>{label}</dt>
            <dd>
              {estimate?.status === 'estimated' && value}
              {estimate?.status === 'not-estimated' && (
                <details className={sheet.notes}>
                  <summary>Not yet estimated.</summary>{' '}
                  <small>Missing: {estimate.missing}</small>
                </details>
              )}
              {estimate?.status === 'not-applicable' && (
                <details className={sheet.notes}>
                  <summary>Not applicable</summary>
                  <small>{estimate.reason}</small>
                </details>
              )}
            </dd>
          </div>
        ))}
        <div aria-live="polite" data-testid="proposal-total-cost">
          <dt>{years === 1 ? 'First-year cost' : '3-year cost'}</dt>
          <dd className={total ? undefined : sheet.unpriced}>
            {totalLabel(total, proposal)}
          </dd>
        </div>
      </dl>
      <div className={sheet.split}>
        <EstimateNotes estimates={proposal} open={changed} />
        {!proposal.options?.length && total && (
          <Period years={years} onYears={onYears} />
        )}
      </div>
    </>
  );
};

interface ProposalComparisonProps extends ProposalMetricsProps {
  recommendation: string;
}

export const ProposalComparison: React.FC<ProposalComparisonProps> = ({
  proposal,
  recommendation,
  years,
  onYears,
  changed,
}) => {
  const [selected, setSelected] = useState(0);
  const recommended = !['decline', 'needs-clarification'].includes(
    proposal.recommendation
  );
  const alternatives = proposal.options ?? [];
  const winner = {
    name: proposal.solutionName || recommendation,
    kind: proposal.solutionName ? recommendation : undefined,
    benefit: proposal.rationale,
    tradeoff: '',
    deliveryTime: proposal.deliveryTime,
    oneTimeCost: proposal.oneTimeCost,
    recurringCost: proposal.recurringCost,
  };
  const rows = (recommended ? [winner, ...alternatives] : alternatives).map(
    (option) => ({
      ...option,
      total: proposalCostTotal(option, years),
    })
  );
  const active = rows[selected] ? selected : 0;
  const totals = rows.flatMap(({ total }) => (total ? [total] : []));
  const mixed = new Set(totals.map((t) => t.currency)).size > 1;
  const scale = mixed ? 0 : Math.max(0, ...totals.map((t) => t.max));
  if (!alternatives.length) return null;
  return (
    <>
      <div className={sheet.split}>
        <h3>Cost and fit by approach</h3>
        {!!totals.length && <Period years={years} onYears={onYears} />}
      </div>
      <table className={sheet.comparison} aria-label="Cost and fit by approach">
        <thead>
          <tr>
            <th scope="col">Approach</th>
            <th scope="col">
              {years === 1 ? 'First-year cost' : '3-year cost'}
            </th>
            <th scope="col">Why consider it</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, kind, total, benefit, ...estimates }, i) => (
            <tr key={i} data-selected={i === active || undefined}>
              <th scope="row">
                <button
                  type="button"
                  aria-pressed={i === active}
                  onClick={() => setSelected(i)}
                  data-testid={`proposal-comparison-option-${i}`}
                >
                  <small>
                    {[kind, recommended && i === 0 && 'Recommended']
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  {name || `Option ${i + 1}`}
                </button>
              </th>
              <td>
                <strong>{totalLabel(total, estimates)}</strong>
                {total && scale > 0 && (
                  <span className={sheet.track} aria-hidden="true">
                    <span style={{ width: `${(total.min / scale) * 100}%` }} />
                    <span
                      style={{
                        width: `${((total.max - total.min) / scale) * 100}%`,
                      }}
                    />
                  </span>
                )}
              </td>
              <td>{benefit}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={sheet.caption}>
        {totals.length
          ? 'Totals include one-time costs and recurring costs for the selected period. '
          : ''}
        {mixed && 'Different currencies shown. No currency conversion applied.'}
        {scale > 0 &&
          'Bars start at zero. Lighter ends show the estimate range.'}
        {!totals.length &&
          'No comparable totals yet. Select an approach to review the available estimates.'}
      </p>
      <div aria-live="polite" className={sheet.inspector}>
        {rows.map(({ name, tradeoff, ...estimates }, i) => {
          if (!changed && i !== active) return null;
          const isWinner = recommended && i === 0;
          const provided = figures(estimates).filter(
            ([, , estimate]) => estimate
          );
          return (
            <div key={i}>
              <strong>{name}</strong>
              {tradeoff && <p>Tradeoff: {tradeoff}</p>}
              {isWinner && !!proposal.assumptions.length && (
                <p>Assumption: {proposal.assumptions[0]}</p>
              )}
              {!!provided.length && (
                <small>
                  {provided
                    .map(([, label, estimate, value]) => {
                      if (estimate?.status === 'not-estimated')
                        return `${label}: Not yet estimated`;
                      if (estimate?.status === 'not-applicable')
                        return `${label}: Not applicable`;
                      return `${label}: ${value}`;
                    })
                    .join(' · ')}
                </small>
              )}
              {!isWinner && !!provided.length && (
                <EstimateNotes
                  estimates={estimates}
                  open={changed}
                  option={name}
                />
              )}
            </div>
          );
        })}
      </div>
    </>
  );
};
