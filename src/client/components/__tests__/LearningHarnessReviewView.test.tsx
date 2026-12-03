import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HarnessReviewRecord } from '../../../shared/types/learningHarness';
import { LearningHarnessReviewView } from '../LearningHarnessReviewView';

const mockSubmitMutateAsync = jest.fn();
const mockSaveExampleMutateAsync = jest.fn();

jest.mock('react-markdown', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

jest.mock('remark-gfm', () => ({
  __esModule: true,
  default: () => {},
}));

jest.mock('../LearningHarnessPdfCanvas', () => ({
  LearningHarnessPdfCanvas: ({
    pageNum,
    activeQuote,
    onTextSelected,
  }: {
    pageNum: number;
    activeQuote?: string | null;
    onTextSelected?: (t: string) => void;
  }) => (
    <div data-testid="mock-pdf-canvas">
      <span>PDF Page {pageNum}</span>
      {activeQuote && <span>Highlight: {activeQuote}</span>}
      <button
        type="button"
        data-testid="mock-pdf-select-text"
        onClick={() => onTextSelected?.('Electronic Only via Portal')}
      >
        Simulate PDF Selection
      </button>
    </div>
  ),
}));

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
  useHarnessSourceFileHtml: () => ({
    isLoading: false,
    data: null,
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
      summaryTitle: 'Executive Brief',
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
      passRate: 100,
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

  it('renders visual PDF viewer, full-doc citation minimap, triage bar, scorecard grid, click-to-snip fill, and submits corrections', async () => {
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

    // Visual PDF canvas + full-document citation minimap on left
    expect(screen.getByTestId('mock-pdf-canvas')).toHaveTextContent('PDF Page 12');
    expect(screen.getByTestId('evidence-citation-minimap')).toBeInTheDocument();
    expect(screen.getByTestId('minimap-page-12')).toBeInTheDocument();

    // Triage strip + plain-English "why" badge + scorecard table grid on right
    expect(screen.getByTestId('review-triage-strip')).toHaveTextContent('Review Progress');
    expect(screen.getByTestId('review-why-client_relationship')).toHaveTextContent(
      'Not in source files — human input required',
    );
    expect(screen.getByTestId('review-scorecard-table')).toBeInTheDocument();
    expect(screen.queryByTestId('review-confirm-client_relationship')).not.toBeInTheDocument();

    // Fill missing field
    fireEvent.change(screen.getByTestId('review-input-client_relationship'), {
      target: { value: 'Existing Client' },
    });

    // Click found field row -> click-to-snip from visual PDF fills it directly!
    fireEvent.click(screen.getByTestId('review-field-submission_format'));
    fireEvent.click(screen.getByTestId('mock-pdf-select-text'));
    fireEvent.click(screen.getByTestId('evidence-apply-selection-btn'));

    expect(screen.getByTestId('review-input-submission_format')).toHaveValue(
      'Electronic Only via Portal',
    );

    // Editing reveals reason chips -> pick one
    fireEvent.click(screen.getByTestId('review-reason-submission_format-wrong_citation'));

    fireEvent.click(screen.getByRole('button', { name: 'Executive Brief' }));
    expect(screen.getByTestId('review-summary-markdown')).toHaveTextContent('LA County DPH');
    fireEvent.click(screen.getByRole('button', { name: 'Approve review' }));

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
          humanValue: 'Electronic Only via Portal',
          reasonCode: 'wrong_citation',
        }),
      ]),
    );
  });

  it('approves a standalone findings review with the default summary title', async () => {
    const review: HarnessReviewRecord = {
      ...buildReview(),
      project: 'Engineering',
      title: 'Release readiness',
      playbookRunId: null,
      gateStepRunId: null,
      reviewPackage: {
        schemaVersion: 'review_package@1',
        title: 'Release readiness',
        summaryMarkdown: 'No outstanding release issues.',
        sourceFiles: [],
        views: [{ kind: 'findings', viewId: 'findings', title: 'Release findings', items: [] }],
      },
    };
    mockSubmitMutateAsync.mockResolvedValue({
      evalRun: { passedChecks: 2, totalChecks: 2 },
      gateAdvanced: false,
    });
    renderWithQuery(
      <LearningHarnessReviewView
        project={review.project}
        review={review}
        canSubmit
        onBack={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(screen.getByTestId('review-summary-markdown')).toHaveTextContent(
      'No outstanding release issues.',
    );
    expect(screen.queryByTestId('review-awaiting-pregate-banner')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Approve review' }));
    expect(await screen.findByText('Approved! Promptfoo scored 2/2.')).toBeInTheDocument();
    expect(mockSubmitMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ reviewId: review.id, decision: 'approved', corrections: [] }),
    );
  });

  it('waits for the playbook approval step without claiming extraction is running', () => {
    const review = { ...buildReview(), gateStepRunId: null };
    renderWithQuery(
      <LearningHarnessReviewView
        project={review.project}
        review={review}
        canSubmit
        onBack={jest.fn()}
      />,
    );
    expect(screen.getByTestId('review-awaiting-pregate-banner')).toHaveTextContent(
      'You can approve this review when the playbook reaches its approval step.',
    );
    const approveButton = screen.getByRole('button', { name: 'Waiting for approval step' });
    expect(approveButton).toBeDisabled();
    fireEvent.click(approveButton);
    expect(mockSubmitMutateAsync).not.toHaveBeenCalled();
  });
});
