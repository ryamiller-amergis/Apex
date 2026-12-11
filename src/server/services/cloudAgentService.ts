/**
 * Cloud Agent deep module. Owns eligibility, one-live-run start/resume,
 * status projection, and cancel. Durable transitions go through
 * agentRunLifecycleService.
 */
import { v4 as uuidv4 } from 'uuid';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { agentRuns, appUsers, devSessions } from '../db/schema';
import { MY_WORK_CLOUD_AGENT_FLAG } from '../../shared/types/featureFlags';
import {
  buildGuidedCloudAgentPrompt,
  guidedSiteIssueBranchName,
  parseSiteIssueReport,
  recommendGuidedJobSkill,
  SITE_ISSUE_BUG_TAGS,
  type SiteIssueImage,
  customPromptForCloudAgentLaunch,
  guidedCloudJobById,
  injectCloudAgentCustomPrompt,
  playbookCloudAgentPrompt,
  recommendImplementationSkill,
  resolveCloudAgentLaunchSelection,
  type CloudAgentLaunchIntent,
} from '../../shared/utils/cloudAgentLaunch';
import { DEFAULT_DEVELOPMENT_MODEL } from '../../shared/utils/developmentKickoff';
import { normalizeRepoRelativePath, skillNameFromPath } from '../../shared/skillPaths';
import * as skillCatalog from './skillCatalogFacade';
import type { ProjectSkillConfig, SkillProvider } from '../../shared/types/projectSettings';
import {
  isAppNativeRequirementsProject,
  type AssignedWorkItem,
  type CloudAgentEligibility,
  type CloudAgentLaunchOptions,
  type CloudAgentRunSummary,
  type CloudAgentSkillChoice,
  type GuidedCloudAgentSession,
  type HostAgnosticPrStatus,
  type StartCloudAgentRunResponse,
} from '../../shared/types/devWorkbench';
import { isAgentRunTerminalStatus } from '../../shared/types/agentRunLifecycle';
import type {
  AgentRunExecutionSnapshot,
  AgentRunStatus,
  AgentRunTerminalReason,
  ExecutionSnapshot,
  RunCheckResult,
} from '../../shared/types/agentRunLifecycle';
import { deriveFailingChecks } from '../../shared/utils/runCheckResults';
import { isFeatureEnabled } from './featureFlagService';
import { getSkillConfig } from './projectSettingsService';
import { getCloudAgentDelivery } from './cloudAgentDeliverySettings';
import { buildLocalDevContext } from './localDevContextService';
import { logMyWorkSession } from './myWorkSessionLogger';
import { trackEvent } from './telemetry';
import {
  captureCloudAgentIdentity,
  enqueue,
  markTerminal,
  requestCancel,
} from './agentRunLifecycleService';
import {
  cancelCursorCloudAgentRun,
  getCloudAgentRun,
  launchCloudAgent,
  readCloudAgentConversation,
  sendFollowUpToCloudAgent,
  steerCursorCloudAgentRun,
  streamCloudAgentRun,
  type CloudAgentCredentialOptions,
  type CloudAgentConversationRun,
  type CursorSteerOutcome,
  type CloudAgentRunObservation,
  type LaunchCloudAgentResult,
} from './cursorCloudAgentClient';
import { recordCloudAgentUsage, type RecordCloudAgentUsageInput } from './cloudAgentUsageService';
import { buildCloudAgentContextMarkdown } from './cloudAgentContextSummary';
import {
  buildRunHandoff,
  formatPreviousRunHandoffForPrompt,
} from './cloudAgentRunHandoff';
import type { CloudAgentActivityEvent } from '../../shared/types/devWorkbench';
import {
  buildWorkItemReferenceText,
  linkWorkItemToPullRequest,
  parsePullRequestNumber,
  transitionWorkItemForPullRequest as applyPullRequestWorkItemState,
} from './workItemPrLinkService';
import { AzureDevOpsService } from './azureDevOps';
import { getPullRequestStatus as getGithubPullRequestStatus } from './skillCatalogGitHub';
import { retryWithBackoff } from '../utils/retry';
import {
  computeLeftoverWorkSummary,
  formatLeftoverWorkForResumePrompt,
  persistLeftoverWork,
  writeLeftoverWorkToAdo,
} from './cloudAgentLeftoverWorkService';
import {
  buildCloudDevelopmentKickoffSection,
  buildSkillBundleSection,
  developmentCliSkillName,
  prefixDevelopmentSkillInvocation,
  resolveDevelopmentSettings,
  type CloudAgentSkillBundle,
} from '../../shared/utils/developmentKickoff';
import { loadCloudAgentSkillBundle } from './cloudAgentSkillBundle';
import {
  alignCloudAgentPullRequest,
  CLOUD_AGENT_PULL_REQUEST_LABEL,
  CloudAgentPullRequestDeferred,
  openCloudAgentPullRequest,
  type OpenCloudAgentPullRequestInput,
} from './cloudAgentPullRequest';
import { prepareCloudAgentKickoff, type CloudAgentKickoffInput } from './cloudAgentKickoff';
import { getStoredAdoTokenForUser } from './adoStoredUserToken';
import { createNotification } from './notificationService';
import {
  buildApexOpensPullRequestInstructions,
  buildPullRequestDescriptionInstructions,
  buildPullRequestTitle,
  cloudAgentBranchName,
  implementationBranchName,
} from './implementationDelivery';
import {
  CLOUD_AGENT_QUEUE_WAIT_MS,
  CLOUD_AGENT_USER_TOKEN_CLAIM_MS,
  resolveCloudAgentRunLimitMs,
} from './cloudAgentQueue';

export const CLOUD_AGENT_PRE_IDENTITY_TTL_MS = 2 * 60_000;

/**
 * Deadline for a claimed run that still has `position` launches ahead of it.
 * Position 0 is the run whose Cursor start is about to begin. Later runs
 * get their own two-minute window so one slow start does not expire them
 * while they are waiting.
 */
export function cloudAgentPreIdentityTimeoutAt(position: number, nowMs = Date.now()): string {
  const place = Number.isInteger(position) && position >= 0 ? position : 0;
  return new Date(nowMs + (place + 1) * CLOUD_AGENT_PRE_IDENTITY_TTL_MS).toISOString();
}
const pendingCloudAgentUserTokens = new Map<string, string>();
let cloudAgentQueuePumpRunning = false;
let cloudAgentReconcileRunning = false;
export const LIVE_CLOUD_AGENT_STATUSES = ['queued', 'dispatched', 'running'] as const;

function cloudAgentInstanceId(): string {
  return process.env.WEBSITE_INSTANCE_ID?.trim() || 'apex-cloud-agent';
}

export class CloudAgentEligibilityError extends Error {
  readonly statusCode = 403;
  constructor(public readonly reason: string) {
    super(reason);
    this.name = 'CloudAgentEligibilityError';
  }
}

export class CloudAgentLaunchError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'CloudAgentLaunchError';
  }
}

export class CloudAgentConflictError extends Error {
  readonly statusCode = 409;
  constructor(message = 'A Cloud Agent run is already in progress on this work item.') {
    super(message);
    this.name = 'CloudAgentConflictError';
  }
}

export interface EvaluateCloudAgentEligibilityInput {
  flagEnabled: boolean;
  project: string;
  skillProvider?: string | null;
  skillRepo?: string | null;
  skillBranch?: string | null;
  hasLiveRun: boolean;
}

/** Work item state, type, and APEX origin do not gate a Cloud Agent start. */
export function evaluateCloudAgentEligibility(
  input: EvaluateCloudAgentEligibilityInput,
): CloudAgentEligibility {
  if (!input.flagEnabled) {
    return { allowed: false, reason: 'Cloud Development is not enabled for this project.' };
  }
  if (isAppNativeRequirementsProject(input.project)) {
    return {
      allowed: false,
      reason: 'Cloud Development is only available on Azure DevOps-configured projects.',
    };
  }
  const missingField = missingSkillField(input);
  if (missingField) {
    return {
      allowed: false,
      reason: `Skill settings are incomplete: ${missingField} is not set.`,
    };
  }
  if (input.hasLiveRun) {
    return {
      allowed: false,
      reason: 'A Cloud Agent run is already in progress on this work item.',
    };
  }
  if (input.skillProvider?.trim() === 'github') {
    return {
      allowed: false,
      reason: 'Cloud Development supports Azure Repos only. GitHub repositories are not supported yet.',
    };
  }
  return { allowed: true };
}

function missingSkillField(input: EvaluateCloudAgentEligibilityInput): string | null {
  if (!input.skillProvider?.trim()) return 'skillProvider';
  if (!input.skillRepo?.trim()) return 'skillRepo';
  if (!input.skillBranch?.trim()) return 'skillBranch';
  return null;
}

function isInteractiveTurnSnapshot(
  snapshot: AgentRunExecutionSnapshot,
): snapshot is Exclude<AgentRunExecutionSnapshot, ExecutionSnapshot> {
  return 'kind' in snapshot && snapshot.kind === 'interactive-turn';
}

/** Cloud-agent runs carry a background snapshot, never an interactive-turn specification. */
function backgroundSnapshot(
  snapshot: AgentRunExecutionSnapshot | null | undefined,
): ExecutionSnapshot | null {
  if (!snapshot || isInteractiveTurnSnapshot(snapshot)) return null;
  return snapshot;
}

function cursorCloudCredentials(
  snapshot: AgentRunExecutionSnapshot | null | undefined,
): CloudAgentCredentialOptions {
  const cursorCredential = backgroundSnapshot(snapshot)?.cloudAgent?.cursorCredential;
  return cursorCredential ? { cursorCredential } : {};
}

/** Older guided runs omit opensPullRequest and do not wait for a pull request. */
function guidedSkipsPullRequest(snapshot: AgentRunExecutionSnapshot | null | undefined): boolean {
  const cloud = backgroundSnapshot(snapshot)?.cloudAgent;
  return cloud?.delivery === 'guided' && cloud.opensPullRequest !== true;
}

function metaBranchName(
  snapshot: AgentRunExecutionSnapshot | null | undefined,
): string | null {
  const branchName = backgroundSnapshot(snapshot)?.cloudAgent?.branchName?.trim();
  return branchName || null;
}

/** How long a finished run waits for Cursor's autoCreatePR url before it completes without one. */
export const CLOUD_AGENT_PULL_REQUEST_WAIT_MS = 10 * 60_000;

/**
 * True while Cursor has finished the run and pushed a branch but its
 * autoCreatePR url has not arrived. Completing on this observation is final:
 * it stores a run with no pull request, skips the work-item link, and writes
 * leftover work saying none was opened, so the poll and the background sweep
 * both wait instead.
 */
function awaitingCloudAgentPullRequest(input: {
  status: AgentRunStatus | null;
  prUrl: string | null;
  noChanges?: boolean;
  branchName?: string | null;
}): boolean {
  return input.status === 'completed'
    && !input.prUrl
    && !input.noChanges
    && Boolean(input.branchName);
}

/**
 * Branch the pull-request wait uses. Cursor's reported name wins. A Playbook run
 * also uses the branch it told the agent to push, so a finished run with no
 * reported name still waits and Apex can open the pull request.
 */
function branchAwaitingPullRequest(
  snapshot: AgentRunExecutionSnapshot | null | undefined,
  observedBranch: string | null | undefined,
  storedBranch?: string | null,
): string | null {
  const reported = observedBranch?.trim() || storedBranch?.trim();
  if (reported) return reported;
  const cloud = backgroundSnapshot(snapshot)?.cloudAgent;
  if (!cloud?.pullRequestAuthorId) return null;
  return cloud.branchName?.trim() || null;
}

/**
 * Starts the wait for Cursor's pull request on the first such observation and
 * reports whether it has run past CLOUD_AGENT_PULL_REQUEST_WAIT_MS. Both
 * callers read the same stored timestamp, so neither can wait forever.
 */
async function cloudAgentPullRequestWaitExpired(run: {
  id: string;
  executionSnapshot: AgentRunExecutionSnapshot | null | undefined;
}): Promise<boolean> {
  const pendingSince = backgroundSnapshot(run.executionSnapshot)?.cloudAgent?.pullRequestPendingSince;
  const startedMs = pendingSince ? Date.parse(pendingSince) : Number.NaN;
  if (Number.isNaN(startedMs)) {
    const nowIso = new Date().toISOString();
    await db
      .update(agentRuns)
      .set({
        executionSnapshot: sql`jsonb_set(${agentRuns.executionSnapshot}, '{cloudAgent,pullRequestPendingSince}', to_jsonb(${nowIso}::text), true)`,
        updatedAt: nowIso,
      })
      .where(eq(agentRuns.id, run.id));
    return false;
  }
  return Date.now() - startedMs >= CLOUD_AGENT_PULL_REQUEST_WAIT_MS;
}

function isUniqueViolation(err: unknown): boolean {
  return Boolean(
    err
    && typeof err === 'object'
    && 'code' in err
    && (err as { code?: string }).code === '23505',
  );
}

function toRunSummary(
  run: {
    id: string;
    status: string;
    terminalReason: AgentRunTerminalReason | null;
    checkResults: RunCheckResult[] | null;
    lastError?: string | null;
    cloudAgentIdentity?: string | null;
    cloudBranchName?: string | null;
    /** Branch the launch named. My Work runs record it here, not in cloudBranchName. */
    executionSnapshot?: AgentRunExecutionSnapshot | null;
    createdAt?: string;
  },
  prUrl: string | null,
  prStatus: HostAgnosticPrStatus,
  expectsPullRequest = true,
): CloudAgentRunSummary {
  const status = run.status as AgentRunStatus;
  return {
    runId: run.id,
    status,
    cloudAgentId: run.cloudAgentIdentity ?? null,
    branchName: run.cloudBranchName ?? metaBranchName(run.executionSnapshot) ?? null,
    createdAt: run.createdAt ?? new Date(0).toISOString(),
    prUrl,
    prStatus,
    finishedWithoutPr: expectsPullRequest && status === 'completed' && !prUrl,
    terminalReason: run.terminalReason,
    checkResults: run.checkResults,
    failingChecks: deriveFailingChecks(run.checkResults),
    lastError: status === 'failed' ? (run.lastError ?? null) : null,
  };
}

/**
 * The pull request for this run, from Cursor's own git metadata or Azure DevOps.
 *
 * The agent is told to open the pull request as its last action, so an open
 * pull request on the run's branch means the work arrived. Waiting for Cursor to
 * also report the run finished left steps sitting on a pull request that already
 * existed, sometimes for a long time.
 */
