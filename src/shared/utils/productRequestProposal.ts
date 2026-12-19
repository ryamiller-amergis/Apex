/**
 * Request a Product (V1) — proposal validation and display helpers.
 *
 * `draft` mode checks shape only, so an admin can save unfinished work.
 * `send` mode also requires complete rows and a basis or a missing-input note for each estimate.
 * Spec: design-docs/request-a-product.md (EVAL-03, AGR-01).
 */
import {
  DURATION_UNITS,
  PROPOSAL_RECOMMENDATIONS,
  PROPOSAL_SECTION_LIMITS,
  RECURRING_COST_INTERVALS,
  type CostRange,
  type DurationRange,
  type Estimate,
  type ProductProposalContent,
  type ProposalOption,
  type RecurringCostRange,
} from '../types/productRequestProposal';
import { deliveryPlanSchema, validRoadmap } from './deliveryPlan';

export type ProposalValidationMode = 'draft' | 'send';

export type ProposalValidationResult =
  | { ok: true; value: ProductProposalContent }
  | { ok: false; errors: string[] };

const MAX_TEXT = 4000;
const MAX_ITEM = 500;
const MAX_ITEMS = 30;
const MAX_PHASES = 12;
const CURRENCY = /^[A-Z]{3}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class Checker {
  readonly errors: string[] = [];

  constructor(private readonly mode: ProposalValidationMode) {}

  text(value: unknown, field: string, max = MAX_TEXT): string {
    if (typeof value !== 'string') {
      this.errors.push(`${field} must be text`);
      return '';
    }
    const trimmed = value.trim();
    if (this.mode === 'send' && trimmed.length === 0) this.errors.push(`${field} is required`);
    if (trimmed.length > max) this.errors.push(`${field} must be ${max} characters or fewer`);
    return trimmed;
  }

  optionalText(value: unknown, field: string): string | undefined {
    if (value === undefined || (typeof value === 'string' && !value.trim())) return undefined;
    return this.text(value, field, MAX_ITEM);
  }

  list(value: unknown, field: string): string[] {
    if (!Array.isArray(value)) {
      this.errors.push(`${field} must be a list`);
      return [];
    }
    if (value.length > MAX_ITEMS) this.errors.push(`${field} must have ${MAX_ITEMS} items or fewer`);
    const items: string[] = [];
    value.forEach((item, index) => {
      if (typeof item !== 'string') {
        this.errors.push(`${field}[${index}] must be text`);
        return;
      }
      const trimmed = item.trim();
      if (trimmed.length === 0) return;
      if (trimmed.length > MAX_ITEM) this.errors.push(`${field}[${index}] must be ${MAX_ITEM} characters or fewer`);
      items.push(trimmed);
    });
    return items;
  }

  oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
    if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) return value as T;
    this.errors.push(`${field} must be one of: ${allowed.join(', ')}`);
    return allowed[0];
  }

  amount(value: unknown, field: string): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      this.errors.push(`${field} must be a number of 0 or more`);
      return 0;
    }
    return value;
  }

  range(value: unknown, field: string): { min: number; max: number; raw: Record<string, unknown> } {
    if (!isRecord(value)) {
      this.errors.push(`${field}.range is required`);
      return { min: 0, max: 0, raw: {} };
    }
    const min = this.amount(value.min, `${field}.range.min`);
    const max = this.amount(value.max, `${field}.range.max`);
    if (max < min) this.errors.push(`${field}.range.max must be at least the minimum`);
    return { min, max, raw: value };
  }

  estimate<T>(
    value: unknown,
    field: string,
    readRange: (raw: Record<string, unknown>, min: number, max: number) => T,
  ): Estimate<T> {
    if (!isRecord(value)) {
      this.errors.push(`${field} is required`);
      return { status: 'not-estimated', missing: '' };
    }
    switch (value.status) {
      case 'estimated': {
        const { min, max, raw } = this.range(value.range, field);
        const range = readRange(raw, min, max);
        return { status: 'estimated', range, basis: this.text(value.basis, `${field}.basis`) };
      }
      case 'not-estimated':
        return { status: 'not-estimated', missing: this.text(value.missing, `${field}.missing`) };
      case 'not-applicable':
        return { status: 'not-applicable', reason: this.text(value.reason, `${field}.reason`) };
      default:
        this.errors.push(`${field}.status must be estimated, not-estimated, or not-applicable`);
        return { status: 'not-estimated', missing: '' };
    }
  }

  deliveryTime(value: unknown, field: string): Estimate<DurationRange> {
    return this.estimate(value, field, (raw, min, max) => ({
      min, max, unit: this.oneOf(raw.unit, DURATION_UNITS, `${field}.range.unit`),
    }));
  }

  oneTimeCost(value: unknown, field: string): Estimate<CostRange> {
    return this.estimate(value, field, (raw, min, max) => ({
      min, max, currency: readCurrency(this, raw.currency, `${field}.range.currency`),
    }));
  }

  recurringCost(value: unknown, field: string): Estimate<RecurringCostRange> {
    return this.estimate(value, field, (raw, min, max) => ({
      min, max, currency: readCurrency(this, raw.currency, `${field}.range.currency`),
      interval: this.oneOf(raw.interval, RECURRING_COST_INTERVALS, `${field}.range.interval`),
    }));
  }

  rows<T>(value: unknown, field: string, limit: number, read: (row: Record<string, unknown>, path: string) => T): T[] {
    if (!Array.isArray(value)) {
      this.errors.push(`${field} must be a list`);
      return [];
    }
    if (value.length > limit) this.errors.push(`${field} must have ${limit} items or fewer`);
    const rows: T[] = [];
    value.slice(0, limit).forEach((row, index) => {
      const path = `${field}[${index}]`;
      if (!isRecord(row)) {
        this.errors.push(`${path} must be an object`);
        return;
      }
      rows.push(read(row, path));
    });
    return rows;
  }
}

