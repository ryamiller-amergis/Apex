import React, { useState } from 'react';
import type {
  ProductProposalContent,
  ProposalRecommendation,
} from '../../../shared/types/productRequestProposal';
import { ProposalComparison, ProposalMetrics } from './ProposalComparison';
import styles from './RequestAProduct.module.css';
import sheet from './ProposalView.module.css';

export const RECOMMENDATION_LABELS: Record<ProposalRecommendation, string> = {
  build: 'Build',
  'rent-and-wrap': 'Rent and wrap',
  rent: 'Rent',
  buy: 'Buy',
  decline: 'Decline',
  'needs-clarification': 'Needs clarification',
};

export const sections = {
  summary: {
    title: 'Executive summary',
    fields: ['summary', 'solutionName', 'recommendation', 'highlights'],
  },
  outcome: { title: 'What the team needs', fields: ['outcome'] },
  options: { title: 'Why this approach', fields: ['rationale', 'options'] },
  approach: { title: 'How it will work', fields: ['approach'] },
  scope: { title: 'Scope', fields: ['scopeIncluded', 'scopeExcluded'] },
  phases: { title: 'Delivery plan', fields: ['phases', 'delivery'] },
  estimates: {
    title: 'Time and cost',
    fields: ['deliveryTime', 'oneTimeCost', 'recurringCost'],
  },
  risks: {
    title: 'Risks and assumptions',
    fields: ['dependencies', 'risks', 'assumptions'],
  },
  decision: {
    title: 'Decision requested',
    fields: ['projectDecision', 'nextStep', 'actionOwner', 'successCriteria'],
  },
} satisfies Record<
  string,
  { title: string; fields: (keyof ProductProposalContent)[] }
>;
export type ProposalSection = keyof typeof sections;

export function changedSections(
  before: ProductProposalContent,
  after: ProductProposalContent
) {
  return (Object.keys(sections) as ProposalSection[]).filter((key) =>
    sections[key].fields.some(
      (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field])
    )
  );
}

