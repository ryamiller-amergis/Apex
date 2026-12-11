/**
 * GitHub read and write operations for the Playbook connector.
 *
 * Every call uses the server's GitHub token and stays inside the GitHub organizations
 * configured for the run's project (`GITHUB_ORG` and any GitHub repositories configured
 * on the project). The token never enters a step's config, output, or agent prompt.
 */
import { and, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { brainstormRepositories, projectSkillSettings } from '../db/schema';
import { parseGitHubIssueProposal } from './githubIssueProposal';
import { publishGitHubIssueSet } from './githubIssueSet';
import { normalizeDeliveryMarkdown, parseApprovedDeliveryDocuments, type PlaybookDeliveryDocument } from './playbookDeliveryDocuments';

const GITHUB_API_ORIGIN = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const REQUEST_TIMEOUT_MS = 30_000;
const REF_LIMIT = 1_000;
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;
const SEARCH_KINDS = new Set(['issues', 'code', 'commits', 'repositories']);

export class GitHubConnectorError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'GitHubConnectorError';
  }
}

export interface GitHubProjectScope {
  project: string;
  defaultOwner: string;
  defaultRepository?: string;
  allowedOwners: readonly string[];
}

function isSafeSegment(value: string): boolean {
  return Boolean(value) && value !== '.' && value !== '..' && SAFE_SEGMENT.test(value);
}

function tokenFromEnv(): string {
  const token = (
    process.env.GITHUB_TOKEN
    || process.env.GITHUB_PAT
    || process.env.GH_SKILL_TOKEN
    || ''
  ).trim();
  if (!token) {
    throw new GitHubConnectorError(
      'GitHub is not configured on this server (GITHUB_TOKEN or GITHUB_PAT).',
    );
  }
  return token;
}

function ownerFromRepoSlug(slug: string | null | undefined): string | null {
  const trimmed = (slug ?? '').trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0) return null;
  const owner = trimmed.slice(0, slash).trim();
  return isSafeSegment(owner) ? owner : null;
}

function ownerFromCloneUrl(cloneUrl: string | null | undefined): string | null {
  if (!cloneUrl) return null;
  try {
    const parsed = new URL(cloneUrl);
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') return null;
    const segments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
    if (segments.length < 2) return null;
    return isSafeSegment(segments[0]) ? segments[0] : null;
  } catch {
    return null;
  }
}

/**
 * Builds a project's GitHub owner scope from `GITHUB_ORG` and any GitHub repositories
 * configured on the project in `project_skill_settings` or `brainstorm_repositories`.
 */
export async function resolveProjectGitHubScope(project: string): Promise<GitHubProjectScope> {
  const envOrg = (process.env.GITHUB_ORG ?? '').trim();
  const [skillRows, catalogRows] = await Promise.all([
    db
      .select({
        skillRepo: projectSkillSettings.skillRepo,
        isDefault: projectSkillSettings.isDefault,
      })
      .from(projectSkillSettings)
      .where(
        and(
          eq(projectSkillSettings.project, project),
          eq(projectSkillSettings.skillProvider, 'github'),
        ),
      ),
    db
      .select({ cloneUrl: brainstormRepositories.cloneUrl })
      .from(brainstormRepositories)
      .where(eq(brainstormRepositories.project, project)),
  ]);

  const byLower = new Map<string, string>();
  const addOwner = (candidate: string | null) => {
    if (!candidate || !isSafeSegment(candidate)) return;
    const key = candidate.toLowerCase();
    if (!byLower.has(key)) byLower.set(key, candidate);
  };

  let defaultProjectOwner: string | null = null;
  for (const row of skillRows) {
    const owner = ownerFromRepoSlug(row.skillRepo);
    addOwner(owner);
    if (owner && row.isDefault && !defaultProjectOwner) {
      defaultProjectOwner = owner;
    }
  }
  for (const row of catalogRows) {
    addOwner(ownerFromCloneUrl(row.cloneUrl));
  }
  if (envOrg) {
    if (!isSafeSegment(envOrg)) {
      throw new GitHubConnectorError('GITHUB_ORG contains invalid characters.');
    }
    addOwner(envOrg);
  }

  const allowedOwners = [...byLower.values()];
  const defaultOwner = defaultProjectOwner ?? (envOrg || allowedOwners[0] || '');
  if (!defaultOwner || allowedOwners.length === 0) {
    throw new GitHubConnectorError(
      `GitHub organization is not configured for project "${project}" (set GITHUB_ORG or configure a GitHub repository in Project Settings).`,
    );
  }

  const configured = skillRows.find((row) => row.isDefault)?.skillRepo?.trim();
  // A bare default uses GITHUB_ORG; a different repository in the catalog cannot supply its owner.
  const defaultRepository = configured?.includes('/') ? configured : configured && envOrg ? `${envOrg}/${configured}` : undefined;
  return { project, defaultOwner, allowedOwners, ...(defaultRepository ? { defaultRepository } : {}) };
}

function ownerIsAllowed(scope: GitHubProjectScope, owner: string): boolean {
  const target = owner.toLowerCase();
  return scope.allowedOwners.some((allowed) => allowed.toLowerCase() === target);
}

/**
 * Resolves a repository parameter (`repo` or `owner/repo`) against the project's allowed owners.
 */
export function resolveRepository(
  scope: GitHubProjectScope,
  rawRepository: string,
): { owner: string; repo: string } {
  const trimmed = rawRepository.trim();
  if (!trimmed) throw new GitHubConnectorError('Repository is required.');
  const parts = trimmed.split('/');
  if (parts.length === 1) {
    const repo = parts[0];
    if (!isSafeSegment(repo)) {
      throw new GitHubConnectorError(`"${trimmed}" is not a valid GitHub repository name.`);
    }
    return { owner: scope.defaultOwner, repo };
  }
  if (parts.length === 2) {
    const [owner, repo] = parts;
    if (!isSafeSegment(owner) || !isSafeSegment(repo)) {
      throw new GitHubConnectorError('Repository must be a repository name or owner/repository.');
    }
    if (!ownerIsAllowed(scope, owner)) {
      throw new GitHubConnectorError(
        `Repository "${owner}/${repo}" is outside the GitHub organizations configured for ${scope.project}.`,
      );
    }
    return { owner, repo };
  }
  throw new GitHubConnectorError('Repository must be a repository name or owner/repository.');
}

