/**
 * My Work cloud-agent adapter. A start is a Cursor SDK cloud agent.
 * Status, activity, and cancel read that same agent. This path does not
 * launch a container job.
 */
import {
  Agent,
  FeatureUnavailableError,
  type ConversationTurn,
  type Run,
  type SDKImage,
  type SDKMessage,
} from '@cursor/sdk';
import type { CursorCloudCredential } from '../../shared/types/agentRunLifecycle';
import type { SkillProvider } from '../../shared/types/projectSettings';
import type { CloudAgentActivityEvent } from '../../shared/types/devWorkbench';
// My Work cloud agents start with Agent.create. The container script
// (run-cli.sh) is not on this path.
// import {
//   cancelCursorContainerCliRun,
//   getCursorContainerCliRun,
//   isContainerAgentId,
//   streamCursorContainerCliRun,
// } from './cursorContainerCliService';
import { resolveGitRemote } from './repoCacheService';

export interface BuildLaunchOptions {
  startingBranch: string;
  branchName: string;
  /** Build agents never open a pull request; true is refused. */
  openPullRequest: boolean;
}

export interface CloudAgentCredentialOptions {
  cursorCredential?: CursorCloudCredential;
}

interface LaunchCloudAgentBase extends CloudAgentCredentialOptions {
  project: string;
  prompt: string;
  /** Required. A blank model is refused before any SDK call. */
  model: string;
  skillProvider: SkillProvider;
  skillRepo: string;
  workItemId?: number;
  workItemTitle?: string;
  initiatorName?: string;
  initiatorEmail?: string;
  /** Configured development skill. The prompt already invokes it. */
  skillName?: string;
  /** Azure DevOps token for the developer who started the run. Used only to open the pull request. */
  adoUserToken?: string | null;
  /** False skips Cursor's autoCreatePR. Implementation runs and site reports leave it on. */
  autoCreatePr?: boolean;
  /** Small screenshots for a site report. The SDK receives the image bytes. */
  images?: SDKImage[];
}

export interface LaunchMyWorkCloudAgentInput extends LaunchCloudAgentBase {
  skillBranch: string;
  /** Planner launches pass false. My Work keeps the default, which opens a pull request. */
  openPullRequest?: boolean;
  build?: undefined;
}

export interface LaunchBuildCloudAgentInput extends LaunchCloudAgentBase {
  skillBranch?: undefined;
  openPullRequest?: undefined;
  build: BuildLaunchOptions;
}

export type LaunchCloudAgentInput = LaunchMyWorkCloudAgentInput | LaunchBuildCloudAgentInput;

export type CloudAgentLaunchRefusalCode =
  | 'model_required'
  | 'build_pull_request_forbidden'
  | 'build_options_invalid'
  | 'starting_branch_ambiguous';

export class CloudAgentLaunchRefusedError extends Error {
  constructor(readonly code: CloudAgentLaunchRefusalCode, message: string) {
    super(message);
    this.name = 'CloudAgentLaunchRefusedError';
  }
}

export interface LaunchCloudAgentResult {
  cloudAgentId: string;
  cursorRunId: string;
  jobName: string;
  branchName?: string;
}

export interface CloudAgentTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface CloudAgentRunObservation {
  status: string;
  prUrl: string | null;
  resultText: string | null;
  branchName?: string | null;
  baseBranch?: string | null;
  summary?: string | null;
  /** The agent changed no files, so no branch was pushed. */
  noChanges?: boolean;
  /** The Cursor run has left the running state. */
  settled?: boolean;
  /** Model the Cursor run reported. Absent until the handle has one. */
  modelId?: string | null;
  durationMs?: number | null;
  /** Cumulative tokens. Absent when Cursor reported none. */
  usage?: CloudAgentTokenUsage | null;
  /**
   * Cursor has finished the agent turn. Git metadata can still be missing, which
   * keeps status as running until a pull request is found.
   */
  agentFinished?: boolean;
}

export function toCloudRepoUrl(remoteUrl: string): string {
  return remoteUrl.replace(/\.git$/i, '');
}

function buildGitHubCloudRepoUrl(skillRepo: string): string {
  const slash = skillRepo.indexOf('/');
  const configuredOrg = process.env.GITHUB_ORG?.trim() || '';
  const org = slash > 0 ? skillRepo.slice(0, slash).trim() : configuredOrg;
  const repository = slash > 0 ? skillRepo.slice(slash + 1).trim() : skillRepo.trim();
  if (!org || !repository) {
    throw new Error(
      'GitHub repo must be owner/name (e.g. amergis/Apex) or set GITHUB_ORG for repo-only values.',
    );
  }
  return `https://github.com/${encodeURIComponent(org)}/${encodeURIComponent(repository)}`;
}

