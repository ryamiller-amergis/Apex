import { describe, expect, it } from '@jest/globals';
import { HARNESS_REASON_CODES, HARNESS_WORKFLOW_MODE_META } from '../../shared/types/learningHarness';
import { evaluatePromptfooAssertions } from '../services/learningHarnessPromptfooService';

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
});
