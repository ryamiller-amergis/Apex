import { describe, expect, it } from '@jest/globals';
import type {
  HarnessPromptfooAssertion,
  HarnessReviewPackageV1,
  HarnessTrainingExampleRecord,
} from '../../shared/types/learningHarness';
import {
  evaluatePromptfooAssertions,
  evaluateTrainingExamplesBenchmark,
} from '../services/learningHarnessPromptfooService';

function samplePackage(): HarnessReviewPackageV1 {
  return {
    schemaVersion: 'review_package@1',
    title: 'Sample RFP Review',
    summaryMarkdown: 'Executive summary mentions LA County DPH and staffing scope.',
    sourceFiles: [
      { fileIndex: 0, fileName: 'RFP.pdf', mimeType: 'application/pdf', totalPages: 213 },
    ],
    views: [
      {
        viewId: 'scorecard',
        kind: 'sheet',
        title: 'Bid Scorecard',
        rows: [
          {
            rowId: 'r1',
            category: 'Relationship',
            prompt: 'Client Relationship',
            field: {
              fieldKey: 'client_relationship',
              label: 'Client Relationship',
              origin: 'missing_from_source',
              value: null,
              inputType: 'select',
              options: ['Existing Client', 'New Logo'],
              exportTarget: { deliverableId: 'scorecard', sheet: 'Gov Scorecard', cell: 'F5' },
            },
          },
          {
            rowId: 'r2',
            category: 'Submission',
            prompt: 'Submission Format',
            field: {
              fieldKey: 'submission_format',
              label: 'Submission Format',
              origin: 'found',
              value: 'Electronic Only',
              inputType: 'select',
              options: ['Electronic Only', 'Hard Copy'],
              confidence: 'high',
              citation: {
                sourceType: 'uploaded-document',
                fileName: 'RFP.pdf',
                pageNum: 12,
                verbatimQuote: 'Proposals must be submitted electronically.',
              },
            },
          },
        ],
      },
      {
        viewId: 'findings',
        kind: 'findings',
        title: 'Source Clauses',
        items: [
          {
            findingId: 'f1',
            category: 'Compliance',
            title: 'Living Wage Ordinance',
            detail: 'Applies to all contractor staff.',
            severity: 'critical',
            status: 'warning',
            origin: 'found',
            confidence: 'high',
            citation: {
              sourceType: 'uploaded-document',
              fileName: 'RFP.pdf',
              pageNum: 45,
              verbatimQuote: 'Contractor shall comply with the Living Wage Ordinance.',
            },
          },
        ],
      },
    ],
  };
}

describe('learningHarnessPromptfooService', () => {
  it('passes required-citations, allowed-options, no-uncited-critical, and contains on well-grounded packages', () => {
    const assertions: HarnessPromptfooAssertion[] = [
      { id: 'cit', description: 'Citations required', type: 'required-citations' },
      { id: 'opt', description: 'Allowed options', type: 'allowed-options' },
      { id: 'crit', description: 'No uncited critical', type: 'no-uncited-critical' },
      { id: 'county', description: 'Mentions LA County', type: 'contains', value: 'LA County' },
    ];

    const summary = evaluatePromptfooAssertions({
      reviewPackage: samplePackage(),
      assertions,
      suiteRef: 'inline',
    });

    expect(summary.totalChecks).toBe(4);
    expect(summary.passedChecks).toBe(4);
    expect(summary.passRate).toBe(100);
  });

  it('fails required-citations when an AI-found field lacks a citation, while ignoring missing_from_source fields', () => {
    const pkg = samplePackage();
    if (pkg.views[0].kind === 'sheet') {
      pkg.views[0].rows[1].field.citation = undefined;
    }

    const summary = evaluatePromptfooAssertions({
      reviewPackage: pkg,
      assertions: [{ id: 'cit', description: 'Citations required', type: 'required-citations' }],
      suiteRef: 'inline',
    });

    expect(summary.passedChecks).toBe(0);
    expect(summary.checks[0].reason).toContain('Submission Format');
    expect(summary.checks[0].reason).not.toContain('Client Relationship');
  });

  it('fails allowed-options when an answer falls outside configured dropdown choices', () => {
    const pkg = samplePackage();
    const summary = evaluatePromptfooAssertions({
      reviewPackage: pkg,
      assertions: [{ id: 'opt', description: 'Allowed options', type: 'allowed-options' }],
      suiteRef: 'inline',
      valueOverrides: { submission_format: 'Carrier Pigeon' },
    });

    expect(summary.passedChecks).toBe(0);
    expect(summary.checks[0].reason).toContain('Submission Format');
  });

  it('grades golden training examples across modes', () => {
    const examples: HarnessTrainingExampleRecord[] = [
      {
        id: 'ex-12345678',
        project: 'Proposals',
        workflowId: 'wf-1',
        sourceReviewId: null,
        mode: 'qa-grounding',
        title: 'Minimum Qualifications Check',
        inputSummary: 'Does Amergis meet 5-year municipal staffing requirement?',
        inputPayload: {},
        expectedOutput: { answer: 'Yes — documented in past performance repository.' },
        referenceCitations: [{ sourceType: 'repo-file', repoPath: 'context/company-profile.md' }],
        assertions: [
          { id: 'a1', description: 'Mentions past performance', type: 'contains', value: 'past performance' },
        ],
        tags: ['proposals'],
        createdBy: 'u1',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const summary = evaluateTrainingExamplesBenchmark({
      examples,
      suiteRef: 'golden-benchmark',
    });

    expect(summary.totalChecks).toBe(2);
    expect(summary.passedChecks).toBe(2);
  });
});
