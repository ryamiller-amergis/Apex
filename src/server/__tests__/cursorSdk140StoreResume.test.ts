/**
 * FEAT-003 / S6 (TBI-014, PBI-012 AC-1) — Offline 1.4.0 local agent store
 * restore & resume smoke tests under `@cursor/sdk@1.5.3`.
 *
 * Uses the synthetic 1.4.0 store fixture at
 * `src/server/__tests__/fixtures/cursor-sdk-1.4.0-store/` (captured under
 * `@cursor/sdk@1.4.0`, zero user data) copied into a per-test temp directory so
 * the checked-in fixture is never mutated. Runs 100% offline with zero network
 * calls.
 *
 * - VT-20 (DoD-0, DoD-1): Restore 1.4.0 store files via `agentStoreSync`, load
 *   agent & run records with `JsonlLocalAgentStore` on 1.5.3, and verify
 *   offline `createAgentPlatform` + `Agent.resume` + `cursorSdkAdapter.acquire`
 *   succeed without `AgentNotFoundError` or format errors.
 * - VT-21 (DoD-2): Verify corrupted / unreadable / mismatched 1.4.0 store
 *   records surface `AgentNotFoundError` (`code: 'agent_not_found'`) under
 *   1.5.3 and that `cursorSdkAdapter.acquire` marks the binding unresumable and
 *   falls back cleanly to `mode: 'recreated'` (one-time rebuild per open thread).
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import http2 from 'node:http2';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import {
  Agent,
  AgentNotFoundError,
  createAgentPlatform,
  JsonlLocalAgentStore,
  type AgentOptions,
  type SDKAgent,
} from '@cursor/sdk';
import {
  agentStoreBlobPrefix,
  backupAgentStore,
  restoreAgentStore,
  type AgentStoreBlobClient,
} from '../services/interactiveActorHost/agentStoreSync';
import {
  createCursorSdkAdapter,
  isCursorAgentNotFound,
  type AdapterSpecification,
} from '../services/cursorSdkAdapter';

const FIXTURE_DIR = path.resolve(__dirname, 'fixtures/cursor-sdk-1.4.0-store');
const FIXTURE_AGENT_ID = 'fixture-agent-140';
const FIXTURE_RUN_ID = 'fixture-run-140-1';
const FIXTURE_CWD = '/synthetic/workspace';

function createInMemoryBlobClient(
  initialEntries: Readonly<Record<string, Buffer>> = {},
): {
  client: AgentStoreBlobClient;
  blobs: Map<string, Buffer>;
} {
  const blobs = new Map<string, Buffer>(
    Object.entries(initialEntries).map(([k, v]) => [k, Buffer.from(v)]),
  );
  const client: AgentStoreBlobClient = {
    async listBlobs(prefix: string): Promise<readonly string[]> {
      return [...blobs.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
    async downloadBlob(key: string): Promise<Buffer> {
      const found = blobs.get(key);
      if (!found) {
        throw new Error(`Blob not found: ${key}`);
      }
      return Buffer.from(found);
    },
    async uploadBlob(key: string, content: Buffer): Promise<void> {
      blobs.set(key, Buffer.from(content));
    },
  };
  return { client, blobs };
}

function makeAdapterSpec(overrides: Partial<AdapterSpecification> = {}): AdapterSpecification {
  return {
    sessionKey: 'thread-140-upgrade',
    compatibilityKey: `composer-1.5|${FIXTURE_CWD}|none|`,
    model: { id: 'composer-1.5' },
    workspaceRef: FIXTURE_CWD,
    skillContent: null,
    toolAllowlist: null,
    disallowedTools: [],
    settingSources: [],
    sandbox: { enabled: false },
    mcpServers: {},
    priorAgentBinding: FIXTURE_AGENT_ID,
    requestId: 'req-140-resume-1',
    ...overrides,
  };
}

function makeStubRecreatedAgent(agentId: string): SDKAgent {
  return {
    agentId,
    model: { id: 'composer-1.5' },
    send: jest.fn(),
    close: jest.fn(),
    reload: jest.fn().mockResolvedValue(undefined),
    listArtifacts: jest.fn().mockResolvedValue([]),
    downloadArtifact: jest.fn(),
    getUsage: jest.fn(),
    summarize: jest.fn(),
    [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
  } as unknown as SDKAgent;
}

describe('Cursor SDK 1.4.0 local agent store restore & resume under 1.5.3 (TBI-014)', () => {
  const tempDirs: string[] = [];
  const originalApiKey = process.env.CURSOR_API_KEY;
  let originalFetch: typeof globalThis.fetch;

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function copyFixtureToTempDir(): Promise<string> {
    const dir = await makeTempDir('cursor-sdk-140-fixture-');
    await fs.cp(FIXTURE_DIR, dir, { recursive: true });
    return dir;
  }

  beforeEach(() => {
    jest.restoreAllMocks();
    process.env.CURSOR_API_KEY = 'offline-smoke-api-key';
    originalFetch = globalThis.fetch;
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
    if (originalApiKey === undefined) delete process.env.CURSOR_API_KEY;
    else process.env.CURSOR_API_KEY = originalApiKey;

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('VT-20 (DoD-0, DoD-1): restores 1.4.0 store fixture, loads records on 1.5.3, and resumes offline with zero network calls', async () => {
    // Hard-block all outbound HTTP/HTTPS/HTTP2/fetch to guarantee 100% offline execution.
    const networkSpy = jest.fn(() => {
      throw new Error('Unexpected outbound network call during offline 1.4.0 store resume test');
    });
    globalThis.fetch = networkSpy as unknown as typeof globalThis.fetch;
    jest.spyOn(http, 'request').mockImplementation(networkSpy as never);
    jest.spyOn(https, 'request').mockImplementation(networkSpy as never);
    jest.spyOn(http2, 'connect').mockImplementation(networkSpy as never);

    // Verify checked-in fixture contains only synthetic non-user data.
    const rawAgents = await fs.readFile(path.join(FIXTURE_DIR, 'agents.ndjson'), 'utf8');
    const rawRuns = await fs.readFile(path.join(FIXTURE_DIR, 'runs.ndjson'), 'utf8');
    expect(rawAgents).toContain(FIXTURE_AGENT_ID);
    expect(rawAgents).toContain('"sourceSdkVersion":"1.4.0"');
    expect(rawRuns).toContain(FIXTURE_RUN_ID);

    // 1. Verify agentStoreSync restores the 1.4.0 store files into a fresh workspace cleanly.
    const threadId = 'thread-140-restore';
    const prefix = agentStoreBlobPrefix(threadId);
    const { client: blobClient } = createInMemoryBlobClient({
      [`${prefix}.cursor/agent-store/agents.ndjson`]: Buffer.from(rawAgents, 'utf8'),
      [`${prefix}.cursor/agent-store/runs.ndjson`]: Buffer.from(rawRuns, 'utf8'),
    });
    const restoredWorkspace = await makeTempDir('cursor-sdk-140-restored-ws-');
    const restoreStatus = await restoreAgentStore(threadId, restoredWorkspace, blobClient);
    expect(restoreStatus).toBe('restored');

    // Re-running restore on the populated workspace reports local-present, and backup round-trips both files.
    const secondRestoreStatus = await restoreAgentStore(threadId, restoredWorkspace, blobClient);
    expect(secondRestoreStatus).toBe('local-present');

    const { client: backupClient, blobs: backedUpBlobs } = createInMemoryBlobClient();
    const uploadedCount = await backupAgentStore(threadId, restoredWorkspace, backupClient);
    expect(uploadedCount).toBe(2);
    expect([...backedUpBlobs.keys()].sort()).toEqual([
      `${prefix}.cursor/agent-store/agents.ndjson`,
      `${prefix}.cursor/agent-store/runs.ndjson`,
    ]);

    // 2. Open the restored 1.4.0 store directory directly with 1.5.3 JsonlLocalAgentStore.
    const restoredStoreDir = path.join(restoredWorkspace, '.cursor', 'agent-store');
    const store = new JsonlLocalAgentStore(restoredStoreDir);

    const agentDoc = await store.agents.get({ agentId: FIXTURE_AGENT_ID });
    expect(agentDoc).toMatchObject({
      agentId: FIXTURE_AGENT_ID,
      cwd: FIXTURE_CWD,
      status: 'idle',
      activeRunId: null,
      name: 'Synthetic 1.4.0 Fixture Agent',
      sdkMetadata: { sourceSdkVersion: '1.4.0' },
    });

    const runsResult = await store.runs.list({
      filter: { agentIds: [FIXTURE_AGENT_ID] },
    });
    expect(runsResult.items).toHaveLength(1);
    expect(runsResult.items[0]).toMatchObject({
      runId: FIXTURE_RUN_ID,
      agentId: FIXTURE_AGENT_ID,
      turnNumber: 1,
      status: 'finished',
      model: { id: 'composer-1.5' },
      result: 'Synthetic answer recorded under 1.4.0',
    });

    // 3. Verify 1.5.3 createAgentPlatform reads and resumes the 1.4.0 agent offline.
    const platform = await createAgentPlatform({
      localStore: store,
      workspaceRef: FIXTURE_CWD,
    });
    const agentInfo = await platform.getAgent(FIXTURE_AGENT_ID);
    expect(agentInfo.name).toBe('Synthetic 1.4.0 Fixture Agent');
    expect(agentInfo.status).toBe('finished');

    const platformRuns = await platform.listRuns(FIXTURE_AGENT_ID);
    expect(platformRuns.items.map((r) => r.id)).toEqual([FIXTURE_RUN_ID]);

    const platformResumed = await platform.resumeAgent(FIXTURE_AGENT_ID, {
      apiKey: 'offline-smoke-api-key',
      local: { cwd: FIXTURE_CWD, store },
    });
    expect(platformResumed.agentId).toBe(FIXTURE_AGENT_ID);
    await platformResumed[Symbol.asyncDispose]();

    // 4. Verify direct 1.5.3 Agent.resume loads the copied 1.4.0 store offline.
    const directResumed = await Agent.resume(FIXTURE_AGENT_ID, {
      apiKey: 'offline-smoke-api-key',
      local: { cwd: FIXTURE_CWD, store },
    });
    expect(directResumed.agentId).toBe(FIXTURE_AGENT_ID);
    await directResumed[Symbol.asyncDispose]();

    // 5. Verify cursorSdkAdapter.acquire resumes cleanly against the real 1.5.3 Agent.resume
    //    backed by the copied 1.4.0 JsonlLocalAgentStore (omitting model to avoid catalog RPC).
    const realResume = Agent.resume.bind(Agent);
    const resumeSpy = jest
      .spyOn(Agent, 'resume')
      .mockImplementation((agentId: string, opts?: Partial<AgentOptions>) =>
        realResume(agentId, {
          apiKey: opts?.apiKey,
          local: {
            ...(opts?.local ?? {}),
            cwd: FIXTURE_CWD,
            store,
          },
        }),
      );
    const createSpy = jest.spyOn(Agent, 'create');

    const adapter = createCursorSdkAdapter({ cacheMax: 4 });
    const acquired = await adapter.acquire(makeAdapterSpec());

    expect(acquired.mode).toBe('resumed');
    expect(acquired.agentId).toBe(FIXTURE_AGENT_ID);
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).not.toHaveBeenCalled();

    await adapter.disposeAll();
    expect(networkSpy).not.toHaveBeenCalled();
  });

  it('VT-21 (DoD-2): falls back cleanly to recreated when a corrupted 1.4.0 store fails to resume', async () => {
    const corruptedStoreDir = await copyFixtureToTempDir();
    // Corrupt agents.ndjson to simulate an unreadable / incompatible pre-upgrade store.
    await fs.writeFile(
      path.join(corruptedStoreDir, 'agents.ndjson'),
      '{truncated-incompatible-1.4.0-record\n',
      'utf8',
    );

    const corruptedStore = new JsonlLocalAgentStore(corruptedStoreDir);

    // 1. Direct 1.5.3 Agent.resume fails with structural AgentNotFoundError (agent_not_found).
    let caughtError: unknown;
    try {
      await Agent.resume(FIXTURE_AGENT_ID, {
        apiKey: 'offline-smoke-api-key',
        local: { cwd: FIXTURE_CWD, store: corruptedStore },
      });
    } catch (error) {
      caughtError = error;
    }
    expect(caughtError).toBeInstanceOf(AgentNotFoundError);
    expect(isCursorAgentNotFound(caughtError)).toBe(true);

    // 2. Wire adapter to invoke the real 1.5.3 Agent.resume against the corrupted store,
    //    and stub Agent.create offline to verify the fallback acquisition path (`recreated`).
    const realResume = Agent.resume.bind(Agent);
    const resumeSpy = jest
      .spyOn(Agent, 'resume')
      .mockImplementation((agentId: string, opts?: Partial<AgentOptions>) =>
        realResume(agentId, {
          apiKey: opts?.apiKey,
          local: {
            ...(opts?.local ?? {}),
            cwd: FIXTURE_CWD,
            store: corruptedStore,
          },
        }),
      );
    const createSpy = jest
      .spyOn(Agent, 'create')
      .mockResolvedValueOnce(makeStubRecreatedAgent('agent-recreated-153-1'))
      .mockResolvedValueOnce(makeStubRecreatedAgent('agent-recreated-153-2'));

    const adapter = createCursorSdkAdapter({ cacheMax: 4 });
    const progressEvents: string[] = [];

    const first = await adapter.acquire(makeAdapterSpec(), {
      onProgress: (label) => progressEvents.push(label),
    });

    expect(first.mode).toBe('recreated');
    expect(first.agentId).toBe('agent-recreated-153-1');
    expect(adapter.isUnresumable(FIXTURE_AGENT_ID)).toBe(true);
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(progressEvents).toEqual(['Resuming agent…', 'Starting agent…']);

    // 3. Subsequent acquire after cache release skips Agent.resume for the failed 1.4.0 binding
    //    (one-time rebuild per open thread; no repeated resume loop).
    await adapter.release('thread-140-upgrade');
    const second = await adapter.acquire(makeAdapterSpec());

    expect(second.mode).toBe('recreated');
    expect(second.agentId).toBe('agent-recreated-153-2');
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledTimes(2);

    await adapter.disposeAll();
  });

  it('VT-21 (DoD-2): falls back cleanly to recreated when a 1.4.0 store has a mismatched workspace cwd', async () => {
    const storeDir = await copyFixtureToTempDir();
    const store = new JsonlLocalAgentStore(storeDir);

    const realResume = Agent.resume.bind(Agent);
    const resumeSpy = jest
      .spyOn(Agent, 'resume')
      .mockImplementation((agentId: string, opts?: Partial<AgentOptions>) =>
        realResume(agentId, {
          apiKey: opts?.apiKey,
          local: {
            ...(opts?.local ?? {}),
            cwd: '/different/workspace',
            store,
          },
        }),
      );
    const createSpy = jest
      .spyOn(Agent, 'create')
      .mockResolvedValueOnce(makeStubRecreatedAgent('agent-recreated-cwd-mismatch'));

    const adapter = createCursorSdkAdapter({ cacheMax: 4 });
    const acquired = await adapter.acquire(
      makeAdapterSpec({
        workspaceRef: '/different/workspace',
        compatibilityKey: 'composer-1.5|/different/workspace|none|',
      }),
    );

    expect(acquired.mode).toBe('recreated');
    expect(acquired.agentId).toBe('agent-recreated-cwd-mismatch');
    expect(adapter.isUnresumable(FIXTURE_AGENT_ID)).toBe(true);
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledTimes(1);

    await adapter.disposeAll();
  });
});
