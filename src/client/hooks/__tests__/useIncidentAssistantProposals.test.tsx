import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useIncidentAssistantProposals } from '../useIncidentTriage';
import { listIncidentAssistantProposals } from '../../services/incidentTriageApi';

jest.mock('../../services/incidentTriageApi', () => ({
  listIncidentAssistantProposals: jest.fn(),
}));

const listMock = listIncidentAssistantProposals as jest.MockedFunction<typeof listIncidentAssistantProposals>;

describe('useIncidentAssistantProposals', () => {
  beforeEach(() => {
    listMock.mockReset();
    listMock.mockResolvedValue({ proposals: [] } as never);
  });

  function renderProposals(isRunning: boolean) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(
      ({ running }: { running: boolean }) => useIncidentAssistantProposals('apex', 'thread-1', running),
      { wrapper, initialProps: { running: isRunning } },
    );
  }

  it('refetches the proposal list when a run finishes', async () => {
    const { rerender } = renderProposals(true);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));

    rerender({ running: false });

    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });

  it('does not refetch on mount when no run was in progress', async () => {
    const { rerender } = renderProposals(false);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(1));

    rerender({ running: false });

    expect(listMock).toHaveBeenCalledTimes(1);
  });
});
