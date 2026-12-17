/**
 * ServiceNow Table and Attachment API client for incident triage.
 *
 * Uses OAuth password-grant tokens with automatic 401 refresh and 429 retry. Errors carry the HTTP
 * status and ServiceNow's own error message, never headers, tokens, the request body or the query string.
 */
import type {
  IncidentAttachment,
  IncidentJournalEntry,
  ServiceNowChoiceOption,
  ServiceNowFieldValue,
  ServiceNowUserOption,
} from '../../shared/types/incidentTriage';

const CONFIG_KEYS = [
  'SERVICENOW_INSTANCE_URL',
  'SERVICENOW_CLIENT_ID',
  'SERVICENOW_CLIENT_SECRET',
  'SERVICENOW_USERNAME',
  'SERVICENOW_PASSWORD',
] as const;

const INCIDENT_FIELDS = [
  'sys_id',
  'number',
  'short_description',
  'description',
  'state',
  'priority',
  'impact',
  'urgency',
  'category',
  'subcategory',
  'assignment_group',
  'assigned_to',
  'opened_at',
  'resolved_at',
  'sys_updated_on',
  'close_code',
  'close_notes',
].join(',');

const DEFAULT_PAGE_LIMIT = 100;
const MAX_LOOKUP_ROWS = 100;
const MAX_PAGES = 50;
const MAX_ATTEMPTS_ON_RATE_LIMIT = 3;
const MAX_RETRY_AFTER_SECONDS = 60;
const DEFAULT_RETRY_AFTER_SECONDS = 5;
const TOKEN_EXPIRY_MARGIN_SECONDS = 60;
const MAX_ERROR_MESSAGE_LENGTH = 200;
const GROUP_SYS_ID = /^[0-9a-f]{32}$/i;

export interface ServiceNowIncidentRow {
  sysId: string;
  number: string;
  shortDescription: string;
  description: string;
  state: string;
  priority: string;
  impact: string;
  urgency: string;
  category: string;
  subcategory: string;
  assignmentGroupSysId: string;
  assignmentGroupName: string;
  assignedToSysId: string;
  assignedToName: string;
  openedAt: string | null;
  resolvedAt: string | null;
  sysUpdatedOn: string;
  closeCode: string;
  closeNotes: string;
}

export interface ListIncidentsArgs {
  groupIds: string[];
  since: Date;
  offset?: number;
  limit?: number;
}

export interface ServiceNowClientDeps {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  nowImpl?: () => number;
}

export class ServiceNowRequestError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'ServiceNowRequestError';
    this.status = status;
  }
}

interface ServiceNowConfig {
  instanceUrl: string;
  clientId: string;
  clientSecret: string;
  username: string;
  password: string;
}

