import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { apiFetch } from '../../utils/apiFetch';
import OpenBranchLocallyModal from '../OpenBranchLocallyModal';

jest.mock('../../utils/apiFetch', () => ({
  apiFetch: jest.fn(),
}));

const CONTEXT_MARKDOWN = '# Cloud agent context\n\n- Branch: `feature/apex-feat-001-ab12cd`\n';

describe('OpenBranchLocallyModal', () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  const apiFetchMock = apiFetch as jest.MockedFunction<typeof apiFetch>;

  // The context section reads through useDevWorkbench, which has its own fetch
  // wrapper and calls the global fetch. The shared apiFetch mock never sees it.
  const fetchMock = jest.fn();
  const originalFetch = global.fetch;

  /** The modal reads the cloud agent chat through the shared apiFetch. */
  const routeApi = (conversation: () => Promise<unknown>) => {
    apiFetchMock.mockImplementation((() => conversation()) as typeof apiFetch);
  };

  beforeEach(() => {
    writeText.mockClear();
    Object.assign(navigator, { clipboard: { writeText } });
    apiFetchMock.mockReset();
    routeApi(() => Promise.resolve([]));
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ markdown: CONTEXT_MARKDOWN }) });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const renderModal = (onClose = jest.fn()) => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={queryClient}>
        <OpenBranchLocallyModal
          branchName="feature/apex-feat-001-ab12cd"
          title="Add login"
          workItemId={42}
          cloudAgentId="bc-123"
          onClose={onClose}
          data-testid="branch-modal"
        />
      </QueryClientProvider>,
    );
  };

  it('shows the branch and copies the git commands', () => {
    renderModal();
    expect(screen.getByText('feature/apex-feat-001-ab12cd')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('branch-modal-copy-commands'));
    expect(writeText).toHaveBeenCalledWith(
      'git fetch origin feature/apex-feat-001-ab12cd\ngit checkout feature/apex-feat-001-ab12cd',
    );
  });

  it('offers the web link after Open in Cursor is clicked', () => {
    renderModal();
    expect(screen.queryByTestId('branch-modal-web-link')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('branch-modal-open-cursor'));
    expect(screen.getByTestId('branch-modal-web-link')).toBeInTheDocument();
  });

  it('closes from the footer', () => {
    const onClose = jest.fn();
    renderModal(onClose);
    fireEvent.click(screen.getByTestId('branch-modal-footer-close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the cloud agent context open and copies it', async () => {
    renderModal();
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/dev-workbench/cloud-agents/bc-123/context',
        expect.objectContaining({ credentials: 'include' }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('my-work-cloud-context-text-bc-123')).toHaveTextContent('Cloud agent context'),
    );
    fireEvent.click(screen.getByTestId('my-work-copy-cloud-context-bc-123'));
    expect(writeText).toHaveBeenCalledWith(CONTEXT_MARKDOWN);
  });

  it('reads the cloud agent chat and puts its final report in the prompt', async () => {
    routeApi(() =>
      Promise.resolve([
        {
          createdAt: 1,
          turns: [{
            type: 'agentConversationTurn',
            turn: { steps: [{ type: 'assistantMessage', message: { text: 'Added the login form and tests.' } }] },
          }],
        },
      ]),
    );
    renderModal();
    expect(apiFetchMock).toHaveBeenCalledWith('/api/dev-workbench/cloud-agents/bc-123/conversation');
    await waitFor(() => expect(screen.queryByTestId('branch-modal-summary-loading')).not.toBeInTheDocument());
    fireEvent.click(screen.getByText('Preview kickoff prompt'));
    expect(screen.getByText(/Added the login form and tests\./)).toBeInTheDocument();
  });

  it('still renders the prompt when the chat cannot be read', async () => {
    routeApi(() => Promise.reject(new Error('Cloud Agent not found')));
    renderModal();
    await waitFor(() => expect(screen.queryByTestId('branch-modal-summary-loading')).not.toBeInTheDocument());
    expect(screen.getByTestId('branch-modal-open-cursor')).toBeInTheDocument();
    expect(screen.queryByText(/final report/)).not.toBeInTheDocument();
  });
});
