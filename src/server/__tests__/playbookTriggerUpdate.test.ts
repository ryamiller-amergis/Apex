let existingKind: string | null = 'azure_devops';
const updatedValues: Array<Record<string, unknown>> = [];

jest.mock('../db/drizzle', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: async () => (existingKind ? [{ kind: existingKind }] : []),
      }),
    }),
    update: () => ({
      set: (value: Record<string, unknown>) => {
        updatedValues.push(value);
        return {
          where: () => ({
            returning: async () => [{ ...value, id: 'trigger-1', webhookSecret: 'secret' }],
          }),
        };
      },
    }),
  },
}));

import { updatePlaybookTrigger } from '../services/playbookTriggerSubscriptionService';

const ado = {
  name: 'Production issue created',
  kind: 'azure_devops',
  enabled: false,
  eventFilter: { eventType: 'workitem.created', workItemType: 'Production Issue' },
  dedupeKeyTemplate: '{event.entityId}',
};

describe('updatePlaybookTrigger', () => {
  beforeEach(() => {
    existingKind = 'azure_devops';
    updatedValues.length = 0;
  });

  it('saves a new work item type and never returns the secret', async () => {
    const row = await updatePlaybookTrigger({ project: 'MaxView', triggerId: 'trigger-1', body: ado });
    expect(updatedValues[0]).toMatchObject({
      enabled: false,
      eventFilter: { eventType: 'workitem.created', workItemType: 'Production Issue' },
    });
    expect(row.webhookSecret).toBeNull();
  });

  it('refuses to change the trigger type', async () => {
    existingKind = 'schedule';
    await expect(updatePlaybookTrigger({ project: 'MaxView', triggerId: 'trigger-1', body: ado }))
      .rejects.toThrow('A trigger cannot change type.');
    expect(updatedValues).toHaveLength(0);
  });

  it('reports a trigger that is not in the project', async () => {
    existingKind = null;
    await expect(updatePlaybookTrigger({ project: 'MaxView', triggerId: 'trigger-1', body: ado }))
      .rejects.toThrow('Trigger not found.');
  });
});
