import { createTrainingExample, runWorkflowPromptfooEvaluation, submitHarnessReview } from '../services/learningHarnessService';
import { recordSkillSignal } from '../services/skillSignalService';
import { recordHarnessEvalRun } from '../services/learningHarnessPromptfooService';
import { harnessReviews, harnessTrainingExamples, harnessWorkflows } from '../db/schema';
import type { HarnessFindingFeedback } from '../../shared/types/learningHarness';

const finding = {
  findingId: 'finding', title: 'Review dates', severity: 'critical', skillPath: 'dates/SKILL.md',
  origin: 'found', status: 'warning', detail: 'No end date', category: 'Dates',
};
const pkg = {
  schemaVersion: 'review_package@1', title: 'Review', summaryMarkdown: '',
  sourceFiles: [{ fileIndex: 2, fileName: 'doc.pdf', totalPages: 3 }],
  views: ['first', 'second'].map((viewId) => ({ kind: 'findings', viewId, title: viewId, items: [finding] })),
};
const baseRow = { id: 'review', project: 'p', workflowId: 'wf', reviewPackage: pkg };
const mockWorkflow = { id: 'wf', project: 'p', skillPath: 'workflow/SKILL.md', promptfooAssertions: [
  { id: 'cite', type: 'no-uncited-critical', description: 'Critical findings need citations' },
] };
let mockReviews: Record<string, unknown>[];
const mockSave = jest.fn((patch: Record<string, unknown>) => {
  Object.assign(mockReviews[0], patch);
  return { where: jest.fn() };
});
const mockInsertExample = jest.fn((row: Record<string, unknown>) => ({ returning: () => [{ id: 'example', ...row }] }));
const mockTransaction = jest.fn((callback) => callback({
  delete: () => ({ where: jest.fn() }),
  update: () => ({ set: mockSave }),
  insert: () => { throw Error('A finding is not a field correction'); },
}));
jest.mock('../db/drizzle', () => ({
  db: {
    select: () => ({ from: (table: unknown) => ({ where: () => {
      const rows = table === harnessReviews ? mockReviews : table === harnessWorkflows ? [mockWorkflow] : [];
      return { limit: () => rows, orderBy: () => Object.assign([...rows], { limit: () => rows }) };
    } }) }),
    insert: (table: unknown) => {
      if (table !== harnessTrainingExamples) throw Error('Unexpected insert');
      return { values: mockInsertExample };
    },
    transaction: (callback: unknown) => mockTransaction(callback),
  },
}));
jest.mock('../services/skillSignalService', () => ({ recordSkillSignal: jest.fn() }));
jest.mock('../services/projectSettingsService', () => ({}));
jest.mock('../services/skillCatalogFacade', () => ({}));
jest.mock('../services/playbookRepoFileService', () => ({}));
jest.mock('../services/mcpServerConnectionService', () => ({}));
jest.mock('../services/playbookRunService', () => ({}));
jest.mock('../services/playbookAdvanceService', () => ({}));
jest.mock('../services/playbookGateService', () => ({}));
jest.mock('../services/playbookSteps/approvalGateAdapter', () => ({}));
jest.mock('../services/playbookSteps/registry', () => ({}));
jest.mock('../services/learningHarnessReviewBuilder', () => ({}));
jest.mock('../services/learningHarnessPromptfooService', () => ({
  ...jest.requireActual('../services/learningHarnessPromptfooService'),
  recordHarnessEvalRun: jest.fn((input) => input.summary),
}));

const args = { reviewId: 'review', project: 'p', userId: 'human', decision: 'approved' as const, corrections: [] };
const decision = { viewId: 'first', findingId: 'finding', verdict: 'unsupported' as const, reason: 'wrong-passage' as const };
const missed = { title: 'Missing signature', severity: 'low' as const, citation: {
  sourceType: 'uploaded-document' as const, fileIndex: 2, pageNum: 2,
} };

beforeEach(() => {
  jest.clearAllMocks();
  mockReviews = [{ ...baseRow }];
});

