import fs from 'fs';
import path from 'path';

const mockGit = jest.fn();
const mockWithLease = jest.fn(
  async (
    _key: string,
    operation: (lease: { signal: AbortSignal; assertOwned: () => Promise<void> }) => Promise<unknown>,
  ) => operation({
    signal: new AbortController().signal,
    assertOwned: jest.fn().mockResolvedValue(undefined),
  }),
);

jest.mock('fs');
jest.mock('../utils/dataDir', () => ({
  resolveDataRoot: () => '/data',
}));
jest.mock('../utils/asyncGit', () => ({
  git: (...args: unknown[]) => mockGit(...args),
  safeArgs: (dir: string, args: string[]) => ['-c', `safe.directory=${dir}`, ...args],
}));
jest.mock('../services/repoCacheLeaseService', () => ({
  withRepoCacheLease: (...args: unknown[]) => mockWithLease(...args as [
    string,
    (lease: { signal: AbortSignal; assertOwned: () => Promise<void> }) => Promise<unknown>,
  ]),
}));

import {
  COLD_CACHE_TIMEOUT_MS,
  USER_FACING_REPO_CACHE_LEASE_WAIT_MS,
  ensureRepoCache,
  fetchPinnedCommit,
  fetchRepositoryTip,
  REPO_CACHE_MIN_FREE_BYTES,
  resolveRepoCacheMinFreeBytes,
  RepoCacheDiskFullError,
  getRepoCacheDir,
  isRepoCacheDir,
  readRemoteBranchTip,
  repairRepoCache,
  resolveGitRemote,
} from '../services/repoCacheService';

const mockFs = fs as jest.Mocked<typeof fs>;

