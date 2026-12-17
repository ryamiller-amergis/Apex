import { fireEvent, render, screen } from '@testing-library/react';
import type { IncidentAssistantProposal } from '../../../shared/types/incidentTriage';
import { IncidentAssistantProposals } from '../IncidentAssistantProposals';

const mockUseProposals = jest.fn();
const mockUseActions = jest.fn();
jest.mock('../../hooks/useIncidentTriage', () => ({
  useIncidentAssistantProposals: (...args: unknown[]) => mockUseProposals(...args),
  useIncidentAssistantProposalActions: (...args: unknown[]) => mockUseActions(...args),
}));

const PENDING: IncidentAssistantProposal = {
  id: 'proposal-1',
  status: 'pending',
  fields: { short_description: 'Timecard page fails on save' },
  workNote: 'Checked the logs with the reporter.',
  adoIssue: null,
  adoWorkItem: null,
  reason: 'The summary does not match the cause.',
  error: null,
  createdAt: '2026-12-16T10:00:00.000Z',
};

const mockConfirm = jest.fn();
const mockDiscard = jest.fn();

function renderCard(isRunning = false) {
  return render(
    <IncidentAssistantProposals
      project="MaxView"
      incidentId="inc-1"
      threadId="thread-1"
      isRunning={isRunning}
    />,
  );
}

describe('IncidentAssistantProposals', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseActions.mockReturnValue({
      confirm: { isPending: false, error: null, mutate: mockConfirm },
      discard: { isPending: false, error: null, mutate: mockDiscard },
    });
  });

  it('renders nothing when there are no proposals', () => {
    mockUseProposals.mockReturnValue({ data: [] });

    const { container } = renderCard();

    expect(container).toBeEmptyDOMElement();
    expect(mockUseProposals).toHaveBeenCalledWith('MaxView', 'thread-1', false);
  });

  it('shows the fields, the work note, and the reason of a pending change', () => {
    mockUseProposals.mockReturnValue({ data: [PENDING] });

    renderCard();

    expect(screen.getByText('1 change to review')).toBeInTheDocument();
    expect(screen.getByText('short_description')).toBeInTheDocument();
    expect(screen.getByText('Timecard page fails on save')).toBeInTheDocument();
    expect(screen.getByText('Checked the logs with the reporter.')).toBeInTheDocument();
    expect(screen.getByText('The summary does not match the cause.')).toBeInTheDocument();
  });

  it('confirms and discards a change by its id', () => {
    mockUseProposals.mockReturnValue({ data: [PENDING] });

    renderCard();
    fireEvent.click(screen.getByTestId('incident-assistant-proposal-proposal-1-confirm'));
    fireEvent.click(screen.getByTestId('incident-assistant-proposal-proposal-1-discard'));

    expect(mockConfirm).toHaveBeenCalledWith('proposal-1');
    expect(mockDiscard).toHaveBeenCalledWith('proposal-1');
  });

  it('does not allow Confirm while the agent is still running', () => {
    mockUseProposals.mockReturnValue({ data: [PENDING] });

    renderCard(true);

    expect(screen.getByTestId('incident-assistant-proposal-proposal-1-confirm')).toBeDisabled();
    expect(mockUseProposals).toHaveBeenCalledWith('MaxView', 'thread-1', true);
  });

  it('shows the error of a failed change and offers Try again and Dismiss', () => {
    mockUseProposals.mockReturnValue({
      data: [{ ...PENDING, status: 'failed', error: 'Field "state" is read-only in ServiceNow' }],
    });

    renderCard();

    expect(screen.getByTestId('incident-assistant-proposal-proposal-1-error')).toHaveTextContent(
      'Field "state" is read-only in ServiceNow',
    );
    expect(screen.getByTestId('incident-assistant-proposal-proposal-1-confirm')).toHaveTextContent('Try again');
    expect(screen.getByTestId('incident-assistant-proposal-proposal-1-discard')).toHaveTextContent('Dismiss');
    expect(screen.getByText('Changes that could not be applied')).toBeInTheDocument();
  });

  it('shows the title, description, and assignee of a drafted Azure DevOps ticket', () => {
    mockUseProposals.mockReturnValue({
      data: [{
        ...PENDING,
        id: 'proposal-2',
        fields: {},
        workNote: null,
        adoIssue: { title: 'Timecard PDF fails', description: '500 on approved shifts.', assignedTo: null },
      }],
    });

    renderCard();

    expect(screen.getByText('Azure DevOps ticket')).toBeInTheDocument();
    expect(screen.getByText('Timecard PDF fails')).toBeInTheDocument();
    expect(screen.getByText('500 on approved shifts.')).toBeInTheDocument();
    expect(screen.getByText('Assigned to the project default')).toBeInTheDocument();
    expect(screen.getByTestId('incident-assistant-proposal-proposal-2-confirm')).toHaveTextContent('Create ticket');
  });

  it('shows the created work item link and no buttons once the ticket is created', () => {
    mockUseProposals.mockReturnValue({
      data: [{
        ...PENDING,
        id: 'proposal-3',
        status: 'applied',
        fields: {},
        workNote: null,
        adoIssue: { title: 'Timecard PDF fails', description: '500 on approved shifts.', assignedTo: 'Lan Le' },
        adoWorkItem: { id: 63200, url: 'https://dev.azure.com/amergis/MaxView/_workitems/edit/63200' },
      }],
    });

    renderCard();

    expect(screen.getByTestId('incident-assistant-proposal-proposal-3-created')).toHaveTextContent('#63200');
    expect(screen.getByRole('link', { name: '#63200' })).toHaveAttribute(
      'href',
      'https://dev.azure.com/amergis/MaxView/_workitems/edit/63200',
    );
    expect(screen.queryByTestId('incident-assistant-proposal-proposal-3-confirm')).not.toBeInTheDocument();
    expect(screen.queryByTestId('incident-assistant-proposal-proposal-3-discard')).not.toBeInTheDocument();
  });
});
