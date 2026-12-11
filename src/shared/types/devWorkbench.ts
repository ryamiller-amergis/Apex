export interface AssignedWorkItem {
  id: number;
  title: string;
  workItemType: string;
  state: string;
  assignedTo: string;
  project: string;
  areaPath?: string;
  iterationPath?: string;
  url?: string;
  /** Raw ADO System.Tags value (semicolon-separated). */
  tags?: string;
  /** Azure DevOps parent. Child PBIs, TBIs, and Bugs point at their Feature. */
  parentId?: number | null;
  /**
   * Parent Feature included so assigned children can stack under it.
   * The signed-in user is not assigned to this row.
   */
  groupingOnly?: boolean;
  /** Server-derived Cloud Agent start eligibility. Absent when the flag is off. */
  cloudAgentEligibility?: CloudAgentEligibility;
}

/** One child of a Feature shown in the My Work View Context section. */
export interface MyWorkItemContextChild {
  id: number;
  title: string;
  workItemType: string;
  state: string;
}

/**
 * Read-only Azure DevOps context for a My Work row.
 * Text fields are plain text. `children` is empty unless the item is a Feature.
 */
export interface MyWorkItemContext {
  id: number;
  title: string;
  workItemType: string;
  state: string;
  description: string;
  acceptanceCriteria: string;
  reproSteps: string;
  design: string;
  children: MyWorkItemContextChild[];
}

/**
 * ADO work-item states from which a development session may be started.
 * "Active" is the Bug equivalent of "In Progress". Any other state (e.g.
 * In Pull Request, Ready For Test, In Test, UAT states, Ready For Release)
 * disables Start Development. Done/Closed/Removed are already filtered out
 * of the assigned-work-items list upstream.
 */
export const DEV_START_ALLOWED_STATES: readonly string[] = [
  'New',
  'Approved',
  'Committed',
  'In Progress',
  'Active',
];

/** True when a work item in the given state is eligible for Start Development. */
export function canStartDevelopment(state: string | null | undefined): boolean {
  return !!state && DEV_START_ALLOWED_STATES.includes(state);
}

/**
 * Canonical tag stamped on every Feature that APEX creates in Azure DevOps
 * (both the in-app backlog export and the /to-work-items CLI skill). Its
 * presence signals the Feature carries the APEX-generated design docs an agent
 * needs as reference, and is what gates Start Development for non-admins.
 */
export const APEX_ORIGIN_TAG = 'apex';

/**
 * Projects whose development requirements live in Apex PRDs instead of Azure
 * DevOps work items. My Work renders the in-app PRD → Epic → Feature backlog
 * for these projects and must not query ADO for assigned requirements.
 */
export const APP_NATIVE_REQUIREMENTS_PROJECTS = ['Apex', 'Amego'] as const;

export function isAppNativeRequirementsProject(
  project: string | null | undefined,
): boolean {
  return APP_NATIVE_REQUIREMENTS_PROJECTS.some((candidate) => candidate === project);
}

/** True when the semicolon-separated System.Tags value contains the APEX origin tag. */
export function hasApexOriginTag(tags: string | null | undefined): boolean {
  if (!tags) return false;
  return tags
    .split(';')
    .map((t) => t.trim().toLowerCase())
    .includes(APEX_ORIGIN_TAG);
}

/** Result of a Start Development eligibility check for a single work item. */
export interface DevStartEligibility {
  allowed: boolean;
  /** Human-readable reason a disabled action is unavailable (tooltip copy). */
  reason?: string;
}

/**
 * Decides whether Start Development may be initiated for a work item.
 *
 * Rules:
 * - The item's state must be in {@link DEV_START_ALLOWED_STATES} (always).
 * - Super admins ("platform admins") may start any eligible-state item of any
 *   type, regardless of APEX origin.
 * - Everyone else may only start APEX-generated Features — i.e. work item type
 *   `Feature` carrying the {@link APEX_ORIGIN_TAG} — so the required design docs
 *   are available for reference. PBIs, TBIs, Bugs, and Production Issues must be
 *   started from their parent Feature.
 */
