/**
 * Live ServiceNow workbench operations for one incident: read all fields/journal/attachments/choices,
 * update any writable field, post work notes or customer comments with optional attachments, and
 * upload/download ticket attachments. All writes use the shared ServiceNow service account and stamp
 * the Apex user's display name onto notes and comments.
 */
import type {
  IncidentAttachment,
  IncidentJournalEntry,
  IncidentLiveDetails,
  IncidentUpdateServiceNowRequest,
  ServiceNowChoiceOption,
  ServiceNowFieldValue,
} from '../../shared/types/incidentTriage';
import { getIncidentDetail, getSettings, upsertIncident } from './incidentTriageStore';
import { computeContentHash, toStoredRow } from './incidentTriageSweep';
import {
  downloadIncidentAttachment,
  getIncidentLive,
  listActiveAssignmentGroups,
  listAssignmentGroupMembers,
  listIncidentAttachments,
  listIncidentChoices,
  listIncidentJournal,
  patchIncident,
  uploadIncidentAttachment,
} from './serviceNowClient';

export const MAX_INCIDENT_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_INCIDENT_ATTACHMENTS_PER_REQUEST = 5;
export const MAX_NOTE_LENGTH = 10_000;
const FIELD_NAME_PATTERN = /^[a-z][a-z0-9_]{0,79}$/;
const READ_ONLY_SYSTEM_FIELDS = new Set([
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
]);

const CHOICE_ELEMENTS = [
  'state',
  'priority',
  'impact',
  'urgency',
  'category',
  'subcategory',
  'close_code',
  'contact_type',
  'hold_reason',
] as const;

const FALLBACK_INCIDENT_CHOICES: Record<string, readonly ServiceNowChoiceOption[]> = {
  state: [
    { value: '1', label: 'New' },
    { value: '2', label: 'In Progress' },
    { value: '3', label: 'On Hold' },
    { value: '6', label: 'Resolved' },
    { value: '7', label: 'Closed' },
    { value: '8', label: 'Canceled' },
  ],
  priority: [
    { value: '1', label: '1 - Critical' },
    { value: '2', label: '2 - High' },
    { value: '3', label: '3 - Moderate' },
    { value: '4', label: '4 - Low' },
    { value: '5', label: '5 - Planning' },
  ],
  impact: [
    { value: '1', label: '1 - High' },
    { value: '2', label: '2 - Medium' },
    { value: '3', label: '3 - Low' },
  ],
  urgency: [
    { value: '1', label: '1 - High' },
    { value: '2', label: '2 - Medium' },
    { value: '3', label: '3 - Low' },
  ],
  category: [
    { value: 'inquiry', label: 'Inquiry / Help' },
    { value: 'software', label: 'Software' },
    { value: 'hardware', label: 'Hardware' },
    { value: 'network', label: 'Network' },
    { value: 'database', label: 'Database' },
  ],
  close_code: [
    { value: 'Solved (Work Around)', label: 'Solved (Work Around)' },
    { value: 'Solved (Permanently)', label: 'Solved (Permanently)' },
    { value: 'Solved Remotely (Work Around)', label: 'Solved Remotely (Work Around)' },
    { value: 'Solved Remotely (Permanently)', label: 'Solved Remotely (Permanently)' },
    { value: 'Not Solved (Not Reproducible)', label: 'Not Solved (Not Reproducible)' },
    { value: 'Not Solved (Too Costly)', label: 'Not Solved (Too Costly)' },
    { value: 'Closed/Resolved by Caller', label: 'Closed/Resolved by Caller' },
  ],
  contact_type: [
    { value: 'email', label: 'Email' },
    { value: 'phone', label: 'Phone' },
    { value: 'self-service', label: 'Self-service' },
    { value: 'walk-in', label: 'Walk-in' },
    { value: 'virtual_agent', label: 'Virtual Agent' },
  ],
  hold_reason: [
    { value: '1', label: 'Awaiting Caller' },
    { value: '3', label: 'Awaiting Problem' },
    { value: '4', label: 'Awaiting Vendor' },
    { value: '5', label: 'Awaiting Change' },
  ],
};

