import React, { useEffect, useMemo, useState } from 'react';
import type {
  IncidentAttachment,
  IncidentLiveDetails,
  ServiceNowChoiceOption,
  ServiceNowUserOption,
} from '../../shared/types/incidentTriage';
import {
  useIncidentLiveServiceNow,
  usePatchIncidentServiceNow,
  usePostIncidentNote,
  useUploadIncidentAttachments,
} from '../hooks/useIncidentTriage';
import { incidentAttachmentUrl, searchServiceNowUsers } from '../services/incidentTriageApi';
import { formatIncidentTime } from '../utils/incidentTriageDisplay';
import styles from './IncidentTriageWorkbench.module.css';

interface IncidentTriageWorkbenchProps {
  project: string;
  incidentId: string;
  canRun: boolean;
}

const CORE_FIELD_KEYS = new Set([
  'state',
  'priority',
  'impact',
  'urgency',
  'category',
  'subcategory',
  'assignment_group',
  'assigned_to',
  'short_description',
  'description',
  'close_code',
  'close_notes',
]);

const READ_ONLY_FIELDS = new Set([
  'sys_id',
  'number',
  'sys_created_on',
  'sys_created_by',
  'sys_updated_on',
  'sys_updated_by',
  'sys_mod_count',
  'sys_class_name',
  'sys_domain',
  'sys_domain_path',
  'work_notes',
  'comments',
  'comments_and_work_notes',
]);

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function findClosedStateValue(choices: readonly ServiceNowChoiceOption[] | undefined): string {
  if (!choices || choices.length === 0) return '7';
  const closed = choices.find((c) => c.label.toLowerCase() === 'closed');
  if (closed) return closed.value;
  const resolved = choices.find((c) => c.label.toLowerCase() === 'resolved');
  return resolved ? resolved.value : '7';
}

function attachmentsReferencedInText(
  text: string,
  allAttachments: readonly IncidentAttachment[],
): IncidentAttachment[] {
  const names = new Set<string>();
  const regex = /\[Attachment:\s*([^\]]+)\]/g;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match) {
    names.add(match[1].trim().toLowerCase());
    match = regex.exec(text);
  }
  if (names.size === 0) return [];
  return allAttachments.filter((att) => names.has(att.fileName.trim().toLowerCase()));
}

function buildInitialDraft(live: IncidentLiveDetails): Record<string, string> {
  const draft: Record<string, string> = {};
  for (const [key, entry] of Object.entries(live.fields)) {
    if (!READ_ONLY_FIELDS.has(key)) {
      draft[key] = entry.value;
    }
  }
  return draft;
}

