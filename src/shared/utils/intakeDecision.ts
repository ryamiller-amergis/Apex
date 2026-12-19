import type { DecisionDocument, DecisionPreview } from '../types/intakeDecisionPreview';
import type { FileContextLabel, IntakeEvaluation } from '../types/productRequestEvaluation';
import type { ProductProposalContent, ProposalOption, ProposalRecommendation } from '../types/productRequestProposal';
import { estimateDelivery, validRoadmap } from './deliveryPlan';
import { formatCost, formatDuration } from './productRequestProposal';

type Option = DecisionDocument['options'][number];
type Items = DecisionDocument['sections'][number]['items'];

const paths: Record<ProposalRecommendation, Option['path']> = {
  build: 'Build',
  buy: 'Buy',
  rent: 'Rent',
  'rent-and-wrap': 'Hybrid',
  'needs-clarification': 'Review',
  decline: 'Decline',
};

// The kind is free text. Never infer a verdict from an option's name or description.
function alternativePath(kind?: string): Option['path'] {
  switch (kind?.trim().toLowerCase()) {
    case 'reuse': return 'Reuse';
    case 'build': return 'Build';
    case 'buy': return 'Buy';
    case 'rent': return 'Rent';
    case 'rent-and-wrap':
    case 'rent and wrap':
    case 'hybrid': return 'Hybrid';
    case 'defer': return 'Defer';
    default: return 'Alternative';
  }
}

function option(row: ProposalOption, path: Option['path']): Option {
  const { name, benefit, tradeoff, deliveryTime, oneTimeCost, recurringCost } = row;
  const once = oneTimeCost?.status === 'estimated' ? oneTimeCost.range : undefined;
  const recurring = recurringCost?.status === 'estimated' ? recurringCost.range : undefined;
  // OpenUI has one currency per row. Keep mixed amounts in the basis, never in a combined total.
  const mixed = once && recurring && once.currency !== recurring.currency;
  const currency = mixed ? '' : (once?.currency ?? recurring?.currency ?? '');
  const periods = recurring?.interval === 'monthly' ? 12 : 1;
  // An explicit exclusion contributes nothing to a known price. Missing estimates stay empty.
  const setup = once ? [once.min, once.max] : oneTimeCost?.status === 'not-applicable' ? [0, 0] : [];
  const annual = recurring
    ? [recurring.min * periods, recurring.max * periods]
    : recurringCost?.status === 'not-applicable' ? [0, 0] : [];
  const basis = [
    deliveryTime?.status === 'estimated' && `Time: ${deliveryTime.basis}`,
    oneTimeCost && `Setup: ${formatCost(oneTimeCost)}`,
    oneTimeCost?.status === 'estimated' && oneTimeCost.basis,
    recurringCost && `Recurring: ${formatCost(recurringCost)}`,
    recurringCost?.status === 'estimated' && recurringCost.basis,
    mixed && 'No combined total for different currencies.',
  ].filter(Boolean).join(' ');
  return {
    name, path, benefit, tradeoff, currency,
    time: deliveryTime ? formatDuration(deliveryTime) : 'Not yet estimated',
    setup: currency ? setup : [],
    annual: currency ? annual : [],
    basis: basis || 'Not yet estimated',
  };
}

// Layout references are positional. Empty sections must not shift the following slots.
function sections(approach: Items, phases: Items, risks: string[], assumptions: string[]): DecisionDocument['sections'] {
  const notes = (label: string, values: string[]) =>
    values.filter((value) => value.trim()).map((detail, i) => ({ label: `${label} ${i + 1}`, detail }));
  return [
    { kind: 'steps', title: 'Approach', items: approach },
    { kind: 'steps', title: 'Delivery phases', items: phases },
    { kind: 'checks', title: 'Risks', items: notes('Risk', risks) },
    { kind: 'list', title: 'Assumptions', items: notes('Assumption', assumptions) },
  ];
}

/** Join the private estimates to their deliverables only while the saved phases still match. */
export function savedDelivery(proposal?: ProductProposalContent | null) {
  if (!proposal?.delivery?.stages.length) return null;
  const { delivery: plan, phases } = proposal;
  if (!validRoadmap(plan, phases)) return null;
  const { stages, mvp, launch } = estimateDelivery(plan);
  return {
    mvp, launch,
    developers: plan.developers,
    contingency: plan.contingency,
    architecture: plan.architecture,
    coverage: plan.coverage,
    milestones: stages.map((stage, index) => ({
      ...stage,
      upperHours: Math.ceil(stage.hours * (1 + plan.contingency / 100)),
      deliverables: phases[index].deliverables,
    })),
  };
}

