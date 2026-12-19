/**
 * Request a Product (V1) — Azure DevOps adapter (plan Task 13, UT-04 mocks).
 * The HTTP adapter runs against a recorded fetch. No live credentials or network calls.
 * Checks: private project create, organization-only identity lookup, no invite calls,
 * error categories, and configuration that keeps the feature off until set.
 */
import fs from 'fs';
import path from 'path';
import {
  AdoAdapterError,
  createFakeAdoOrgAdapter,
  createHttpAdoOrgAdapter,
  parseOrgName,
  resolveAdoProvisioningConfig,
  type AdoProvisioningConfig,
} from '../services/productRequest/adoOrgAdapter';

const CONFIG: AdoProvisioningConfig = {
  orgUrl: 'https://dev.azure.com/contoso',
  orgName: 'contoso',
  pat: 'test-token-not-real',
  processTemplateId: '6b724908-ef14-45cf-84f8-768b5384da45',
  memberGroupName: 'Contributors',
};

type Call = { method: string; url: string; body?: unknown; headers: Record<string, string> };

function recordedFetch(responses: Array<{ match: RegExp; status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const response = responses.find((r) => r.match.test(`${init.method} ${url}`));
    if (!response) throw new Error(`Unexpected call ${init.method} ${url}`);
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      text: async () => (response.body === undefined ? '' : JSON.stringify(response.body)),
    };
  };
  return { calls, fetchImpl };
}

describe('configuration', () => {
  const base = {
    ADO_PROVISIONING_ENABLED: 'true',
    ADO_ORG: 'https://dev.azure.com/contoso/',
    ADO_PROVISIONING_PAT: 'x',
    ADO_PROVISIONING_PROCESS_TEMPLATE_ID: CONFIG.processTemplateId,
  };

  it('is off unless ADO_PROVISIONING_ENABLED is true', () => {
    expect(resolveAdoProvisioningConfig({ ...base, ADO_PROVISIONING_ENABLED: undefined }).enabled).toBe(false);
  });

  it.each([
    ['ADO_ORG', { ADO_ORG: 'not a url' }],
    ['ADO_PROVISIONING_PAT', { ADO_PROVISIONING_PAT: '' }],
    ['ADO_PROVISIONING_PROCESS_TEMPLATE_ID', { ADO_PROVISIONING_PROCESS_TEMPLATE_ID: 'Agile' }],
  ])('names %s when it is missing or invalid', (name, override) => {
    const result = resolveAdoProvisioningConfig({ ...base, ...override });
    expect(result.enabled).toBe(false);
    if (!result.enabled) expect(result.reason).toContain(name);
  });

  it('defaults the member group to Contributors and trims the organization URL', () => {
    const result = resolveAdoProvisioningConfig(base);
    expect(result).toEqual({
      enabled: true,
      config: { orgUrl: 'https://dev.azure.com/contoso', orgName: 'contoso', pat: 'x', processTemplateId: CONFIG.processTemplateId, memberGroupName: 'Contributors' },
    });
  });

  it('reads the organization from both URL forms', () => {
    expect(parseOrgName('https://dev.azure.com/contoso')).toBe('contoso');
    expect(parseOrgName('https://contoso.visualstudio.com')).toBe('contoso');
    expect(parseOrgName('nope')).toBeNull();
  });
});