function ensureSearchQueryWithinScope(scope: GitHubProjectScope, rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    throw new GitHubConnectorError('Search paths require a non-empty q query parameter.');
  }
  const ownerQualifiers = [
    ...trimmed.matchAll(/(?:^|\s)-?(?:org|user):([^\s]+)/gi),
    ...trimmed.matchAll(/(?:^|\s)-?repo:([^/\s]+)\/[^\s]+/gi),
  ];
  let hasPositiveAllowedQualifier = false;
  for (const match of ownerQualifiers) {
    const full = match[0].trimStart();
    const owner = match[1].replace(/^"+|"+$/g, '');
    if (!ownerIsAllowed(scope, owner)) {
      throw new GitHubConnectorError(
        `Search query references "${owner}", which is outside ${scope.project}'s GitHub organization.`,
      );
    }
    if (!full.startsWith('-')) hasPositiveAllowedQualifier = true;
  }
  return hasPositiveAllowedQualifier ? trimmed : `${trimmed} org:${scope.defaultOwner}`;
}

/**
 * Builds and validates a GitHub REST URL so `rest-get` and `rest-write` stay on
 * `api.github.com` and inside the project's allowed GitHub organizations.
 */
export function buildGitHubApiUrl(
  scope: GitHubProjectScope,
  relativePath: string,
  mode: 'read' | 'write',
): URL {
  const trimmed = relativePath.trim();
  if (!trimmed) throw new GitHubConnectorError('A GitHub API path is required.');
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(trimmed)
    || trimmed.startsWith('//')
    || trimmed.startsWith('\\')
  ) {
    throw new GitHubConnectorError(
      'The path must be relative to api.github.com, for example repos/owner/repo/pulls.',
    );
  }
  if (/[\\#]/.test(trimmed) || [...trimmed].some((char) => char.charCodeAt(0) < 0x20)) {
    throw new GitHubConnectorError('The path contains a character GitHub REST paths do not use.');
  }

  const withoutLeadingSlash = trimmed.startsWith('/') ? trimmed.slice(1) : trimmed;
  const rawPathOnly = withoutLeadingSlash.split('?')[0];
  const rawSegments = rawPathOnly.split('/');
  for (const segment of rawSegments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new GitHubConnectorError('The path contains invalid percent-encoding.');
    }
    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\')) {
      throw new GitHubConnectorError('The path cannot contain parent or relative segments.');
    }
  }

  const url = new URL(withoutLeadingSlash, `${GITHUB_API_ORIGIN}/`);
  if (url.origin !== GITHUB_API_ORIGIN) {
    throw new GitHubConnectorError('The path must stay on api.github.com.');
  }

  const parts = url.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => decodeURIComponent(part));

  if (parts[0] === 'repos' && parts.length >= 3) {
    const [, owner, repo] = parts;
    if (!isSafeSegment(owner) || !isSafeSegment(repo)) {
      throw new GitHubConnectorError('The repository path must begin with repos/<owner>/<repo>.');
    }
    if (!ownerIsAllowed(scope, owner)) {
      throw new GitHubConnectorError(
        `The path must stay inside ${scope.project}'s GitHub organization.`,
      );
    }
    return url;
  }

  if (mode === 'read' && parts[0] === 'orgs' && parts.length >= 2) {
    const owner = parts[1];
    if (!isSafeSegment(owner) || !ownerIsAllowed(scope, owner)) {
      throw new GitHubConnectorError(
        `The path must stay inside ${scope.project}'s GitHub organization.`,
      );
    }
    return url;
  }

  if (mode === 'read' && parts[0] === 'search' && parts.length === 2 && SEARCH_KINDS.has(parts[1])) {
    const scopedQuery = ensureSearchQueryWithinScope(scope, url.searchParams.get('q') ?? '');
    url.searchParams.set('q', scopedQuery);
    return url;
  }

  throw new GitHubConnectorError(
    mode === 'write'
      ? 'Write paths must target a repository under repos/<owner>/<repo>/...'
      : 'Read paths must start with repos/<owner>/<repo>, orgs/<owner>, or search/{issues,code,commits,repositories}.',
  );
}

type GitHubMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const WRITE_METHODS: readonly GitHubMethod[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

interface GitHubRequestOptions {
  method?: GitHubMethod;
  redirect?: RequestRedirect;
  body?: string;
  accept?: string;
  rawText?: boolean;
}

function formatRateLimitNote(response: Response): string {
  const retryAfter = Number(response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return ` (rate-limited; retry after ${Math.ceil(retryAfter)}s)`;
  }
  if (response.headers.get('x-ratelimit-remaining') === '0') {
    const resetEpoch = Number(response.headers.get('x-ratelimit-reset'));
    if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
      const seconds = Math.max(1, Math.ceil(resetEpoch - Date.now() / 1_000));
      return ` (rate-limited; resets in ${seconds}s)`;
    }
    return ' (rate-limited)';
  }
  return '';
}

