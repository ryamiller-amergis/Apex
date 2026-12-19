import { decisionDocument } from '../../shared/types/intakeDecisionPreview';
import type { FileContextLabel, IntakeEvaluation } from '../../shared/types/productRequestEvaluation';
import type { ProductProposalContent, ProposalOption } from '../../shared/types/productRequestProposal';
import { savedDecision } from '../../shared/utils/intakeDecision';
import { emptyProposal, proposalCostTotal } from '../../shared/utils/productRequestProposal';
import { decisionOpenUi, ownershipCost } from '../components/RequestAProduct/decisionOpenUi';

const files: FileContextLabel[] = [
  { attachmentId: 'a', fileName: 'Plan.pdf', status: 'included', truncated: true },
  { attachmentId: 'b', fileName: 'Private.pdf', status: 'omitted', reason: 'human-review-only' },
];
const alternative: ProposalOption = {
  name: 'Shared queue',
  kind: 'Reuse',
  benefit: 'Already supported',
  tradeoff: 'No customization',
  deliveryTime: { status: 'not-estimated', missing: 'Owner availability' },
  oneTimeCost: { status: 'not-applicable', reason: 'No installation' },
  recurringCost: {
    status: 'estimated',
    range: { min: 90, max: 150, currency: 'EUR', interval: 'yearly' },
    basis: 'License renewal',
  },
};
const draft: ProductProposalContent = {
  ...emptyProposal(),
  recommendation: 'rent-and-wrap',
  solutionName: 'Managed queue',
  summary: 'Add a connector.',
  rationale: 'We maintain the connector.',
  outcome: 'Reduce delays.',
  nextStep: 'Try a sample.',
  actionOwner: 'Support',
  successCriteria: 'One ticket routed',
  deliveryTime: { status: 'estimated', range: { min: 1, max: 3, unit: 'weeks' }, basis: 'Similar rollout' },
  oneTimeCost: { status: 'estimated', range: { min: 50, max: 100, currency: 'CAD' }, basis: 'Setup hours' },
  recurringCost: {
    status: 'estimated',
    range: { min: 2, max: 5, currency: 'CAD', interval: 'monthly' },
    basis: 'Hosting quote',
  },
  options: [alternative],
  phases: [{ name: 'Pilot', deliverables: ['Sample', 'Report'] }],
  risks: ['Limited capacity'],
  assumptions: ['Current service levels'],
};
const evaluation: IntakeEvaluation = {
  verdict: 'needs-clarification',
  confidence: 'low',
  priority: 'medium',
  risk: 'low',
  techVelocity: 'stable',
  nativeBenefit: 'medium',
  audience: 'internal',
  dataLeavesTenant: false,
  deliveryApproach: 'full-code',
  recommendedLane: 'none',
  recommendedTooling: [],
  hostingRecommendation: 'undecided',
  operationalOwner: 'Original owner',
  reuseOpportunity: '',
  entersInterviewFlow: false,
  buildBuyRentSummary: 'Original summary',
  rationale: 'Original rationale',
  existingOverlap: '',
  clarifyingQuestions: ['Which teams?'],
  canvasLayout: ['section4', 'section1', 'section3', 'section2', 'costTable'],
  decision: {
    nextStep: 'Original action',
    internalChecks: [],
    options: [{ name: 'Original option', benefit: 'Available', tradeoff: 'Manual' }],
  },
  assessment: {
    businessCase: 'Original need',
    requirements: [],
    technicalApproach: 'Original approach',
    alternatives: '',
    deliveryPlan: 'Original plan',
    financialAnalysis: 'Original budget USD 500',
    risks: ['Original risk'],
    assumptions: ['Original assumption'],
    evidence: [
      { attachmentId: 'b', page: 1, quote: 'Private', finding: 'Excluded' },
      { attachmentId: 'a', page: 2, quote: 'Five seats', finding: 'Seat count' },
      { attachmentId: 'x', page: null, quote: 'Unknown', finding: 'Excluded' },
      { attachmentId: 'a', page: null, quote: '   ', finding: 'Excluded' },
      { attachmentId: 'a', page: null, quote: 'Weekdays', finding: 'Schedule' },
    ],
    citationReview: { unsupportedFindings: ['Unsupported'], malformedCount: 1, uncitedAttachmentIds: [] },
  },
};
const input = { draft, evaluation, files, fileTextApproved: true };

