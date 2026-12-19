/**
 * Request a Product (V1) — Azure DevOps provisioning on a real database (plan Task 14, IT-01, UT-04).
 * Uses the in-memory ADO adapter. Covers ADO-01 eligibility, ADO-02 exact members and no invites,
 * ADO-03 one create call, members-only retry, unknown-result reconcile, and name collisions.
 */
import {
  ADMIN,
  OWNER,
  buildServices,
  closeFlowDatabase,
  openFlowDatabase,
  withAcceptedVersion,
  withSentVersion,
  type FlowContext,
  type FlowServices,
} from './support/product-request-flow';
import { operationMarker } from '../../src/server/services/productRequest/provisioningService';

const MIGRATE_TIMEOUT = 600_000;
const OWNER_EMAIL = `${OWNER}@example.com`;

let context: FlowContext;
let services: FlowServices;
let nameSequence = 0;

beforeAll(async () => {
  context = await openFlowDatabase('provisioning');
  services = buildServices(context.pool);
}, MIGRATE_TIMEOUT);

afterAll(async () => {
  await closeFlowDatabase(context);
}, MIGRATE_TIMEOUT);

beforeEach(() => {
  services.notifier.events.length = 0;
  services.ado.reset();
  services.adapterEnabled.value = true;
});

const nextName = () => `Vendor intake ${(nameSequence += 1)}`;

async function operationOf(requestId: string) {
  const view = await services.review.getForAdmin(requestId);
  return view?.provisioning ?? null;
}

describe('eligibility (ADO-01)', () => {
  it('previews the organization, a valid name, private visibility, and the members', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    const preview = await services.provisioning.preview(requestId);
    expect(preview).toMatchObject({
      ok: true,
      proposalVersionId: versionId,
      organization: 'contoso',
      projectName: 'Vendor intake tool',
      visibility: 'private',
    });
    if (preview.ok) {
      expect(preview.members).toContainEqual(expect.objectContaining({ status: 'resolved', email: OWNER_EMAIL, roles: ['requester'] }));
    }
    expect(services.ado.controls.calls.create).toBe(0);
  });

  it('refuses a proposal that does not need a new project', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services, 'no-new-project');
    expect(await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() })).toEqual({
      ok: false,
      reason: 'not-eligible',
    });
    expect(services.ado.controls.calls.create).toBe(0);
  });

  it('refuses a proposal the requester has not accepted', async () => {
    const { requestId, versionId } = await withSentVersion(services);
    expect(await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() })).toEqual({
      ok: false,
      reason: 'not-eligible',
    });
  });

  it('reports when project creation is not configured', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    services.adapterEnabled.value = false;
    expect(await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() })).toMatchObject({
      ok: false,
      reason: 'not-configured',
    });
  });

  it('refuses an invalid project name before any ADO call', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    expect(await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: 'Bad/Name' })).toMatchObject({
      ok: false,
      reason: 'invalid-name',
    });
    expect(services.ado.controls.calls.create).toBe(0);
  });
});

describe('members (ADO-02)', () => {
  it('starts nothing when a member is not in the organization', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    services.ado.controls.unresolvedEmails.add(OWNER_EMAIL);
    expect(await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() })).toEqual({
      ok: false,
      reason: 'unresolved-members',
      names: [OWNER_EMAIL],
    });
    expect(await operationOf(requestId)).toBeNull();
    expect(services.ado.controls.calls.create).toBe(0);
    expect(services.ado.controls.calls.addMember).toHaveLength(0);
  });
});

