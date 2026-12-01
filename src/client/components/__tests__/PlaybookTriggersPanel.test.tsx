import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PlaybookTriggersPanel } from '../PlaybookTriggersPanel';

const trigger = {
  id: 'trigger-1',
  name: 'Production issue created',
  enabled: false,
  kind: 'azure_devops',
  scheduleHour: null,
  scheduleMinute: null,
  eventType: null,
  eventFilter: { eventType: 'workitem.created', workItemType: 'Production Bug' },
  publicId: 'public-1',
  versionPolicy: 'current_published',
  pinnedVersionId: null,
  concurrencyPolicy: 'allow',
  dedupeKeyTemplate: '{event.entityId}',
  runInputTemplate: { source: 'ado' },
  inputMapping: [],
};

type FetchCall = { url: string; init?: RequestInit };

function mockFetch(calls: FetchCall[]) {
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (init?.method === 'DELETE') return { ok: true, status: 204, json: async () => ({}) };
    if (init?.method === 'PUT') return { ok: true, status: 200, json: async () => trigger };
    return { ok: true, status: 200, json: async () => ({ triggers: [trigger] }) };
  }) as unknown as typeof fetch;
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PlaybookTriggersPanel project="MaxView" definitionId="definition-1" canManage />
    </QueryClientProvider>,
  );
}

describe('PlaybookTriggersPanel', () => {
  it('edits a trigger in place and keeps the settings the form does not show', async () => {
    const calls: FetchCall[] = [];
    mockFetch(calls);
    renderPanel();

    fireEvent.click(await screen.findByTestId('playbook-trigger-edit-trigger-1'));
    expect(screen.getByTestId('playbook-trigger-kind')).toBeDisabled();
    expect(screen.getByTestId('playbook-trigger-work-item-type')).toHaveValue('Production Bug');

    fireEvent.change(screen.getByTestId('playbook-trigger-work-item-type'), { target: { value: 'Production Issue' } });
    fireEvent.click(screen.getByTestId('playbook-trigger-save'));

    await waitFor(() => expect(calls.some((call) => call.init?.method === 'PUT')).toBe(true));
    const put = calls.find((call) => call.init?.method === 'PUT')!;
    expect(put.url).toBe('/api/playbooks/triggers/trigger-1?project=MaxView');
    expect(JSON.parse(String(put.init?.body))).toMatchObject({
      name: 'Production issue created',
      kind: 'azure_devops',
      enabled: false,
      eventFilter: { eventType: 'workitem.created', workItemType: 'Production Issue' },
      concurrencyPolicy: 'allow',
      dedupeKeyTemplate: '{event.entityId}',
      runInputTemplate: { source: 'ado' },
    });
    await waitFor(() => expect(screen.getByTestId('playbook-trigger-form')).toHaveAttribute('data-mode', 'create'));
  });

  it('asks before deleting a trigger', async () => {
    const calls: FetchCall[] = [];
    mockFetch(calls);
    renderPanel();

    fireEvent.click(await screen.findByTestId('playbook-trigger-delete-trigger-1'));
    expect(screen.getByText(/Calls to its URL will be refused/)).toBeInTheDocument();
    expect(calls.some((call) => call.init?.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByTestId('playbook-trigger-delete-confirm-trigger-1'));
    await waitFor(() => expect(calls.some((call) => call.init?.method === 'DELETE')).toBe(true));
    expect(calls.find((call) => call.init?.method === 'DELETE')!.url)
      .toBe('/api/playbooks/triggers/trigger-1?project=MaxView');
  });

  it('keeps the trigger when deleting is cancelled', async () => {
    const calls: FetchCall[] = [];
    mockFetch(calls);
    renderPanel();

    fireEvent.click(await screen.findByTestId('playbook-trigger-delete-trigger-1'));
    fireEvent.click(screen.getByTestId('playbook-trigger-delete-cancel-trigger-1'));

    expect(screen.getByTestId('playbook-trigger-edit-trigger-1')).toBeInTheDocument();
    expect(calls.some((call) => call.init?.method === 'DELETE')).toBe(false);
  });
});
