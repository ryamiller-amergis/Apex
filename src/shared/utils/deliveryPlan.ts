import { z } from 'zod';
import type { ProductProposalContent } from '../types/productRequestProposal';

const label = z.string().trim().min(1).max(500);
const hours = z.number().min(0).max(100000);
export const workKeys = ['development', 'integration', 'migration', 'testing', 'product'] as const;
export const deliveryPlanSchema = z.strictObject({
  platform: z.enum(['web', 'desktop', 'mobile', 'm365', 'hybrid', 'other']),
  confidence: z.enum(['low', 'medium', 'high']),
  basis: label,
  developers: z.int().min(1).max(2),
  contingency: z.number().min(0).max(100),
  architecture: z.array(z.strictObject({ component: label, purpose: label })).max(12).optional(),
  coverage: z.array(z.strictObject({ requirement: label, phase: label, gap: label })).max(60).optional(),
  stages: z.array(z.strictObject({
    phase: label,
    release: z.enum(['MVP', 'Launch', 'Later']),
    development: hours, integration: hours, migration: hours, testing: hours, product: hours,
    waitWeeks: z.number().min(0).max(520),
    dependency: label,
    acceptance: label,
  })).min(1).max(12),
  resources: z.array(z.strictObject({
    item: label, unit: label,
    category: z.enum(['hosting', 'license', 'support', 'ai', 'distribution', 'other']),
    monthlyUnits: z.number().positive().max(1e12),
  })).max(24),
});
export type DeliveryPlan = z.infer<typeof deliveryPlanSchema>;

// Only administrators supply prices. Never include this object in AI context or sent proposals.
const money = z.number().nonnegative().max(1e9);
export const planningRatesSchema = z.strictObject({
  engineer: money.optional(),
  product: money.optional(),
  extras: money.optional(),
  start: z.iso.date().optional(),
  prices: z.array(z.strictObject({
    item: label, unit: label, price: money, source: label,
    includedUnits: z.number().positive().max(1e12).optional(),
  }).refine(row => row.price !== 0 || row.includedUnits !== undefined, {
    message: 'Confirm the included quantity for a zero price.',
  })).max(24).optional(),
});
export type PlanningRates = z.infer<typeof planningRatesSchema>;

export function validRoadmap(plan: DeliveryPlan, phases: ProductProposalContent['phases']) {
  const order = ['MVP', 'Launch', 'Later'];
  return plan.stages.length === phases.length && plan.stages[0].release === 'MVP' &&
    new Set(phases.map(row => row.name)).size === phases.length &&
    !plan.coverage?.some(row => row.phase !== 'Unresolved' && !phases.some(p => p.name === row.phase)) &&
    plan.stages.every((stage, i) => stage.phase === phases[i].name &&
      stage.phase.length <= 490 && stage.dependency.length <= 480 && stage.acceptance.length <= 480 &&
      phases[i].deliverables.length <= 27 &&
      (i === 0 || order.indexOf(stage.release) >= order.indexOf(plan.stages[i - 1].release)) &&
      (stage.waitWeeks > 0 || workKeys.some(key => stage[key] > 0))) &&
    new Set(plan.resources.map(row => row.item)).size === plan.resources.length;
}

export const WEEKLY_ENGINEERING_HOURS = 30;
export const WEEKLY_PRODUCT_HOURS = 15;
const round = (amount: number) => Math.round(amount * 100) / 100;
export function resourcePrice(resource: DeliveryPlan['resources'][number], rates: PlanningRates) {
  return rates.prices?.find(row => row.item === resource.item && row.unit === resource.unit &&
    (row.price !== 0 || (row.includedUnits ?? 0) >= resource.monthlyUnits));
}

// Intake budgets are free text. Never compare a range, a foreign currency or an
// unspecified time period to a fabricated single amount.
export function budgetUsd(input: unknown): number | null {
  if (typeof input !== 'string') return null;
  const match = /^(?:USD\s*|\$)?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s*([km])?(?:\s*USD)?$/i.exec(input.trim());
  if (!match) return null;
  const value = Number(`${match[1].replace(/,/g, '')}.${match[2] ?? '0'}`);
  const total = value * (match[3]?.toLowerCase() === 'm' ? 1e6 : match[3] ? 1000 : 1);
  return Number.isSafeInteger(Math.round(total * 100)) ? round(total) : null;
}

export function compareTarget(range: { min: number; max: number } | null, target: number | null) {
  if (!range || target === null) return 'Unconfirmed';
  return range.min > target ? 'Exceeds target' : range.max > target ? 'At risk' : 'Within target';
}

export function calendarWindow(start: string | undefined, weeks: { min: number; max: number }, target: unknown) {
  if (!start || !z.iso.date().safeParse(start).success) return null;
  const week = 7 * 86400000;
  const date = (n: number) => new Date(Date.parse(start) + n * week).toISOString().split('T')[0];
  const end = z.iso.date().safeParse(target);
  return {
    earliest: date(weeks.min), latest: date(weeks.max),
    feasibility: compareTarget(weeks, end.success ? (Date.parse(end.data) - Date.parse(start)) / week : null),
  };
}

/** Sequential milestones. Product work can overlap engineering; external waits cannot.
 * A second developer adds 75% capacity, not a second copy of the critical path. */