function draftDocument(draft: ProductProposalContent): DecisionDocument {
  const path = paths[draft.recommendation];
  const name = draft.solutionName || (path === 'Review' ? 'Needs clarification' : path);
  return {
    recommendation: draft.solutionName || draft.summary || name,
    reason: draft.solutionName && draft.summary ? draft.summary : draft.rationale,
    owner: draft.actionOwner ?? '',
    action: draft.nextStep,
    success: draft.successCriteria ?? '',
    changeIf: '',
    options: [
      option({ ...draft, name, benefit: draft.outcome, tradeoff: draft.rationale }, path),
      ...(draft.options ?? []).map((row) => option(row, alternativePath(row.kind))),
    ],
    sections: sections(
      (draft.approach ?? []).map(({ name, description }) => ({ label: name, detail: description })),
      draft.phases.map(({ name, deliverables }) => ({ label: name, detail: deliverables.join(' · ') })),
      draft.risks,
      draft.assumptions,
    ),
    citations: [],
  };
}

function evaluationDocument(evaluation: IntakeEvaluation): DecisionDocument {
  const { assessment, decision, verdict, rationale, buildBuyRentSummary } = evaluation;
  const path = paths[verdict];
  const name = path === 'Review' ? 'Needs clarification' : path;
  const text = (label: string, detail?: string) => detail?.trim() ? [{ label, detail }] : [];
  return {
    recommendation: buildBuyRentSummary || name,
    reason: rationale,
    owner: evaluation.operationalOwner,
    action: decision?.nextStep || evaluation.clarifyingQuestions.join(' '),
    success: '',
    changeIf: decision?.nextStep ? evaluation.clarifyingQuestions.join(' ') : '',
    options: [
      {
        ...option({ name, benefit: assessment?.businessCase || buildBuyRentSummary, tradeoff: rationale }, path),
        // Assessment prose may include budgets or savings. It is not a structured price.
        basis: assessment?.financialAnalysis || 'Not yet estimated',
      },
      ...(decision?.options ?? []).map((row) => option(row, 'Alternative')),
    ],
    sections: sections(
      text('Technical approach', assessment?.technicalApproach),
      text('Delivery plan', assessment?.deliveryPlan),
      assessment?.risks ?? [],
      assessment?.assumptions ?? [],
    ),
    citations: [],
  };
}

/** Project the current saved review into the private canvas without requesting a new decision. */
export function savedDecision(input: {
  evaluation?: IntakeEvaluation;
  draft?: ProductProposalContent | null;
  files: FileContextLabel[];
  fileTextApproved: boolean;
}): DecisionPreview | null {
  const { draft, evaluation, files, fileTextApproved } = input;
  const document = draft ? draftDocument(draft) : evaluation ? evaluationDocument(evaluation) : null;
  if (!document) return null;
  // Only layout and verified references carry over when a reviewer changes the draft.
  if (evaluation?.canvasLayout) document.layout = [...evaluation.canvasLayout];
  const preview: DecisionPreview = { document, files: [], sources: [], warnings: [] };
  if (!fileTextApproved) return preview;

  const included = new Map<string, string>();
  for (const file of files) {
    if (file.status !== 'included') continue;
    included.set(file.attachmentId, file.fileName);
    preview.files.push(file.fileName + (file.truncated ? ' (shortened)' : ''));
  }
  for (const { attachmentId, page, quote, finding } of evaluation?.assessment?.evidence ?? []) {
    const fileName = included.get(attachmentId);
    if (!fileName || !quote.trim() || !finding.trim()) continue;
    const id = `evidence-${preview.sources.length + 1}`;
    const label = fileName + (page == null ? '' : ` · p. ${page}`);
    preview.sources.push({ id, label, excerpt: quote });
    document.citations.push({ id, finding });
  }
  if (included.size && !preview.sources.length) preview.warnings.push('No matching file citations. Check the originals.');
  return preview;
}
