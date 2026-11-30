import {
  buildBranchCheckoutCommands,
  buildBranchContinuePrompt,
  isSafeBranchName,
} from '../localBranchPrompt';

describe('isSafeBranchName', () => {
  it.each(['feature/apex-feat-001-ab12cd', 'cursor/fix-42', 'release-1.2'])('accepts %s', (name) => {
    expect(isSafeBranchName(name)).toBe(true);
  });

  it.each([null, undefined, '', ' feature/x', 'a b', 'x;rm -rf /', '$(id)', '-delete', 'a..b'])(
    'rejects %p',
    (name) => {
      expect(isSafeBranchName(name as string | null | undefined)).toBe(false);
    },
  );
});

describe('buildBranchCheckoutCommands', () => {
  it('fetches then checks out the branch', () => {
    expect(buildBranchCheckoutCommands('feature/x')).toBe(
      'git fetch origin feature/x\ngit checkout feature/x',
    );
  });
});

describe('buildBranchContinuePrompt', () => {
  it('names the branch and agent and tells the local agent not to start over', () => {
    const prompt = buildBranchContinuePrompt({
      branchName: 'feature/x',
      title: 'Add login',
      workItemId: 42,
      cloudAgentId: 'bc-123',
      prUrl: 'https://example.com/pr/1',
    });
    expect(prompt).toContain('`feature/x`');
    expect(prompt).toContain('Work item: #42');
    expect(prompt).toContain('Cloud agent: bc-123');
    expect(prompt).toContain('Pull request: https://example.com/pr/1');
    expect(prompt).toContain('Do not start over');
  });

  it('omits optional lines that have no value', () => {
    const prompt = buildBranchContinuePrompt({ branchName: 'feature/x', title: 'T' });
    expect(prompt).not.toContain('Work item:');
    expect(prompt).not.toContain('Cloud agent:');
    expect(prompt).not.toContain('Pull request:');
  });
});