it('round trips partial feedback without replacing findings, exporting corrections, or passing a failing check', async () => {
  const originalPackage = structuredClone(pkg);
  const { review, evalRun } = await submitHarnessReview({ ...args, findingDecisions: [decision], missedFindings: [missed] });
  const canonicalMissed = { ...missed, citation: { ...missed.citation, fileName: 'doc.pdf' } };
  expect(review.finalizedPayload).toMatchObject({
    findingDecisions: [decision], missedFindings: [canonicalMissed], values: {}, cellUpdates: [], correctionCount: 0,
  });
  expect(review.reviewPackage).toEqual(originalPackage);
  expect(review.corrections).toEqual([]);
  expect(evalRun).toMatchObject({ passedChecks: 0, totalChecks: 1 });
  expect(recordSkillSignal).toHaveBeenCalledTimes(2);
  expect(recordSkillSignal).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'rejected', actorId: 'human', provenance: { skillPath: finding.skillPath },
    metadata: expect.objectContaining({ reviewId: 'review', ...decision, finding }),
  }));
  expect(recordSkillSignal).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'rejected', provenance: { skillPath: mockWorkflow.skillPath }, metadata: expect.objectContaining({ missedFinding: canonicalMissed }),
  }));
  const example = await createTrainingExample({
    project: args.project, workflowId: 'wf', sourceReviewId: 'review', mode: 'rubric-audit',
    title: 'Dates', inputSummary: 'Review dates', expectedOutput: {}, inputPayload: { context: 'custom' },
  }, 'curator');
  expect(example.inputPayload).toMatchObject({ context: 'custom', findingFeedback: {
    reviewedBy: 'human', findingDecisions: [decision], missedFindings: [canonicalMissed], findingsViews: pkg.views,
  } });
  expect(example.expectedOutput).toEqual({});
});

it('keeps verdicts scoped to their view and uncertain feedback neutral', async () => {
  await submitHarnessReview({ ...args, findingDecisions: [
    { ...decision, reason: undefined, verdict: 'supported' },
    { ...decision, viewId: 'second', reason: undefined, verdict: 'uncertain', note: 'Need context' },
  ] });
  expect(recordSkillSignal).toHaveBeenCalledWith(expect.objectContaining({ kind: 'accepted' }));
  expect(recordSkillSignal).toHaveBeenCalledWith(expect.objectContaining({ kind: 'judged', comment: 'Need context' }));
});

it('accepts callers without finding feedback', async () => {
  expect((await submitHarnessReview(args)).review.finalizedPayload).toMatchObject({ findingDecisions: [], missedFindings: [] });
  expect(recordSkillSignal).not.toHaveBeenCalled();
});

it('does not copy a client assertion of an exact match into a missed finding', async () => {
  const { review } = await submitHarnessReview({ ...args, missedFindings: [{
    ...missed, citation: { ...missed.citation, verbatimQuote: 'Review this passage', matchQuality: 'exact' },
  }] });
  expect(review.finalizedPayload?.missedFindings?.[0].citation).not.toHaveProperty('matchQuality');
});

it.each([
  { findingDecisions: null }, { missedFindings: {} }, { findingDecisions: [null] },
  { findingDecisions: [decision, decision] }, { findingDecisions: [{ ...decision, viewId: 'unknown' }] },
  { findingDecisions: [{ ...decision, findingId: 'unknown' }] },
  { findingDecisions: [{ ...decision, verdict: 'ok' }] }, { findingDecisions: [{ ...decision, reason: 'other' }] },
  { findingDecisions: [{ ...decision, verdict: 'supported' }] }, { findingDecisions: [{ ...decision, note: 123 }] },
  { missedFindings: [missed, missed] }, { missedFindings: [{ ...missed, title: ' ' }] },
  { missedFindings: [{ ...missed, severity: 'urgent' }] }, { missedFindings: [{ ...missed, citation: null }] },
  ...[{ pageNum: 0 }, { pageNum: 4 }, { fileIndex: -1 }, { fileIndex: 0 }, { fileName: 'other' }, { fileIndex: undefined },
    { matchQuality: 'guaranteed' }, { sourceType: 'repo-file' }, { sourceType: 'mcp-reference' }].map((patch) => ({
    missedFindings: [{ ...missed, citation: { ...missed.citation, ...patch } }],
  })),
])('rejects invalid finding feedback before writing: %j', async (invalid) => {
  await expect(submitHarnessReview({ ...args, ...invalid as HarnessFindingFeedback })).rejects.toHaveProperty('name', 'LearningHarnessValidationError');
  expect(mockTransaction).not.toHaveBeenCalled();
  expect(recordHarnessEvalRun).not.toHaveBeenCalled();
  expect(recordSkillSignal).not.toHaveBeenCalled();
});

it('does not record a passing evaluation when there is nothing to evaluate', async () => {
  mockReviews = [];
  await expect(runWorkflowPromptfooEvaluation({ project: 'p', workflowId: 'wf', userId: 'human' })).rejects.toThrow('No checks ran');
  expect(recordHarnessEvalRun).not.toHaveBeenCalled();
});