export function validateProposal(input: unknown, mode: ProposalValidationMode): ProposalValidationResult {
  if (!isRecord(input)) return { ok: false, errors: ['The proposal must be an object'] };
  const check = new Checker(mode);

  const decisionInput = isRecord(input.projectDecision) ? input.projectDecision : {};
  if (!isRecord(input.projectDecision)) check.errors.push('projectDecision is required');

  const value: ProductProposalContent = {
    outcome: check.text(input.outcome, 'outcome'),
    recommendation: check.oneOf(input.recommendation, PROPOSAL_RECOMMENDATIONS, 'recommendation'),
    rationale: check.text(input.rationale, 'rationale'),
    scopeIncluded: check.list(input.scopeIncluded, 'scopeIncluded'),
    scopeExcluded: check.list(input.scopeExcluded, 'scopeExcluded'),
    phases: check.rows(input.phases, 'phases', MAX_PHASES, (row, path) => ({
      name: check.text(row.name, `${path}.name`, MAX_ITEM),
      deliverables: check.list(row.deliverables, `${path}.deliverables`),
    })),
    dependencies: check.list(input.dependencies, 'dependencies'),
    risks: check.list(input.risks, 'risks'),
    projectDecision: {
      decision: check.oneOf(decisionInput.decision, ['new-project', 'no-new-project'] as const, 'projectDecision.decision'),
      reason: check.text(decisionInput.reason, 'projectDecision.reason'),
    },
    deliveryTime: check.deliveryTime(input.deliveryTime, 'deliveryTime'),
    oneTimeCost: check.oneTimeCost(input.oneTimeCost, 'oneTimeCost'),
    recurringCost: check.recurringCost(input.recurringCost, 'recurringCost'),
    assumptions: check.list(input.assumptions, 'assumptions'),
    nextStep: check.text(input.nextStep, 'nextStep'),
  };

  // Keep older proposals unchanged and copy only requester-facing fields from each row.
  for (const field of ['summary', 'solutionName', 'actionOwner', 'successCriteria'] as const) {
    const text = check.optionalText(input[field], field);
    if (text) value[field] = text;
  }
  if (input.highlights !== undefined) {
    value.highlights = check.rows(input.highlights, 'highlights', PROPOSAL_SECTION_LIMITS.highlights, (row, path) => ({
      label: check.text(row.label, `${path}.label`, MAX_ITEM),
      value: check.text(row.value, `${path}.value`, MAX_ITEM),
    }));
  }
  if (input.options !== undefined) {
    value.options = check.rows(input.options, 'options', PROPOSAL_SECTION_LIMITS.options, (row, path) => {
      const option: ProposalOption = {
        name: check.text(row.name, `${path}.name`, MAX_ITEM),
        benefit: check.text(row.benefit, `${path}.benefit`, MAX_ITEM),
        tradeoff: check.text(row.tradeoff, `${path}.tradeoff`, MAX_ITEM),
      };
      const kind = check.optionalText(row.kind, `${path}.kind`);
      if (kind) option.kind = kind;
      if (row.deliveryTime !== undefined) option.deliveryTime = check.deliveryTime(row.deliveryTime, `${path}.deliveryTime`);
      if (row.oneTimeCost !== undefined) option.oneTimeCost = check.oneTimeCost(row.oneTimeCost, `${path}.oneTimeCost`);
      if (row.recurringCost !== undefined) option.recurringCost = check.recurringCost(row.recurringCost, `${path}.recurringCost`);
      return option;
    });
  }
  if (input.approach !== undefined) {
    value.approach = check.rows(input.approach, 'approach', PROPOSAL_SECTION_LIMITS.approach, (row, path) => ({
      name: check.text(row.name, `${path}.name`, MAX_ITEM),
      description: check.text(row.description, `${path}.description`, MAX_ITEM),
    }));
  }

  if (input.delivery !== undefined) {
    const parsed = deliveryPlanSchema.safeParse(input.delivery);
    if (!parsed.success || !validRoadmap(parsed.data, value.phases) ||
        value.recommendation === 'decline' || value.recommendation === 'needs-clarification') {
      check.errors.push('Supply an ordered delivery plan starting with the MVP, with one estimate for each phase.');
    } else {
      value.delivery = parsed.data;
    }
  }
  if (mode === 'send') checkSendRules(check, value);
  return check.errors.length > 0 ? { ok: false, errors: check.errors } : { ok: true, value };
}

