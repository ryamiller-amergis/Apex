/**
 * Request a Product (V1) — Azure DevOps organization adapter (plan Task 13).
 *
 * Creates private projects, looks up people who already belong to the organization, and adds
 * them to the project's configured group. It never invites anyone: identity lookup uses the
 * Member Entitlements API, which only returns existing organization users, so a person outside
 * the organization stays unresolved (ADO-02). No request files or proposal content are sent.
 *
 * Configuration (resolved on App Service, see `resolveAdoProvisioningConfig`):
 * - ADO_PROVISIONING_ENABLED=true turns the feature on.
 * - ADO_ORG is the organization URL already used by Apex.
 * - ADO_PROVISIONING_PAT is a dedicated token with project create and graph write scopes only.
 * - ADO_PROVISIONING_PROCESS_TEMPLATE_ID is the process for new projects.
 * - ADO_PROVISIONING_MEMBER_GROUP is the project group for members (default Contributors).
 */

export type AdoErrorCategory = 'auth' | 'not-found' | 'conflict' | 'invalid' | 'transient' | 'unknown';

export class AdoAdapterError extends Error {
  constructor(
    readonly category: AdoErrorCategory,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'AdoAdapterError';
  }
}

export interface AdoProjectInfo {
  id: string;
  name: string;
  description: string;
  url: string;
  visibility: string;
}

export interface AdoIdentity {
  descriptor: string;
  displayName: string;
  email: string;
}

export type AdoOperationStatus = 'in-progress' | 'succeeded' | 'failed';

export interface AdoOrgAdapter {
  /** The organization name shown to the admin before confirming. */
  readonly organization: string;
  findProject(name: string): Promise<AdoProjectInfo | null>;
  createPrivateProject(input: { name: string; description: string }): Promise<{ operationId: string }>;
  getOperationStatus(operationId: string): Promise<AdoOperationStatus>;
  /** Returns null when the email is not an existing organization user. */
  resolveIdentity(email: string): Promise<AdoIdentity | null>;
  /** Adds an existing organization user to the project's configured group. Safe to repeat. */
  addProjectMember(input: { projectId: string; descriptor: string }): Promise<void>;
}

export interface AdoProvisioningConfig {
  orgUrl: string;
  orgName: string;
  pat: string;
  processTemplateId: string;
  memberGroupName: string;
}

export type AdoProvisioningConfigResult =
  | { enabled: true; config: AdoProvisioningConfig }
  | { enabled: false; reason: string };

export function parseOrgName(orgUrl: string): string | null {
  try {
    const url = new URL(orgUrl);
    const host = url.hostname.toLowerCase();
    if (host.endsWith('.visualstudio.com')) return host.replace('.visualstudio.com', '') || null;
    return url.pathname.split('/').filter(Boolean)[0] ?? null;
  } catch {
    return null;
  }
}

export function resolveAdoProvisioningConfig(env: NodeJS.ProcessEnv = process.env): AdoProvisioningConfigResult {
  if (env.ADO_PROVISIONING_ENABLED !== 'true') {
    return { enabled: false, reason: 'Azure DevOps project creation is turned off in this environment.' };
  }
  const orgUrl = (env.ADO_ORG ?? '').trim().replace(/\/+$/, '');
  const pat = (env.ADO_PROVISIONING_PAT ?? '').trim();
  const processTemplateId = (env.ADO_PROVISIONING_PROCESS_TEMPLATE_ID ?? '').trim();
  const orgName = parseOrgName(orgUrl);
  if (!orgUrl || !orgName) return { enabled: false, reason: 'ADO_ORG is not a valid organization URL.' };
  if (!pat) return { enabled: false, reason: 'ADO_PROVISIONING_PAT is not set.' };
  if (!/^[0-9a-f-]{36}$/i.test(processTemplateId)) {
    return { enabled: false, reason: 'ADO_PROVISIONING_PROCESS_TEMPLATE_ID is not set to a process id.' };
  }
  const memberGroupName = (env.ADO_PROVISIONING_MEMBER_GROUP ?? '').trim() || 'Contributors';
  return { enabled: true, config: { orgUrl, orgName, pat, processTemplateId, memberGroupName } };
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
}>;

const API = 'api-version=7.1';
const GRAPH_API = 'api-version=7.1-preview.1';

