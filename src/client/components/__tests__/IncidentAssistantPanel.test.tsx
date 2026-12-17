import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { IncidentAssistantPanel } from '../IncidentAssistantPanel';

const mockUseThread = jest.fn();
jest.mock('../../hooks/useIncidentTriage', () => ({
  useIncidentAssistantThread: (...args: unknown[]) => mockUseThread(...args),
}));

const mockUseSession = jest.fn();
jest.mock('../../hooks/useAgentChatSession', () => ({
  useAgentChatSession: (...args: unknown[]) => mockUseSession(...args),
}));

jest.mock('../../hooks/useHarnessModelPicker', () => ({
  useHarnessModelPicker: () => ({
    model: 'composer-2.5',
    models: [],
    modelsLoading: false,
    onModelChange: () => undefined,
  }),
}));

const mockHarnessPanel = jest.fn();
jest.mock('../agentChat', () => ({
  AgentHarnessPanel: (props: { emptyState?: ReactNode }) => {
    mockHarnessPanel(props);
    return <div data-testid="harness">{props.emptyState}</div>;
  },
}));

const mockSend = jest.fn();

function lastHarnessProps() {
  return mockHarnessPanel.mock.calls[mockHarnessPanel.mock.calls.length - 1][0];
}

describe('IncidentAssistantPanel', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSend.mockResolvedValue(true);
    mockUseSession.mockReturnValue({ send: mockSend, visibleMessages: [] });
    mockUseThread.mockReturnValue({
      data: { threadId: 'thread-1', created: true },
      isError: false,
      error: null,
    });
  });

  it('opens the thread for the incident and passes its id to the chat session', () => {
    render(<IncidentAssistantPanel project="MaxView" incidentId="inc-1" />);

    expect(mockUseThread).toHaveBeenCalledWith('MaxView', 'inc-1');
    expect(mockUseSession).toHaveBeenCalledWith('thread-1', {
      harnessArea: 'incident-triage-assistant',
    });
    expect(screen.getByTestId('incident-assistant-panel')).toBeInTheDocument();
  });

  it('disables the composer until the thread is ready', () => {
    mockUseThread.mockReturnValue({ data: undefined, isError: false, error: null });
    mockUseSession.mockReturnValue({ send: mockSend, visibleMessages: [] });

    render(<IncidentAssistantPanel project="MaxView" incidentId="inc-1" />);

    expect(lastHarnessProps().composer).toEqual(
      expect.objectContaining({ disabled: true, placeholder: 'Starting assistant…' }),
    );
  });

  it('shows the thread error instead of the chat when the thread cannot open', () => {
    mockUseThread.mockReturnValue({
      data: undefined,
      isError: true,
      error: new Error('Incident not found'),
    });

    render(<IncidentAssistantPanel project="MaxView" incidentId="inc-1" />);

    expect(screen.getByRole('alert')).toHaveTextContent('Incident not found');
    expect(screen.queryByTestId('incident-assistant-panel')).not.toBeInTheDocument();
  });

  it('fills the draft when a suggestion is chosen', () => {
    render(<IncidentAssistantPanel project="MaxView" incidentId="inc-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'What evidence supports this verdict?' }));

    expect(lastHarnessProps().draft).toBe('What evidence supports this verdict?');
  });

  it('sends the trimmed message with the selected model', async () => {
    render(<IncidentAssistantPanel project="MaxView" incidentId="inc-1" />);

    await lastHarnessProps().onSend('  Why did this fail?  ');

    expect(mockSend).toHaveBeenCalledWith('Why did this fail?', { model: 'composer-2.5' });
  });

  it('does not send a blank message', async () => {
    render(<IncidentAssistantPanel project="MaxView" incidentId="inc-1" />);

    const sent = await lastHarnessProps().onSend('   ');

    expect(sent).toBe(false);
    expect(mockSend).not.toHaveBeenCalled();
  });
});