const List: React.FC<{ items: string[]; title?: string }> = ({
  items,
  title,
}) =>
  !items.length ? null : (
    <div>
      {title && <strong>{title}</strong>}
      <ul className={styles.bulletList}>
        {items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </div>
  );

const Steps: React.FC<{
  items: { name: string; body: React.ReactNode }[];
  label: string;
  timeline?: boolean;
}> = ({ items, label, timeline }) => {
  const [index, setIndex] = useState(0);
  const active = items[index] ? index : 0;
  if (!items.length) return null;
  if (items.length === 1)
    return (
      <div>
        <strong>{items[0].name}</strong>
        {items[0].body}
      </div>
    );
  return (
    <>
      <div
        className={timeline ? sheet.timeline : sheet.flow}
        role="group"
        aria-label={label}
      >
        {items.map(({ name }, i) => (
          <button
            type="button"
            key={i}
            aria-pressed={i === active}
            onClick={() => setIndex(i)}
            data-testid={`proposal-step-${i}`}
          >
            <small>
              {timeline && 'Phase '}
              {String(i + 1).padStart(2, '0')}
              {!timeline && i < items.length - 1 && (
                <span aria-hidden="true"> →</span>
              )}
            </small>
            {name}
          </button>
        ))}
      </div>
      <div className={sheet.explanation} aria-live="polite">
        {items[active].body}
      </div>
    </>
  );
};

interface ProposalViewProps {
  proposal: ProductProposalContent;
  'data-testid'?: string;
  onEdit?: (section: ProposalSection) => void;
  changed?: ProposalSection[];
  editor?: { section: ProposalSection; form: React.ReactNode };
  requirements?: React.ReactNode;
}

/** The same versioned content drives editing, preview, requester review and history. */
export const ProposalView: React.FC<ProposalViewProps> = ({
  proposal: p,
  'data-testid': testId,
  onEdit,
  changed,
  editor,
  requirements,
}) => {
  const [years, setYears] = useState<1 | 3>(3);
  const decline = p.recommendation === 'decline';
  const recommendation = RECOMMENDATION_LABELS[p.recommendation];
  const hasOptions = !!p.options?.length;
  const lead = p.solutionName && p.summary;
  const period = { years, onYears: setYears };

  const section = (
    key: ProposalSection,
    body: React.ReactNode,
    heading?: React.ReactNode
  ) => {
    const modified = changed?.includes(key);
    const editing = editor?.section === key;
    if (!body && !modified && !editing) return null;
    const { title } = sections[key];
    const collapsible = key === 'outcome' || key === 'scope' || key === 'risks';
    return (
      <section className={sheet[key]} data-changed={modified || undefined}>
        <div className={sheet.split}>
          {body && collapsible && !editing ? (
            <details className={sheet.notes} open={modified}>
              <summary>{title}</summary>
              {body}
            </details>
          ) : (
            (heading ?? <h3>{title}</h3>)
          )}
          {modified && (
            <span className={sheet.eyebrow}>
              {body ? 'Changed' : 'Removed'}
            </span>
          )}
          {onEdit && !editor && (
            <button
              className={sheet.link}
              type="button"
              aria-label={`Edit ${title.toLowerCase()}`}
              onClick={() => onEdit(key)}
              data-testid={`proposal-edit-section-${key}`}
            >
              Edit
            </button>
          )}
        </div>
        {editing ? editor.form : !collapsible && body}
      </section>
    );
  };

  return (
    <article className={sheet.document} data-testid={testId ?? 'proposal-view'}>
      {section(
        'summary',
        <>
          <h2>{p.solutionName || p.summary || recommendation}</h2>
          {(lead || hasOptions) && (
            <p className={sheet.lead}>{lead || p.rationale}</p>
          )}
          {!!p.highlights?.length && (
            <dl className={sheet.facts}>
              {p.highlights.map(({ label, value }, i) => (
                <div key={i}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
        </>,
        <span className={sheet.eyebrow} data-testid="proposal-recommendation">
          Recommendation · {recommendation}
        </span>
      )}
      {!hasOptions &&
        section('options', <p className={sheet.lead}>{p.rationale || '—'}</p>)}
      {section(
        'outcome',
        <p data-testid="proposal-outcome">{p.outcome || '—'}</p>
      )}
      {section(
        'estimates',
        !decline && (
          <ProposalMetrics
            proposal={p}
            {...period}
            changed={changed?.includes('estimates')}
          />
        ),
        <span className={sheet.eyebrow}>Time and cost</span>
      )}
      {section(
        'decision',
        <>
          <strong>{p.nextStep || '—'}</strong>
          {p.successCriteria && <p>Success: {p.successCriteria}</p>}
          <small data-testid="proposal-project-decision">
            {p.projectDecision.decision === 'new-project'
              ? 'New Azure DevOps project proposed'
              : 'No new project'}
            {p.projectDecision.reason && ` · ${p.projectDecision.reason}`}
          </small>
        </>,
        <span className={sheet.eyebrow}>
          {p.actionOwner && `${p.actionOwner} · `}Next step
        </span>
      )}
      {hasOptions &&
        section(
          'options',
          <>
            {lead &&
              (decline || p.recommendation === 'needs-clarification') && (
                <p>{p.rationale}</p>
              )}
            <ProposalComparison
              proposal={p}
              recommendation={recommendation}
              {...period}
              changed={changed?.includes('options')}
            />
          </>,
          <span className={sheet.eyebrow}>Why this approach</span>
        )}
      {section(
        'approach',
        !!p.approach?.length && (
          <Steps
            label="Solution"
            items={p.approach.map((a) => ({
              name: a.name,
              body: <p>{a.description}</p>,
            }))}
          />
        )
      )}
      {section(
        'phases',
        !!p.phases.length && (
          <Steps
            timeline
            label="Delivery phases"
            items={p.phases.map((a) => ({
              name: a.name,
              body: <List items={a.deliverables} />,
            }))}
          />
        )
      )}
      {section(
        'scope',
        !!(p.scopeIncluded.length || p.scopeExcluded.length) && (
          <div className={sheet.columns}>
            <List title="Included" items={p.scopeIncluded} />
            <List title="Not included" items={p.scopeExcluded} />
          </div>
        )
      )}
      {requirements}
      {section(
        'risks',
        !!(p.risks.length || p.dependencies.length || p.assumptions.length) && (
          <div className={sheet.columns}>
            <List title="Risks" items={p.risks} />
            <List title="Dependencies" items={p.dependencies} />
            <List title="Assumptions" items={p.assumptions} />
          </div>
        )
      )}
    </article>
  );
};
