import type { IssueReceipts } from '../services/githubIssueReceipts';

const mockReceipts = new Map<string, IssueReceipts>();
jest.mock('../services/githubIssueReceipts', () => ({
  changeIssueReceipts: async (id: string, fingerprint: string, change: (items: IssueReceipts['items']) => unknown) => {
    const ledger = mockReceipts.get(id) ?? { fingerprint, items: {} };
    if (ledger.fingerprint !== fingerprint) throw new Error('The approved proposal or default repository changed.');
    mockReceipts.set(id, ledger);
    return change(ledger.items);
  },
}));

const mockSkillRows = jest.fn<Promise<Array<{ skillRepo: string; isDefault: boolean }>>, []>();
const mockCatalogRows = jest.fn<Promise<Array<{ cloneUrl: string }>>, []>();

jest.mock('../db/drizzle', () => ({
  db: {
    select: (fields: Record<string, unknown>) => ({
      from: () => ({
        where: () => ('skillRepo' in fields ? mockSkillRows() : mockCatalogRows()),
      }),
    }),
  },
}));

import {
  buildGitHubApiUrl,
  GITHUB_OPERATIONS,
  GITHUB_WRITE_OPERATIONS,
  resolveProjectGitHubScope,
  resolveRepository,
  type GitHubProjectScope,
} from '../services/githubConnectorOperations';
import { playbookConnectorHandler, playbookConnectorHandlerKeys } from '../services/playbookConnectorHandlers';
import { PLAYBOOK_CONNECTORS } from '../../shared/types/playbookConnectors';

const SCOPE: GitHubProjectScope = {
  project: 'Apex',
  defaultOwner: 'acme',
  allowedOwners: ['acme', 'acme-labs'],
};