function categoryFor(status: number): AdoErrorCategory {
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not-found';
  if (status === 409) return 'conflict';
  if (status === 400) return 'invalid';
  if (status === 429 || status >= 500) return 'transient';
  return 'unknown';
}

export function createHttpAdoOrgAdapter(config: AdoProvisioningConfig, fetchImpl: FetchLike = fetch as unknown as FetchLike): AdoOrgAdapter {
  const vssps = `https://vssps.dev.azure.com/${encodeURIComponent(config.orgName)}`;
  const vsaex = `https://vsaex.dev.azure.com/${encodeURIComponent(config.orgName)}`;
  const headers = {
    Authorization: `Basic ${Buffer.from(`:${config.pat}`).toString('base64')}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  const groupCache = new Map<string, string>();

  async function call<T>(method: string, url: string, body?: unknown): Promise<T | null> {
    let response;
    try {
      response = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (error) {
      throw new AdoAdapterError('transient', `Azure DevOps could not be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (response.status === 404 && method === 'GET') return null;
    if (!response.ok) {
      throw new AdoAdapterError(categoryFor(response.status), `Azure DevOps returned HTTP ${response.status}`, response.status);
    }
    const text = await response.text();
    if (!text) return {} as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AdoAdapterError('unknown', 'Azure DevOps returned a response that is not JSON');
    }
  }

  async function memberGroupDescriptor(projectId: string): Promise<string> {
    const cached = groupCache.get(projectId);
    if (cached) return cached;
    const scope = await call<{ value?: string }>('GET', `${vssps}/_apis/graph/descriptors/${encodeURIComponent(projectId)}?${GRAPH_API}`);
    if (!scope?.value) throw new AdoAdapterError('not-found', 'The project scope was not found');
    const groups = await call<{ value?: Array<{ displayName?: string; descriptor?: string }> }>(
      'GET',
      `${vssps}/_apis/graph/groups?scopeDescriptor=${encodeURIComponent(scope.value)}&${GRAPH_API}`,
    );
    const group = groups?.value?.find((g) => g.displayName?.toLowerCase() === config.memberGroupName.toLowerCase());
    if (!group?.descriptor) throw new AdoAdapterError('not-found', `The project has no "${config.memberGroupName}" group`);
    groupCache.set(projectId, group.descriptor);
    return group.descriptor;
  }

  return {
    organization: config.orgName,

    async findProject(name) {
      const project = await call<{ id: string; name: string; description?: string; visibility?: string; _links?: { web?: { href?: string } } }>(
        'GET',
        `${config.orgUrl}/_apis/projects/${encodeURIComponent(name)}?${API}`,
      );
      if (!project?.id) return null;
      return {
        id: project.id,
        name: project.name,
        description: project.description ?? '',
        url: project._links?.web?.href ?? `${config.orgUrl}/${encodeURIComponent(project.name)}`,
        visibility: project.visibility ?? 'private',
      };
    },

    async createPrivateProject(input) {
      const created = await call<{ id?: string }>('POST', `${config.orgUrl}/_apis/projects?${API}`, {
        name: input.name,
        description: input.description,
        visibility: 'private',
        capabilities: {
          versioncontrol: { sourceControlType: 'Git' },
          processTemplate: { templateTypeId: config.processTemplateId },
        },
      });
      if (!created?.id) throw new AdoAdapterError('unknown', 'Azure DevOps did not return an operation id');
      return { operationId: created.id };
    },

    async getOperationStatus(operationId) {
      const operation = await call<{ status?: string }>('GET', `${config.orgUrl}/_apis/operations/${encodeURIComponent(operationId)}?${API}`);
      if (!operation) throw new AdoAdapterError('not-found', 'The Azure DevOps operation was not found');
      if (operation.status === 'succeeded') return 'succeeded';
      if (operation.status === 'failed' || operation.status === 'cancelled') return 'failed';
      return 'in-progress';
    },

    async resolveIdentity(email) {
      const filter = encodeURIComponent(`name eq '${email.replace(/'/g, "''")}'`);
      const result = await call<{ items?: Array<{ user?: { descriptor?: string; displayName?: string; mailAddress?: string; principalName?: string } }> }>(
        'GET',
        `${vsaex}/_apis/userentitlements?$filter=${filter}&${API}`,
      );
      const lower = email.toLowerCase();
      const match = result?.items?.find((item) =>
        [item.user?.mailAddress, item.user?.principalName].some((value) => value?.toLowerCase() === lower));
      if (!match?.user?.descriptor) return null;
      return {
        descriptor: match.user.descriptor,
        displayName: match.user.displayName ?? email,
        email: match.user.mailAddress ?? email,
      };
    },

    async addProjectMember(input) {
      const group = await memberGroupDescriptor(input.projectId);
      await call(
        'PUT',
        `${vssps}/_apis/graph/memberships/${encodeURIComponent(input.descriptor)}/${encodeURIComponent(group)}?${GRAPH_API}`,
      );
    },
  };
}

