/**
 * Short handoff written when a cloud agent run on a work item finishes. The next
 * run on that item reads it, so it can start from what the last agent did
 * instead of from the design doc alone. No AI call: it keeps the run's status,
 * branch, pull request, and the agent's last reply.
 */

/** The last reply is the main signal, so keep most of it. */
export const RUN_HANDOFF_REPLY_LIMIT = 4_000;
const RUN_HANDOFF_DETAIL_LIMIT = 500;

export interface RunHandoffInput {
  status: 'completed' | 'failed' | 'cancelled';
  branchName: string | null;
  prUrl: string | null;
  prStatus: string | null;
  replyText: string | null;
  detail: string | null;
}

function clip(value: string, limit: number): string {
  if (value.length <= limit) return value;
  return `${value.slice(0, limit).trimEnd()}… (clipped)`;
}

/** Returns null when there is nothing useful to hand over. */
export function buildRunHandoff(input: RunHandoffInput): string | null {
  const lines = [`The previous run ended ${input.status}.`];
  if (input.branchName?.trim()) lines.push(`Branch: \`${input.branchName.trim()}\`.`);
  if (input.prUrl) {
    lines.push(`Pull request: ${input.prUrl} (${input.prStatus ?? 'open'}).`);
  } else if (input.status === 'completed') {
    lines.push('No pull request was opened.');
  }
  const reply = input.replyText?.trim();
  if (reply) {
    lines.push('', 'The agent\'s last reply:', '', clip(reply, RUN_HANDOFF_REPLY_LIMIT));
  } else if (input.detail?.trim()) {
    lines.push('', `Detail: ${clip(input.detail.trim(), RUN_HANDOFF_DETAIL_LIMIT)}`);
  }
  return lines.join('\n');
}

/** Prompt section for a fresh run. Empty when there is no stored handoff. */
export function formatPreviousRunHandoffForPrompt(handoff: string | null | undefined): string {
  const text = handoff?.trim();
  if (!text) return '';
  return [
    'Context from the previous Cloud Agent run on this work item. It is for reference. Check the branch before you rely on it.',
    text,
  ].join('\n\n');
}