function respond(
  body: unknown,
  init: { status?: number; contentType?: string; headers?: Record<string, string> } = {},
): Response {
  const status = init.status ?? 200;
  const raw = body === null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
  return new Response(raw, {
    status,
    headers: {
      ...(raw !== null ? { 'content-type': init.contentType ?? 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });
}

describe('GitHub connector catalog and handlers', () => {
  it('registers a handler for every GitHub operation and matches read/write access', () => {
    const github = PLAYBOOK_CONNECTORS.find((connector) => connector.id === 'github')!;
    expect(github).toBeDefined();
    const handled = new Set(playbookConnectorHandlerKeys());

    for (const operation of github.operations) {
      expect(handled.has(`github/${operation.id}`)).toBe(true);
    }
    for (const id of Object.keys(GITHUB_OPERATIONS)) {
      expect(github.operations.find((op) => op.id === id)?.access).toBe('read');
    }
    for (const id of Object.keys(GITHUB_WRITE_OPERATIONS)) {
      expect(github.operations.find((op) => op.id === id)?.access).toBe('write');
    }
    expect(Object.keys(GITHUB_WRITE_OPERATIONS).filter((id) => id in GITHUB_OPERATIONS)).toEqual([]);
  });
});

describe('resolveProjectGitHubScope and resolveRepository', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSkillRows.mockResolvedValue([]);
    mockCatalogRows.mockResolvedValue([]);
    process.env.GITHUB_ORG = 'acme';
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('combines GITHUB_ORG with project GitHub skill settings and brainstorm repositories', async () => {
    mockSkillRows.mockResolvedValue([
      { skillRepo: 'acme-platform/apex', isDefault: true },
    ]);
    mockCatalogRows.mockResolvedValue([
      { cloneUrl: 'https://github.com/acme-labs/shared.git' },
      { cloneUrl: 'https://dev.azure.com/acme/MaxView/_git/web' },
    ]);

    const scope = await resolveProjectGitHubScope('Apex');
    expect(scope.defaultOwner).toBe('acme-platform');
    expect(scope.defaultRepository).toBe('acme-platform/apex');
    expect(scope.allowedOwners).toEqual(['acme-platform', 'acme-labs', 'acme']);
  });

  it('throws when neither GITHUB_ORG nor a project GitHub repository is configured', async () => {
    delete process.env.GITHUB_ORG;
    await expect(resolveProjectGitHubScope('Apex')).rejects.toThrow(/GitHub organization is not configured/);
  });

  it('resolves a bare default only against GITHUB_ORG, never an unrelated project repository', async () => {
    mockSkillRows.mockResolvedValue([{ skillRepo: 'api', isDefault: true }]);
    mockCatalogRows.mockResolvedValue([{ cloneUrl: 'https://github.com/acme-labs/other' }]);
    expect((await resolveProjectGitHubScope('Apex')).defaultRepository).toBe('acme/api');
    delete process.env.GITHUB_ORG;
    expect((await resolveProjectGitHubScope('Apex')).defaultRepository).toBeUndefined();
  });

  it('resolves bare and qualified repositories within allowed owners and rejects foreign owners', () => {
    expect(resolveRepository(SCOPE, 'api')).toEqual({ owner: 'acme', repo: 'api' });
    expect(resolveRepository(SCOPE, 'ACME-LABS/web')).toEqual({ owner: 'ACME-LABS', repo: 'web' });
    expect(() => resolveRepository(SCOPE, 'other-org/api')).toThrow(/outside the GitHub organizations/);
    expect(() => resolveRepository(SCOPE, '../secret')).toThrow();
    expect(() => resolveRepository(SCOPE, 'a/b/c')).toThrow();
  });
});

describe('buildGitHubApiUrl', () => {
  it('allows repository paths in allowed organizations with or without a leading slash', () => {
    expect(buildGitHubApiUrl(SCOPE, 'repos/acme/api/pulls?state=open', 'read').toString())
      .toBe('https://api.github.com/repos/acme/api/pulls?state=open');
    expect(buildGitHubApiUrl(SCOPE, '/repos/acme-labs/web/git/refs', 'write').toString())
      .toBe('https://api.github.com/repos/acme-labs/web/git/refs');
  });

  it('allows org reads for allowed owners and blocks org-level writes', () => {
    expect(buildGitHubApiUrl(SCOPE, 'orgs/acme/teams', 'read').pathname).toBe('/orgs/acme/teams');
    expect(() => buildGitHubApiUrl(SCOPE, 'orgs/acme/teams', 'write')).toThrow(/Write paths must target a repository/);
  });

  it('scopes search reads to the default organization when omitted and rejects foreign org qualifiers', () => {
    const scoped = buildGitHubApiUrl(SCOPE, 'search/issues?q=is%3Aopen+label%3Abug', 'read');
    expect(scoped.searchParams.get('q')).toBe('is:open label:bug org:acme');

    const explicit = buildGitHubApiUrl(SCOPE, 'search/code?q=auth+repo%3Aacme-labs%2Fweb', 'read');
    expect(explicit.searchParams.get('q')).toBe('auth repo:acme-labs/web');

    expect(() => buildGitHubApiUrl(SCOPE, 'search/issues?q=is%3Aopen+org%3Aother', 'read'))
      .toThrow(/outside Apex's GitHub organization/);
    expect(() => buildGitHubApiUrl(SCOPE, 'search/issues?q=is%3Aopen+-org%3Aacme', 'read'))
      .not.toThrow();
    expect(
      buildGitHubApiUrl(SCOPE, 'search/issues?q=is%3Aopen+-org%3Aacme', 'read').searchParams.get('q'),
    ).toBe('is:open -org:acme org:acme');
  });

  it.each([
    ['an absolute URL', 'https://evil.example/repos/acme/api'],
    ['a protocol-relative URL', '//evil.example/repos/acme/api'],
    ['a parent segment', 'repos/acme/api/../../other/repo'],
    ['an encoded parent segment', 'repos/acme/%2e%2e/other/repo'],
    ['an encoded slash', 'repos/acme%2Fother/api/pulls'],
    ['a foreign organization', 'repos/foreign/api/pulls'],
    ['an unsupported root', 'user/repos'],
    ['a backslash', 'repos\\acme\\api'],
    ['an empty path', '   '],
  ])('refuses %s', (_label, path) => {
    expect(() => buildGitHubApiUrl(SCOPE, path, 'read')).toThrow();
  });
});

describe('GitHub read and write operations', () => {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GITHUB_TOKEN = 'ghs_test_token';
    process.env.GITHUB_ORG = 'acme';
    delete process.env.GITHUB_PAT;
    delete process.env.GH_SKILL_TOKEN;
    mockSkillRows.mockResolvedValue([]);
    mockCatalogRows.mockResolvedValue([]);
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
    process.env = originalEnv;
  });

  function lastUrl(): URL {
    const calls = fetchMock.mock.calls;
    return new URL(String(calls[calls.length - 1][0]));
  }

  it('lists repositories and falls back from /orgs to /users on 404', async () => {
    fetchMock
      .mockResolvedValueOnce(respond({ message: 'Not Found' }, { status: 404 }))
      .mockResolvedValueOnce(respond([
        {
          id: 10,
          name: 'apex-ui',
          full_name: 'acme/apex-ui',
          default_branch: 'main',
          private: true,
          archived: false,
          html_url: 'https://github.com/acme/apex-ui',
          updated_at: '2026-12-01T00:00:00Z',
        },
        {
          id: 11,
          name: 'docs',
          full_name: 'acme/docs',
          default_branch: 'main',
          private: false,
          archived: false,
          html_url: 'https://github.com/acme/docs',
        },
      ]));

    const result = JSON.parse(await GITHUB_OPERATIONS['list-repositories']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { startsWith: 'apex' },
    }));

    expect(lastUrl().pathname).toBe('/users/acme/repos');
    expect(result).toEqual([{
      id: 10,
      name: 'apex-ui',
      fullName: 'acme/apex-ui',
      defaultBranch: 'main',
      isPrivate: true,
      archived: false,
      htmlUrl: 'https://github.com/acme/apex-ui',
      updatedAt: '2026-12-01T00:00:00Z',
    }]);
  });

  it('lists branches or tags by prefix', async () => {
    fetchMock.mockResolvedValue(respond([
      { ref: 'refs/tags/v1.2.0' },
      { ref: 'refs/tags/v1.1.0' },
    ]));

    const result = JSON.parse(await GITHUB_OPERATIONS['list-refs']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', kind: 'tags', startsWith: 'v1.' },
    }));

    expect(lastUrl().pathname).toBe('/repos/acme/api/git/matching-refs/tags/v1.');
    expect(result).toEqual(['v1.1.0', 'v1.2.0']);
  });

  it('reads base64 file content and directory entries with get-file', async () => {
    fetchMock.mockResolvedValueOnce(respond({
      type: 'file',
      encoding: 'base64',
      content: Buffer.from('# Hello Apex\n', 'utf8').toString('base64'),
    }));

    const text = await GITHUB_OPERATIONS['get-file']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', path: 'docs/README.md', ref: 'main' },
    });
    expect(lastUrl().pathname).toBe('/repos/acme/api/contents/docs/README.md');
    expect(lastUrl().searchParams.get('ref')).toBe('main');
    expect(text).toBe('# Hello Apex\n');

    fetchMock.mockResolvedValueOnce(respond([
      { name: 'index.ts', path: 'src/index.ts', type: 'file', size: 120 },
      { name: 'routes', path: 'src/routes', type: 'dir', size: 0 },
    ]));

    const entries = JSON.parse(await GITHUB_OPERATIONS['get-file']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', path: 'src' },
    }));
    expect(entries.map((entry: { name: string }) => entry.name)).toEqual(['routes', 'index.ts']);
  });

  it('compares two refs and trims commit and file metadata', async () => {
    fetchMock.mockResolvedValue(respond({
      status: 'ahead',
      ahead_by: 1,
      behind_by: 0,
      total_commits: 1,
      html_url: 'https://github.com/acme/api/compare/v1.0.0...main',
      commits: [{
        sha: 'abc123',
        author: { login: 'ada' },
        commit: { message: 'feat: add connector', author: { name: 'Ada', date: '2026-12-01T00:00:00Z' } },
      }],
      files: [{ filename: 'src/index.ts', status: 'modified', additions: 10, deletions: 2, changes: 12, patch: 'ignored' }],
    }));

    const result = JSON.parse(await GITHUB_OPERATIONS['compare-refs']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', base: 'v1.0.0', head: 'release/1.1' },
    }));

    expect(lastUrl().pathname).toBe('/repos/acme/api/compare/v1.0.0...release/1.1');
    expect(result.aheadBy).toBe(1);
    expect(result.commits[0]).toEqual({
      sha: 'abc123',
      message: 'feat: add connector',
      author: 'ada',
      date: '2026-12-01T00:00:00Z',
    });
    expect(JSON.stringify(result)).not.toContain('ignored');
  });

  it('lists merged pull requests and prefixes bare head branches with the repository owner', async () => {
    fetchMock.mockResolvedValue(respond([
      {
        number: 1,
        title: 'Closed without merge',
        state: 'closed',
        merged_at: null,
        user: { login: 'bob' },
        head: { ref: 'feat/abandoned', sha: '111' },
        base: { ref: 'main' },
        html_url: 'https://github.com/acme/api/pull/1',
      },
      {
        number: 2,
        title: 'Shipped feature',
        state: 'closed',
        merged_at: '2026-12-02T00:00:00Z',
        user: { login: 'ada' },
        head: { ref: 'feat/ship', sha: '222' },
        base: { ref: 'main' },
        html_url: 'https://github.com/acme/api/pull/2',
      },
    ]));

    const result = JSON.parse(await GITHUB_OPERATIONS['list-pull-requests']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', state: 'merged', head: 'feat/ship' },
    }));

    expect(lastUrl().searchParams.get('state')).toBe('closed');
    expect(lastUrl().searchParams.get('head')).toBe('acme:feat/ship');
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(expect.objectContaining({
      number: 2,
      merged: true,
      author: 'ada',
    }));
  });

  it('gets a pull request with reviews and check summary', async () => {
    fetchMock
      .mockResolvedValueOnce(respond({
        number: 9,
        title: 'Fix auth',
        state: 'open',
        body: 'Fixes token refresh.',
        user: { login: 'ada' },
        head: { ref: 'fix/auth', sha: 'deadbeef' },
        base: { ref: 'main' },
        labels: [{ name: 'security' }],
        requested_reviewers: [{ login: 'grace' }],
        html_url: 'https://github.com/acme/api/pull/9',
      }))
      .mockResolvedValueOnce(respond([
        { user: { login: 'grace' }, state: 'APPROVED', submitted_at: '2026-12-02T01:00:00Z' },
      ]))
      .mockResolvedValueOnce(respond({
        total_count: 2,
        check_runs: [
          { name: 'unit-tests', status: 'completed', conclusion: 'success' },
          { name: 'lint', status: 'completed', conclusion: 'failure' },
        ],
      }));

    const result = JSON.parse(await GITHUB_OPERATIONS['get-pull-request']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', pullRequestNumber: '9' },
    }));

    expect(result).toEqual(expect.objectContaining({
      number: 9,
      labels: ['security'],
      requestedReviewers: ['grace'],
      reviews: [{ author: 'grace', state: 'APPROVED', submittedAt: '2026-12-02T01:00:00Z' }],
      checksSummary: expect.objectContaining({ total: 2, passed: 1, failed: 1, pending: 0 }),
    }));
  });

  describe('get PR review input', () => {
    const url = 'https://github.com/acme/api/pull/9';
    const baseSha = 'a'.repeat(40);
    const headSha = 'b'.repeat(40);
    const metadata = { number: 9, head: { sha: headSha }, base: { sha: baseSha }, body: 'Author says Playwright passed.' };
    const read = (pullRequestUrl = url, documents?: Record<string, string>) => GITHUB_OPERATIONS['get-pull-request-review-input']({
      project: 'Apex', scope: SCOPE, parameters: { pullRequestUrl, ...documents },
    });

    it('gets the diff and checks for the same immutable revision', async () => {
      fetchMock
        .mockResolvedValueOnce(respond(metadata))
        .mockResolvedValueOnce(respond('diff --git a/file.ts b/file.ts\n+test();', { contentType: 'text/plain' }))
        .mockResolvedValueOnce(respond({
          total_count: 2,
          check_runs: [
            { name: 'lint', status: 'completed', conclusion: 'success' },
            { name: 'Playwright', status: 'in_progress' },
          ],
        }));

      expect(JSON.parse(await read())).toMatchObject({
        pullRequestUrl: url, baseSha, headSha, diff: expect.stringContaining('+test();'),
        body: metadata.body, diffStatus: 'complete',
        checksSummary: { total: 2, passed: 1, pending: 1 },
      });
      expect(fetchMock.mock.calls.map(([target, init]) => [String(target), init?.method])).toEqual([
        ['https://api.github.com/repos/acme/api/pulls/9', 'GET'],
        [`https://api.github.com/repos/acme/api/compare/${baseSha}...${headSha}`, 'GET'],
        [`https://api.github.com/repos/acme/api/commits/${headSha}/check-runs?per_page=100`, 'GET'],
      ]);
      expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('accept')).toBe('application/vnd.github.diff');
    });

    const spec = { path: 'spec/SPEC-export.md', markdown: '# Approved scope\n\nAn exact second paragraph.' };
    const plan = { path: 'tasks/export-plan.md', markdown: '# Technical plan' };
    const documents = {
      specification: JSON.stringify({ files: [spec] }),
      implementationPlan: JSON.stringify({ files: [plan] }),
    };
    const matchedLink = (path: string, ref = headSha) => `https://github.com/acme/api/blob/${ref}/${path}`;
    const bodyWithLinks = `[Spec](${matchedLink(spec.path)})\n[Plan](${matchedLink(plan.path, 'cursor/export')})`;
    const asGitHubFile = (markdown: string) => respond({
      type: 'file', encoding: 'base64', content: Buffer.from(markdown).toString('base64'),
    });

    it('verifies the approved files and links at the same immutable head as the diff', async () => {
      fetchMock
        .mockResolvedValueOnce(respond({ ...metadata, head: { ...metadata.head, ref: 'cursor/export' }, body: bodyWithLinks }))
        .mockResolvedValueOnce(asGitHubFile(spec.markdown.replace(/\n/g, '\r\n') + '\r\n'))
        .mockResolvedValueOnce(asGitHubFile(plan.markdown))
        .mockResolvedValueOnce(respond('diff --git a/file.ts b/file.ts\n+test();', { contentType: 'text/plain' }))
        .mockResolvedValueOnce(respond({ total_count: 0, check_runs: [] }));

      expect(JSON.parse(await read(url, documents))).toMatchObject({
        headSha, verifiedDocuments: [matchedLink(spec.path), matchedLink(plan.path)], diffStatus: 'complete',
      });
      expect(fetchMock.mock.calls.slice(1, 3).map(([target]) => String(target))).toEqual([
        `https://api.github.com/repos/acme/api/contents/${spec.path}?ref=${headSha}`,
        `https://api.github.com/repos/acme/api/contents/${plan.path}?ref=${headSha}`,
      ]);
    });

    it.each([
      { body: metadata.body, file: asGitHubFile(spec.markdown), reason: 'does not link' },
      { body: bodyWithLinks, file: respond({ message: 'Not Found' }, { status: 404 }), reason: 'Could not read the approved document' },
      { body: bodyWithLinks, file: asGitHubFile('# Unapproved text'), reason: 'does not contain the approved content' },
    ])('refuses to report delivery when the PR $reason', async ({ body, file, reason }) => {
      fetchMock.mockResolvedValueOnce(respond({ ...metadata, head: { ...metadata.head, ref: 'cursor/export' }, body }));
      if (body === bodyWithLinks) fetchMock.mockResolvedValueOnce(file).mockResolvedValueOnce(asGitHubFile(plan.markdown));
      await expect(read(url, documents)).rejects.toThrow(reason);
      expect(fetchMock.mock.calls.every(([target]) => !String(target).includes('/compare/'))).toBe(true);
    });

    it.each([
      'https://other.example/acme/api/pull/9',
      'https://github.com/other-org/api/pull/9',
      'https://github.com/acme/api/issues/9',
    ])('refuses an invalid or out-of-project URL before reading it: %s', async (invalidUrl) => {
      await expect(read(invalidUrl)).rejects.toThrow();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('marks a capped diff and unavailable checks', async () => {
      const largeDiff = 'diff --git a/file.ts b/file.ts\n' + '+line\n'.repeat(12_000);
      fetchMock
        .mockResolvedValueOnce(respond(metadata))
        .mockResolvedValueOnce(respond(largeDiff, { contentType: 'text/plain' }))
        .mockResolvedValueOnce(respond({ message: 'Not authorized' }, { status: 403 }));
      const input = JSON.parse(await read());
      expect(input).toMatchObject({ diffStatus: 'truncated', checksSummary: null, headSha });
      expect(largeDiff.startsWith(input.diff)).toBe(true);
      expect(input.diff.length).toBeLessThan(largeDiff.length);
    });

    it('does not present a missing file as a complete diff', async () => {
      fetchMock
        .mockResolvedValueOnce(respond({ ...metadata, changed_files: 2 }))
        .mockResolvedValueOnce(respond('diff --git a/file.ts b/file.ts\n+test();', { contentType: 'text/plain' }))
        .mockResolvedValueOnce(respond({ total_count: 0, check_runs: [] }));
      expect(JSON.parse(await read())).toMatchObject({
        diffStatus: 'truncated', reason: 'The diff file count does not match the pull request.',
      });
    });

    it('preserves the PR link and reports when GitHub cannot supply a diff', async () => {
      fetchMock
        .mockResolvedValueOnce(respond(metadata))
        .mockResolvedValueOnce(respond({ message: 'Not found' }, { status: 404 }))
        .mockResolvedValueOnce(respond({ total_count: 0, check_runs: [] }));
      expect(JSON.parse(await read())).toMatchObject({
        pullRequestUrl: url, headSha, diffStatus: 'unavailable', diff: '',
        reason: expect.stringContaining('GitHub answered 404'),
        checksSummary: { total: 0 },
      });
    });
  });

  it('lists repository issues without pull requests and supports org-wide issue search', async () => {
    fetchMock.mockResolvedValueOnce(respond([
      { number: 3, title: 'Real bug', state: 'open', user: { login: 'ada' }, labels: [{ name: 'bug' }], assignees: [], html_url: 'u1' },
      { number: 4, title: 'A PR', state: 'open', pull_request: { url: 'x' }, html_url: 'u2' },
    ]));

    const repoIssues = JSON.parse(await GITHUB_OPERATIONS['list-issues']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api' },
    }));
    expect(repoIssues).toHaveLength(1);
    expect(repoIssues[0].number).toBe(3);

    fetchMock.mockResolvedValueOnce(respond({
      total_count: 1,
      items: [{ number: 8, title: 'Timeout spike', state: 'open', user: { login: 'grace' }, labels: [], assignees: [], html_url: 'u8' }],
    }));

    const searched = JSON.parse(await GITHUB_OPERATIONS['list-issues']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { query: 'timeout', labels: 'incident, p1' },
    }));
    expect(lastUrl().pathname).toBe('/search/issues');
    expect(lastUrl().searchParams.get('q')).toContain('org:acme');
    expect(lastUrl().searchParams.get('q')).toContain('is:issue');
    expect(searched.totalMatched).toBe(1);
  });

  it('gets an issue with comments, workflow runs, releases, and rest-get', async () => {
    fetchMock
      .mockResolvedValueOnce(respond({
        number: 15,
        title: 'Outage',
        state: 'open',
        body: 'Details',
        user: { login: 'ada' },
        labels: [],
        assignees: [{ login: 'grace' }],
        html_url: 'https://github.com/acme/api/issues/15',
      }))
      .mockResolvedValueOnce(respond([
        { id: 99, user: { login: 'grace' }, body: 'Investigating', created_at: '2026-12-02T00:00:00Z' },
      ]));

    const issue = JSON.parse(await GITHUB_OPERATIONS['get-issue']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', issueNumber: '15' },
    }));
    expect(issue.assignees).toEqual(['grace']);
    expect(issue.comments).toEqual([{
      id: 99,
      author: 'grace',
      body: 'Investigating',
      createdAt: '2026-12-02T00:00:00Z',
    }]);

    fetchMock.mockResolvedValueOnce(respond({
      workflow_runs: [{
        id: 501,
        name: 'CI',
        event: 'push',
        status: 'completed',
        conclusion: 'failure',
        head_branch: 'main',
        head_sha: 'abc',
        run_number: 44,
        html_url: 'https://github.com/acme/api/actions/runs/501',
      }],
    }));
    const runs = JSON.parse(await GITHUB_OPERATIONS['list-workflow-runs']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api', workflow: 'pr-tests.yml', branch: 'main' },
    }));
    expect(lastUrl().pathname).toBe('/repos/acme/api/actions/workflows/pr-tests.yml/runs');
    expect(runs[0].conclusion).toBe('failure');

    fetchMock.mockResolvedValueOnce(respond([{
      id: 70,
      tag_name: 'v1.4.0',
      name: '1.4.0',
      draft: false,
      prerelease: false,
      author: { login: 'ada' },
      body: 'Notes',
      html_url: 'https://github.com/acme/api/releases/tag/v1.4.0',
    }]));
    const releases = JSON.parse(await GITHUB_OPERATIONS['list-releases']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api' },
    }));
    expect(releases[0].tagName).toBe('v1.4.0');

    fetchMock.mockResolvedValueOnce(respond([{ slug: 'platform-eng' }]));
    const teams = JSON.parse(await GITHUB_OPERATIONS['rest-get']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { path: 'orgs/acme/teams' },
    }));
    expect(teams).toEqual([{ slug: 'platform-eng' }]);
  });

  it('includes rate-limit details on 403/429 and detects missing credentials', async () => {
    fetchMock.mockResolvedValueOnce(respond(
      { message: 'API rate limit exceeded' },
      { status: 403, headers: { 'retry-after': '12' } },
    ));

    await expect(GITHUB_OPERATIONS['list-releases']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api' },
    })).rejects.toThrow(/rate-limited; retry after 12s/);

    delete process.env.GITHUB_TOKEN;
    await expect(GITHUB_OPERATIONS['list-releases']({
      project: 'Apex',
      scope: SCOPE,
      parameters: { repository: 'api' },
    })).rejects.toThrow(/not configured/);
  });

  describe('write operations', () => {
    it('creates and updates/merges a pull request', async () => {
      fetchMock.mockResolvedValueOnce(respond({
        number: 21,
        state: 'open',
        draft: true,
        html_url: 'https://github.com/acme/api/pull/21',
      }));

      const created = JSON.parse(await GITHUB_WRITE_OPERATIONS['create-pull-request']({
        project: 'Apex',
        scope: SCOPE,
        parameters: {
          repository: 'api',
          head: 'feat/github',
          base: 'main',
          title: 'Add GitHub connector',
          body: 'Summary',
          draft: 'true',
        },
      }));
      expect(created).toEqual({
        number: 21,
        state: 'open',
        isDraft: true,
        url: 'https://github.com/acme/api/pull/21',
      });

      fetchMock
        .mockResolvedValueOnce(respond({
          number: 21,
          state: 'open',
          html_url: 'https://github.com/acme/api/pull/21',
        }))
        .mockResolvedValueOnce(respond({ merged: true }));

      const merged = JSON.parse(await GITHUB_WRITE_OPERATIONS['update-pull-request']({
        project: 'Apex',
        scope: SCOPE,
        parameters: {
          repository: 'api',
          pullRequestNumber: '21',
          title: 'Add GitHub connector (ready)',
          mergeMethod: 'squash',
        },
      }));
      expect(merged).toEqual({
        number: 21,
        state: 'closed',
        merged: true,
        url: 'https://github.com/acme/api/pull/21',
      });
    });

    it('creates an issue, updates an issue, and posts a comment', async () => {
      fetchMock.mockResolvedValueOnce(respond({
        number: 33,
        title: 'Flaky test',
        state: 'open',
        html_url: 'https://github.com/acme/api/issues/33',
      }));
      const created = JSON.parse(await GITHUB_WRITE_OPERATIONS['create-issue']({
        project: 'Apex',
        scope: SCOPE,
        parameters: {
          repository: 'api',
          title: 'Flaky test',
          labels: 'bug, ci',
          assignees: 'ada',
        },
      }));
      expect(created.number).toBe(33);
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        title: 'Flaky test',
        body: '',
        labels: ['bug', 'ci'],
        assignees: ['ada'],
      });

      fetchMock.mockResolvedValueOnce(respond({
        number: 33,
        state: 'closed',
        html_url: 'https://github.com/acme/api/issues/33',
      }));
      const updated = JSON.parse(await GITHUB_WRITE_OPERATIONS['update-issue']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { repository: 'api', issueNumber: '33', state: 'closed' },
      }));
      expect(updated.state).toBe('closed');

      fetchMock.mockResolvedValueOnce(respond({
        id: 808,
        html_url: 'https://github.com/acme/api/issues/33#issuecomment-808',
      }));
      const comment = JSON.parse(await GITHUB_WRITE_OPERATIONS['post-comment']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { repository: 'api', number: '33', body: 'Fixed in #21' },
      }));
      expect(comment).toEqual({
        commentId: 808,
        number: 33,
        url: 'https://github.com/acme/api/issues/33#issuecomment-808',
      });
    });

    describe('create-issue-set', () => {
      const publish = playbookConnectorHandler('github', 'create-issue-set')!;
      const primary = { title: 'Release checklist', body: 'Track the release.' };
      const children = [{ title: 'Report', body: 'Publish the report.' }, { title: 'Audit', body: 'Audit the release.' }];
      const url = (number: number) => `https://github.com/acme-labs/Apex/issues/${number}`;
      const call = (proposal: unknown = primary, stepRunId = 'step-set') => publish({
        project: 'Apex', initiatorUserId: 'user', stepRunId, parameters: { proposal: JSON.stringify(proposal) },
      });
      beforeEach(() => {
        mockReceipts.clear();
        mockSkillRows.mockResolvedValue([{ skillRepo: 'acme-labs/Apex', isDefault: true }]);
      });
      afterEach(() => {
        fetchMock.mockReset();
      });

      it('publishes a single primary once per step execution, not once per title', async () => {
        fetchMock.mockResolvedValueOnce(respond({ number: 31 })).mockResolvedValueOnce(respond({ number: 32 }));
        const first = await call();
        expect(JSON.parse(first)).toEqual({ issueNumber: 31, issueUrl: url(31), issueLinks: `Primary #31: ${primary.title} — ${url(31)}` });
        expect(await call()).toBe(first);
        expect(JSON.parse(await call(primary, 'other-step')).issueNumber).toBe(32);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      });

      it.each([0, 1])('recovers an unconfirmed POST for item %s without duplicating any issue', async (ambiguous) => {
        const published: Array<{ title: string; body: string; number: number }> = [];
        let visible = false;
        fetchMock.mockImplementation(async (request: URL, init: RequestInit) => {
          expect(request.origin + request.pathname).toBe('https://api.github.com/repos/acme-labs/Apex/issues');
          expect(init.redirect).toBe('error');
          if (init.method === 'POST') {
            const number = 40 + published.length;
            published.push({ ...JSON.parse(String(init.body)), number });
            if (published.length === ambiguous + 1) {
              if (ambiguous === 0) throw new Error('response timed out');
              return respond({ message: 'Service Unavailable' }, { status: 503 });
            }
            return respond({ number });
          }
          expect(request.searchParams.get('state')).toBe('all');
          expect(request.searchParams.get('sort')).toBe('updated');
          expect(request.searchParams.get('since')).toBe(mockReceipts.get('step-set')!.items[ambiguous].since);
          // A copied marker on a PR or a title match without the hidden marker is not a receipt.
          const item = published[ambiguous];
          if (!visible) return respond([{ ...item, body: '' }, { ...item, number: 900, pull_request: {} }]);
          if (request.searchParams.get('page') === '1') return respond(Array(100).fill({ body: 'unrelated', created_at: '2000-01-01T00:00:00Z' }));
          return respond([{ ...item, state: 'closed' }]);
        });
        const proposal = { ...primary, children };
        await expect(call(proposal)).rejects.toThrow(ambiguous === 0 ? /timed out/ : /503/);
        await expect(call(proposal)).rejects.toThrow(/not confirmed/);
        visible = true;
        const result = await call(proposal);
        expect(await call(proposal)).toBe(result);
        expect(published.map(row => row.title)).toEqual([primary.title, ...children.map(row => row.title)]);
        expect(published[0].body).toContain(primary.body);
        for (const child of published.slice(1)) expect(child.body).toContain(`Tracking issue: ${url(40)}`);
        const output = JSON.parse(result);
        expect(output.issueNumber).toBe(40);
        expect(output.issueUrl).toBe(url(40));
        expect(output.issueLinks.split('\n')).toEqual(published.map(({ number }) => expect.stringContaining(url(number))));
      });

      it('does not send another POST while the first caller still awaits GitHub', async () => {
        let started!: () => void;
        const pending = new Promise<void>(resolve => { started = resolve; });
        let finish!: (response: Response) => void;
        fetchMock.mockImplementationOnce(() => {
          started();
          return new Promise<Response>(resolve => { finish = resolve; });
        }).mockResolvedValueOnce(respond([]));
        const first = call();
        await pending;
        await expect(call()).rejects.toThrow(/not confirmed/);
        finish(respond({ number: 31 }));
        expect(JSON.parse(await first).issueNumber).toBe(31);
        expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'GET']);
      });

      it.each([403, 422, 429])('retries only the rejected child after HTTP %s and pins the proposal and repository', async status => {
        fetchMock.mockResolvedValueOnce(respond({ number: 9 }))
          .mockResolvedValueOnce(respond({ message: 'Issue not created' }, { status }))
          .mockResolvedValueOnce(respond({ number: 10 }));
        const proposal = { ...primary, children: children.slice(0, 1) };
        await expect(call(proposal)).rejects.toThrow(`GitHub answered ${status}`);
        await expect(call({ ...proposal, body: 'different' })).rejects.toThrow(/proposal or default repository changed/);
        mockSkillRows.mockResolvedValue([{ skillRepo: 'acme-labs/other', isDefault: true }]);
        await expect(call(proposal)).rejects.toThrow(/repository changed/);
        mockSkillRows.mockResolvedValue([{ skillRepo: 'acme-labs/Apex', isDefault: true }]);
        expect(JSON.parse(await call(proposal)).issueLinks).toContain(url(10));
        expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).title))
          .toEqual([primary.title, children[0].title, children[0].title]);
      });

      it.each([
        null, [], {}, { ...primary, body: '   ' }, { ...primary, title: 'x'.repeat(257) },
        { ...primary, body: 'x'.repeat(16_001) }, { ...primary, repository: 'other/repo' },
        { ...primary, children: Array(6).fill(children[0]) }, { ...primary, children: [children[0], {}] },
        { ...primary, children: [{ ...children[0], children: [] }] },
        { ...primary, children: Array(5).fill({ title: 'ok', body: '🎯'.repeat(4000) }) },
      ])('rejects invalid proposals before posting anything (case %#)', async (proposal) => {
        await expect(call(proposal)).rejects.toThrow(/proposal/i);
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it('requires JSON, a trusted step ID and the configured default repository', async () => {
        const args = { project: 'Apex', initiatorUserId: 'user', stepRunId: 'step', parameters: { proposal: '{' } };
        await expect(publish(args)).rejects.toThrow(/JSON/);
        await expect(publish({ ...args, parameters: { proposal: '{}', repository: 'acme/other' } })).rejects.toThrow(/only the proposal/i);
        await expect(publish({ ...args, stepRunId: undefined })).rejects.toThrow(/step run/);
        mockSkillRows.mockResolvedValue([]);
        await expect(call()).rejects.toThrow(/default GitHub repository/);
        expect(fetchMock).not.toHaveBeenCalled();
      });
    });

    it('dispatches a workflow (204), creates a release, and executes rest-write', async () => {
      fetchMock.mockResolvedValueOnce(respond(null, { status: 204 }));

      const dispatched = JSON.parse(await GITHUB_WRITE_OPERATIONS['dispatch-workflow']({
        project: 'Apex',
        scope: SCOPE,
        parameters: {
          repository: 'api',
          workflow: 'deploy.yml',
          ref: 'main',
          inputs: '{"environment":"qa"}',
        },
      }));
      expect(dispatched).toEqual({
        dispatched: true,
        repository: 'acme/api',
        workflow: 'deploy.yml',
        ref: 'main',
      });
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
        ref: 'main',
        inputs: { environment: 'qa' },
      });

      fetchMock.mockResolvedValueOnce(respond({
        id: 901,
        tag_name: 'v2.0.0',
        name: 'v2.0.0',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/acme/api/releases/tag/v2.0.0',
      }));
      const release = JSON.parse(await GITHUB_WRITE_OPERATIONS['create-release']({
        project: 'Apex',
        scope: SCOPE,
        parameters: {
          repository: 'api',
          tagName: 'v2.0.0',
          generateReleaseNotes: 'true',
        },
      }));
      expect(release.tagName).toBe('v2.0.0');
      expect(JSON.parse(fetchMock.mock.calls[1][1].body).generate_release_notes).toBe(true);

      fetchMock.mockResolvedValueOnce(respond(null, { status: 204 }));
      const restResult = JSON.parse(await GITHUB_WRITE_OPERATIONS['rest-write']({
        project: 'Apex',
        scope: SCOPE,
        parameters: {
          method: 'DELETE',
          path: 'repos/acme/api/git/refs/heads/stale-branch',
        },
      }));
      expect(restResult).toEqual({ status: 'ok' });
    });

    it('validates write inputs before calling GitHub', async () => {
      await expect(GITHUB_WRITE_OPERATIONS['update-issue']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { repository: 'api', issueNumber: '10' },
      })).rejects.toThrow(/Provide at least one field/);

      await expect(GITHUB_WRITE_OPERATIONS['update-pull-request']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { repository: 'api', pullRequestNumber: '10' },
      })).rejects.toThrow(/Provide at least one field/);

      await expect(GITHUB_WRITE_OPERATIONS['dispatch-workflow']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { repository: 'api', workflow: 'deploy.yml', ref: 'main', inputs: '["bad"]' },
      })).rejects.toThrow(/JSON object/);

      await expect(GITHUB_WRITE_OPERATIONS['rest-write']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { method: 'GET', path: 'repos/acme/api/issues' },
      })).rejects.toThrow(/Method must be POST/);

      await expect(GITHUB_WRITE_OPERATIONS['rest-write']({
        project: 'Apex',
        scope: SCOPE,
        parameters: { method: 'POST', path: 'repos/acme/api/issues', body: '{bad' },
      })).rejects.toThrow(/valid JSON/);

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