/** Public HTTPS URL Cursor clones. No local credentials. */
export function buildCloudRepoUrl(
  skillProvider: SkillProvider,
  project: string,
  skillRepo: string,
): string {
  if (skillProvider === 'github') {
    return buildGitHubCloudRepoUrl(skillRepo);
  }
  const remote = resolveGitRemote(skillProvider, project, skillRepo);
  return toCloudRepoUrl(remote.url);
}

/** Azure DevOps and existing runs keep the user key. Never fall back for GitHub playbook runs. */
function cursorCloudApiKey(credential: CursorCloudCredential | undefined): string {
  const setting = credential === 'github-playbook-service'
    ? 'CURSOR_GITHUB_PLAYBOOK_SERVICE_API_KEY'
    : 'CURSOR_USER_LEVEL_API_KEY';
  const apiKey = process.env[setting]?.trim();
  if (!apiKey) {
    throw new Error(`${setting} is not set on the server.`);
  }
  return apiKey;
}

interface CloudRunReference extends CloudAgentCredentialOptions {
  project: string;
  cloudAgentId: string;
  cursorRunId: string;
}

function loadCloudRun(input: CloudRunReference): Promise<Run> {
  return Agent.getRun(input.cursorRunId, {
    runtime: 'cloud',
    agentId: input.cloudAgentId,
    apiKey: cursorCloudApiKey(input.cursorCredential),
  });
}

function isTerminalStatus(status: Run['status']): boolean {
  return status === 'finished' || status === 'error' || status === 'cancelled';
}

function reportedUsage(run: Run): CloudAgentTokenUsage | null {
  const usage = run.usage;
  if (!usage) return null;
  const total = usage.inputTokens
    + usage.outputTokens
    + usage.cacheReadTokens
    + usage.cacheWriteTokens;
  if (total <= 0) return null;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  };
}

// function containerExecutionName(cloudAgentId: string, cursorRunId: string): string {
//   if (isContainerAgentId(cursorRunId)) {
//     return cursorRunId.slice('container-agent-'.length);
//   }
//   if (cursorRunId.trim()) return cursorRunId.trim();
//   return cloudAgentId.slice('container-agent-'.length);
// }

export function observeCloudRun(run: Run): CloudAgentRunObservation {
  const gitKnown = run.git != null;
  const branches = run.git?.branches ?? [];
  const withPr = branches.find((branch) => branch.prUrl);
  const withBranch = branches.find((branch) => branch.branch);
  const prUrl = withPr?.prUrl ?? null;
  const branchName = withBranch?.branch ?? withPr?.branch ?? null;
  const resultText = run.status === 'error'
    ? (run.error?.message ?? run.result ?? null)
    : (run.result ?? null);
  const agentFinished = run.status === 'finished';
  const gitPending = agentFinished && !gitKnown;
  return {
    status: gitPending ? 'running' : run.status,
    prUrl,
    resultText,
    branchName,
    baseBranch: null,
    summary: run.result ?? null,
    noChanges: agentFinished && gitKnown && !branchName && !prUrl,
    settled: isTerminalStatus(run.status) && !gitPending,
    modelId: run.model?.id ?? null,
    durationMs: run.durationMs ?? null,
    usage: reportedUsage(run),
    agentFinished,
  };
}

interface ResolvedLaunchTarget {
  model: string;
  startingRef: string;
  autoCreatePR: boolean;
  prompt: string;
}

function resolveLaunchTarget(input: LaunchCloudAgentInput): ResolvedLaunchTarget {
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!model) {
    throw new CloudAgentLaunchRefusedError('model_required', 'Cloud Agent launch refused: no model was given.');
  }
  if (!input.build) {
    return {
      model,
      startingRef: input.skillBranch,
      autoCreatePR: input.openPullRequest !== false && input.autoCreatePr !== false,
      prompt: input.prompt,
    };
  }

  const { build } = input;
  if (input.skillBranch !== undefined) {
    throw new CloudAgentLaunchRefusedError(
      'starting_branch_ambiguous',
      'Cloud Agent launch refused: a build launch must not also pass a skill branch.',
    );
  }
  if (build.openPullRequest !== false) {
    throw new CloudAgentLaunchRefusedError(
      'build_pull_request_forbidden',
      'Cloud Agent launch refused: build agents never open a pull request.',
    );
  }
  const startingBranch = typeof build.startingBranch === 'string' ? build.startingBranch.trim() : '';
  const branchName = typeof build.branchName === 'string' ? build.branchName.trim() : '';
  if (!startingBranch || !branchName) {
    throw new CloudAgentLaunchRefusedError(
      'build_options_invalid',
      'Cloud Agent launch refused: a build launch needs a starting branch and a branch name.',
    );
  }
  // The SDK has no option that names the pushed branch, so the prompt carries it.
  return {
    model,
    startingRef: startingBranch,
    autoCreatePR: false,
    prompt: `${input.prompt}\n\nWork on branch \`${branchName}\` and no other branch.`,
  };
}

