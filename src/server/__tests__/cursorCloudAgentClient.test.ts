const mockCreate = jest.fn();
const mockSend = jest.fn();
const mockDispose = jest.fn();
const mockGetRun = jest.fn();
const mockListRuns = jest.fn();
const mockResume = jest.fn();

jest.mock('@cursor/sdk', () => ({
  Agent: {
    create: (...args: unknown[]) => mockCreate(...args),
    getRun: (...args: unknown[]) => mockGetRun(...args),
    listRuns: (...args: unknown[]) => mockListRuns(...args),
    resume: (...args: unknown[]) => mockResume(...args),
  },
}));

// const mockGetContainerRun = jest.fn();
// const mockCancelContainerRun = jest.fn();
//
// jest.mock('../services/cursorContainerCliService', () => ({
//   isContainerAgentId: (id: string) => id.startsWith('container-agent-'),
//   getCursorContainerCliRun: (...args: unknown[]) => mockGetContainerRun(...args),
//   streamCursorContainerCliRun: jest.fn(),
//   cancelCursorContainerCliRun: (...args: unknown[]) => mockCancelContainerRun(...args),
// }));

jest.mock('../services/repoCacheService', () => ({
  resolveGitRemote: jest.fn((provider: string, project: string, repo: string) => {
    if (provider === 'github') {
      return { url: `https://github.com/${repo}.git`, env: {}, secret: 'gh-token' };
    }
    return {
      url: `https://dev.azure.com/amergis/${project}/_git/${repo}`,
      env: {},
      secret: 'ado-pat',
    };
  }),
}));

import {
  buildCloudRepoUrl,
  CloudAgentLaunchRefusedError,
  cancelCursorCloudAgentRun,
  getCloudAgentRun,
  launchCloudAgent,
  observeCloudRun,
  readCloudAgentConversation,
  sdkMessageToActivity,
  sendFollowUpToCloudAgent,
  steerCursorCloudAgentRun,
  streamCloudAgentRun,
  toCloudRepoUrl,
} from '../services/cursorCloudAgentClient';
import type { SDKMessage } from '@cursor/sdk';

