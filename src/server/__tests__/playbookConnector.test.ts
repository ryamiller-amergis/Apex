jest.mock('../services/playbookSteps/stepRuns', () => ({
  completeStepRun: jest.fn(async ({ output }: { output: Record<string, unknown> }) => output),
  deadlineFromNow: () => '2026-12-09T08:00:00Z',
  failStepRun: jest.fn(),
  failStepRunForHuman: jest.fn(async () => true),
  getStepRun: jest.fn(),
}));

const handler = jest.fn();
jest.mock('../services/playbookConnectorHandlers', () => ({
  playbookConnectorHandler: (integration: string, operation: string) =>
    (integration === 'azure-devops' || integration === 'github') && operation !== 'rest-get'
      ? handler
      : undefined,
}));

import {
  executeConnectorStep,
  PLAYBOOK_CONNECTOR_RESULT_LIMIT,
} from '../services/playbookSteps/connectorAdapter';
import { getStepTypeDescriptor } from '../services/playbookSteps/registry';
import { completeStepRun, failStepRun, failStepRunForHuman, getStepRun } from '../services/playbookSteps/stepRuns';
import { RetryableIssueSetError } from '../services/githubIssueSet';
import type { PlaybookStepExecutionContext } from '../services/playbookSteps/stepRuns';
import { PLAYBOOK_CONNECTORS } from '../../shared/types/playbookConnectors';

function context(config: Record<string, unknown>): PlaybookStepExecutionContext {
  return {
    runId: 'run-1',
    stepRunId: 'step-run-1',
    stepId: 'teams-link',
    stepType: 'connector',
    project: 'Apex',
    initiatorUserId: 'user-1',
    config,
  };
}