async function githubRequestUrl(url: URL, options: GitHubRequestOptions = {}): Promise<unknown> {
  const token = tokenFromEnv();
  const method = options.method ?? 'GET';
  const response = await fetch(url, {
    method,
    ...(options.redirect ? { redirect: options.redirect } : {}),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: options.accept ?? 'application/vnd.github+json',
      'X-GitHub-Api-Version': GITHUB_API_VERSION,
      'User-Agent': 'apex-playbook-connector',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(options.body !== undefined ? { body: options.body } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  if (!response.ok) {
    const rateLimit = response.status === 403 || response.status === 429
      ? formatRateLimitNote(response)
      : '';
    throw new GitHubConnectorError(
      `GitHub answered ${response.status}${rateLimit} for ${url.pathname}: ${text.slice(0, 300).trim()}`,
      response.status,
    );
  }
  if (options.rawText) return text;
  if (response.status === 204 || text.trim() === '') return null;
  if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('json')) {
    throw new GitHubConnectorError(
      `GitHub did not return JSON for ${url.pathname}. The server credentials may be invalid.`,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new GitHubConnectorError(`GitHub returned unreadable JSON for ${url.pathname}.`);
  }
}

function githubApiGet(apiPath: string): Promise<unknown> {
  return githubRequestUrl(new URL(apiPath, `${GITHUB_API_ORIGIN}/`), { method: 'GET' });
}

function githubApiWrite(
  method: Exclude<GitHubMethod, 'GET'>,
  apiPath: string,
  payload?: Record<string, unknown>,
): Promise<unknown> {
  return githubRequestUrl(new URL(apiPath, `${GITHUB_API_ORIGIN}/`), {
    method,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
}

export interface GitHubOperationContext {
  project: string;
  parameters: Record<string, string>;
  scope?: GitHubProjectScope;
  stepRunId?: string;
}

function required(parameters: Record<string, string>, key: string, label: string): string {
  const value = parameters[key]?.trim();
  if (!value) throw new GitHubConnectorError(`${label} is required.`);
  return value;
}

function optional(parameters: Record<string, string>, key: string): string {
  return parameters[key]?.trim() ?? '';
}

function positiveInteger(value: string, label: string): number {
  if (!/^\d+$/.test(value) || Number(value) < 1) {
    throw new GitHubConnectorError(`${label} must be a whole number.`);
  }
  return Number(value);
}

function boundedCount(value: string, label: string, fallback: number, max: number): number {
  if (!value) return fallback;
  return Math.min(positiveInteger(value, label), max);
}

function booleanFlag(value: string, label: string, fallback = false): boolean {
  if (!value) return fallback;
  const normalized = value.toLowerCase();
  if (normalized !== 'true' && normalized !== 'false') {
    throw new GitHubConnectorError(`${label} must be true or false.`);
  }
  return normalized === 'true';
}

function csvList(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function encodePathSegments(rawPath: string, label: string): string {
  const trimmed = rawPath.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  if (/[\\#]/.test(trimmed) || [...trimmed].some((char) => char.charCodeAt(0) < 0x20)) {
    throw new GitHubConnectorError(`${label} contains an invalid character.`);
  }
  const parts = trimmed.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new GitHubConnectorError(`${label} cannot contain empty or parent segments.`);
    }
  }
  return parts.map((part) => encodeURIComponent(part)).join('/');
}

function encodeRef(ref: string, label: string): string {
  const trimmed = ref.trim();
  if (!trimmed) throw new GitHubConnectorError(`${label} is required.`);
  if (trimmed.includes('..') || /[\\#\s]/.test(trimmed)) {
    throw new GitHubConnectorError(`${label} is not a valid git ref.`);
  }
  return trimmed
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function userLogin(user: unknown): string | null {
  const login = (user as { login?: unknown } | null)?.login;
  return typeof login === 'string' ? login : null;
}

function labelNames(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((item) => (typeof item === 'string' ? item : (item as { name?: unknown } | null)?.name))
    .filter((name): name is string => typeof name === 'string' && Boolean(name));
}

function summarizePullRequest(pr: Record<string, unknown>): Record<string, unknown> {
  const head = pr.head as { ref?: unknown; sha?: unknown } | undefined;
  const base = pr.base as { ref?: unknown } | undefined;
  return {
    number: pr.number,
    title: pr.title ?? '',
    state: pr.state,
    merged: Boolean(pr.merged_at ?? pr.merged),
    isDraft: Boolean(pr.draft),
    author: userLogin(pr.user),
    headBranch: typeof head?.ref === 'string' ? head.ref : '',
    headSha: typeof head?.sha === 'string' ? head.sha : '',
    baseBranch: typeof base?.ref === 'string' ? base.ref : '',
    createdAt: pr.created_at ?? null,
    updatedAt: pr.updated_at ?? null,
    mergedAt: pr.merged_at ?? null,
    url: pr.html_url ?? '',
  };
}

function summarizeIssue(issue: Record<string, unknown>): Record<string, unknown> {
  const assignees = Array.isArray(issue.assignees)
    ? issue.assignees.map(userLogin).filter((login): login is string => Boolean(login))
    : [];
  return {
    number: issue.number,
    title: issue.title ?? '',
    state: issue.state ?? '',
    author: userLogin(issue.user),
    labels: labelNames(issue.labels),
    assignees,
    createdAt: issue.created_at ?? null,
    updatedAt: issue.updated_at ?? null,
    closedAt: issue.closed_at ?? null,
    url: issue.html_url ?? '',
  };
}

async function getScope(context: GitHubOperationContext): Promise<GitHubProjectScope> {
  return context.scope ?? resolveProjectGitHubScope(context.project);
}

function repoBasePath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

type GitHubOperation = (context: GitHubOperationContext) => Promise<string>;

async function getPullRequestChecks(base: string, headSha: string) {
  if (!headSha) return null;
  try {
    const checks = (await githubApiGet(
      `${base}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`,
    )) as { total_count?: unknown; check_runs?: unknown };
    const runs = Array.isArray(checks.check_runs) ? (checks.check_runs as Record<string, unknown>[]) : [];
    const failedConclusions = new Set(['failure', 'timed_out', 'cancelled', 'action_required']);
    return {
      total: typeof checks.total_count === 'number' ? checks.total_count : runs.length,
      passed: runs.filter((run) => run.conclusion === 'success').length,
      failed: runs.filter((run) => failedConclusions.has(String(run.conclusion ?? ''))).length,
      pending: runs.filter((run) => run.status !== 'completed').length,
      runs: runs.map((run) => ({
        name: run.name,
        status: run.status,
        conclusion: run.conclusion ?? null,
      })),
    };
  } catch {
    return null;
  }
}

const REVIEW_DIFF_MAX_CHARS = 64_000;
const REVIEW_BODY_MAX_CHARS = 8_000;
const GITHUB_COMMIT_SHA = /^[a-f0-9]{40}$/i;

async function verifyPullRequestDocuments(input: {
  base: string;
  repository: string;
  pullRequestUrl: string;
  body: string;
  headSha: string;
  headRef: unknown;
  documents: PlaybookDeliveryDocument[];
}): Promise<string[]> {
  const { base, repository, pullRequestUrl, body, headSha, headRef, documents } = input;
  const links = new Set(body.match(/https:\/\/github\.com\/[^\s()[\]<>`"']+/g) ?? []);
  const refs = [headSha, ...(typeof headRef === 'string' && headRef ? [headRef, encodeURIComponent(headRef)] : [])];
  return Promise.all(documents.map(async ({ path, markdown }) => {
    const blob = `https://github.com/${repository}/blob/`;
    const link = refs.map(ref => `${blob}${ref}/${path}`).find(url => links.has(url));
    if (!link) throw new GitHubConnectorError(`${pullRequestUrl} does not link the approved document ${path} from its PR description.`);

    let file: { type?: unknown; encoding?: unknown; content?: unknown } | null;
    try {
      file = await githubApiGet(`${base}/contents/${encodePathSegments(path, 'Document path')}?ref=${headSha}`) as typeof file;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new GitHubConnectorError(`Could not read the approved document ${path} at ${headSha} in ${pullRequestUrl}: ${reason}`);
    }
    if (file?.type !== 'file' || file.encoding !== 'base64' || typeof file.content !== 'string'
      || normalizeDeliveryMarkdown(Buffer.from(file.content, 'base64').toString('utf8')) !== normalizeDeliveryMarkdown(markdown)) {
      throw new GitHubConnectorError(`${pullRequestUrl} does not contain the approved content for ${path} at ${headSha}.`);
    }
    return `${blob}${headSha}/${path}`;
  }));
}

async function getPullRequestReviewInput(context: GitHubOperationContext): Promise<string> {
  const rawUrl = required(context.parameters, 'pullRequestUrl', 'Pull request URL');
  const documents = parseApprovedDeliveryDocuments(context.parameters.specification, context.parameters.implementationPlan);
  const match = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+)\/pull\/([1-9]\d*)\/?$/.exec(rawUrl);
  if (!match || !Number.isSafeInteger(Number(match[3]))) {
    throw new GitHubConnectorError('Use a GitHub pull request URL: https://github.com/owner/repo/pull/123.');
  }
  const scope = await getScope(context);
  const { owner, repo } = resolveRepository(scope, `${match[1]}/${match[2]}`);
  const base = repoBasePath(owner, repo);
  const pullRequestUrl = `https://github.com/${owner}/${repo}/pull/${match[3]}`;
  let pr: Record<string, unknown>;
  try {
    pr = (await githubApiGet(`${base}/pulls/${match[3]}`)) as Record<string, unknown>;
    if (!pr || typeof pr !== 'object') throw new GitHubConnectorError('Missing pull request metadata.');
  } catch (error) {
    if (documents.length) throw error;
    return json({
      pullRequestUrl,
      diffStatus: 'unavailable',
      reason: `Could not read the pull request: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  const metadata = summarizePullRequest(pr);
  const baseSha = (pr.base as { sha?: unknown } | undefined)?.sha;
  const headSha = metadata.headSha;
  const body = typeof pr.body === 'string' ? pr.body : '';
  const summary = {
    ...metadata,
    pullRequestUrl,
    body: body.slice(0, REVIEW_BODY_MAX_CHARS),
    bodyTruncated: body.length > REVIEW_BODY_MAX_CHARS,
  };
  if (typeof baseSha !== 'string' || !GITHUB_COMMIT_SHA.test(baseSha)
    || typeof headSha !== 'string' || !GITHUB_COMMIT_SHA.test(headSha)) {
    if (documents.length) throw new GitHubConnectorError(`Could not verify approved documents in ${pullRequestUrl}: GitHub did not return valid commit IDs.`);
    return json({ ...summary, diffStatus: 'unavailable', reason: 'GitHub did not return valid base and head commit IDs.' });
  }

  const verifiedDocuments = documents.length > 0 ? await verifyPullRequestDocuments({
    base, repository: `${owner}/${repo}`, pullRequestUrl, body, headSha,
    headRef: (pr.head as { ref?: unknown } | undefined)?.ref, documents,
  }) : undefined;

  // Compare immutable commits so the diff and check results describe the same PR revision.
  const diffUrl = new URL(`${base}/compare/${baseSha}...${headSha}`, GITHUB_API_ORIGIN);
  const [diffResult, checksSummary] = await Promise.all([
    githubRequestUrl(diffUrl, { accept: 'application/vnd.github.diff', rawText: true, redirect: 'error' })
      .then((text) => ({ diff: String(text), reason: '' }))
      .catch((error: unknown) => ({ diff: '', reason: error instanceof Error ? error.message : String(error) })),
    getPullRequestChecks(base, headSha),
  ]);
  const { diff } = diffResult;
  const nonDiffResponse = Boolean(diff.trim()) && !diff.startsWith('diff --git ');
  const unavailable = Boolean(diffResult.reason) || nonDiffResponse;
  const fileCount = (diff.match(/^diff --git /gm) ?? []).length;
  const fileCountMismatch = typeof pr.changed_files === 'number' && pr.changed_files !== fileCount;
  const exceedsLimit = diff.length > REVIEW_DIFF_MAX_CHARS;
  const diffStatus = unavailable ? 'unavailable' : exceedsLimit || fileCountMismatch ? 'truncated' : 'complete';
  const reason = diffResult.reason
    || (nonDiffResponse && 'GitHub did not return a unified diff.')
    || (exceedsLimit && 'The diff exceeds the review input limit.')
    || (fileCountMismatch && 'The diff file count does not match the pull request.')
    || '';
  return json({
    ...summary, baseSha, checksSummary, diffStatus, reason,
    ...(verifiedDocuments ? { verifiedDocuments } : {}),
    diff: unavailable ? '' : diff.slice(0, REVIEW_DIFF_MAX_CHARS),
  });
}

export const GITHUB_OPERATIONS: Readonly<Record<string, GitHubOperation>> = {
  'list-repositories': async (context) => {
    const scope = await getScope(context);
    const limit = boundedCount(optional(context.parameters, 'top'), 'Most results', 100, 200);
    const prefix = optional(context.parameters, 'startsWith').toLowerCase();
    const ownerPath = encodeURIComponent(scope.defaultOwner);

    const fetchPage = async (root: 'orgs' | 'users', page: number) =>
      (await githubApiGet(
        `/${root}/${ownerPath}/repos?per_page=100&sort=full_name&page=${page}`,
      )) as Record<string, unknown>[];

    let root: 'orgs' | 'users' = 'orgs';
    let firstPage: Record<string, unknown>[];
    try {
      firstPage = await fetchPage('orgs', 1);
    } catch (error) {
      if (error instanceof GitHubConnectorError && /answered 404\b/.test(error.message)) {
        root = 'users';
        firstPage = await fetchPage('users', 1);
      } else {
        throw error;
      }
    }

    const combined = [...firstPage];
    if ((limit > 100 || prefix) && firstPage.length === 100) {
      combined.push(...(await fetchPage(root, 2)));
    }

    const filtered = combined
      .filter((repo) => {
        const name = typeof repo.name === 'string' ? repo.name : '';
        return !prefix || name.toLowerCase().startsWith(prefix);
      })
      .slice(0, limit)
      .map((repo) => ({
        id: repo.id,
        name: repo.name,
        fullName: repo.full_name,
        defaultBranch: repo.default_branch,
        isPrivate: Boolean(repo.private),
        archived: Boolean(repo.archived),
        htmlUrl: repo.html_url,
        updatedAt: repo.updated_at ?? null,
      }));

    return json(filtered);
  },

  'list-refs': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const kind = (optional(context.parameters, 'kind') || 'branches').toLowerCase();
    if (kind !== 'branches' && kind !== 'tags') {
      throw new GitHubConnectorError('Kind must be branches or tags.');
    }
    const namespace = kind === 'tags' ? 'tags' : 'heads';
    const rawPrefix = optional(context.parameters, 'startsWith').replace(/^refs\/(heads|tags)\//, '');
    const encodedPrefix = rawPrefix ? encodePathSegments(rawPrefix, 'Name starts with') : '';
    const refs = (await githubApiGet(
      `${repoBasePath(owner, repo)}/git/matching-refs/${namespace}${encodedPrefix ? `/${encodedPrefix}` : ''}`,
    )) as Array<{ ref?: unknown }>;

    const names = (Array.isArray(refs) ? refs : [])
      .map((item) => (typeof item.ref === 'string' ? item.ref.replace(/^refs\/(heads|tags)\//, '') : ''))
      .filter(Boolean)
      .sort((left, right) => left.localeCompare(right))
      .slice(0, REF_LIMIT);
    return json(names);
  },

  'get-file': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const rawPath = required(context.parameters, 'path', 'Path');
    const encodedPath = rawPath.trim() === '/' ? '' : encodePathSegments(rawPath, 'Path');
    const ref = optional(context.parameters, 'ref');
    const query = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const endpoint = `${repoBasePath(owner, repo)}/contents${encodedPath ? `/${encodedPath}` : ''}${query}`;

    const body = await githubApiGet(endpoint);
    if (Array.isArray(body)) {
      const entries = (body as Record<string, unknown>[])
        .map((item) => ({
          name: item.name,
          path: typeof item.path === 'string' ? `/${item.path}` : '',
          type: item.type,
          size: typeof item.size === 'number' ? item.size : 0,
        }))
        .sort((left, right) => {
          const leftDir = left.type === 'dir';
          const rightDir = right.type === 'dir';
          if (leftDir !== rightDir) return leftDir ? -1 : 1;
          return String(left.name ?? '').localeCompare(String(right.name ?? ''));
        });
      return json(entries);
    }

    const file = body as { type?: unknown; content?: unknown; encoding?: unknown } | null;
    if (file && typeof file.content === 'string' && file.encoding === 'base64') {
      return Buffer.from(file.content.replace(/\s+/g, ''), 'base64').toString('utf8');
    }

    const raw = await githubRequestUrl(new URL(endpoint, `${GITHUB_API_ORIGIN}/`), {
      method: 'GET',
      accept: 'application/vnd.github.raw+json',
      rawText: true,
    });
    return typeof raw === 'string' ? raw : '';
  },

  'compare-refs': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const base = encodeRef(required(context.parameters, 'base', 'Base ref'), 'Base ref');
    const head = encodeRef(required(context.parameters, 'head', 'Head ref'), 'Head ref');

    const comparison = (await githubApiGet(
      `${repoBasePath(owner, repo)}/compare/${base}...${head}`,
    )) as Record<string, unknown>;

    const commits = Array.isArray(comparison.commits)
      ? (comparison.commits as Record<string, unknown>[]).map((entry) => {
        const commit = (entry.commit ?? {}) as {
          message?: unknown;
          author?: { name?: unknown; date?: unknown };
        };
        return {
          sha: entry.sha,
          message: typeof commit.message === 'string' ? commit.message : '',
          author: userLogin(entry.author) ?? (typeof commit.author?.name === 'string' ? commit.author.name : null),
          date: commit.author?.date ?? null,
        };
      })
      : [];

    const files = Array.isArray(comparison.files)
      ? (comparison.files as Record<string, unknown>[]).map((file) => ({
        filename: file.filename,
        status: file.status,
        additions: file.additions ?? 0,
        deletions: file.deletions ?? 0,
        changes: file.changes ?? 0,
      }))
      : [];

    return json({
      status: comparison.status,
      aheadBy: comparison.ahead_by ?? 0,
      behindBy: comparison.behind_by ?? 0,
      totalCommits: comparison.total_commits ?? commits.length,
      url: comparison.html_url ?? '',
      commits,
      files,
    });
  },

  'list-pull-requests': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const state = (optional(context.parameters, 'state') || 'open').toLowerCase();
    if (!['open', 'closed', 'merged', 'all'].includes(state)) {
      throw new GitHubConnectorError('State must be open, closed, merged, or all.');
    }
    const limit = boundedCount(optional(context.parameters, 'top'), 'Most results', 50, 200);
    const apiState = state === 'merged' ? 'closed' : state;
    const base = optional(context.parameters, 'base');
    const head = optional(context.parameters, 'head');

    const fetchPage = async (page: number) => {
      const params = new URLSearchParams({
        state: apiState,
        per_page: String(Math.min(Math.max(limit, state === 'merged' ? 100 : limit), 100)),
        page: String(page),
      });
      if (base) params.set('base', base);
      if (head) params.set('head', head.includes(':') ? head : `${owner}:${head}`);
      const rows = await githubApiGet(`${repoBasePath(owner, repo)}/pulls?${params.toString()}`);
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    };

    const collected = await fetchPage(1);
    const filterMerged = (items: Record<string, unknown>[]) =>
      state === 'merged' ? items.filter((item) => Boolean(item.merged_at)) : items;

    if (filterMerged(collected).length < limit && collected.length === 100) {
      collected.push(...(await fetchPage(2)));
    }

    return json(filterMerged(collected).slice(0, limit).map(summarizePullRequest));
  },

  'get-pull-request': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const number = positiveInteger(
      required(context.parameters, 'pullRequestNumber', 'Pull request'),
      'Pull request',
    );
    const base = repoBasePath(owner, repo);
    const pr = (await githubApiGet(`${base}/pulls/${number}`)) as Record<string, unknown>;
    const headSha = typeof (pr.head as { sha?: unknown } | undefined)?.sha === 'string'
      ? (pr.head as { sha: string }).sha
      : '';

    let reviews: Array<{ author: string | null; state: unknown; submittedAt: unknown }> = [];
    try {
      const rawReviews = await githubApiGet(`${base}/pulls/${number}/reviews?per_page=100`);
      if (Array.isArray(rawReviews)) {
        reviews = (rawReviews as Record<string, unknown>[]).map((review) => ({
          author: userLogin(review.user),
          state: review.state,
          submittedAt: review.submitted_at ?? null,
        }));
      }
    } catch {
      reviews = [];
    }

    const requestedReviewers = Array.isArray(pr.requested_reviewers)
      ? pr.requested_reviewers.map(userLogin).filter((login): login is string => Boolean(login))
      : [];

    return json({
      ...summarizePullRequest(pr),
      body: pr.body ?? '',
      mergeable: pr.mergeable ?? null,
      labels: labelNames(pr.labels),
      requestedReviewers,
      reviews,
      checksSummary: await getPullRequestChecks(base, headSha),
    });
  },

  'get-pull-request-review-input': getPullRequestReviewInput,

  'list-issues': async (context) => {
    const scope = await getScope(context);
    const rawRepo = optional(context.parameters, 'repository');
    const state = (optional(context.parameters, 'state') || 'open').toLowerCase();
    if (!['open', 'closed', 'all'].includes(state)) {
      throw new GitHubConnectorError('State must be open, closed, or all.');
    }
    const labels = csvList(optional(context.parameters, 'labels'));
    const query = optional(context.parameters, 'query');
    const limit = boundedCount(optional(context.parameters, 'top'), 'Most results', 50, 200);

    if (query || !rawRepo) {
      const target = rawRepo ? resolveRepository(scope, rawRepo) : null;
      if (query) ensureSearchQueryWithinScope(scope, query);
      const qualifiers = [
        query,
        'is:issue',
        state !== 'all' ? `is:${state}` : '',
        ...labels.map((label) => `label:"${label.replace(/"/g, '')}"`),
        target ? `repo:${target.owner}/${target.repo}` : `org:${scope.defaultOwner}`,
      ].filter(Boolean);
      const searchParams = new URLSearchParams({
        q: qualifiers.join(' '),
        per_page: String(Math.min(limit, 100)),
      });
      const response = (await githubApiGet(`/search/issues?${searchParams.toString()}`)) as {
        total_count?: unknown;
        items?: unknown;
      };
      const items = Array.isArray(response.items) ? (response.items as Record<string, unknown>[]) : [];
      return json({
        totalMatched: typeof response.total_count === 'number' ? response.total_count : items.length,
        items: items.slice(0, limit).map(summarizeIssue),
      });
    }

    const { owner, repo } = resolveRepository(scope, rawRepo);
    const fetchPage = async (page: number) => {
      const params = new URLSearchParams({
        state,
        per_page: '100',
        page: String(page),
      });
      if (labels.length > 0) params.set('labels', labels.join(','));
      const rows = await githubApiGet(`${repoBasePath(owner, repo)}/issues?${params.toString()}`);
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    };

    const first = await fetchPage(1);
    const onlyIssues = (rows: Record<string, unknown>[]) => rows.filter((row) => !row.pull_request);
    const collected = [...onlyIssues(first)];
    if (collected.length < limit && first.length === 100) {
      collected.push(...onlyIssues(await fetchPage(2)));
    }
    return json(collected.slice(0, limit).map(summarizeIssue));
  },

  'get-issue': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const number = positiveInteger(
      required(context.parameters, 'issueNumber', 'Issue'),
      'Issue',
    );
    const base = repoBasePath(owner, repo);
    const issue = (await githubApiGet(`${base}/issues/${number}`)) as Record<string, unknown>;

    let comments: Array<Record<string, unknown>> = [];
    try {
      const rawComments = await githubApiGet(`${base}/issues/${number}/comments?per_page=50`);
      if (Array.isArray(rawComments)) {
        comments = (rawComments as Record<string, unknown>[]).map((comment) => ({
          id: comment.id,
          author: userLogin(comment.user),
          body: comment.body ?? '',
          createdAt: comment.created_at ?? null,
        }));
      }
    } catch {
      comments = [];
    }

    return json({
      ...summarizeIssue(issue),
      body: issue.body ?? '',
      comments,
    });
  },

  'list-workflow-runs': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const workflow = optional(context.parameters, 'workflow');
    if (workflow && !isSafeSegment(workflow)) {
      throw new GitHubConnectorError(
        'Workflow must be a workflow file name (such as pr-tests.yml) or id.',
      );
    }
    const limit = boundedCount(optional(context.parameters, 'top'), 'Most results', 25, 100);
    const params = new URLSearchParams({ per_page: String(limit) });
    const branch = optional(context.parameters, 'branch');
    const status = optional(context.parameters, 'status');
    if (branch) params.set('branch', branch);
    if (status) params.set('status', status);

    const route = workflow
      ? `${repoBasePath(owner, repo)}/actions/workflows/${encodeURIComponent(workflow)}/runs`
      : `${repoBasePath(owner, repo)}/actions/runs`;
    const body = (await githubApiGet(`${route}?${params.toString()}`)) as {
      workflow_runs?: unknown;
    };
    const runs = Array.isArray(body.workflow_runs)
      ? (body.workflow_runs as Record<string, unknown>[])
      : [];

    return json(
      runs.slice(0, limit).map((run) => ({
        id: run.id,
        name: run.name ?? '',
        event: run.event ?? '',
        status: run.status ?? '',
        conclusion: run.conclusion ?? null,
        branch: run.head_branch ?? '',
        headSha: run.head_sha ?? '',
        runNumber: run.run_number ?? null,
        createdAt: run.created_at ?? null,
        updatedAt: run.updated_at ?? null,
        url: run.html_url ?? '',
      })),
    );
  },

  'list-releases': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const limit = boundedCount(optional(context.parameters, 'top'), 'Most results', 20, 100);
    const rows = await githubApiGet(`${repoBasePath(owner, repo)}/releases?per_page=${limit}`);
    const releases = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];

    return json(
      releases.slice(0, limit).map((release) => ({
        id: release.id,
        tagName: release.tag_name ?? '',
        name: release.name ?? '',
        isDraft: Boolean(release.draft),
        isPrerelease: Boolean(release.prerelease),
        author: userLogin(release.author),
        createdAt: release.created_at ?? null,
        publishedAt: release.published_at ?? null,
        body: release.body ?? '',
        url: release.html_url ?? '',
      })),
    );
  },

  'rest-get': async (context) => {
    const scope = await getScope(context);
    const url = buildGitHubApiUrl(scope, required(context.parameters, 'path', 'Path'), 'read');
    return json(await githubRequestUrl(url, { method: 'GET' }));
  },
};

