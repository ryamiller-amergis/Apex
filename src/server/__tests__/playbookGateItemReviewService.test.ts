const mockInsertReturning = jest.fn();
const mockUpdateWhere = jest.fn();
const mockSelectOrderBy = jest.fn();
const mockEmitSkillSignal = jest.fn();

jest.mock('../db/drizzle', () => ({
  db: {
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: mockInsertReturning,
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: mockUpdateWhere,
      }),
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: mockSelectOrderBy,
        }),
      }),
    }),
  },
}));

jest.mock('../services/skillSignalService', () => ({
  emitSkillSignal: (...args: unknown[]) => mockEmitSkillSignal(...args),
}));

import {
  applyGateItemReviews,
  normalizeGateReviewItems,
  PlaybookGateItemReviewValidationError,
  summarizeGateItemReviews,
  validateGateItemDecisions,
} from '../services/playbookGateItemReviewService';

describe('playbookGateItemReviewService', () => {
  beforeEach(() => {
    mockInsertReturning.mockReset();
    mockUpdateWhere.mockReset();
    mockSelectOrderBy.mockReset();
    mockEmitSkillSignal.mockReset();
  });

  it('normalizes review items with defaults and deduplicates item keys', () => {
    const items = normalizeGateReviewItems([
      {
        itemKey: 'q2_penalties',
        category: 'Scorecard',
        label: 'Q2 Non-Performance Penalties',
        value: 'Yes, there are penalties for non-performance',
        confidence: 'high',
        sourceCitation: 'RFP p.91 §7.4',
        skillPath: 'skills/proposal-bid-qualification/SKILL.md',
      },
      {
        itemKey: 'q2_penalties',
        label: 'Duplicate should be dropped',
        value: 'ignored',
      },
      {
        itemKey: 'q1_scope',
        label: 'Q1 In-Bounds Service Scope',
        value: '[Needs Sales Input]',
        confidence: 'needs_input',
      },
    ]);

    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      itemKey: 'q2_penalties',
      category: 'Scorecard',
      confidence: 'high',
      sourceCitation: 'RFP p.91 §7.4',
      skillPath: 'skills/proposal-bid-qualification/SKILL.md',
    });
    expect(items[1]).toMatchObject({
      itemKey: 'q1_scope',
      category: 'general',
      confidence: 'needs_input',
      sourceCitation: null,
    });
  });

  it('validates item decisions and rejects invalid dispositions or oversized notes', () => {
    expect(
      validateGateItemDecisions([
        {
          itemKey: 'q2_penalties',
          disposition: 'edited',
          editedValue: 'No penalties',
          reasonCode: 'wrong_citation',
          reasonNote: 'Clause is optional in Addendum 1',
        },
      ]),
    ).toEqual([
      {
        itemKey: 'q2_penalties',
        disposition: 'edited',
        editedValue: 'No penalties',
        reasonCode: 'wrong_citation',
        reasonNote: 'Clause is optional in Addendum 1',
      },
    ]);

    expect(() => validateGateItemDecisions('not-an-array')).toThrow(
      PlaybookGateItemReviewValidationError,
    );
    expect(() =>
      validateGateItemDecisions([{ itemKey: 'a', disposition: 'pending' }]),
    ).toThrow(PlaybookGateItemReviewValidationError);
    expect(() =>
      validateGateItemDecisions([{ itemKey: '', disposition: 'accepted' }]),
    ).toThrow(PlaybookGateItemReviewValidationError);
    expect(() =>
      validateGateItemDecisions([
        { itemKey: 'a', disposition: 'rejected', reasonNote: 'x'.repeat(501) },
      ]),
    ).toThrow(PlaybookGateItemReviewValidationError);
  });

  it('applies reviews, returns finalized values, and emits playbook_step Skill Learning signals', async () => {
    mockUpdateWhere.mockResolvedValue(undefined);
    mockSelectOrderBy.mockResolvedValue([
      {
        id: 'rev-1',
        stepRunId: 'step-run-1',
        itemKey: 'q2_penalties',
        category: 'Scorecard',
        label: 'Q2 Penalties',
        originalValue: 'Yes, there are penalties for non-performance',
        editedValue: null,
        confidence: 'high',
        sourceCitation: 'RFP p.91',
        skillPath: 'skills/proposal-bid-qualification/SKILL.md',
        disposition: 'accepted',
        reasonCode: null,
        reasonNote: null,
        reviewedBy: 'user-1',
        reviewedAt: '2026-12-03T04:00:00.000Z',
      },
      {
        id: 'rev-2',
        stepRunId: 'step-run-1',
        itemKey: 'q4_award',
        category: 'Scorecard',
        label: 'Q4 Award Structure',
        originalValue: 'Single award',
        editedValue: 'Multi but no preference determined',
        confidence: 'medium',
        sourceCitation: 'RFP p.14',
        skillPath: 'skills/proposal-bid-qualification/SKILL.md',
        disposition: 'edited',
        reasonCode: 'wrong_citation',
        reasonNote: 'Section 1.6 states multiple awards',
        reviewedBy: 'user-1',
        reviewedAt: '2026-12-03T04:00:00.000Z',
      },
      {
        id: 'rev-3',
        stepRunId: 'step-run-1',
        itemKey: 'q1_scope',
        category: 'Triage',
        label: 'Q1 In-Bounds Check',
        originalValue: '[Needs Sales Input]',
        editedValue: null,
        confidence: 'needs_input',
        sourceCitation: null,
        skillPath: 'skills/proposal-bid-qualification/SKILL.md',
        disposition: 'missing_context',
        reasonCode: 'missing_company_doc',
        reasonNote: 'Waiting on Jessica In-Bounds list',
        reviewedBy: 'user-1',
        reviewedAt: '2026-12-03T04:00:00.000Z',
      },
    ]);

    const result = await applyGateItemReviews({
      project: 'Proposals',
      runId: 'run-1',
      stepRunId: 'step-run-1',
      stepId: 'lead_review',
      actorId: 'user-1',
      reviews: [
        { itemKey: 'q2_penalties', disposition: 'accepted' },
        {
          itemKey: 'q4_award',
          disposition: 'edited',
          editedValue: 'Multi but no preference determined',
          reasonCode: 'wrong_citation',
          reasonNote: 'Section 1.6 states multiple awards',
        },
        {
          itemKey: 'q1_scope',
          disposition: 'missing_context',
          reasonCode: 'missing_company_doc',
          reasonNote: 'Waiting on Jessica In-Bounds list',
        },
      ],
    });

    expect(result).not.toBeNull();
    expect(result!.reviewSummary).toEqual({
      total: 3,
      accepted: 1,
      edited: 1,
      rejected: 0,
      missingContext: 1,
      pending: 0,
    });
    // Edited item carries human-edited value downstream
    expect(result!.reviewedItems[1].value).toBe('Multi but no preference determined');
    expect(result!.reviewedItems[0].value).toBe('Yes, there are penalties for non-performance');

    expect(mockEmitSkillSignal).toHaveBeenCalledTimes(3);
    expect(mockEmitSkillSignal).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        project: 'Proposals',
        surface: 'playbook',
        subjectType: 'playbook_step',
        subjectId: 'step-run-1:q2_penalties',
        kind: 'accepted',
        provenance: { skillPath: 'skills/proposal-bid-qualification/SKILL.md' },
      }),
    );
    expect(mockEmitSkillSignal).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        subjectType: 'playbook_step',
        subjectId: 'step-run-1:q4_award',
        kind: 'rejected',
        comment: 'Section 1.6 states multiple awards',
        metadata: expect.objectContaining({
          disposition: 'edited',
          reasonCode: 'wrong_citation',
          edited: true,
        }),
      }),
    );
    expect(mockEmitSkillSignal).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        subjectType: 'playbook_step',
        subjectId: 'step-run-1:q1_scope',
        kind: 'rejected',
        metadata: expect.objectContaining({
          disposition: 'missing_context',
          reasonCode: 'missing_company_doc',
        }),
      }),
    );
  });

  it('summarizes pending and decided dispositions accurately', () => {
    expect(
      summarizeGateItemReviews([
        { disposition: 'accepted' },
        { disposition: 'edited' },
        { disposition: 'rejected' },
        { disposition: 'missing_context' },
        { disposition: 'pending' },
      ]),
    ).toEqual({
      total: 5,
      accepted: 1,
      edited: 1,
      rejected: 1,
      missingContext: 1,
      pending: 1,
    });
  });
});
