/**
 * Request a Product (V1) — proposal estimate rules (plan Task 8, UT-02 estimate cases, EVAL-03).
 */
import {
  emptyProposal,
  formatCost,
  formatDuration,
  proposalCostTotal,
  validateProposal,
} from '../../shared/utils/productRequestProposal';
import { EVALUATION_FIXTURES } from '../services/productRequest/evaluationFixtures';
import type { ProductProposalContent } from '../../shared/types/productRequestProposal';

const build = (): ProductProposalContent => structuredClone(EVALUATION_FIXTURES.build.proposal);
const decline = (): ProductProposalContent => structuredClone(EVALUATION_FIXTURES.decline.proposal);

function errorsOf(input: unknown, mode: 'draft' | 'send' = 'send'): string[] {
  const result = validateProposal(input, mode);
  return result.ok ? [] : result.errors;
}

describe('optional requester sections', () => {
  const highlight = { label: 'Target turnaround', value: '2 business days' };
  const option = { name: 'Shared inbox', benefit: 'No new tool', tradeoff: 'Manual status tracking' };
  const step = { name: 'Check status', description: 'The team can see which requests still need approval.' };

  it.each(['draft', 'send'] as const)('keeps legacy proposals unchanged and strips private row fields in %s mode', (mode) => {
    const legacy = EVALUATION_FIXTURES.build.proposal;
    expect(validateProposal({ ...legacy, summary: '   ' }, mode)).toStrictEqual({ ok: true, value: legacy });
    const input = {
      ...legacy,
      summary: '  Use one queue to keep requests visible. ',
      highlights: [{ ...highlight, label: ` ${highlight.label}`, passageId: 'P1' }],
      options: [{ ...option, tradeoff: `${option.tradeoff} `, score: 85 }],
      approach: [{ ...step, description: ` ${step.description} `, internalChecks: ['Private'] }],
      internalNotes: 'Private',
    };
    expect(validateProposal(input, mode)).toStrictEqual({
      ok: true,
      value: { ...legacy, summary: input.summary.trim(), highlights: [highlight], options: [option], approach: [step] },
    });
  });

  it.each([
    { field: 'highlights', limit: 4, row: highlight },
    { field: 'options', limit: 4, row: option },
    { field: 'approach', limit: 6, row: step },
  ])('limits $field without silently dropping rows', ({ field, limit, row }) => {
    const rows = Array(limit).fill(row);
    expect(errorsOf({ ...build(), [field]: rows })).toEqual([]);
    const tooMany = { ...build(), [field]: [...rows, row] };
    for (const mode of ['draft', 'send'] as const) {
      expect(errorsOf(tooMany, mode)).toContain(`${field} must have ${limit} items or fewer`);
    }
  });

  it('rejects malformed or oversized fields even in a draft', () => {
    const input = {
      ...build(), summary: 9, highlights: [null, { label: 'Seats', value: 30 }],
      options: { name: 'Email' }, approach: [{ name: 'Group', description: 'x'.repeat(501) }],
    };
    expect(errorsOf(input, 'draft')).toEqual(expect.arrayContaining([
      'summary must be text', 'highlights[0] must be an object', 'highlights[1].value must be text',
      'options must be a list', 'approach[0].description must be 500 characters or fewer',
    ]));
    expect(errorsOf({ ...build(), summary: 'x'.repeat(501) })).toContain('summary must be 500 characters or fewer');
    expect(errorsOf({ ...build(), options: [{ name: 'Email', benefit: 'Familiar' }] }, 'draft'))
      .toContain('options[0].tradeoff must be text');
  });

  it('allows unfinished rows in drafts only', () => {
    const input = {
      ...build(), highlights: [{ ...highlight, value: '' }], options: [{ ...option, benefit: ' ' }],
      approach: [{ ...step, name: '' }],
    };
    expect(errorsOf(input, 'draft')).toEqual([]);
    expect(errorsOf(input)).toEqual(expect.arrayContaining([
      'highlights[0].value is required', 'options[0].benefit is required', 'approach[0].name is required',
    ]));
  });

  it('preserves partial comparisons, normalizes currency and omits empty optional text', () => {
    const original = EVALUATION_FIXTURES.build.proposal;
    const oneTimeCost = { status: 'estimated', range: { min: 200, max: 500, currency: 'USD' }, basis: 'Setup' };
    const input = {
      ...original, solutionName: '  Team queue ', actionOwner: '  ', successCriteria: ' No lost requests. ',
      options: [{ ...option, kind: ' Reuse ', oneTimeCost: { ...oneTimeCost, range: { ...oneTimeCost.range, currency: 'usd' } } }],
    };
    expect(validateProposal(input, 'send')).toStrictEqual({
      ok: true, value: {
        ...original, solutionName: 'Team queue', successCriteria: 'No lost requests.',
        options: [{ ...option, kind: 'Reuse', oneTimeCost }],
      },
    });
  });

  it('checks optional decision fields and alternative ranges even in drafts', () => {
    const input = {
      ...build(), solutionName: 1, actionOwner: null, successCriteria: 'x'.repeat(501),
      options: [{
        ...option, kind: false,
        deliveryTime: { status: 'estimated', range: { min: 4, max: 2, unit: 'days' }, basis: 'Setup' },
        oneTimeCost: { status: 'estimated', range: { min: -1, max: 2, currency: 'USD' }, basis: 'Setup' },
        recurringCost: { status: 'estimated', range: { min: 1, max: 2, currency: 'USD', interval: 'weekly' }, basis: 'Support' },
      }],
    };
    expect(errorsOf(input, 'draft')).toEqual(expect.arrayContaining([
      'solutionName must be text', 'actionOwner must be text', 'successCriteria must be 500 characters or fewer',
      'options[0].kind must be text', 'options[0].deliveryTime.range.max must be at least the minimum',
      'options[0].oneTimeCost.range.min must be a number of 0 or more',
      'options[0].recurringCost.range.interval must be one of: monthly, yearly',
    ]));
  });

  it('requires alternative estimate explanations only when sending', () => {
    const input = {
      ...build(), options: [{
        ...option,
        deliveryTime: { status: 'estimated', range: { min: 1, max: 2, unit: 'days' }, basis: '' },
        oneTimeCost: { status: 'not-applicable', reason: '' },
        recurringCost: { status: 'not-estimated', missing: '' },
      }],
    };
    expect(errorsOf(input, 'draft')).toEqual([]);
    expect(errorsOf(input)).toEqual([
      'options[0].deliveryTime.basis is required',
      'options[0].oneTimeCost.reason is required',
      'options[0].recurringCost.missing is required',
    ]);
  });
});

