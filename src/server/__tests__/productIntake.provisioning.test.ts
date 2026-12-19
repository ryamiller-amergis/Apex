/**
 * Request a Product (V1) — provisioning rules (plan Task 14, UT-04).
 * Pure rules: eligibility per project decision, member resolution and deduplication,
 * project name rules, and the operation marker. The database flow (one create call,
 * members-only retry, reconcile, name collision) is in tests/integration/productIntake.provisioning.test.ts.
 */
import { createFakeAdoOrgAdapter } from '../services/productRequest/adoOrgAdapter';
import { operationMarker, resolveMembers, type MemberCandidate } from '../services/productRequest/provisioningService';
import { canStartProvisioning } from '../services/productRequest/transitions';
import { adoProjectNameError, suggestAdoProjectName } from '../../shared/utils/adoProjectName';
import type { ProjectDecision } from '../../shared/types/productRequest';

describe('eligibility (ADO-01)', () => {
  const eligible = {
    status: 'accepted' as const,
    projectDecision: 'new-project' as ProjectDecision,
    acceptedVersionId: 'v2',
    activeVersionId: 'v2',
    hasAcceptDecisionForVersion: true,
    existingOperation: false,
  };

  it('allows an accepted proposal that decided on a new project', () => {
    expect(canStartProvisioning(eligible)).toEqual({ ok: true, next: { state: 'creating_project' } });
  });

  it('refuses a no-new-project decision', () => {
    expect(canStartProvisioning({ ...eligible, projectDecision: 'no-new-project' })).toEqual({ ok: false, reason: 'not-eligible' });
  });

  it.each(['submitted', 'awaiting_requester_review', 'changes_requested', 'declined'] as const)('refuses status %s', (status) => {
    expect(canStartProvisioning({ ...eligible, status })).toEqual({ ok: false, reason: 'not-eligible' });
  });

  it('refuses a version other than the active one', () => {
    expect(canStartProvisioning({ ...eligible, acceptedVersionId: 'v1' })).toEqual({ ok: false, reason: 'stale-version' });
  });

  it('refuses without an accept decision for that version', () => {
    expect(canStartProvisioning({ ...eligible, hasAcceptDecisionForVersion: false })).toEqual({ ok: false, reason: 'not-eligible' });
  });

  it('reports an operation that already started', () => {
    expect(canStartProvisioning({ ...eligible, existingOperation: true })).toEqual({ ok: false, reason: 'already-started' });
  });
});

describe('member resolution (ADO-02)', () => {
  const requester: MemberCandidate = { email: 'Dana@Contoso.com', displayName: 'Dana', role: 'requester' };
  const admin: MemberCandidate = { email: 'lee@contoso.com', displayName: 'Lee', role: 'platform-admin' };

  it('returns the exact member list with roles', async () => {
    const members = await resolveMembers(createFakeAdoOrgAdapter(), [requester, admin]);
    expect(members).toEqual([
      expect.objectContaining({ status: 'resolved', email: 'dana@contoso.com', roles: ['requester'] }),
      expect.objectContaining({ status: 'resolved', email: 'lee@contoso.com', roles: ['platform-admin'] }),
    ]);
  });

  it('merges a requester who is also a Platform Admin into one member', async () => {
    const members = await resolveMembers(createFakeAdoOrgAdapter(), [requester, { ...admin, email: 'dana@contoso.com' }]);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ status: 'resolved', roles: ['requester', 'platform-admin'] });
  });

  it('merges two emails that resolve to the same identity', async () => {
    const fake = createFakeAdoOrgAdapter();
    const resolveIdentity = fake.resolveIdentity.bind(fake);
    fake.resolveIdentity = async (email) => {
      const identity = await resolveIdentity(email);
      return identity && { ...identity, descriptor: 'aad.same' };
    };
    const members = await resolveMembers(fake, [requester, admin]);
    expect(members).toHaveLength(1);
    expect(members[0].roles).toEqual(['requester', 'platform-admin']);
  });

  it('keeps a person outside the organization as unresolved and invites no one', async () => {
    const fake = createFakeAdoOrgAdapter();
    fake.controls.unresolvedEmails.add('lee@contoso.com');
    const members = await resolveMembers(fake, [requester, admin]);
    expect(members.find((m) => m.status === 'unresolved')).toMatchObject({ email: 'lee@contoso.com', reason: 'not-in-organization' });
    expect(fake.controls.calls.addMember).toHaveLength(0);
    expect(fake.controls.calls.create).toBe(0);
  });

  it('marks a member with no email as unresolved', async () => {
    const members = await resolveMembers(createFakeAdoOrgAdapter(), [{ email: null, displayName: 'Sam', role: 'requester' }]);
    expect(members).toEqual([expect.objectContaining({ status: 'unresolved', displayName: 'Sam', reason: 'no-email' })]);
  });
});

describe('project names', () => {
  it.each([
    ['', 'Enter a project name.'],
    [' Tool', 'cannot start or end with a space'],
    ['a'.repeat(65), '64 characters'],
    ['Tool/Ops', 'does not allow'],
    ['_tool', 'cannot start with _'],
    ['Tool.', 'cannot end with .'],
    ['CON', 'reserved'],
  ])('rejects %j', (name, message) => {
    expect(adoProjectNameError(name)).toContain(message);
  });

  it('accepts a normal name', () => {
    expect(adoProjectNameError('Vendor Intake Tool')).toBeNull();
  });

  it('suggests a valid name from any title', () => {
    for (const title of ['Vendor: intake / tracking?', '...hidden', '   ', 'con', 'x'.repeat(100)]) {
      expect(adoProjectNameError(suggestAdoProjectName(title))).toBeNull();
    }
    expect(suggestAdoProjectName('Vendor: intake / tracking?')).toBe('Vendor intake tracking');
  });
});

describe('operation marker', () => {
  it('is unique per operation so another project with the same name is not claimed', () => {
    expect(operationMarker('a')).not.toBe(operationMarker('b'));
    expect(operationMarker('op-1')).toBe('apex-product-request-operation:op-1');
  });
});