describe('playbook connector', () => {
  it('accepts each catalog integration and records the choice', async () => {
    const descriptor = getStepTypeDescriptor('connector');
    for (const connector of PLAYBOOK_CONNECTORS) {
      for (const operation of connector.operations) {
        expect(descriptor.inputSchema.safeParse({
          integration: connector.id,
          operation: operation.id,
          parameters: { note: 'from the agent' },
        }).success).toBe(true);
      }
    }
    expect(descriptor.inputSchema.safeParse({ integration: 'slack', operation: 'send' }).success).toBe(false);

    await executeConnectorStep(context({
      integration: 'teams',
      operation: 'send-message',
      parameters: { title: 'Finding', body: '${steps.scan.reportMd}' },
    }));

    expect(completeStepRun).toHaveBeenCalledWith(expect.objectContaining({
      stepRunId: 'step-run-1',
      output: expect.objectContaining({
        integration: 'teams',
        operation: 'send-message',
        parameters: { title: 'Finding', body: '${steps.scan.reportMd}' },
      }),
    }));
    expect(failStepRun).not.toHaveBeenCalled();
  });

  it('fails a connector whose action is not on that integration', async () => {
    await expect(executeConnectorStep(context({
      integration: 'azure',
      operation: 'send-message',
    }))).rejects.toThrow(/does not offer/);
    expect(failStepRun).toHaveBeenCalled();
  });

  describe('an operation with a handler', () => {
    beforeEach(() => {
      jest.clearAllMocks();
    });

    it('calls the system for the run project and keeps the response in result', async () => {
      handler.mockResolvedValue('["Release/2026.17.0"]');

      await executeConnectorStep(context({
        integration: 'azure-devops',
        operation: 'list-branches',
        parameters: { repository: 'api', startsWith: 'Release/' },
      }));

      expect(handler).toHaveBeenCalledWith({
        project: 'Apex',
        initiatorUserId: 'user-1',
        parameters: { repository: 'api', startsWith: 'Release/' },
      });
      expect(completeStepRun).toHaveBeenCalledWith(expect.objectContaining({
        output: expect.objectContaining({ result: '["Release/2026.17.0"]' }),
      }));
    });

    it('runs write operations directly without requiring a per-project allow-list', async () => {
      handler.mockResolvedValue('{"number":42}');

      await executeConnectorStep(context({
        integration: 'github',
        operation: 'create-issue',
        parameters: { repository: 'Apex', title: 'Broken build' },
      }));

      expect(handler).toHaveBeenCalledWith({
        project: 'Apex',
        initiatorUserId: 'user-1',
        parameters: { repository: 'Apex', title: 'Broken build' },
      });
      expect(completeStepRun).toHaveBeenCalledWith(expect.objectContaining({
        output: expect.objectContaining({ result: '{"number":42}' }),
      }));
    });

    it('fails before the call when a required field is empty', async () => {
      await expect(executeConnectorStep(context({
        integration: 'github',
        operation: 'get-file',
        parameters: { repository: 'Apex', path: '   ' },
      }))).rejects.toThrow(/needs Path/);

      expect(handler).not.toHaveBeenCalled();
      expect(failStepRun).toHaveBeenCalled();
    });

    it('passes the execution identity separately and exposes typed issue-set outputs for bindings', async () => {
      const fields = {
        issueNumber: 23, issueUrl: 'https://github.com/acme/Apex/issues/23',
        issueLinks: 'Primary: https://github.com/acme/Apex/issues/23\nRelated: https://github.com/acme/Apex/issues/24',
      };
      handler.mockResolvedValue(JSON.stringify(fields));
      const parameters = { proposal: '{"title":"Publish","body":"Details"}' };
      await executeConnectorStep(context({ integration: 'github', operation: 'create-issue-set', parameters }));
      expect(handler).toHaveBeenCalledWith({ project: 'Apex', initiatorUserId: 'user-1', stepRunId: 'step-run-1', parameters });
      expect(completeStepRun).toHaveBeenCalledWith(expect.objectContaining({ output: expect.objectContaining(fields) }));
    });

    it('parks an unconfirmed publish for same-step retry rather than failing the run', async () => {
      handler.mockRejectedValue(new RetryableIssueSetError('Response timed out'));
      const outcome = await executeConnectorStep(context({
        integration: 'github', operation: 'create-issue-set', parameters: { proposal: '{}' },
      }));
      expect(outcome.kind).toBe('suspended');
      expect(failStepRunForHuman).toHaveBeenCalledWith({ stepRunId: 'step-run-1', reason: 'Response timed out' });
      expect(completeStepRun).not.toHaveBeenCalled();
      expect(failStepRun).not.toHaveBeenCalled();
    });

    it('parks if final output storage fails but accepts an already committed completion', async () => {
      handler.mockResolvedValue(JSON.stringify({ issueNumber: 23, issueUrl: 'https://github.com/acme/Apex/issues/23', issueLinks: 'Issue 23' }));
      const step = context({ integration: 'github', operation: 'create-issue-set', parameters: { proposal: '{}' } });
      jest.mocked(completeStepRun).mockRejectedValueOnce(new Error('blob upload failed')).mockRejectedValueOnce(new Error('lost response'));
      expect((await executeConnectorStep(step)).kind).toBe('suspended');
      expect(failStepRunForHuman).toHaveBeenCalledWith({ stepRunId: 'step-run-1', reason: expect.stringContaining('blob upload failed') });
      jest.mocked(failStepRunForHuman).mockResolvedValueOnce(false);
      (getStepRun as jest.Mock).mockResolvedValueOnce({ status: 'completed' });
      expect((await executeConnectorStep(step)).kind).toBe('completed');
    });

    it('fails the step with the handler error', async () => {
      handler.mockRejectedValue(new Error('GitHub answered 404'));

      await expect(executeConnectorStep(context({
        integration: 'github',
        operation: 'list-repositories',
      }))).rejects.toThrow(/failed: GitHub answered 404/);

      expect(completeStepRun).not.toHaveBeenCalled();
    });

    it('cuts a response past the size limit and says so', async () => {
      handler.mockResolvedValue('x'.repeat(PLAYBOOK_CONNECTOR_RESULT_LIMIT + 500));

      await executeConnectorStep(context({
        integration: 'azure-devops',
        operation: 'list-repositories',
      }));

      const output = (completeStepRun as jest.Mock).mock.calls[0][0].output as {
        result: string;
        truncated: boolean;
      };
      expect(output.truncated).toBe(true);
      expect(output.result.length).toBeLessThanOrEqual(PLAYBOOK_CONNECTOR_RESULT_LIMIT);
      expect(output.result).toContain('Result cut to the size limit');
    });

    it('fails an operation that is not recordsOnly and has no handler', async () => {
      await expect(executeConnectorStep(context({
        integration: 'github',
        operation: 'rest-get',
        parameters: { path: 'repos/acme/Apex/pulls' },
      }))).rejects.toThrow(/no handler/);
    });
  });
});
