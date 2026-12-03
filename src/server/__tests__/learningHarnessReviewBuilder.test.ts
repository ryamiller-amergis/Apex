import { describe, expect, it } from '@jest/globals';
import { HARNESS_REASON_CODES, HARNESS_WORKFLOW_MODE_META } from '../../shared/types/learningHarness';
import { evaluatePromptfooAssertions } from '../services/learningHarnessPromptfooService';
import { parseAgentExtractionFromStepOutput } from '../services/learningHarnessReviewBuilder';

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