const JOURNAL_HEADER_RE =
  /^([^\n-]+?)\s+-\s+([^\n(]+?)\s+\((Work notes|Additional comments|Comments)\)\s*$/;

/**
 * Fallback parser for ServiceNow's formatted `comments_and_work_notes` / `work_notes` / `comments`
 * display values when the integration user cannot read `sys_journal_field` directly.
 */
export function parseJournalFromFields(
  fields: Record<string, ServiceNowFieldValue>,
): IncidentJournalEntry[] {
  const combined = fields.comments_and_work_notes?.displayValue?.trim();
  if (combined) {
    const parsed = parseFormattedJournalText(combined);
    if (parsed.length > 0) return parsed;
  }
  const workNotes = parseFormattedJournalText(
    fields.work_notes?.displayValue?.trim() ?? '',
    'work_notes',
  );
  const comments = parseFormattedJournalText(
    fields.comments?.displayValue?.trim() ?? '',
    'comments',
  );
  return [...workNotes, ...comments];
}

function parseFormattedJournalText(
  text: string,
  defaultElement?: 'work_notes' | 'comments',
): IncidentJournalEntry[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const entries: IncidentJournalEntry[] = [];
  let current: {
    element: 'work_notes' | 'comments';
    createdBy: string;
    createdOn: string;
    bodyLines: string[];
  } | null = null;

  const flush = () => {
    if (!current) return;
    const value = current.bodyLines.join('\n').trim();
    if (value) {
      entries.push({
        sysId: `fallback-${entries.length}-${current.element}`,
        element: current.element,
        value,
        createdBy: current.createdBy,
        createdOn: current.createdOn,
      });
    }
    current = null;
  };

  for (const line of lines) {
    const match = JOURNAL_HEADER_RE.exec(line.trim());
    if (match) {
      flush();
      const element: 'work_notes' | 'comments' =
        match[3] === 'Work notes' ? 'work_notes' : 'comments';
      current = {
        element,
        createdOn: match[1].trim(),
        createdBy: match[2].trim(),
        bodyLines: [],
      };
    } else if (current) {
      current.bodyLines.push(line);
    } else if (defaultElement && line.trim()) {
      current = {
        element: defaultElement,
        createdOn: '',
        createdBy: '',
        bodyLines: [line],
      };
    }
  }
  flush();
  return entries;
}

/**
 * Fills empty choice lists with standard ServiceNow Incident defaults when `sys_choice` is
 * unreadable by the integration account, and reconciles the live record's current display value.
 */
export function withFallbackChoices(
  choices: Record<string, ServiceNowChoiceOption[]>,
  fields: Record<string, ServiceNowFieldValue>,
): Record<string, ServiceNowChoiceOption[]> {
  const merged: Record<string, ServiceNowChoiceOption[]> = {};
  for (const element of CHOICE_ELEMENTS) {
    const liveList = choices[element] ?? [];
    if (liveList.length > 0) {
      merged[element] = liveList;
      continue;
    }
    const base = (FALLBACK_INCIDENT_CHOICES[element] ?? []).map((opt) => ({ ...opt }));
    const field = fields[element];
    if (field && field.value !== '') {
      const label = field.displayValue || field.value;
      const existing = base.find((opt) => opt.value === field.value);
      if (existing) {
        existing.label = label;
      } else if (base.length > 0) {
        base.push({ value: field.value, label });
      }
    }
    merged[element] = base;
  }
  return merged;
}

export class IncidentWorkbenchInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentWorkbenchInputError';
  }
}

export function stampAuthorNote(actorName: string, text: string): string {
  const trimmed = text.trim();
  const who = actorName.trim() || 'Apex User';
  return `[Apex: ${who}] ${trimmed}`;
}

export async function loadIncidentLiveDetails(
  project: string,
  incidentId: string,
): Promise<IncidentLiveDetails | null> {
  const detail = await getIncidentDetail(project, incidentId);
  if (!detail) return null;
  const sysId = detail.incident.sysId;
  const [live, rawJournal, attachments, rawChoices, assignmentGroups, settings] = await Promise.all([
    getIncidentLive(sysId),
    listIncidentJournal(sysId).catch(() => []),
    listIncidentAttachments(sysId),
    listIncidentChoices(CHOICE_ELEMENTS).catch(() => ({})),
    listActiveAssignmentGroups().catch(() => []),
    getSettings(project),
  ]);

  const journal = rawJournal.length > 0 ? rawJournal : parseJournalFromFields(live.fields);
  const choices = withFallbackChoices(rawChoices, live.fields);

  const groupMembers = live.row.assignmentGroupSysId
    ? await listAssignmentGroupMembers(live.row.assignmentGroupSysId).catch(() => [])
    : [];

  // Keep local DB row fresh with live ServiceNow fields (including assigned_to).
  await upsertIncident(project, toStoredRow(live.row), computeContentHash(live.row));

  return {
    sysId,
    number: live.row.number || detail.incident.number,
    fields: live.fields,
    journal,
    attachments,
    choices,
    assignmentGroups,
    groupMembers,
    closeTemplates: settings?.closeTemplates ?? [],
    adoProductionIssueAssignee: settings?.adoProductionIssueAssignee ?? null,
  };
}

