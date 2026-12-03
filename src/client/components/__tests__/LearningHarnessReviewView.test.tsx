import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HarnessReviewRecord } from '../../../shared/types/learningHarness';
import { LearningHarnessReviewView } from '../LearningHarnessReviewView';

const mockSubmitMutateAsync = jest.fn();
const mockSaveExampleMutateAsync = jest.fn();

jest.mock('../../hooks/useLearningHarness', () => ({
  harnessSourceFileUrl: (_project: string, runId: string, idx: number) =>
    `/api/learning-harness/runs/${runId}/source-files/${idx}`,
  useSubmitHarnessReview: () => ({
    isPending: false,
    mutateAsync: mockSubmitMutateAsync,
  }),
  useCreateTrainingExample: () => ({
    isPending: false,
    mutateAsync: mockSaveExampleMutateAsync,
  }),
  useHarnessSourcePages: () => ({
    isLoading: false,
    data: {
      runId: 'run-1',
      files: [{ fileIndex: 0, fileName: 'RFP.pdf', mimeType: 'application/pdf', totalPages: 213 }],
      totalPages: 213,
      pages: [
        {
          file: 'RFP.pdf',
          pageNum: 12,
          charCount: 80,
          scannedCandidate: false,
          text: 'Section 3.1: Proposals must be submitted electronically before 5 PM.',
        },
      ],
    },
  }),
  useHarnessKnowledgeFile: () => ({
    isLoading: false,
    data: {
      path: '.cursor/rules/bid-rules.mdc',
      content: 'Always verify insurance limits.',
      binary: false,
    },
  }),
}));

function buildReview(): HarnessReviewRecord {
  return {
    id: 'rev-1',
    project: 'Proposals',
    workflowId: 'wf-1',
    playbookRunId: 'run-1',
    gateStepRunId: 'step-1',
    title: 'LA County DPH RFP Review',
    status: 'pending',
    reviewPackage: {
      schemaVersion: 'review_package@1',
      title: 'LA County DPH RFP Review',
      summaryMarkdown: '## Executive Summary\nLA County DPH Staffing RFP.',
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
                inputType: 'text',
                confidence: 'high',
                citation: {
                  sourceType: 'uploaded-document',
                  fileIndex: 0,
                  fileName: 'RFP.pdf',
                  pageNum: 12,
                  verbatimQuote: 'Proposals must be submitted electronically',
                },
                exportTarget: { deliverableId: 'scorecard', sheet: 'Gov Scorecard', cell: 'F10' },
              },
            },
          ],
        },
      ],
    },
    finalizedPayload: null,
    promptfooSummary: {
      engine: 'promptfoo',
      suiteRef: 'inline',
      totalChecks: 2,
      passedChecks: 2,
      passRate: 1,
      evaluatedAt: new Date().toISOString(),
      checks: [
        { id: 'a1', description: 'Citations required', type: 'required-citations', passed: true },
        { id: 'a2', description: 'Allowed options', type: 'allowed-options', passed: true },
      ],
    },
    reviewedBy: null,
    reviewedAt: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    corrections: [],
  };
}

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('LearningHarnessReviewView', () => {
  beforeEach(() => {
    mockSubmitMutateAsync.mockReset();
    mockSaveExampleMutateAsync.mockReset();
  });

  it('separates Needs your input from Found in source, reveals reason chips on edit, and submits structured corrections', async () => {
    mockSubmitMutateAsync.mockResolvedValue({
      review: buildReview(),
      evalRun: { passedChecks: 2, totalChecks: 2 },
      gateAdvanced: true,
    });

    renderWithQuery(
      <LearningHarnessReviewView
        project="Proposals"
        review={buildReview()}
        canSubmit={true}
        onBack={jest.fn()}
      />,
    );

    // Missing-from-source banner & no Confirm button on missing field
    expect(screen.getByText(/Needs your input \(1 not in source files\)/i)).toBeInTheDocument();
    expect(screen.queryByTestId('review-confirm-client_relationship')).not.toBeInTheDocument();

    // Found-in-source banner & side-by-side extracted PDF page text
    expect(screen.getByText(/Found in source — verify \(1\)/i)).toBeInTheDocument();
    expect(screen.getByTestId('review-source-page-text')).toHaveTextContent(
      'Proposals must be submitted electronically',
    );

    // Fill missing field
    fireEvent.change(screen.getByTestId('review-input-client_relationship'), {
      target: { value: 'Existing Client' },
    });

    // Edit found field -> reveals reason chips
    fireEvent.change(screen.getByTestId('review-input-submission_format'), {
      target: { value: 'Electronic + 1 USB copy' },
    });
    const reasonBtn = screen.getByTestId('review-reason-submission_format-wrong_citation');
    fireEvent.click(reasonBtn);

    // Approve & Export
    fireEvent.click(screen.getByTestId('review-approve-btn'));

    await waitFor(() => {
      expect(mockSubmitMutateAsync).toHaveBeenCalledTimes(1);
    });

    const submitted = mockSubmitMutateAsync.mock.calls[0][0];
    expect(submitted.decision).toBe('approved');
    expect(submitted.corrections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          fieldKey: 'client_relationship',
          origin: 'missing_from_source',
          action: 'filled',
          humanValue: 'Existing Client',
        }),
        expect.objectContaining({
          fieldKey: 'submission_format',
          origin: 'found',
          action: 'edited',
          humanValue: 'Electronic + 1 USB copy',
          reasonCode: 'wrong_citation',
        }),
      ]),
    );
  });
});