describe('proposalCostTotal', () => {
  const oneTimeCost = { status: 'estimated', range: { min: 100, max: 200, currency: 'USD' }, basis: 'Setup' } as const;
  const recurringCost = {
    status: 'estimated', range: { min: 10, max: 20, currency: 'USD', interval: 'monthly' }, basis: 'Support',
  } as const;
  const none = { status: 'not-applicable', reason: 'No fee' } as const;
  const unknown = { status: 'not-estimated', missing: 'Rates' } as const;

  it('counts setup once and applies the correct number of billing periods', () => {
    const monthly = { ...build(), oneTimeCost, recurringCost };
    const yearly = { oneTimeCost, recurringCost: { ...recurringCost, range: { ...recurringCost.range, interval: 'yearly' as const } } };
    expect(proposalCostTotal(monthly, 1)).toEqual({ min: 220, max: 440, currency: 'USD' });
    expect(proposalCostTotal(monthly, 3)).toEqual({ min: 460, max: 920, currency: 'USD' });
    expect(proposalCostTotal(yearly, 1)).toEqual({ min: 110, max: 220, currency: 'USD' });
    expect(proposalCostTotal(yearly, 3)).toEqual({ min: 130, max: 260, currency: 'USD' });
  });

  it('omits only explicit not-applicable costs and returns no total if neither applies', () => {
    expect(proposalCostTotal({ oneTimeCost, recurringCost: none }, 3)).toStrictEqual(oneTimeCost.range);
    expect(proposalCostTotal({ oneTimeCost: none, recurringCost }, 1)).toStrictEqual({ min: 120, max: 240, currency: 'USD' });
    expect(proposalCostTotal(decline(), 1)).toBeNull();
  });

  it('distinguishes a known zero from an invalid draft range', () => {
    const range = { min: 0, max: 0, currency: 'USD' };
    const cost = { ...oneTimeCost, range, basis: 'Setup fee waived.' };
    expect(proposalCostTotal({ oneTimeCost: cost, recurringCost: none }, 1)).toEqual(range);
    for (const min of [NaN, -1, 10]) {
      expect(proposalCostTotal({ oneTimeCost: { ...cost, range: { ...range, min } }, recurringCost }, 1)).toBeNull();
    }
  });

  it('does not show a subtotal for missing, unknown or mixed-currency estimates', () => {
    const euro = { ...oneTimeCost, range: { ...oneTimeCost.range, currency: 'EUR' } };
    for (const input of [
      {}, { oneTimeCost }, { recurringCost }, { oneTimeCost, recurringCost: unknown },
      { oneTimeCost: unknown, recurringCost }, { oneTimeCost: euro, recurringCost },
    ]) {
      expect(proposalCostTotal(input, 3)).toBeNull();
    }
  });
});

