/**
 * Formal Agent Run Lifecycle vocabulary (FEAT-001).
 * Human-readable labels are rendered downstream in FEAT-006 (TBI-008).
 */

import type { DurableInteractiveTurnSpecification } from './durableInteractiveTurn';
import type { CursorModelParam, EffortLevel } from './effort';
import type { PlaybookAgentRunPolicy } from './playbookExecutionCapability';
import type { SkillProvider } from './projectSettings';

export type AgentRunStatus =
  | 'queued'
  | 'dispatched'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled';

/**
 * Run lane for dispatched runs; NULL = legacy in-process.
 * - `background`: bounded ephemeral worker lane on the ai-runs-background Service Bus queue.
 * - `ai-runs-interactive`: warm Dapr virtual-actor lane on ACA (FEAT-007); never Service Bus.
 * - `cloud-agent`: vendor-executed Cloud Agent implementation run; never an Apex worker lane.
 */
export type AgentRunLane = 'background' | 'ai-runs-interactive' | 'cloud-agent';

/**
 * Closed workflow classification on agent_runs. NULL preserves legacy generation rows.
 */
export type AgentRunWorkflowClass = 'generation' | 'implementation' | 'build-task';

/**
 * Closed terminal-reason set stored alongside domain status
 * `completed | failed | cancelled` (domain contract unchanged).
 */
export type AgentRunTerminalReason =
  | 'worker_lost'
  | 'progress_timeout'
  | 'queue_ttl'
  /** Dispatch accepted but the worker never reported; see the reaper dispatch TTL. */
  | 'dispatch_ttl'
  | 'forced_cancel'
  | 'cloud_agent_timeout';

export type AgentRunCancelState = 'requested' | 'acknowledged' | 'completed';

/** Pre-PR quality check reported by a Cloud Agent run (FEAT-003 TBI-005). */
export type RunCheckKind = 'unit' | 'e2e' | 'wcag';

export type RunCheckOutcome = 'passed' | 'failed';

/**
 * One suite-level check outcome captured when a run reaches a terminal state.
 * Suite granularity only — no raw test output, stack traces, or log excerpts.
 */
export interface RunCheckResult {
  kind: RunCheckKind;
  outcome: RunCheckOutcome;
}

/** Credential selection only. The key stays in the server's secret configuration. */
export type CursorCloudCredential = 'github-playbook-service';

/** Frozen at enqueue; never mutated (PBI-001 AC-d). */
export interface ExecutionSnapshot {
  prompt: string;
  model: string;
  /** Reasoning effort frozen at thread kickoff; omitted to use the SDK/model default. */
  effort?: EffortLevel;
  /** Resolved Cursor SDK model parameters frozen on App Service. */
  modelParams?: ReadonlyArray<CursorModelParam>;
  /**
   * Writable Agent cwd (`.ai-pilot` scratch/outputs). For PRD/design-doc this is
   * the thin thread workspace — not a full repo clone.
   */
  workspaceRef: string;
  /**
   * Optional pinned shared read checkout for native repo tools. When set, the
   * worker opens LocalCheckoutReader here and must not treat workspaceRef as
   * the git tree. Omitted for legacy full-clone snapshots.
   */
  checkoutRef?: string;
  /**
   * Optional bare-mirror path for Stage 6 native reads. When set with
   * `groundedSha`, the worker opens BareRepoReader instead of a working tree.
   */
  mirrorRef?: string;
  /** SHA pinned for `mirrorRef` / BareRepoReader. */
  groundedSha?: string;
  /** Repository name for BareRepoReader / HTTP identity. */
  repository?: string;
  /** Provider for BareRepoReader / HTTP identity (`ado` | `github`). */
  provider?: SkillProvider;
  /**
   * Frozen when a developer starts a cloud-agent run. Used to open the pull
   * request as that developer once the container has pushed a branch.
   */
  cloudAgent?: {
    /** Absent on guided jobs, which do not have an Azure DevOps work item. */
    workItemId?: number;
    workItemTitle?: string;
    /** Used to give the pull request title a professional, non-slug form. */
    workItemType?: string;
    /** Cloud Agent branch: bug/<id>-<name> for a bug, otherwise a type prefix. */
    branchName?: string;
    /** Branch the work is cut from and the pull request merges into. */
    baseBranch: string;
    requiredReviewers?: string[];
    initiatorName?: string;
    initiatorEmail?: string;
    /** Configured development skill, invoked as `/name` by the container CLI. */
    skillName?: string;
    /**
     * `guided` jobs and GitHub issue Playbook steps have no Azure DevOps work item.
     * Omitted on older runs, which stay implementation runs.
     */
    delivery?: 'implementation' | 'guided' | 'github-issue';
    /** Keep the launch credential for later reads and cancellation. Absent for legacy runs. */
    cursorCredential?: CursorCloudCredential;
    /**
     * Guided site reports set this so Cursor opens a pull request.
     * Older guided runs omit it and stay analysis-only.
     */
    opensPullRequest?: boolean;
    guidedJobId?: string;
    /**
     * Cursor cloud agent this run continues instead of creating a new one.
     * Set only on a resume with the same skill and model, so the agent keeps
     * the context it already has.
     */
    reuseCloudAgentId?: string;
    /** Short continuation message sent to `reuseCloudAgentId`. */
    followUpPrompt?: string;
    /** The person's task text for a guided job. */
    task?: string;
    /** Extra instructions the developer added when starting or retrying this run. */
    customPrompt?: string;
    /** Small screenshots attached to a site report. */
    images?: Array<{ name: string; mimeType: string; data: string }>;
    /** Bug created for a site report. Kept off dev_sessions.work_item_id so the report stays listed. */
    bugWorkItemId?: number;
    bugUrl?: string;
    /**
     * App Service instance that holds the developer's ADO token in memory.
     * Other instances wait before claiming the run so the pull request opens
     * as the developer.
     */
    userTokenInstance?: string;
    /**
     * Set by Playbook runs: Apex, not Cursor, opens the pull request, using this
     * user's saved Azure DevOps token, so the Playbook author is its creator.
     */
    pullRequestAuthorId?: string;
    /**
     * First time the run was seen finished with a pushed branch but no
     * autoCreatePR url. Bounds how long the run waits for that url.
     */
    pullRequestPendingSince?: string;
  };
  workflowClass: string;
  skillPath: string;
  /** Frozen Skill markdown for background Playbook execution. */
  skillContent?: string;
  /** SHA-256 of skillContent; workers verify it before starting Cursor. */
  skillSha256?: string;
  projectId: string;
  threadId: string;
  /** Present on new Playbook agent runs; legacy queued snapshots may omit it. */
  playbookAgentPolicy?: PlaybookAgentRunPolicy;
  /** Forwarded on every SDK send (`idempotencyKey` in 1.4.0); resolved by App Service. */
  requestId?: string;
  /** Explicit built-in tool allowlist (`null` keeps the standard toolset). */
  toolAllowlist?: readonly string[] | null;
  /** Explicit built-in tool disallow list. */
  disallowedTools?: readonly string[];
  /** Explicit Cursor setting sources (for example `[]` or `['project']`). */
  settingSources?: readonly string[];
  /** Explicit sandbox decision (`omitSandbox` preserves legacy non-interview interactive behavior). */
  sandbox?: Readonly<{ enabled: boolean; omitSandbox?: boolean }>;
}

