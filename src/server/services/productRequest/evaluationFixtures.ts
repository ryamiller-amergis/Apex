/**
 * Request a Product (V1) — fixed AI results for unit tests and E2E_MODE (UT-02, E2E-01..03).
 * No live model is called when these are used.
 */
import type { IntakeEvaluation } from '../../../shared/types/productRequestEvaluation';
import type { ProductProposalContent } from '../../../shared/types/productRequestProposal';

const baseEvaluation: IntakeEvaluation = {
  verdict: 'build',
  confidence: 'high',
  techVelocity: 'stable',
  nativeBenefit: 'high',
  audience: 'internal',
  dataLeavesTenant: false,
  priority: 'medium',
  risk: 'low',
  deliveryApproach: 'full-code',
  recommendedLane: 'committed-product',
  recommendedTooling: ['Apex'],
  hostingRecommendation: 'apex-managed-aws',
  operationalOwner: 'Apex platform team',
  reuseOpportunity: 'none',
  entersInterviewFlow: true,
  buildBuyRentSummary: 'Build: the workflow is specific to our teams and no vendor covers it.',
  rationale: 'The request is a stable internal workflow with high native benefit. No vendor tool fits the approval steps.',
  existingOverlap: 'none',
  clarifyingQuestions: [],
  assessment: {
    businessCase: 'Replace email requests with a visible queue and measure overdue requests.',
    requirements: ['Capture equipment requests', 'Route requests to approvers'],
    technicalApproach: 'Use internal identity and store approval history with each request.',
    alternatives: 'Compare a configured forms workflow with a custom internal approval queue.',
    deliveryPlan: 'Confirm approval rules, pilot with one team, then measure turnaround.',
    financialAnalysis: 'Estimate internal effort after confirming rates and recurring hosting costs.',
    risks: ['An outdated department list could delay routing.'],
    assumptions: ['Department leads own the approval rules.'],
    evidence: [],
  },
};

const buildProposal: ProductProposalContent = {
  outcome: 'Teams track equipment requests in one place with approvals.',
  recommendation: 'build',
  rationale: 'An internal build fits the approval steps. Apex can host the workflow on AWS.',
  scopeIncluded: ['Request form', 'Approval queue', 'Status notifications'],
  scopeExcluded: ['Purchasing system integration'],
  phases: [
    { name: 'Discovery', deliverables: ['Confirmed approval rules'] },
    { name: 'Build', deliverables: ['Request form', 'Approval queue'] },
  ],
  dependencies: ['Department approver list'],
  risks: ['Approver list may be out of date'],
  projectDecision: { decision: 'new-project', reason: 'The work needs its own backlog and repository.' },
  deliveryTime: {
    status: 'estimated',
    range: { min: 6, max: 10, unit: 'weeks' },
    basis: 'Two developers, based on similar internal tools.',
  },
  oneTimeCost: { status: 'not-estimated', missing: 'Staffing rates for the delivery team.' },
  recurringCost: {
    status: 'estimated',
    range: { min: 50, max: 150, currency: 'USD', interval: 'monthly' },
    basis: 'Monthly AWS hosting estimate for the pilot workload.',
  },
  assumptions: ['Two developers are available.'],
  nextStep: 'Confirm approval rules with the department.',
};

const declineProposal: ProductProposalContent = {
  outcome: 'The team keeps using the current vendor tool.',
  recommendation: 'decline',
  rationale: 'An existing licensed tool already covers this need.',
  scopeIncluded: [],
  scopeExcluded: ['New application'],
  phases: [],
  dependencies: [],
  risks: [],
  projectDecision: { decision: 'no-new-project', reason: 'No new delivery work is recommended.' },
  deliveryTime: { status: 'not-applicable', reason: 'Declined.' },
  oneTimeCost: { status: 'not-applicable', reason: 'Declined.' },
  recurringCost: { status: 'not-applicable', reason: 'Declined.' },
  assumptions: [],
  nextStep: 'Ask the vendor tool owner for training on the missing feature.',
};

/** A build verdict that does not need a new project; used to check the create action stays hidden. */
const reuseProposal: ProductProposalContent = {
  ...buildProposal,
  recommendation: 'buy',
  outcome: 'Teams adopt a licensed tool for equipment requests.',
  projectDecision: { decision: 'no-new-project', reason: 'A licensed tool needs configuration, not a new project.' },
};

export const EVALUATION_FIXTURES = {
  build: { evaluation: baseEvaluation, proposal: buildProposal },
  'no-new-project': {
    evaluation: { ...baseEvaluation, verdict: 'buy', deliveryApproach: 'low-code-config', recommendedLane: 'low-code-solution' },
    proposal: reuseProposal,
  },
  decline: {
    evaluation: {
      ...baseEvaluation,
      verdict: 'decline',
      nativeBenefit: 'low',
      recommendedLane: 'none',
      recommendedTooling: [],
      entersInterviewFlow: false,
      buildBuyRentSummary: 'Decline: an existing licensed tool covers this.',
      existingOverlap: 'Current vendor tool',
    },
    proposal: declineProposal,
  },
  clarification: {
    evaluation: {
      ...baseEvaluation,
      verdict: 'needs-clarification',
      buildBuyRentSummary: 'An internal approval queue could help, but the team scope is unknown.',
      rationale: 'The number of teams determines whether one approval flow will work.',
      recommendedLane: 'none',
      recommendedTooling: [],
      entersInterviewFlow: false,
      clarifyingQuestions: ['Which teams will submit requests?'],
    },
    proposal: null,
  },
} satisfies Record<string, { evaluation: IntakeEvaluation; proposal: ProductProposalContent | null }>;

export type EvaluationFixtureName = keyof typeof EVALUATION_FIXTURES;

export function isEvaluationFixtureName(value: unknown): value is EvaluationFixtureName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(EVALUATION_FIXTURES, value);
}

/** A suggestion result: the current draft with a changed outcome line. */
export function suggestionFixture(current: ProductProposalContent): { proposal: ProductProposalContent } {
  return { proposal: { ...current, outcome: `${current.outcome} Includes a weekly summary report.` } };
}