interface CachedToken {
  cacheKey: string;
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: CachedToken | null = null;

export function resetServiceNowTokenCache(): void {
  cachedToken = null;
}

function readEnv(key: (typeof CONFIG_KEYS)[number]): string {
  return (process.env[key] ?? '').trim();
}

export function isServiceNowConfigured(): boolean {
  return CONFIG_KEYS.every((key) => readEnv(key) !== '');
}

function readConfig(): ServiceNowConfig {
  const missing = CONFIG_KEYS.filter((key) => readEnv(key) === '');
  if (missing.length > 0) {
    throw new ServiceNowRequestError(`ServiceNow is not configured. Missing: ${missing.join(', ')}`);
  }
  return {
    instanceUrl: readEnv('SERVICENOW_INSTANCE_URL').replace(/\/+$/, ''),
    clientId: readEnv('SERVICENOW_CLIENT_ID'),
    clientSecret: readEnv('SERVICENOW_CLIENT_SECRET'),
    username: readEnv('SERVICENOW_USERNAME'),
    password: readEnv('SERVICENOW_PASSWORD'),
  };
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function safeFetch(fetchImpl: typeof fetch, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchImpl(url, init);
  } catch {
    throw new ServiceNowRequestError('ServiceNow request failed (network error)');
  }
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

async function tableError(response: Response): Promise<ServiceNowRequestError> {
  const body = asRecord(await readJson(response));
  const message = asRecord(body?.error)?.message;
  const detail =
    typeof message === 'string' && message.trim() !== ''
      ? `: ${message.trim().slice(0, MAX_ERROR_MESSAGE_LENGTH)}`
      : '';
  return new ServiceNowRequestError(`ServiceNow request failed (HTTP ${response.status})${detail}`, response.status);
}

async function tokenError(response: Response): Promise<ServiceNowRequestError> {
  const body = asRecord(await readJson(response));
  const code = body?.error;
  const detail = typeof code === 'string' && /^[a-z_]{1,40}$/.test(code) ? `: ${code}` : '';
  return new ServiceNowRequestError(
    `ServiceNow token request failed (HTTP ${response.status})${detail}`,
    response.status,
  );
}

async function getAccessToken(config: ServiceNowConfig, deps: ServiceNowClientDeps): Promise<string> {
  const now = (deps.nowImpl ?? Date.now)();
  const cacheKey = [config.instanceUrl, config.clientId, config.username].join('|');
  if (cachedToken && cachedToken.cacheKey === cacheKey && now < cachedToken.expiresAtMs) {
    return cachedToken.accessToken;
  }

  const body = new URLSearchParams({
    grant_type: 'password',
    client_id: config.clientId,
    client_secret: config.clientSecret,
    username: config.username,
    password: config.password,
  });
  const response = await safeFetch(deps.fetchImpl ?? fetch, `${config.instanceUrl}/oauth_token.do`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: body.toString(),
  });
  if (!response.ok) throw await tokenError(response);

  const payload = asRecord(await readJson(response));
  const accessToken = payload?.access_token;
  if (typeof accessToken !== 'string' || accessToken === '') {
    throw new ServiceNowRequestError('ServiceNow token response had no access token', response.status);
  }
  const expiresIn = typeof payload?.expires_in === 'number' ? payload.expires_in : 0;
  cachedToken = {
    cacheKey,
    accessToken,
    expiresAtMs: now + Math.max(0, expiresIn - TOKEN_EXPIRY_MARGIN_SECONDS) * 1000,
  };
  return accessToken;
}

function retryAfterMs(response: Response): number {
  const seconds = Number(response.headers.get('retry-after'));
  const bounded = Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RETRY_AFTER_SECONDS;
  return Math.min(bounded, MAX_RETRY_AFTER_SECONDS) * 1000;
}

async function requestServiceNow(
  url: string,
  config: ServiceNowConfig,
  deps: ServiceNowClientDeps,
  options: { method?: 'GET' | 'PATCH' | 'POST'; headers?: Record<string, string>; body?: BodyInit } = {},
): Promise<Response> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleepImpl = deps.sleepImpl ?? defaultSleep;
  let refreshedToken = false;
  let rateLimited = 0;

  for (;;) {
    const accessToken = await getAccessToken(config, deps);
    const response = await safeFetch(fetchImpl, url, {
      method: options.method ?? 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...options.headers,
      },
      body: options.body,
    });

    if (response.status === 401 && !refreshedToken) {
      refreshedToken = true;
      resetServiceNowTokenCache();
      continue;
    }
    if (response.status === 429) {
      rateLimited += 1;
      if (rateLimited >= MAX_ATTEMPTS_ON_RATE_LIMIT) throw await tableError(response);
      await sleepImpl(retryAfterMs(response));
      continue;
    }
    if (!response.ok) throw await tableError(response);
    return response;
  }
}

async function getTable(url: string, config: ServiceNowConfig, deps: ServiceNowClientDeps): Promise<unknown> {
  const response = await requestServiceNow(url, config, deps, { method: 'GET' });
  return readJson(response);
}