export async function launchCloudAgent(
  input: LaunchCloudAgentInput,
): Promise<LaunchCloudAgentResult> {
  const target = resolveLaunchTarget(input);
  const repoUrl = buildCloudRepoUrl(input.skillProvider, input.project, input.skillRepo);
  const agent = await Agent.create({
    apiKey: cursorCloudApiKey(input.cursorCredential),
    model: { id: target.model },
    name: input.workItemTitle,
    cloud: {
      repos: [{ url: repoUrl, startingRef: target.startingRef }],
      autoCreatePR: target.autoCreatePR,
      // User keys open the pull request as the key owner. On GitHub, the
      // Cursor GitHub App is the shared identity. Azure DevOps has no
      // equivalent, so those pull requests are opened later as the Apex user.
      ...(input.skillProvider === 'github' && target.autoCreatePR
        ? { openAsCursorGithubApp: true }
        : {}),
    },
  });
  try {
    const run = await agent.send(
      input.images?.length
        ? { text: target.prompt, images: input.images }
        : target.prompt,
    );
    return {
      cloudAgentId: agent.agentId,
      cursorRunId: run.id,
      jobName: 'cursor-sdk',
    };
  } finally {
    await agent[Symbol.asyncDispose]().catch((err) => {
      console.warn(
        '[cloud-agent] could not dispose the Cursor agent handle',
        err instanceof Error ? err.message : err,
      );
    });
  }
}

/**
 * Sends one more turn to a cloud agent that already exists. The agent keeps
 * its conversation, so the turn does not rebuild the context from scratch.
 */
export async function sendFollowUpToCloudAgent(input: {
  cloudAgentId: string;
  prompt: string;
  model: string;
} & CloudAgentCredentialOptions): Promise<LaunchCloudAgentResult> {
  const agent = await Agent.resume(input.cloudAgentId, {
    apiKey: cursorCloudApiKey(input.cursorCredential),
    model: { id: input.model },
  });
  try {
    const run = await agent.send(input.prompt);
    return {
      cloudAgentId: agent.agentId,
      cursorRunId: run.id,
      jobName: 'cursor-sdk',
    };
  } finally {
    await agent[Symbol.asyncDispose]().catch((err) => {
      console.warn(
        '[cloud-agent] could not dispose the resumed Cursor agent handle',
        err instanceof Error ? err.message : err,
      );
    });
  }
}

export interface CloudAgentConversationRun {
  runId: string;
  status: string;
  createdAt: number | null;
  turns: ConversationTurn[];
  /** The run's final result from Cursor. It does not depend on replaying the chat. */
  resultText?: string | null;
}

/**
 * Reads the chat of a cloud agent's most recent runs. Callers must check that
 * the user may read this agent before calling.
 */
export async function readCloudAgentConversation(input: {
  cloudAgentId: string;
  limit?: number;
} & CloudAgentCredentialOptions): Promise<CloudAgentConversationRun[]> {
  const page = await Agent.listRuns(input.cloudAgentId, {
    runtime: 'cloud',
    apiKey: cursorCloudApiKey(input.cursorCredential),
    limit: input.limit ?? 10,
  });
  const runs: CloudAgentConversationRun[] = [];
  for (const run of page.items) {
    if (!run.supports('conversation')) continue;
    runs.push({
      runId: run.id,
      status: run.status,
      createdAt: run.createdAt ?? null,
      turns: await run.conversation(),
      resultText: run.result?.trim() || null,
    });
  }
  return runs;
}

export async function getCloudAgentRun(input: CloudRunReference): Promise<CloudAgentRunObservation> {
  // if (isContainerAgentId(input.cloudAgentId)) {
  //   return getCursorContainerCliRun(containerExecutionName(input.cloudAgentId, input.cursorRunId));
  // }
  const run = await loadCloudRun(input);
  return observeCloudRun(run);
}