function readCurrency(check: Checker, value: unknown, field: string): string {
  if (typeof value !== 'string' || !CURRENCY.test(value.trim().toUpperCase())) {
    check.errors.push(`${field} must be a three-letter currency code`);
    return '';
  }
  return value.trim().toUpperCase();
}

/** A decline has no delivery roadmap, no build estimate, and no new project (EVAL-03). */
export function declineRuleErrors(value: ProductProposalContent): string[] {
  if (value.recommendation !== 'decline') return [];
  const errors: string[] = [];
  if (value.projectDecision.decision !== 'no-new-project') errors.push('A decline recommendation cannot create a project');
  if (value.phases.length > 0) errors.push('A decline recommendation has no delivery phases');
  for (const field of ['deliveryTime', 'oneTimeCost', 'recurringCost'] as const) {
    if (value[field].status !== 'not-applicable') {
      errors.push(`${field} must be not-applicable for a decline recommendation`);
    }
  }
  return errors;
}

/** Rules that apply only to a version the requester will see. */
function checkSendRules(check: Checker, value: ProductProposalContent): void {
  if (value.recommendation === 'needs-clarification') {
    check.errors.push('Resolve the open questions before sending. The recommendation is still needs-clarification');
    return;
  }
  if (value.recommendation === 'decline') {
    check.errors.push(...declineRuleErrors(value));
    return;
  }
  if (value.scopeIncluded.length === 0) check.errors.push('scopeIncluded needs at least one item');
  if (value.phases.length === 0) check.errors.push('phases needs at least one phase');
  for (const field of ['deliveryTime', 'oneTimeCost'] as const) {
    if (value[field].status === 'not-applicable') {
      check.errors.push(`${field} must be estimated or marked not yet estimated`);
    }
  }
}

/** An empty draft the admin can fill in by hand. */
export function emptyProposal(): ProductProposalContent {
  return {
    outcome: '',
    recommendation: 'build',
    rationale: '',
    scopeIncluded: [],
    scopeExcluded: [],
    phases: [],
    dependencies: [],
    risks: [],
    projectDecision: { decision: 'no-new-project', reason: '' },
    deliveryTime: { status: 'not-estimated', missing: '' },
    oneTimeCost: { status: 'not-estimated', missing: '' },
    recurringCost: { status: 'not-estimated', missing: '' },
    assumptions: [],
    nextStep: '',
  };
}

/** Total at a constant run rate. Only an explicit not-applicable component can be omitted. */
export function proposalCostTotal(
  p: { oneTimeCost?: ProductProposalContent['oneTimeCost']; recurringCost?: ProductProposalContent['recurringCost'] },
  years: 1 | 3,
): CostRange | null {
  let currency: string | undefined;
  let min = 0;
  let max = 0;
  for (const field of ['oneTimeCost', 'recurringCost'] as const) {
    const estimate = p[field];
    if (estimate?.status === 'not-applicable') continue;
    if (estimate?.status !== 'estimated') return null;
    const range = estimate.range;
    if (!range || !Number.isFinite(range.min) || !Number.isFinite(range.max) || range.min < 0 || range.max < range.min) return null;
    if (!CURRENCY.test(range.currency) || (currency && currency !== range.currency)) return null;
    currency = range.currency;
    let periods = 1;
    if (field === 'recurringCost') {
      if (!('interval' in range) || (range.interval !== 'monthly' && range.interval !== 'yearly')) return null;
      periods = years * (range.interval === 'monthly' ? 12 : 1);
    }
    min += range.min * periods;
    max += range.max * periods;
  }
  return currency && Number.isFinite(max) ? { min, max, currency } : null;
}

const number = (value: number): string => value.toLocaleString('en-US');

export function formatDuration(estimate: Estimate<DurationRange>): string {
  if (estimate.status === 'not-applicable') return `Not applicable: ${estimate.reason}`;
  if (estimate.status === 'not-estimated') return `Not yet estimated. Missing: ${estimate.missing}`;
  const { min, max, unit } = estimate.range;
  return min === max ? `${number(min)} ${unit}` : `${number(min)}–${number(max)} ${unit}`;
}

export function formatCost(estimate: Estimate<CostRange | RecurringCostRange>): string {
  if (estimate.status === 'not-applicable') return `Not applicable: ${estimate.reason}`;
  if (estimate.status === 'not-estimated') return `Not yet estimated. Missing: ${estimate.missing}`;
  const { min, max, currency } = estimate.range;
  const suffix = 'interval' in estimate.range ? ` per ${estimate.range.interval === 'monthly' ? 'month' : 'year'}` : '';
  const amount = min === max ? `${number(min)}` : `${number(min)}–${number(max)}`;
  return `${currency} ${amount}${suffix}`;
}