describe('creation (ADO-03)', () => {
  it('creates one private project, adds each member once, and shows the link to the requester', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    const name = nextName();
    const started = await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: name });
    expect(started).toMatchObject({ ok: true, duplicate: false });
    await services.settle();

    const operation = await operationOf(requestId);
    expect(operation).toMatchObject({ status: 'complete', projectName: name, organization: 'contoso' });
    const membership = operation?.membership as Array<{ email: string; state: string }>;
    expect(membership.every((m) => m.state === 'confirmed')).toBe(true);
    expect(services.ado.controls.calls.create).toBe(1);
    expect(services.ado.controls.calls.addMember).toHaveLength(membership.length);

    const project = await services.ado.findProject(name);
    expect(project).toMatchObject({ visibility: 'private' });
    expect(project?.description).toContain(operationMarker(operation!.id));

    const view = await services.agreement.requesterView({ requestId, requesterOid: OWNER });
    expect(view?.project?.url).toBe(project?.url);
    expect(services.notifier.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ to: 'requester', event: 'provisioning-complete' }),
        expect.objectContaining({ to: 'admins', event: 'provisioning-complete' }),
      ]),
    );
  });

  it('starts one operation and one create call when confirmations race', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    const name = nextName();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: name })),
    );
    await services.settle();
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
    expect(new Set(results.map((r) => (r.ok ? r.operationId : '')))).toHaveProperty('size', 1);
    const { rows } = await context.pool.query(`SELECT count(*)::int AS n FROM product_provisioning_operations WHERE request_id = $1`, [requestId]);
    expect(rows[0].n).toBe(1);
    expect(services.ado.controls.calls.create).toBe(1);
  });

  it('retries only the failed membership and never creates the project again', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    services.ado.controls.failMemberOnce.add(OWNER_EMAIL);
    await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() });
    await services.settle();

    const failed = await operationOf(requestId);
    expect(failed).toMatchObject({ status: 'failed', lastErrorCategory: 'membership-failed' });
    const failedMembers = (failed?.membership as Array<{ email: string; state: string }>).filter((m) => m.state === 'failed');
    expect(failedMembers.map((m) => m.email)).toEqual([OWNER_EMAIL]);
    expect((await services.agreement.requesterView({ requestId, requesterOid: OWNER }))?.project).toBeNull();
    const addsBefore = services.ado.controls.calls.addMember.length;

    expect(await services.provisioning.retry({ requestId })).toMatchObject({ ok: true, mode: 'members-only' });
    await services.settle();
    expect(await operationOf(requestId)).toMatchObject({ status: 'complete' });
    expect(services.ado.controls.calls.create).toBe(1);
    expect(services.ado.controls.calls.addMember.length - addsBefore).toBe(1);
  });

  it('holds an unknown creation result until it is reconciled, then finishes without a second create', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    services.ado.controls.createOutcome = 'unknown-after-create';
    await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() });
    await services.settle();
    expect(await operationOf(requestId)).toMatchObject({ status: 'creation_unknown' });

    expect(await services.provisioning.retry({ requestId })).toEqual({ ok: false, reason: 'reconcile-required' });
    expect(await services.provisioning.reconcile({ requestId })).toMatchObject({ ok: true, state: 'adding_members' });
    await services.settle();
    expect(await operationOf(requestId)).toMatchObject({ status: 'complete' });
    expect(services.ado.controls.calls.create).toBe(1);
  });

  it('records a failure when the unknown result left no project, and a retry creates it', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    services.ado.controls.createOutcome = 'unknown-after-create';
    const name = nextName();
    await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: name });
    await services.settle();
    await context.pool.query(`UPDATE product_provisioning_operations SET ado_operation_id = NULL WHERE request_id = $1`, [requestId]);
    services.ado.reset();

    expect(await services.provisioning.reconcile({ requestId })).toMatchObject({ ok: true, state: 'failed' });
    expect(await services.provisioning.retry({ requestId })).toMatchObject({ ok: true, mode: 'create' });
    await services.settle();
    expect(await operationOf(requestId)).toMatchObject({ status: 'complete' });
    expect(services.ado.controls.calls.create).toBe(1);
  });

  it('adds nobody to an unrelated project with the same name, and a retry can use a new name', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    const name = nextName();
    services.ado.controls.existingProjects.set(name.toLowerCase(), {
      id: 'other',
      name,
      description: 'Someone else',
      url: 'https://dev.azure.com/contoso/other',
      visibility: 'private',
    });
    await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: name });
    await services.settle();
    expect(await operationOf(requestId)).toMatchObject({ status: 'failed', lastErrorCategory: 'name-collision' });
    expect(services.ado.controls.calls.addMember).toHaveLength(0);
    expect(services.ado.controls.calls.create).toBe(0);

    const renamed = `${name} B`;
    expect(await services.provisioning.retry({ requestId, projectName: renamed })).toMatchObject({ ok: true, mode: 'create' });
    await services.settle();
    expect(await operationOf(requestId)).toMatchObject({ status: 'complete', projectName: renamed });
  });

  it('refuses to send a new version once provisioning started', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    await services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: nextName() });
    await services.settle();
    expect(await services.agreement.sendVersion({ requestId, actor: ADMIN, draftRevision: 1 })).toEqual({
      ok: false,
      reason: 'provisioning-started',
    });
  });
});