function formatUtc(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

function cell(row: Record<string, unknown>, key: string): { value: string; display: string } {
  const raw = row[key];
  if (typeof raw === 'string') return { value: raw, display: raw };
  const record = asRecord(raw);
  const value = typeof record?.value === 'string' ? record.value : '';
  const display = typeof record?.display_value === 'string' ? record.display_value : value;
  return { value, display };
}

function parseRow(raw: unknown): ServiceNowIncidentRow {
  const row = asRecord(raw) ?? {};
  const group = cell(row, 'assignment_group');
  const assignee = cell(row, 'assigned_to');
  const openedAt = cell(row, 'opened_at').value;
  const resolvedAt = cell(row, 'resolved_at').value;
  return {
    sysId: cell(row, 'sys_id').value,
    number: cell(row, 'number').value,
    shortDescription: cell(row, 'short_description').display,
    description: cell(row, 'description').display,
    state: cell(row, 'state').display,
    priority: cell(row, 'priority').display,
    impact: cell(row, 'impact').display,
    urgency: cell(row, 'urgency').display,
    category: cell(row, 'category').display,
    subcategory: cell(row, 'subcategory').display,
    assignmentGroupSysId: group.value,
    assignmentGroupName: group.display,
    assignedToSysId: assignee.value,
    assignedToName: assignee.display,
    openedAt: openedAt === '' ? null : openedAt,
    resolvedAt: resolvedAt === '' ? null : resolvedAt,
    sysUpdatedOn: cell(row, 'sys_updated_on').value,
    closeCode: cell(row, 'close_code').display,
    closeNotes: cell(row, 'close_notes').display,
  };
}

export async function listIncidentsUpdatedSince(
  args: ListIncidentsArgs,
  deps: ServiceNowClientDeps = {},
): Promise<ServiceNowIncidentRow[]> {
  if (args.groupIds.length === 0 || !args.groupIds.every((id) => GROUP_SYS_ID.test(id))) {
    throw new ServiceNowRequestError('At least one valid assignment group sys_id is required');
  }
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `assignment_groupIN${args.groupIds.join(',')}^sys_updated_on>=${formatUtc(args.since)}^ORDERBYsys_updated_on`,
    sysparm_fields: INCIDENT_FIELDS,
    sysparm_display_value: 'all',
    sysparm_exclude_reference_link: 'true',
    sysparm_no_count: 'true',
    sysparm_limit: String(args.limit ?? DEFAULT_PAGE_LIMIT),
    sysparm_offset: String(args.offset ?? 0),
  });

  const payload = asRecord(await getTable(`${config.instanceUrl}/api/now/table/incident?${params}`, config, deps));
  const result = payload?.result;
  return Array.isArray(result) ? result.map(parseRow) : [];
}

export interface AssignmentGroup {
  sysId: string;
  name: string;
}

export class UnknownAssignmentGroupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnknownAssignmentGroupError';
  }
}

function assignmentGroups(payload: unknown): AssignmentGroup[] {
  const result = payload && typeof payload === 'object' ? (payload as { result?: unknown }).result : undefined;
  if (!Array.isArray(result)) return [];
  return result.map((raw) => {
    const row = asRecord(raw) ?? {};
    return { sysId: cell(row, 'sys_id').value.toLowerCase(), name: cell(row, 'name').value.trim() };
  });
}

/**
 * Resolves each group name to its sys_id. Names match ignoring surrounding spaces, because some
 * ServiceNow group names carry a trailing space. A name must match exactly one group.
 */
export async function lookupAssignmentGroupsByName(
  names: string[],
  deps: ServiceNowClientDeps = {},
): Promise<AssignmentGroup[]> {
  if (names.length === 0) return [];
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `nameIN${names.flatMap((name) => [name, `${name} `]).join(',')}`,
    sysparm_fields: 'sys_id,name',
    sysparm_limit: String(MAX_LOOKUP_ROWS),
    sysparm_no_count: 'true',
  });
  const found = assignmentGroups(await getTable(`${config.instanceUrl}/api/now/table/sys_user_group?${params}`, config, deps));
  return names.map((name) => {
    const matches = found.filter((group) => group.name === name);
    if (matches.length === 0) throw new UnknownAssignmentGroupError(`No ServiceNow assignment group is named "${name}"`);
    if (matches.length > 1) throw new UnknownAssignmentGroupError(`More than one ServiceNow assignment group is named "${name}"`);
    return matches[0];
  });
}

/** Reads the names of stored group sys_ids. A group ServiceNow no longer returns is left out. */
export async function lookupAssignmentGroupNames(
  sysIds: string[],
  deps: ServiceNowClientDeps = {},
): Promise<AssignmentGroup[]> {
  if (sysIds.length === 0) return [];
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `sys_idIN${sysIds.join(',')}`,
    sysparm_fields: 'sys_id,name',
    sysparm_limit: String(MAX_LOOKUP_ROWS),
    sysparm_no_count: 'true',
  });
  const found = assignmentGroups(await getTable(`${config.instanceUrl}/api/now/table/sys_user_group?${params}`, config, deps));
  return sysIds.flatMap((id) => found.filter((group) => group.sysId === id));
}