function clip(value: string, max: number): string {
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

/** Reply and thinking chunks keep a leading or trailing space so the log can join them. */
function streamChunk(value: string, max: number): string {
  const collapsed = value.replace(/\s+/g, ' ');
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1)}…`;
}

/** One Cursor SDK stream message becomes one drawer row. */
export function sdkMessageToActivity(
  message: SDKMessage,
  index: number,
): CloudAgentActivityEvent | null {
  switch (message.type) {
    case 'assistant': {
      const text = message.message.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map((block) => block.text)
        .join('');
      if (!text.trim()) return null;
      return {
        id: `assistant:${message.run_id}:${index}`,
        kind: 'assistant',
        title: 'Assistant',
        detail: streamChunk(text, 500),
      };
    }
    case 'thinking':
      if (!message.text.trim()) return null;
      return {
        id: `thinking:${message.run_id}:${index}`,
        kind: 'thinking',
        title: 'Thinking',
        detail: streamChunk(message.text, 500),
      };
    case 'tool_call':
      return {
        id: `tool:${message.call_id}:${message.status}`,
        kind: 'tool',
        title: message.name,
        detail: message.status === 'error' ? 'Failed' : message.status === 'completed' ? 'Completed' : 'Running',
        status: message.status === 'error' ? 'failed' : message.status,
      };
    case 'status':
      return {
        id: `status:${message.run_id}:${message.status}:${index}`,
        kind: 'status',
        title: message.message?.trim() || message.status,
        status: message.status === 'ERROR' ? 'failed' : message.status === 'CANCELLED' ? 'cancelled' : message.status === 'FINISHED' ? 'completed' : 'running',
      };
    case 'task':
      if (!message.text?.trim()) return null;
      return {
        id: `task:${message.run_id}:${index}`,
        kind: 'task',
        title: clip(message.text, 200),
      };
    default:
      return null;
  }
}

export async function* streamCloudAgentRun(input: CloudRunReference): AsyncGenerator<CloudAgentActivityEvent> {
  // if (isContainerAgentId(input.cloudAgentId)) {
  //   yield* streamCursorContainerCliRun(
  //     containerExecutionName(input.cloudAgentId, input.cursorRunId),
  //   );
  //   return;
  // }
  const run = await loadCloudRun(input);
  if (!run.supports('stream')) {
    throw new Error(run.unsupportedReason('stream') ?? 'This Cursor run cannot be streamed.');
  }
  // A transient error ends the SDK stream. Reopen it a few times. A reopened
  // stream replays the run from the start, as the client already expects, so
  // the messages handled before the error are skipped. Event ids stay the same.
  let handled = 0;
  for (let attempt = 1; ; attempt += 1) {
    let replayed = 0;
    try {
      for await (const message of run.stream()) {
        replayed += 1;
        if (replayed <= handled) continue;
        const event = sdkMessageToActivity(message, handled);
        handled += 1;
        if (event) yield event;
      }
      return;
    } catch (err) {
      if (attempt >= STREAM_REOPEN_ATTEMPTS) throw err;
      console.warn('[cloud-agent] run stream failed; reopening', JSON.stringify({
        cursorRunId: input.cursorRunId,
        attempt,
        error: err instanceof Error ? err.message : String(err),
      }));
      await new Promise((resolve) => setTimeout(resolve, STREAM_REOPEN_DELAY_MS * attempt));
    }
  }
}

const STREAM_REOPEN_ATTEMPTS = 3;
const STREAM_REOPEN_DELAY_MS = 1000;

export async function cancelCursorCloudAgentRun(input: CloudRunReference): Promise<void> {
  // if (isContainerAgentId(input.cloudAgentId)) {
  //   await cancelCursorContainerCliRun(
  //     containerExecutionName(input.cloudAgentId, input.cursorRunId),
  //   );
  //   return;
  // }
  const run = await loadCloudRun(input);
  if (!run.supports('cancel')) {
    throw new Error(run.unsupportedReason('cancel') ?? 'This Cursor run cannot be cancelled.');
  }
  await run.cancel();
}

/**
 * What Cursor did with a message sent into a running cloud run.
 * - delivered: the running turn took it.
 * - queued: Cursor started it as the next follow-up run.
 * - not_delivered: the turn could not take it; send it again once the run ends.
 * - unavailable: the Cursor account cannot steer cloud runs.
 */
export type CursorSteerOutcome = 'delivered' | 'queued' | 'not_delivered' | 'unavailable';

export async function steerCursorCloudAgentRun(input: CloudRunReference & {
  prompt: string;
}): Promise<CursorSteerOutcome> {
  const run = await loadCloudRun(input);
  // The SDK types `steer` as optional and `supports()` does not list it, so check the method itself.
  if (typeof run.steer !== 'function') return 'unavailable';
  try {
    const outcome = await run.steer(input.prompt);
    if (outcome === 'complete_delivered') return 'delivered';
    if (outcome === 'revert_to_followup') return 'not_delivered';
    return 'queued';
  } catch (err) {
    if (err instanceof FeatureUnavailableError) return 'unavailable';
    throw err;
  }
}
