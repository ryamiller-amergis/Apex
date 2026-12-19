/**
 * Request a Product (V1) — questionnaire validation (plan Task 3, INT-02).
 * Enum values must match .cursor/skills/product-intake-evaluation/SKILL.md.
 */
import { validateQuestionnaire } from '../../shared/utils/productRequestValidation';

const complete = {
  title: 'Expense approval tool',
  requesterName: 'Dana Ruiz',
  department: 'Finance',
  request: 'A small app that routes expense approvals to managers.',
  problem: 'Approvals run through email and take about three days.',
  audience: 'internal',
  dataSensitivity: 'internal-only',
  existingSolution: 'None known',
};

describe('validateQuestionnaire (INT-02)', () => {
  it('accepts a complete questionnaire and trims text values', () => {
    const result = validateQuestionnaire({ ...complete, title: '  Expense approval tool  ' });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.title).toBe('Expense approval tool');
  });

  it.each(['title', 'requesterName', 'department', 'request', 'problem', 'audience', 'dataSensitivity', 'existingSolution'])(
    'reports %s when it is missing',
    (field) => {
      const rest: Record<string, unknown> = { ...complete };
      delete rest[field];
      const result = validateQuestionnaire(rest);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors).toHaveProperty(field);
    },
  );

  it('rejects whitespace-only answers', () => {
    const result = validateQuestionnaire({ ...complete, problem: '   \n  ' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.problem).toBe('required');
  });

  it('rejects audience and data sensitivity values outside the evaluation skill contract', () => {
    const result = validateQuestionnaire({ ...complete, audience: 'partners', dataSensitivity: 'gdpr' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.audience).toBe('invalid-value');
      expect(result.errors.dataSensitivity).toBe('invalid-value');
    }
  });

  it('accepts every audience and data sensitivity value the skill defines', () => {
    for (const audience of ['internal', 'external', 'mixed']) {
      expect(validateQuestionnaire({ ...complete, audience }).ok).toBe(true);
    }
    for (const dataSensitivity of [
      'none',
      'internal-only',
      'employee-pii',
      'candidate-pii',
      'client-customer-pii',
      'regulated',
    ]) {
      expect(validateQuestionnaire({ ...complete, dataSensitivity }).ok).toBe(true);
    }
  });

  it('allows optional fields to be empty', () => {
    const result = validateQuestionnaire({ ...complete, advantage: '', constraints: undefined, budget: null, targetDate: '' });
    expect(result.ok).toBe(true);
  });

  it.each(['yes', 'no', 'not-sure'])('keeps the explicit AI preference %s', (aiPreference) => {
    expect(validateQuestionnaire({ ...complete, aiPreference })).toMatchObject({ ok: true, value: { aiPreference } });
  });

  it('distinguishes no answer from an explicit preference and rejects unsupported values', () => {
    const blank = validateQuestionnaire({ ...complete, aiPreference: '' });
    expect(blank.ok).toBe(true);
    if (blank.ok) expect(blank.value).not.toHaveProperty('aiPreference');
    expect(validateQuestionnaire({ ...complete, aiPreference: false })).toEqual({
      ok: false, errors: { aiPreference: 'invalid-value' },
    });
  });

  it('rejects a target date that is not a real calendar date', () => {
    const result = validateQuestionnaire({ ...complete, targetDate: '2026-02-31' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.targetDate).toBe('invalid-value');
  });

  it('accepts a valid target date', () => {
    expect(validateQuestionnaire({ ...complete, targetDate: '2027-03-01' }).ok).toBe(true);
  });

  it('rejects an overlong title', () => {
    const result = validateQuestionnaire({ ...complete, title: 'x'.repeat(201) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.title).toBe('too-long');
  });

  it('returns every error together, not only the first', () => {
    const result = validateQuestionnaire({ title: '', department: 'Finance' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors)).toEqual(
        expect.arrayContaining(['title', 'requesterName', 'request', 'problem', 'audience', 'dataSensitivity', 'existingSolution']),
      );
    }
  });

  it('rejects a payload that is not an object', () => {
    const result = validateQuestionnaire('not a form');
    expect(result).toEqual({ ok: false, errors: { form: 'invalid-shape' } });
  });
});
