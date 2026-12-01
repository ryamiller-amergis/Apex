import { fireEvent, render, screen } from '@testing-library/react';
import { PlaybookGateReviewPanel, formatGateDeadline } from '../PlaybookGateReviewPanel';
import type { PlaybookRunDetail } from '../../../shared/types/playbook';

const mutate = jest.fn();
const usePlaybookGate = jest.fn();

jest.mock('../../hooks/usePlaybookRuns', () => ({
  PlaybookRunApiError: class PlaybookRunApiError extends Error {},
  usePlaybookGate: (...args: unknown[]) => usePlaybookGate(...args),
  usePlaybookGateDecision: () => ({ mutate, isPending: false }),
}));

const run: PlaybookRunDetail = {
  runId: 'run-1',
  project: 'Apex',
  definitionId: 'def-1',
  definitionName: 'Validation',
  definitionVersionId: 'version-1',
  versionNumber: 1,
  status: 'suspended',
  initiatorUserId: 'owner',
  startedAt: '2026-09-22T12:00:00.000Z',
  completedAt: null,
  currentStepId: 'gate',
  suspension: {
    stepId: 'gate',
    reason: 'approval_gate',
    deadline: '2026-09-23T12:00:00.000Z',
  },
  steps: [{
    id: 'step-run-1',
    runId: 'run-1',
    stepId: 'gate',
    stepType: 'approval-gate',
    status: 'suspended',
    agentRunId: null,
    resumeToken: null,
    outputInline: null,
    outputBlobRef: null,
    gatePoolKey: 'design_doc',
    expiresAt: '2026-09-23T12:00:00.000Z',
    startedAt: '2026-09-22T12:00:00.000Z',
    completedAt: null,
    createdAt: '2026-09-22T12:00:00.000Z',
    updatedAt: '2026-09-22T12:00:00.000Z',
  }],
};

const unpooledRun: PlaybookRunDetail = {
  ...run,
  steps: [{
    ...run.steps[0],
    gatePoolKey: null,
    inputInline: { subject: 'Approve the run before the agent sends work outside Apex' },
  }],
};

describe('PlaybookGateReviewPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    usePlaybookGate.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        runId: 'run-1',
        stepRunId: 'step-run-1',
        subject: 'Review release',
        deadline: '2026-09-23T12:00:00.000Z',
        approvalMode: 'all_required',
        eligibleApproverCount: 2,
        currentUserDecision: null,
        hasInputFields: true,
        canDecide: true,
        fields: [{ path: 'targetUrl', label: 'Target Url', value: 'https://example.test' }],
      },
    });
  });

  it('renders labeled fields and accessible decision controls', () => {
    render(<PlaybookGateReviewPanel project="Apex" run={run} />);
    expect(screen.getByText('Target Url')).toBeInTheDocument();
    expect(screen.getByText('https://example.test')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('playbook-gate-approve'));
    expect(mutate).toHaveBeenCalledWith({ decision: 'approved' });
  });

  it('renders an empty labeled input section', () => {
    usePlaybookGate.mockReturnValue({
      isPending: false,
      isError: false,
      data: {
        subject: 'Empty step',
        approvalMode: 'any_one',
        hasInputFields: false,
        canDecide: true,
        fields: [],
      },
    });
    render(<PlaybookGateReviewPanel project="Apex" run={run} />);
    expect(screen.getByText('What the next step will use')).toBeInTheDocument();
    expect(screen.getByTestId('playbook-gate-empty-inputs')).toBeInTheDocument();
  });

  it('lets the initiator decide a gate with no approver pool without calling the pooled endpoint', () => {
    render(<PlaybookGateReviewPanel project="Apex" run={unpooledRun} />);
    expect(usePlaybookGate).toHaveBeenCalledWith('Apex', null, null);
    expect(screen.getByTestId('playbook-gate-mode')).toHaveTextContent(
      'Decided by the person who started this run',
    );
    fireEvent.click(screen.getByTestId('playbook-gate-approve'));
    expect(mutate).toHaveBeenCalledWith({ decision: 'approved' });
  });

  it('sends the note with the decision', () => {
    render(<PlaybookGateReviewPanel project="Apex" run={unpooledRun} />);
    fireEvent.change(screen.getByTestId('playbook-gate-note'), { target: { value: ' Go with Option B. ' } });
    fireEvent.click(screen.getByTestId('playbook-gate-reject'));
    expect(mutate).toHaveBeenCalledWith({ decision: 'rejected', comment: 'Go with Option B.' });
  });

  it('shows the report as formatted text, not raw HTML', () => {
    render(
      <PlaybookGateReviewPanel
        project="Apex"
        run={unpooledRun}
        report="<p>Hi team,</p><p>We confirmed a <strong>code defect</strong>.</p>"
      />,
    );
    const report = screen.getByTestId('playbook-gate-report');
    expect(report).not.toHaveTextContent('<p>');
    // setupTests replaces react-markdown with its source text, so this is the Markdown it is given.
    expect(report).toHaveTextContent('We confirmed a **code defect**.');
  });

  it('minimizes the floating card to a pill and opens it again', () => {
    const onOpenDetails = jest.fn();
    render(
      <PlaybookGateReviewPanel project="Apex" run={unpooledRun} variant="floating" onOpenDetails={onOpenDetails} />,
    );
    fireEvent.click(screen.getByTestId('playbook-gate-open-details'));
    expect(onOpenDetails).toHaveBeenCalledWith('step-run-1');

    fireEvent.click(screen.getByTestId('playbook-gate-minimize'));
    expect(screen.queryByTestId('playbook-gate-approve')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('playbook-gate-expand'));
    expect(screen.getByTestId('playbook-gate-approve')).toBeInTheDocument();
  });
});

describe('formatGateDeadline', () => {
  const now = Date.parse('2026-12-01T15:00:00.000Z');

  it('says how long is left', () => {
    expect(formatGateDeadline('2026-12-01T15:46:00.000Z', now)).toMatch(/^Due in 46 min · /);
    expect(formatGateDeadline('2026-12-01T21:00:00.000Z', now)).toMatch(/^Due in 6 h · /);
  });

  it('says when the deadline has passed', () => {
    expect(formatGateDeadline('2026-12-01T14:00:00.000Z', now)).toMatch(/^Past due since /);
  });
});
