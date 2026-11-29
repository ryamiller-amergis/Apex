/**
 * The post-ado-comment action: text as written by default, Markdown on request, and an optional tag.
 */
const addWorkItemComment = jest.fn();
const addTagToWorkItem = jest.fn();
jest.mock('../services/azureDevOps', () => ({
  AzureDevOpsService: jest.fn().mockImplementation(() => ({ addWorkItemComment, addTagToWorkItem })),
}));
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
