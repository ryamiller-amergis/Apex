import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HarnessReviewRecord } from '../../../shared/types/learningHarness';
import { LearningHarnessReviewView } from '../LearningHarnessReviewView';
import { citationQuality } from '../LearningHarnessFindingVerification';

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
      files: [
        {
          fileIndex: 0,
          fileName: 'RFP.pdf',
          mimeType: 'application/pdf',
          totalPages: 213,
        },
      ],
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
        {
          fileIndex: 0,
          fileName: 'RFP.pdf',
          mimeType: 'application/pdf',
          totalPages: 213,
        },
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
                exportTarget: {
                  deliverableId: 'scorecard',
                  sheet: 'Gov Scorecard',
                  cell: 'F5',
                },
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
                exportTarget: {
                  deliverableId: 'scorecard',
                  sheet: 'Gov Scorecard',
                  cell: 'F10',
                },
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
        {
          id: 'a1',
          description: 'Citations required',
          type: 'required-citations',
          passed: true,
        },
        {
          id: 'a2',
          description: 'Allowed options',
          type: 'allowed-options',
          passed: true,
        },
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
  it('distinguishes confirmed, possible, page-only, and unverified evidence', () => {
    const citation = { sourceType: 'uploaded-document', pageNum: 12, verbatimQuote: 'Passage' } as const;
    expect(citationQuality({ ...citation, matchQuality: 'exact' })).toBe('Exact match');
    expect(citationQuality({ ...citation, matchQuality: 'possible' })).toBe('Possible match');
    expect(citationQuality({ ...citation, matchQuality: 'page-only' })).toBe('Page only');
    expect(citationQuality(citation)).toBe('Match not verified');
  });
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
    expect(within(screen.getByTestId('mock-pdf-canvas')).getByText('PDF Page 1')).toBeVisible();
    expect(screen.getByTestId('mock-pdf-canvas')).not.toHaveTextContent('Highlight:');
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
    expect(screen.getByTestId('mock-pdf-canvas')).toHaveTextContent('PDF Page 12');
    fireEvent.click(screen.getByTestId('review-field-client_relationship'));
    expect(screen.getByTestId('mock-pdf-canvas')).not.toHaveTextContent('Highlight:');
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
        views: [
          {
            kind: 'findings',
            viewId: 'findings',
            title: 'Release findings',
            items: [],
          },
        ],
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
      expect.objectContaining({
        reviewId: review.id,
        decision: 'approved',
        corrections: [],
      }),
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
    const approveButton = screen.getByRole('button', {
      name: 'Waiting for approval step',
    });
    expect(approveButton).toBeDisabled();
    fireEvent.click(approveButton);
    expect(mockSubmitMutateAsync).not.toHaveBeenCalled();
  });

  function withFindings() {
    const review = buildReview();
    const common = {
      origin: 'found',
      status: 'fail',
      category: 'Terms',
      detail: 'Check the clause.',
    } as const;
    review.reviewPackage.views.push({
      kind: 'findings',
      viewId: 'clauses',
      title: 'Clauses',
      items: [
        { ...common, findingId: 'low', severity: 'low', title: 'Style choice' },
        {
          ...common,
          findingId: 'risk',
          severity: 'critical',
          title: 'Uncapped liability',
          citation: {
            sourceType: 'uploaded-document',
            fileName: 'RFP.pdf',
            pageNum: 12,
            matchQuality: 'possible',
            verbatimQuote: 'liability claim',
          },
        },
      ],
    });
    return review;
  }

  it('prioritizes critical findings, clears unrelated evidence and submits only explicit verdicts', async () => {
    const review = withFindings();
    mockSubmitMutateAsync.mockResolvedValue({
      review: {
        ...review,
        status: 'approved',
        finalizedPayload: {
          findingDecisions: [
            {
              viewId: 'clauses',
              findingId: 'risk',
              verdict: 'unsupported',
              reason: 'wrong-conclusion',
            },
          ],
        },
      },
      evalRun: { passedChecks: 1, totalChecks: 2 },
    });
    renderWithQuery(
      <LearningHarnessReviewView
        project={review.project}
        review={review}
        canSubmit
        onBack={jest.fn()}
      />,
    );
    const risk = within(screen.getByTestId('review-finding-risk'));
    const low = within(screen.getByTestId('review-finding-low'));
    expect(screen.getAllByTestId(/^review-finding-(risk|low)$/)[0]).toHaveTextContent(
      'Uncapped liability',
    );
    expect(risk.getByText('Flagged for review')).toBeVisible();
    expect(risk.getByRole('button', { name: /possible match/i })).toBeVisible();
    expect(low.getByText(/optional/i)).toBeVisible();
    fireEvent.click(screen.getByTestId('mock-pdf-select-text'));
    expect(screen.queryByTestId('evidence-apply-selection-btn')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('review-finding-low'));
    expect(screen.getByTestId('mock-pdf-canvas')).not.toHaveTextContent('Highlight:');
    fireEvent.click(risk.getByRole('button', { name: "Can't tell" }));
    expect(screen.getByText('1 unresolved critical finding')).toBeVisible();
    fireEvent.click(risk.getByRole('button', { name: 'No' }));
    fireEvent.click(risk.getByRole('button', { name: 'Wrong passage' }));
    fireEvent.click(risk.getByRole('button', { name: 'Yes' }));
    expect(risk.queryByRole('button', { name: 'Wrong passage' })).not.toBeInTheDocument();
    fireEvent.click(risk.getByRole('button', { name: 'No' }));
    fireEvent.click(risk.getByRole('button', { name: 'Wrong conclusion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve review' }));
    expect(mockSubmitMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        findingDecisions: [
          {
            viewId: 'clauses',
            findingId: 'risk',
            verdict: 'unsupported',
            reason: 'wrong-conclusion',
          },
        ],
      }),
    );
    await waitFor(() => expect(risk.queryByRole('button', { name: 'No' })).not.toBeInTheDocument());
    expect(risk.getByText('Wrong conclusion')).toBeVisible();
    expect(low.getByText('No verification recorded')).toBeVisible();
  });

  it('adds explicitly cited missed findings without an AI findings view', async () => {
    const review = buildReview();
    mockSubmitMutateAsync.mockResolvedValue({
      evalRun: { passedChecks: 1, totalChecks: 1 },
    });
    renderWithQuery(
      <LearningHarnessReviewView
        project={review.project}
        review={review}
        canSubmit
        onBack={jest.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add missed finding' }));
    fireEvent.change(screen.getByLabelText('Missed finding'), {
      target: { value: 'Unlisted deadline' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save missed finding' }));
    expect(await screen.findByText('Choose a source.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Evidence source'), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByLabelText('Page'), {
      target: { value: '12' },
    });
    fireEvent.change(screen.getByLabelText('Source passage'), {
      target: { value: 'Before 5 PM.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save missed finding' }));
    expect(await screen.findByText('Unlisted deadline')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(mockSubmitMutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        findingDecisions: [],
        missedFindings: [
          {
            title: 'Unlisted deadline',
            severity: 'medium',
            citation: {
              sourceType: 'uploaded-document',
              fileIndex: 0,
              fileName: 'RFP.pdf',
              pageNum: 12,
              verbatimQuote: 'Before 5 PM.',
            },
          },
        ],
      }),
    );
    expect(await screen.findByText(/Marked rejected/)).toBeVisible();
  });

  it('only blocks submission when the missed-finding form has unsaved input', () => {
    const review = buildReview();
    renderWithQuery(
      <LearningHarnessReviewView
        project={review.project}
        review={review}
        canSubmit
        onBack={jest.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add missed finding' }));
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Approve review' })).toBeEnabled();
    expect(
      screen.queryByText('Save or cancel the missed finding before submitting.'),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Executive Brief' }));
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Approve review' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Add missed finding' }));
    fireEvent.change(screen.getByLabelText('Missed finding'), {
      target: { value: 'Draft finding' },
    });
    expect(screen.getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Approve review' })).toBeDisabled();
    expect(
      screen.getByText('Save or cancel the missed finding before submitting.'),
    ).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Approve review' })).toBeEnabled();
  });

  it('uses the refreshed server decision and keeps older reviews and unauthorized sessions read-only', () => {
    const review = withFindings();
    const qc = new QueryClient();
    const ui = (record: HarnessReviewRecord, canSubmit: boolean) => (
      <QueryClientProvider client={qc}>
        <LearningHarnessReviewView
          project={record.project}
          review={record}
          canSubmit={canSubmit}
          onBack={jest.fn()}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(ui(review, false));
    expect(screen.queryByRole('button', { name: 'Yes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add missed finding' })).not.toBeInTheDocument();
    rerender(ui(review, true));
    fireEvent.click(
      within(screen.getByTestId('review-finding-risk')).getByRole('button', {
        name: 'Yes',
      }),
    );
    rerender(
      ui(
        {
          ...review,
          status: 'rejected',
          finalizedPayload: {
            findingDecisions: [{ viewId: 'clauses', findingId: 'risk', verdict: 'uncertain' }],
            missedFindings: [
              {
                title: 'Coverage limit',
                severity: 'high',
                citation: {
                  sourceType: 'repo-file',
                  repoPath: 'terms.md',
                  verbatimQuote: 'Ten million.',
                },
              },
            ],
          },
        },
        true,
      ),
    );
    expect(screen.getByText('Uncertain')).toBeVisible();
    expect(screen.queryByRole('button', { name: "Can't tell" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Missed findings (1)' }));
    expect(screen.getByText('Coverage limit')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Remove missed finding' })).not.toBeInTheDocument();
    rerender(
      ui(
        {
          ...review,
          id: 'legacy',
          status: 'approved',
          finalizedPayload: { values: {} },
        },
        true,
      ),
    );
    expect(screen.getAllByText('No verification recorded')).toHaveLength(2);
  });
});