export const IncidentTriageWorkbench: React.FC<IncidentTriageWorkbenchProps> = ({
  project,
  incidentId,
  canRun,
}) => {
  const liveQuery = useIncidentLiveServiceNow(project, incidentId);
  const patchMutation = usePatchIncidentServiceNow();
  const postNoteMutation = usePostIncidentNote();
  const uploadMutation = useUploadIncidentAttachments();

  const live = liveQuery.data;
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Assigned To search
  const [userSearch, setUserSearch] = useState('');
  const [userResults, setUserResults] = useState<ServiceNowUserOption[]>([]);
  const [searchingUsers, setSearchingUsers] = useState(false);

  // Close template
  const [selectedTemplateId, setSelectedTemplateId] = useState('');

  // Custom extra field editor
  const [customFieldName, setCustomFieldName] = useState('');
  const [customFieldValue, setCustomFieldValue] = useState('');

  // Work note / customer comment composer
  const [noteKind, setNoteKind] = useState<'work_notes' | 'comments'>('work_notes');
  const [noteText, setNoteText] = useState('');
  const [noteFiles, setNoteFiles] = useState<File[]>([]);

  useEffect(() => {
    if (!live) return;
    setDraft(buildInitialDraft(live));
    setDirtyKeys(new Set());
  }, [live]);

  const setField = (key: string, value: string) => {
    setSaveNotice(null);
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirtyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const extraFieldKeys = useMemo(() => {
    if (!live) return [];
    return Object.keys(live.fields)
      .filter((key) => !CORE_FIELD_KEYS.has(key) && !READ_ONLY_FIELDS.has(key))
      .sort();
  }, [live]);

  const onSearchUsers = async () => {
    const q = userSearch.trim();
    if (q.length < 2) {
      setUserResults([]);
      return;
    }
    setSearchingUsers(true);
    try {
      const res = await searchServiceNowUsers(project, q);
      setUserResults(res.users);
    } catch {
      setUserResults([]);
    } finally {
      setSearchingUsers(false);
    }
  };

  const onSaveFields = (event: React.FormEvent) => {
    event.preventDefault();
    if (dirtyKeys.size === 0) return;
    const fields: Record<string, string> = {};
    for (const key of dirtyKeys) {
      fields[key] = draft[key] ?? '';
    }
    setSaveNotice(null);
    patchMutation.mutate(
      { project, id: incidentId, payload: { fields } },
      {
        onSuccess: () => {
          setDirtyKeys(new Set());
          setSaveNotice('Saved to ServiceNow.');
        },
      },
    );
  };

  const onApplyCloseTemplate = () => {
    if (!live || !selectedTemplateId) return;
    const template = live.closeTemplates.find((t) => t.id === selectedTemplateId);
    if (!template) return;
    const closedState = findClosedStateValue(live.choices.state);
    setSaveNotice(null);
    patchMutation.mutate(
      {
        project,
        id: incidentId,
        payload: {
          fields: {
            state: closedState,
            ...(template.closeCode ? { close_code: template.closeCode } : {}),
            close_notes: template.closeNotes,
          },
          ...(template.comment ? { comments: template.comment } : {}),
        },
      },
      {
        onSuccess: () => {
          setDirtyKeys(new Set());
          setSelectedTemplateId('');
          setSaveNotice(`Closed using template "${template.name}".`);
        },
      },
    );
  };

  const onAddCustomField = () => {
    const key = customFieldName.trim();
    if (!/^[a-z][a-z0-9_]{0,79}$/.test(key)) return;
    setField(key, customFieldValue);
    setCustomFieldName('');
    setCustomFieldValue('');
  };

  const onSubmitNote = (event: React.FormEvent) => {
    event.preventDefault();
    if (noteText.trim() === '' && noteFiles.length === 0) return;
    postNoteMutation.mutate(
      { project, id: incidentId, kind: noteKind, text: noteText, files: noteFiles },
      {
        onSuccess: () => {
          setNoteText('');
          setNoteFiles([]);
        },
      },
    );
  };

  const onTicketFilesSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    if (files.length === 0) return;
    uploadMutation.mutate({ project, id: incidentId, files });
    event.target.value = '';
  };

  if (liveQuery.isLoading) {
    return (
      <p className={styles.muted} {...{ 'data-testid': 'incident-workbench-loading' }}>
        Loading live ServiceNow ticket…
      </p>
    );
  }

  if (liveQuery.isError || !live) {
    return (
      <div className={styles.errorBox} role="alert" {...{ 'data-testid': 'incident-workbench-error' }}>
        <p>{liveQuery.error?.message ?? 'Could not load live ServiceNow ticket.'}</p>
        <button
          type="button"
          className={styles.secondaryButton}
          onClick={() => { void liveQuery.refetch(); }}
          {...{ 'data-testid': 'incident-workbench-retry' }}
        >
          Retry
        </button>
      </div>
    );
  }

  const renderChoiceOrInput = (key: string, label: string) => {
    const rawChoices = live.choices[key] ?? [];
    const filteredChoices =
      key === 'subcategory' && draft.category
        ? (() => {
            const matching = rawChoices.filter((c) => c.dependentValue === draft.category);
            return matching.length > 0 ? matching : rawChoices;
          })()
        : rawChoices;
    const seen = new Set<string>();
    const choices = filteredChoices.filter((c) => {
      if (seen.has(c.value)) return false;
      seen.add(c.value);
      return true;
    });
    const value = draft[key] ?? '';
    if (choices.length > 0) {
      return (
        <label className={styles.field}>
          <span className={styles.fieldLabel}>{label}</span>
          <select
            className={styles.select}
            disabled={!canRun}
            value={value}
            onChange={(e) => setField(key, e.target.value)}
            {...{ 'data-testid': `incident-workbench-field-${key}` }}
          >
            {!choices.some((c) => c.value === value) ? (
              <option value={value}>{live.fields[key]?.displayValue || value || '—'}</option>
            ) : null}
            {choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
      );
    }
    return (
      <label className={styles.field}>
        <span className={styles.fieldLabel}>{label}</span>
        <input
          type="text"
          className={styles.input}
          disabled={!canRun}
          value={value}
          onChange={(e) => setField(key, e.target.value)}
          {...{ 'data-testid': `incident-workbench-field-${key}` }}
        />
      </label>
    );
  };

  return (
    <div className={styles.workbench} {...{ 'data-testid': 'incident-workbench' }}>
      <div className={styles.leftCol}>
        {canRun && live.closeTemplates.length > 0 ? (
          <section className={styles.card} aria-label="Close with template">
            <h3 className={styles.sectionTitle}>Close with template</h3>
            <div className={styles.templateRow}>
              <select
                className={styles.select}
                aria-label="Close template"
                value={selectedTemplateId}
                onChange={(e) => setSelectedTemplateId(e.target.value)}
                {...{ 'data-testid': 'incident-workbench-close-template-select' }}
              >
                <option value="">Select a close template…</option>
                {live.closeTemplates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={styles.primaryButton}
                disabled={!selectedTemplateId || patchMutation.isPending}
                onClick={onApplyCloseTemplate}
                {...{ 'data-testid': 'incident-workbench-close-template-apply' }}
              >
                {patchMutation.isPending ? 'Closing…' : 'Close ticket'}
              </button>
            </div>
          </section>
        ) : null}

        <form className={styles.card} onSubmit={onSaveFields} {...{ 'data-testid': 'incident-workbench-fields-form' }}>
          <div className={styles.sectionHeader}>
            <h3 className={styles.sectionTitle}>ServiceNow Fields</h3>
            {canRun ? (
              <button
                type="submit"
                className={styles.primaryButton}
                disabled={dirtyKeys.size === 0 || patchMutation.isPending}
                {...{ 'data-testid': 'incident-workbench-save-fields' }}
              >
                {patchMutation.isPending ? 'Saving…' : `Save changes${dirtyKeys.size > 0 ? ` (${dirtyKeys.size})` : ''}`}
              </button>
            ) : null}
          </div>

          {saveNotice ? (
            <p className={styles.successText} role="status" {...{ 'data-testid': 'incident-workbench-save-notice' }}>
              {saveNotice}
            </p>
          ) : null}
          {patchMutation.isError ? (
            <p className={styles.errorText} role="alert" {...{ 'data-testid': 'incident-workbench-save-error' }}>
              {patchMutation.error.message}
            </p>
          ) : null}

          <div className={styles.grid2}>
            {renderChoiceOrInput('state', 'State')}
            {renderChoiceOrInput('priority', 'Priority')}
            {renderChoiceOrInput('impact', 'Impact')}
            {renderChoiceOrInput('urgency', 'Urgency')}
            {renderChoiceOrInput('category', 'Category')}
            {renderChoiceOrInput('subcategory', 'Subcategory')}
            {renderChoiceOrInput('close_code', 'Close code')}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>Assignment group</span>
              <select
                className={styles.select}
                disabled={!canRun}
                value={draft.assignment_group ?? ''}
                onChange={(e) => setField('assignment_group', e.target.value)}
                {...{ 'data-testid': 'incident-workbench-field-assignment_group' }}
              >
                <option value="">— Unassigned —</option>
                {(draft.assignment_group ?? '') !== '' &&
                !(live.assignmentGroups ?? []).some((g) => g.sysId === draft.assignment_group) ? (
                  <option value={draft.assignment_group}>
                    {live.fields.assignment_group?.displayValue || draft.assignment_group}
                  </option>
                ) : null}
                {(live.assignmentGroups ?? []).map((group) => (
                  <option key={group.sysId} value={group.sysId}>
                    {group.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className={styles.field}>
            <span className={styles.fieldLabel}>Assigned to</span>
            <select
              className={styles.select}
              disabled={!canRun}
              aria-label="Assigned to"
              value={draft.assigned_to ?? ''}
              onChange={(e) => setField('assigned_to', e.target.value)}
              {...{ 'data-testid': 'incident-workbench-field-assigned_to' }}
            >
              <option value="">— Unassigned —</option>
              {(draft.assigned_to ?? '') !== '' &&
              !(live.groupMembers ?? []).some((u) => u.sysId === draft.assigned_to) ? (
                <option value={draft.assigned_to}>
                  {live.fields.assigned_to?.displayValue || draft.assigned_to}
                </option>
              ) : null}
              {(live.groupMembers ?? []).map((member) => (
                <option key={member.sysId} value={member.sysId}>
                  {member.name}
                </option>
              ))}
            </select>
            <div className={styles.inlineRow}>
              <input
                type="text"
                className={styles.input}
                disabled={!canRun}
                placeholder="Or search any ServiceNow user by name or email…"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                {...{ 'data-testid': 'incident-workbench-assignee-search' }}
              />
              <button
                type="button"
                className={styles.secondaryButton}
                disabled={!canRun || searchingUsers || userSearch.trim().length < 2}
                onClick={() => { void onSearchUsers(); }}
                {...{ 'data-testid': 'incident-workbench-assignee-search-btn' }}
              >
                {searchingUsers ? 'Searching…' : 'Find'}
              </button>
              {canRun && (draft.assigned_to ?? '') !== '' ? (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setField('assigned_to', '')}
                  {...{ 'data-testid': 'incident-workbench-assignee-clear' }}
                >
                  Unassign
                </button>
              ) : null}
            </div>
            {userResults.length > 0 ? (
              <div className={styles.userPicker} {...{ 'data-testid': 'incident-workbench-assignee-results' }}>
                {userResults.map((user) => (
                  <button
                    key={user.sysId}
                    type="button"
                    className={styles.userOption}
                    onClick={() => {
                      setField('assigned_to', user.sysId);
                      setUserSearch(user.name);
                      setUserResults([]);
                    }}
                    {...{ 'data-testid': `incident-workbench-assignee-pick-${user.sysId}` }}
                  >
                    <strong>{user.name}</strong>
                    {user.email ? <span className={styles.muted}> · {user.email}</span> : null}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>Short description</span>
            <input
              type="text"
              className={styles.input}
              disabled={!canRun}
              value={draft.short_description ?? ''}
              onChange={(e) => setField('short_description', e.target.value)}
              {...{ 'data-testid': 'incident-workbench-field-short_description' }}
            />
          </label>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>Description</span>
            <textarea
              className={styles.textarea}
              rows={4}
              disabled={!canRun}
              value={draft.description ?? ''}
              onChange={(e) => setField('description', e.target.value)}
              {...{ 'data-testid': 'incident-workbench-field-description' }}
            />
          </label>

          <label className={styles.field}>
            <span className={styles.fieldLabel}>Close notes</span>
            <textarea
              className={styles.textarea}
              rows={3}
              disabled={!canRun}
              value={draft.close_notes ?? ''}
              onChange={(e) => setField('close_notes', e.target.value)}
              {...{ 'data-testid': 'incident-workbench-field-close_notes' }}
            />
          </label>

          <details className={styles.allFieldsDetails} {...{ 'data-testid': 'incident-workbench-all-fields' }}>
            <summary className={styles.allFieldsSummary}>
              All ServiceNow fields ({extraFieldKeys.length})
            </summary>
            <div className={styles.allFieldsBody}>
              {canRun ? (
                <div className={styles.customFieldRow}>
                  <input
                    type="text"
                    className={styles.input}
                    placeholder="Field name (e.g. u_custom_field)"
                    value={customFieldName}
                    onChange={(e) => setCustomFieldName(e.target.value)}
                    {...{ 'data-testid': 'incident-workbench-custom-field-name' }}
                  />
                  <input
                    type="text"
                    className={styles.input}
                    placeholder="Value"
                    value={customFieldValue}
                    onChange={(e) => setCustomFieldValue(e.target.value)}
                    {...{ 'data-testid': 'incident-workbench-custom-field-value' }}
                  />
                  <button
                    type="button"
                    className={styles.secondaryButton}
                    onClick={onAddCustomField}
                    {...{ 'data-testid': 'incident-workbench-custom-field-add' }}
                  >
                    Stage
                  </button>
                </div>
              ) : null}
              <div className={styles.extraGrid}>
                {extraFieldKeys.map((key) => {
                  const choices = live.choices[key] ?? [];
                  const value = draft[key] ?? '';
                  const display = live.fields[key]?.displayValue ?? '';
                  return (
                    <label key={key} className={styles.field}>
                      <span className={styles.fieldLabel}>{key}</span>
                      {choices.length > 0 ? (
                        <select
                          className={styles.select}
                          disabled={!canRun}
                          value={value}
                          onChange={(e) => setField(key, e.target.value)}
                          {...{ 'data-testid': `incident-workbench-extra-${key}` }}
                        >
                          {!choices.some((c) => c.value === value) ? (
                            <option value={value}>{display || value || '—'}</option>
                          ) : null}
                          {choices.map((choice) => (
                            <option key={choice.value} value={choice.value}>
                              {choice.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          className={styles.input}
                          disabled={!canRun}
                          value={value}
                          onChange={(e) => setField(key, e.target.value)}
                          {...{ 'data-testid': `incident-workbench-extra-${key}` }}
                        />
                      )}
                      {display && display !== value ? (
                        <span className={styles.hint}>Display: {display}</span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            </div>
          </details>
        </form>
      </div>

      <div className={styles.rightCol}>
        <section className={styles.card} aria-label="Ticket attachments">
          <div className={styles.sectionHeader}>
            <h3 className={styles.sectionTitle}>Attachments ({live.attachments.length})</h3>
            {canRun ? (
              <label className={styles.uploadLabel}>
                <span>{uploadMutation.isPending ? 'Uploading…' : 'Upload files'}</span>
                <input
                  type="file"
                  multiple
                  className={styles.hiddenFileInput}
                  disabled={uploadMutation.isPending}
                  onChange={onTicketFilesSelected}
                  {...{ 'data-testid': 'incident-workbench-attachment-input' }}
                />
              </label>
            ) : null}
          </div>
          {uploadMutation.isError ? (
            <p className={styles.errorText} role="alert" {...{ 'data-testid': 'incident-workbench-attachment-error' }}>
              {uploadMutation.error.message}
            </p>
          ) : null}
          {live.attachments.length === 0 ? (
            <p className={styles.muted}>No attachments on this ticket.</p>
          ) : (
            <ul className={styles.attachmentList} {...{ 'data-testid': 'incident-workbench-attachment-list' }}>
              {live.attachments.map((att) => (
                <li key={att.sysId} className={styles.attachmentItem}>
                  <a
                    href={incidentAttachmentUrl(project, incidentId, att.sysId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={styles.attachmentLink}
                    {...{ 'data-testid': `incident-workbench-attachment-${att.sysId}` }}
                  >
                    {att.fileName}
                  </a>
                  <span className={styles.muted}>
                    {formatBytes(att.sizeBytes)} · {att.createdBy}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={styles.card} aria-label="Work notes and customer comments">
          <h3 className={styles.sectionTitle}>Work Notes &amp; Comments</h3>
          {canRun ? (
            <form
              className={styles.noteForm}
              onSubmit={onSubmitNote}
              {...{ 'data-testid': 'incident-workbench-note-form' }}
            >
              <div className={styles.kindRow}>
                <button
                  type="button"
                  className={noteKind === 'work_notes' ? styles.kindActive : styles.kindButton}
                  onClick={() => setNoteKind('work_notes')}
                  {...{ 'data-testid': 'incident-workbench-note-kind-work' }}
                >
                  Work note (internal)
                </button>
                <button
                  type="button"
                  className={noteKind === 'comments' ? styles.kindActive : styles.kindButton}
                  onClick={() => setNoteKind('comments')}
                  {...{ 'data-testid': 'incident-workbench-note-kind-comment' }}
                >
                  Comment (customer visible)
                </button>
              </div>
              <textarea
                className={styles.textarea}
                rows={3}
                placeholder={
                  noteKind === 'work_notes'
                    ? 'Add an internal work note…'
                    : 'Add a customer-visible comment…'
                }
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                {...{ 'data-testid': 'incident-workbench-note-text' }}
              />
              <div className={styles.noteFooter}>
                <label className={styles.uploadLabel}>
                  <span>Attach files ({noteFiles.length})</span>
                  <input
                    type="file"
                    multiple
                    className={styles.hiddenFileInput}
                    onChange={(e) => setNoteFiles(Array.from(e.target.files ?? []))}
                    {...{ 'data-testid': 'incident-workbench-note-files' }}
                  />
                </label>
                <button
                  type="submit"
                  className={styles.primaryButton}
                  disabled={postNoteMutation.isPending || (noteText.trim() === '' && noteFiles.length === 0)}
                  {...{ 'data-testid': 'incident-workbench-note-submit' }}
                >
                  {postNoteMutation.isPending
                    ? 'Posting…'
                    : noteKind === 'work_notes'
                      ? 'Post work note'
                      : 'Post comment'}
                </button>
              </div>
              {noteFiles.length > 0 ? (
                <p className={styles.hint}>
                  Files: {noteFiles.map((f) => f.name).join(', ')}
                </p>
              ) : null}
              {postNoteMutation.isError ? (
                <p className={styles.errorText} role="alert" {...{ 'data-testid': 'incident-workbench-note-error' }}>
                  {postNoteMutation.error.message}
                </p>
              ) : null}
            </form>
          ) : null}

          {live.journal.length === 0 ? (
            <p className={styles.muted}>No work notes or comments yet.</p>
          ) : (
            <ul className={styles.journalList} {...{ 'data-testid': 'incident-workbench-journal-list' }}>
              {live.journal.map((entry) => {
                const linkedAttachments = attachmentsReferencedInText(entry.value, live.attachments);
                return (
                  <li key={entry.sysId} className={styles.journalItem}>
                    <div className={styles.journalMeta}>
                      <span
                        className={
                          entry.element === 'work_notes' ? styles.badgeWorkNote : styles.badgeComment
                        }
                      >
                        {entry.element === 'work_notes' ? 'Work note' : 'Customer comment'}
                      </span>
                      <strong>{entry.createdBy}</strong>
                      <span className={styles.muted}>{formatIncidentTime(entry.createdOn)}</span>
                    </div>
                    <p className={styles.journalBody}>{entry.value}</p>
                    {linkedAttachments.length > 0 ? (
                      <div className={styles.journalAttachments}>
                        {linkedAttachments.map((att) => (
                          <a
                            key={att.sysId}
                            href={incidentAttachmentUrl(project, incidentId, att.sysId)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={styles.attachmentChip}
                            {...{ 'data-testid': `incident-workbench-journal-att-${entry.sysId}-${att.sysId}` }}
                          >
                            {att.fileName}
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
};
