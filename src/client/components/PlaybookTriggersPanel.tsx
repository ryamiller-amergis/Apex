import React, { useState } from 'react';
import { CalendarClock, Ticket, Webhook, Zap, type LucideIcon } from 'lucide-react';
import { playbookApexEventTypes } from '../../shared/utils/playbookTriggerMapping';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PlaybookApiError } from '../hooks/usePlaybookDefinitions';
import styles from './PlaybookTriggersPanel.module.css';

type TriggerKind = 'schedule' | 'apex_event' | 'webhook' | 'azure_devops';
type AdoEvent = 'workitem.created' | 'workitem.commented';

interface PlaybookTriggerRow {
  id: string;
  name: string;
  enabled: boolean;
  kind: TriggerKind;
  scheduleHour: number | null;
  scheduleMinute: number | null;
  eventType: string | null;
  eventFilter: { eventType?: string; workItemType?: string; tag?: string } | null;
  publicId: string | null;
  versionPolicy: 'current_published' | 'pinned';
  pinnedVersionId: string | null;
  concurrencyPolicy: 'allow' | 'skip_if_active';
  dedupeKeyTemplate: string;
  runInputTemplate: Record<string, unknown>;
  inputMapping: unknown[];
}

interface CreatedTrigger extends PlaybookTriggerRow {
  webhookSecret?: string | null;
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'include', ...init });
  if (!response.ok && response.status !== 204) {
    const body = await response.json().catch(() => ({}));
    throw new PlaybookApiError(
      (body as { error?: string }).error ?? `Request failed: ${response.status}`,
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

interface PlaybookTriggersPanelProps {
  project: string;
  definitionId: string;
  canManage: boolean;
  /** False when a surrounding drawer already titles the panel. */
  showHeading?: boolean;
  'data-testid'?: string;
}

const TRIGGER_ICONS: Record<TriggerKind, LucideIcon> = {
  schedule: CalendarClock,
  apex_event: Zap,
  webhook: Webhook,
  azure_devops: Ticket,
};

const DEFAULT_FORM = {
  name: 'Daily',
  kind: 'schedule' as TriggerKind,
  eventType: playbookApexEventTypes[0] as string,
  hour: 2,
  minute: 0,
  workItemType: 'Production Issue',
  adoEvent: 'workitem.created' as AdoEvent,
  tag: 'apex-needs-info',
};

function apexEventInputMapping(eventType: string): unknown[] {
  return eventType === 'design-doc.validation-requested'
    ? [
      { to: 'documentId', from: { kind: 'event.data', field: 'documentId' } },
      { to: 'validationThreadId', from: { kind: 'event.data', field: 'validationThreadId' } },
      { to: 'ownerUserId', from: { kind: 'event.data', field: 'ownerUserId' } },
    ]
    : [];
}

function triggerSummary(trigger: PlaybookTriggerRow): string {
  if (trigger.kind === 'schedule') {
    return `Daily at ${String(trigger.scheduleHour).padStart(2, '0')}:${String(trigger.scheduleMinute).padStart(2, '0')} UTC`;
  }
  if (trigger.kind === 'apex_event') return `When ${trigger.eventType ?? 'an Apex event'} happens`;
  if (trigger.kind === 'azure_devops') {
    const filter = trigger.eventFilter;
    if (filter?.eventType === 'workitem.commented' && filter.workItemType) {
      return `When someone comments on a ${filter.workItemType} tagged ${filter.tag ?? ''} in Azure DevOps`;
    }
    return filter?.workItemType
      ? `When a ${filter.workItemType} is created in Azure DevOps`
      : 'When an Azure DevOps work item is created';
  }
  return 'When a signed webhook call arrives';
}

export const PlaybookTriggersPanel: React.FC<PlaybookTriggersPanelProps> = ({
  project,
  definitionId,
  canManage,
  showHeading = true,
  'data-testid': testId = 'playbook-triggers',
}) => {
  const queryClient = useQueryClient();
  const [name, setName] = useState(DEFAULT_FORM.name);
  const [kind, setKind] = useState<TriggerKind>(DEFAULT_FORM.kind);
  const [eventType, setEventType] = useState<string>(DEFAULT_FORM.eventType);
  const [hour, setHour] = useState(DEFAULT_FORM.hour);
  const [minute, setMinute] = useState(DEFAULT_FORM.minute);
  const [workItemType, setWorkItemType] = useState(DEFAULT_FORM.workItemType);
  const [adoEvent, setAdoEvent] = useState<AdoEvent>(DEFAULT_FORM.adoEvent);
  const [tag, setTag] = useState(DEFAULT_FORM.tag);
  const [createdSecret, setCreatedSecret] = useState<CreatedTrigger | null>(null);
  const [editing, setEditing] = useState<PlaybookTriggerRow | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const triggers = useQuery<{ triggers: PlaybookTriggerRow[] }>({
    queryKey: ['playbook-triggers', project, definitionId],
    queryFn: () => apiRequest(
      `/api/playbooks/triggers?project=${encodeURIComponent(project)}&definitionId=${encodeURIComponent(definitionId)}`,
    ),
  });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['playbook-triggers', project, definitionId] });
  };
  const triggerUrl = (triggerId: string) =>
    `/api/playbooks/triggers/${encodeURIComponent(triggerId)}?project=${encodeURIComponent(project)}`;

  const resetForm = () => {
    setEditing(null);
    setName(DEFAULT_FORM.name);
    setKind(DEFAULT_FORM.kind);
    setEventType(DEFAULT_FORM.eventType);
    setHour(DEFAULT_FORM.hour);
    setMinute(DEFAULT_FORM.minute);
    setWorkItemType(DEFAULT_FORM.workItemType);
    setAdoEvent(DEFAULT_FORM.adoEvent);
    setTag(DEFAULT_FORM.tag);
  };

  const startEditing = (trigger: PlaybookTriggerRow) => {
    setCreatedSecret(null);
    setConfirmingDeleteId(null);
    setEditing(trigger);
    setName(trigger.name);
    setKind(trigger.kind);
    setEventType(trigger.eventType ?? DEFAULT_FORM.eventType);
    setHour(trigger.scheduleHour ?? DEFAULT_FORM.hour);
    setMinute(trigger.scheduleMinute ?? DEFAULT_FORM.minute);
    setWorkItemType(trigger.eventFilter?.workItemType ?? DEFAULT_FORM.workItemType);
    setAdoEvent(trigger.eventFilter?.eventType === 'workitem.commented' ? 'workitem.commented' : 'workitem.created');
    setTag(trigger.eventFilter?.tag ?? DEFAULT_FORM.tag);
  };

  const formFields = () => ({
    project,
    name,
    kind,
    scheduleHour: kind === 'schedule' ? hour : null,
    scheduleMinute: kind === 'schedule' ? minute : null,
    eventType: kind === 'apex_event' ? eventType : null,
    eventFilter: kind !== 'azure_devops'
      ? null
      : adoEvent === 'workitem.commented'
        ? { eventType: adoEvent, workItemType: workItemType.trim(), tag: tag.trim() }
        : { eventType: adoEvent, workItemType: workItemType.trim() },
  });

  const create = useMutation({
    mutationFn: () => apiRequest<CreatedTrigger>(`/api/playbooks/triggers?project=${encodeURIComponent(project)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...formFields(),
        definitionId,
        enabled: true,
        versionPolicy: 'current_published',
        concurrencyPolicy: kind === 'schedule' ? 'skip_if_active' : 'allow',
        dedupeKeyTemplate: kind === 'schedule'
          ? 'schedule:{occurrence}'
          : kind === 'apex_event'
            ? '{event.type}:{event.entityId}'
            : '{event.entityId}',
        runInputTemplate: {},
        inputMapping: kind === 'apex_event' ? apexEventInputMapping(eventType) : [],
      }),
    }),
    onSuccess: (created) => {
      if (created.webhookSecret && created.publicId) setCreatedSecret(created);
      refresh();
    },
  });
  const update = useMutation({
    mutationFn: (original: PlaybookTriggerRow) => apiRequest<PlaybookTriggerRow>(triggerUrl(original.id), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...formFields(),
        enabled: original.enabled,
        versionPolicy: original.versionPolicy,
        pinnedVersionId: original.pinnedVersionId,
        concurrencyPolicy: original.concurrencyPolicy,
        dedupeKeyTemplate: original.dedupeKeyTemplate,
        runInputTemplate: original.runInputTemplate,
        inputMapping: kind === 'apex_event' && eventType !== original.eventType
          ? apexEventInputMapping(eventType)
          : original.inputMapping,
      }),
    }),
    onSuccess: () => {
      resetForm();
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (triggerId: string) => apiRequest<void>(triggerUrl(triggerId), { method: 'DELETE' }),
    onSuccess: (_result, triggerId) => {
      setConfirmingDeleteId(null);
      if (editing?.id === triggerId) resetForm();
      refresh();
    },
  });
  const setEnabled = useMutation({
    mutationFn: (change: { triggerId: string; enabled: boolean }) => apiRequest(
      `/api/playbooks/triggers/${encodeURIComponent(change.triggerId)}/${change.enabled ? 'resume' : 'pause'}?project=${encodeURIComponent(project)}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project }) },
    ),
    onSuccess: refresh,
  });

  const rows = triggers.data?.triggers ?? [];
  const saving = create.isPending || update.isPending;
  const saveError = editing ? update.error : create.error;
  return (
    <section aria-labelledby="playbook-triggers-heading" {...{ 'data-testid': testId }} className={styles.panel}>
      {showHeading ? <h2 id="playbook-triggers-heading">Triggers</h2> : null}
      <p className={styles.note}>
        A trigger starts the latest published version on its own. Pausing it does not unpublish the Playbook.
      </p>
      {triggers.isError ? <p role="alert">{triggers.error.message}</p> : null}
      {triggers.isSuccess && rows.length === 0 ? (
        <p className={styles.empty} {...{ 'data-testid': "playbook-triggers-empty" }}>
          No triggers yet. This Playbook runs only when someone starts it.
        </p>
      ) : null}
      <ul className={styles.list}>
        {rows.map((trigger) => {
          const Icon = TRIGGER_ICONS[trigger.kind];
          const confirmingDelete = confirmingDeleteId === trigger.id;
          return (
            <li key={trigger.id} className={styles.row} {...{ 'data-testid': `playbook-trigger-row-${trigger.id}` }}>
              <span className={styles.rowIcon} aria-hidden><Icon size={15} /></span>
              <span className={styles.rowText}>
                <span className={styles.rowName}>{trigger.name}</span>
                <span className={styles.rowDetail}>
                  {confirmingDelete
                    ? trigger.publicId
                      ? 'Delete this trigger? Calls to its URL will be refused, so remove the service hook or webhook too.'
                      : 'Delete this trigger?'
                    : triggerSummary(trigger)}
                </span>
              </span>
              {confirmingDelete ? null : (
                <span className={`${styles.pill} ${trigger.enabled ? styles.pillOn : ''}`}>
                  {trigger.enabled ? 'On' : 'Paused'}
                </span>
              )}
              {canManage && confirmingDelete ? (
                <>
                  <button
                    type="button"
                    className={`${styles.rowAction} ${styles.rowActionDanger}`}
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(trigger.id)}
                    {...{ 'data-testid': `playbook-trigger-delete-confirm-${trigger.id}` }}
                  >
                    {remove.isPending ? 'Deleting…' : 'Delete'}
                  </button>
                  <button
                    type="button"
                    className={styles.rowAction}
                    disabled={remove.isPending}
                    onClick={() => setConfirmingDeleteId(null)}
                    {...{ 'data-testid': `playbook-trigger-delete-cancel-${trigger.id}` }}
                  >
                    Keep
                  </button>
                </>
              ) : null}
              {canManage && !confirmingDelete ? (
                <>
                  <button
                    type="button"
                    className={styles.rowAction}
                    onClick={() => setEnabled.mutate({ triggerId: trigger.id, enabled: !trigger.enabled })}
                    {...{ 'data-testid': trigger.enabled ? `playbook-trigger-pause-${trigger.id}` : `playbook-trigger-resume-${trigger.id}` }}
                  >
                    {trigger.enabled ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    type="button"
                    className={styles.rowAction}
                    onClick={() => startEditing(trigger)}
                    {...{ 'data-testid': `playbook-trigger-edit-${trigger.id}` }}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={`${styles.rowAction} ${styles.rowActionDanger}`}
                    onClick={() => {
                      remove.reset();
                      setConfirmingDeleteId(trigger.id);
                    }}
                    {...{ 'data-testid': `playbook-trigger-delete-${trigger.id}` }}
                  >
                    Delete
                  </button>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
      {remove.isError ? <p role="alert">{remove.error.message}</p> : null}
      {canManage ? (
        <form
          className={styles.form}
          {...{ 'data-testid': "playbook-trigger-form", 'data-mode': editing ? 'edit' : 'create' }}
          onSubmit={(event) => {
            event.preventDefault();
            if (editing) update.mutate(editing);
            else create.mutate();
          }}
        >
          {editing ? (
            <p className={styles.formTitle}>
              Editing {editing.name}. Its URL and password stay the same.
            </p>
          ) : null}
          <label>
            Name
            <input value={name} onChange={(event) => setName(event.target.value)} {...{ 'data-testid': "playbook-trigger-name" }} />
          </label>
          <label>
            Type
            <select
              value={kind}
              onChange={(event) => setKind(event.target.value as TriggerKind)}
              disabled={Boolean(editing)}
              title={editing ? 'A trigger cannot change type. Delete it and add a new one.' : undefined}
              {...{ 'data-testid': "playbook-trigger-kind" }}
            >
              <option value="schedule">UTC schedule</option>
              <option value="apex_event">Apex event</option>
              <option value="webhook">Webhook</option>
              <option value="azure_devops">Azure DevOps</option>
            </select>
          </label>
          {kind === 'apex_event' ? (
            <label>
              Event
              <select value={eventType} onChange={(event) => setEventType(event.target.value)} {...{ 'data-testid': "playbook-trigger-event" }}>
                {playbookApexEventTypes.map((type) => (
                  <option key={type} value={type}>{type}</option>
                ))}
              </select>
            </label>
          ) : null}
          {kind === 'azure_devops' ? (
            <>
              <label>
                Event
                <select
                  value={adoEvent}
                  onChange={(event) => setAdoEvent(event.target.value === 'workitem.commented' ? 'workitem.commented' : 'workitem.created')}
                  {...{ 'data-testid': "playbook-trigger-ado-event" }}
                >
                  <option value="workitem.created">Work item created</option>
                  <option value="workitem.commented">Work item commented on</option>
                </select>
              </label>
              <label>
                Work item type
                <input
                  value={workItemType}
                  onChange={(event) => setWorkItemType(event.target.value)}
                  required
                  {...{ 'data-testid': "playbook-trigger-work-item-type" }}
                />
              </label>
              {adoEvent === 'workitem.commented' ? (
                <label>
                  Only when tagged
                  <input
                    value={tag}
                    onChange={(event) => setTag(event.target.value)}
                    required
                    {...{ 'data-testid': "playbook-trigger-tag" }}
                  />
                </label>
              ) : null}
            </>
          ) : null}
          {kind === 'azure_devops' && adoEvent === 'workitem.commented' ? (
            <p className={styles.note}>
              Comments from Apex&apos;s Azure DevOps account never start a run, and a work item has at most one live run.
              Starting a run removes the tag.
            </p>
          ) : null}
          {kind === 'azure_devops' && editing && editing.eventFilter?.eventType !== adoEvent ? (
            <p className={styles.note}>
              Change the Azure DevOps service hook&apos;s event to match, or its deliveries will be skipped.
            </p>
          ) : null}
          {kind === 'schedule' ? (
            <>
              <label>
                Hour UTC
                <input type="number" min={0} max={23} value={hour} onChange={(event) => setHour(Number(event.target.value))} {...{ 'data-testid': "playbook-trigger-hour" }} />
              </label>
              <label>
                Minute
                <input type="number" min={0} max={59} value={minute} onChange={(event) => setMinute(Number(event.target.value))} {...{ 'data-testid': "playbook-trigger-minute" }} />
              </label>
            </>
          ) : null}
          <button type="submit" className={styles.save} disabled={saving} {...{ 'data-testid': "playbook-trigger-save" }}>
            {saving ? 'Saving…' : editing ? 'Save changes' : 'Save trigger'}
          </button>
          {editing ? (
            <button
              type="button"
              className={styles.rowAction}
              disabled={saving}
              onClick={() => {
                update.reset();
                resetForm();
              }}
              {...{ 'data-testid': "playbook-trigger-edit-cancel" }}
            >
              Cancel
            </button>
          ) : null}
          {saveError ? <p role="alert">{saveError.message}</p> : null}
          {createdSecret?.webhookSecret && createdSecret.publicId ? (
            <p className={styles.secret}>
              {createdSecret.kind === 'azure_devops' && createdSecret.eventFilter?.eventType === 'workitem.commented'
                ? `Service hook password ${createdSecret.webhookSecret}. Subscribe to "Work item commented on". URL path /api/public/playbooks/triggers/${createdSecret.publicId}. Username can be apex. Send resource details All. The run receives workItemId, workItemType, title, state, comment, and commentedBy. This secret is shown once.`
                : createdSecret.kind === 'azure_devops'
                ? `Service hook password ${createdSecret.webhookSecret}. URL path /api/public/playbooks/triggers/${createdSecret.publicId}. Username can be apex. Send resource details All. The run receives workItemId, workItemType, title, and state. This secret is shown once.`
                : `Signing secret ${createdSecret.webhookSecret}. Public path /api/public/playbooks/triggers/${createdSecret.publicId}. Send X-Apex-Signature as sha256 of the raw body. This secret is shown once.`}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
};
