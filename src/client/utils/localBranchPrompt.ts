/** Branch names Apex creates look like `feature/apex-feat-001-ab12cd`. Anything else is not offered to the shell. */
const SAFE_BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export function isSafeBranchName(branchName: string | null | undefined): branchName is string {
  if (!branchName) return false;
  const trimmed = branchName.trim();
  return trimmed === branchName && SAFE_BRANCH_NAME.test(trimmed) && !trimmed.includes('..');
}

export function buildBranchCheckoutCommands(branchName: string): string {
  return `git fetch origin ${branchName}\ngit checkout ${branchName}`;
}

export interface BranchPromptInput {
  branchName: string;
  title: string;
  workItemId?: number;
  cloudAgentId?: string | null;
  prUrl?: string | null;
  /** The cloud agent's final message. Optional; omitted from the prompt when empty. */
  resultSummary?: string | null;
}

/**
 * The prompt goes into the Cursor deeplink URL, so it stays short. The full
 * report stays in the cloud agent's chat.
 */
export const MAX_RESULT_SUMMARY_CHARS = 1000;

/** One run from `GET /api/dev-workbench/cloud-agents/:id/conversation`. Only the fields read here are typed. */
export interface ConversationRunLike {
  createdAt: number | null;
  turns: unknown[];
}

interface ConversationStepLike {
  type?: string;
  message?: { text?: unknown };
}

interface ConversationTurnLike {
  type?: string;
  turn?: { steps?: ConversationStepLike[] };
}

/**
 * Returns the last assistant message of the newest run, which is the cloud
 * agent's report on its work. Returns null when there is none.
 */
export function latestCloudAgentSummary(runs: ConversationRunLike[]): string | null {
  if (runs.length === 0) return null;
  const newest = runs.reduce((best, run) => ((run.createdAt ?? 0) > (best.createdAt ?? 0) ? run : best));
  const turns = newest.turns as ConversationTurnLike[];
  for (let t = turns.length - 1; t >= 0; t -= 1) {
    const turn = turns[t];
    if (turn?.type !== 'agentConversationTurn') continue;
    const steps = turn.turn?.steps ?? [];
    for (let s = steps.length - 1; s >= 0; s -= 1) {
      const step = steps[s];
      if (step?.type !== 'assistantMessage') continue;
      const text = typeof step.message?.text === 'string' ? step.message.text.trim() : '';
      if (text) return text.length > MAX_RESULT_SUMMARY_CHARS
        ? `${text.slice(0, MAX_RESULT_SUMMARY_CHARS)}…`
        : text;
    }
  }
  return null;
}

/**
 * Kickoff prompt for a local Cursor chat that continues a cloud agent's branch.
 * It points at the work already on the branch; it does not rebuild a context pack.
 */
export function buildBranchContinuePrompt(input: BranchPromptInput): string {
  const lines = [
    `Continue the work a Cursor cloud agent started on branch \`${input.branchName}\`.`,
    ``,
    `Title: ${input.title}`,
  ];
  if (input.workItemId != null) lines.push(`Work item: #${input.workItemId}`);
  if (input.cloudAgentId) lines.push(`Cloud agent: ${input.cloudAgentId}`);
  if (input.prUrl) lines.push(`Pull request: ${input.prUrl}`);
  lines.push(
    ``,
    `1. Run \`git fetch origin ${input.branchName}\` and \`git checkout ${input.branchName}\`.`,
    `2. Read \`git log\` and the diff against the base branch to see what the cloud agent already did.`,
    `3. Continue from that state. Do not start over or recreate files the branch already has.`,
  );
  if (input.resultSummary) {
    lines.push(``, `The cloud agent's final report:`, input.resultSummary);
  }
  return lines.join('\n');
}