export type AgentRunExecutionSnapshot =
  | ExecutionSnapshot
  | DurableInteractiveTurnSpecification;

/** Accessible label map for lifecycle statuses (PBI-001 a11y NFR). */
export const AGENT_RUN_STATUS_LABELS: Record<AgentRunStatus, string> = {
  queued: 'Queued — waiting for available worker',
  dispatched: 'Starting…',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export const AGENT_RUN_TERMINAL_STATUSES: ReadonlySet<AgentRunStatus> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

export const AGENT_RUN_TERMINAL_REASONS: ReadonlySet<AgentRunTerminalReason> = new Set([
  'worker_lost',
  'progress_timeout',
  'queue_ttl',
  'dispatch_ttl',
  'forced_cancel',
  'cloud_agent_timeout',
]);

export function isAgentRunTerminalStatus(status: string): status is Extract<
  AgentRunStatus,
  'completed' | 'failed' | 'cancelled'
> {
  return AGENT_RUN_TERMINAL_STATUSES.has(status as AgentRunStatus);
}

export function isAgentRunTerminalReason(value: string): value is AgentRunTerminalReason {
  return AGENT_RUN_TERMINAL_REASONS.has(value as AgentRunTerminalReason);
}

/**
 * Type guard verifying that an execution specification carries explicit
 * App Service-resolved Cursor execution fields (`v2-worker-no-policy` rule 5).
 */
export function hasExplicitCursorExecutionFields(
  value: unknown,
): value is {
  requestId: string;
  toolAllowlist: readonly string[] | null;
  disallowedTools: readonly string[];
  settingSources: readonly string[];
  sandbox: Readonly<{ enabled: boolean; omitSandbox?: boolean }>;
} {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.requestId !== 'string' || candidate.requestId.trim().length === 0) {
    return false;
  }
  if (
    candidate.toolAllowlist !== null
    && !(
      Array.isArray(candidate.toolAllowlist)
      && candidate.toolAllowlist.every((entry) => typeof entry === 'string')
    )
  ) {
    return false;
  }
  if (
    !Array.isArray(candidate.disallowedTools)
    || !candidate.disallowedTools.every((entry) => typeof entry === 'string')
  ) {
    return false;
  }
  if (
    !Array.isArray(candidate.settingSources)
    || !candidate.settingSources.every((entry) => typeof entry === 'string')
  ) {
    return false;
  }
  if (!candidate.sandbox || typeof candidate.sandbox !== 'object') return false;
  const sandbox = candidate.sandbox as Record<string, unknown>;
  if (typeof sandbox.enabled !== 'boolean') return false;
  if (sandbox.omitSandbox !== undefined && typeof sandbox.omitSandbox !== 'boolean') {
    return false;
  }
  return true;
}
