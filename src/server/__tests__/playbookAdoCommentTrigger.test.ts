/**
 * A comment trigger never starts a run for a comment the Apex service account wrote.
 */
const findSubscription = jest.fn();
jest.mock('../db/drizzle', () => ({
  db: { query: { playbookTriggerSubscriptions: { findFirst: (...a: unknown[]) => findSubscription(...a) } } },
}));
const dispatchPlaybookTrigger = jest.fn();
jest.mock('../services/playbookTriggerDispatchService', () => ({
  dispatchPlaybookTrigger: (...a: unknown[]) => dispatchPlaybookTrigger(...a),
}));
const adoServiceIdentity = jest.fn();
jest.mock('../services/adoServiceIdentity', () => ({
  ...jest.requireActual('../services/adoServiceIdentity'),
  adoServiceIdentity: (...a: unknown[]) => adoServiceIdentity(...a),
}));
jest.mock('../services/apiKeyLifecycleService', () => ({ verifyRawKey: jest.fn() }));

import { acceptExternalPlaybookTrigger } from '../services/playbookWebhookService';

const SECRET = 'hook-secret';
const BASIC = `Basic ${Buffer.from(`apex:${SECRET}`).toString('base64')}`;

function deliver(changedBy: string, publicId = 'pub-1') {
  const body = {
    id: `event-${changedBy.length}`,
    eventType: 'workitem.commented',
    resource: {
      id: 4821,
      fields: {
        'System.WorkItemType': 'Production Bug',
        'System.Tags': 'apex-needs-info',
        'System.ChangedBy': changedBy,
        'System.History': 'More detail',
      },
    },
  };
  return acceptExternalPlaybookTrigger({
    publicId,
    rawBody: Buffer.from(JSON.stringify(body)),
    signature: undefined,
    deliveryId: undefined,
    authorization: BASIC,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  findSubscription.mockResolvedValue({
    id: 'sub-1',
    kind: 'azure_devops',
    enabled: true,
    webhookSecret: SECRET,
    project: 'MaxView',
    eventFilter: { eventType: 'workitem.commented', workItemType: 'Production Bug', tag: 'apex-needs-info' },
  });
  adoServiceIdentity.mockResolvedValue({ id: 'svc-guid', account: 'apex-bot@example.com', displayName: 'Apex Bot' });
  dispatchPlaybookTrigger.mockResolvedValue({ status: 'started', duplicate: false });
});

describe('Azure DevOps comment delivery', () => {
  it('starts a run for a person\'s comment', async () => {
    const result = await deliver('Ada Lovelace <ada@example.com>', 'pub-person');

    expect(result).toEqual({ status: 202, body: { status: 'started', duplicate: false } });
    expect(dispatchPlaybookTrigger).toHaveBeenCalledWith(expect.objectContaining({
      source: 'azure_devops',
      event: expect.objectContaining({
        entityId: '4821',
        data: expect.objectContaining({ eventType: 'workitem.commented', comment: 'More detail' }),
      }),
    }));
    expect(dispatchPlaybookTrigger.mock.calls[0][0].event.data).not.toHaveProperty('author');
  });

  it('skips a comment the Apex service account wrote', async () => {
    const result = await deliver('Apex Bot <apex-bot@example.com>', 'pub-service');

    expect(result).toEqual({ status: 202, body: { status: 'skipped' } });
    expect(dispatchPlaybookTrigger).not.toHaveBeenCalled();
  });

  it('asks Azure DevOps to retry when the service account cannot be read', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    adoServiceIdentity.mockRejectedValue(new Error('offline'));

    const result = await deliver('Ada Lovelace <ada@example.com>', 'pub-offline');

    expect(result.status).toBe(503);
    expect(dispatchPlaybookTrigger).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('skips a comment whose author has no id or account', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await deliver('Someone', 'pub-anonymous');

    expect(result).toEqual({ status: 202, body: { status: 'skipped' } });
    expect(adoServiceIdentity).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