export async function* listAllIncidentsUpdatedSince(
  args: Omit<ListIncidentsArgs, 'offset'>,
  deps: ServiceNowClientDeps = {},
): AsyncGenerator<ServiceNowIncidentRow[]> {
  const limit = args.limit ?? DEFAULT_PAGE_LIMIT;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = await listIncidentsUpdatedSince({ ...args, limit, offset: page * limit }, deps);
    if (rows.length > 0) yield rows;
    if (rows.length < limit) return;
  }
}

function assertSysId(sysId: string, label: string): string {
  const trimmed = sysId.trim();
  if (!GROUP_SYS_ID.test(trimmed)) {
    throw new ServiceNowRequestError(`Invalid ServiceNow ${label} sys_id`);
  }
  return trimmed;
}

function parseAllFields(raw: unknown): Record<string, ServiceNowFieldValue> {
  const row = asRecord(raw) ?? {};
  const fields: Record<string, ServiceNowFieldValue> = {};
  for (const [key, val] of Object.entries(row)) {
    if (val === null || val === undefined) {
      fields[key] = { value: '', displayValue: '' };
    } else if (typeof val === 'string') {
      fields[key] = { value: val, displayValue: val };
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      const str = String(val);
      fields[key] = { value: str, displayValue: str };
    } else {
      const rec = asRecord(val);
      const value = typeof rec?.value === 'string' ? rec.value : '';
      const displayValue = typeof rec?.display_value === 'string' ? rec.display_value : value;
      fields[key] = { value, displayValue };
    }
  }
  return fields;
}

/** Fetches all fields of one incident live from ServiceNow. */
export async function getIncidentLive(
  sysId: string,
  deps: ServiceNowClientDeps = {},
): Promise<{ row: ServiceNowIncidentRow; fields: Record<string, ServiceNowFieldValue> }> {
  const id = assertSysId(sysId, 'incident');
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_display_value: 'all',
    sysparm_exclude_reference_link: 'true',
  });
  const payload = asRecord(
    await getTable(`${config.instanceUrl}/api/now/table/incident/${id}?${params}`, config, deps),
  );
  const result = payload?.result;
  return { row: parseRow(result), fields: parseAllFields(result) };
}

/** Updates one incident in ServiceNow and returns the refreshed row and full field map. */
export async function patchIncident(
  sysId: string,
  fields: Record<string, string>,
  deps: ServiceNowClientDeps = {},
): Promise<{ row: ServiceNowIncidentRow; fields: Record<string, ServiceNowFieldValue> }> {
  const id = assertSysId(sysId, 'incident');
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_display_value: 'all',
    sysparm_exclude_reference_link: 'true',
  });
  const response = await requestServiceNow(
    `${config.instanceUrl}/api/now/table/incident/${id}?${params}`,
    config,
    deps,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
    },
  );
  const payload = asRecord(await readJson(response));
  const result = payload?.result;
  return { row: parseRow(result), fields: parseAllFields(result) };
}

/** Lists work notes and customer comments for an incident from sys_journal_field. */
export async function listIncidentJournal(
  sysId: string,
  deps: ServiceNowClientDeps = {},
): Promise<IncidentJournalEntry[]> {
  const id = assertSysId(sysId, 'incident');
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `element_id=${id}^elementINwork_notes,comments^ORDERBYDESCsys_created_on`,
    sysparm_fields: 'sys_id,element,value,sys_created_by,sys_created_on',
    sysparm_limit: '200',
    sysparm_no_count: 'true',
  });
  const payload = asRecord(
    await getTable(`${config.instanceUrl}/api/now/table/sys_journal_field?${params}`, config, deps),
  );
  const result = payload?.result;
  if (!Array.isArray(result)) return [];
  return result.flatMap((raw): IncidentJournalEntry[] => {
    const row = asRecord(raw) ?? {};
    const element = cell(row, 'element').value;
    if (element !== 'work_notes' && element !== 'comments') return [];
    return [{
      sysId: cell(row, 'sys_id').value,
      element,
      value: cell(row, 'value').display,
      createdBy: cell(row, 'sys_created_by').display,
      createdOn: cell(row, 'sys_created_on').value,
    }];
  });
}

