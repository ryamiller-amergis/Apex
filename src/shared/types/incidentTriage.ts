// ── ServiceNow incident triage — shared types ─────────────────────────────────

export const INCIDENT_TRIAGE_VERDICTS = [
  'bug',
  'config',
  'data',
  'infra',
  'not_a_bug',
  'insufficient_evidence',
] as const;
export type IncidentTriageVerdict = (typeof INCIDENT_TRIAGE_VERDICTS)[number];

export const INCIDENT_TRIAGE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type IncidentTriageSeverity = (typeof INCIDENT_TRIAGE_SEVERITIES)[number];

export const INCIDENT_TRIAGE_CONFIDENCES = ['low', 'medium', 'high'] as const;
export type IncidentTriageConfidence = (typeof INCIDENT_TRIAGE_CONFIDENCES)[number];

export type IncidentTriageAnalysisStatus = 'pending' | 'running' | 'completed' | 'failed';

export type IncidentTriageTeamsStatus = 'pending' | 'posted' | 'failed' | 'skipped';

export const INCIDENT_TRIAGE_PERMISSIONS = {
  view: 'incident-triage:view',
  run: 'incident-triage:run',
  manage: 'incident-triage:manage',
} as const;

/** The `incident-triage.json` file the document worker writes. */
export interface IncidentTriageResult {
  summary: string;
  teamsSummary: string;
  verdict: IncidentTriageVerdict;
  area: string;
  severity: IncidentTriageSeverity;
  confidence: IncidentTriageConfidence;
  verification: {
    codeEvidence: string[];
    telemetryEvidence: string[];
  };
  suggestedFix?: string;
  nextAction: string;
}

export interface IncidentTriageCloseTemplate {
  id: string;
  name: string;
  closeCode: string;
  closeNotes: string;
  /** Optional customer-visible comment posted when the template is applied. */
  comment?: string;
}

/** API view of the settings row. It never carries the raw webhook URL. */
export interface IncidentTriageSettings {
  project: string;
  enabled: boolean;
  assignmentGroupIds: string[];
  backfillDays: number;
  watermark: string | null;
  lastSweepAt: string | null;
  lastSweepError: string | null;
  teamsWebhookMasked: string | null;
  closeTemplates: IncidentTriageCloseTemplate[];
  adoProductionIssueAssignee: string | null;
}

export interface IncidentTriageAssignmentGroup {
  sysId: string;
  name: string;
}

/** Settings as the API returns them: the stored group ids resolved to ServiceNow group names. */
export interface IncidentTriageSettingsView extends IncidentTriageSettings {
  assignmentGroups: IncidentTriageAssignmentGroup[];
}

export interface IncidentTriageSettingsUpdate {
  enabled?: boolean;
  assignmentGroupIds?: string[];
  backfillDays?: number;
  /** A new URL replaces the stored one; `null` clears it; omitted leaves it unchanged. */
  teamsWebhookUrl?: string | null;
  closeTemplates?: IncidentTriageCloseTemplate[];
  adoProductionIssueAssignee?: string | null;
}

/** The PUT body: the server resolves group names to sys_ids before it stores them. */
export interface IncidentTriageSettingsRequest extends Omit<IncidentTriageSettingsUpdate, 'assignmentGroupIds'> {
  assignmentGroupNames?: string[];
}

export interface IncidentTriageAnalysis {
  runId: string;
  status: IncidentTriageAnalysisStatus;
  requestedBy: string | null;
  model: string | null;
  verdict: IncidentTriageVerdict | null;
  area: string | null;
  severity: IncidentTriageSeverity | null;
  result: IncidentTriageResult | null;
  failureDetail: string | null;
  teamsStatus: IncidentTriageTeamsStatus;
  requestedAt: string;
  completedAt: string | null;
}

/** One stored incident, with personal data already removed from its text. */
export interface IncidentTriageIncident {
  id: string;
  project: string;
  sysId: string;
  number: string;
  shortDescription: string | null;
  description: string | null;
  closeNotes: string | null;
  state: string | null;
  priority: string | null;
  impact: string | null;
  urgency: string | null;
  category: string | null;
  subcategory: string | null;
  assignmentGroupName: string | null;
  assignedToSysId?: string | null;
  assignedToName?: string | null;
  adoWorkItemId?: number | null;
  adoWorkItemUrl?: string | null;
  openedAt: string | null;
  resolvedAt: string | null;
  sysUpdatedOn: string | null;
  closeCode: string | null;
  serviceNowUrl: string | null;
  latestAnalysis: IncidentTriageAnalysis | null;
}

export const INCIDENT_UNASSIGNED_FILTER = '__unassigned__';

export interface IncidentTriageListResponse {
  incidents: IncidentTriageIncident[];
  assignees?: string[];
}

export interface IncidentTriageDetailResponse {
  incident: IncidentTriageIncident;
  analyses: IncidentTriageAnalysis[];
}

export interface ServiceNowFieldValue {
  value: string;
  displayValue: string;
}

export interface ServiceNowChoiceOption {
  value: string;
  label: string;
  dependentValue?: string;
}

export interface ServiceNowUserOption {
  sysId: string;
  name: string;
  email: string;
  userName: string;
}

export interface IncidentJournalEntry {
  sysId: string;
  element: 'work_notes' | 'comments';
  value: string;
  createdBy: string;
  createdOn: string;
}

export interface IncidentAttachment {
  sysId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  createdBy: string;
  createdOn: string;
}

export interface IncidentLiveDetails {
  sysId: string;
  number: string;
  fields: Record<string, ServiceNowFieldValue>;
  journal: IncidentJournalEntry[];
  attachments: IncidentAttachment[];
  choices: Record<string, ServiceNowChoiceOption[]>;
  assignmentGroups: IncidentTriageAssignmentGroup[];
  groupMembers: ServiceNowUserOption[];
  closeTemplates: IncidentTriageCloseTemplate[];
  adoProductionIssueAssignee: string | null;
}

export interface IncidentUpdateServiceNowRequest {
  fields?: Record<string, string>;
  workNotes?: string;
  comments?: string;
}

export interface IncidentAdoIssueRequest {
  title: string;
  description: string;
  assignedTo?: string;
}

export interface IncidentAdoIssueResponse {
  id: number;
  url: string;
  assignedTo: string | null;
}

export type IncidentAssistantProposalStatus = 'pending' | 'applied' | 'discarded' | 'failed';

/** An Azure DevOps Production Issue Ask AI drafted. Nothing is created until the user confirms it. */
export interface IncidentAssistantAdoIssue {
  title: string;
  description: string;
  assignedTo: string | null;
}

/**
 * A change Ask AI proposed for one incident: a ServiceNow update, or an Azure DevOps Production Issue.
 * Nothing changes in ServiceNow or Azure DevOps until the user confirms it.
 */
export interface IncidentAssistantProposal {
  id: string;
  status: IncidentAssistantProposalStatus;
  fields: Record<string, string>;
  workNote: string | null;
  adoIssue: IncidentAssistantAdoIssue | null;
  adoWorkItem: { id: number; url: string } | null;
  reason: string;
  error: string | null;
  createdAt: string;
}