export async function updateIncidentInServiceNow(
  project: string,
  incidentId: string,
  input: IncidentUpdateServiceNowRequest,
  actorName: string,
): Promise<IncidentLiveDetails | null> {
  const detail = await getIncidentDetail(project, incidentId);
  if (!detail) return null;

  const patch: Record<string, string> = {};
  if (input.fields !== undefined) {
    if (typeof input.fields !== 'object' || input.fields === null || Array.isArray(input.fields)) {
      throw new IncidentWorkbenchInputError('fields must be an object');
    }
    for (const [key, rawValue] of Object.entries(input.fields)) {
      if (!FIELD_NAME_PATTERN.test(key)) {
        throw new IncidentWorkbenchInputError(`Invalid ServiceNow field name "${key}"`);
      }
      if (READ_ONLY_SYSTEM_FIELDS.has(key)) {
        throw new IncidentWorkbenchInputError(`Field "${key}" is read-only in ServiceNow`);
      }
      if (typeof rawValue !== 'string') {
        throw new IncidentWorkbenchInputError(`Value for field "${key}" must be a string`);
      }
      patch[key] = rawValue;
    }
  }

  if (input.workNotes !== undefined) {
    if (typeof input.workNotes !== 'string') {
      throw new IncidentWorkbenchInputError('workNotes must be a string');
    }
    const trimmed = input.workNotes.trim();
    if (trimmed.length > MAX_NOTE_LENGTH) {
      throw new IncidentWorkbenchInputError(`Work note must be at most ${MAX_NOTE_LENGTH} characters`);
    }
    if (trimmed !== '') patch.work_notes = stampAuthorNote(actorName, trimmed);
  }

  if (input.comments !== undefined) {
    if (typeof input.comments !== 'string') {
      throw new IncidentWorkbenchInputError('comments must be a string');
    }
    const trimmed = input.comments.trim();
    if (trimmed.length > MAX_NOTE_LENGTH) {
      throw new IncidentWorkbenchInputError(`Comment must be at most ${MAX_NOTE_LENGTH} characters`);
    }
    if (trimmed !== '') patch.comments = stampAuthorNote(actorName, trimmed);
  }

  if (Object.keys(patch).length === 0) {
    throw new IncidentWorkbenchInputError('At least one field, work note, or comment is required');
  }

  const sysId = detail.incident.sysId;
  const updated = await patchIncident(sysId, patch);
  await upsertIncident(project, toStoredRow(updated.row), computeContentHash(updated.row));

  const [journal, attachments, choices, assignmentGroups, settings] = await Promise.all([
    listIncidentJournal(sysId),
    listIncidentAttachments(sysId),
    listIncidentChoices(CHOICE_ELEMENTS),
    listActiveAssignmentGroups().catch(() => []),
    getSettings(project),
  ]);

  const groupMembers = updated.row.assignmentGroupSysId
    ? await listAssignmentGroupMembers(updated.row.assignmentGroupSysId).catch(() => [])
    : [];

  return {
    sysId,
    number: updated.row.number || detail.incident.number,
    fields: updated.fields,
    journal,
    attachments,
    choices,
    assignmentGroups,
    groupMembers,
    closeTemplates: settings?.closeTemplates ?? [],
    adoProductionIssueAssignee: settings?.adoProductionIssueAssignee ?? null,
  };
}

export async function postIncidentNoteWithAttachments(
  project: string,
  incidentId: string,
  input: {
    kind: 'work_notes' | 'comments';
    text: string;
    files: Array<{ fileName: string; contentType: string; buffer: Buffer }>;
  },
  actorName: string,
): Promise<{ journal: IncidentJournalEntry[]; attachments: IncidentAttachment[] } | null> {
  if (input.kind !== 'work_notes' && input.kind !== 'comments') {
    throw new IncidentWorkbenchInputError('Note kind must be work_notes or comments');
  }
  const trimmed = input.text.trim();
  if (trimmed === '' && input.files.length === 0) {
    throw new IncidentWorkbenchInputError('Enter a note/comment or attach at least one file');
  }
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw new IncidentWorkbenchInputError(`Text must be at most ${MAX_NOTE_LENGTH} characters`);
  }

  const detail = await getIncidentDetail(project, incidentId);
  if (!detail) return null;
  const sysId = detail.incident.sysId;

  const uploadedNames: string[] = [];
  for (const file of input.files) {
    const uploaded = await uploadIncidentAttachment(sysId, file);
    uploadedNames.push(uploaded.fileName || file.fileName);
  }

  const attachmentLines = uploadedNames.map((name) => `[Attachment: ${name}]`).join('\n');
  const combinedText = [trimmed, attachmentLines].filter(Boolean).join('\n');
  const stamped = stampAuthorNote(actorName, combinedText);

  const updated = await patchIncident(sysId, { [input.kind]: stamped });
  await upsertIncident(project, toStoredRow(updated.row), computeContentHash(updated.row));

  const [journal, attachments] = await Promise.all([
    listIncidentJournal(sysId),
    listIncidentAttachments(sysId),
  ]);
  return { journal, attachments };
}

export async function uploadIncidentFiles(
  project: string,
  incidentId: string,
  files: Array<{ fileName: string; contentType: string; buffer: Buffer }>,
): Promise<IncidentAttachment[] | null> {
  if (files.length === 0) {
    throw new IncidentWorkbenchInputError('At least one file is required');
  }
  const detail = await getIncidentDetail(project, incidentId);
  if (!detail) return null;
  const sysId = detail.incident.sysId;
  for (const file of files) {
    await uploadIncidentAttachment(sysId, file);
  }
  return listIncidentAttachments(sysId);
}

export async function getIncidentAttachmentFile(
  project: string,
  incidentId: string,
  attachmentSysId: string,
): Promise<{ buffer: Buffer; contentType: string; fileName: string } | null> {
  const detail = await getIncidentDetail(project, incidentId);
  if (!detail) return null;
  return downloadIncidentAttachment(detail.incident.sysId, attachmentSysId);
}