function parseWorkflowInputs(raw: string): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GitHubConnectorError('Inputs must be a JSON object, for example {"environment": "qa"}.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GitHubConnectorError('Inputs must be a JSON object, for example {"environment": "qa"}.');
  }
  return parsed as Record<string, unknown>;
}

function writeMethod(value: string): Exclude<GitHubMethod, 'GET'> {
  const method = value.trim().toUpperCase();
  if (!(WRITE_METHODS as readonly string[]).includes(method)) {
    throw new GitHubConnectorError(
      'Method must be POST, PATCH, PUT, or DELETE. Use "Read anything" for a GET.',
    );
  }
  return method as Exclude<GitHubMethod, 'GET'>;
}

async function postRepositoryIssue(
  base: string, payload: Record<string, unknown>, redirect?: RequestRedirect,
): Promise<Record<string, unknown>> {
  return await githubRequestUrl(new URL(`${base}/issues`, GITHUB_API_ORIGIN), {
    method: 'POST', body: JSON.stringify(payload), redirect,
  }) as Record<string, unknown>;
}

/** Reconcile only an outstanding POST. A missing marker is not permission to send another. */
async function recoverRepositoryIssue(base: string, marker: string, since: string) {
  for (let page = 1; ; page++) {
    const url = new URL(`${base}/issues`, GITHUB_API_ORIGIN);
    url.search = new URLSearchParams({
      state: 'all', sort: 'updated', direction: 'desc', since, page: String(page), per_page: '100',
    }).toString();
    const rows = await githubRequestUrl(url, { redirect: 'error' });
    if (!Array.isArray(rows)) throw new GitHubConnectorError('GitHub returned an invalid issue list.');
    const match = rows.find(row =>
      row && !row.pull_request && typeof row.body === 'string' && row.body.split(/\r?\n/).includes(marker));
    if (match) return match.number;
    // `since` filters updated_at, not created_at. A person may have just restored the marker
    // on an older issue; do not stop at an old creation date on a full page.
    if (rows.length < 100) break;
  }
  return null; // Only a completed list scan, not a failed GET, can report a missing marker.
}