function parseAttachment(raw: unknown): IncidentAttachment {
  const row = asRecord(raw) ?? {};
  const sizeNum = Number(cell(row, 'size_bytes').value);
  return {
    sysId: cell(row, 'sys_id').value,
    fileName: cell(row, 'file_name').value,
    contentType: cell(row, 'content_type').value || 'application/octet-stream',
    sizeBytes: Number.isFinite(sizeNum) && sizeNum >= 0 ? sizeNum : 0,
    createdBy: cell(row, 'sys_created_by').value,
    createdOn: cell(row, 'sys_created_on').value,
  };
}

/** Lists attachments on an incident via the ServiceNow Attachment API. */
export async function listIncidentAttachments(
  sysId: string,
  deps: ServiceNowClientDeps = {},
): Promise<IncidentAttachment[]> {
  const id = assertSysId(sysId, 'incident');
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `table_name=incident^table_sys_id=${id}^ORDERBYDESCsys_created_on`,
    sysparm_limit: '100',
  });
  const payload = asRecord(await getTable(`${config.instanceUrl}/api/now/attachment?${params}`, config, deps));
  const result = payload?.result;
  return Array.isArray(result) ? result.map(parseAttachment) : [];
}

/** Uploads one file attachment onto a ServiceNow incident. */
export async function uploadIncidentAttachment(
  sysId: string,
  file: { fileName: string; contentType: string; buffer: Buffer },
  deps: ServiceNowClientDeps = {},
): Promise<IncidentAttachment> {
  const id = assertSysId(sysId, 'incident');
  const config = readConfig();
  const params = new URLSearchParams({
    table_name: 'incident',
    table_sys_id: id,
    file_name: file.fileName,
  });
  const response = await requestServiceNow(
    `${config.instanceUrl}/api/now/attachment/file?${params}`,
    config,
    deps,
    {
      method: 'POST',
      headers: { 'Content-Type': file.contentType || 'application/octet-stream' },
      body: new Uint8Array(file.buffer),
    },
  );
  const payload = asRecord(await readJson(response));
  return parseAttachment(payload?.result);
}

/** Downloads one attachment binary from ServiceNow, verifying it belongs to the given incident. */
export async function downloadIncidentAttachment(
  incidentSysId: string,
  attachmentSysId: string,
  deps: ServiceNowClientDeps = {},
): Promise<{ buffer: Buffer; contentType: string; fileName: string } | null> {
  const incId = assertSysId(incidentSysId, 'incident');
  const attId = assertSysId(attachmentSysId, 'attachment');
  const config = readConfig();
  const metaPayload = asRecord(
    await getTable(`${config.instanceUrl}/api/now/attachment/${attId}`, config, deps),
  );
  const meta = asRecord(metaPayload?.result);
  if (!meta) return null;
  if (cell(meta, 'table_name').value !== 'incident' || cell(meta, 'table_sys_id').value !== incId) {
    return null;
  }
  const response = await requestServiceNow(
    `${config.instanceUrl}/api/now/attachment/${attId}/file`,
    config,
    deps,
    { method: 'GET', headers: { Accept: '*/*' } },
  );
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    buffer,
    contentType: cell(meta, 'content_type').value || response.headers.get('content-type') || 'application/octet-stream',
    fileName: cell(meta, 'file_name').value || 'attachment',
  };
}

