/**
 * Creates an Azure DevOps Production Issue from an Incident Triage record and assigns it to the
 * requested or project-configured person. Persists the created work item id and URL on the incident.
 */
import type { IncidentAdoIssueResponse } from '../../shared/types/incidentTriage';
import type { AzureDevOpsService } from './azureDevOps';
import { getIncidentDetail, getSettings, setIncidentAdoWorkItem } from './incidentTriageStore';

export const MAX_TITLE_LENGTH = 255;
export const MAX_DESCRIPTION_LENGTH = 20_000;

export type IncidentAdoClient = Pick<AzureDevOpsService, 'createProductionIssueWorkItem'>;

export class IncidentAdoInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentAdoInputError';
  }
}

export class IncidentAdoRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IncidentAdoRejectedError';
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function toDescriptionHtml(description: string, incidentNumber: string, serviceNowUrl: string | null): string {
  const body = escapeHtml(description.trim()).replace(/\r?\n/g, '<br/>');
  const link = serviceNowUrl
    ? `<p><strong>ServiceNow Incident:</strong> <a href="${escapeHtml(serviceNowUrl)}">${escapeHtml(incidentNumber)}</a></p>`
    : `<p><strong>ServiceNow Incident:</strong> ${escapeHtml(incidentNumber)}</p>`;
  return `${link}<div>${body}</div>`;
}

const ADO_SEVERITY_BY_PRIORITY_DIGIT: Record<string, string> = {
  '1': '1 - Critical (Business-critical failure; users blocked)',
  '2': '2 - High (Significant impact on operations)',
  '3': '3 - Medium (Moderate impact, limited scope)',
  '4': '4 - Low (Minimal impact, low urgency)',
};

export function severityForPriority(priority: string | null | undefined): string {
  return ADO_SEVERITY_BY_PRIORITY_DIGIT[priority?.trim().charAt(0) ?? ''] ?? ADO_SEVERITY_BY_PRIORITY_DIGIT['3'];
}

function hasNumericHttpStatus(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const record = err as { statusCode?: unknown; status?: unknown };
  return typeof record.statusCode === 'number' || typeof record.status === 'number';
}

export async function createIncidentProductionIssue(
  ado: IncidentAdoClient,
  input: {
    project: string;
    incidentId: string;
    title: string;
    description: string;
    assignedTo?: string;
    reportedBy?: string;
  },
): Promise<IncidentAdoIssueResponse | null> {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (title.length === 0 || title.length > MAX_TITLE_LENGTH) {
    throw new IncidentAdoInputError(`Title must be between 1 and ${MAX_TITLE_LENGTH} characters`);
  }
  const description = typeof input.description === 'string' ? input.description.trim() : '';
  if (description.length === 0 || description.length > MAX_DESCRIPTION_LENGTH) {
    throw new IncidentAdoInputError(`Description must be between 1 and ${MAX_DESCRIPTION_LENGTH} characters`);
  }

  const detail = await getIncidentDetail(input.project, input.incidentId);
  if (!detail) return null;

  const settings = await getSettings(input.project);
  const explicitAssignee = typeof input.assignedTo === 'string' ? input.assignedTo.trim() : '';
  const resolvedAssignee = explicitAssignee || settings?.adoProductionIssueAssignee?.trim() || null;

  let created: { id: number; url: string };
  try {
    created = await ado.createProductionIssueWorkItem({
      title,
      descriptionHtml: toDescriptionHtml(description, detail.incident.number, detail.incident.serviceNowUrl),
      severity: severityForPriority(detail.incident.priority),
      reportedBy: input.reportedBy,
      assignedTo: resolvedAssignee,
    });
  } catch (err) {
    if (hasNumericHttpStatus(err)) {
      throw new IncidentAdoRejectedError(err instanceof Error ? err.message : String(err));
    }
    throw err;
  }

  await setIncidentAdoWorkItem(input.project, input.incidentId, created);
  return { id: created.id, url: created.url, assignedTo: resolvedAssignee };
}