/**
 * Operations that change GitHub. The catalog marks each `write`, so the guard requires an
 * approval gate upstream of them.
 */
export const GITHUB_WRITE_OPERATIONS: Readonly<Record<string, GitHubOperation>> = {
  'create-pull-request': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const draft = booleanFlag(optional(context.parameters, 'draft'), 'Draft');
    const created = (await githubApiWrite('POST', `${repoBasePath(owner, repo)}/pulls`, {
      title: required(context.parameters, 'title', 'Title'),
      head: required(context.parameters, 'head', 'Head branch'),
      base: required(context.parameters, 'base', 'Base branch'),
      body: optional(context.parameters, 'body'),
      draft,
    })) as Record<string, unknown>;

    return json({
      number: created.number,
      state: created.state ?? 'open',
      isDraft: Boolean(created.draft),
      url: created.html_url ?? '',
    });
  },

  'update-pull-request': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const number = positiveInteger(
      required(context.parameters, 'pullRequestNumber', 'Pull request'),
      'Pull request',
    );
    const title = optional(context.parameters, 'title');
    const body = optional(context.parameters, 'body');
    const state = optional(context.parameters, 'state').toLowerCase();
    const mergeMethod = optional(context.parameters, 'mergeMethod').toLowerCase();

    if (state && state !== 'open' && state !== 'closed') {
      throw new GitHubConnectorError('State must be open or closed.');
    }
    if (mergeMethod && !['merge', 'squash', 'rebase'].includes(mergeMethod)) {
      throw new GitHubConnectorError('Merge method must be merge, squash, or rebase.');
    }

    const patch: Record<string, unknown> = {};
    if (title) patch.title = title;
    if (body) patch.body = body;
    if (state) patch.state = state;

    if (Object.keys(patch).length === 0 && !mergeMethod) {
      throw new GitHubConnectorError(
        'Provide at least one field to update (Title, Description, State) or a Merge method.',
      );
    }

    const base = repoBasePath(owner, repo);
    let updated: Record<string, unknown> | null = null;
    if (Object.keys(patch).length > 0) {
      updated = (await githubApiWrite('PATCH', `${base}/pulls/${number}`, patch)) as Record<string, unknown>;
    }
    let merged = Boolean(updated?.merged);
    if (mergeMethod) {
      const mergeResult = (await githubApiWrite('PUT', `${base}/pulls/${number}/merge`, {
        merge_method: mergeMethod,
      })) as Record<string, unknown> | null;
      merged = Boolean(mergeResult?.merged ?? true);
    }

    return json({
      number,
      state: mergeMethod ? 'closed' : (updated?.state ?? (state || 'open')),
      merged,
      url: updated?.html_url ?? `https://github.com/${owner}/${repo}/pull/${number}`,
    });
  },

  'create-issue': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const labels = csvList(optional(context.parameters, 'labels'));
    const assignees = csvList(optional(context.parameters, 'assignees'));
    const created = await postRepositoryIssue(repoBasePath(owner, repo), {
      title: required(context.parameters, 'title', 'Title'),
      body: optional(context.parameters, 'body'),
      ...(labels.length > 0 ? { labels } : {}),
      ...(assignees.length > 0 ? { assignees } : {}),
    });

    return json({
      number: created.number,
      title: created.title ?? '',
      state: created.state ?? 'open',
      url: created.html_url ?? '',
    });
  },

  'create-issue-set': async (context) => {
    if (!context.stepRunId) throw new GitHubConnectorError('A Playbook step run is required to publish an issue set.');
    if (Object.keys(context.parameters).some(key => key !== 'proposal')) {
      throw new GitHubConnectorError('Only the proposal parameter is accepted. The project selects the repository.');
    }
    const items = parseGitHubIssueProposal(context.parameters.proposal ?? '');
    const scope = await getScope(context);
    if (!scope.defaultRepository) throw new GitHubConnectorError('Configure a default GitHub repository for this project.');
    const { owner, repo } = resolveRepository(scope, scope.defaultRepository);
    const base = repoBasePath(owner, repo);
    tokenFromEnv(); // No pending receipt if the server cannot send the first request.
    return json(await publishGitHubIssueSet(context.stepRunId, `${owner}/${repo}`, items, {
      create: async item => (await postRepositoryIssue(base, item, 'error')).number,
      recover: (marker, since) => recoverRepositoryIssue(base, marker, since),
      definitelyRejected: error => error instanceof GitHubConnectorError
        && [400, 401, 403, 404, 410, 422, 429].includes(error.status ?? 0),
    }));
  },

  'update-issue': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const number = positiveInteger(
      required(context.parameters, 'issueNumber', 'Issue'),
      'Issue',
    );
    const title = optional(context.parameters, 'title');
    const body = optional(context.parameters, 'body');
    const state = optional(context.parameters, 'state').toLowerCase();
    const rawLabels = optional(context.parameters, 'labels');
    const rawAssignees = optional(context.parameters, 'assignees');

    if (state && state !== 'open' && state !== 'closed') {
      throw new GitHubConnectorError('State must be open or closed.');
    }

    const patch: Record<string, unknown> = {};
    if (title) patch.title = title;
    if (body) patch.body = body;
    if (state) patch.state = state;
    if (rawLabels) patch.labels = csvList(rawLabels);
    if (rawAssignees) patch.assignees = csvList(rawAssignees);

    if (Object.keys(patch).length === 0) {
      throw new GitHubConnectorError(
        'Provide at least one field to update (Title, Description, State, Labels, or Assignees).',
      );
    }

    const updated = (await githubApiWrite(
      'PATCH',
      `${repoBasePath(owner, repo)}/issues/${number}`,
      patch,
    )) as Record<string, unknown>;

    return json({
      number: updated.number ?? number,
      state: updated.state ?? '',
      url: updated.html_url ?? '',
    });
  },

  'post-comment': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const number = positiveInteger(
      required(context.parameters, 'number', 'Issue or pull request'),
      'Issue or pull request',
    );
    const comment = (await githubApiWrite(
      'POST',
      `${repoBasePath(owner, repo)}/issues/${number}/comments`,
      { body: required(context.parameters, 'body', 'Comment') },
    )) as Record<string, unknown>;

    return json({
      commentId: comment.id,
      number,
      url: comment.html_url ?? '',
    });
  },

  'dispatch-workflow': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const workflow = required(context.parameters, 'workflow', 'Workflow');
    if (!isSafeSegment(workflow)) {
      throw new GitHubConnectorError(
        'Workflow must be a workflow file name (such as deploy.yml) or id.',
      );
    }
    const ref = required(context.parameters, 'ref', 'Branch or tag');
    const inputs = parseWorkflowInputs(optional(context.parameters, 'inputs'));

    await githubApiWrite(
      'POST',
      `${repoBasePath(owner, repo)}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`,
      {
        ref,
        ...(inputs ? { inputs } : {}),
      },
    );

    return json({
      dispatched: true,
      repository: `${owner}/${repo}`,
      workflow,
      ref,
    });
  },

  'create-release': async (context) => {
    const scope = await getScope(context);
    const { owner, repo } = resolveRepository(
      scope,
      required(context.parameters, 'repository', 'Repository'),
    );
    const tagName = required(context.parameters, 'tagName', 'Tag');
    const targetCommitish = optional(context.parameters, 'targetCommitish');
    const name = optional(context.parameters, 'name') || tagName;
    const body = optional(context.parameters, 'body');
    const draft = booleanFlag(optional(context.parameters, 'draft'), 'Draft');
    const prerelease = booleanFlag(optional(context.parameters, 'prerelease'), 'Prerelease');
    const generateReleaseNotes = booleanFlag(
      optional(context.parameters, 'generateReleaseNotes'),
      'Generate release notes',
    );

    const created = (await githubApiWrite('POST', `${repoBasePath(owner, repo)}/releases`, {
      tag_name: tagName,
      name,
      ...(targetCommitish ? { target_commitish: targetCommitish } : {}),
      ...(body ? { body } : {}),
      draft,
      prerelease,
      generate_release_notes: generateReleaseNotes,
    })) as Record<string, unknown>;

    return json({
      id: created.id,
      tagName: created.tag_name ?? tagName,
      name: created.name ?? name,
      isDraft: Boolean(created.draft),
      isPrerelease: Boolean(created.prerelease),
      url: created.html_url ?? '',
    });
  },

  'rest-write': async (context) => {
    const scope = await getScope(context);
    const method = writeMethod(required(context.parameters, 'method', 'Method'));
    const url = buildGitHubApiUrl(scope, required(context.parameters, 'path', 'Path'), 'write');
    const body = optional(context.parameters, 'body');
    if (body) {
      try {
        JSON.parse(body);
      } catch {
        throw new GitHubConnectorError('Body must be valid JSON.');
      }
    }
    const response = await githubRequestUrl(url, {
      method,
      ...(body ? { body } : {}),
    });
    return json(response ?? { status: 'ok' });
  },
};
