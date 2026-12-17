import type {
  IncidentAdoIssueRequest,
  IncidentAdoIssueResponse,
  IncidentAssistantProposal,
  IncidentAttachment,
  IncidentJournalEntry,
  IncidentLiveDetails,
  IncidentTriageDetailResponse,
  IncidentTriageListResponse,
  IncidentTriageSettingsRequest,
  IncidentTriageSettingsView,
  IncidentTriageVerdict,
  IncidentUpdateServiceNowRequest,
  ServiceNowUserOption,
} from '../../shared/types/incidentTriage';

export interface IncidentTriageFilters {
  verdict?: IncidentTriageVerdict;
  verdicts?: IncidentTriageVerdict[];
  state?: string;
  states?: string[];
  assignees?: string[];
  q?: string;
}

export interface IncidentTriageSweepResult {
  fetched: number;
  upserted: number;
  newAnalyses: number;
}

export interface IncidentAssistantThreadResponse {
  threadId: string;
  created: boolean;
}

export class IncidentTriageApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'IncidentTriageApiError';
  }
}

const BASE_PATH = '/api/incident-triage';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string };
    throw new IncidentTriageApiError(body.error ?? `Request failed: ${response.status}`, response.status);
  }
  return response.json() as Promise<T>;
}

async function apiFetchForm<T>(url: string, body: FormData): Promise<T> {
  const response = await fetch(url, {
    credentials: 'include',
    method: 'POST',
    body,
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({})) as { error?: string };
    throw new IncidentTriageApiError(payload.error ?? `Request failed: ${response.status}`, response.status);
  }
  return response.json() as Promise<T>;
}

function projectQuery(project: string, filters: IncidentTriageFilters = {}): string {
  const params = new URLSearchParams({ project });
  const verdicts = filters.verdicts?.length ? filters.verdicts : filters.verdict ? [filters.verdict] : [];
  if (verdicts.length > 0) params.set('verdict', verdicts.join(','));
  const states = filters.states?.length ? filters.states : filters.state ? [filters.state] : [];
  if (states.length > 0) params.set('state', states.join(','));
  if (filters.assignees && filters.assignees.length > 0) params.set('assignedTo', filters.assignees.join(','));
  if (filters.q) params.set('q', filters.q);
  return params.toString();
}

export function listIncidents(
  project: string,
  filters: IncidentTriageFilters = {},
): Promise<IncidentTriageListResponse> {
  return apiFetch<IncidentTriageListResponse>(`${BASE_PATH}/incidents?${projectQuery(project, filters)}`);
}

export function getIncident(project: string, id: string): Promise<IncidentTriageDetailResponse> {
  return apiFetch<IncidentTriageDetailResponse>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}?${projectQuery(project)}`,
  );
}

export function openIncidentAssistantThread(
  project: string,
  id: string,
): Promise<IncidentAssistantThreadResponse> {
  return apiFetch<IncidentAssistantThreadResponse>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}/assistant-thread?${projectQuery(project)}`,
    { method: 'POST' },
  );
}

export function listIncidentAssistantProposals(
  project: string,
  threadId: string,
): Promise<{ proposals: IncidentAssistantProposal[] }> {
  return apiFetch<{ proposals: IncidentAssistantProposal[] }>(
    `${BASE_PATH}/assistant-threads/${encodeURIComponent(threadId)}/proposals?${projectQuery(project)}`,
  );
}

export function confirmIncidentAssistantProposal(
  project: string,
  threadId: string,
  proposalId: string,
): Promise<IncidentAssistantProposal> {
  return apiFetch<IncidentAssistantProposal>(
    `${BASE_PATH}/assistant-threads/${encodeURIComponent(threadId)}/proposals/${encodeURIComponent(proposalId)}/confirm?${projectQuery(project)}`,
    { method: 'POST' },
  );
}