export function evaluateDevStartEligibility(
  item: Pick<AssignedWorkItem, 'workItemType' | 'state' | 'tags'>,
  opts: { isSuperAdmin: boolean },
): DevStartEligibility {
  if (!canStartDevelopment(item.state)) {
    return {
      allowed: false,
      reason: `Start Development is only available for ${DEV_START_ALLOWED_STATES.join(', ')} work items (current state: ${item.state || 'unknown'}).`,
    };
  }

  if (opts.isSuperAdmin) {
    return { allowed: true };
  }

  if (item.workItemType !== 'Feature') {
    return {
      allowed: false,
      reason: 'Start Development is only available on Features. Start PBIs, TBIs, Bugs, and Production Issues from their parent Feature.',
    };
  }

  if (!hasApexOriginTag(item.tags)) {
    return {
      allowed: false,
      reason: 'Start Development is only available on APEX-generated Features, which carry the design docs needed for reference.',
    };
  }

  return { allowed: true };
}

export interface CloudAgentEligibility {
  allowed: boolean;
  reason?: string;
}

/** Host-agnostic PR lifecycle for My Work. */
export type HostAgnosticPrStatus = 'none' | 'open' | 'abandoned' | 'merged';

export interface CloudAgentRunSummary {
  runId: string;
  status: import('./agentRunLifecycle').AgentRunStatus;
  /** Cursor cloud agent id (`bc-…`). Null until the SDK start returns one. */
  cloudAgentId: string | null;
  branchName: string | null;
  createdAt: string;
  prUrl: string | null;
  prStatus: HostAgnosticPrStatus;
  finishedWithoutPr: boolean;
  terminalReason: import('./agentRunLifecycle').AgentRunTerminalReason | null;
  /** Suite-level outcomes the run reported; null when it reported nothing. */
  checkResults: import('./agentRunLifecycle').RunCheckResult[] | null;
  /** Kinds that failed, derived server-side so the client never re-derives it. */
  failingChecks: import('./agentRunLifecycle').RunCheckKind[];
  /** Launch or terminal failure detail when status is failed; null otherwise. */
  lastError: string | null;
}

export type CloudAgentActivityKind = 'assistant' | 'thinking' | 'tool' | 'status' | 'task';

/** User-safe Cloud Agent SDK event streamed into the My Work run drawer. */
export interface CloudAgentActivityEvent {
  /** Stable within one replayed run stream so the client can remove reconnect duplicates. */
  id: string;
  kind: CloudAgentActivityKind;
  title: string;
  detail?: string;
  status?: 'running' | 'completed' | 'failed' | 'cancelled';
}

export type CloudAgentActivityStreamEvent =
  | { type: 'activity'; event: CloudAgentActivityEvent }
  | { type: 'stream_end' }
  | { type: 'stream_error'; error: string };

export interface LeftoverWorkSummary {
  /** Names/labels of unit/e2e/WCAG checks the finished run reported as failing (FEAT-003 data). */
  failingChecks: string[];
  /** True when the run finished without a PR URL at all (BR-004 / FEAT-002 data). */
  missingPr: boolean;
  /** Free-text acceptance criteria the Cloud Agent self-reported as not addressed. Always an array when stored. */
  incompleteAcceptanceCriteria: string[];
}

export function isLeftoverWorkClean(
  summary: LeftoverWorkSummary | null | undefined,
): boolean {
  if (!summary) return true;
  return (
    summary.failingChecks.length === 0
    && !summary.missingPr
    && summary.incompleteAcceptanceCriteria.length === 0
  );
}

export type CloudAgentLaunchIntent = 'start' | 'resume' | 'retry';

export interface CloudAgentSkillChoice {
  name: string;
  path: string;
  description: string;
}

