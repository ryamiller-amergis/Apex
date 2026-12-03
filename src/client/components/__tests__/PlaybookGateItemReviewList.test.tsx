import { fireEvent, render, screen } from '@testing-library/react';
import { PlaybookGateReviewPanel } from '../PlaybookGateReviewPanel';
import type { PlaybookRunDetail } from '../../../shared/types/playbook';

const mockMutate = jest.fn();

jest.mock('../../hooks/usePlaybookRuns', () => ({
  PlaybookRunApiError: class PlaybookRunApiError extends Error {},
  usePlaybookGate: () => ({ data: null, isPending: false, isError: false }),
  usePlaybookGateDecision: () => ({ mutate: mockMutate, isPending: false, isError: false }),
}));

jest.mock('../MarkdownWithMermaid', () => ({
  MarkdownWithMermaid: ({ content }: { content: string }) => <div>{content}</div>,
}));

function buildRunWithReviewItems(): PlaybookRunDetail {
  return {
    runId: 'run-prop-1',
    project: 'Proposals',
    definitionId: 'def-prop-1',
    definitionName: 'Proposal Front-End Intake',
    definitionVersionId: 'ver-1',
    versionNumber: 1,
    status: 'suspended',
    initiatorUserId: 'ryan',
    startedAt: '2026-12-03T01:00:00.000Z',
    completedAt: null,
    currentStepId: 'lead_review',
    suspension: {
      stepId: 'lead_review',
      reason: 'approval_gate',
      deadline: '2026-12-05T01:00:00.000Z',
    },
    steps: [
      {
        id: 'step-gate-1',
        runId: 'run-prop-1',
        stepId: 'lead_review',
        stepType: 'approval-gate',
        title: 'Proposal Lead Review',
        status: 'suspended',
        agentRunId: null,
        resumeToken: null,
        inputInline: {
          subject: 'Review LA County DPH Bid Qualification',
          reviewItems: [
            {
              itemKey: 'q2_penalties',
              category: 'Scorecard',
              label: 'Q2 Non-Performance Penalties',
              value: 'Yes, there are penalties for non-performance',
              confidence: 'high',
              sourceCitation: 'RFP p.91 §7.4',
            },
            {
              itemKey: 'q4_award',
              category: 'Scorecard',
              label: 'Q4 Award Structure',
              value: 'Single award',
              confidence: 'medium',
              sourceCitation: 'RFP p.14 §1.6',
            },
            {
              itemKey: 'q1_scope',
              category: 'Triage',
              label: 'Q1 Service Scope In-Bounds',
              value: '[Needs Sales Input]',
              confidence: 'needs_input',
            },
          ],
        },
        outputInline: null,
        outputBlobRef: null,
        expiresAt: '2026-12-05T01:00:00.000Z',
        startedAt: '2026-12-03T01:01:00.000Z',
        completedAt: null,
        createdAt: '2026-12-03T01:01:00.000Z',
        updatedAt: '2026-12-03T01:01:00.000Z',
      },
    ],
  };
}

describe('PlaybookGateReviewPanel per-item review (Slice 3)', () => {
  beforeEach(() => {
    mockMutate.mockReset();
  });

  it('supports bulk Accept all high-confidence, inline Edit with reason code, Missing Context, and atomic submission', () => {
    render(
      <PlaybookGateReviewPanel
        project="Proposals"
        run={buildRunWithReviewItems()}
        variant="floating"
      />,
    );

    expect(screen.getByTestId('playbook-gate-item-review-list')).toBeInTheDocument();
    expect(screen.getByTestId('playbook-gate-item-confidence-q2_penalties')).toHaveTextContent('High confidence');
    expect(screen.getByTestId('playbook-gate-item-citation-q2_penalties')).toHaveTextContent('RFP p.91 §7.4');
    expect(screen.getByTestId('playbook-gate-item-review-summary')).toHaveTextContent('0 of 3 items reviewed');

    // 1. Bulk accept high-confidence (only q2_penalties is high)
    fireEvent.click(screen.getByTestId('playbook-gate-accept-high'));
    expect(screen.getByTestId('playbook-gate-item-review-summary')).toHaveTextContent('1 of 3 items reviewed');
    expect(screen.getByTestId('playbook-gate-item-accept-q2_penalties')).toHaveAttribute('aria-pressed', 'true');

    // 2. Inline edit q4_award + choose reason chip + note
    fireEvent.click(screen.getByTestId('playbook-gate-item-edit-q4_award'));
    fireEvent.change(screen.getByTestId('playbook-gate-item-edit-input-q4_award'), {
      target: { value: 'Multi but no preference determined' },
    });
    fireEvent.click(screen.getByTestId('playbook-gate-item-reason-q4_award-wrong_citation'));
    fireEvent.change(screen.getByTestId('playbook-gate-item-note-q4_award'), {
      target: { value: 'Section 1.6 permits multiple awards' },
    });

    // 3. Flag q1_scope as Missing context
    fireEvent.click(screen.getByTestId('playbook-gate-item-missing-q1_scope'));
    expect(screen.getByTestId('playbook-gate-item-review-summary')).toHaveTextContent('3 of 3 items reviewed');

    // 4. Approve gate atomically
    fireEvent.click(screen.getByTestId('playbook-gate-approve'));

    expect(mockMutate).toHaveBeenCalledWith({
      decision: 'approved',
      itemReviews: [
        {
          itemKey: 'q2_penalties',
          disposition: 'accepted',
        },
        {
          itemKey: 'q4_award',
          disposition: 'edited',
          editedValue: 'Multi but no preference determined',
          reasonCode: 'wrong_citation',
          reasonNote: 'Section 1.6 permits multiple awards',
        },
        {
          itemKey: 'q1_scope',
          disposition: 'missing_context',
          reasonCode: 'missing_company_doc',
        },
      ],
    });
  });
});