export function discardIncidentAssistantProposal(
  project: string,
  threadId: string,
  proposalId: string,
): Promise<IncidentAssistantProposal> {
  return apiFetch<IncidentAssistantProposal>(
    `${BASE_PATH}/assistant-threads/${encodeURIComponent(threadId)}/proposals/${encodeURIComponent(proposalId)}/discard?${projectQuery(project)}`,
    { method: 'POST' },
  );
}

export function runSweep(project: string): Promise<IncidentTriageSweepResult> {
  return apiFetch<IncidentTriageSweepResult>(`${BASE_PATH}/sweep`, {
    method: 'POST',
    body: JSON.stringify({ project }),
  });
}

export function analyzeIncident(project: string, id: string): Promise<{ runId: string }> {
  return apiFetch<{ runId: string }>(`${BASE_PATH}/incidents/${encodeURIComponent(id)}/analyze`, {
    method: 'POST',
    body: JSON.stringify({ project }),
  });
}

export function sendIncidentTriageTestPost(project: string): Promise<{ ok: true }> {
  return apiFetch<{ ok: true }>(`${BASE_PATH}/settings/test-post`, {
    method: 'POST',
    body: JSON.stringify({ project }),
  });
}

export function getSettings(project: string): Promise<IncidentTriageSettingsView> {
  return apiFetch<IncidentTriageSettingsView>(`${BASE_PATH}/settings?${projectQuery(project)}`);
}

export function updateSettings(
  project: string,
  update: IncidentTriageSettingsRequest,
): Promise<IncidentTriageSettingsView> {
  return apiFetch<IncidentTriageSettingsView>(`${BASE_PATH}/settings`, {
    method: 'PUT',
    body: JSON.stringify({ project, ...update }),
  });
}

export function getIncidentLiveServiceNow(project: string, id: string): Promise<IncidentLiveDetails> {
  return apiFetch<IncidentLiveDetails>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}/servicenow?${projectQuery(project)}`,
  );
}

export function patchIncidentServiceNow(
  project: string,
  id: string,
  payload: IncidentUpdateServiceNowRequest,
): Promise<IncidentLiveDetails> {
  return apiFetch<IncidentLiveDetails>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}/servicenow?${projectQuery(project)}`,
    { method: 'PATCH', body: JSON.stringify(payload) },
  );
}

export function postIncidentNote(
  project: string,
  id: string,
  input: { kind: 'work_notes' | 'comments'; text: string; files: File[] },
): Promise<{ journal: IncidentJournalEntry[]; attachments: IncidentAttachment[] }> {
  const form = new FormData();
  form.append('kind', input.kind);
  form.append('text', input.text);
  for (const file of input.files) form.append('files', file);
  return apiFetchForm<{ journal: IncidentJournalEntry[]; attachments: IncidentAttachment[] }>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}/servicenow/notes?${projectQuery(project)}`,
    form,
  );
}

export function uploadIncidentAttachments(
  project: string,
  id: string,
  files: File[],
): Promise<{ attachments: IncidentAttachment[] }> {
  const form = new FormData();
  for (const file of files) form.append('files', file);
  return apiFetchForm<{ attachments: IncidentAttachment[] }>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}/servicenow/attachments?${projectQuery(project)}`,
    form,
  );
}

export function incidentAttachmentUrl(project: string, incidentId: string, attachmentSysId: string): string {
  return `${BASE_PATH}/incidents/${encodeURIComponent(incidentId)}/servicenow/attachments/${encodeURIComponent(attachmentSysId)}?${projectQuery(project)}`;
}

export function searchServiceNowUsers(project: string, q: string): Promise<{ users: ServiceNowUserOption[] }> {
  const params = new URLSearchParams({ project, q });
  return apiFetch<{ users: ServiceNowUserOption[] }>(`${BASE_PATH}/servicenow/users?${params.toString()}`);
}

export function createIncidentAdoIssue(
  project: string,
  id: string,
  payload: IncidentAdoIssueRequest,
): Promise<IncidentAdoIssueResponse> {
  return apiFetch<IncidentAdoIssueResponse>(
    `${BASE_PATH}/incidents/${encodeURIComponent(id)}/ado-issue?${projectQuery(project)}`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}