describe('estimate ranges (EVAL-03)', () => {
  it('accepts a complete build proposal for sending', () => {
    expect(validateProposal(build(), 'send')).toEqual({ ok: true, value: build() });
  });

  it('rejects an inverted range', () => {
    const p = build();
    p.deliveryTime = { status: 'estimated', range: { min: 10, max: 4, unit: 'weeks' }, basis: 'Team estimate' };
    expect(errorsOf(p)).toContain('deliveryTime.range.max must be at least the minimum');
    expect(errorsOf(p, 'draft')).toContain('deliveryTime.range.max must be at least the minimum');
  });

  it('rejects a negative or non-numeric amount', () => {
    const p = build();
    p.recurringCost = { status: 'estimated', range: { min: -5, max: 10, currency: 'USD', interval: 'monthly' }, basis: 'Quote' };
    expect(errorsOf(p)).toContain('recurringCost.range.min must be a number of 0 or more');
    const q = build() as unknown as Record<string, unknown>;
    q.oneTimeCost = { status: 'estimated', range: { min: 'ten', max: 20, currency: 'USD' }, basis: 'Quote' };
    expect(errorsOf(q)).toContain('oneTimeCost.range.min must be a number of 0 or more');
  });

  it('requires a currency code and a billing interval for recurring cost', () => {
    const p = build() as unknown as Record<string, unknown>;
    p.recurringCost = { status: 'estimated', range: { min: 1, max: 2, currency: 'dollars', interval: 'weekly' }, basis: 'Quote' };
    expect(errorsOf(p)).toEqual(expect.arrayContaining([
      'recurringCost.range.currency must be a three-letter currency code',
      'recurringCost.range.interval must be one of: monthly, yearly',
    ]));
  });

  it('requires a basis before sending a range, but lets a draft save without one', () => {
    const p = build();
    p.deliveryTime = { status: 'estimated', range: { min: 2, max: 4, unit: 'weeks' }, basis: '' };
    expect(errorsOf(p)).toContain('deliveryTime.basis is required');
    expect(errorsOf(p, 'draft')).toEqual([]);
  });
});

describe('missing estimates (EVAL-03)', () => {
  it('shows "Not yet estimated" with what is missing, never zero', () => {
    const text = formatCost({ status: 'not-estimated', missing: 'Staffing rates' });
    expect(text).toBe('Not yet estimated. Missing: Staffing rates');
    expect(text).not.toMatch(/\b0\b/);
  });

  it('keeps a not-estimated value as is, with no number filled in', () => {
    const result = validateProposal(build(), 'send');
    expect(result.ok && result.value.oneTimeCost).toEqual({ status: 'not-estimated', missing: 'Staffing rates for the delivery team.' });
  });

  it('requires the missing-input note before sending', () => {
    const p = build();
    p.oneTimeCost = { status: 'not-estimated', missing: ' ' };
    expect(errorsOf(p)).toContain('oneTimeCost.missing is required');
  });

  it('formats ranges with units, currency, and interval', () => {
    expect(formatDuration({ status: 'estimated', range: { min: 6, max: 10, unit: 'weeks' }, basis: 'x' })).toBe('6–10 weeks');
    expect(formatCost({ status: 'estimated', range: { min: 50, max: 150, currency: 'USD', interval: 'monthly' }, basis: 'x' }))
      .toBe('USD 50–150 per month');
    expect(formatCost({ status: 'estimated', range: { min: 1200, max: 1200, currency: 'EUR' }, basis: 'x' })).toBe('EUR 1,200');
  });
});

describe('decline proposals (EVAL-03)', () => {
  it('accepts a decline with no roadmap and no build estimate', () => {
    expect(validateProposal(decline(), 'send').ok).toBe(true);
  });

  it('rejects a decline with phases, estimates, or a new project', () => {
    const p = decline();
    p.phases = [{ name: 'Build', deliverables: ['App'] }];
    p.deliveryTime = { status: 'estimated', range: { min: 1, max: 2, unit: 'weeks' }, basis: 'x' };
    p.projectDecision = { decision: 'new-project', reason: 'x' };
    expect(errorsOf(p)).toEqual(expect.arrayContaining([
      'A decline recommendation has no delivery phases',
      'deliveryTime must be not-applicable for a decline recommendation',
      'A decline recommendation cannot create a project',
    ]));
  });

  it('formats a not-applicable estimate with its reason', () => {
    expect(formatDuration({ status: 'not-applicable', reason: 'Declined.' })).toBe('Not applicable: Declined.');
  });
});

describe('project decision (ADO-01 input)', () => {
  it('requires a decision and a reason before sending', () => {
    const p = build() as unknown as Record<string, unknown>;
    p.projectDecision = { decision: 'maybe', reason: '' };
    expect(errorsOf(p)).toEqual(expect.arrayContaining([
      'projectDecision.decision must be one of: new-project, no-new-project',
      'projectDecision.reason is required',
    ]));
    delete p.projectDecision;
    expect(errorsOf(p)).toContain('projectDecision is required');
  });
});

describe('send rules', () => {
  it('lets an empty draft save but not send', () => {
    expect(validateProposal(emptyProposal(), 'draft').ok).toBe(true);
    expect(errorsOf(emptyProposal())).toEqual(expect.arrayContaining(['outcome is required', 'phases needs at least one phase']));
  });

  it('refuses to send a proposal that still needs clarification', () => {
    const p = build();
    p.recommendation = 'needs-clarification';
    expect(errorsOf(p)).toEqual(['Resolve the open questions before sending. The recommendation is still needs-clarification']);
  });

  it('refuses a non-object proposal', () => {
    expect(validateProposal(null, 'draft')).toEqual({ ok: false, errors: ['The proposal must be an object'] });
  });
});