describe('HTTP adapter', () => {
  it('creates a private Git project with the configured process', async () => {
    const { calls, fetchImpl } = recordedFetch([{ match: /^POST .*\/_apis\/projects\?/, status: 202, body: { id: 'op-1', status: 'queued' } }]);
    const adapter = createHttpAdoOrgAdapter(CONFIG, fetchImpl);
    await expect(adapter.createPrivateProject({ name: 'Tool', description: 'ref' })).resolves.toEqual({ operationId: 'op-1' });
    expect(calls[0].body).toEqual({
      name: 'Tool',
      description: 'ref',
      visibility: 'private',
      capabilities: { versioncontrol: { sourceControlType: 'Git' }, processTemplate: { templateTypeId: CONFIG.processTemplateId } },
    });
    expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from(':test-token-not-real').toString('base64')}`);
  });

  it('returns null for a project that does not exist', async () => {
    const { fetchImpl } = recordedFetch([{ match: /^GET .*\/_apis\/projects\/Tool\?/, status: 404 }]);
    await expect(createHttpAdoOrgAdapter(CONFIG, fetchImpl).findProject('Tool')).resolves.toBeNull();
  });

  it('maps operation states', async () => {
    const { fetchImpl } = recordedFetch([
      { match: /operations\/a\?/, status: 200, body: { status: 'succeeded' } },
      { match: /operations\/b\?/, status: 200, body: { status: 'cancelled' } },
      { match: /operations\/c\?/, status: 200, body: { status: 'inProgress' } },
    ]);
    const adapter = createHttpAdoOrgAdapter(CONFIG, fetchImpl);
    expect(await adapter.getOperationStatus('a')).toBe('succeeded');
    expect(await adapter.getOperationStatus('b')).toBe('failed');
    expect(await adapter.getOperationStatus('c')).toBe('in-progress');
  });

  it('looks people up in the organization only and returns null for someone outside it', async () => {
    const { calls, fetchImpl } = recordedFetch([
      {
        match: /userentitlements\?\$filter=name%20eq%20'dana%40contoso.com'/,
        status: 200,
        body: { items: [{ user: { descriptor: 'aad.dana', displayName: 'Dana', mailAddress: 'Dana@contoso.com' } }] },
      },
      { match: /userentitlements\?/, status: 200, body: { items: [] } },
    ]);
    const adapter = createHttpAdoOrgAdapter(CONFIG, fetchImpl);
    await expect(adapter.resolveIdentity('dana@contoso.com')).resolves.toEqual({ descriptor: 'aad.dana', displayName: 'Dana', email: 'Dana@contoso.com' });
    await expect(adapter.resolveIdentity('guest@example.com')).resolves.toBeNull();
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
  });

  it('escapes quotes in the identity filter', async () => {
    const { calls, fetchImpl } = recordedFetch([{ match: /userentitlements/, status: 200, body: { items: [] } }]);
    await createHttpAdoOrgAdapter(CONFIG, fetchImpl).resolveIdentity("o'neil@contoso.com");
    expect(decodeURIComponent(calls[0].url)).toContain("name eq 'o''neil@contoso.com'");
  });

  it('adds a member to the configured group and looks the group up once per project', async () => {
    const { calls, fetchImpl } = recordedFetch([
      { match: /graph\/descriptors\/p1\?/, status: 200, body: { value: 'scp.p1' } },
      { match: /graph\/groups\?scopeDescriptor=scp.p1/, status: 200, body: { value: [{ displayName: 'Readers', descriptor: 'vssgp.r' }, { displayName: 'Contributors', descriptor: 'vssgp.c' }] } },
      { match: /^PUT .*graph\/memberships\//, status: 201, body: {} },
    ]);
    const adapter = createHttpAdoOrgAdapter(CONFIG, fetchImpl);
    await adapter.addProjectMember({ projectId: 'p1', descriptor: 'aad.dana' });
    await adapter.addProjectMember({ projectId: 'p1', descriptor: 'aad.lee' });
    const puts = calls.filter((c) => c.method === 'PUT').map((c) => c.url);
    expect(puts).toEqual([
      expect.stringContaining('/graph/memberships/aad.dana/vssgp.c?'),
      expect.stringContaining('/graph/memberships/aad.lee/vssgp.c?'),
    ]);
    expect(calls.filter((c) => c.url.includes('graph/groups'))).toHaveLength(1);
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [409, 'conflict'],
    [400, 'invalid'],
    [429, 'transient'],
    [503, 'transient'],
  ])('maps HTTP %i to %s', async (status, category) => {
    const { fetchImpl } = recordedFetch([{ match: /projects/, status }]);
    const error = await createHttpAdoOrgAdapter(CONFIG, fetchImpl).createPrivateProject({ name: 'T', description: '' }).catch((e) => e);
    expect(error).toBeInstanceOf(AdoAdapterError);
    expect(error.category).toBe(category);
  });

  it('maps a network failure to transient', async () => {
    const adapter = createHttpAdoOrgAdapter(CONFIG, async () => {
      throw new Error('ECONNRESET');
    });
    await expect(adapter.findProject('T')).rejects.toMatchObject({ category: 'transient' });
  });

  it('never calls an invite or entitlement write endpoint', () => {
    const source = fs.readFileSync(path.join(__dirname, '../services/productRequest/adoOrgAdapter.ts'), 'utf8');
    expect(source).not.toMatch(/['"`](POST|PATCH)['"`],\s*`\$\{vsaex\}/);
    expect(source).not.toMatch(/invit(e|ation)s?\b.*_apis/i);
  });
});

describe('fake adapter', () => {
  it('simulates a dropped connection after the project is created', async () => {
    const fake = createFakeAdoOrgAdapter();
    fake.controls.createOutcome = 'unknown-after-create';
    await expect(fake.createPrivateProject({ name: 'Tool', description: 'm' })).rejects.toMatchObject({ category: 'transient' });
    await expect(fake.findProject('tool')).resolves.toMatchObject({ name: 'Tool', description: 'm' });
    expect(fake.controls.calls.create).toBe(1);
  });

  it('refuses a name that another project uses', async () => {
    const fake = createFakeAdoOrgAdapter();
    fake.controls.existingProjects.set('tool', { id: 'x', name: 'Tool', description: '', url: '', visibility: 'private' });
    await expect(fake.createPrivateProject({ name: 'Tool', description: '' })).rejects.toMatchObject({ category: 'conflict' });
  });
});
