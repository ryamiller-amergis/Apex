import { buildCloudAgentContextMarkdown } from '../services/cloudAgentContextSummary';
import type { CloudAgentRunSummary } from '../../shared/types/devWorkbench';
import type { CloudAgentConversationRun } from '../services/cursorCloudAgentClient';

function apexRun(overrides: Partial<CloudAgentRunSummary> = {}): CloudAgentRunSummary {
  return {
    runId: 'run-1',
    status: 'completed',
    cloudAgentId: 'bc-1',
    branchName: 'feature/apex-42',
    createdAt: '2026-09-28T14:00:00.000Z',
    prUrl: 'https://example.test/pr/7',
    prStatus: 'open',
    finishedWithoutPr: false,
    terminalReason: null,
    checkResults: null,
    failingChecks: [],
    lastError: null,
    ...overrides,
  };
}

function chatRun(
  runId: string,
  createdAt: number,
  turns: unknown[],
): CloudAgentConversationRun {
  return { runId, status: 'finished', createdAt, turns: turns as CloudAgentConversationRun['turns'] };
}

function agentTurn(userText: string | undefined, steps: unknown[]) {
  return {
    type: 'agentConversationTurn',
    turn: { ...(userText !== undefined ? { userMessage: { text: userText } } : {}), steps },
  };
}

const reply = (text: string) => ({ type: 'assistantMessage', message: { text } });
const tool = () => ({ type: 'toolCall', message: {} });

describe('buildCloudAgentContextMarkdown', () => {
  it('lists the agent, work item, branch and pull request at the top', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: 42,
      project: 'MaxView',
      runs: [apexRun()],
      conversation: [],
    });

    expect(markdown).toContain('# Cloud agent context');
    expect(markdown).toContain('- Cursor cloud agent: `bc-1`');
    expect(markdown).toContain('- Work item: #42 (MaxView)');
    expect(markdown).toContain('- Branch: `feature/apex-42`');
    expect(markdown).toContain('- Pull request: https://example.test/pr/7 (open)');
    expect(markdown).toContain('Cursor returned no chat for this agent.');
  });

  it('keeps the request, follow-ups, last reply and tool count for each Cursor run, oldest first', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: 42,
      project: 'MaxView',
      runs: [apexRun()],
      conversation: [
        chatRun('run-b', 2_000, [
          agentTurn('Fix the second thing', [reply('Done with the second thing')]),
        ]),
        chatRun('run-a', 1_000, [
          agentTurn('Build the first thing', [tool(), tool(), reply('Working on it'), reply('First thing built')]),
          agentTurn('Also add a test', [reply('Test added')]),
        ]),
      ],
    });

    expect(markdown.indexOf('Build the first thing')).toBeLessThan(markdown.indexOf('Fix the second thing'));
    expect(markdown).toContain('### Run 1 of 2');
    expect(markdown).toContain('> Build the first thing');
    expect(markdown).toContain('- Also add a test');
    expect(markdown).toContain('> Test added');
    expect(markdown).not.toContain('Working on it');
    expect(markdown).toContain('Tool calls: 2');
  });

  it('clips a very long kickoff prompt', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: null,
      project: 'MaxView',
      runs: [],
      conversation: [chatRun('run-a', 1, [agentTurn('x'.repeat(10_000), [reply('ok')])])],
    });

    expect(markdown).toContain('- Work item: not linked (MaxView)');
    expect(markdown).toContain('(clipped)');
    expect(markdown.length).toBeLessThan(3_000);
  });

  it('shows Apex records and says so when Cursor could not be read', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: 42,
      project: 'MaxView',
      runs: [
        apexRun({
          status: 'failed',
          prUrl: null,
          prStatus: 'none',
          failingChecks: ['unit'],
          lastError: 'Agent timed out',
        }),
      ],
      conversation: null,
    });

    expect(markdown).toContain('## Apex runs');
    expect(markdown).toContain('failing checks: unit');
    expect(markdown).toContain('error: Agent timed out');
    expect(markdown).toContain('Cursor could not be read for this agent');
  });

  it('quotes every line of a multi-line reply so it cannot break the Markdown structure', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: 42,
      project: 'MaxView',
      runs: [],
      conversation: [chatRun('run-a', 1, [agentTurn('Go', [reply('# Heading\n\nline two')])])],
    });

    expect(markdown).toContain('> # Heading\n>\n> line two');
  });
});

describe('buildCloudAgentContextMarkdown run result fallback', () => {
  it('shows the run result when Cursor replays no messages', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: 61397,
      project: 'MaxView',
      runs: [apexRun()],
      conversation: [{ ...chatRun('run-1', 1, []), resultText: 'Removed the candidate portal feature flag.' }],
    });
    expect(markdown).toContain('Cursor returned no messages to replay, so the run result is shown.');
    expect(markdown).toContain('**Run result**');
    expect(markdown).toContain('> Removed the candidate portal feature flag.');
  });

  it('says Cursor returned nothing when there is neither chat nor a result', () => {
    const markdown = buildCloudAgentContextMarkdown({
      cloudAgentId: 'bc-1',
      workItemId: 61397,
      project: 'MaxView',
      runs: [apexRun()],
      conversation: [chatRun('run-1', 1, [])],
    });
    expect(markdown).toContain('Cursor returned no messages to replay for this run.');
    expect(markdown).not.toContain('No chat messages were recorded');
  });
});
