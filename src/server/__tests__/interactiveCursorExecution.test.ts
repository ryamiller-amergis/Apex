const mockCreateAgent = jest.fn();
const mockResumeAgent = jest.fn();
const mockCreateNativeReadTools = jest.fn();

jest.mock('@cursor/sdk', () => ({
  Agent: {
    create: mockCreateAgent,
    resume: mockResumeAgent,
  },
}));

jest.mock('../services/nativeReadToolAdapter', () => ({
  createNativeReadTools: mockCreateNativeReadTools,
}));

import {
  acquireInteractiveCursorAgent,
} from '../services/interactiveActorHost/interactiveCursorExecution';
import * as cursorSdkAdapterAcquire from '../services/cursorSdkAdapter/acquire';
import type {
  AdapterConnectionStateEvent,
  AdapterSpecification,
} from '../services/cursorSdkAdapter/types';
import { createLocalCursorExecution } from '../services/aiRunsWorker/cursorExecution';
import type { ExecutionSnapshot } from '../../shared/types/agentRunLifecycle';
import type { RepoReader } from '../../shared/types/repoReader';

const mcpServers = {
  'ado-skills': { url: 'https://apex.example/api/internal/ai-runs/run-1/tools/ado-skills' },
};

describe('interactive Cursor execution repository tools', () => {
  it('mounts checkout-backed read tools and bootstrapped MCP servers', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const run = { supports: jest.fn(), stream: jest.fn(), wait: jest.fn() };
    const dispose = jest.fn().mockResolvedValue(undefined);
    mockCreateAgent.mockResolvedValue({
      id: 'agent-1',
      send: jest.fn().mockResolvedValue(run),
      [Symbol.asyncDispose]: dispose,
    });
    const customTools = { get_skill_file: { execute: jest.fn() } };
    mockCreateNativeReadTools.mockReturnValue(customTools);
    const checkout = {} as RepoReader;

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: 'high',
          workspaceRef: '/shared/grounding/checkout',
          interviewPhase: null,
        },
        checkout,
        { mcpServers },
      );
      await acquired.handle.send('Run the pre-loaded interview skill.');

      expect(mockCreateNativeReadTools).toHaveBeenCalledWith(checkout);
      expect(mockCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          local: {
            cwd: '/shared/grounding/checkout',
            settingSources: [],
            customTools,
          },
          mcpServers,
          model: { id: 'composer-2.5' },
        }),
      );
      expect(mockCreateAgent.mock.calls[0][0].disallowedTools).toBeUndefined();
      expect(acquired.handle.agentId).toBe('agent-1');
      expect(acquired.mode).toBe('recreated');
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('gives an MCP connection chat only its connected MCP tools', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockCreateAgent.mockResolvedValue({
      id: 'agent-mcp',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });

    try {
      await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: null,
          workspaceRef: '/scratch/mcp-chat',
          interviewPhase: null,
        },
        {} as RepoReader,
        { mcpServers: { 'mcp-server': { url: 'http://localhost/mcp/connection' } } },
      );

      expect(mockCreateNativeReadTools).not.toHaveBeenCalled();
      expect(mockCreateAgent).toHaveBeenCalledWith(expect.objectContaining({
        tools: ['mcp'],
        disallowedTools: ['task'],
        local: {
          cwd: '/scratch/mcp-chat',
          settingSources: [],
        },
      }));
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('closes repository tools for a product-phase guided interview', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockCreateAgent.mockResolvedValue({
      id: 'agent-1',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: null,
          workspaceRef: '/warm',
          interviewPhase: 'product',
        },
        {} as RepoReader,
        { mcpServers: {} },
      );

      expect(mockCreateNativeReadTools).not.toHaveBeenCalled();
      const createdOptions = mockCreateAgent.mock.calls[0][0];
      expect(createdOptions.disallowedTools).toEqual(['task']);
      const local = createdOptions.local;
      expect(local.sandboxOptions).toEqual({ enabled: false });
      expect(Object.keys(local.customTools).sort()).toEqual([
        'get_skill_file',
        'list_repo_dir',
        'search_repo_code',
      ]);
      await expect(local.customTools.get_skill_file.execute({})).resolves.toMatchObject({
        isError: true,
      });
      expect(acquired.handle.interviewPhase).toBe('product');
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('opens known-file reads without search and allows task subagents for a technical-phase guided interview', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockCreateAgent.mockResolvedValue({
      id: 'agent-1',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({ get_skill_file: { execute: jest.fn() } });
    const checkout = {} as RepoReader;

    try {
      await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: null,
          workspaceRef: '/warm',
          interviewPhase: 'technical',
        },
        checkout,
        { mcpServers: {} },
      );

      expect(mockCreateNativeReadTools).toHaveBeenCalledWith(checkout, { allowSearch: false });
      const createdOptions = mockCreateAgent.mock.calls[0][0];
      expect(createdOptions.disallowedTools).toBeUndefined();
      const local = createdOptions.local;
      await expect(local.customTools.search_repo_code.execute({})).resolves.toMatchObject({
        isError: true,
      });
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('DoD-1: sends frozen effort through the background Cursor model params', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const run = { supports: jest.fn(), stream: jest.fn(), wait: jest.fn() };
    mockCreateAgent.mockResolvedValue({
      send: jest.fn().mockResolvedValue(run),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});
    const snapshot: ExecutionSnapshot = {
      prompt: 'Generate the PRD.',
      model: 'claude-opus-4-6',
      effort: 'medium',
      workspaceRef: '/worker',
      workflowClass: 'prd',
      skillPath: '.cursor/skills/to-prd/SKILL.md',
      projectId: 'Apex',
      threadId: 'thread-worker',
    };

    try {
      await createLocalCursorExecution(snapshot, {} as RepoReader);
      expect(mockCreateAgent).toHaveBeenCalledWith(expect.objectContaining({
        model: {
          id: 'claude-opus-4-6',
          params: [{ id: 'effort', value: 'medium' }],
        },
      }));
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('separates Agent acquisition from send so the actor can reuse a live Agent', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const run = { supports: jest.fn(), stream: jest.fn(), wait: jest.fn() };
    const send = jest.fn().mockResolvedValue(run);
    const dispose = jest.fn().mockResolvedValue(undefined);
    mockCreateAgent.mockResolvedValue({
      id: 'agent-live',
      send,
      [Symbol.asyncDispose]: dispose,
    });
    mockCreateNativeReadTools.mockReturnValue({});

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'auto',
          effort: null,
          workspaceRef: '/warm',
          interviewPhase: null,
        },
        {} as RepoReader,
        { mcpServers },
      );
      expect(acquired.mode).toBe('recreated');
      expect(send).not.toHaveBeenCalled();
      await acquired.handle.send('turn-1');
      await acquired.handle.send('turn-2');
      expect(send).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenNthCalledWith(
        1,
        'turn-1',
        expect.objectContaining({ idempotencyKey: '/warm' }),
      );
      expect(send).toHaveBeenNthCalledWith(
        2,
        'turn-2',
        expect.objectContaining({ idempotencyKey: '/warm' }),
      );
      const nextTurnServers = { 'ado-skills': { url: 'https://apex.example/tools?token=turn-3' } };
      await acquired.handle.send('turn-3', { mcpServers: nextTurnServers });
      expect(send).toHaveBeenNthCalledWith(
        3,
        'turn-3',
        expect.objectContaining({
          idempotencyKey: '/warm',
          mcpServers: nextTurnServers,
        }),
      );
      await acquired.handle.dispose();
      expect(dispose).toHaveBeenCalled();
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('uses recreationPrompt after agent_not_found', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const resume = mockResumeAgent;
    const create = mockCreateAgent;
    const send = jest.fn().mockResolvedValue({
      supports: jest.fn(),
      stream: jest.fn(),
      wait: jest.fn(),
    });
    resume.mockRejectedValue(
      Object.assign(new Error('gone'), { code: 'agent_not_found' }),
    );
    create.mockResolvedValue({
      id: 'agent-fresh',
      send,
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});
    const spec = {
      model: 'auto',
      effort: null,
      workspaceRef: '/warm',
      interviewPhase: null,
      currentPrompt: 'current turn only',
      recreationPrompt: 'full transcript + current',
    };

    try {
      const acquired = await acquireInteractiveCursorAgent(spec, {} as RepoReader, {
        resumeAgentId: 'old-agent',
        mcpServers,
      });
      expect(acquired.mode).toBe('recreated');
      await acquired.handle.send(
        acquired.mode === 'recreated' ? spec.recreationPrompt : spec.currentPrompt,
      );
      expect(create).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        spec.recreationPrompt,
        expect.objectContaining({ idempotencyKey: '/warm' }),
      );
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('returns resumed after a successful Agent.resume', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockResumeAgent.mockResolvedValue({
      id: 'agent-live',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'auto',
          effort: null,
          workspaceRef: '/warm',
          interviewPhase: null,
        },
        {} as RepoReader,
        { resumeAgentId: 'agent-live', mcpServers },
      );
      expect(acquired.mode).toBe('resumed');
      expect(acquired.handle.agentId).toBe('agent-live');
      expect(mockCreateAgent).not.toHaveBeenCalled();
      expect(mockResumeAgent).toHaveBeenCalledWith(
        'agent-live',
        expect.objectContaining({
          model: { id: 'auto' },
          mcpServers,
        }),
      );
      expect(mockResumeAgent.mock.calls[0][1].disallowedTools).toBeUndefined();
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('keeps task disallowed when resuming a product-phase guided interview agent', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockResumeAgent.mockResolvedValue({
      id: 'agent-product',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: null,
          workspaceRef: '/warm',
          interviewPhase: 'product',
        },
        {} as RepoReader,
        { resumeAgentId: 'agent-product', mcpServers: {} },
      );

      expect(acquired.mode).toBe('resumed');
      expect(mockResumeAgent).toHaveBeenCalledWith(
        'agent-product',
        expect.objectContaining({
          disallowedTools: ['task'],
        }),
      );
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('starts a fresh Agent when the resume target was reaped', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const notFound = Object.assign(new Error('Agent agent-dead not found'), {
      name: 'AgentNotFoundError',
      code: 'agent_not_found',
    });
    mockResumeAgent.mockRejectedValue(notFound);
    mockCreateAgent.mockResolvedValue({
      id: 'agent-fresh',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'auto',
          effort: null,
          workspaceRef: '/warm',
          interviewPhase: null,
        },
        {} as RepoReader,
        { resumeAgentId: 'agent-dead', mcpServers },
      );

      expect(mockResumeAgent).toHaveBeenCalledWith(
        'agent-dead',
        expect.anything(),
      );
      expect(mockCreateAgent).toHaveBeenCalledTimes(1);
      expect(acquired.mode).toBe('recreated');
      expect(acquired.handle.agentId).toBe('agent-fresh');
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('rethrows resume failures that are not a missing agent', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const offline = Object.assign(new Error('service unavailable'), {
      name: 'NetworkError',
      code: 'unavailable',
    });
    mockResumeAgent.mockRejectedValue(offline);
    mockCreateNativeReadTools.mockReturnValue({});

    try {
      await expect(
        acquireInteractiveCursorAgent(
          {
            model: 'auto',
            effort: null,
            workspaceRef: '/warm',
            interviewPhase: null,
          },
          {} as RepoReader,
          { resumeAgentId: 'agent-live', mcpServers },
        ),
      ).rejects.toThrow('service unavailable');
      expect(mockCreateAgent).not.toHaveBeenCalled();
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('VT-16: forwards input.disallowedTools to the adapter specification and SDK options', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockCreateAgent.mockResolvedValue({
      id: 'agent-disallowed',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});

    const capturedSpecs: AdapterSpecification[] = [];
    const realCreate = cursorSdkAdapterAcquire.createCursorSdkAdapter;
    const createAdapterSpy = jest
      .spyOn(cursorSdkAdapterAcquire, 'createCursorSdkAdapter')
      .mockImplementation((opts) => {
        const realAdapter = realCreate(opts);
        return {
          ...realAdapter,
          acquire: (spec, input) => {
            capturedSpecs.push(spec);
            return realAdapter.acquire(spec, input);
          },
        };
      });

    const restricted = ['shell', 'read', 'grep', 'glob', 'ls', 'semSearch', 'task'];
    try {
      await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: null,
          workspaceRef: '/warm/vt16',
          interviewPhase: null,
          disallowedTools: restricted,
        },
        {} as RepoReader,
        { mcpServers: {} },
      );

      expect(capturedSpecs).toHaveLength(1);
      expect(capturedSpecs[0].disallowedTools).toEqual(restricted);
      expect(capturedSpecs[0].compatibilityKey).toContain(
        'glob,grep,ls,read,semSearch,shell,task',
      );
      expect(mockCreateAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          disallowedTools: restricted,
        }),
      );
    } finally {
      createAdapterSpy.mockRestore();
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('VT-16: computes order-independent deduplicated disallowedTools signature in compatibilityKey', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    mockCreateAgent.mockResolvedValue({
      id: 'agent-key',
      send: jest.fn(),
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});

    const capturedKeys: string[] = [];
    const realCreate = cursorSdkAdapterAcquire.createCursorSdkAdapter;
    const createAdapterSpy = jest
      .spyOn(cursorSdkAdapterAcquire, 'createCursorSdkAdapter')
      .mockImplementation((opts) => {
        const realAdapter = realCreate(opts);
        return {
          ...realAdapter,
          acquire: (spec, input) => {
            capturedKeys.push(spec.compatibilityKey);
            return realAdapter.acquire(spec, input);
          },
        };
      });

    try {
      const acquireWith = (disallowedTools: readonly string[]) =>
        acquireInteractiveCursorAgent(
          {
            model: 'composer-2.5',
            effort: null,
            workspaceRef: '/warm/vt16-key',
            interviewPhase: null,
            disallowedTools,
          },
          {} as RepoReader,
          { mcpServers: {} },
        );

      await acquireWith(['shell', 'task']);
      await acquireWith(['task', 'shell']);
      await acquireWith(['task', 'shell', 'task']);
      await acquireWith(['task']);

      expect(capturedKeys).toHaveLength(4);
      const [keyShellTask, keyTaskShell, keyDedup, keyTaskOnly] = capturedKeys;
      expect(keyShellTask).toBe(keyTaskShell);
      expect(keyShellTask).toBe(keyDedup);
      expect(keyShellTask).not.toBe(keyTaskOnly);
    } finally {
      createAdapterSpy.mockRestore();
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });

  it('VT-10: forwards onConnectionState through InteractiveCursorAgentHandle.send on resumed and created agents', async () => {
    process.env.CURSOR_API_KEY = 'test-key';
    const run = { supports: jest.fn(), stream: jest.fn(), wait: jest.fn() };
    const resumedSend = jest.fn().mockResolvedValue(run);
    mockResumeAgent.mockResolvedValueOnce({
      id: 'agent-resumed-interactive',
      send: resumedSend,
      [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
    });
    mockCreateNativeReadTools.mockReturnValue({});

    try {
      const acquired = await acquireInteractiveCursorAgent(
        {
          model: 'composer-2.5',
          effort: null,
          workspaceRef: '/warm/vt10',
          interviewPhase: null,
          requestId: 'req-vt10',
        },
        {} as RepoReader,
        { resumeAgentId: 'agent-resumed-interactive', mcpServers },
      );

      expect(acquired.mode).toBe('resumed');
      const events: AdapterConnectionStateEvent[] = [];
      await acquired.handle.send('Resume turn', {
        requestId: 'req-vt10-send',
        onConnectionState: (event) => events.push(event),
      });

      expect(mockResumeAgent).toHaveBeenCalledTimes(1);
      expect(mockCreateAgent).not.toHaveBeenCalled();
      expect(resumedSend).toHaveBeenCalledTimes(1);

      const sdkSendOptions = resumedSend.mock.calls[0][1];
      expect(sdkSendOptions.idempotencyKey).toBe('req-vt10-send');
      expect(typeof sdkSendOptions.local?.onConnectionStateChange).toBe('function');

      sdkSendOptions.local.onConnectionStateChange({
        state: 'reconnecting',
        attempt: 2,
        trigger: { errorClass: 'RetriableError', stallAborted: true },
      });
      sdkSendOptions.local.onConnectionStateChange({ state: 'connected' });

      expect(events).toEqual([
        {
          state: 'reconnecting',
          attempt: 2,
          trigger: { errorClass: 'RetriableError', stallAborted: true },
        },
        { state: 'connected' },
      ]);

      await acquired.handle.send('Turn without callback');
      expect(resumedSend.mock.calls[1][1]).not.toHaveProperty('local');
    } finally {
      delete process.env.CURSOR_API_KEY;
      jest.clearAllMocks();
    }
  });
});
