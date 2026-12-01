/**
 * The post-ado-comment action: text as written by default, Markdown on request, and an optional tag.
 */
const addWorkItemComment = jest.fn();
const addTagToWorkItem = jest.fn();
const getWorkItemCreatorIdentity = jest.fn();
const findMentionIdentity = jest.fn();
jest.mock('../services/azureDevOps', () => ({
  AzureDevOpsService: jest.fn().mockImplementation(() => ({
    addWorkItemComment,
    addTagToWorkItem,
    getWorkItemCreatorIdentity,
    findMentionIdentity,
  })),
}));

const REPORTER = { id: '11111111-2222-3333-4444-555555555555', displayName: 'Maurice Talbot' };
const SUPPORT = { id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', displayName: 'MaxView Production Support' };
jest.mock('../services/designDocService', () => ({ reviewDesignDoc: jest.fn() }));
jest.mock('../services/prdService', () => ({ reviewPrd: jest.fn() }));
jest.mock('../services/playbookSteps/stepRuns', () => ({ completeStepRun: jest.fn().mockResolvedValue(undefined) }));

import { executeApexActionStep } from '../services/playbookSteps/apexActionAdapter';
import type { PlaybookStepExecutionContext } from '../services/playbookSteps/stepRuns';

function context(parameters: Record<string, unknown>): PlaybookStepExecutionContext {
  return {
    runId: 'run-1',
    stepRunId: 'step-run-1',
    stepId: 'reply',
    project: 'MaxView',
    initiatorUserId: 'user-1',
    config: { operation: 'post-ado-comment', parameters },
  } as unknown as PlaybookStepExecutionContext;
}

beforeEach(() => {
  jest.clearAllMocks();
  addWorkItemComment.mockResolvedValue({ id: 91 });
  addTagToWorkItem.mockResolvedValue(undefined);
});

describe('post-ado-comment', () => {
  it('posts the text as written and adds no tag by default', async () => {
    await executeApexActionStep(context({ workItemId: 4821, text: '<p>Hi</p>' }));

    expect(addWorkItemComment).toHaveBeenCalledWith(4821, '<p>Hi</p>');
    expect(addTagToWorkItem).not.toHaveBeenCalled();
  });

  it('converts Markdown when asked', async () => {
    await executeApexActionStep(context({ workItemId: 4821, text: '## Root cause\n- **Observed**', format: 'markdown' }));

    const posted = addWorkItemComment.mock.calls[0][1] as string;
    expect(posted).toContain('<h2>Root cause</h2>');
    expect(posted).toContain('<strong>Observed</strong>');
  });

  it('tags the work item after the comment is posted', async () => {
    const result = await executeApexActionStep(context({ workItemId: 4821, text: 'Hi', tag: ' apex-needs-info ' }));

    expect(addTagToWorkItem).toHaveBeenCalledWith(4821, 'apex-needs-info');
    expect(addWorkItemComment.mock.invocationCallOrder[0]).toBeLessThan(addTagToWorkItem.mock.invocationCallOrder[0]);
    expect(result).toMatchObject({ kind: 'completed', output: { summary: expect.stringContaining('apex-needs-info') } });
  });

  it('skips an empty tag, which is what an unresolved binding leaves', async () => {
    await executeApexActionStep(context({ workItemId: 4821, text: 'Hi', tag: '' }));

    expect(addTagToWorkItem).not.toHaveBeenCalled();
  });

  it('refuses a tag that would split into two', async () => {
    await expect(executeApexActionStep(context({ workItemId: 4821, text: 'Hi', tag: 'a;b' }))).rejects.toThrow();
    expect(addWorkItemComment).not.toHaveBeenCalled();
  });
});

describe('post-ado-comment mentions', () => {
  it('mentions the person who filed it and each named group above the comment', async () => {
    getWorkItemCreatorIdentity.mockResolvedValue(REPORTER);
    findMentionIdentity.mockResolvedValue(SUPPORT);

    await executeApexActionStep(context({
      workItemId: 4821,
      text: '<p>A fix is ready.</p>',
      mentionCreator: true,
      mentions: ' MaxView Production Support ',
    }));

    expect(getWorkItemCreatorIdentity).toHaveBeenCalledWith(4821);
    expect(findMentionIdentity).toHaveBeenCalledWith('MaxView Production Support');
    expect(addWorkItemComment).toHaveBeenCalledWith(
      4821,
      `<p><a href="#" data-vss-mention="version:2.0,${REPORTER.id}">@Maurice Talbot</a> `
        + `<a href="#" data-vss-mention="version:2.0,${SUPPORT.id}">@MaxView Production Support</a></p>`
        + '<p>A fix is ready.</p>',
    );
  });

  it('mentions no one unless asked', async () => {
    await executeApexActionStep(context({ workItemId: 4821, text: 'Hi' }));

    expect(getWorkItemCreatorIdentity).not.toHaveBeenCalled();
    expect(findMentionIdentity).not.toHaveBeenCalled();
    expect(addWorkItemComment).toHaveBeenCalledWith(4821, 'Hi');
  });

  it('still posts when a group cannot be found, and says which one', async () => {
    findMentionIdentity.mockImplementation(async (name: string) => (name === 'MaxView Production Support' ? SUPPORT : null));

    const result = await executeApexActionStep(context({
      workItemId: 4821,
      text: 'Hi',
      mentions: 'MaxView Production Support, No Such Team',
    }));

    expect(addWorkItemComment.mock.calls[0][1]).toContain('@MaxView Production Support');
    expect(addWorkItemComment.mock.calls[0][1]).not.toContain('No Such Team');
    expect(result).toMatchObject({ output: { summary: expect.stringContaining('Could not find No Such Team') } });
  });

  it('still posts when the lookup fails, and logs why', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    getWorkItemCreatorIdentity.mockRejectedValue(new Error('Azure DevOps unavailable'));

    const result = await executeApexActionStep(context({ workItemId: 4821, text: 'Hi', mentionCreator: true }));

    expect(addWorkItemComment).toHaveBeenCalledWith(4821, 'Hi');
    expect(result).toMatchObject({ output: { summary: expect.stringContaining('the person who filed it') } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not look up'), 'Azure DevOps unavailable');
    warn.mockRestore();
  });

  it('ignores an @ typed in front of a group name', async () => {
    findMentionIdentity.mockResolvedValue(SUPPORT);

    await executeApexActionStep(context({ workItemId: 4821, text: 'Hi', mentions: '@MaxView Production Support' }));

    expect(findMentionIdentity).toHaveBeenCalledWith('MaxView Production Support');
    expect(addWorkItemComment.mock.calls[0][1]).toContain(`data-vss-mention="version:2.0,${SUPPORT.id}"`);
  });

  it('escapes a display name so it cannot add markup', async () => {
    findMentionIdentity.mockResolvedValue({ id: SUPPORT.id, displayName: '<b>Team</b>' });

    await executeApexActionStep(context({ workItemId: 4821, text: 'Hi', mentions: 'Team' }));

    expect(addWorkItemComment.mock.calls[0][1]).toContain('@&lt;b&gt;Team&lt;/b&gt;');
  });
});