export interface CloudAgentLaunchOptions {
  recommendedSkillPath: string;
  recommendedModel: string;
  reason: string;
  skills: CloudAgentSkillChoice[];
  models: { id: string; displayName: string }[];
  priorSkillPath: string | null;
  priorModel: string | null;
  priorCustomPrompt: string | null;
}

export interface StartCloudAgentRunRequest {
  workItemId: number;
  project: string;
  intent?: CloudAgentLaunchIntent;
  /** Resume only: the earlier run whose cloud agent should continue. Defaults to the session's current run. */
  sourceRunId?: string;
  skillPath?: string;
  model?: string;
  /** Optional instructions added to the cloud agent prompt for this start or retry. */
  customPrompt?: string;
}

export interface GuidedCloudJobOption {
  id: string;
  title: string;
  description: string;
  skillName: string;
  skillPath: string | null;
  /** Site reports open a Bug. Investigations only gather context. */
  opensBug: boolean;
}

export interface GuidedCloudAgentSession {
  sessionId: string;
  jobId: string;
  title: string;
  task: string;
  skillPath: string;
  model: string;
  updatedAt: string;
  bugWorkItemId: number | null;
  bugUrl: string | null;
  run: CloudAgentRunSummary | null;
}

export interface GuidedCloudJobsResponse {
  jobs: GuidedCloudJobOption[];
  skills: CloudAgentSkillChoice[];
  models: { id: string; displayName: string }[];
  recommendedModel: string;
  runs: GuidedCloudAgentSession[];
}