describe('repoCacheService', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      ADO_ORG: 'https://dev.azure.com/amergis',
      ADO_PAT: 'ado-secret',
      GITHUB_ORG: 'amergis',
      GITHUB_TOKEN: 'github-secret',
    };
    mockFs.existsSync.mockReturnValue(false);
    mockFs.readdirSync.mockReturnValue([] as never);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'abc123\n';
      return '';
    });
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('keys caches by provider, project, and repository — not branch', () => {
    const development = getRepoCacheDir({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });
    const release = getRepoCacheDir({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'release',
    });

    expect(development).toContain(path.join('repo-cache', 'ado-maxview-maxview-'));
    expect(development).not.toContain('development');
    expect(development).toBe(release);
  });

  it('recognizes only this host project mirrors as repo-cache dirs', () => {
    const mirror = getRepoCacheDir({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });

    expect(isRepoCacheDir(mirror)).toBe(true);
    expect(isRepoCacheDir(path.join(path.dirname(mirror), '..', 'brainstorm-repos', 'catalog-1'))).toBe(false);
    expect(isRepoCacheDir(path.dirname(mirror))).toBe(false);
  });

  it('reuses a legacy per-branch mirror when the per-repo mirror is absent', () => {
    mockFs.existsSync.mockImplementation((target) =>
      String(target).includes('-development-') && String(target).endsWith(`${path.sep}HEAD`),
    );

    const dir = getRepoCacheDir({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });

    expect(dir).toContain('development');
  });

  it('creates a credential-free remote with runtime-only authentication', () => {
    const remote = resolveGitRemote('ado', 'MaxView', 'MaxView');

    expect(remote.url).toBe('https://dev.azure.com/amergis/MaxView/_git/MaxView');
    expect(remote.url).not.toContain('ado-secret');
    expect(Object.values(remote.env).join(' ')).toContain('Basic');
    expect(Object.values(remote.env).join(' ')).not.toContain('ado-secret');
    expect(remote.secret).toBe('ado-secret');
  });

  it('encodes ADO project and repository URL path segments', () => {
    const remote = resolveGitRemote('ado', 'Max View', 'Time # Clock');

    expect(remote.url).toBe(
      'https://dev.azure.com/amergis/Max%20View/_git/Time%20%23%20Clock',
    );
  });

  it('uses GITHUB_ORG instead of the Apex product project as GitHub owner', () => {
    const remote = resolveGitRemote('github', 'Apex', 'Apex');

    expect(remote.url).toBe('https://github.com/amergis/Apex.git');
    expect(remote.url).not.toContain('github.com/Apex/Apex');
    expect(remote.url).not.toContain('github-secret');
    expect(remote.secret).toBe('github-secret');
  });

  it('honors an explicitly configured GitHub owner/repository value', () => {
    const remote = resolveGitRemote(
      'github',
      'Apex',
      'ryamiller-amergis/Apex',
    );

    expect(remote.url).toBe(
      'https://github.com/ryamiller-amergis/Apex.git',
    );
  });

  it('populates a cold cache with the complete repository history', async () => {
    const result = await ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });

    const cloneCall = mockGit.mock.calls.find(([args]) => (args as string[]).includes('clone'));
    expect(cloneCall?.[0]).toEqual(expect.arrayContaining([
      'clone',
      '--bare',
      '--progress',
    ]));
    expect(cloneCall?.[0]).not.toEqual(expect.arrayContaining(['--single-branch']));
    expect(JSON.stringify(cloneCall)).not.toContain('ado-secret');
    expect(cloneCall?.[1]).toEqual(expect.objectContaining({
      timeout: COLD_CACHE_TIMEOUT_MS,
      env: expect.objectContaining({ GIT_CONFIG_COUNT: '1' }),
    }));
    expect(mockFs.renameSync).toHaveBeenCalled();
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['fsck', '--full', '--no-dangling', '--progress', 'abc123']),
      expect.objectContaining({ timeout: COLD_CACHE_TIMEOUT_MS }),
    );
    expect(result).toEqual(expect.objectContaining({
      baseSha: 'abc123',
      mirrorHit: false,
    }));
  });

  it('incrementally refreshes an existing cache before returning its base SHA', async () => {
    mockFs.existsSync.mockReturnValue(true);

    const result = await ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });

    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining([
        'fetch',
        '--prune',
        'https://dev.azure.com/amergis/MaxView/_git/MaxView',
        '+refs/heads/*:refs/heads/*',
      ]),
      expect.objectContaining({ env: expect.objectContaining({ GIT_CONFIG_COUNT: '1' }) }),
    );
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['cat-file', '-e', 'abc123^{commit}']),
      expect.any(Object),
    );
    expect(mockGit.mock.calls.some(([args]) => (args as string[]).includes('fsck'))).toBe(false);
    expect(mockGit.mock.calls.some(([args]) => (args as string[]).includes('clone'))).toBe(false);
    expect(result.mirrorHit).toBe(true);
  });

  it('repairs a warm cache when its fetched head commit cannot be read', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'head123\n';
      if (args.includes('cat-file')) throw new Error('bad object head123');
      return '';
    });

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).resolves.toEqual(expect.objectContaining({ baseSha: 'head123' }));

    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['repack', '-a', '-d']),
      expect.any(Object),
    );
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining([
        'fetch',
        '--refetch',
        '--prune',
        'https://dev.azure.com/amergis/MaxView/_git/MaxView',
      ]),
      expect.any(Object),
    );
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['fsck', '--full', '--no-dangling', '--progress', 'head123']),
      expect.any(Object),
    );
  });

  it('does not replace an incomplete cache that active workspaces may reference', async () => {
    mockFs.existsSync.mockImplementation((target) =>
      String(target).endsWith('.git'),
    );

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).rejects.toThrow('incomplete');

    expect(mockFs.rmSync).not.toHaveBeenCalled();
    expect(mockGit.mock.calls.some(([args]) => (args as string[]).includes('clone'))).toBe(false);
  });

  it('uses the last verified cache when an incremental refresh is temporarily unavailable', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('fetch')) throw new Error('network unavailable');
      if (args.includes('rev-parse')) return 'cached123\n';
      return '';
    });

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).resolves.toEqual(expect.objectContaining({ baseSha: 'cached123', stale: true }));
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['fsck', '--full', '--no-dangling', '--progress', 'cached123']),
      expect.any(Object),
    );
  });

  it('does not hide authentication failures behind a stale cache', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('fetch')) throw new Error('Authentication failed');
      if (args.includes('rev-parse')) return 'cached123\n';
      return '';
    });

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).rejects.toThrow('Authentication failed');
  });

  it('removes a partial temporary cache when cold initialization fails', async () => {
    mockGit.mockRejectedValue(new Error('clone failed'));

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).rejects.toThrow('clone failed');

    expect(mockFs.rmSync).toHaveBeenCalledWith(
      expect.stringContaining('.tmp-'),
      { recursive: true, force: true },
    );
  });

  it('refuses a cold clone when the repository disk is nearly full', async () => {
    const statfs = jest.fn().mockResolvedValue({ bavail: 1024, bsize: 1024 * 1024 });
    const originalPromises = Object.getOwnPropertyDescriptor(mockFs, 'promises');
    Object.defineProperty(mockFs, 'promises', { value: { statfs }, configurable: true });
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const result = ensureRepoCache({
        provider: 'ado',
        project: 'MaxView',
        repo: 'MaxView',
        branch: 'development',
      });

      await expect(result).rejects.toBeInstanceOf(RepoCacheDiskFullError);
      await expect(result).rejects.toMatchObject({
        freeBytes: 1024 ** 3,
        requiredBytes: REPO_CACHE_MIN_FREE_BYTES,
      });
      expect(statfs).toHaveBeenCalledTimes(1);
      expect(mockGit.mock.calls.some(([args]) => (args as string[]).includes('clone'))).toBe(false);
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('[repo-cache] disk-low'));
    } finally {
      errorLog.mockRestore();
      if (originalPromises) Object.defineProperty(mockFs, 'promises', originalPromises);
      else delete (mockFs as { promises?: unknown }).promises;
    }
  });

  it('reads the minimum free space from REPO_CACHE_MIN_FREE_BYTES and falls back to 10 GiB', () => {
    expect(resolveRepoCacheMinFreeBytes({ REPO_CACHE_MIN_FREE_BYTES: '8589934592' })).toBe(
      8 * 1024 ** 3
    );
    expect(resolveRepoCacheMinFreeBytes({})).toBe(10 * 1024 ** 3);
    expect(resolveRepoCacheMinFreeBytes({ REPO_CACHE_MIN_FREE_BYTES: 'abc' })).toBe(10 * 1024 ** 3);
    expect(resolveRepoCacheMinFreeBytes({ REPO_CACHE_MIN_FREE_BYTES: '-5' })).toBe(10 * 1024 ** 3);
  });

  it('does not publish a cold cache that fails connectivity verification', async () => {
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'broken-cold\n';
      if (args.includes('fsck')) throw new Error('missing reachable tree');
      return '';
    });

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).rejects.toThrow('missing reachable tree');

    expect(mockFs.renameSync).not.toHaveBeenCalled();
    expect(mockFs.rmSync).toHaveBeenCalledWith(
      expect.stringContaining('.tmp-'),
      { recursive: true, force: true },
    );
  });

  it('repairs missing reachable objects by refetching without replacing the cache', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'repaired123\n';
      return '';
    });

    await expect(repairRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).resolves.toEqual(expect.objectContaining({ baseSha: 'repaired123' }));

    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining([
        'fetch',
        '--refetch',
        '--prune',
        'https://dev.azure.com/amergis/MaxView/_git/MaxView',
      ]),
      expect.any(Object),
    );
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['fsck', '--full', '--no-dangling', '--progress', 'repaired123']),
      expect.any(Object),
    );
    expect(mockFs.rmSync).not.toHaveBeenCalled();
  });

  it('compacts the mirror after a repair refetch, before verifying it', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'repaired123\n';
      return '';
    });

    await repairRepoCache({
      provider: 'ado',
      project: 'MatterWorx',
      repo: 'MatterWorx',
      branch: 'main',
    });

    const verbs = mockGit.mock.calls.map(([args]) =>
      (args as string[]).find((arg) => ['fetch', 'repack', 'fsck'].includes(arg)),
    ).filter(Boolean);
    expect(verbs).toEqual(['fetch', 'repack', 'fsck']);
    const repack = mockGit.mock.calls.find(([args]) => (args as string[]).includes('repack'));
    expect(repack?.[0]).toEqual(expect.arrayContaining(['repack', '-a', '-d']));
    expect(repack?.[1]).toEqual(expect.objectContaining({
      timeout: COLD_CACHE_TIMEOUT_MS,
      abortSignal: expect.any(AbortSignal),
    }));
    expect(repack?.[1]).not.toHaveProperty('idleTimeout');
  });

  it('keeps a successful repair when compaction fails', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'repaired123\n';
      if (args.includes('repack')) throw new Error('No space left on device');
      return '';
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(repairRepoCache({
      provider: 'ado',
      project: 'MatterWorx',
      repo: 'MatterWorx',
      branch: 'main',
    })).resolves.toEqual(expect.objectContaining({ baseSha: 'repaired123' }));

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('phase=compact-failed reason=refetch'));
    expect(mockGit).toHaveBeenCalledWith(
      expect.arrayContaining(['fsck', '--full', '--no-dangling', '--progress', 'repaired123']),
      expect.any(Object),
    );
    warn.mockRestore();
  });

  it('coalesces a queued repair after another instance completed it', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockFs.readFileSync
      .mockReturnValueOnce('repair-before\n' as never)
      .mockReturnValueOnce('repair-after\n' as never);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'already-fixed\n';
      return '';
    });

    await expect(repairRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).resolves.toEqual(expect.objectContaining({ baseSha: 'already-fixed' }));

    expect(mockGit.mock.calls.some(([args]) =>
      (args as string[]).includes('--refetch'),
    )).toBe(false);
  });

  it('preserves the canonical cache when a warm repair fails', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('rev-parse')) return 'broken123\n';
      if (args.includes('cat-file')) throw new Error('missing commit object');
      if (args.includes('--refetch')) throw new Error('repair unavailable');
      return '';
    });

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).rejects.toThrow('repair unavailable');

    expect(mockFs.rmSync).not.toHaveBeenCalled();
    expect(mockGit.mock.calls.some(([args]) => (args as string[]).includes('clone'))).toBe(false);
  });

  it('retries cold cache initialization once after cleaning the failed attempt', async () => {
    let cloneAttempts = 0;
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('clone')) {
        cloneAttempts += 1;
        if (cloneAttempts === 1) throw new Error('transient clone failure');
      }
      if (args.includes('rev-parse')) return 'retry123\n';
      return '';
    });

    await expect(ensureRepoCache({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).resolves.toEqual(expect.objectContaining({ baseSha: 'retry123' }));

    expect(cloneAttempts).toBe(2);
    expect(mockFs.rmSync).toHaveBeenCalledWith(
      expect.stringContaining('.tmp-'),
      { recursive: true, force: true },
    );
  });

  // VT-09 — fetchRepositoryTip refuses missing mirror (no cold clone)
  it('VT-09: fetchRepositoryTip errors when mirror is missing and never cold-clones', async () => {
    mockFs.existsSync.mockReturnValue(false);

    await expect(fetchRepositoryTip({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    })).rejects.toThrow(/must Clone/i);

    expect(mockGit.mock.calls.some(([args]) => (args as string[]).includes('clone'))).toBe(false);
    expect(mockWithLease).not.toHaveBeenCalled();
  });

  it('bounds user-facing tip-fetch lease waits below the chat preparation deadline', async () => {
    mockFs.existsSync.mockReturnValue(true);

    await fetchRepositoryTip({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });

    expect(mockWithLease).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Function),
      { waitMs: USER_FACING_REPO_CACHE_LEASE_WAIT_MS },
    );
  });

  it('reads a remote branch tip with ls-remote and does not fetch objects', async () => {
    const sha = 'b'.repeat(40);
    mockGit.mockResolvedValue(`${sha}\trefs/heads/development\n`);

    const tip = await readRemoteBranchTip({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    });

    expect(tip).toBe(sha);
    const args = mockGit.mock.calls[0][0] as string[];
    expect(args).toEqual(
      expect.arrayContaining(['ls-remote', '--heads', 'refs/heads/development']),
    );
    expect(args).not.toContain('fetch');
    expect(args).not.toContain('clone');
  });

  it('fetches only the pinned SHA into an existing mirror', async () => {
    mockFs.existsSync.mockReturnValue(true);
    const sha = 'c'.repeat(40);
    let sawCommit = false;
    mockGit.mockImplementation(async (args: string[]) => {
      if (args.includes('cat-file')) {
        if (!sawCommit) throw new Error('missing commit');
        return '';
      }
      if (args.includes('fetch')) {
        sawCommit = true;
        return '';
      }
      return '';
    });

    await expect(fetchPinnedCommit({
      provider: 'ado',
      project: 'MaxView',
      repo: 'MaxView',
      branch: 'development',
    }, sha)).resolves.toBe(true);

    const fetchArgs = mockGit.mock.calls
      .map(([args]) => args as string[])
      .find((args) => args.includes('fetch'));
    expect(fetchArgs).toEqual(
      expect.arrayContaining([
        'fetch',
        '--no-tags',
        'https://dev.azure.com/amergis/MaxView/_git/MaxView',
        sha,
      ]),
    );
    expect(fetchArgs).not.toContain('origin');
    expect(fetchArgs?.some((arg) => arg.includes('refs/heads/*'))).toBe(false);
  });

  it('removes stale pack temps before fetching, and leaves in-flight ones alone', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockFs.readdirSync.mockReturnValue(
      ['tmp_pack_abandoned', 'tmp_pack_inflight', 'pack-real.pack'] as never,
    );
    mockFs.statSync.mockImplementation((target) => ({
      mtimeMs: String(target).endsWith('tmp_pack_abandoned')
        ? Date.now() - COLD_CACHE_TIMEOUT_MS - 1_000
        : Date.now(),
    }) as fs.Stats);

    try {
      await fetchRepositoryTip({
        provider: 'ado',
        project: 'MaxView',
        repo: 'MaxView',
        branch: 'development',
      });

      const removed = mockFs.rmSync.mock.calls.map(([target]) => String(target));
      expect(removed).toEqual([expect.stringContaining('tmp_pack_abandoned')]);
    } finally {
      mockFs.readdirSync.mockReset();
      mockFs.statSync.mockReset();
    }
  });

  it('writes pin-fetch identity only after taking the cache lease', async () => {
    mockFs.existsSync.mockReturnValue(true);
    mockGit.mockResolvedValue('');
    const order: string[] = [];
    const originalLease = mockWithLease.getMockImplementation();
    mockWithLease.mockImplementation(
      async (
        _key: string,
        operation: (lease: { signal: AbortSignal; assertOwned: () => Promise<void> }) => Promise<unknown>,
      ) => {
        order.push('lease');
        return operation({
          signal: new AbortController().signal,
          assertOwned: jest.fn().mockResolvedValue(undefined),
        });
      },
    );
    mockFs.writeFileSync.mockImplementation((file: fs.PathOrFileDescriptor) => {
      if (String(file).includes('apex-cache-identity.json')) order.push('identity');
    });

    try {
      await expect(fetchPinnedCommit({
        provider: 'ado',
        project: 'MaxView',
        repo: 'MaxView',
        branch: 'development',
      }, 'a'.repeat(40))).resolves.toBe(true);

      expect(order[0]).toBe('lease');
      expect(order).toContain('identity');
    } finally {
      if (originalLease) mockWithLease.mockImplementation(originalLease);
      mockFs.writeFileSync.mockReset();
    }
  });
});
