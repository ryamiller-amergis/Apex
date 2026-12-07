/**
 * Turns one Cursor cloud agent's chat and Apex's run records into a short
 * Markdown block a person can read, or paste into another agent chat.
 *
 * No AI call: it keeps the first request, any follow-ups, and the last reply
 * of each Cursor run, and clips long text.
 */
import type { CloudAgentRunSummary } from '../../shared/types/devWorkbench';
import type { CloudAgentConversationRun } from './cursorCloudAgentClient';

/** The kickoff prompt carries the whole design context, so keep only its start. */
const FIRST_REQUEST_LIMIT = 1_500;
const FOLLOW_UP_LIMIT = 600;
const FINAL_REPLY_LIMIT = 4_000;
const MAX_FOLLOW_UPS_PER_RUN = 5;
const ERROR_LIMIT = 500;

export interface CloudAgentContextInput {
  cloudAgentId: string;
  workItemId: number | null;
  project: string;
  /** Apex's records for this agent, newest first. */
  runs: CloudAgentRunSummary[];
  /** Chat read from Cursor; null when Cursor could not be read. */
  conversation: CloudAgentConversationRun[] | null;
}

interface RunChat {
  requests: string[];
  finalReply: string | null;
  toolCalls: number;
}

function clip(value: string, limit: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= limit) return trimmed;
  return `${trimmed.slice(0, limit).trimEnd()}… (clipped)`;
}

function quote(value: string): string {
  return value
    .split(/\r?\n/)
    .map((line) => `> ${line}`.trimEnd())
    .join('\n');
}

function readRunChat(run: CloudAgentConversationRun): RunChat {
  const requests: string[] = [];
  let finalReply: string | null = null;
  let toolCalls = 0;
  for (const entry of run.turns) {
    if (entry.type !== 'agentConversationTurn') continue;
    const userText = entry.turn.userMessage?.text.trim();
    if (userText) requests.push(userText);
    for (const step of entry.turn.steps) {
      if (step.type === 'toolCall') {
        toolCalls += 1;
      } else if (step.type === 'assistantMessage' && step.message.text.trim()) {
        finalReply = step.message.text;
      }
    }
  }
  return { requests, finalReply, toolCalls };
}

function formatDate(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.getTime() <= 0) return null;
  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function describeApexRun(run: CloudAgentRunSummary): string {
  const parts = [formatDate(run.createdAt), run.status];
  if (run.branchName) parts.push(`branch \`${run.branchName}\``);
  if (run.prUrl) parts.push(`PR ${run.prUrl} (${run.prStatus})`);
  else if (run.finishedWithoutPr) parts.push('finished without a PR');
  if (run.failingChecks.length > 0) parts.push(`failing checks: ${run.failingChecks.join(', ')}`);
  if (run.lastError) parts.push(`error: ${clip(run.lastError.replace(/\s+/g, ' '), ERROR_LIMIT)}`);
  return `- ${parts.filter(Boolean).join(' · ')}`;
}

function describeChatRun(run: CloudAgentConversationRun, index: number, total: number): string[] {
  const chat = readRunChat(run);
  const heading = [`Run ${index + 1} of ${total}`, run.status, formatDate(run.createdAt)]
    .filter(Boolean)
    .join(' · ');
  const lines = [`### ${heading}`, ''];
  // Cursor replays the chat from its event stream, which can come back empty. The run's own result is the fallback.
  const resultText = run.resultText?.trim() || null;
  const finalText = chat.finalReply ?? resultText;

  if (chat.requests.length === 0 && !finalText) {
    lines.push('Cursor returned no messages to replay for this run.', '');
    return lines;
  }
  if (chat.requests.length === 0) {
    lines.push('Cursor returned no messages to replay, so the run result is shown.', '');
  }

  if (chat.requests[0]) {
    lines.push('**Asked**', '', quote(clip(chat.requests[0], FIRST_REQUEST_LIMIT)), '');
  }
  const followUps = chat.requests.slice(1);
  if (followUps.length > 0) {
    lines.push('**Follow-ups**', '');
    for (const text of followUps.slice(0, MAX_FOLLOW_UPS_PER_RUN)) {
      lines.push(`- ${clip(text.replace(/\s+/g, ' '), FOLLOW_UP_LIMIT)}`);
    }
    if (followUps.length > MAX_FOLLOW_UPS_PER_RUN) {
      lines.push(`- …and ${followUps.length - MAX_FOLLOW_UPS_PER_RUN} more`);
    }
    lines.push('');
  }
  if (finalText) {
    const label = chat.finalReply ? '**Last reply**' : '**Run result**';
    lines.push(label, '', quote(clip(finalText, FINAL_REPLY_LIMIT)), '');
  }
  if (chat.toolCalls > 0) {
    lines.push(`Tool calls: ${chat.toolCalls}`, '');
  }
  return lines;
}

export function buildCloudAgentContextMarkdown(input: CloudAgentContextInput): string {
  const newest = input.runs[0];
  const branch = input.runs.find((run) => run.branchName)?.branchName ?? null;
  const prRun = input.runs.find((run) => run.prUrl);

  const lines: string[] = [
    '# Cloud agent context',
    '',
    `- Cursor cloud agent: \`${input.cloudAgentId}\``,
    `- Work item: ${input.workItemId !== null ? `#${input.workItemId}` : 'not linked'} (${input.project})`,
  ];
  if (newest) lines.push(`- Latest status: ${newest.status}`);
  if (branch) lines.push(`- Branch: \`${branch}\``);
  if (prRun?.prUrl) lines.push(`- Pull request: ${prRun.prUrl} (${prRun.prStatus})`);
  lines.push('');

  if (input.runs.length > 0) {
    lines.push('## Apex runs', '', ...input.runs.map(describeApexRun), '');
  }

  lines.push('## Chat', '');
  if (input.conversation === null) {
    lines.push('Cursor could not be read for this agent, so only Apex\'s run records are shown above.', '');
  } else if (input.conversation.length === 0) {
    lines.push('Cursor returned no chat for this agent.', '');
  } else {
    const ordered = [...input.conversation].sort(
      (a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0),
    );
    ordered.forEach((run, index) => {
      lines.push(...describeChatRun(run, index, ordered.length));
    });
  }

  return `${lines.join('\n').trimEnd()}\n`;
}