// ── In-memory adapter for E2E_MODE and tests ─────────────────────────────────

export interface FakeAdoControls {
  /** Emails that are not organization users. */
  unresolvedEmails: Set<string>;
  /** Emails whose next membership add fails once. */
  failMemberOnce: Set<string>;
  /** When set, the next create call throws a transient error after creating the project. */
  createOutcome: 'ok' | 'unknown-after-create' | 'fail';
  /** Names of projects that already exist and were not created by Apex. */
  existingProjects: Map<string, AdoProjectInfo>;
  calls: { create: number; addMember: Array<{ projectId: string; descriptor: string }> };
}

export function createFakeAdoOrgAdapter(organization = 'apex-e2e'): AdoOrgAdapter & { controls: FakeAdoControls; reset(): void } {
  const projects = new Map<string, AdoProjectInfo>();
  const operations = new Map<string, { status: AdoOperationStatus; projectName: string }>();
  const controls: FakeAdoControls = {
    unresolvedEmails: new Set(),
    failMemberOnce: new Set(),
    createOutcome: 'ok',
    existingProjects: new Map(),
    calls: { create: 0, addMember: [] },
  };
  const descriptorFor = (email: string) => `aad.${Buffer.from(email.toLowerCase()).toString('base64url')}`;
  const emailFor = (descriptor: string) => Buffer.from(descriptor.slice(4), 'base64url').toString('utf8');
  let sequence = 0;

  return {
    organization,
    controls,
    reset() {
      projects.clear();
      operations.clear();
      controls.unresolvedEmails.clear();
      controls.failMemberOnce.clear();
      controls.createOutcome = 'ok';
      controls.existingProjects.clear();
      controls.calls = { create: 0, addMember: [] };
    },
    async findProject(name) {
      const key = name.toLowerCase();
      return projects.get(key) ?? controls.existingProjects.get(key) ?? null;
    },
    async createPrivateProject(input) {
      controls.calls.create += 1;
      if (controls.createOutcome === 'fail') throw new AdoAdapterError('invalid', 'Project creation was refused');
      const key = input.name.toLowerCase();
      if (projects.has(key) || controls.existingProjects.has(key)) throw new AdoAdapterError('conflict', 'The project name is taken', 409);
      sequence += 1;
      const id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
      projects.set(key, {
        id,
        name: input.name,
        description: input.description,
        url: `https://dev.azure.com/${organization}/${encodeURIComponent(input.name)}`,
        visibility: 'private',
      });
      const operationId = `op-${id}`;
      operations.set(operationId, { status: 'succeeded', projectName: input.name });
      if (controls.createOutcome === 'unknown-after-create') {
        controls.createOutcome = 'ok';
        throw new AdoAdapterError('transient', 'The connection dropped before Azure DevOps answered');
      }
      return { operationId };
    },
    async getOperationStatus(operationId) {
      const operation = operations.get(operationId);
      if (!operation) throw new AdoAdapterError('not-found', 'The Azure DevOps operation was not found');
      return operation.status;
    },
    async resolveIdentity(email) {
      const lower = email.toLowerCase();
      if (controls.unresolvedEmails.has(lower)) return null;
      return { descriptor: descriptorFor(lower), displayName: email, email: lower };
    },
    async addProjectMember(input) {
      controls.calls.addMember.push(input);
      const email = emailFor(input.descriptor);
      if (controls.failMemberOnce.has(email)) {
        controls.failMemberOnce.delete(email);
        throw new AdoAdapterError('transient', 'Azure DevOps returned HTTP 503', 503);
      }
    },
  };
}