export interface StartGuidedCloudAgentRequest {
  project: string;
  jobId: string;
  task: string;
  intent?: CloudAgentLaunchIntent;
  sessionId?: string;
  skillPath?: string;
  model?: string;
  images?: Array<{ name: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp'; data: string }>;
}

export interface StartCloudAgentRunResponse {
  sessionId: string;
  runId: string;
  bugWorkItemId?: number | null;
  bugUrl?: string | null;
}

export interface BacklogFeatureItem {
  featureId: string;
  featureTitle: string;
  featurePriority: string;
  epicTitle: string;
  prdId: string;
  prdTitle: string;
  dependsOn: string[];
  designDocId?: string;
  designDocStatus?: string;
  itemCount: number;
  pbiCount: number;
  tbiCount: number;
  /**
   * When this feature entered My Work as Ready (PRD reviewed/approved time).
   * Used as the Ready status timestamp until Start Local / Start Development / Mark Complete.
   */
  readyAt?: string | null;
}

export interface ApexBacklogGroup {
  prdId: string;
  prdTitle: string;
  /** When the PRD entered My Work (reviewedAt, else updatedAt). */
  readyAt?: string | null;
  epics: {
    epicTitle: string;
    features: BacklogFeatureItem[];
  }[];
}

export interface StartDevSessionRequest {
  workItemId?: number;
  project: string;
  model?: string;
  prdId?: string;
  featureId?: string;
}

/** One file in a local-dev context pack (path relative to repo root). */
export interface LocalDevContextFile {
  name: string;
  content: string;
}

/**
 * Payload for GET /api/dev-workbench/local-dev-context — in-memory context pack
 * for the client to ZIP and open in Cursor / VS Code (no cloud session created).
 */
export interface LocalDevContextResponse {
  slug: string;
  title: string;
  files: LocalDevContextFile[];
  prompt: string;
}

/** Query params for fetching a local-dev context pack. */
export interface LocalDevContextRequest {
  project: string;
  workItemId?: number;
  prdId?: string;
  featureId?: string;
}

export type DevSessionStatus = 'setting_up' | 'in_progress' | 'conflict' | 'failed' | 'closed' | 'completed';
export type DevSessionSetupPhase =
  | 'dependencies_preparing'
  | 'dependencies_waiting'
  | 'dependencies_ready'
  | 'dependencies_skipped'
  | 'dependencies_failed';

export interface StartDevSessionResponse {
  sessionId: string;
}

export interface DevSessionDetail {
  id: string;
  workItemId: number | null;
  chatThreadId: string | null;
  branchName: string | null;
  status: DevSessionStatus;
  setupError: string | null;
  setupPhase: DevSessionSetupPhase | null;
  setupDetail: string | null;
  setupProgressAt: string | null;
  prUrl: string | null;
  branchPushed: boolean;
  createdAt: string;
  prdId?: string | null;
  featureId?: string | null;
  cloudAgentRun?: CloudAgentRunSummary | null;
  /** Present on current My Work session responses; optional for legacy callers and fixtures. */
  leftoverWork?: LeftoverWorkSummary | null;
}

export interface ConflictedFile {
  path: string;
  content: string;
}

export interface PushSessionResponse {
  ok: boolean;
  /** Set when the merge produced conflicts — push and PR are blocked until resolved. */
  status: 'clean' | 'conflict';
  branch?: string;
  branchPushed?: boolean;
  conflictedFiles?: ConflictedFile[];
}

export interface CreatePrResponse {
  prUrl: string | null;
}

export interface DevDiff {
  diffText: string;
  changedFiles: string[];
  branch: string;
  branchPushed?: boolean;
}

export interface ActiveDevSession {
  id: string;
  workItemId: number | null;
  chatThreadId: string | null;
  branchName: string | null;
  status: DevSessionStatus;
  prUrl: string | null;
  createdAt: string;
  updatedAt?: string | null;
  prdId?: string | null;
  featureId?: string | null;
  cloudAgentRun?: CloudAgentRunSummary | null;
  /** Present on current My Work session responses; optional for legacy callers and fixtures. */
  leftoverWork?: LeftoverWorkSummary | null;
}

/** Normalized PBI/TBI child of a single Apex feature for the context viewer. */
export interface ApexFeatureContextBacklogItem {
  id: string;
  type: string;
  title: string;
  status?: string;
  priority?: string;
  description?: string;
  acceptanceCriteria?: string[];
  definitionOfDone?: string[];
  dependencies?: string[];
}

/** Design document artifacts for one feature (null fields mean empty section, not missing doc). */
export interface ApexFeatureContextDocument {
  id: string;
  title: string;
  status: string;
  designContent: string;
  techSpecContent: string;
  assumptionsContent: string;
}

/** One sanitized prototype history entry. */
export interface ApexFeatureContextPrototypeHistoryEntry {
  version: number;
  html: string;
  feedback?: string;
  createdAt: string;
}

/** Sanitized design prototype for the context viewer. */
export interface ApexFeatureContextPrototype {
  id: string;
  featureName: string;
  status: string;
  mockHtml: string;
  mockVersion: number;
  history: ApexFeatureContextPrototypeHistoryEntry[];
}

/**
 * Lazy-loaded feature reference context for My Work “View Context”.
 * `designDocument` / `prototype` are null when not generated; empty strings/arrays
 * mean the artifact exists but has no content.
 */
export interface ApexFeatureContextResponse {
  prdId: string;
  prdTitle: string;
  prdContent: string;
  epicTitle: string;
  featureId: string;
  featureTitle: string;
  featurePriority: string;
  backlogItems: ApexFeatureContextBacklogItem[];
  designDocument: ApexFeatureContextDocument | null;
  prototype: ApexFeatureContextPrototype | null;
}

/**
 * Identifies the My Work row a chat thread is about. ADO rows use the work item
 * id; app-native rows use the approved PRD id and feature id.
 */
export type MyWorkItemChatRef =
  | { kind: 'ado'; workItemId: number }
  | { kind: 'apex-feature'; prdId: string; featureId: string };

export interface MyWorkItemChatThreadRequest {
  project: string;
  ref: MyWorkItemChatRef;
}

export interface MyWorkItemChatThreadResponse {
  threadId: string;
  /** False when an existing chat for the same row was reused. */
  created: boolean;
  /**
   * `harness` sends through the V2 interactive worker. `legacy` sends through
   * the chat thread route and runs in the web app, as Ask Apex does when
   * `ai-runs-v2-transport` is off.
   */
  transport: 'harness' | 'legacy';
}