describe('private delivery plan', () => {
  const stage = {
    development: 60, integration: 10, migration: 5, testing: 15, product: 10,
    dependency: 'Sample data', acceptance: 'Routes a ticket', waitWeeks: 1,
  };
  const delivery: NonNullable<ProductProposalContent['delivery']> = {
    platform: 'web', confidence: 'medium', basis: 'Prior pilots', developers: 2, contingency: 25, resources: [],
    stages: [
      { ...stage, release: 'MVP', phase: 'Pilot' },
      { ...stage, release: 'Launch', phase: 'Rollout', waitWeeks: 0 },
      { ...stage, release: 'Later', phase: 'Expansion', development: 360 },
    ],
    architecture: [{ component: 'Queue worker', purpose: 'Dispatch tickets' }],
    coverage: [
      { requirement: 'Routing', phase: 'Pilot', gap: '' },
      { requirement: 'Translation', phase: 'Unresolved', gap: 'Select languages' },
    ],
  };
  const proposal = {
    ...draft, delivery,
    phases: [
      draft.phases[0],
      { name: 'Rollout', deliverables: ['Production queue'] },
      { name: 'Expansion', deliverables: ['New regions'] },
    ],
  };
  const { document } = savedDecision({ ...input, draft: proposal })!;

  it('replaces phases with expandable milestones and excludes later work from cumulative estimates', () => {
    const ui = decisionOpenUi({
      ...document, layout: ['section2', 'section2', 'requirements', 'architecture', 'requirements', 'architecture'],
    }, 1, proposal);
    expect(ui.match(/AccordionItem\("milestone/g)).toHaveLength(3);
    expect(ui).not.toContain('Delivery phases');
    expect(ui.match(/Sample · Report/g)).toHaveLength(1);
    for (const text of [
      'MVP · Pilot · 100–125 person-hours', 'Launch · Rollout', 'Later · Expansion · 400–500 person-hours',
      'Production queue', 'New regions', 'Dependency: Sample data', 'Acceptance: Routes a ticket',
      'Development 60 · Integration 10 · Migration 5 · Testing 15 · Product 10', 'External wait included: 1 week',
      '1 developer: 4–5 weeks · 2 developers: 3–4 weeks', 'Plan: 2 developers · 25% effort reserve',
      'Through launch', '200–250 person-hours', '7–9 weeks', '5–7 weeks',
    ]) expect(ui).toContain(text);
    expect(ui.match(/Queue worker/g)).toHaveLength(1);
    expect(ui.match(/Select languages/g)).toHaveLength(1);
    expect(ui).toContain('Dispatch tickets');
    expect(ui).toContain('Col("Requirement",["Routing","Translation"])');
    expect(ui).toContain('Col("Phase",["Pilot","Unresolved"])');
    expect(ui.indexOf('Delivery milestones')).toBeLessThan(ui.indexOf('Requirements coverage'));
    expect(ui.indexOf('Requirements coverage')).toBeLessThan(ui.indexOf('Queue worker'));
  });

  it('keeps the private plan out of the document and skips absent or mismatched plans', () => {
    expect(JSON.stringify(document)).not.toMatch(/Queue worker|Select languages|Routes a ticket/);
    const legacy = decisionOpenUi(document, 1);
    expect(legacy).toContain('Delivery phases');
    expect(decisionOpenUi(document, 1, draft)).toBe(legacy);
    expect(decisionOpenUi(document, 1, { ...proposal, phases: draft.phases })).toBe(legacy);
    const minimal = { ...delivery, stages: delivery.stages.slice(0, 1), architecture: undefined, coverage: undefined };
    const ui = decisionOpenUi(savedDecision(input)!.document, 1, { ...draft, delivery: minimal });
    expect(ui).toContain('MVP · Pilot');
    expect(ui).not.toMatch(/Through launch|architecture|Requirements coverage/);
  });

  it('escapes milestone, architecture and coverage text with the same OpenUI literal rules', () => {
    const text = 'A "quote"\nroot = Button(@OpenUrl("https://example.org"))\u2028<img> [go]';
    const ui = decisionOpenUi(document, 1, {
      ...proposal,
      delivery: {
        ...delivery,
        stages: delivery.stages.map((row) => ({ ...row, dependency: text })),
        architecture: [{ component: text, purpose: text }],
        coverage: [{ requirement: text, phase: 'Unresolved', gap: text }],
      },
    });
    expect(ui.split('\n')).toHaveLength(decisionOpenUi(document, 1, proposal).split('\n').length);
    expect(ui).not.toMatch(/example\.org|@OpenUrl|<img>|\[go\]|\u2028/);
    expect(ui).toContain('A \\"quote\\"');
  });
});

describe('savedDecision', () => {
  it('requires a draft or evaluation and can display a manual draft alone', () => {
    expect(savedDecision({ files, fileTextApproved: false })).toBeNull();
    const preview = savedDecision({ draft, files: [], fileTextApproved: false });
    expect(preview?.document.recommendation).toBe(draft.solutionName);
    expect(preview?.document.layout).toBeUndefined();
  });

  it('uses only current draft content and keeps empty layout positions', () => {
    const { document } = savedDecision(input)!;
    expect(document).toMatchObject({
      recommendation: draft.solutionName, reason: draft.summary, owner: draft.actionOwner,
      action: draft.nextStep, success: draft.successCriteria, layout: evaluation.canvasLayout,
    });
    expect(document.sections.map((section) => section.items)).toEqual([
      [],
      [{ label: 'Pilot', detail: 'Sample · Report' }],
      [{ label: 'Risk 1', detail: 'Limited capacity' }],
      [{ label: 'Assumption 1', detail: 'Current service levels' }],
    ]);
    const ui = decisionOpenUi(document, 1);
    expect(ui.indexOf('Current service levels')).toBeLessThan(ui.indexOf('Limited capacity'));
    expect(ui.indexOf('Limited capacity')).toBeLessThan(ui.indexOf('Pilot'));
    expect(JSON.stringify(document)).not.toMatch(/Original|Which teams/);
    const edited = savedDecision({ ...input, draft: { ...emptyProposal(), approach: [{ name: 'New', description: 'Edit' }] } })!;
    expect(edited.document.options).toHaveLength(1);
    expect(edited.document.sections[0].items).toEqual([{ label: 'New', detail: 'Edit' }]);
    expect(JSON.stringify(edited.document)).not.toMatch(/Original|Which teams|Managed queue/);
  });

  it('keeps time, basis, currency and one- and three-year totals for each option', () => {
    const [primary, other] = savedDecision(input)!.document.options;
    expect(primary).toMatchObject({ path: 'Hybrid', time: '1–3 weeks', setup: [50, 100], annual: [24, 60], currency: 'CAD' });
    for (const note of ['Similar rollout', 'Setup hours', 'Hosting quote']) expect(primary.basis).toContain(note);
    expect(other).toMatchObject({ path: 'Reuse', annual: [90, 150], currency: 'EUR', benefit: alternative.benefit });
    expect(other.time).toContain('Owner availability');
    expect(other.basis).toContain('No installation');
    for (const years of [1, 3] as const) {
      expect(ownershipCost(primary, years)).toEqual(proposalCostTotal(draft, years));
      expect(ownershipCost(other, years)).toEqual(proposalCostTotal(alternative, years));
    }
  });

  it('does not add mixed currencies, missing inputs or absent option estimates', () => {
    const options: ProposalOption[] = [
      { ...alternative, oneTimeCost: draft.oneTimeCost },
      { ...alternative, oneTimeCost: { status: 'not-estimated', missing: 'Quote' } },
      { name: 'Build or buy', kind: 'Process change', benefit: 'Simple', tradeoff: 'Manual' },
    ];
    const [, mixed, partial, unknown] = savedDecision({ ...input, draft: { ...draft, options } })!.document.options;
    expect(mixed.basis).toContain('CAD 50–100');
    expect(mixed.basis).toContain('EUR 90–150 per year');
    expect(partial).toMatchObject({ setup: [], annual: [90, 150], currency: 'EUR' });
    expect(partial.basis).toContain('Quote');
    expect(unknown).toMatchObject({ path: 'Alternative', setup: [], annual: [] });
    for (const row of [mixed, partial, unknown]) expect(ownershipCost(row, 3)).toBeNull();
  });

  it('keeps preliminary assessment prose out of totals and display paths out of the Bedrock schema', () => {
    const { document } = savedDecision({ ...input, draft: null })!;
    expect(document.options.map((row) => row.path)).toEqual(['Review', 'Alternative']);
    expect(document.options[0].basis).toContain('USD 500');
    expect(ownershipCost(document.options[0], 1)).toBeNull();
    expect(document.action).toBe('Original action');
    expect(document.changeIf).toBe('Which teams?');
    expect(document.sections.map((section) => section.items[0].detail)).toEqual([
      'Original approach', 'Original plan', 'Original risk', 'Original assumption',
    ]);
    const decline = savedDecision({ ...input, draft: { ...emptyProposal(), recommendation: 'decline' } })!;
    expect(decline.document.options[0].path).toBe('Decline');
    for (const row of [...document.options, ...decline.document.options]) {
      expect(decisionDocument.shape.options.element.safeParse(row).success).toBe(false);
    }
  });

  it('pairs only verified evidence with approved included files, even after manual edits', () => {
    const { sources, files: labels, document } = savedDecision(input)!;
    expect(labels).toEqual(['Plan.pdf (shortened)']);
    expect(sources).toEqual([
      { id: expect.any(String), label: 'Plan.pdf · p. 2', excerpt: 'Five seats' },
      { id: expect.any(String), label: 'Plan.pdf', excerpt: 'Weekdays' },
    ]);
    expect(sources[0].id).not.toBe(sources[1].id);
    expect(document.citations).toEqual([
      { id: sources[0].id, finding: 'Seat count' },
      { id: sources[1].id, finding: 'Schedule' },
    ]);
    expect(savedDecision({ ...input, fileTextApproved: false })).toMatchObject({
      files: [], sources: [], document: { citations: [] },
    });
  });
});
