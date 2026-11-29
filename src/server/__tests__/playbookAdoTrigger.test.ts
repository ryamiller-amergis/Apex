import {
  adoServiceHookAuthorized,
  adoWorkItemCommentedReceipt,
  adoWorkItemCreatedReceipt,
  readAdoWorkItemFilter,
  readAdoWorkItemTypeFilter,
} from '../services/playbookWebhookService';
import {
  adoCommentedWorkItemId,
  pendingReceiptIsStale,
  STALE_PENDING_RECEIPT_MS,
  storedPlaybookTriggerDispatch,
  withAdoWorkItemRunInput,
} from '../services/playbookTriggerDispatchService';

function commented(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'event-9',
    eventType: 'workitem.commented',
    resource: {
      id: 4821,
      rev: 7,
      fields: {
        'System.WorkItemType': 'Production Bug',
        'System.Title': 'Checkout fails after deploy',
        'System.State': 'Active',
        'System.Tags': 'customer; apex-needs-info',
        'System.ChangedBy': 'Ada Lovelace <ada@example.com>',
        'System.History': '<div>It happens at <b>9:05</b> for account 1182.</div>',
        ...overrides,
      },
    },
  };
}

const COMMENT_FILTER = { workItemType: 'Production Bug', tag: 'apex-needs-info' };

function created(type: string, id = 4821): Record<string, unknown> {
  return {
    id: 'event-1',
    eventType: 'workitem.created',
    resource: {
      id,
      fields: {
        'System.WorkItemType': type,
        'System.Title': 'Checkout fails after deploy',
        'System.State': 'New',
      },
    },
  };
}

describe('Azure DevOps work item trigger', () => {
  it('keeps a created Production Bug and puts the work item id on the run', () => {
    const receipt = adoWorkItemCreatedReceipt(created('Production Bug'), 'production bug');
    expect(receipt).toMatchObject({
      idempotencyKey: 'ado:event-1',
      entityId: '4821',
      data: {
        workItemId: 4821,
        workItemType: 'Production Bug',
        title: 'Checkout fails after deploy',
        state: 'New',
      },
    });
    expect(withAdoWorkItemRunInput('azure_devops', {}, receipt && receipt !== 'skip' ? receipt.data : {}))
      .toMatchObject({ workItemId: 4821, workItemType: 'Production Bug' });
  });

  it('does not start for a different type or a different event', () => {
    expect(adoWorkItemCreatedReceipt(created('Bug'), 'Production Bug')).toBe('skip');
    expect(adoWorkItemCreatedReceipt({
      ...created('Production Bug'),
      eventType: 'workitem.updated',
    }, 'Production Bug')).toBe('skip');
  });

  it('keeps the work item fields when a receipt is retried', () => {
    const stored = storedPlaybookTriggerDispatch({
      source: 'azure_devops',
      entityId: '4821',
      actorUserId: null,
      data: {
        workItemId: 4821,
        workItemType: 'Production Bug',
        title: 'Checkout fails after deploy',
        state: 'New',
      },
    });
    const legacy = storedPlaybookTriggerDispatch({
      workItemId: 4821,
      workItemType: 'Production Bug',
      title: 'Checkout fails after deploy',
      state: 'New',
    }, 'azure_devops');
    expect(stored.source).toBe('azure_devops');
    expect(withAdoWorkItemRunInput(stored.source, {}, stored.event.data)).toMatchObject({
      workItemId: 4821,
      workItemType: 'Production Bug',
    });
    expect(withAdoWorkItemRunInput(legacy.source, {}, legacy.event.data)).toMatchObject({
      workItemId: 4821,
      workItemType: 'Production Bug',
    });
  });

  it('leaves webhook and schedule run input alone', () => {
    expect(withAdoWorkItemRunInput('webhook', {}, { workItemId: 1 })).toEqual({});
  });

  it('accepts the service hook password and a token header', () => {
    const secret = 'hook-secret';
    const basic = `Basic ${Buffer.from(`apex:${secret}`).toString('base64')}`;
    expect(adoServiceHookAuthorized(secret, basic, undefined)).toBe(true);
    expect(adoServiceHookAuthorized(secret, undefined, secret)).toBe(true);
    expect(adoServiceHookAuthorized(secret, `Basic ${Buffer.from('apex:nope').toString('base64')}`, undefined)).toBe(false);
  });

  it('treats a pending receipt as reclaimable only after the in-flight window', () => {
    const now = Date.parse('2026-10-29T12:00:00Z');
    expect(pendingReceiptIsStale(new Date(now - 1_000).toISOString(), now)).toBe(false);
    expect(pendingReceiptIsStale(new Date(now - STALE_PENDING_RECEIPT_MS).toISOString(), now)).toBe(true);
  });

  it('reads the saved work item type', () => {
    expect(readAdoWorkItemTypeFilter({
      eventType: 'workitem.created',
      workItemType: ' Production Bug ',
    })).toBe('Production Bug');
    expect(readAdoWorkItemTypeFilter(null)).toBeNull();
  });
});

