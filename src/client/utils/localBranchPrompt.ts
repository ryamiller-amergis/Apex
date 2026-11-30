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
  return lines.join('\n');
}
