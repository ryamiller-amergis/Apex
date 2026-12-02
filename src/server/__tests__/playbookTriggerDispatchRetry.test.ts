/**
 * A trigger delivery is retried only when no run started. A run that started and then failed
 * is that delivery's run, so a retry would start a second run for the same work item.
 */
const receiptUpdates: Array<Record<string, unknown>> = [];
jest.mock('../db/drizzle', () => ({
  db: {
    query: {
      playbookTriggerSubscriptions: {
        findFirst: async () => ({
          id: 'sub-1',
          project: 'MaxView',
          enabled: true,
          definitionId: 'def-1',
          initiatorUserId: 'user-1',
          inputMapping: [],
          runInputTemplate: {},
          concurrencyPolicy: 'allow',
          versionPolicy: 'current_published',
          pinnedVersionId: null,
          eventFilter: { eventType: 'workitem.created', workItemType: 'Production Issue' },
        }),
      },
    },
    insert: () => ({
      values: () => ({ onConflictDoNothing: () => ({ returning: async () => [{ id: 'receipt-1' }] }) }),
    }),
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        receiptUpdates.push(patch);
        return {
          where: () => Object.assign(Promise.resolve(undefined), {
            returning: async () => [{ id: 'receipt-1' }],
          }),
        };
      },
    }),
    select: () => ({ from: () => ({ where: async () => [{ attempts: 0 }] }) }),
  },
}));
jest.mock('../db', () => ({ __esModule: true, default: { end: jest.fn(), on: jest.fn() } }));
jest.mock('../services/rbacService', () => ({
  getUserPermissions: async () => new Set(['playbooks:run']),
}));
jest.mock('../services/playbookSpendPolicyService', () => ({
  playbookSpendPolicyService: { assertAdmission: async () => undefined },
}));
const startRun = jest.fn();
jest.mock('../services/playbookRunService', () => ({
  startRun: (...a: unknown[]) => startRun(...a),
}));
jest.mock('../services/azureDevOps', () => ({ AzureDevOpsService: jest.fn() }));

import { dispatchPlaybookTrigger } from '../services/playbookTriggerDispatchService';

function deliver() {
  return dispatchPlaybookTrigger({
    subscriptionId: 'sub-1',
    source: 'azure_devops',
    idempotencyKey: 'ado:event-1',
    event: {
      entityId: '61980',
      actorUserId: null,
      data: { eventType: 'workitem.created', workItemId: 61980, workItemType: 'Production Issue' },
    },
  });
}

beforeEach(() => {
  receiptUpdates.length = 0;
  startRun.mockReset();
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe('trigger dispatch retry', () => {
  it('does not retry a delivery whose run started and then failed', async () => {
    startRun.mockImplementation(async (input: { onRunCreated: (id: string) => Promise<void> }) => {
      await input.onRunCreated('run-1');
      throw new Error('Connector "connector-2" failed');
    });

    const result = await deliver();

    expect(result).toEqual({ status: 'failed', runId: 'run-1', definitionVersionId: null, duplicate: false });
    const last = receiptUpdates[receiptUpdates.length - 1];
    expect(last).toMatchObject({ status: 'failed', runId: 'run-1', error: 'Connector "connector-2" failed' });
    expect(last).not.toHaveProperty('nextRetryAt');
  });

  it('retries a delivery when the run could not be created', async () => {
    startRun.mockRejectedValue(new Error('Too many active runs.'));

    const result = await deliver();

    expect(result).toEqual({ status: 'retryable', runId: null, definitionVersionId: null, duplicate: false });
    const last = receiptUpdates[receiptUpdates.length - 1];
    expect(last).toMatchObject({ status: 'retryable', attempts: 1, error: 'Too many active runs.' });
    expect(typeof last.nextRetryAt).toBe('string');
  });
});