describe('cursorCloudAgentClient', () => {
  it('builds a GitHub HTTPS URL without a .git suffix or local token', () => {
    expect(buildCloudRepoUrl('github', 'Apex', 'amergis/Apex')).toBe(
      'https://github.com/amergis/Apex',
    );
  });

  it('builds an Azure DevOps _git URL without credentials', () => {
    expect(buildCloudRepoUrl('ado', 'MaxView', 'MaxView')).toBe(
      'https://dev.azure.com/amergis/MaxView/_git/MaxView',
    );
  });

  it('maps Cursor SDK stream messages into drawer activity', () => {
    const messages: SDKMessage[] = [
      {
        type: 'assistant',
        agent_id: 'bc-1',
        run_id: 'run-1',
        message: { role: 'assistant', content: [{ type: 'text', text: 'Updating the view.' }] },
      },
      {
        type: 'tool_call',
        agent_id: 'bc-1',
        run_id: 'run-1',
        call_id: 'call-1',
        name: 'edit',
        status: 'completed',
      },
    ];

    expect(messages.map((message, index) => sdkMessageToActivity(message, index))).toEqual([
      {
        id: 'assistant:run-1:0',
        kind: 'assistant',
        title: 'Assistant',
        detail: 'Updating the view.',
      },
      {
        id: 'tool:call-1:completed',
        kind: 'tool',
        title: 'edit',
        detail: 'Completed',
        status: 'completed',
      },
    ]);
  });

  it('keeps a leading space on a streamed reply chunk', () => {
    const event = sdkMessageToActivity({
      type: 'assistant',
      agent_id: 'bc-1',
      run_id: 'run-1',
      message: { role: 'assistant', content: [{ type: 'text', text: ' needed' }] },
    }, 1);
    expect(event?.detail).toBe(' needed');
  });

  it('strips a trailing .git from clone URLs', () => {
    expect(toCloudRepoUrl('https://github.com/amergis/Apex.git')).toBe(
      'https://github.com/amergis/Apex',
    );
  });

  it('starts a Cursor SDK cloud agent with CURSOR_USER_LEVEL_API_KEY', async () => {
    const previous = process.env.CURSOR_USER_LEVEL_API_KEY;
    const previousService = process.env.CURSOR_API_KEY;
    process.env.CURSOR_USER_LEVEL_API_KEY = 'user-key';
    process.env.CURSOR_API_KEY = 'service-key';
    mockDispose.mockResolvedValue(undefined);
    mockSend.mockResolvedValue({ id: 'run-1' });
    mockCreate.mockResolvedValue({
      agentId: 'bc-1',
      send: mockSend,
      [Symbol.asyncDispose]: mockDispose,
    });

    try {
      const result = await launchCloudAgent({
        project: 'MaxView',
        prompt: 'Implement the work item',
        model: 'composer-2.5',
        skillProvider: 'ado',
        skillRepo: 'MaxView',
        skillBranch: 'development',
        workItemTitle: 'Document Management',
      });

      expect(mockCreate).toHaveBeenCalledWith({
        apiKey: 'user-key',
        model: { id: 'composer-2.5' },
        name: 'Document Management',
        cloud: {
          repos: [{
            url: 'https://dev.azure.com/amergis/MaxView/_git/MaxView',
            startingRef: 'development',
          }],
          autoCreatePR: true,
        },
      });
      expect(mockSend).toHaveBeenCalledWith('Implement the work item');
      expect(result).toEqual({
        cloudAgentId: 'bc-1',
        cursorRunId: 'run-1',
        jobName: 'cursor-sdk',
      });

      mockCreate.mockClear();
      await launchCloudAgent({
        project: 'MaxView',
        prompt: 'Analyze the issue',
        model: 'composer-2.5',
        skillProvider: 'ado',
        skillRepo: 'MaxView',
        skillBranch: 'development',
        workItemTitle: 'Analyze an issue',
        autoCreatePr: false,
      });
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
        cloud: expect.objectContaining({ autoCreatePR: false }),
      }));
      expect(mockCreate.mock.calls[0][0].cloud.openAsCursorGithubApp).toBeUndefined();

      mockCreate.mockClear();
      await launchCloudAgent({
        project: 'Apex',
        prompt: 'Implement the work item',
        model: 'composer-2.5',
        skillProvider: 'github',
        skillRepo: 'amergis/Apex',
        skillBranch: 'main',
        workItemTitle: 'Document Management',
      });
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
        apiKey: 'user-key',
        cloud: expect.objectContaining({
          autoCreatePR: true,
          openAsCursorGithubApp: true,
          repos: [{
            url: 'https://github.com/amergis/Apex',
            startingRef: 'main',
          }],
        }),
      }));
    } finally {
      if (previous === undefined) delete process.env.CURSOR_USER_LEVEL_API_KEY;
      else process.env.CURSOR_USER_LEVEL_API_KEY = previous;
      if (previousService === undefined) delete process.env.CURSOR_API_KEY;
      else process.env.CURSOR_API_KEY = previousService;
    }
  });

  it('reads pull request and branch from the Cursor run', async () => {
    const previous = process.env.CURSOR_USER_LEVEL_API_KEY;
    process.env.CURSOR_USER_LEVEL_API_KEY = 'cursor-key';
    mockGetRun.mockResolvedValue({
      id: 'run-1',
      status: 'finished',
      result: 'Opened the pull request.',
      git: {
        branches: [{
          repoUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView',
          branch: 'feature/hello',
          prUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/12',
        }],
      },
    });

    try {
      const observed = await getCloudAgentRun({
        project: 'MaxView',
        cloudAgentId: 'bc-1',
        cursorRunId: 'run-1',
      });

      expect(mockGetRun).toHaveBeenCalledWith('run-1', {
        runtime: 'cloud',
        agentId: 'bc-1',
        apiKey: 'cursor-key',
      });
      expect(observed).toEqual({
        status: 'finished',
        prUrl: 'https://dev.azure.com/amergis/MaxView/_git/MaxView/pullrequest/12',
        resultText: 'Opened the pull request.',
        branchName: 'feature/hello',
        baseBranch: null,
        summary: 'Opened the pull request.',
        noChanges: false,
        settled: true,
        modelId: null,
        durationMs: null,
        usage: null,
        agentFinished: true,
      });
    } finally {
      if (previous === undefined) delete process.env.CURSOR_USER_LEVEL_API_KEY;
      else process.env.CURSOR_USER_LEVEL_API_KEY = previous;
    }
  });

  it('cancels the Cursor run', async () => {
    const previous = process.env.CURSOR_USER_LEVEL_API_KEY;
    process.env.CURSOR_USER_LEVEL_API_KEY = 'cursor-key';
    const cancel = jest.fn().mockResolvedValue(undefined);
    mockGetRun.mockResolvedValue({
      supports: () => true,
      cancel,
    });

    try {
      await cancelCursorCloudAgentRun({
        project: 'MaxView',
        cloudAgentId: 'bc-1',
        cursorRunId: 'run-1',
      });
      expect(cancel).toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CURSOR_USER_LEVEL_API_KEY;
      else process.env.CURSOR_USER_LEVEL_API_KEY = previous;
    }
  });

  it('keeps a successful launch when disposing the agent handle fails', async () => {
    const previous = process.env.CURSOR_USER_LEVEL_API_KEY;
    process.env.CURSOR_USER_LEVEL_API_KEY = 'cursor-key';
    mockDispose.mockRejectedValue(new Error('dispose failed'));
    mockSend.mockResolvedValue({ id: 'run-1' });
    mockCreate.mockResolvedValue({
      agentId: 'bc-1',
      send: mockSend,
      [Symbol.asyncDispose]: mockDispose,
    });

    try {
      await expect(launchCloudAgent({
        project: 'MaxView',
        prompt: 'Implement the work item',
        model: 'composer-2.5',
        skillProvider: 'ado',
        skillRepo: 'MaxView',
        skillBranch: 'development',
      })).resolves.toEqual({
        cloudAgentId: 'bc-1',
        cursorRunId: 'run-1',
        jobName: 'cursor-sdk',
      });
    } finally {
      if (previous === undefined) delete process.env.CURSOR_USER_LEVEL_API_KEY;
      else process.env.CURSOR_USER_LEVEL_API_KEY = previous;
    }
  });

  describe('GitHub playbook service credential', () => {
    const ref = {
      project: 'Apex',
      cloudAgentId: 'bc-gh',
      cursorRunId: 'run-gh',
      cursorCredential: 'github-playbook-service' as const,
    };
    const launch = {
      project: ref.project,
      cursorCredential: ref.cursorCredential,
      prompt: 'Implement the approved issue',
      model: 'composer-2.5',
      skillProvider: 'github' as const,
      skillRepo: 'amergis/Apex',
      skillBranch: 'release',
    };
    let restoreEnv: () => void;

    beforeEach(() => {
      const replaced = jest.replaceProperty(process, 'env', {
        ...process.env,
        CURSOR_GITHUB_PLAYBOOK_SERVICE_API_KEY: 'playbook-key',
      });
      restoreEnv = () => replaced.restore();
      delete process.env.CURSOR_USER_LEVEL_API_KEY;
      jest.clearAllMocks();
    });

    afterEach(() => restoreEnv());

    it('launches against the saved branch without a personal key and opens the PR as the GitHub App', async () => {
      mockDispose.mockResolvedValue(undefined);
      mockSend.mockResolvedValue({ id: ref.cursorRunId });
      mockCreate.mockResolvedValue({
        agentId: ref.cloudAgentId,
        send: mockSend,
        [Symbol.asyncDispose]: mockDispose,
      });

      await expect(launchCloudAgent(launch)).resolves.toMatchObject({
        cloudAgentId: ref.cloudAgentId,
        cursorRunId: ref.cursorRunId,
      });
      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({
        apiKey: 'playbook-key',
        cloud: {
          repos: [{ url: 'https://github.com/amergis/Apex', startingRef: 'release' }],
          autoCreatePR: true,
          openAsCursorGithubApp: true,
        },
      }));
    });

    it('reports the missing key without falling back to other Cursor keys', async () => {
      process.env.CURSOR_GITHUB_PLAYBOOK_SERVICE_API_KEY = ' ';
      process.env.CURSOR_USER_LEVEL_API_KEY = 'user-key';
      process.env.CURSOR_API_KEY = 'general-key';
      process.env.CURSOR_TEAM_API_KEY = 'team-key';

      const error = 'CURSOR_GITHUB_PLAYBOOK_SERVICE_API_KEY is not set on the server.';
      await expect(launchCloudAgent(launch)).rejects.toThrow(error);
      await expect(getCloudAgentRun(ref)).rejects.toThrow(error);
      expect(mockCreate).not.toHaveBeenCalled();
      expect(mockGetRun).not.toHaveBeenCalled();
    });

    it('uses the service key for status, activity, steering, and cancellation', async () => {
      const cancel = jest.fn().mockResolvedValue(undefined);
      const steer = jest.fn().mockResolvedValue('complete_delivered');
      mockGetRun.mockResolvedValue({
        status: 'running',
        supports: () => true,
        stream: async function* () {
          yield { type: 'status', run_id: ref.cursorRunId, status: 'RUNNING' };
        },
        cancel,
        steer,
      });

      await expect(getCloudAgentRun(ref)).resolves.toMatchObject({ status: 'running' });
      await expect(streamCloudAgentRun(ref).next()).resolves.toMatchObject({
        value: { kind: 'status', status: 'running' },
      });
      await expect(steerCursorCloudAgentRun({ ...ref, prompt: 'Continue the work' })).resolves.toBe('delivered');
      await cancelCursorCloudAgentRun(ref);
      expect(cancel).toHaveBeenCalledTimes(1);
      expect(mockGetRun.mock.calls).toEqual(Array.from({ length: 4 }, () => [
        ref.cursorRunId, { runtime: 'cloud', agentId: ref.cloudAgentId, apiKey: 'playbook-key' },
      ]));
    });

    it('uses the service key for conversation reads and follow-ups', async () => {
      mockListRuns.mockResolvedValue({ items: [] });
      mockSend.mockResolvedValue({ id: 'run-follow-up' });
      mockDispose.mockResolvedValue(undefined);
      mockResume.mockResolvedValue({
        agentId: ref.cloudAgentId,
        send: mockSend,
        [Symbol.asyncDispose]: mockDispose,
      });

      await expect(readCloudAgentConversation(ref)).resolves.toEqual([]);
      await expect(sendFollowUpToCloudAgent({ ...ref, prompt: launch.prompt, model: launch.model }))
        .resolves.toMatchObject({ cursorRunId: 'run-follow-up' });
      expect(mockListRuns).toHaveBeenCalledWith(ref.cloudAgentId, {
        apiKey: 'playbook-key', runtime: 'cloud', limit: 10,
      });
      expect(mockResume).toHaveBeenCalledWith(ref.cloudAgentId, {
        apiKey: 'playbook-key', model: { id: launch.model },
      });
    });
  });

  it('waits when a finished Cursor run has no git metadata yet', () => {
    const observed = observeCloudRun({
      status: 'finished',
      result: 'Done',
    } as unknown as Parameters<typeof observeCloudRun>[0]);

    expect(observed.status).toBe('running');
    expect(observed.agentFinished).toBe(true);
    expect(observed.noChanges).toBe(false);
    expect(observed.settled).toBe(false);
  });

  it('copies Cursor token usage onto the observation', () => {
    const observed = observeCloudRun({
      status: 'finished',
      result: 'Implemented the change',
      git: { branches: [{ branch: 'feature/apex-1-login', prUrl: 'https://example/pr/1' }] },
      model: { id: 'composer-2.5' },
      durationMs: 4200,
      usage: {
        inputTokens: 100,
        outputTokens: 40,
        cacheReadTokens: 10,
        cacheWriteTokens: 5,
        totalTokens: 155,
      },
    } as unknown as Parameters<typeof observeCloudRun>[0]);

    expect(observed.modelId).toBe('composer-2.5');
    expect(observed.durationMs).toBe(4200);
    expect(observed.usage).toEqual({
      inputTokens: 100,
      outputTokens: 40,
      cacheReadTokens: 10,
      cacheWriteTokens: 5,
    });
  });

  it('treats an explicit empty branch list as no file changes', () => {
    const observed = observeCloudRun({
      status: 'finished',
      git: { branches: [] },
    } as unknown as Parameters<typeof observeCloudRun>[0]);

    expect(observed.status).toBe('finished');
    expect(observed.noChanges).toBe(true);
    expect(observed.settled).toBe(true);
  });

  describe('build launches and the required model (TBI-016, PBI-019)', () => {
    const myWorkInput = {
      project: 'MaxView',
      prompt: 'Implement the work item',
      model: 'composer-2.5',
      skillProvider: 'ado' as const,
      skillRepo: 'MaxView',
      skillBranch: 'development',
      workItemTitle: 'Document Management',
    };
    const buildInput = {
      project: 'MaxView',
      prompt: 'Build task t1',
      model: 'composer-2.5',
      skillProvider: 'ado' as const,
      skillRepo: 'MaxView',
      workItemTitle: 'run-1/t1',
      build: { startingBranch: 'build/run-1', branchName: 'build/run-1/t1', openPullRequest: false },
    };
    let previousKey: string | undefined;

    beforeEach(() => {
      previousKey = process.env.CURSOR_USER_LEVEL_API_KEY;
      process.env.CURSOR_USER_LEVEL_API_KEY = 'user-key';
      mockCreate.mockReset();
      mockSend.mockReset();
      mockDispose.mockReset();
      mockDispose.mockResolvedValue(undefined);
      mockSend.mockImplementation(async () => ({ id: `run-${mockSend.mock.calls.length}` }));
      mockCreate.mockImplementation(async () => ({
        agentId: `bc-${mockCreate.mock.calls.length}`,
        send: mockSend,
        [Symbol.asyncDispose]: mockDispose,
      }));
    });

    afterEach(() => {
      if (previousKey === undefined) delete process.env.CURSOR_USER_LEVEL_API_KEY;
      else process.env.CURSOR_USER_LEVEL_API_KEY = previousKey;
    });

    it('VT-02 / DoD-0: starts a build agent from its starting branch with no pull request and names its branch', async () => {
      await launchCloudAgent(buildInput);

      expect(mockCreate).toHaveBeenCalledWith({
        apiKey: 'user-key',
        model: { id: 'composer-2.5' },
        name: 'run-1/t1',
        cloud: {
          repos: [{ url: 'https://dev.azure.com/amergis/MaxView/_git/MaxView', startingRef: 'build/run-1' }],
          autoCreatePR: false,
        },
      });
      expect(mockSend).toHaveBeenCalledWith(
        'Build task t1\n\nWork on branch `build/run-1/t1` and no other branch.',
      );
    });

    it.each([
      ['My Work', '', true],
      ['My Work', '   ', true],
      ['My Work', undefined, true],
      ['build', '', false],
      ['build', '   ', false],
      ['build', undefined, false],
    ])('VT-03 / DoD-1 / AC-1: refuses a %s launch with model %p before any SDK call', async (_label, model, myWork) => {
      delete process.env.CURSOR_USER_LEVEL_API_KEY;
      const input = { ...(myWork ? myWorkInput : buildInput), model } as unknown as Parameters<typeof launchCloudAgent>[0];

      const attempt = launchCloudAgent(input);

      await expect(attempt).rejects.toBeInstanceOf(CloudAgentLaunchRefusedError);
      await expect(attempt).rejects.toMatchObject({
        code: 'model_required',
        message: 'Cloud Agent launch refused: no model was given.',
      });
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('VT-04 / AC-3: refuses a build launch that asks for a pull request', async () => {
      const attempt = launchCloudAgent({
        ...buildInput,
        build: { ...buildInput.build, openPullRequest: true },
      });

      await expect(attempt).rejects.toMatchObject({ code: 'build_pull_request_forbidden' });
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it.each([
      ['a blank starting branch', { ...buildInput, build: { ...buildInput.build, startingBranch: ' ' } }, 'build_options_invalid'],
      ['a blank branch name', { ...buildInput, build: { ...buildInput.build, branchName: '' } }, 'build_options_invalid'],
      ['a skill branch as well', { ...buildInput, skillBranch: 'development' }, 'starting_branch_ambiguous'],
    ])('VT-05 / DoD-0: refuses a build launch with %s', async (_label, input, code) => {
      const attempt = launchCloudAgent(input as unknown as Parameters<typeof launchCloudAgent>[0]);

      await expect(attempt).rejects.toMatchObject({ code });
      expect(mockCreate).not.toHaveBeenCalled();
    });

    it('VT-06 / AC-0 / AC-2 / DoD-2 / DoD-3: My Work and build launches at once each keep their own branch and pull request setting', async () => {
      await Promise.all([launchCloudAgent(myWorkInput), launchCloudAgent(buildInput)]);

      const payloads = mockCreate.mock.calls.map(([payload]) => payload as {
        name: string;
        cloud: { repos: Array<{ startingRef: string }>; autoCreatePR: boolean };
      });
      const myWork = payloads.find((payload) => payload.name === 'Document Management');
      const build = payloads.find((payload) => payload.name === 'run-1/t1');
      expect(myWork?.cloud).toEqual({
        repos: [{ url: 'https://dev.azure.com/amergis/MaxView/_git/MaxView', startingRef: 'development' }],
        autoCreatePR: true,
      });
      expect(build?.cloud).toEqual({
        repos: [{ url: 'https://dev.azure.com/amergis/MaxView/_git/MaxView', startingRef: 'build/run-1' }],
        autoCreatePR: false,
      });
      expect(mockSend).toHaveBeenCalledWith('Implement the work item');
      expect(mockSend).toHaveBeenCalledWith(expect.stringContaining('build/run-1/t1'));
    });
  });

  // it('reads a live container execution through the container adapter', async () => {
  //   mockGetRun.mockClear();
  //   mockGetContainerRun.mockResolvedValue({
  //     status: 'running',
  //     prUrl: null,
  //     resultText: null,
  //     branchName: null,
  //     baseBranch: null,
  //     summary: null,
  //     noChanges: false,
  //     settled: false,
  //   });
  //
  //   await getCloudAgentRun({
  //     project: 'MaxView',
  //     cloudAgentId: 'container-agent-exec-1',
  //     cursorRunId: 'exec-1',
  //   });
  //
  //   expect(mockGetContainerRun).toHaveBeenCalledWith('exec-1');
  //   expect(mockGetRun).not.toHaveBeenCalled();
  // });
  //
  // it('cancels a live container execution through the container adapter', async () => {
  //   mockGetRun.mockClear();
  //   mockCancelContainerRun.mockResolvedValue(undefined);
  //
  //   await cancelCursorCloudAgentRun({
  //     project: 'MaxView',
  //     cloudAgentId: 'container-agent-exec-1',
  //     cursorRunId: 'exec-1',
  //   });
  //
  //   expect(mockCancelContainerRun).toHaveBeenCalledWith('exec-1');
  //   expect(mockGetRun).not.toHaveBeenCalled();
  // });
});
