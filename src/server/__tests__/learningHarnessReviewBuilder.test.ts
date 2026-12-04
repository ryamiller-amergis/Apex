import { describe, expect, it, jest } from '@jest/globals';
import {
  HARNESS_REASON_CODES, HARNESS_WORKFLOW_MODE_META,
  type HarnessFindingsView, type HarnessSheetView, type HarnessWorkflowRecord,
} from '../../shared/types/learningHarness';
import { evaluatePromptfooAssertions } from '../services/learningHarnessPromptfooService';
import { buildReviewPackageFromPlaybookRun, parseAgentExtractionFromStepOutput } from '../services/learningHarnessReviewBuilder';
import { executeDeterministicVerifyStep } from '../services/playbookSteps/deterministicVerifyAdapter';

const mockReadSteps = jest.fn<() => unknown[]>();
jest.mock('../db/drizzle', () => ({
  db: { select: () => ({ from: () => ({ where: () => ({ orderBy: mockReadSteps }) }) }) },
}));

describe('building reviews from verification results', () => {
  const workflow: HarnessWorkflowRecord = {
    id: 'ops', project: 'Operations', name: 'Shift handoff', mode: 'document-validation',
    description: null, playbookDefinitionId: null, skillPath: null, repoContextPaths: [],
    mcpServerIds: [], promptfooSuitePath: null, promptfooAssertions: [],
    createdBy: 'operator', createdAt: '', updatedAt: '',
    reviewBlueprint: {
      defaultViewKind: 'sheet', summaryTitle: 'Shift overview', findingsTitle: 'Handoff findings',
      fields: [{ fieldKey: 'handoff', label: 'Handoff', section: 'Operations', inputType: 'text' }],
    },
  };
  const pages = Array.from({ length: 20 }, (_, i) => ({
    file: 'shift.txt', pageNum: i + 1, text: `Handoff entry ${i + 1}`,
  }));
  async function build(steps: [string, Record<string, unknown>][], config = workflow) {
    mockReadSteps.mockReturnValueOnce(steps.map(([stepType, outputInline]) => ({
      stepType, status: 'completed', outputInline, outputBlobRef: null,
    })));
    return (await buildReviewPackageFromPlaybookRun({
      runId: 'run', definitionName: 'Handoff review', project: config.project, workflow: config,
    })).reviewPackage;
  }
  async function verify(config: Record<string, unknown>) {
    const outcome = await executeDeterministicVerifyStep({
      runId: 'run', stepId: 'verify', stepRunId: 'step', stepType: 'deterministic-verify',
      project: workflow.project, initiatorUserId: 'operator', config,
    });
    if (outcome.kind !== 'completed' || !outcome.output) throw Error('Verifier did not complete');
    return outcome.output;
  }

  it('uses sampled pages for citations and the full page count for totals', async () => {
    const output = await verify({ pages, patterns: [
      { id: 'handoff', label: 'Handoff', severity: 'low', pattern: 'Handoff' },
    ] });
    const review = await build([
      ['ingest-documents', { files: [{ label: 'shift.txt', pageCount: 20 }], pages }],
      ['deterministic-verify', output],
    ]);
    expect(review.summaryTitle).toBe('Shift overview');
    expect(review.views).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Handoff review — Review Sheet', rows: [
        expect.objectContaining({ field: expect.objectContaining({
          value: '20 rule matches across 20 pages',
          citation: expect.objectContaining({ pageNum: 1, matchQuality: 'page-only', verbatimQuote: undefined }),
        }) }),
      ] }),
      expect.objectContaining({ title: 'Handoff findings', items: [
        expect.objectContaining({ title: 'Handoff (20 rule matches across 20 pages)', severity: 'low',
          citation: expect.objectContaining({ fileName: 'shift.txt', pageNum: 1 }) }),
      ] }),
    ]));
  });

  it('uses the highest configured severity on each uncited page, including low and medium', async () => {
    const rules = [
      ['disqualified', 'low'], ['delay', 'medium'], ['spill', 'high'], ['outage', 'critical'],
    ];
    const output = await verify({
      pages: ['disqualified', 'delay disqualified', 'spill delay', 'outage spill'].map((text, i) => ({
        file: 'shift.txt', pageNum: i + 1, text,
      })),
      patterns: rules.map(([id, severity]) => ({ id, label: id, severity, pattern: id, requireCitation: true })),
    });
    const review = await build([['deterministic-verify', output]]);
    const view = review.views.find((v): v is HarnessFindingsView => v.kind === 'findings');
    expect(view?.items.map((f) => f.severity)).toEqual(['low', 'medium', 'high', 'critical']);
  });

  const uploads = {
    files: [{ label: 'one.txt' }, { label: 'two.txt' }],
    pages: [
      { file: 'one.txt', pageNum: 1, text: 'First document only.' },
      { file: 'two.txt', pageNum: 1, text: 'Handoff\n  confirmed.' },
      { file: 'two.txt', pageNum: 2, text: 'Second page only.' },
    ],
  };
  it.each([
    ['two.txt', 1, 'handoff CONFIRMED.', 'exact', 1],
    ['two.txt', 1, 'First document only.', 'possible', 1],
    ['two.txt', 1, 'Second page only.', 'possible', 1],
    ['two.txt', 1, undefined, 'page-only', 1],
    [undefined, 1, 'First document only.', 'possible', undefined],
    ['unknown.txt', 1, 'First document only.', 'possible', undefined],
  ])('checks extracted quotes on their own document and page (%s %s %s)', async (fileName, pageNum, verbatimQuote, matchQuality, fileIndex) => {
    const review = await build([['ingest-documents', uploads], ['cursor-agent', {
      extractedFields: { handoff: { value: 'yes', fileName, pageNum, verbatimQuote } },
    }]]);
    const sheet = review.views.find((v): v is HarnessSheetView => v.kind === 'sheet');
    expect(sheet?.rows[0].field.citation).toMatchObject({ matchQuality, verbatimQuote });
    expect(sheet?.rows[0].field.citation?.fileIndex).toBe(fileIndex);
  });

  it('rechecks explicit findings even if their supplied quality says exact', async () => {
    const explicit = {
      schemaVersion: 'review_package@1', sourceFiles: [], views: [{ kind: 'findings', items: [
        { citation: { sourceType: 'uploaded-document', fileIndex: 1, pageNum: 1, verbatimQuote: 'First document only.', matchQuality: 'exact' } },
        { citation: { sourceType: 'uploaded-document', fileIndex: 1, pageNum: 1, verbatimQuote: 'Handoff confirmed.' } },
      ] }],
    };
    const review = await build([['ingest-documents', uploads], ['cursor-agent', { reviewPackage: explicit }]]);
    const findings = review.views[0] as HarnessFindingsView;
    expect(findings.items.map((f) => f.citation?.matchQuality)).toEqual(['possible', 'exact']);
    const unseen = await build([['cursor-agent', { reviewPackage: explicit }]]);
    expect((unseen.views[0] as HarnessFindingsView).items[0].citation?.matchQuality).toBe('possible');
  });

  it('distinguishes a verifier excerpt from a page reference with ambiguous document identity', async () => {
    const report = await build([['ingest-documents', uploads], ['deterministic-verify', {
      uncitedHighRiskPages: [{ file: 'two.txt', pageNum: 1, categories: ['handoff'], snippet: 'Handoff confirmed.' }],
    }]]);
    const finding = report.views.find((v): v is HarnessFindingsView => v.kind === 'findings')!.items[0];
    expect(finding.citation).toMatchObject({ fileIndex: 1, matchQuality: 'exact' });
    const aggregate = await build([['ingest-documents', uploads], ['deterministic-verify', {
      categoryCounts: [{ id: 'handoff', totalHits: 1, samplePages: [1] }],
    }]]);
    const citation = aggregate.views.find((v): v is HarnessFindingsView => v.kind === 'findings')!.items[0].citation;
    expect(citation).toMatchObject({ pageNum: 1, matchQuality: 'page-only' });
    expect(citation?.fileIndex).toBeUndefined();
    expect(citation?.fileName).toBeUndefined();
    expect(citation?.verbatimQuote).toBeUndefined();
  });

  it('resolves explicit package file indices before checking the ingested pages', async () => {
    const report = await build([['ingest-documents', uploads], ['cursor-agent', { reviewPackage: {
      schemaVersion: 'review_package@1', sourceFiles: [{ fileIndex: 0, fileName: 'two.txt' }],
      views: [{ kind: 'findings', items: [{ citation: {
        sourceType: 'uploaded-document', fileIndex: 0, pageNum: 1, verbatimQuote: 'Handoff confirmed.',
      } }] }],
    } }]]);
    expect((report.views[0] as HarnessFindingsView).items[0].citation).toMatchObject({
      fileName: 'two.txt', fileIndex: 1, matchQuality: 'exact',
    });
  });

  it('reads legacy matchedPages and uses neutral defaults without title overrides', async () => {
    const review = await build([['deterministic-verify', {
      categoryCounts: [{ id: 'handoff', label: 'Handoff', totalHits: 3, matchedPages: [4, 7] }],
    }]], { ...workflow, reviewBlueprint: { defaultViewKind: 'sheet', fields: workflow.reviewBlueprint!.fields } });
    expect(review).not.toHaveProperty('summaryTitle');
    expect(review.views.find((v) => v.kind === 'findings')).toMatchObject({
      title: 'Source Findings (1)', items: [{ title: 'Handoff (3 rule matches across 2 pages)', citation: { pageNum: 4 } }],
    });
    expect(review.views.find((v): v is HarnessSheetView => v.kind === 'sheet')?.rows[0].field).toMatchObject({
      value: '3 rule matches across 2 pages', citation: { pageNum: 4 },
    });
  });

  it('retains the high warning default for uncited pages without known rule severities', async () => {
    const review = await build([['deterministic-verify', {
      uncitedHighRiskPages: [{ categories: ['unlisted'], pageNum: 1 }],
    }]]);
    expect(review.views.find((v): v is HarnessFindingsView => v.kind === 'findings')?.items[0].severity).toBe('high');
  });

  it('keeps explicit package titles instead of applying blueprint overrides', async () => {
    const explicit = {
      schemaVersion: 'review_package@1', title: 'Agent report', summaryTitle: 'Agent overview',
      summaryMarkdown: 'All entries reviewed.', sourceFiles: [],
      views: [{ kind: 'findings', viewId: 'notes', title: 'Agent findings', items: [] }],
    };
    expect(await build([['cursor-agent', { reviewPackage: explicit }]])).toEqual(explicit);
  });
});

