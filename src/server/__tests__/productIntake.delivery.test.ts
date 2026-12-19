import { budgetUsd, calendarWindow, compareTarget, estimateDelivery, type DeliveryPlan } from '../../shared/utils/deliveryPlan';

const phase = {
  phase: 'Trial', release: 'MVP' as const, development: 30, integration: 20, migration: 5,
  testing: 5, product: 30, dependency: 'Data', acceptance: 'Successful import', waitWeeks: 1,
};
const plan: DeliveryPlan = {
  platform: 'hybrid', developers: 2, confidence: 'low', basis: 'Trial', contingency: 20,
  stages: [phase, { ...phase, phase: 'Cutover', release: 'Launch', product: 0, waitWeeks: 0 },
    { ...phase, phase: 'Reporting', release: 'Later' }],
  resources: [
    { item: 'Compute', category: 'hosting', monthlyUnits: 730, unit: 'hour' },
    { item: 'Office', category: 'license', monthlyUnits: 5, unit: 'user' },
  ],
};

it('separates person-hours from parallel capacity and never discounts a wait or product bottleneck', () => {
  const result = estimateDelivery(plan, { engineer: 100, product: 50, extras: 500 });
  expect(result.mvp).toMatchObject({ hours: 90, upperHours: 108, selected: { min: 3, max: 4 } });
  expect(result.launch).toMatchObject({ engineering: 120, product: 30, hours: 150, upperHours: 180,
    weeks: [{ min: 5, max: 7 }, { min: 5, max: 6 }] });
  expect(result.setup).toEqual({ min: 14000, max: 16700 });
});

it('requires sourced prices for all operating resources, including existing entitlements', () => {
  const compute = { item: 'Compute', unit: 'hour', price: 0.02, source: 'Retail' };
  const office = { item: 'Office', unit: 'user', price: 0, source: 'Confirmed seats', includedUnits: 5 };
  expect(estimateDelivery(plan, { prices: [compute] })).toMatchObject({ subtotal: 14.6, monthly: null, yearly: null, setup: null });
  expect(estimateDelivery(plan, { prices: [compute, office] })).toMatchObject({ monthly: 14.6, yearly: 175.2 });
  expect(estimateDelivery(plan, { prices: [compute, { ...office, includedUnits: 4 }] }).monthly).toBeNull();
  expect(estimateDelivery(plan, { prices: [{ ...compute, unit: 'day' }, office] }).monthly).toBeNull();
  expect(estimateDelivery({ ...plan, resources: [] }).monthly).toBeNull();
});

it('compares provisional USD budgets and ISO dates without converting ambiguous inputs', () => {
  expect(budgetUsd('150k')).toBe(150000);
  expect(budgetUsd('$1,000.99')).toBe(1000.99);
  for (const value of ['150k–200k', 'CAD 12', '12 per month', '1,2']) expect(budgetUsd(value)).toBeNull();
  expect(compareTarget(null, 1)).toBe('Unconfirmed');
  expect(compareTarget({ min: 8, max: 10 }, 7)).toBe('Exceeds target');
  expect(compareTarget({ min: 8, max: 10 }, 10)).toBe('Within target');
  expect(calendarWindow('2027-01-01', { min: 2, max: 4 }, '2027-01-18')).toEqual({
    earliest: '2027-01-15', latest: '2027-01-29', feasibility: 'At risk',
  });
});

it('annualizes one sourced monthly AWS estimate without carrying over a different hosting rate', () => {
  const cloud: DeliveryPlan = { ...plan, resources: [
    { item: 'AWS hosting', category: 'hosting', monthlyUnits: 1, unit: 'month' },
  ] };
  const quote = { item: 'AWS hosting', unit: 'month', price: 125, source: 'Reviewed planning estimate' };
  expect(estimateDelivery(cloud, { prices: [quote] })).toMatchObject({ monthly: 125, yearly: 1500 });
  expect(estimateDelivery(cloud, { prices: [{ ...quote, item: 'Other hosting' }] })).toMatchObject({ monthly: null, yearly: null });
});