describe('Azure DevOps comment trigger', () => {
  it('reads a saved comment filter, and treats a filter with no event as created', () => {
    expect(readAdoWorkItemFilter({ eventType: 'workitem.commented', workItemType: 'Production Bug', tag: ' apex-needs-info ' }))
      .toEqual({ eventType: 'workitem.commented', workItemType: 'Production Bug', tag: 'apex-needs-info' });
    expect(readAdoWorkItemFilter({ workItemType: 'Production Bug' }))
      .toEqual({ eventType: 'workitem.created', workItemType: 'Production Bug' });
    expect(readAdoWorkItemFilter({ eventType: 'workitem.commented', workItemType: 'Production Bug' })).toBeNull();
  });

  it('keeps a comment on a tagged work item and puts the comment on the run', () => {
    const receipt = adoWorkItemCommentedReceipt(commented(), COMMENT_FILTER);
    expect(receipt).toMatchObject({
      idempotencyKey: 'ado:event-9',
      entityId: '4821',
      data: {
        eventType: 'workitem.commented',
        workItemId: 4821,
        workItemType: 'Production Bug',
        comment: 'It happens at 9:05 for account 1182.',
        commentedBy: 'Ada Lovelace',
      },
      author: { account: 'ada@example.com' },
    });
    const data = receipt && receipt !== 'skip' ? receipt.data : {};
    expect(withAdoWorkItemRunInput('azure_devops', {}, data))
      .toMatchObject({ workItemId: 4821, comment: 'It happens at 9:05 for account 1182.', commentedBy: 'Ada Lovelace' });
    expect(adoCommentedWorkItemId('azure_devops', data)).toBe(4821);
  });

  it('skips a comment on an untagged item, another type, or another event', () => {
    expect(adoWorkItemCommentedReceipt(commented({ 'System.Tags': 'customer' }), COMMENT_FILTER)).toBe('skip');
    expect(adoWorkItemCommentedReceipt(commented({ 'System.Tags': 'apex-needs-info-later' }), COMMENT_FILTER)).toBe('skip');
    expect(adoWorkItemCommentedReceipt(commented({ 'System.WorkItemType': 'Bug' }), COMMENT_FILTER)).toBe('skip');
    expect(adoWorkItemCommentedReceipt({ ...commented(), eventType: 'workitem.created' }, COMMENT_FILTER)).toBe('skip');
  });

  it('matches the tag without regard to case', () => {
    expect(adoWorkItemCommentedReceipt(commented({ 'System.Tags': 'APEX-Needs-Info' }), COMMENT_FILTER)).not.toBe('skip');
  });

  it('only treats a comment delivery as a work item comment', () => {
    expect(adoCommentedWorkItemId('azure_devops', { eventType: 'workitem.created', workItemId: 4821 })).toBeNull();
    expect(adoCommentedWorkItemId('webhook', { eventType: 'workitem.commented', workItemId: 4821 })).toBeNull();
  });
});