/** Reads active ServiceNow choice lists for incident fields (state, priority, impact, urgency, category, subcategory, close_code, etc.). */
export async function listIncidentChoices(
  elements: readonly string[],
  deps: ServiceNowClientDeps = {},
): Promise<Record<string, ServiceNowChoiceOption[]>> {
  const out: Record<string, ServiceNowChoiceOption[]> = {};
  for (const el of elements) out[el] = [];
  if (elements.length === 0) return out;
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `nameINincident,task^elementIN${elements.join(',')}^inactive=false^ORDERBYsequence`,
    sysparm_fields: 'name,element,value,label,sequence,dependent_value',
    sysparm_limit: '500',
    sysparm_no_count: 'true',
  });
  const payload = asRecord(await getTable(`${config.instanceUrl}/api/now/table/sys_choice?${params}`, config, deps));
  const result = payload?.result;
  if (!Array.isArray(result)) return out;
  const seen = new Map<string, Set<string>>();
  // Prefer incident-specific choices before task-inherited ones.
  const rows = result
    .map((raw) => asRecord(raw) ?? {})
    .sort((a, b) => (cell(a, 'name').value === 'incident' ? 0 : 1) - (cell(b, 'name').value === 'incident' ? 0 : 1));
  for (const row of rows) {
    const element = cell(row, 'element').value;
    const value = cell(row, 'value').value;
    const label = cell(row, 'label').value || value;
    const dependentValue = cell(row, 'dependent_value').value;
    if (!(element in out) || value === '') continue;
    const dedupeKey = `${value}|${dependentValue}`;
    let set = seen.get(element);
    if (!set) {
      set = new Set();
      seen.set(element, set);
    }
    if (set.has(dedupeKey)) continue;
    set.add(dedupeKey);
    out[element].push({
      value,
      label,
      ...(dependentValue !== '' && { dependentValue }),
    });
  }
  return out;
}

/** Lists active ServiceNow assignment groups sorted by friendly name. */
export async function listActiveAssignmentGroups(
  limit = 200,
  deps: ServiceNowClientDeps = {},
): Promise<AssignmentGroup[]> {
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: 'active=true^ORDERBYname',
    sysparm_fields: 'sys_id,name',
    sysparm_limit: String(limit),
    sysparm_no_count: 'true',
  });
  return assignmentGroups(
    await getTable(`${config.instanceUrl}/api/now/table/sys_user_group?${params}`, config, deps),
  ).filter((g) => g.sysId !== '' && g.name !== '');
}

/** Lists active users belonging to a ServiceNow assignment group. */
export async function listAssignmentGroupMembers(
  groupSysId: string,
  deps: ServiceNowClientDeps = {},
): Promise<ServiceNowUserOption[]> {
  const trimmed = groupSysId.trim();
  if (!GROUP_SYS_ID.test(trimmed)) return [];
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `group=${trimmed}^user.active=true^ORDERBYuser.name`,
    sysparm_fields: 'user.sys_id,user.name,user.email,user.user_name',
    sysparm_limit: '100',
    sysparm_no_count: 'true',
  });
  const payload = asRecord(
    await getTable(`${config.instanceUrl}/api/now/table/sys_user_grmember?${params}`, config, deps),
  );
  const result = payload?.result;
  if (!Array.isArray(result)) return [];
  const seen = new Set<string>();
  const users: ServiceNowUserOption[] = [];
  for (const raw of result) {
    const row = asRecord(raw) ?? {};
    const sysId = cell(row, 'user.sys_id').value;
    const name = cell(row, 'user.name').value;
    if (!sysId || !name || seen.has(sysId)) continue;
    seen.add(sysId);
    users.push({
      sysId,
      name,
      email: cell(row, 'user.email').value,
      userName: cell(row, 'user.user_name').value,
    });
  }
  return users;
}

/** Searches active ServiceNow users for the Assigned To picker. */
export async function searchServiceNowUsers(
  query: string,
  deps: ServiceNowClientDeps = {},
): Promise<ServiceNowUserOption[]> {
  const cleaned = query.trim().replace(/\^/g, '');
  if (cleaned === '') return [];
  const config = readConfig();
  const params = new URLSearchParams({
    sysparm_query: `active=true^nameLIKE${cleaned}^ORuser_nameLIKE${cleaned}^ORemailLIKE${cleaned}^ORDERBYname`,
    sysparm_fields: 'sys_id,name,email,user_name',
    sysparm_limit: '20',
    sysparm_no_count: 'true',
  });
  const payload = asRecord(await getTable(`${config.instanceUrl}/api/now/table/sys_user?${params}`, config, deps));
  const result = payload?.result;
  if (!Array.isArray(result)) return [];
  return result.map((raw) => {
    const row = asRecord(raw) ?? {};
    return {
      sysId: cell(row, 'sys_id').value,
      name: cell(row, 'name').value,
      email: cell(row, 'email').value,
      userName: cell(row, 'user_name').value,
    };
  });
}