export function estimateDelivery(plan: DeliveryPlan, rates: PlanningRates = {}) {
  const factor = 1 + plan.contingency / 100;
  const stages = plan.stages.map(stage => {
    const engineering = stage.development + stage.integration + stage.migration + stage.testing;
    const duration = (developers: number, multiplier: number) => {
      const capacity = WEEKLY_ENGINEERING_HOURS * (developers === 2 ? 1.75 : 1);
      return Math.ceil(Math.max(engineering / capacity, stage.product / WEEKLY_PRODUCT_HOURS) * multiplier + stage.waitWeeks);
    };
    return {
      ...stage, engineering, hours: engineering + stage.product,
      weeks: [duration(1, 1), duration(2, 1)],
      upperWeeks: [duration(1, factor), duration(2, factor)],
    };
  });
  const summarize = (rows: typeof stages) => {
    const engineering = rows.reduce((sum, row) => sum + row.engineering, 0);
    const product = rows.reduce((sum, row) => sum + row.product, 0);
    const weeks = [0, 1].map(i => ({
      min: rows.reduce((sum, row) => sum + row.weeks[i], 0),
      max: rows.reduce((sum, row) => sum + row.upperWeeks[i], 0),
    }));
    const labor = (engineering > 0 && rates.engineer == null) || (product > 0 && rates.product == null)
      ? null : engineering * (rates.engineer ?? 0) + product * (rates.product ?? 0);
    return {
      engineering, product, hours: engineering + product, upperHours: Math.ceil((engineering + product) * factor),
      weeks, selected: weeks[plan.developers - 1], labor,
    };
  };
  const mvp = summarize(stages.filter(row => row.release === 'MVP'));
  const launch = summarize(stages.filter(row => row.release !== 'Later'));
  const setup = launch.labor == null || rates.extras == null ? null : {
    min: round(launch.labor + rates.extras), max: round(launch.labor * factor + rates.extras),
  };
  const items = plan.resources.map(resource => {
    const rate = resourcePrice(resource, rates);
    return { ...resource, rate, monthly: rate ? resource.monthlyUnits * rate.price : null };
  });
  const subtotal = round(items.reduce((sum, item) => sum + (item.monthly ?? 0), 0));
  const monthly = items.length && items.every(item => item.monthly !== null) ? subtotal : null;
  return { stages, mvp, launch, setup, items, subtotal, monthly, yearly: monthly === null ? null : round(monthly * 12) };
}

export function withDeliveryEstimates(proposal: ProductProposalContent, rates: PlanningRates = {}): ProductProposalContent {
  const plan = proposal.delivery;
  if (!plan) return proposal;
  const { launch, setup, monthly } = estimateDelivery(plan, rates);
  const basis = `Through launch, excluding later work. ${launch.hours}–${launch.upperHours} person-hours, ${plan.developers} developer(s), ${plan.contingency}% effort reserve. Confidence: ${plan.confidence}.`;
  return {
    ...proposal,
    deliveryTime: { status: 'estimated', range: { ...launch.selected, unit: 'weeks' }, basis },
    oneTimeCost: setup
      ? { status: 'estimated', range: { ...setup, currency: 'USD' }, basis }
      : { status: 'not-estimated', missing: `${basis} Confirm labor rates and one-time expenses.` },
    recurringCost: monthly === null
      ? { status: 'not-estimated', missing: 'Confirm monthly operating quantities, prices and existing license coverage.' }
      : { status: 'estimated', range: { min: monthly, max: monthly, currency: 'USD', interval: 'monthly' },
        basis: 'Incremental monthly cost at planned launch usage and reviewed prices.' },
  };
}

/** Preserve the delivery milestones in business language, without exposing the internal work breakdown. */
export function requesterProposal(
  proposal: ProductProposalContent,
  start?: string,
  answers: Record<string, unknown> = {},
): ProductProposalContent {
  const { delivery, ...copy } = proposal;
  if (!delivery) return proposal;
  const { stages, mvp, launch } = estimateDelivery(delivery);
  const window = calendarWindow(start, launch.selected, answers.targetDate);
  const budget = budgetUsd(answers.budget);
  if (copy.deliveryTime.status === 'estimated') {
    const timing = window
      ? `Starting ${start}, estimated launch is ${window.earliest} to ${window.latest}. Target date: ${window.feasibility}.`
      : 'Confirm a start date to check the launch target.';
    copy.deliveryTime = {
      ...copy.deliveryTime,
      basis: `MVP: ${mvp.selected.min}–${mvp.selected.max} weeks. ${timing} ${copy.deliveryTime.basis}`,
    };
  }
  if (copy.oneTimeCost.status === 'estimated' && budget !== null) {
    copy.oneTimeCost = {
      ...copy.oneTimeCost,
      basis: `Implementation vs. stated budget (assuming USD): ${compareTarget(copy.oneTimeCost.range, budget)}. Operating costs are separate.`,
    };
  }
  if (copy.recurringCost.status === 'estimated') {
    copy.recurringCost = {
      ...copy.recurringCost,
      basis: `${copy.recurringCost.basis} At that usage: USD ${round(copy.recurringCost.range.max * 12)} per year.`,
    };
  }
  return {
    ...copy,
    phases: copy.phases.map((phase, i) => {
      const stage = stages[i];
      const team = delivery.developers - 1;
      return {
        name: `${stage.release} · ${phase.name}`,
        deliverables: [...phase.deliverables, `Allow ${stage.weeks[team]}–${stage.upperWeeks[team]} weeks.`,
          `Depends on: ${stage.dependency}`, `Complete when: ${stage.acceptance}`],
      };
    }),
  };
}