async function pullRequestForRun(
  observed: { prUrl: string | null; agentFinished?: boolean; branchName?: string | null },
  input: {
    project: string;
    repo: string | null;
    workItemId: number | null;
    sourceBranch: string | null;
  },
  deps: CloudAgentServiceDeps,
): Promise<string | null> {
  if (observed.prUrl) return observed.prUrl;
  if (!input.repo || !input.workItemId) return null;
  try {
    return await deps.findWorkItemPullRequest({
      project: input.project,
      repo: input.repo,
      workItemId: input.workItemId,
      sourceBranch: input.sourceBranch,
    });
  } catch (err) {
    console.warn(
      '[cloud-agent] could not look up the pull request for a run',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

/**
 * Names the notice when the saved Azure DevOps token cannot open the pull
 * request. My Work runs set delivery. Playbook runs leave it unset.
 */
function pullRequestAuthorFallbackNotice(
  delivery: NonNullable<ExecutionSnapshot['cloudAgent']>['delivery'],
): { title: string; body: string; link: string } {
  const feature = delivery === 'implementation' || delivery === 'guided' ? 'My Work' : 'Playbook';
  return {
    title: `Sign in to Apex to own your ${feature} pull requests`,
    body: `A ${feature} pull request was opened by the Apex service account because your Azure DevOps sign-in has expired. Open Apex to renew it.`,
    link: feature === 'My Work' ? '/my-work' : '/playbooks',
  };
}

/**
 * Azure DevOps runs turn Cursor's autoCreatePR off. Once the agent has pushed
 * its branch, Apex opens the pull request with that user's saved Azure DevOps
 * token so they are its creator. When that token is missing or no longer
 * redeems, the service account opens it and the user is told to sign in again.
 * The run is not failed.
 */
async function openPullRequestAsPlaybookAuthor(
  run: { id: string; projectId: string; executionSnapshot: AgentRunExecutionSnapshot | null | undefined },
  observed: { resultText?: string | null; summary?: string | null; branchName?: string | null; noChanges?: boolean },
  deps: CloudAgentServiceDeps,
): Promise<string | null> {
  const snapshot = backgroundSnapshot(run.executionSnapshot);
  const cloud = snapshot?.cloudAgent;
  const authorId = cloud?.pullRequestAuthorId;
  const sourceBranch = observed.branchName?.trim() || cloud?.branchName?.trim() || null;
  if (!authorId) return null;
  if (!sourceBranch || !cloud?.workItemId || !snapshot?.repository || snapshot.provider === 'github') {
    console.warn('[cloud-agent] Playbook pull request was not opened', JSON.stringify({
      runId: run.id,
      noChanges: Boolean(observed.noChanges),
      sourceBranch,
      workItemId: cloud?.workItemId ?? null,
      repository: snapshot?.repository ?? null,
      provider: snapshot?.provider ?? null,
    }));
    return null;
  }

  const delivery = await deliveryForProject(run.projectId);
  const targetBranch = delivery.targetBranch || cloud.baseBranch;
  if (observed.noChanges) {
    // Cursor reports the branches it pushed itself. An agent that pushes its own branch to the
    // remote leaves that list empty, so Azure DevOps decides whether the branch holds new work.
    const ahead = await (deps.getBranchAheadCount ?? defaultBranchAheadCount)({
      project: run.projectId,
      repo: snapshot.repository,
      branch: sourceBranch,
      targetBranch,
    }).catch((err: unknown) => {
      console.warn('[cloud-agent] could not check the Playbook branch for commits', JSON.stringify({
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      }));
      return null;
    });
    if (!ahead) {
      console.warn('[cloud-agent] Playbook pull request was not opened', JSON.stringify({
        runId: run.id,
        noChanges: true,
        sourceBranch,
        branchAheadCount: ahead,
        workItemId: cloud.workItemId,
        repository: snapshot.repository,
        provider: snapshot.provider ?? null,
      }));
      return null;
    }
    console.warn('[cloud-agent] Cursor reported no branch, but the Playbook branch has commits; opening the pull request', JSON.stringify({
      runId: run.id,
      sourceBranch,
      aheadCount: ahead,
    }));
  }
  const adoUserToken = await (deps.getStoredAdoTokenForUser ?? getStoredAdoTokenForUser)(authorId);
  if (!adoUserToken) {
    console.warn('[cloud-agent] pull request author token did not redeem; the service account opens the pull request', JSON.stringify({
      runId: run.id,
      authorId,
    }));
    await createNotification(authorId, {
      type: 'system',
      ...pullRequestAuthorFallbackNotice(cloud.delivery),
    }, { dedupeKey: `pr-author-fallback:${run.id}` }).catch(() => undefined);
  }
  try {
    const openedPrUrl = await deps.openCloudAgentPullRequest({
      project: run.projectId,
      repo: snapshot.repository,
      targetBranch,
      sourceBranch,
      titleBranch: cloud.branchName ?? sourceBranch,
      workItemId: cloud.workItemId,
      workItemTitle: cloud.workItemTitle ?? null,
      workItemType: cloud.workItemType ?? null,
      summary: observed.resultText ?? observed.summary ?? null,
      adoUserToken,
      allowServiceAccount: true,
      requiredReviewers: delivery.requiredReviewers,
    });
    return openedPrUrl;
  } catch (err) {
    // Returning null lets the pull-request wait run out instead of retrying forever.
    console.warn('[cloud-agent] could not open the Playbook pull request', JSON.stringify({
      runId: run.id,
      error: err instanceof Error ? err.message : String(err),
    }));
    return null;
  }
}

async function deliveryForProject(project: string): Promise<{
  targetBranch: string | null;
  requiredReviewers: string[];
}> {
  try {
    const config = await getSkillConfig(project);
    if (!config?.id) return { targetBranch: null, requiredReviewers: [] };
    return await getCloudAgentDelivery(config.id);
  } catch (err) {
    console.warn(
      '[cloud-agent] could not read pull request settings',
      err instanceof Error ? err.message : String(err),
    );
    return { targetBranch: null, requiredReviewers: [] };
  }
}

function mapObservedStatus(status: string): AgentRunStatus | null {
  const normalized = status.toLowerCase();
  if (normalized === 'creating') return 'dispatched';
  if (normalized === 'running') return 'running';
  if (normalized === 'finished' || normalized === 'completed') return 'completed';
  if (normalized === 'error' || normalized === 'failed') return 'failed';
  if (normalized === 'cancelled' || normalized === 'canceled') return 'cancelled';
  return null;
}

type CloudTerminalStatus = Extract<AgentRunStatus, 'completed' | 'failed' | 'cancelled'>;

function deliveryStatus(snapshot: ExecutionSnapshot | null, observed: CloudAgentRunObservation, prUrl: string | null) {
  // A GitHub App PR can exist while the agent is still running tests or reviewing its diff.
  if (prUrl && snapshot?.cloudAgent?.delivery !== 'github-issue') return 'completed';
  return mapObservedStatus(observed.status);
}

/** Issue delivery only succeeds when Cursor reports a PR in the repository we sent it. */
function terminalCloudDelivery(
  snapshot: ExecutionSnapshot | null,
  status: CloudTerminalStatus,
  prUrl: string | null,
  observed: CloudAgentRunObservation,
): { status: CloudTerminalStatus; prUrl: string | null; detail?: string; branchName?: string } {
  const result = { status, prUrl, detail: status === 'failed' ? observed.resultText ?? undefined : undefined };
  if (snapshot?.cloudAgent?.delivery !== 'github-issue') return result;
  const branchName = observed.branchName ?? undefined;
  if (status === 'completed') {
    const repository = /^https:\/\/github\.com\/([^/?#]+\/[^/?#]+)\/pull\/[1-9]\d*\/?$/i.exec(prUrl ?? '')?.[1];
    if (!repository || repository.toLowerCase() !== snapshot.repository?.toLowerCase()) {
      return { status: 'failed', prUrl: null, branchName, detail: `Cursor did not report a pull request in ${snapshot.repository}.` };
    }
  }
  return { ...result, branchName };
}

export interface CloudAgentServiceDeps {
  isFeatureEnabled: typeof isFeatureEnabled;
  getSkillConfig: typeof getSkillConfig;
  launchCloudAgent: typeof launchCloudAgent;
  /** Optional so existing test fixtures stay valid. Defaults to the SDK call. */
  sendFollowUpToCloudAgent?: typeof sendFollowUpToCloudAgent;
  getCloudAgentRun: typeof getCloudAgentRun;
  streamCloudAgentRun: typeof streamCloudAgentRun;
  cancelCursorCloudAgentRun: typeof cancelCursorCloudAgentRun;
  /** Optional so existing test fixtures stay valid. Defaults to the SDK call. */
  steerCursorCloudAgentRun?: typeof steerCursorCloudAgentRun;
  linkWorkItemToPullRequest: typeof linkWorkItemToPullRequest;
  /**
   * Feature stays In Progress. Children still New, Approved, Committed, or
   * In Progress move to In Pull Request. A leaf work item moves itself.
   */
  transitionWorkItemForPullRequest: (project: string, workItemId: number) => Promise<void>;
  addAdoWorkItemHyperlink: (
    project: string,
    workItemId: number,
    prUrl: string,
    comment: string,
  ) => Promise<void>;
  prepareCloudAgentKickoff: (input: CloudAgentKickoffInput) => Promise<void>;
  alignCloudAgentPullRequest: typeof alignCloudAgentPullRequest;
  getAdoPullRequestStatus: (
    repo: string,
    project: string,
    pullRequestId: number,
  ) => Promise<'open' | 'abandoned' | 'merged'>;
  getGithubPullRequestStatus: typeof getGithubPullRequestStatus;
  retryWithBackoff: typeof retryWithBackoff;
  buildPrompt: (input: {
    project: string;
    workItemId: number;
    workItemTitle?: string;
    workItemType?: string;
    branchName?: string;
    skillPath?: string;
    model?: string;
    targetBranch?: string | null;
    createdByName?: string | null;
    createdByEmail?: string | null;
  }) => Promise<string>;
  persistLeftoverWork: typeof persistLeftoverWork;
  writeLeftoverWorkToAdo: typeof writeLeftoverWorkToAdo;
  openCloudAgentPullRequest: (input: OpenCloudAgentPullRequestInput) => Promise<string>;
  /** Active pull request already opened for this work item, when Cursor has not reported one. */
  findWorkItemPullRequest: (input: {
    project: string;
    repo: string;
    workItemId: number;
    sourceBranch?: string | null;
  }) => Promise<string | null>;
  /** Playbook pull requests: the author's Azure DevOps token from their saved refresh token. */
  getStoredAdoTokenForUser?: (userId: string) => Promise<string | null>;
  /** Commits the branch holds that the target lacks, or null when the branch is not on the remote. */
  getBranchAheadCount?: (input: {
    project: string;
    repo: string;
    branch: string;
    targetBranch: string;
  }) => Promise<number | null>;
}

function defaultBranchAheadCount(input: {
  project: string;
  repo: string;
  branch: string;
  targetBranch: string;
}): Promise<number | null> {
  return new AzureDevOpsService(input.project).getBranchAheadCount(input);
}

const defaultDeps: CloudAgentServiceDeps = {
  isFeatureEnabled,
  getSkillConfig,
  launchCloudAgent,
  sendFollowUpToCloudAgent,
  getCloudAgentRun,
  streamCloudAgentRun,
  cancelCursorCloudAgentRun,
  steerCursorCloudAgentRun,
  linkWorkItemToPullRequest,
  transitionWorkItemForPullRequest: async (project, workItemId) => {
    await applyPullRequestWorkItemState(new AzureDevOpsService(project), workItemId);
  },
  addAdoWorkItemHyperlink: async (project, workItemId, prUrl, comment) => {
    await new AzureDevOpsService(project).addWorkItemHyperlink(workItemId, prUrl, comment);
  },
  prepareCloudAgentKickoff,
  alignCloudAgentPullRequest,
  getAdoPullRequestStatus: async (repo, project, pullRequestId) =>
    new AzureDevOpsService(project).getPullRequestStatus(repo, project, pullRequestId),
  getGithubPullRequestStatus,
  retryWithBackoff,
  buildPrompt: buildCloudAgentPrompt,
  persistLeftoverWork,
  writeLeftoverWorkToAdo,
  openCloudAgentPullRequest,
  findWorkItemPullRequest: async (input) => new AzureDevOpsService(input.project).findPullRequestUrlForWorkItem(input),
  getStoredAdoTokenForUser,
};

export async function buildCloudAgentPrompt(input: {
  project: string;
  workItemId: number;
  workItemTitle?: string;
  workItemType?: string;
  branchName?: string;
  skillPath?: string;
  model?: string;
  /** Branch the work is cut from and the pull request merges into. */
  targetBranch?: string | null;
  createdByName?: string | null;
  createdByEmail?: string | null;
  /** The agent pushes the branch and Apex opens the pull request. */
  apexOpensPullRequest?: boolean;
}): Promise<string> {
  const [pack, skillConfig] = await Promise.all([
    buildLocalDevContext({
      project: input.project,
      workItemId: input.workItemId,
    }),
    getSkillConfig(input.project).catch(() => null),
  ]);
  const configured = resolveDevelopmentSettings(skillConfig);
  const chosenSkillPath = input.skillPath?.trim();
  const development = chosenSkillPath
    ? {
        skillPath: chosenSkillPath,
        skillName: skillNameFromPath(chosenSkillPath),
        model: input.model?.trim() || configured.model,
        configuredSkillPath: chosenSkillPath,
        configuredModel: input.model?.trim() || null,
      }
    : configured;
  const skillBundle = await loadSkillBundleForLaunch({
    project: input.project,
    skillPath: development.skillPath,
    skillConfig,
    // A skill picked at launch (chosenSkillPath) or set on the project must load.
    // Only the unconfigured default may be absent from the skill repository.
    required: Boolean(chosenSkillPath || configured.configuredSkillPath),
  });
  const workItemTitle = input.workItemTitle?.trim() || `wi-${input.workItemId}`;
  const branchName = input.branchName?.trim()
    || (input.workItemType?.trim()
      ? cloudAgentBranchName(input.workItemId, workItemTitle, input.workItemType)
      : implementationBranchName(input.workItemId, workItemTitle));
  const pullRequestTitle = buildPullRequestTitle({
    branchName,
    workItemId: input.workItemId,
    workItemTitle: input.workItemTitle?.trim() || null,
    workItemType: input.workItemType,
  });
  const targetBranch = input.targetBranch?.trim();
  const creator = input.createdByName?.trim();
  const files = pack.files
    .map((file) => `### ${file.name}\n\n${file.content}`)
    .join('\n\n');
  const descriptionInstructions = input.apexOpensPullRequest
    ? buildApexOpensPullRequestInstructions({ workItemId: input.workItemId })
    : buildPullRequestDescriptionInstructions({
        workItemId: input.workItemId,
        pullRequestTitle,
        pullRequestLabel: CLOUD_AGENT_PULL_REQUEST_LABEL,
      });
  const body = [
    `Implement this Azure DevOps work item in the project's configured repository.`,
    `Work item id: ${input.workItemId}.`,
    buildCloudDevelopmentKickoffSection(development, { skillInlined: Boolean(skillBundle) }),
    targetBranch && !input.apexOpensPullRequest
      ? `Create branch \`${branchName}\` from \`${targetBranch}\`. Open the pull request into \`${targetBranch}\` and no other branch.`
      : targetBranch
        ? `Create branch \`${branchName}\` from \`${targetBranch}\`.`
        : `Work on branch \`${branchName}\` and no other branch.`,
    creator
      ? `Make the git author and committer ${creator}${input.createdByEmail?.trim() ? ` <${input.createdByEmail.trim()}>` : ''}, ${input.apexOpensPullRequest ? 'the pull request author' : 'the person who created this work item'}.`
      : '',
    descriptionInstructions
      ?? `Open a pull request titled \`${pullRequestTitle}\`. Write ${buildWorkItemReferenceText(input.workItemId)} in the description. Add the pull request label \`${CLOUD_AGENT_PULL_REQUEST_LABEL}\`.`,
    `Do not change Azure DevOps work item state, due date, or due date reason.`,
    `Do not move this work item or its backlog items to In Pull Request.`,
    files,
    skillBundle ? buildSkillBundleSection(skillBundle) : '',
  ].filter((part) => part.trim()).join('\n\n');
  // The skill text is in the prompt, so a `/skill-name` invocation would look for a file the clone may not have.
  return skillBundle ? body : prefixDevelopmentSkillInvocation(body, development);
}

/**
 * Reads the chosen skill from the skill repository for the prompt.
 * `required` is true when a person or the project picked this skill: if it cannot be read,
 * the launch stops with the reason instead of starting an agent that cannot find it.
 * An unconfigured default may be absent, so a failed read there returns null.
 */
async function loadSkillBundleForLaunch(input: {
  project: string;
  skillPath: string;
  skillConfig: ProjectSkillConfig | null;
  required: boolean;
}): Promise<CloudAgentSkillBundle | null> {
  try {
    return await loadCloudAgentSkillBundle({
      project: input.project,
      skillPath: input.skillPath,
      skillConfig: input.skillConfig,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (!input.required) {
      console.warn('[cloud-agent] default skill not loaded', reason);
      return null;
    }
    const config = input.skillConfig;
    throw new CloudAgentLaunchError(
      `The skill ${input.skillPath} could not be read from ${config?.skillRepo ?? 'the skill repository'}`
      + `${config?.skillBranch ? ` (${config.skillBranch})` : ''}: ${reason}. `
      + 'Choose another skill, or add this one to that branch.',
    );
  }
}

export async function attachCloudAgentEligibility(
  items: AssignedWorkItem[],
  opts: { userId: string; project: string },
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<AssignedWorkItem[]> {
  const flagEnabled = await deps.isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, {
    userId: opts.userId,
    project: opts.project,
  });
  if (!flagEnabled) {
    return items.map((item) => ({
      ...item,
      cloudAgentEligibility: {
        allowed: false,
        reason: 'Cloud Development is not enabled for this project.',
      },
    }));
  }

  const skillConfig = await deps.getSkillConfig(opts.project);
  const liveByWorkItem = await loadLiveRunWorkItemIds(opts.userId, opts.project);

  return items.map((item) => ({
    ...item,
    cloudAgentEligibility: evaluateCloudAgentEligibility({
      flagEnabled: true,
      project: opts.project,
      skillProvider: skillConfig?.skillProvider,
      skillRepo: skillConfig?.skillRepo,
      skillBranch: skillConfig?.skillBranch,
      hasLiveRun: liveByWorkItem.has(item.id),
    }),
  }));
}

async function loadLiveRunWorkItemIds(userId: string, project: string): Promise<Set<number>> {
  const sessions = await db
    .select({
      workItemId: devSessions.workItemId,
      currentRunId: devSessions.currentRunId,
    })
    .from(devSessions)
    .where(and(eq(devSessions.authorId, userId), eq(devSessions.project, project)));

  const runIds = sessions
    .map((row) => row.currentRunId)
    .filter((id): id is string => Boolean(id));
  if (runIds.length === 0) return new Set();

  const liveRuns = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(
      inArray(agentRuns.id, runIds),
      eq(agentRuns.workflowClass, 'implementation'),
      inArray(agentRuns.status, [...LIVE_CLOUD_AGENT_STATUSES]),
    ));
  const liveIds = new Set(liveRuns.map((row) => row.id));
  const workItemIds = new Set<number>();
  for (const session of sessions) {
    if (session.workItemId && session.currentRunId && liveIds.has(session.currentRunId)) {
      workItemIds.add(session.workItemId);
    }
  }
  return workItemIds;
}

export interface StartCloudAgentRunInput {
  userId: string;
  project: string;
  workItemId: number;
  /** Optional per-run override; otherwise use the project's development model. */
  model?: string;
  workItemTitle?: string;
  initiatorName?: string;
  initiatorEmail?: string;
  adoUserToken?: string | null;
  /** Passed by the Playbook step. Cloud Agent start does not use the Start Development type gate. */
  isSuperAdmin?: boolean;
  /** Passed by the Playbook step. Apex opens the pull request as this user instead of Cursor. */
  pullRequestAuthorId?: string;
  item: Pick<AssignedWorkItem, 'workItemType' | 'state' | 'tags'>;
  /** Set by the route when cloud-agent-guided-launch is on. */
  launchChooser?: boolean;
  intent?: CloudAgentLaunchIntent;
  /** Resume only: the run whose cloud agent should continue. Defaults to the session's current run. */
  sourceRunId?: string;
  skillPath?: string;
  /** Text from the start dialog. Resume ignores this and reuses the saved prompt. */
  customPrompt?: unknown;
  /** A Playbook step's instructions. Used instead of `customPrompt`, with a higher length limit. */
  playbookPrompt?: string;
  availableSkills?: CloudAgentSkillChoice[];
  allowedModelIds?: string[];
}

export type WorkItemContinuation =
  | { ok: true; cloudAgentId: string; branchName: string }
  | { ok: false; reason: string };

/**
 * Decides whether a resume can send a follow-up to the cloud agent of an
 * earlier run on the same work item. The agent keeps its chat and branch, so
 * the continuation does not rebuild the context. A different skill or model
 * needs a new agent, and so does a run with no agent or no branch.
 */
export function warmContinuationForWorkItem(input: {
  source: { cloudAgentIdentity: string | null; executionSnapshot: AgentRunExecutionSnapshot | null };
  skillPath: string;
  model: string;
}): WorkItemContinuation {
  const cloudAgentId = input.source.cloudAgentIdentity?.trim();
  if (!cloudAgentId) return { ok: false, reason: 'the run has no cloud agent' };
  const snapshot = backgroundSnapshot(input.source.executionSnapshot);
  if (!snapshot) return { ok: false, reason: 'the run has no saved launch settings' };
  if (snapshot.skillPath !== input.skillPath || snapshot.model !== input.model) {
    return { ok: false, reason: 'the skill or model changed' };
  }
  const branchName = snapshot.cloudAgent?.branchName?.trim();
  if (!branchName) return { ok: false, reason: 'the run has no branch' };
  return { ok: true, cloudAgentId, branchName };
}

function buildWorkItemFollowUpPrompt(input: {
  workItemId: number;
  workItemTitle: string;
  branchName: string;
  leftoverWork: string;
  customPrompt: string | null;
}): string {
  const base = buildCloudAgentFollowUpPrompt({
    task: `Work item ${input.workItemId}: ${input.workItemTitle}`,
    branchName: input.branchName,
  });
  const withLeftover = input.leftoverWork ? `${base}\n\n${input.leftoverWork}` : base;
  return injectCloudAgentCustomPrompt(withLeftover, input.customPrompt);
}

export async function startCloudAgentRun(
  input: StartCloudAgentRunInput,
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<StartCloudAgentRunResponse> {
  const flagEnabled = await deps.isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, {
    userId: input.userId,
    project: input.project,
  });
  const skillConfig = await deps.getSkillConfig(input.project);
  const liveByWorkItem = await loadLiveRunWorkItemIds(input.userId, input.project);
  const eligibility = evaluateCloudAgentEligibility({
    flagEnabled,
    project: input.project,
    skillProvider: skillConfig?.skillProvider,
    skillRepo: skillConfig?.skillRepo,
    skillBranch: skillConfig?.skillBranch,
    hasLiveRun: liveByWorkItem.has(input.workItemId),
  });
  if (!eligibility.allowed) {
    if (liveByWorkItem.has(input.workItemId)) {
      throw new CloudAgentConflictError(eligibility.reason);
    }
    throw new CloudAgentEligibilityError(eligibility.reason ?? 'Cloud Development is not available.');
  }
  if (!skillConfig) {
    throw new CloudAgentEligibilityError('Skill settings are incomplete: skillRepo is not set.');
  }

  const customPrompt = await resolveCloudAgentCustomPrompt(input);
  const launchSettings = input.launchChooser
    ? await resolveChooserLaunch(input, skillConfig)
    : null;

  try {
    await deps.prepareCloudAgentKickoff({
      project: input.project,
      workItemId: input.workItemId,
      workItemType: input.item.workItemType,
      state: input.item.state,
      ...(launchSettings ? { tagAiCode: true } : {}),
    });
  } catch (err) {
    console.warn(
      '[cloud-agent] kickoff work-item update failed (non-fatal):',
      err instanceof Error ? err.message : String(err),
    );
  }

  const started = await persistQueuedRun(input, skillConfig, deps, launchSettings, customPrompt);
  if (input.adoUserToken) pendingCloudAgentUserTokens.set(started.runId, input.adoUserToken);
  if (await claimCloudAgentRun(started.runId)) {
    try {
      await launchClaimedCloudAgentRun(started.runId, deps);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Cloud Agent launch failed';
      console.error('[cloud-agent] launch failed after claim', JSON.stringify({
        runId: started.runId,
        error: detail,
      }));
      try {
        await markTerminal(started.runId, { status: 'failed', detail });
      } catch (markErr) {
        console.error('[cloud-agent] could not record launch failure', JSON.stringify({
          runId: started.runId,
          error: markErr instanceof Error ? markErr.message : String(markErr),
        }));
      }
    }
  }
  trackEvent('cloud_agent_run.started', {
    project: input.project,
    sessionId: started.sessionId,
    runId: started.runId,
  });
  logMyWorkSession('cloud_agent.started', {
    sessionId: started.sessionId,
    project: input.project,
    workItemId: input.workItemId,
    status: 'launched',
  });
  return { sessionId: started.sessionId, runId: started.runId };
}

export async function loadCloudAgentSkillChoices(project: string): Promise<CloudAgentSkillChoice[]> {
  const skillConfig = await getSkillConfig(project).catch(() => null);
  if (!skillConfig?.skillRepo?.trim() || !skillConfig.skillProvider) return [];
  try {
    const skills = await skillCatalog.listSkills(
      project,
      skillConfig.skillRepo,
      skillConfig.skillBranch ?? undefined,
      skillConfig.skillProvider,
    );
    return skills.map((skill) => ({
      name: skill.name,
      path: skill.path,
      description: skill.description ?? '',
    }));
  } catch (err) {
    console.warn(
      '[cloud-agent] skill list failed',
      err instanceof Error ? err.message : String(err),
    );
    return [];
  }
}

export async function getImplementationLaunchOptions(input: {
  userId: string;
  project: string;
  workItemId: number;
  workItemType: string;
  skills: CloudAgentSkillChoice[];
  models: { id: string; displayName: string }[];
}): Promise<CloudAgentLaunchOptions> {
  const skillConfig = await getSkillConfig(input.project).catch(() => null);
  const recommendation = recommendImplementationSkill({
    workItemType: input.workItemType,
    skills: input.skills,
    configuredSkillPath: skillConfig?.developmentSkillPath,
  });
  const prior = await loadPriorCloudAgentSettings({
    userId: input.userId,
    project: input.project,
    workItemId: input.workItemId,
  });
  return {
    recommendedSkillPath: recommendation.skillPath,
    recommendedModel: skillConfig?.developmentModel?.trim() || DEFAULT_DEVELOPMENT_MODEL,
    reason: recommendation.reason,
    skills: input.skills,
    models: input.models,
    priorSkillPath: prior?.skillPath ?? null,
    priorModel: prior?.model ?? null,
    priorCustomPrompt: prior?.customPrompt ?? null,
  };
}

export async function listGuidedCloudAgentRuns(
  userId: string,
  project: string,
): Promise<GuidedCloudAgentSession[]> {
  const sessions = await db
    .select()
    .from(devSessions)
    .where(and(
      eq(devSessions.authorId, userId),
      eq(devSessions.project, project),
      isNull(devSessions.workItemId),
    ))
    .orderBy(desc(devSessions.updatedAt))
    .limit(50);

  const runIds = sessions.flatMap((session) => session.currentRunId ? [session.currentRunId] : []);
  const runRows = runIds.length === 0
    ? []
    : await db.select().from(agentRuns).where(inArray(agentRuns.id, runIds));
  const runsById = new Map(runRows.map((run) => [run.id, run]));
  const guided = sessions.flatMap((session) => {
    if (!session.currentRunId) return [];
    const run = runsById.get(session.currentRunId);
    const snapshot = backgroundSnapshot(run?.executionSnapshot);
    if (!run || snapshot?.cloudAgent?.delivery !== 'guided') return [];
    return [{ session, run, snapshot }];
  });

  const summaries = await mapWithConcurrency(guided, 4, async (row) => {
    if (isAgentRunTerminalStatus(row.run.status)) {
      const prUrl = row.run.cloudPrUrl ?? row.session.currentRunPrUrl ?? null;
      return toRunSummary(
        {
          id: row.run.id,
          status: row.run.status,
          terminalReason: row.run.terminalReason as AgentRunTerminalReason | null,
          checkResults: row.run.checkResults ?? null,
          lastError: row.run.lastError,
          cloudAgentIdentity: row.run.cloudAgentIdentity,
          cloudBranchName: row.run.cloudBranchName,
          executionSnapshot: row.run.executionSnapshot,
          createdAt: row.run.createdAt,
        },
        prUrl,
        cachedPullRequestStatus(prUrl, row.run.cloudPrStatus as HostAgnosticPrStatus | null),
        !guidedSkipsPullRequest(row.run.executionSnapshot),
      );
    }
    return getCloudAgentRunStatus(row.session.id, userId);
  });

  return guided.map((row, index) => ({
    sessionId: row.session.id,
    jobId: row.snapshot.cloudAgent?.guidedJobId ?? '',
    title: row.snapshot.cloudAgent?.workItemTitle ?? 'Guided job',
    task: row.snapshot.cloudAgent?.task ?? '',
    skillPath: row.snapshot.skillPath,
    model: row.snapshot.model,
    updatedAt: row.session.updatedAt,
    bugWorkItemId: row.snapshot.cloudAgent?.bugWorkItemId ?? null,
    bugUrl: row.snapshot.cloudAgent?.bugUrl ?? null,
    run: summaries[index],
  }));
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  mapItem: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await mapItem(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface StartGuidedCloudAgentInput {
  userId: string;
  project: string;
  jobId: string;
  task: string;
  intent?: CloudAgentLaunchIntent;
  sessionId?: string;
  skillPath?: string;
  model?: string;
  images?: SiteIssueImage[];
  availableSkills: CloudAgentSkillChoice[];
  allowedModelIds: string[];
  initiatorName?: string;
  initiatorEmail?: string;
}

export async function startGuidedCloudAgentRun(
  input: StartGuidedCloudAgentInput,
): Promise<StartCloudAgentRunResponse> {
  const job = guidedCloudJobById(input.jobId);
  if (!job) throw new CloudAgentLaunchError('Choose a guided job.');
  const task = input.task?.trim() ?? '';
  if (!task || task.length > 4000) {
    throw new CloudAgentLaunchError('Describe the task in 4000 characters or fewer.');
  }
  const skillConfig = await getSkillConfig(input.project);
  const skillProvider = skillConfig?.skillProvider?.trim() ?? '';
  const skillRepo = skillConfig?.skillRepo?.trim() ?? '';
  const skillBranch = skillConfig?.skillBranch?.trim() ?? '';
  if (!skillProvider || !skillRepo || !skillBranch) {
    throw new CloudAgentEligibilityError('Skill settings are incomplete: skillRepo is not set.');
  }
  if (skillProvider === 'github') {
    throw new CloudAgentEligibilityError(
      'Cloud Development supports Azure Repos only. GitHub repositories are not supported yet.',
    );
  }

  const intent = input.intent ?? 'start';
  const prior = intent === 'resume' || intent === 'retry'
    ? await loadPriorCloudAgentSettings({
      userId: input.userId,
      project: input.project,
      sessionId: input.sessionId,
    })
    : null;
  if ((intent === 'resume' || intent === 'retry') && !input.sessionId) {
    throw new CloudAgentLaunchError('Resume and retry need the original guided job.');
  }
  const recommendedPath = recommendGuidedJobSkill({
    skillName: job.skillName,
    skills: input.availableSkills,
    configuredSkillPath: skillConfig?.developmentSkillPath,
  }).skillPath;
  const selection = resolveCloudAgentLaunchSelection({
    intent,
    recommendedSkillPath: recommendedPath,
    recommendedModel: skillConfig?.developmentModel?.trim() || DEFAULT_DEVELOPMENT_MODEL,
    requestedSkillPath: input.skillPath,
    requestedModel: input.model,
    allowedSkillPaths: input.availableSkills.map((skill) => skill.path),
    allowedModelIds: input.allowedModelIds,
    priorSkillPath: prior?.skillPath,
    priorModel: prior?.model,
  });
  if (!selection.ok) throw new CloudAgentLaunchError(selection.error);

  const taskText = intent === 'resume' && prior?.task ? prior.task : task;
  const images = intent === 'start'
    ? (input.images ?? [])
    : (input.images?.length ? input.images : (prior?.images ?? []));
  const bug = intent === 'start'
    ? { bugWorkItemId: null as number | null, bugUrl: null as string | null }
    : {
      bugWorkItemId: prior?.bugWorkItemId ?? null,
      bugUrl: prior?.bugUrl ?? null,
    };
  const sessionId = intent === 'start' ? uuidv4() : input.sessionId!;
  const branchName = prior?.branchName?.trim()
    || guidedSiteIssueBranchName({ sessionId, task: taskText, bugWorkItemId: bug.bugWorkItemId });
  const skillName = skillNameFromPath(selection.skillPath);
  // A resume with the same skill and model continues the cloud agent that
  // already holds this job's context. A retry, or a changed skill or model,
  // starts a new agent.
  const warmFollowUp = intent === 'resume'
    && prior?.cloudAgentId
    && selection.skillPath === prior.skillPath
    && selection.model === prior.model
    ? {
      cloudAgentId: prior.cloudAgentId,
      prompt: buildCloudAgentFollowUpPrompt({ task: taskText, branchName }),
    }
    : null;
  const guidedPrompt = buildGuidedCloudAgentPrompt({
    title: job.title,
    skillPath: selection.skillPath,
    skillName,
    task: taskText,
    branchName,
    imageCount: images.length,
    bugWorkItemId: bug.bugWorkItemId,
    bugUrl: bug.bugUrl,
    mode: job.opensBug ? 'fix' : 'investigate',
    requestedSkillName: job.skillName,
    pullRequestInstructions: bug.bugWorkItemId
      ? buildPullRequestDescriptionInstructions({
        workItemId: bug.bugWorkItemId,
        pullRequestTitle: `[APEX] ${branchName.replace('feature/', '')}`,
        pullRequestLabel: CLOUD_AGENT_PULL_REQUEST_LABEL,
      })
      : null,
  });
  const selectedSkillPath = selection.skillPath;
  const skillBundle = await loadSkillBundleForLaunch({
    project: input.project,
    skillPath: selectedSkillPath,
    skillConfig,
    required: input.availableSkills.some(
      (skill) => normalizeRepoRelativePath(skill.path) === normalizeRepoRelativePath(selectedSkillPath),
    ),
  });
  const prompt = skillBundle
    ? `${guidedPrompt}\n\n${buildSkillBundleSection(skillBundle)}`
    : guidedPrompt;
  const nowIso = new Date().toISOString();
  // A new report that opens a Bug is owned by this process until the Bug is stored.
  // The queue pump claims queued runs with a null owner, including during the
  // Azure DevOps call, so the run must not be claimable until the prompt,
  // branch, and Bug id are on the snapshot. The short pre-identity deadline
  // starts only when this process is about to launch; the reaper would
  // otherwise fail the run while Azure DevOps is still creating the Bug.
  const needsBug = job.opensBug && bug.bugWorkItemId == null && intent !== 'resume';
  const holdUntilBugIsStored = needsBug;
  const timeoutAt = new Date(Date.now() + CLOUD_AGENT_QUEUE_WAIT_MS).toISOString();
  const lockKey = `cloud-agent-guided:${input.project}:${sessionId}`;

  const started = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
    if (intent !== 'start') {
      const existing = await tx
        .select()
        .from(devSessions)
        .where(and(
          eq(devSessions.id, sessionId),
          eq(devSessions.authorId, input.userId),
          eq(devSessions.project, input.project),
          isNull(devSessions.workItemId),
        ))
        .limit(1);
      const session = existing[0];
      if (!session) throw new CloudAgentLaunchError('Guided job not found.');
      if (session.currentRunId) {
        const current = await tx
          .select({ status: agentRuns.status })
          .from(agentRuns)
          .where(eq(agentRuns.id, session.currentRunId))
          .limit(1);
        if (current[0] && LIVE_CLOUD_AGENT_STATUSES.includes(current[0].status as typeof LIVE_CLOUD_AGENT_STATUSES[number])) {
          throw new CloudAgentConflictError('A guided job is already running.');
        }
      }
    } else {
      await tx.insert(devSessions).values({
        id: sessionId,
        project: input.project,
        authorId: input.userId,
        status: 'in_progress',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }

    const { runId } = await enqueue({
      threadId: sessionId,
      projectId: input.project,
      timeoutAt,
      lane: 'cloud-agent',
      workflowClass: 'implementation',
      devSessionId: sessionId,
      requestedByUserId: input.userId,
      ...(holdUntilBugIsStored ? { ownerInstance: cloudAgentInstanceId() } : {}),
      executor: tx,
      snapshot: {
        prompt,
        model: selection.model,
        workspaceRef: sessionId,
        workflowClass: 'cloud-agent-implementation',
        skillPath: selection.skillPath,
        projectId: input.project,
        threadId: sessionId,
        provider: skillProvider as SkillProvider,
        repository: skillRepo,
        cloudAgent: {
          workItemTitle: guidedTaskTitle(parseSiteIssueReport(taskText).problem || taskText),
          branchName,
          baseBranch: skillBranch,
          initiatorName: input.initiatorName,
          initiatorEmail: input.initiatorEmail,
          delivery: 'guided',
          opensPullRequest: job.opensBug,
          guidedJobId: job.id,
          task: taskText,
          ...(images.length ? { images } : {}),
          ...(bug.bugWorkItemId != null ? { bugWorkItemId: bug.bugWorkItemId } : {}),
          ...(bug.bugUrl ? { bugUrl: bug.bugUrl } : {}),
          ...(skillName ? { skillName } : {}),
          ...(warmFollowUp
            ? { reuseCloudAgentId: warmFollowUp.cloudAgentId, followUpPrompt: warmFollowUp.prompt }
            : {}),
        },
      },
    });

    await tx
      .update(devSessions)
      .set({
        currentRunId: runId,
        currentRunPrUrl: null,
        currentRunPrStatus: 'none',
        branchName,
        status: 'in_progress',
        leftoverWork: null,
        updatedAt: nowIso,
      })
      .where(eq(devSessions.id, sessionId));

    return { sessionId, runId, bugWorkItemId: bug.bugWorkItemId, bugUrl: bug.bugUrl };
  });

  if (needsBug) {
    let created: { bugWorkItemId: number; bugUrl: string };
    try {
      created = await createSiteIssueBug({
        project: input.project,
        task: taskText,
        imageCount: images.length,
        initiatorName: input.initiatorName,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Could not open the Bug';
      try {
        await markTerminal(started.runId, { status: 'failed', detail });
      } catch (markErr) {
        console.error('[cloud-agent] could not record guided bug failure', JSON.stringify({
          runId: started.runId,
          error: markErr instanceof Error ? markErr.message : String(markErr),
        }));
      }
      throw err instanceof CloudAgentLaunchError ? err : new CloudAgentLaunchError(detail);
    }

    const branchWithBug = guidedSiteIssueBranchName({
      sessionId: started.sessionId,
      task: taskText,
      bugWorkItemId: created.bugWorkItemId,
    });
    const promptWithBug = buildGuidedCloudAgentPrompt({
      title: job.title,
      skillPath: selection.skillPath,
      skillName,
      task: taskText,
      branchName: branchWithBug,
      imageCount: images.length,
      bugWorkItemId: created.bugWorkItemId,
      bugUrl: created.bugUrl,
      pullRequestInstructions: buildPullRequestDescriptionInstructions({
        workItemId: created.bugWorkItemId,
        pullRequestTitle: `[APEX] ${branchWithBug.replace('feature/', '')}`,
        pullRequestLabel: CLOUD_AGENT_PULL_REQUEST_LABEL,
      }),
    });
    try {
      const [stored] = await db
        .select({ executionSnapshot: agentRuns.executionSnapshot })
        .from(agentRuns)
        .where(eq(agentRuns.id, started.runId))
        .limit(1);
      const snapshot = backgroundSnapshot(stored?.executionSnapshot);
      if (!snapshot?.cloudAgent) {
        throw new CloudAgentLaunchError('Guided run lost its snapshot before the Bug was saved.');
      }
      snapshot.prompt = promptWithBug;
      snapshot.cloudAgent = {
        ...snapshot.cloudAgent,
        branchName: branchWithBug,
        bugWorkItemId: created.bugWorkItemId,
        bugUrl: created.bugUrl,
      };
      const savedAt = new Date().toISOString();
      const saved = await db.update(agentRuns).set({
        executionSnapshot: snapshot,
        updatedAt: savedAt,
      }).where(and(
        eq(agentRuns.id, started.runId),
        eq(agentRuns.status, 'queued'),
        eq(agentRuns.ownerInstance, cloudAgentInstanceId()),
      )).returning({ id: agentRuns.id });
      if (!Array.isArray(saved) || saved.length === 0) {
        throw new CloudAgentLaunchError(`Bug ${created.bugWorkItemId} was opened, but the guided run ended before it could start.`);
      }
      await db.update(devSessions).set({
        branchName: branchWithBug,
        updatedAt: savedAt,
      }).where(eq(devSessions.id, started.sessionId));
    } catch (err) {
      if (err instanceof CloudAgentLaunchError && err.message.includes('ended before it could start')) {
        throw err;
      }
      const detail = `Bug ${created.bugWorkItemId} was opened, but the guided run could not store it.`;
      try {
        await markTerminal(started.runId, { status: 'failed', detail });
      } catch (markErr) {
        console.error('[cloud-agent] could not record guided bug save failure', JSON.stringify({
          runId: started.runId,
          error: markErr instanceof Error ? markErr.message : String(markErr),
        }));
      }
      throw err instanceof CloudAgentLaunchError ? err : new CloudAgentLaunchError(detail);
    }
    started.bugWorkItemId = created.bugWorkItemId;
    started.bugUrl = created.bugUrl;
  }

  let readyToLaunch = false;
  if (holdUntilBugIsStored) {
    const refreshed = await db.update(agentRuns).set({
      timeoutAt: cloudAgentPreIdentityTimeoutAt(0),
      updatedAt: new Date().toISOString(),
    }).where(and(
      eq(agentRuns.id, started.runId),
      eq(agentRuns.status, 'queued'),
      eq(agentRuns.cancelRequested, false),
      eq(agentRuns.ownerInstance, cloudAgentInstanceId()),
      sql`${agentRuns.cloudAgentIdentity} IS NULL`,
    )).returning({ id: agentRuns.id });
    readyToLaunch = Array.isArray(refreshed) && refreshed.length > 0;
    if (!readyToLaunch) {
      throw new CloudAgentLaunchError('The guided run ended before it could start.');
    }
  } else {
    readyToLaunch = await claimCloudAgentRun(started.runId);
  }
  if (readyToLaunch) {
    try {
      await launchClaimedCloudAgentRun(started.runId, defaultDeps);
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'Cloud Agent launch failed';
      try {
        await markTerminal(started.runId, { status: 'failed', detail });
      } catch (markErr) {
        console.error('[cloud-agent] could not record guided launch failure', JSON.stringify({
          runId: started.runId,
          error: markErr instanceof Error ? markErr.message : String(markErr),
        }));
      }
    }
  }
  return started;
}

interface PersistedCloudAgentRun {
  sessionId: string;
  runId: string;
  executionPrompt: string;
}

async function resolveChooserLaunch(
  input: StartCloudAgentRunInput,
  skillConfig: ProjectSkillConfig,
): Promise<{ skillPath: string; model: string }> {
  const intent = input.intent ?? 'start';
  const prior = intent === 'resume' || intent === 'retry'
    ? await loadPriorCloudAgentSettings({
      userId: input.userId,
      project: input.project,
      workItemId: input.workItemId,
    })
    : null;
  const recommendation = recommendImplementationSkill({
    workItemType: input.item.workItemType,
    skills: input.availableSkills ?? [],
    configuredSkillPath: skillConfig.developmentSkillPath,
  });
  const selection = resolveCloudAgentLaunchSelection({
    intent,
    recommendedSkillPath: recommendation.skillPath,
    recommendedModel: skillConfig.developmentModel?.trim() || DEFAULT_DEVELOPMENT_MODEL,
    requestedSkillPath: input.skillPath,
    requestedModel: input.model,
    allowedSkillPaths: (input.availableSkills ?? []).map((skill) => skill.path),
    allowedModelIds: input.allowedModelIds ?? [],
    priorSkillPath: prior?.skillPath,
    priorModel: prior?.model,
  });
  if (!selection.ok) throw new CloudAgentLaunchError(selection.error);
  return { skillPath: selection.skillPath, model: selection.model };
}

async function loadPriorCloudAgentSettings(input: {
  userId: string;
  project: string;
  workItemId?: number | null;
  sessionId?: string | null;
}): Promise<{
  skillPath: string;
  model: string;
  task: string | null;
  guidedJobId: string | null;
  branchName: string | null;
  images: SiteIssueImage[];
  bugWorkItemId: number | null;
  bugUrl: string | null;
  customPrompt: string | null;
  /** Cursor cloud agent of the job's latest run. Null when that run never got one. */
  cloudAgentId: string | null;
} | null> {
  const rows = input.sessionId
    ? await db
      .select({ currentRunId: devSessions.currentRunId })
      .from(devSessions)
      .where(and(
        eq(devSessions.id, input.sessionId),
        eq(devSessions.authorId, input.userId),
        eq(devSessions.project, input.project),
      ))
      .limit(1)
    : await db
      .select({ currentRunId: devSessions.currentRunId })
      .from(devSessions)
      .where(and(
        eq(devSessions.authorId, input.userId),
        eq(devSessions.project, input.project),
        eq(devSessions.workItemId, input.workItemId ?? -1),
      ))
      .orderBy(desc(devSessions.createdAt))
      .limit(1);
  const runId = rows[0]?.currentRunId;
  if (!runId) return null;
  const run = await db.query.agentRuns.findFirst({ where: eq(agentRuns.id, runId) });
  const snapshot = backgroundSnapshot(run?.executionSnapshot);
  const skillPath = snapshot?.skillPath?.trim();
  const model = snapshot?.model?.trim();
  if (!skillPath || !model) return null;
  return {
    skillPath,
    model,
    task: snapshot?.cloudAgent?.task?.trim() || null,
    guidedJobId: snapshot?.cloudAgent?.guidedJobId ?? null,
    branchName: snapshot?.cloudAgent?.branchName?.trim() || null,
    images: (snapshot?.cloudAgent?.images ?? []).flatMap((image) => {
      if (image.mimeType !== 'image/png' && image.mimeType !== 'image/jpeg' && image.mimeType !== 'image/webp') {
        return [];
      }
      return [{ name: image.name, mimeType: image.mimeType, data: image.data }];
    }),
    bugWorkItemId: snapshot?.cloudAgent?.bugWorkItemId ?? null,
    bugUrl: snapshot?.cloudAgent?.bugUrl ?? null,
    customPrompt: snapshot?.cloudAgent?.customPrompt?.trim() || null,
    cloudAgentId: run?.cloudAgentIdentity?.trim() || null,
  };
}

/** Continuation message for a cloud agent that already has the task in its context. */
function buildCloudAgentFollowUpPrompt(input: { task: string; branchName: string }): string {
  return [
    `Continue the work you already started on branch \`${input.branchName}\`.`,
    `The task has not changed: ${input.task}`,
    'Do not start over or recreate files you already wrote. Check the branch\'s current state, finish what is left, and report the result the same way as before.',
  ].join('\n\n');
}

function escapeBugHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function bugHtml(value: string): string {
  return escapeBugHtml(value).replace(/\n/g, '<br>');
}

async function createSiteIssueBug(input: {
  project: string;
  task: string;
  imageCount: number;
  initiatorName?: string;
}): Promise<{ bugWorkItemId: number; bugUrl: string }> {
  const report = parseSiteIssueReport(input.task);
  const title = (report.problem || guidedTaskTitle(input.task)).replace(/\s+/g, ' ').trim().slice(0, 250);
  const reporter = input.initiatorName?.trim();
  const description = [
    report.actual ? `<p><strong>Actual</strong><br>${bugHtml(report.actual)}</p>` : `<p>${bugHtml(input.task)}</p>`,
    reporter ? `<p>Reporter: ${escapeBugHtml(reporter)}</p>` : '',
    input.imageCount > 0 ? `<p>Screenshots sent with the report: ${input.imageCount}</p>` : '',
  ].filter(Boolean).join('');
  const acceptanceCriteriaHtml = report.expected ? `<p>${bugHtml(report.expected)}</p>` : '';
  const systemInfoHtml = report.page ? `<p>${bugHtml(report.page)}</p>` : '';
  const create = (includeSystemInfo: boolean) => {
    const steps = !includeSystemInfo && report.page
      ? `Page: ${report.page}${report.steps ? `\n\n${report.steps}` : ''}`
      : report.steps;
    return new AzureDevOpsService(input.project).createWorkItemForPrd({
      type: 'Bug',
      title,
      description,
      ...(steps ? { reproStepsHtml: `<p>${bugHtml(steps)}</p>` } : {}),
      ...(acceptanceCriteriaHtml ? { acceptanceCriteriaHtml } : {}),
      ...(includeSystemInfo && systemInfoHtml ? { systemInfoHtml } : {}),
      tags: [...SITE_ISSUE_BUG_TAGS],
    });
  };
  try {
    const created = await create(true);
    return { bugWorkItemId: created.id, bugUrl: created.url };
  } catch (err) {
    let failure: unknown = err;
    if (systemInfoHtml) {
      try {
        const created = await create(false);
        return { bugWorkItemId: created.id, bugUrl: created.url };
      } catch (retryErr) {
        failure = retryErr;
      }
    }
    const detail = failure instanceof Error ? failure.message : 'Azure DevOps could not create the Bug';
    throw new CloudAgentLaunchError(`Could not create the Bug work item. ${detail}`);
  }
}

function guidedTaskTitle(task: string): string {
  const trimmed = task.replace(/\s+/g, ' ').trim();
  return trimmed.length <= 80 ? trimmed : `${trimmed.slice(0, 79)}…`;
}

async function resolveCloudAgentCustomPrompt(input: StartCloudAgentRunInput): Promise<string | null> {
  if (input.playbookPrompt !== undefined) return playbookCloudAgentPrompt(input.playbookPrompt);
  const intent = input.intent ?? 'start';
  const prior = intent === 'resume'
    ? await loadPriorCloudAgentSettings({
      userId: input.userId,
      project: input.project,
      workItemId: input.workItemId,
    })
    : null;
  const resolved = customPromptForCloudAgentLaunch({
    intent,
    requested: input.customPrompt,
    priorCustomPrompt: prior?.customPrompt,
  });
  if (!resolved.ok) throw new CloudAgentLaunchError(resolved.error);
  return resolved.customPrompt;
}

/**
 * Creator and title from Azure DevOps. A Playbook step starts a run with only a
 * work item id, so without this read the branch and pull request would be named
 * from `wi-<id>` rather than the work item.
 */
async function readWorkItemFacts(
  project: string,
  workItemId: number,
): Promise<{ name: string | null; email: string | null; title: string | null }> {
  try {
    return await new AzureDevOpsService(project).getWorkItemCreatorAndTitle(workItemId);
  } catch (err) {
    console.warn(
      '[cloud-agent] could not read the work item creator and title',
      err instanceof Error ? err.message : String(err),
    );
    return { name: null, email: null, title: null };
  }
}

type TransactionExecutor = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Loads the run a resume continues and checks it can take a follow-up. Runs
 * inside the enqueue transaction. A run id from the request must belong to
 * this session, or the request is rejected.
 */
async function resolveWorkItemContinuation(
  tx: TransactionExecutor,
  input: {
    sessionId: string;
    sourceRunId: string | null;
    explicitSourceRunId: boolean;
    skillPath: string;
    model: string;
  },
): Promise<WorkItemContinuation> {
  if (!input.sourceRunId) return { ok: false, reason: 'the session has no earlier run' };
  const rows = await tx
    .select({
      cloudAgentIdentity: agentRuns.cloudAgentIdentity,
      executionSnapshot: agentRuns.executionSnapshot,
    })
    .from(agentRuns)
    .where(and(
      eq(agentRuns.id, input.sourceRunId),
      eq(agentRuns.devSessionId, input.sessionId),
    ))
    .limit(1);
  const source = rows[0];
  if (!source) {
    if (input.explicitSourceRunId) {
      throw new CloudAgentLaunchError('That run is not part of this work item.');
    }
    return { ok: false, reason: 'the session has no earlier run' };
  }
  return warmContinuationForWorkItem({
    source,
    skillPath: input.skillPath,
    model: input.model,
  });
}

async function persistQueuedRun(
  input: StartCloudAgentRunInput,
  skillConfig: ProjectSkillConfig,
  deps: CloudAgentServiceDeps,
  launchSettings: { skillPath: string; model: string } | null = null,
  customPrompt: string | null = null,
): Promise<PersistedCloudAgentRun> {
  const lockKey = `cloud-agent:${input.project}:${input.workItemId}:${input.userId}`;
  const nowIso = new Date().toISOString();
  const timeoutAt = new Date(Date.now() + CLOUD_AGENT_QUEUE_WAIT_MS).toISOString();
  const delivery = skillConfig.id
    ? await getCloudAgentDelivery(skillConfig.id).catch(() => ({ targetBranch: null, requiredReviewers: [] as string[] }))
    : { targetBranch: null, requiredReviewers: [] as string[] };
  const targetBranch = delivery.targetBranch || skillConfig.skillBranch;
  const facts = await readWorkItemFacts(input.project, input.workItemId);
  const resolvedTitle = input.workItemTitle?.trim() || facts.title;
  const workItemTitle = resolvedTitle || `wi-${input.workItemId}`;
  const branchName = input.item.workItemType?.trim()
    ? cloudAgentBranchName(input.workItemId, workItemTitle, input.item.workItemType)
    : implementationBranchName(input.workItemId, workItemTitle);
  // GitHub pull requests are opened by the Cursor GitHub App. Azure DevOps
  // pull requests are opened here as the logged-in user, or as the Playbook
  // author when that caller already named one.
  const skillProvider = (skillConfig.skillProvider ?? 'ado') as SkillProvider;
  const pullRequestAuthorId = skillProvider === 'github'
    ? undefined
    : (input.pullRequestAuthorId ?? input.userId);
  const myWorkOpensPullRequest = Boolean(pullRequestAuthorId) && !input.pullRequestAuthorId;
  // Azure DevOps commits use the pull request author's identity, so the commit and the pull request name the same person.
  const pullRequestAuthor = pullRequestAuthorId
    ? await db.query.appUsers.findFirst({
        where: eq(appUsers.oid, pullRequestAuthorId),
        columns: { displayName: true, email: true },
      })
    : undefined;
  const basePrompt = await deps.buildPrompt({
    project: input.project,
    workItemId: input.workItemId,
    ...(resolvedTitle ? { workItemTitle: resolvedTitle } : {}),
    workItemType: input.item.workItemType,
    branchName,
    ...(launchSettings
      ? { skillPath: launchSettings.skillPath, model: launchSettings.model }
      : {}),
    targetBranch,
    createdByName: pullRequestAuthorId ? (pullRequestAuthor?.displayName ?? null) : facts.name,
    createdByEmail: pullRequestAuthorId ? (pullRequestAuthor?.email ?? null) : facts.email,
    ...(pullRequestAuthorId ? { apexOpensPullRequest: true } : {}),
  });
  const configuredDevelopment = resolveDevelopmentSettings(skillConfig);
  const development = launchSettings
    ? {
        ...configuredDevelopment,
        skillPath: launchSettings.skillPath,
        skillName: skillNameFromPath(launchSettings.skillPath),
        model: launchSettings.model,
        configuredSkillPath: launchSettings.skillPath,
        configuredModel: launchSettings.model,
      }
    : configuredDevelopment;
  const { model, skillPath } = development;
  const skillName = developmentCliSkillName(development);

  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

      const existingRows = await tx
        .select()
        .from(devSessions)
        .where(and(
          eq(devSessions.authorId, input.userId),
          eq(devSessions.project, input.project),
          eq(devSessions.workItemId, input.workItemId),
        ))
        .orderBy(desc(devSessions.createdAt))
        .limit(1);
      const existing = existingRows[0];

      if (existing?.currentRunId) {
        const currentRows = await tx
          .select({ status: agentRuns.status })
          .from(agentRuns)
          .where(eq(agentRuns.id, existing.currentRunId))
          .limit(1);
        const current = currentRows[0];
        if (current && LIVE_CLOUD_AGENT_STATUSES.includes(current.status as typeof LIVE_CLOUD_AGENT_STATUSES[number])) {
          throw new CloudAgentConflictError();
        }
      }

      const sessionId = existing?.id ?? uuidv4();
      const priorWork = formatLeftoverWorkForResumePrompt(existing?.leftoverWork);
      const promptWithCustom = injectCloudAgentCustomPrompt(basePrompt, customPrompt);
      if (!existing) {
        await tx.insert(devSessions).values({
          id: sessionId,
          workItemId: input.workItemId,
          project: input.project,
          authorId: input.userId,
          status: 'setting_up',
          createdAt: nowIso,
          updatedAt: nowIso,
        });
      }

      // A resume continues the cloud agent of the chosen run (default: the session's
      // current run) when the skill and model still match. Otherwise the run starts
      // a new agent with the full kickoff prompt.
      const continuation = input.intent === 'resume' && existing
        ? await resolveWorkItemContinuation(tx, {
          sessionId: existing.id,
          sourceRunId: input.sourceRunId ?? existing.currentRunId ?? null,
          explicitSourceRunId: Boolean(input.sourceRunId),
          skillPath,
          model,
        })
        : null;
      if (input.intent === 'resume' && existing && !continuation?.ok) {
        console.warn('[cloud-agent] resume started a new cloud agent', JSON.stringify({
          workItemId: input.workItemId,
          sessionId,
          reason: continuation?.reason ?? 'the session has no earlier run',
        }));
      }
      const continued = continuation?.ok ? continuation : null;
      // A fresh agent has none of the previous chat, so it gets the stored handoff.
      // A continued agent already has that context.
      const executionPrompt = [
        promptWithCustom,
        continued ? '' : formatPreviousRunHandoffForPrompt(existing?.lastRunHandoff),
        priorWork,
      ].filter(Boolean).join('\n\n');
      const runBranchName = continued?.branchName ?? branchName;
      const followUpPrompt = continued
        ? buildWorkItemFollowUpPrompt({
          workItemId: input.workItemId,
          workItemTitle: resolvedTitle || `wi-${input.workItemId}`,
          branchName: continued.branchName,
          leftoverWork: priorWork,
          customPrompt,
        })
        : null;

      const { runId } = await enqueue({
        threadId: sessionId,
        projectId: input.project,
        timeoutAt,
        lane: 'cloud-agent',
        workflowClass: 'implementation',
        devSessionId: sessionId,
        requestedByUserId: input.userId,
        executor: tx,
        snapshot: {
          prompt: executionPrompt,
          model,
          workspaceRef: sessionId,
          workflowClass: 'cloud-agent-implementation',
          skillPath,
          projectId: input.project,
          threadId: sessionId,
          provider: skillProvider,
          repository: skillConfig.skillRepo,
          cloudAgent: {
            workItemId: input.workItemId,
            ...(resolvedTitle ? { workItemTitle: resolvedTitle } : {}),
            ...(input.item.workItemType?.trim() ? { workItemType: input.item.workItemType.trim() } : {}),
            branchName: runBranchName,
            baseBranch: targetBranch,
            ...(continued && followUpPrompt
              ? { reuseCloudAgentId: continued.cloudAgentId, followUpPrompt }
              : {}),
            ...(delivery.requiredReviewers.length ? { requiredReviewers: delivery.requiredReviewers } : {}),
            initiatorName: input.initiatorName,
            initiatorEmail: input.initiatorEmail,
            ...(skillName ? { skillName } : {}),
            ...(customPrompt ? { customPrompt } : {}),
            ...(input.adoUserToken ? { userTokenInstance: cloudAgentInstanceId() } : {}),
            ...(myWorkOpensPullRequest ? { delivery: 'implementation' as const } : {}),
            ...(pullRequestAuthorId ? { pullRequestAuthorId } : {}),
          },
        },
      });

      await tx
        .update(devSessions)
        .set({
          currentRunId: runId,
          currentRunPrUrl: null,
          currentRunPrStatus: 'none',
          branchName: runBranchName,
          status: 'in_progress',
          leftoverWork: null,
          updatedAt: nowIso,
        })
        .where(eq(devSessions.id, sessionId));

      return { sessionId, runId, executionPrompt };
    });
  } catch (err) {
    if (err instanceof CloudAgentConflictError) throw err;
    if (isUniqueViolation(err)) throw new CloudAgentConflictError();
    throw err;
  }
}

function scheduleCloudAgentDispatch(): void {
  setImmediate(() => {
    void pumpCloudAgentQueue().catch((err) => {
      console.error('[cloud-agent] launch recovery failed', err instanceof Error ? err.message : err);
    });
  });
}

function takeCloudAgentUserToken(runId: string): string | null {
  const token = pendingCloudAgentUserTokens.get(runId) ?? null;
  pendingCloudAgentUserTokens.delete(runId);
  return token;
}

/** Marks one saved run so this process can send it to Cursor. */
async function claimCloudAgentRun(runId: string): Promise<boolean> {
  const instance = cloudAgentInstanceId();
  const nowMs = Date.now();
  const updated = await db
    .update(agentRuns)
    .set({
      ownerInstance: instance,
      timeoutAt: cloudAgentPreIdentityTimeoutAt(0, nowMs),
      updatedAt: new Date(nowMs).toISOString(),
    })
    .where(and(
      eq(agentRuns.id, runId),
      eq(agentRuns.status, 'queued'),
      eq(agentRuns.cancelRequested, false),
      sql`${agentRuns.ownerInstance} IS NULL`,
      sql`${agentRuns.cloudAgentIdentity} IS NULL`,
    ))
    .returning({ id: agentRuns.id });
  return Array.isArray(updated) && updated.length > 0;
}

/** Claims saved runs that never reached Cursor. There is no launch cap. */
async function claimCloudAgentRunIds(): Promise<string[]> {
  const instance = cloudAgentInstanceId();
  const tokenClaimCutoff = new Date(Date.now() - CLOUD_AGENT_USER_TOKEN_CLAIM_MS).toISOString();
  const tokenInstance = sql`${agentRuns.executionSnapshot}->'cloudAgent'->>'userTokenInstance'`;
  const waiting = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(
      eq(agentRuns.lane, 'cloud-agent'),
      eq(agentRuns.status, 'queued'),
      eq(agentRuns.cancelRequested, false),
      sql`${agentRuns.ownerInstance} IS NULL`,
      sql`${agentRuns.cloudAgentIdentity} IS NULL`,
      sql`(${tokenInstance} IS NULL OR ${tokenInstance} = ${instance} OR ${agentRuns.queuedAt} <= ${tokenClaimCutoff})`,
    ))
    .orderBy(asc(agentRuns.queuedAt), asc(agentRuns.id));

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ids: string[] = [];
  for (const [index, candidate] of waiting.entries()) {
    const updated = await db
      .update(agentRuns)
      .set({
        ownerInstance: instance,
        timeoutAt: cloudAgentPreIdentityTimeoutAt(index, nowMs),
        updatedAt: nowIso,
      })
      .where(and(
        eq(agentRuns.id, candidate.id),
        eq(agentRuns.status, 'queued'),
        sql`${agentRuns.ownerInstance} IS NULL`,
      ))
      .returning({ id: agentRuns.id });
    if (Array.isArray(updated) && updated[0]) ids.push(updated[0].id);
  }
  return ids;
}

/**
 * Continues the job's existing cloud agent when the run names one. If that
 * fails (for example the agent was archived), starts a new agent instead.
 */
async function continueOrLaunchCloudAgent(input: CloudAgentCredentialOptions & {
  deps: CloudAgentServiceDeps;
  runId: string;
  reuseCloudAgentId: string | undefined;
  prompt: string;
  model: string;
  launch: () => Promise<LaunchCloudAgentResult>;
}): Promise<LaunchCloudAgentResult> {
  if (!input.reuseCloudAgentId) return input.launch();
  const send = input.deps.sendFollowUpToCloudAgent ?? sendFollowUpToCloudAgent;
  try {
    return await send({
      cloudAgentId: input.reuseCloudAgentId,
      prompt: input.prompt,
      model: input.model,
      ...(input.cursorCredential ? { cursorCredential: input.cursorCredential } : {}),
    });
  } catch (err) {
    console.warn('[cloud-agent] could not continue the cloud agent; starting a new one', JSON.stringify({
      runId: input.runId,
      cloudAgentId: input.reuseCloudAgentId,
      error: err instanceof Error ? err.message : String(err),
    }));
    return input.launch();
  }
}

async function launchClaimedCloudAgentRun(
  runId: string,
  deps: CloudAgentServiceDeps,
): Promise<void> {
  const run = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, runId),
  });
  const snapshot = backgroundSnapshot(run?.executionSnapshot);
  const cloud = snapshot?.cloudAgent;
  const unattended = cloud?.delivery === 'guided' || cloud?.delivery === 'github-issue';
  const sessionId = run?.devSessionId ?? snapshot?.threadId ?? null;
  if (!run || run.status !== 'queued' || run.cloudAgentIdentity) {
    pendingCloudAgentUserTokens.delete(runId);
    return;
  }
  if (
    !sessionId
    || !snapshot?.prompt
    || !snapshot.model
    || !snapshot.projectId
    || !snapshot.repository
    || !cloud?.baseBranch
    || (!unattended && !cloud.workItemId)
  ) {
    pendingCloudAgentUserTokens.delete(runId);
    const detail = 'Cloud Agent run is missing its saved repository settings.';
    await markTerminal(runId, { status: 'failed', detail });
    if (sessionId && snapshot?.projectId) {
      emitTerminal({ sessionId, runId }, snapshot.projectId, 'failed', null);
    }
    scheduleCloudAgentDispatch();
    return;
  }

  const adoUserToken = takeCloudAgentUserToken(runId);
  const provider = (snapshot.provider ?? 'ado') as SkillProvider;
  // GitHub cannot be opened with an Azure DevOps token. Cursor opens that
  // pull request as the Cursor GitHub App. An Azure DevOps run that names an
  // author leaves autoCreatePR off so Apex can open the pull request as that user.
  const apexOpensPullRequest = provider !== 'github' && Boolean(cloud.pullRequestAuthorId);
  const cursorOpensPullRequest = !apexOpensPullRequest && (!unattended || cloud.opensPullRequest === true);
  if (!adoUserToken && !unattended && apexOpensPullRequest) {
    console.warn('[cloud-agent] queued run has no developer token; the pull request will be opened by the service account', JSON.stringify({
      runId,
    }));
  }

  const credentials = cursorCloudCredentials(snapshot);
  let launched: LaunchCloudAgentResult;
  try {
    launched = await continueOrLaunchCloudAgent({
      deps,
      runId,
      ...credentials,
      reuseCloudAgentId: cloud.reuseCloudAgentId,
      prompt: cloud.followUpPrompt ?? snapshot.prompt,
      model: snapshot.model,
      launch: () => deps.launchCloudAgent({
        ...credentials,
        project: snapshot.projectId!,
        prompt: snapshot.prompt!,
        model: snapshot.model!,
        skillProvider: provider,
        skillRepo: snapshot.repository!,
        skillBranch: cloud.baseBranch,
        workItemId: cloud.workItemId,
        workItemTitle: cloud.workItemTitle ?? (cloud.workItemId ? `Work item ${cloud.workItemId}` : 'Guided job'),
        initiatorName: cloud.initiatorName,
        initiatorEmail: cloud.initiatorEmail,
        skillName: cloud.skillName,
        adoUserToken,
        autoCreatePr: cursorOpensPullRequest,
        images: (cloud.images ?? []).flatMap((image) => (
          image.data && image.mimeType
            ? [{ data: image.data, mimeType: image.mimeType }]
            : []
        )),
      }),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Cloud Agent launch failed';
    console.error('[cloud-agent] launch failed', JSON.stringify({
      runId,
      sessionId,
      project: snapshot.projectId,
      workItemId: cloud.workItemId,
      model: snapshot.model,
      skillProvider: snapshot.provider ?? 'ado',
      skillRepo: snapshot.repository,
      skillBranch: cloud.baseBranch,
      error: detail,
    }));
    const terminal = await markTerminal(runId, { status: 'failed', detail });
    if (!terminal.ok) {
      console.error('[cloud-agent] could not record launch failure', JSON.stringify({
        runId,
        reason: terminal.reason,
        status: terminal.run?.status ?? null,
      }));
    }
    emitTerminal({ sessionId, runId }, snapshot.projectId, 'failed', null);
    scheduleCloudAgentDispatch();
    return;
  }

  const timeoutAt = new Date(Date.now() + resolveCloudAgentRunLimitMs()).toISOString();
  let identityStored = false;
  try {
    const captured = await captureCloudAgentIdentity(runId, {
      cloudAgentIdentity: launched.cloudAgentId,
      cursorRunId: launched.cursorRunId,
      jobName: launched.jobName,
      branchName: launched.branchName,
      timeoutAt,
    });
    if (!captured.ok) {
      if (captured.reason === 'run_cancelled') {
        console.warn('[cloud-agent] run was cancelled while its job was starting; stopping the job', JSON.stringify({
          runId,
          jobExecution: launched.cursorRunId,
        }));
        await stopUntrackedCloudAgent(deps, snapshot.projectId, launched, runId, credentials);
      } else if (
        captured.reason === 'identity_already_set'
        && captured.run?.cloudAgentIdentity !== launched.cloudAgentId
      ) {
        console.error('[cloud-agent] could not record the Cursor agent', JSON.stringify({
          runId,
          reason: captured.reason,
        }));
        await stopUntrackedCloudAgent(deps, snapshot.projectId, launched, runId, credentials);
      } else if (captured.reason !== 'identity_already_set') {
        const detail = captured.reason ?? 'Could not record the Cloud Agent';
        console.error('[cloud-agent] could not record the Cursor agent', JSON.stringify({
          runId,
          reason: captured.reason ?? null,
        }));
        await failLaunchAfterCursorCreate(
          deps,
          snapshot.projectId,
          sessionId,
          launched,
          runId,
          detail,
          captured.run,
          credentials,
        );
      }
      scheduleCloudAgentDispatch();
      return;
    }
    identityStored = true;
    if (launched.branchName) {
      await db
        .update(devSessions)
        .set({
          branchName: launched.branchName,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(devSessions.id, sessionId));
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Cloud Agent launch failed';
    console.error('[cloud-agent] launch failed after the Cursor agent was created', JSON.stringify({
      runId,
      sessionId,
      cloudAgentId: launched.cloudAgentId,
      error: detail,
    }));
    if (!identityStored) {
      const latest = await db.query.agentRuns.findFirst({
        where: eq(agentRuns.id, runId),
      });
      await failLaunchAfterCursorCreate(
        deps,
        snapshot.projectId,
        sessionId,
        launched,
        runId,
        detail,
        latest ?? null,
        credentials,
      );
    }
    scheduleCloudAgentDispatch();
  }
}

/**
 * Fails the Apex row after Cursor already created an agent. Identity capture
 * writes `dispatchMessageId` before the queued → running move, so a later
 * failure must present that fence or `markTerminal` leaves the row queued.
 */
async function failLaunchAfterCursorCreate(
  deps: CloudAgentServiceDeps,
  projectId: string,
  sessionId: string,
  launched: LaunchCloudAgentResult,
  runId: string,
  detail: string,
  recorded: { dispatchMessageId?: string | null; cloudAgentIdentity?: string | null } | null,
  credentials: CloudAgentCredentialOptions,
): Promise<void> {
  const ours = recorded?.cloudAgentIdentity === launched.cloudAgentId
    || recorded?.dispatchMessageId === launched.cursorRunId;
  const fence = ours
    ? (recorded?.dispatchMessageId ?? launched.cursorRunId)
    : null;
  await stopUntrackedCloudAgent(deps, projectId, launched, runId, credentials);
  const terminal = await markTerminal(runId, {
    status: 'failed',
    detail,
    ...(fence ? { dispatchMessageId: fence } : {}),
  });
  if (!terminal.ok) {
    console.error('[cloud-agent] could not record launch failure', JSON.stringify({
      runId,
      reason: terminal.reason,
      status: terminal.run?.status ?? null,
    }));
  }
  emitTerminal({ sessionId, runId }, projectId, 'failed', null);
}

/** Sends one saved run to Cursor when this process can claim it. */
export async function claimAndLaunchCloudAgentRun(runId: string): Promise<void> {
  if (await claimCloudAgentRun(runId)) {
    await launchClaimedCloudAgentRun(runId, defaultDeps);
  }
}

async function stopUntrackedCloudAgent(
  deps: CloudAgentServiceDeps,
  project: string,
  launched: LaunchCloudAgentResult,
  runId: string,
  credentials: CloudAgentCredentialOptions,
): Promise<void> {
  try {
    await deps.cancelCursorCloudAgentRun({
      project,
      cloudAgentId: launched.cloudAgentId,
      cursorRunId: launched.cursorRunId,
      ...credentials,
    });
  } catch (err) {
    console.error('[cloud-agent] could not stop the job for a run that was not recorded', JSON.stringify({
      runId,
      jobExecution: launched.cursorRunId,
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}

/**
 * Marks container executions that have already finished, failed, or been
 * cancelled. The My Work page poll does this too; this sweep covers a run
 * whose page is closed. It reads the execution status and the pull-request
 * line the container already wrote. It does not open a pull request.
 */
export async function reconcileRunningCloudAgentRuns(
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<void> {
  if (cloudAgentReconcileRunning) return;
  cloudAgentReconcileRunning = true;
  try {
    const rows = await db
      .select({
        id: agentRuns.id,
        projectId: agentRuns.projectId,
        threadId: agentRuns.threadId,
        devSessionId: agentRuns.devSessionId,
        cloudAgentIdentity: agentRuns.cloudAgentIdentity,
        dispatchMessageId: agentRuns.dispatchMessageId,
        executionSnapshot: agentRuns.executionSnapshot,
      })
      .from(agentRuns)
      .where(and(
        eq(agentRuns.lane, 'cloud-agent'),
        eq(agentRuns.cloudAgentManaged, true),
        inArray(agentRuns.status, ['dispatched', 'running']),
        sql`${agentRuns.cloudAgentIdentity} IS NOT NULL`,
        sql`${agentRuns.dispatchMessageId} IS NOT NULL`,
      ));

    for (const row of rows) {
      const sessionId = row.devSessionId ?? row.threadId;
      if (!row.projectId || !row.cloudAgentIdentity || !row.dispatchMessageId || !sessionId) {
        console.warn('[cloud-agent] skipped reconciliation for an incomplete execution row', JSON.stringify({
          runId: row.id,
        }));
        continue;
      }
      try {
        const observed = await deps.getCloudAgentRun({
          project: row.projectId,
          cloudAgentId: row.cloudAgentIdentity,
          cursorRunId: row.dispatchMessageId,
          ...cursorCloudCredentials(row.executionSnapshot),
        });
        const snapshot = backgroundSnapshot(row.executionSnapshot);
        let prUrl = await pullRequestForRun(observed, {
          project: row.projectId,
          repo: snapshot?.repository ?? null,
          workItemId: snapshot?.cloudAgent?.workItemId ?? null,
          sourceBranch: metaBranchName(row.executionSnapshot) ?? observed.branchName ?? null,
        }, deps);
        if (!prUrl && mapObservedStatus(observed.status) === 'completed') {
          prUrl = await openPullRequestAsPlaybookAuthor({
            id: row.id,
            projectId: row.projectId,
            executionSnapshot: row.executionSnapshot,
          }, observed, deps);
        }
        const mapped = deliveryStatus(snapshot, observed, prUrl);
        if (!mapped || !isAgentRunTerminalStatus(mapped)) continue;
        const skipPullRequest = guidedSkipsPullRequest(row.executionSnapshot);
        if (
          !skipPullRequest
          && awaitingCloudAgentPullRequest({
            status: mapped,
            prUrl,
            noChanges: observed.noChanges,
            branchName: branchAwaitingPullRequest(row.executionSnapshot, observed.branchName),
          })
          && !(await cloudAgentPullRequestWaitExpired(row))
        ) {
          continue;
        }
        await applyCloudAgentCompletion({
          runId: row.id,
          sessionId,
          project: row.projectId,
          ...terminalCloudDelivery(snapshot, mapped, prUrl, observed),
          dispatchMessageId: row.dispatchMessageId,
          usage: usageFromObservation(observed),
          analysisOnly: skipPullRequest,
        }, deps);
      } catch (err) {
        console.warn('[cloud-agent] execution reconciliation failed', JSON.stringify({
          runId: row.id,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    }
  } catch (err) {
    console.error('[cloud-agent] execution reconciliation failed', err instanceof Error ? err.message : err);
  } finally {
    cloudAgentReconcileRunning = false;
  }
}

async function extendCloudAgentLaunchTimeouts(runIds: string[]): Promise<void> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  for (let index = 0; index < runIds.length; index += 1) {
    await db
      .update(agentRuns)
      .set({
        timeoutAt: cloudAgentPreIdentityTimeoutAt(index, nowMs),
        updatedAt: nowIso,
      })
      .where(and(
        eq(agentRuns.id, runIds[index]),
        eq(agentRuns.status, 'queued'),
        sql`${agentRuns.cloudAgentIdentity} IS NULL`,
      ));
  }
}

/** Sends saved cloud-agent runs that never reached Cursor. */
export async function pumpCloudAgentQueue(
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<void> {
  if (cloudAgentQueuePumpRunning) return;
  cloudAgentQueuePumpRunning = true;
  try {
    const claimed = await claimCloudAgentRunIds();
    for (let index = 0; index < claimed.length; index += 1) {
      // A slow start must not leave the runs behind it on the deadline from
      // when this recovery batch was claimed.
      await extendCloudAgentLaunchTimeouts(claimed.slice(index));
      await launchClaimedCloudAgentRun(claimed[index], deps);
    }
  } catch (err) {
    console.error('[cloud-agent] launch recovery failed', err instanceof Error ? err.message : err);
  } finally {
    cloudAgentQueuePumpRunning = false;
  }
}

function emitTerminal(
  started: { sessionId: string; runId: string },
  project: string,
  status: string,
  terminalReason: string | null,
): void {
  trackEvent('cloud_agent_run.terminal', {
    project,
    sessionId: started.sessionId,
    runId: started.runId,
    status,
    ...(terminalReason ? { terminalReason } : {}),
  });
}

async function lookupPullRequestStatus(
  input: {
    prUrl: string;
    provider: SkillProvider;
    repository: string;
    project: string;
  },
  deps: CloudAgentServiceDeps,
): Promise<'open' | 'abandoned' | 'merged'> {
  const pullRequestId = parsePullRequestNumber(input.prUrl, input.provider);
  if (input.provider === 'github') {
    return deps.getGithubPullRequestStatus(input.repository, pullRequestId);
  }
  const repository = input.repository.split('/').filter(Boolean).pop() ?? input.repository;
  return deps.getAdoPullRequestStatus(repository, input.project, pullRequestId);
}

function cachedPullRequestStatus(
  prUrl: string | null,
  storedStatus: HostAgnosticPrStatus | null | undefined,
): HostAgnosticPrStatus {
  if (!prUrl) return 'none';
  if (storedStatus === 'merged' || storedStatus === 'abandoned') return storedStatus;
  return 'open';
}

async function writeWorkItemPullRequest(
  input: {
    provider: SkillProvider;
    project: string;
    repository: string;
    prUrl: string;
    workItemId: number;
    workItemTitle?: string | null;
    workItemType?: string | null;
    runId: string;
    sessionId: string;
    titleBranch?: string | null;
    targetBranch?: string | null;
    requiredReviewers?: string[];
  },
  deps: CloudAgentServiceDeps,
): Promise<void> {
  const linkInput = {
    provider: input.provider,
    project: input.project,
    repo: input.repository,
    prUrl: input.prUrl,
    workItemId: input.workItemId,
    runId: input.runId,
    sessionId: input.sessionId,
  };

  try {
    if (input.provider !== 'github' && input.titleBranch) {
      try {
        await deps.alignCloudAgentPullRequest({
          project: input.project,
          repo: input.repository,
          prUrl: input.prUrl,
          workItemId: input.workItemId,
          workItemTitle: input.workItemTitle,
          workItemType: input.workItemType,
          sourceBranch: input.titleBranch,
          titleBranch: input.titleBranch,
          targetBranch: input.targetBranch,
          requiredReviewers: input.requiredReviewers,
        });
      } catch (err) {
        console.warn('[cloud-agent] could not set the pull request title', JSON.stringify({
          runId: input.runId,
          sessionId: input.sessionId,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    }

    if (input.provider === 'github') {
      try {
        await deps.linkWorkItemToPullRequest(linkInput);
      } catch (err) {
        console.warn('[cloud-agent] GitHub AB# verification failed', JSON.stringify({
          runId: input.runId,
          sessionId: input.sessionId,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
      await deps.retryWithBackoff(
        () => deps.addAdoWorkItemHyperlink(
          input.project,
          input.workItemId,
          input.prUrl,
          'Implementation PR',
        ),
        { maxRetries: 3, initialDelay: 250, shouldRetry: () => true, jitter: true },
      );
      return;
    }

    await deps.retryWithBackoff(
      () => deps.linkWorkItemToPullRequest(linkInput),
      { maxRetries: 3, initialDelay: 250, shouldRetry: () => true, jitter: true },
    );
  } finally {
    // The pull request already exists. A failed link must not leave the
    // Feature's children in New or In Progress.
    await movePullRequestWorkItemState(input, deps);
  }
}

async function movePullRequestWorkItemState(
  input: { project: string; workItemId: number; runId: string; sessionId: string },
  deps: CloudAgentServiceDeps,
): Promise<void> {
  try {
    await deps.transitionWorkItemForPullRequest(input.project, input.workItemId);
  } catch (err) {
    console.warn('[cloud-agent] work item state update failed', JSON.stringify({
      runId: input.runId,
      sessionId: input.sessionId,
      workItemId: input.workItemId,
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}

function cloudAgentWasLaunched(run: {
  cloudAgentIdentity?: string | null;
  dispatchMessageId?: string | null;
}): boolean {
  return Boolean(run.cloudAgentIdentity?.trim() || run.dispatchMessageId?.trim());
}

function usageFromObservation(
  observed: CloudAgentRunObservation | null | undefined,
): Pick<RecordCloudAgentUsageInput, 'modelId' | 'durationMs' | 'resultText' | 'tokens'> {
  return {
    modelId: observed?.modelId ?? null,
    durationMs: observed?.durationMs ?? null,
    resultText: observed?.resultText ?? null,
    tokens: observed?.usage ?? null,
  };
}

async function trackCloudAgentSpend(input: RecordCloudAgentUsageInput): Promise<void> {
  try {
    await recordCloudAgentUsage(input);
  } catch (err) {
    console.warn('[cloud-agent] could not record AI cost', JSON.stringify({
      runId: input.runId,
      error: err instanceof Error ? err.message : String(err),
    }));
  }
}

async function trackLaunchedCloudAgentSpend(
  run: {
    id: string;
    cloudAgentIdentity?: string | null;
    dispatchMessageId?: string | null;
    executionSnapshot?: AgentRunExecutionSnapshot | null;
  },
  project: string,
  status: RecordCloudAgentUsageInput['status'],
  deps: CloudAgentServiceDeps,
): Promise<void> {
  if (!cloudAgentWasLaunched(run)) return;
  let observed: CloudAgentRunObservation | null = null;
  if (run.cloudAgentIdentity && run.dispatchMessageId) {
    try {
      observed = await deps.getCloudAgentRun({
        project,
        cloudAgentId: run.cloudAgentIdentity,
        cursorRunId: run.dispatchMessageId,
        ...cursorCloudCredentials(run.executionSnapshot),
      });
    } catch (err) {
      console.warn('[cloud-agent] could not read usage before recording cost', JSON.stringify({
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }
  await trackCloudAgentSpend({
    runId: run.id,
    project,
    status,
    ...usageFromObservation(observed),
  });
}

export async function applyCloudAgentCompletion(input: {
  runId: string;
  sessionId: string;
  project: string;
  status: Extract<AgentRunStatus, 'completed' | 'failed' | 'cancelled'>;
  prUrl: string | null;
  /** Source branch reported by Cursor for a GitHub issue run. */
  branchName?: string;
  terminalReason?: AgentRunTerminalReason;
  detail?: string;
  dispatchMessageId?: string;
  /** Cursor token usage captured when the run was observed. */
  usage?: Pick<RecordCloudAgentUsageInput, 'modelId' | 'durationMs' | 'resultText' | 'tokens'> | null;
  /**
   * Suite-level outcomes when the run reported them through the structured
   * completion contract. Failing suites never gate PR creation or terminal state.
   */
  checkResults?: RunCheckResult[];
  incompleteAcceptanceCriteria?: string[];
  analysisOnly?: boolean;
}, deps: CloudAgentServiceDeps = defaultDeps): Promise<void> {
  // The Playbook step copies cloudPrUrl when this run is marked terminal.
  // The column has to be set first, or the step stores a null pull request.
  const knownPrUrl = input.prUrl?.trim() || null;
  if (knownPrUrl || input.branchName) {
    await db
      .update(agentRuns)
      .set({
        ...(knownPrUrl ? { cloudPrUrl: knownPrUrl } : {}),
        ...(input.branchName ? { cloudBranchName: input.branchName } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(agentRuns.id, input.runId));
  }
  const terminal = await markTerminal(input.runId, {
    status: input.status,
    terminalReason: input.terminalReason,
    detail: input.detail,
    ...(input.dispatchMessageId ? { dispatchMessageId: input.dispatchMessageId } : {}),
    ...(input.checkResults ? { checkResults: input.checkResults } : {}),
  });
  if (!terminal.ok) return;
  scheduleCloudAgentDispatch();
  await trackCloudAgentSpend({
    runId: input.runId,
    project: input.project,
    status: input.status,
    modelId: input.usage?.modelId,
    durationMs: input.usage?.durationMs,
    resultText: input.usage?.resultText ?? input.detail ?? null,
    tokens: input.usage?.tokens,
  });

  if (terminal.run.devSessionId && terminal.run.devSessionId !== input.sessionId) {
    console.warn('[cloud-agent] completion session mismatch', JSON.stringify({
      runId: input.runId,
      sessionId: input.sessionId,
    }));
    return;
  }

  // Cloud-Agent runs always own devSessionId. The input fallback preserves
  // compatibility for implementation runs created before that field existed.
  const sessionId = terminal.run.devSessionId ?? input.sessionId;
  const session = await db.query.devSessions.findFirst({
    where: and(
      eq(devSessions.id, sessionId),
      eq(devSessions.project, input.project),
    ),
  });
  if (!session) return;

  const terminalSnapshot = backgroundSnapshot(terminal.run.executionSnapshot);
  const provider = terminalSnapshot?.provider;
  const repository = terminalSnapshot?.repository;
  // markTerminal accepts a repeat completion of an already-completed run, so a
  // caller holding an older observation can arrive here with no pull request
  // after another one recorded it. Keep the recorded url rather than clear it.
  const prUrl = input.prUrl
    ?? (session.currentRunId === input.runId ? session.currentRunPrUrl : null);
  let prStatus: HostAgnosticPrStatus = prUrl ? 'open' : 'none';
  if (prUrl && provider && repository) {
    try {
      prStatus = await lookupPullRequestStatus({
        prUrl,
        provider,
        repository,
        project: input.project,
      }, deps);
    } catch (err) {
      console.warn('[cloud-agent] initial PR status lookup failed', JSON.stringify({
        runId: input.runId,
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  const nowIso = new Date().toISOString();
  await db
    .update(agentRuns)
    .set({
      cloudPrUrl: prUrl,
      cloudPrStatus: prStatus,
      updatedAt: nowIso,
    })
    .where(eq(agentRuns.id, input.runId));

  // Only the session's current run writes the handoff. A late callback for an older run must not overwrite it.
  const handoff = session.currentRunId === input.runId
    ? buildRunHandoff({
      status: input.status,
      branchName: input.branchName ?? session.branchName,
      prUrl,
      prStatus,
      replyText: input.usage?.resultText ?? null,
      detail: input.detail ?? null,
    })
    : null;
  await db
    .update(devSessions)
    .set({
      currentRunPrUrl: prUrl,
      currentRunPrStatus: prStatus,
      ...(input.branchName ? { branchName: input.branchName } : {}),
      ...(session.currentRunId === input.runId ? { lastRunHandoff: handoff } : {}),
      updatedAt: nowIso,
    })
    .where(eq(devSessions.id, sessionId));

  if (input.analysisOnly || terminalSnapshot?.cloudAgent?.delivery === 'github-issue') {
    emitTerminal(
      { sessionId, runId: input.runId },
      input.project,
      input.status,
      input.terminalReason ?? null,
    );
    return;
  }

  const summary = computeLeftoverWorkSummary({
    checkResults: terminal.run.checkResults ?? input.checkResults,
    prUrl,
    incompleteAcceptanceCriteria: input.incompleteAcceptanceCriteria,
  });
  const persisted = await deps.persistLeftoverWork({
    sessionId,
    project: input.project,
    summary,
  });

  // ADO appends only when this callback won the leftover_work IS NULL write.
  // Resume clears leftoverWork to null at enqueue so the next terminal run
  // can win again. Clean summaries persist null and never set firstWrite.
  const leftoverWorkItemId = session.workItemId ?? terminalSnapshot?.cloudAgent?.bugWorkItemId ?? null;
  if (persisted.firstWrite && summary && leftoverWorkItemId) {
    await deps.writeLeftoverWorkToAdo({
      sessionId,
      project: input.project,
      workItemId: leftoverWorkItemId,
      runId: input.runId,
      summary,
    });
  }

  emitTerminal(
    { sessionId, runId: input.runId },
    input.project,
    input.status,
    input.terminalReason ?? null,
  );

  if (!prUrl) return;
  const bugWorkItemId = session.workItemId ?? terminalSnapshot?.cloudAgent?.bugWorkItemId ?? null;
  if (!bugWorkItemId) return;
  try {
    if (!provider || !repository) {
      throw new Error('Cloud Agent run is missing work-item repository context');
    }
    const delivery = await deliveryForProject(input.project);
    await writeWorkItemPullRequest({
      provider,
      project: input.project,
      repository,
      prUrl,
      workItemId: bugWorkItemId,
      workItemTitle: terminalSnapshot?.cloudAgent?.workItemTitle ?? null,
      workItemType: terminalSnapshot?.cloudAgent?.workItemType ?? null,
      runId: input.runId,
      sessionId,
      titleBranch: terminalSnapshot?.cloudAgent?.branchName ?? session.branchName ?? null,
      targetBranch: delivery.targetBranch || terminalSnapshot?.cloudAgent?.baseBranch || null,
      requiredReviewers: delivery.requiredReviewers.length
        ? delivery.requiredReviewers
        : terminalSnapshot?.cloudAgent?.requiredReviewers ?? [],
    }, deps);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.error('[cloud-agent] work-item PR write exhausted retries', JSON.stringify({
      runId: input.runId,
      sessionId,
      error,
    }));
    trackEvent('cloud_agent_run.work_item_reference_failed', {
      project: input.project,
      runId: input.runId,
      sessionId,
      error,
    });
  }
}

export async function getCloudAgentRunStatus(
  sessionId: string,
  userId: string,
  deps: CloudAgentServiceDeps = defaultDeps,
  _adoUserToken: string | null = null,
): Promise<CloudAgentRunSummary | null> {
  const session = await db.query.devSessions.findFirst({
    where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
  });
  if (!session?.currentRunId) return null;

  const run = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, session.currentRunId),
  });
  if (!run) return null;
  const skipPullRequest = guidedSkipsPullRequest(run.executionSnapshot);

  if (
    run.lane === 'cloud-agent'
    && run.cloudAgentManaged
    && run.cloudAgentIdentity
    && run.dispatchMessageId
    && !isAgentRunTerminalStatus(run.status)
  ) {
    try {
      const observed = await deps.getCloudAgentRun({
        project: session.project,
        cloudAgentId: run.cloudAgentIdentity,
        cursorRunId: run.dispatchMessageId,
        ...cursorCloudCredentials(run.executionSnapshot),
      });
      const statusSnapshot = backgroundSnapshot(run.executionSnapshot);
      let prUrl = await pullRequestForRun(observed, {
        project: session.project,
        repo: statusSnapshot?.repository ?? null,
        workItemId: statusSnapshot?.cloudAgent?.workItemId ?? session.workItemId ?? null,
        sourceBranch: metaBranchName(run.executionSnapshot) ?? observed.branchName ?? null,
      }, deps);
      if (!prUrl && mapObservedStatus(observed.status) === 'completed') {
        prUrl = await openPullRequestAsPlaybookAuthor({
          id: run.id,
          projectId: session.project,
          executionSnapshot: run.executionSnapshot,
        }, observed, deps);
      }
      const mapped = deliveryStatus(statusSnapshot, observed, prUrl);
      const canonicalBranch = metaBranchName(run.executionSnapshot);
      const pushedBranch = observed.noChanges ? null : observed.branchName ?? run.cloudBranchName;
      if (canonicalBranch && pushedBranch && pushedBranch !== canonicalBranch) {
        console.warn('[cloud-agent] pushed branch does not match the required name', JSON.stringify({
          runId: run.id,
          required: canonicalBranch,
          pushed: pushedBranch,
        }));
      }
      const waitingForPullRequest = !skipPullRequest && awaitingCloudAgentPullRequest({
        status: mapped,
        prUrl,
        noChanges: observed.noChanges,
        branchName: branchAwaitingPullRequest(
          run.executionSnapshot,
          observed.branchName,
          run.cloudBranchName,
        ),
      }) && !(await cloudAgentPullRequestWaitExpired(run));
      if (mapped && isAgentRunTerminalStatus(mapped) && !waitingForPullRequest) {
        const delivery = terminalCloudDelivery(statusSnapshot, mapped, prUrl, observed);
        await applyCloudAgentCompletion({
          runId: run.id,
          sessionId,
          project: session.project,
          ...delivery,
          dispatchMessageId: run.dispatchMessageId,
          usage: usageFromObservation(observed),
          analysisOnly: skipPullRequest,
        }, deps);
        return toRunSummary(
          {
            id: run.id,
            status: delivery.status,
            terminalReason: run.terminalReason as AgentRunTerminalReason | null,
            checkResults: run.checkResults ?? null,
            lastError: delivery.status === 'failed' ? delivery.detail : run.lastError,
            cloudAgentIdentity: run.cloudAgentIdentity,
            cloudBranchName: delivery.branchName ?? run.cloudBranchName,
            executionSnapshot: run.executionSnapshot,
            createdAt: run.createdAt,
          },
          delivery.prUrl,
          cachedPullRequestStatus(delivery.prUrl, null),
          !skipPullRequest,
        );
      }
    } catch (err) {
      if (err instanceof CloudAgentPullRequestDeferred) {
        return toRunSummary(
          {
            id: run.id,
            status: 'running',
            terminalReason: null,
            checkResults: run.checkResults ?? null,
            lastError: null,
            cloudAgentIdentity: run.cloudAgentIdentity,
            executionSnapshot: run.executionSnapshot,
          },
          null,
          'none',
          !skipPullRequest,
        );
      }
      console.warn('[cloud-agent] status refresh failed', JSON.stringify({
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  const prUrl = run.cloudPrUrl ?? session.currentRunPrUrl ?? null;
  let prStatus = cachedPullRequestStatus(
    prUrl,
    run.cloudPrStatus ?? session.currentRunPrStatus,
  );
  if (prUrl && prStatus !== 'merged') {
    try {
      const provider = backgroundSnapshot(run.executionSnapshot)?.provider;
      const repository = backgroundSnapshot(run.executionSnapshot)?.repository;
      if (!provider || !repository) {
        throw new Error('Cloud Agent run is missing repository context for PR status');
      }
      const refreshedStatus = await lookupPullRequestStatus({
        prUrl,
        provider,
        repository,
        project: session.project,
      }, deps);
      if (refreshedStatus !== prStatus) {
        prStatus = refreshedStatus;
        const updatedAt = new Date().toISOString();
        await db
          .update(agentRuns)
          .set({ cloudPrStatus: refreshedStatus, updatedAt })
          .where(eq(agentRuns.id, run.id));
        await db
          .update(devSessions)
          .set({ currentRunPrStatus: refreshedStatus, updatedAt })
          .where(eq(devSessions.id, sessionId));
      }
    } catch (err) {
      console.warn('[cloud-agent] PR status refresh failed', JSON.stringify({
        runId: run.id,
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  return toRunSummary(
    {
      id: run.id,
      status: run.status,
      terminalReason: run.terminalReason as AgentRunTerminalReason | null,
      checkResults: run.checkResults ?? null,
      lastError: run.lastError,
      cloudAgentIdentity: run.cloudAgentIdentity,
      cloudBranchName: run.cloudBranchName,
      executionSnapshot: run.executionSnapshot,
      createdAt: run.createdAt,
    },
    prUrl,
    prStatus,
    !skipPullRequest,
  );
}

export async function getCloudAgentRunHistory(
  sessionId: string,
  userId: string,
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<CloudAgentRunSummary[]> {
  const session = await db.query.devSessions.findFirst({
    where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
  });
  if (!session) {
    throw Object.assign(new Error('Session not found'), { status: 404 });
  }

  const runs = await db
    .select()
    .from(agentRuns)
    .where(and(
      eq(agentRuns.devSessionId, sessionId),
      eq(agentRuns.workflowClass, 'implementation'),
    ))
    .orderBy(desc(agentRuns.createdAt));

  return Promise.all(runs.map(async (run) => {
    const isCurrent = session.currentRunId === run.id;
    const prUrl = run.cloudPrUrl ?? (isCurrent ? session.currentRunPrUrl : null) ?? null;
    let prStatus = cachedPullRequestStatus(
      prUrl,
      run.cloudPrStatus ?? (isCurrent ? session.currentRunPrStatus : null),
    );

    if (prUrl && prStatus !== 'merged') {
      try {
        const provider = backgroundSnapshot(run.executionSnapshot)?.provider;
        const repository = backgroundSnapshot(run.executionSnapshot)?.repository;
        if (!provider || !repository) {
          throw new Error('Cloud Agent run is missing repository context for PR status');
        }
        const refreshedStatus = await lookupPullRequestStatus({
          prUrl,
          provider,
          repository,
          project: session.project,
        }, deps);
        if (refreshedStatus !== prStatus) {
          prStatus = refreshedStatus;
          const updatedAt = new Date().toISOString();
          await db
            .update(agentRuns)
            .set({ cloudPrStatus: refreshedStatus, updatedAt })
            .where(eq(agentRuns.id, run.id));
          if (isCurrent) {
            await db
              .update(devSessions)
              .set({ currentRunPrStatus: refreshedStatus, updatedAt })
              .where(eq(devSessions.id, sessionId));
          }
        }
      } catch (err) {
        console.warn('[cloud-agent] history PR status refresh failed', JSON.stringify({
          runId: run.id,
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    }

    return toRunSummary(run, prUrl, prStatus, !guidedSkipsPullRequest(run.executionSnapshot));
  }));
}

/**
 * Chat of a Cursor cloud agent this user started through Apex. Agents that
 * Apex did not start, and agents another user started, return 404.
 */
export async function getCloudAgentConversationForUser(
  userId: string,
  cloudAgentId: string,
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<CloudAgentConversationRun[]> {
  const [run] = await loadOwnedCloudAgentRuns(userId, cloudAgentId, deps);
  return readCloudAgentConversation({
    cloudAgentId,
    ...cursorCloudCredentials(run.executionSnapshot),
  });
}

/** Apex's runs for one cloud agent the user started, newest first. Throws 404 otherwise. */
async function loadOwnedCloudAgentRuns(
  userId: string,
  cloudAgentId: string,
  deps: CloudAgentServiceDeps,
) {
  const rows = await db
    .select({
      id: agentRuns.id,
      status: agentRuns.status,
      terminalReason: agentRuns.terminalReason,
      checkResults: agentRuns.checkResults,
      lastError: agentRuns.lastError,
      cloudAgentIdentity: agentRuns.cloudAgentIdentity,
      cloudBranchName: agentRuns.cloudBranchName,
      cloudPrUrl: agentRuns.cloudPrUrl,
      cloudPrStatus: agentRuns.cloudPrStatus,
      executionSnapshot: agentRuns.executionSnapshot,
      createdAt: agentRuns.createdAt,
      project: devSessions.project,
      workItemId: devSessions.workItemId,
      currentRunId: devSessions.currentRunId,
      currentRunPrUrl: devSessions.currentRunPrUrl,
      currentRunPrStatus: devSessions.currentRunPrStatus,
    })
    .from(agentRuns)
    .innerJoin(devSessions, eq(agentRuns.devSessionId, devSessions.id))
    .where(and(
      eq(agentRuns.cloudAgentIdentity, cloudAgentId),
      eq(devSessions.authorId, userId),
    ))
    .orderBy(desc(agentRuns.createdAt));
  const project = rows[0]?.project;
  if (!project) {
    throw Object.assign(new Error('Cloud Agent not found'), { status: 404 });
  }
  const enabled = await deps.isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, { userId, project });
  if (!enabled) {
    throw Object.assign(new Error('Cloud Agent not found'), { status: 404 });
  }
  return rows;
}

/**
 * A readable summary of one cloud agent's work, for the My Work run drawer.
 * Uses Apex's own run records, plus the Cursor chat when Cursor can be read.
 */
export async function getCloudAgentContextForUser(
  userId: string,
  cloudAgentId: string,
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<{ markdown: string }> {
  const rows = await loadOwnedCloudAgentRuns(userId, cloudAgentId, deps);

  let conversation: CloudAgentConversationRun[] | null = null;
  try {
    conversation = await readCloudAgentConversation({
      cloudAgentId,
      ...cursorCloudCredentials(rows[0].executionSnapshot),
    });
  } catch (err) {
    console.warn('[cloud-agent] context could not read the Cursor chat', JSON.stringify({
      cloudAgentId,
      error: err instanceof Error ? err.message : String(err),
    }));
  }

  const runs = rows.map((row) => {
    const isCurrent = row.currentRunId === row.id;
    const prUrl = row.cloudPrUrl ?? (isCurrent ? row.currentRunPrUrl : null) ?? null;
    return toRunSummary(
      {
        id: row.id,
        status: row.status,
        terminalReason: row.terminalReason as AgentRunTerminalReason | null,
        checkResults: row.checkResults ?? null,
        lastError: row.lastError,
        cloudAgentIdentity: row.cloudAgentIdentity,
        cloudBranchName: row.cloudBranchName,
        executionSnapshot: row.executionSnapshot,
        createdAt: row.createdAt,
      },
      prUrl,
      cachedPullRequestStatus(
        prUrl,
        row.cloudPrStatus ?? (isCurrent ? row.currentRunPrStatus : null),
      ),
      !guidedSkipsPullRequest(row.executionSnapshot),
    );
  });

  return {
    markdown: buildCloudAgentContextMarkdown({
      cloudAgentId,
      workItemId: rows[0].workItemId,
      project: rows[0].project,
      runs,
      conversation,
    }),
  };
}

export async function getCloudAgentActivityStream(
  sessionId: string,
  userId: string,
  expectedRunId?: string,
  deps: CloudAgentServiceDeps = defaultDeps,
  adoUserToken: string | null = null,
): Promise<AsyncIterable<CloudAgentActivityEvent>> {
  const session = await db.query.devSessions.findFirst({
    where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
  });
  if (!session) {
    throw Object.assign(new Error('Cloud Agent run not found'), { status: 404 });
  }
  const enabled = await deps.isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, {
    userId,
    project: session.project,
  });
  if (!enabled) {
    throw Object.assign(new Error('Cloud Agent run not found'), { status: 404 });
  }
  if (!session.currentRunId) {
    throw Object.assign(new Error('Cloud Agent run not found'), { status: 404 });
  }
  if (expectedRunId && session.currentRunId !== expectedRunId) {
    throw Object.assign(new Error('Cloud Agent run changed'), { status: 409 });
  }

  const run = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, session.currentRunId),
  });
  if (
    !run
    || run.lane !== 'cloud-agent'
    || !run.cloudAgentIdentity
    || !run.dispatchMessageId
  ) {
    throw Object.assign(new Error('Cloud Agent run is not ready to stream'), { status: 409 });
  }

  const source = deps.streamCloudAgentRun({
    project: session.project,
    cloudAgentId: run.cloudAgentIdentity,
    cursorRunId: run.dispatchMessageId,
    ...cursorCloudCredentials(run.executionSnapshot),
  });
  return openPullRequestWhenAgentCompletes(source, async () => {
    await getCloudAgentRunStatus(sessionId, userId, deps, adoUserToken);
  });
}

/**
 * The activity stream's completed status is the Cursor run finishing.
 * Cursor opens the pull request (autoCreatePR). This refresh records that
 * pull request after the completed event is yielded.
 */
async function* openPullRequestWhenAgentCompletes(
  source: AsyncIterable<CloudAgentActivityEvent>,
  openPullRequest: () => Promise<void>,
): AsyncGenerator<CloudAgentActivityEvent> {
  let agentCompleted = false;
  for await (const event of source) {
    if (event.kind === 'status' && event.status === 'completed') {
      agentCompleted = true;
    }
    yield event;
  }
  if (!agentCompleted) return;
  try {
    await openPullRequest();
  } catch (err) {
    console.warn(
      '[cloud-agent] could not open the pull request after the agent completed',
      err instanceof Error ? err.message : String(err),
    );
  }
}

const CANCEL_DETAIL = 'Cancelled by user';

/**
 * A cancel that cannot reach terminal `cancelled` is a no-op for the caller:
 * either another writer already finished the run, or the lifecycle row moved
 * under us. Never overwrite a completed or failed terminal result.
 */
function cancelConflictError(run: { status: string } | null): CloudAgentConflictError {
  if (run && isAgentRunTerminalStatus(run.status)) {
    return new CloudAgentConflictError('The Cloud Agent run is already finished.');
  }
  return new CloudAgentConflictError(
    'The Cloud Agent run could not be cancelled. Refresh and try again.',
  );
}

/**
 * Sends a message into the Cloud Agent run that is still running. Only the
 * developer who started the session may steer it.
 */
export async function steerCloudAgentRun(
  sessionId: string,
  userId: string,
  prompt: string,
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<{ ok: true; outcome: CursorSteerOutcome }> {
  const session = await db.query.devSessions.findFirst({
    where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
  });
  if (!session) {
    const err = new Error('Session not found');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  if (!session.currentRunId) {
    throw new CloudAgentConflictError('No Cloud Agent run to send to.');
  }

  const run = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, session.currentRunId),
  });
  if (!run) {
    const err = new Error('Session not found');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  if (isAgentRunTerminalStatus(run.status)) {
    throw new CloudAgentConflictError('The Cloud Agent run is already finished.');
  }
  if (!run.cloudAgentIdentity || !run.dispatchMessageId) {
    throw new CloudAgentConflictError('The Cloud Agent run has not started yet.');
  }

  const outcome = await (deps.steerCursorCloudAgentRun ?? steerCursorCloudAgentRun)({
    project: session.project,
    cloudAgentId: run.cloudAgentIdentity,
    cursorRunId: run.dispatchMessageId,
    ...cursorCloudCredentials(run.executionSnapshot),
    prompt,
  });
  if (outcome === 'unavailable') {
    throw new CloudAgentConflictError('Your Cursor account cannot send messages to a running cloud agent.');
  }
  return { ok: true, outcome };
}

export async function cancelCloudAgentRun(
  sessionId: string,
  userId: string,
  deps: CloudAgentServiceDeps = defaultDeps,
): Promise<{ ok: true; status: AgentRunStatus }> {
  const session = await db.query.devSessions.findFirst({
    where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
  });
  if (!session) {
    const err = new Error('Session not found');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  if (!session.currentRunId) {
    throw new CloudAgentConflictError('No Cloud Agent run to cancel.');
  }

  const run = await db.query.agentRuns.findFirst({
    where: eq(agentRuns.id, session.currentRunId),
  });
  if (!run) {
    const err = new Error('Session not found');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  if (isAgentRunTerminalStatus(run.status)) {
    throw new CloudAgentConflictError('The Cloud Agent run is already finished.');
  }

  const requested = await requestCancel(run.id);
  if (!requested.ok) {
    throw cancelConflictError(requested.run);
  }
  const credentials = cursorCloudCredentials(run.executionSnapshot);

  // Queued runs are finalized synchronously inside requestCancel. A run that is
  // already terminal here lost a race to another writer. A queued row can
  // already hold a Cursor identity when the status move failed, so stop that
  // agent before returning.
  if (isAgentRunTerminalStatus(requested.run.status)) {
    if (requested.run.status !== 'cancelled') {
      throw cancelConflictError(requested.run);
    }
    if (requested.run.cloudAgentIdentity && requested.run.dispatchMessageId) {
      try {
        await deps.cancelCursorCloudAgentRun({
          project: session.project,
          cloudAgentId: requested.run.cloudAgentIdentity,
          cursorRunId: requested.run.dispatchMessageId,
          ...credentials,
        });
      } catch (err) {
        console.warn('[cloud-agent] vendor cancel request failed', JSON.stringify({
          runId: run.id,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    }
    emitTerminal(
      { sessionId, runId: run.id },
      session.project,
      'cancelled',
      requested.run.terminalReason,
    );
    scheduleCloudAgentDispatch();
    await trackLaunchedCloudAgentSpend(requested.run, session.project, 'cancelled', deps);
    return { ok: true, status: 'cancelled' };
  }

  // Dispatched or running: ask Cursor to stop, then finalize the Apex row
  // without waiting for vendor confirmation.
  let vendorCancelRequested = true;
  if (requested.run.cloudAgentIdentity && requested.run.dispatchMessageId) {
    try {
      await deps.cancelCursorCloudAgentRun({
        project: session.project,
        cloudAgentId: requested.run.cloudAgentIdentity,
        cursorRunId: requested.run.dispatchMessageId,
        ...credentials,
      });
    } catch (err) {
      vendorCancelRequested = false;
      console.warn('[cloud-agent] vendor cancel request failed', JSON.stringify({
        runId: run.id,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }

  const terminal = await markTerminal(run.id, {
    status: 'cancelled',
    terminalReason: 'forced_cancel',
    detail: vendorCancelRequested
      ? CANCEL_DETAIL
      : `${CANCEL_DETAIL} (Cursor cancellation request failed)`,
    ...(requested.run.dispatchMessageId
      ? { dispatchMessageId: requested.run.dispatchMessageId }
      : {}),
  });
  if (!terminal.ok) {
    throw cancelConflictError(terminal.run);
  }

  emitTerminal(
    { sessionId, runId: run.id },
    session.project,
    terminal.run.status,
    terminal.run.terminalReason,
  );
  scheduleCloudAgentDispatch();
  await trackLaunchedCloudAgentSpend(terminal.run, session.project, 'cancelled', deps);
  return { ok: true, status: 'cancelled' };
}
