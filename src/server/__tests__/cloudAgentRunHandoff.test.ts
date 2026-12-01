import {
  RUN_HANDOFF_REPLY_LIMIT,
  buildRunHandoff,
  formatPreviousRunHandoffForPrompt,
} from '../services/cloudAgentRunHandoff';

describe('buildRunHandoff', () => {
  it('keeps the branch, pull request, and the last reply of a completed run', () => {
    const handoff = buildRunHandoff({
      status: 'completed',
      branchName: 'feature/wi-42-add-export',
      prUrl: 'https://dev.azure.com/org/proj/_git/repo/pullrequest/7',
      prStatus: 'open',
      replyText: 'Added the CSV export and its test.',
      detail: null,
    });
    expect(handoff).toContain('The previous run ended completed.');
    expect(handoff).toContain('Branch: `feature/wi-42-add-export`.');
    expect(handoff).toContain('Pull request: https://dev.azure.com/org/proj/_git/repo/pullrequest/7 (open).');
    expect(handoff).toContain('Added the CSV export and its test.');
  });

  it('says when a completed run opened no pull request', () => {
    const handoff = buildRunHandoff({
      status: 'completed',
      branchName: 'feature/wi-42-add-export',
      prUrl: null,
      prStatus: 'none',
      replyText: null,
      detail: null,
    });
    expect(handoff).toContain('No pull request was opened.');
  });

  it('uses the failure detail when there is no reply', () => {
    const handoff = buildRunHandoff({
      status: 'failed',
      branchName: null,
      prUrl: null,
      prStatus: null,
      replyText: '  ',
      detail: 'The branch push was rejected.',
    });
    expect(handoff).toContain('The previous run ended failed.');
    expect(handoff).toContain('Detail: The branch push was rejected.');
  });

  it('clips a long reply', () => {
    const handoff = buildRunHandoff({
      status: 'completed',
      branchName: null,
      prUrl: null,
      prStatus: null,
      replyText: 'x'.repeat(RUN_HANDOFF_REPLY_LIMIT + 100),
      detail: null,
    });
    expect(handoff).toContain('(clipped)');
    expect(handoff!.length).toBeLessThan(RUN_HANDOFF_REPLY_LIMIT + 200);
  });
});

describe('formatPreviousRunHandoffForPrompt', () => {
  it('returns an empty string when no handoff is stored', () => {
    expect(formatPreviousRunHandoffForPrompt(null)).toBe('');
    expect(formatPreviousRunHandoffForPrompt('   ')).toBe('');
  });

  it('labels the stored handoff as reference context', () => {
    const text = formatPreviousRunHandoffForPrompt('The previous run ended completed.');
    expect(text).toMatch(/^Context from the previous Cloud Agent run/);
    expect(text).toContain('The previous run ended completed.');
  });
});
