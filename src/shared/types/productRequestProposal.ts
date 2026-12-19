/**
 * Request a Product (V1) — the proposal a Platform Admin sends to the requester.
 * Spec: design-docs/request-a-product.md (EVAL-02, EVAL-03, AGR-01).
 */

/** Must match the verdicts in .cursor/skills/product-intake-evaluation/SKILL.md. */
export const PROPOSAL_RECOMMENDATIONS = [
  'build',
  'rent-and-wrap',
  'rent',
  'buy',
  'decline',
  'needs-clarification',
] as const;
export type ProposalRecommendation = (typeof PROPOSAL_RECOMMENDATIONS)[number];

export const DURATION_UNITS = ['days', 'weeks', 'months'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export const RECURRING_COST_INTERVALS = ['monthly', 'yearly'] as const;
export type RecurringCostInterval = (typeof RECURRING_COST_INTERVALS)[number];

export interface DurationRange {
  min: number;
  max: number;
  unit: DurationUnit;
}

export interface CostRange {
  min: number;
  max: number;
  /** ISO 4217 code, for example USD. */
  currency: string;
}

export interface RecurringCostRange extends CostRange {
  interval: RecurringCostInterval;
}

/**
 * An estimate is a range with its basis, a statement of what is missing, or not applicable.
 * Unknown cost or time is never stored as zero.
 */
export type Estimate<TRange> =
  | { status: 'estimated'; range: TRange; basis: string }
  | { status: 'not-estimated'; missing: string }
  | { status: 'not-applicable'; reason: string };

export interface ProposalPhase {
  name: string;
  deliverables: string[];
}

export const PROPOSAL_SECTION_LIMITS = { highlights: 4, options: 4, approach: 6 } as const;

interface ProposalEstimates {
  deliveryTime: Estimate<DurationRange>;
  oneTimeCost: Estimate<CostRange>;
  recurringCost: Estimate<RecurringCostRange>;
}

export interface ProposalOption extends Partial<ProposalEstimates> {
  name: string;
  kind?: string;
  benefit: string;
  tradeoff: string;
}

export interface ProductProposalContent extends ProposalEstimates {
  /** Internal planning detail. Sent versions contain business milestones only. */
  delivery?: import('../utils/deliveryPlan').DeliveryPlan;
  /** The recommended solution. Only alternatives belong in options. */
  solutionName?: string;
  /** The recommendation in requester language. The outcome below describes the team's need. */
  summary?: string;
  /** Sourced facts or constraints. Labels distinguish targets from estimates. */
  highlights?: Array<{ label: string; value: string }>;
  /** Real alternatives to the recommendation, not internal decision notes. */
  options?: ProposalOption[];
  /** How the solution works, distinct from the delivery phases. */
  approach?: Array<{ name: string; description: string }>;
  outcome: string;
  recommendation: ProposalRecommendation;
  rationale: string;
  scopeIncluded: string[];
  scopeExcluded: string[];
  phases: ProposalPhase[];
  dependencies: string[];
  risks: string[];
  projectDecision: { decision: 'new-project' | 'no-new-project'; reason: string };
  assumptions: string[];
  nextStep: string;
  /** Proposed role or team for the next step, not an assignment. */
  actionOwner?: string;
  successCriteria?: string;
}

/** Shown wherever a requester can accept. Acceptance is never a funding decision. */
export const ACCEPTANCE_DISCLAIMER =
  'Accepting this proposal confirms the plan. It does not approve funding, staffing, or a delivery date.';
