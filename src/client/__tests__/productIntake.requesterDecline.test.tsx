import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { RequestStatusView } from '../components/RequestAProduct/RequestStatusView';

jest.mock('../components/RequestAProduct/ProposalView', () => ({ ProposalView: () => null }));

const originalFetch = globalThis.fetch;
const key = ['product-requests', 'r1'];
const review = {
  id: 'r1',
  answers: { title: 'Vendor intake' },
  status: 'awaiting_requester_review',
  activeProposalVersionId: 'v1',
  versions: [{ id: 'v1', versionNumber: 1, sentAt: '2026-12-17T10:00:00Z' }],
};
const newer = {
  ...review,
  activeProposalVersionId: 'v2',
  versions: [{ ...review.versions[0], id: 'v2', versionNumber: 2 }],
};
const response = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body });

function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(key, review);
  const fetchMock = jest.fn();
  globalThis.fetch = fetchMock;
  render(
    <QueryClientProvider client={client}>
      <RequestStatusView requestId="r1" onBack={jest.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
  return { client, fetchMock };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('requester decline', () => {
  it('requires confirmation and discards it on cancel or a newer version', async () => {
    const { client, fetchMock } = setup();
    expect(screen.getByText(/Decline version 1\?/)).toHaveTextContent('This closes the request');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Confirm decline')).not.toBeInTheDocument();
    expect(screen.getByText('Accept proposal')).toBeEnabled();
    fireEvent.click(screen.getByText('Decline'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Old comment' } });
    act(() => { client.setQueryData(key, newer); });
    await screen.findByText('Proposal version 2');
    expect(screen.queryByText('Confirm decline')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Decline'));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends one decision, disables competing actions and shows the requester outcome', async () => {
    const { fetchMock } = setup();
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => { complete = resolve; });
    fetchMock.mockImplementationOnce(async () => {
      await pending;
      return response({ status: 'declined' });
    }).mockResolvedValue(response({
      ...review,
      status: 'declined',
      decisions: [{ proposalVersionId: 'v1', decision: 'declined', comment: 'Already solved.', decidedAt: '2026-12-17T11:00:00Z' }],
    }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Already solved.  ' } });
    const confirm = screen.getByText('Confirm decline');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith('/api/product-requests/r1/decline', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ proposalVersionId: 'v1', comment: 'Already solved.' }),
    }));
    for (const label of ['Decline', 'Accept proposal', 'Ask for changes', 'Confirm decline', 'Cancel']) {
      expect(screen.getByText(label)).toBeDisabled();
    }
    complete();
    const result = await screen.findByTestId('proposal-declined');
    expect(result).toHaveTextContent('You declined version 1');
    expect(result).toHaveTextContent('Already solved.');
    expect(screen.queryByTestId('proposal-decision')).not.toBeInTheDocument();
    expect(screen.queryByTestId('ado-project-link')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1);
  });

  it('allows a blank comment and requires another confirmation after a conflict', async () => {
    const { fetchMock } = setup();
    fetchMock.mockResolvedValueOnce(response({ code: 'stale-version', error: 'A newer proposal version exists.' }, 409))
      .mockResolvedValue(response(newer));
    fireEvent.click(screen.getByText('Confirm decline'));
    expect(await screen.findByRole('alert')).toHaveTextContent('A newer proposal version exists.');
    expect(fetchMock.mock.calls[0][1].body).toBe(JSON.stringify({ proposalVersionId: 'v1' }));
    await screen.findByText('Proposal version 2');
    expect(screen.queryByText('Confirm decline')).not.toBeInTheDocument();
  });
});