describe('learningHarness shared contracts & structural invariants', () => {
  it('supports all three department training modes', () => {
    expect(Object.keys(HARNESS_WORKFLOW_MODE_META)).toEqual([
      'document-validation',
      'qa-grounding',
      'rubric-audit',
    ]);
    expect(HARNESS_REASON_CODES.map((r) => r.code)).toContain('wrong_citation');
    expect(HARNESS_REASON_CODES.map((r) => r.code)).toContain('outdated_rule');
  });

  it('blocks uncited critical findings in rubric audits', () => {
    const summary = evaluatePromptfooAssertions({
      suiteRef: 'rubric-check',
      assertions: [
        { id: 'no-uncited', description: 'Critical findings must cite evidence', type: 'no-uncited-critical' },
      ],
      reviewPackage: {
        schemaVersion: 'review_package@1',
        title: 'Audit',
        summaryMarkdown: 'Audit summary',
        sourceFiles: [],
        views: [
          {
            viewId: 'findings',
            kind: 'findings',
            title: 'Findings',
            items: [
              {
                findingId: 'f1',
                category: 'Legal',
                title: 'Unlimited Liability',
                detail: 'Uncapped indemnity.',
                severity: 'critical',
                status: 'fail',
                origin: 'found',
              },
            ],
          },
        ],
      },
    });

    expect(summary.passedChecks).toBe(0);
    expect(summary.checks[0].passed).toBe(false);
  });

  it('parses fenced JSON extractedFields and summaryMarkdown from cursor-agent step output', () => {
    const parsed = parseAgentExtractionFromStepOutput({
      output: [
        'Finished reading solicitation.',
        '```json',
        JSON.stringify({
          summaryMarkdown: 'Liquidated damages found on page 12.',
          extractedFields: {
            liquidated_damages: {
              value: 'Yes, there are penalties for non-performance',
              origin: 'found',
              confidence: 'high',
              pageNum: 12,
              sectionRef: '2. Violation; liability for unpaid wages',
              verbatimQuote: 'liquidated damages shall be computed with respect to each individual laborer',
              reasoning: 'Explicit liquidated damages clause on page 12.',
            },
            anticipated_annual_spread: {
              value: null,
              origin: 'missing_from_source',
            },
          },
        }),
        '```',
      ].join('\n'),
    });

    expect(parsed.summaryMarkdown).toBe('Liquidated damages found on page 12.');
    expect(parsed.extractedFields.liquidated_damages).toMatchObject({
      value: 'Yes, there are penalties for non-performance',
      origin: 'found',
      confidence: 'high',
      pageNum: 12,
    });
    expect(parsed.extractedFields.anticipated_annual_spread).toMatchObject({
      value: null,
      origin: 'missing_from_source',
    });
  });
});
