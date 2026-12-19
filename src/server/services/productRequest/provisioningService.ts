/**
 * Request a Product (V1) — Azure DevOps provisioning (plan Task 14).
 *
 * Eligibility is checked before any ADO call. The operation row is claimed in one transaction
 * and is unique per accepted version, so repeated or concurrent confirmations start one
 * operation (ADO-03). The row records the ADO operation id, then the project id, then each
 * membership, so a restart or a second instance resumes from the row, not from memory.
 *
 * The project description carries an operation marker. A project with the same name but no
 * marker is someone else's project: nobody is added to it (ADO-02).
 * Spec: design-docs/request-a-product.md (ADO-01, ADO-02, ADO-03).
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db as defaultDb } from '../../db/drizzle';
import {
  appUsers,
  productProposalDecisions,
  productProposalVersions,
  productProvisioningOperations,
  productRequests,
} from '../../db/schema';
import type { MembershipState, ProductRequestStatus, ProjectDecision, ProvisioningState } from '../../../shared/types/productRequest';
import { adoProjectNameError, suggestAdoProjectName } from '../../../shared/utils/adoProjectName';
import { listPlatformAdminEmails } from '../../utils/superAdmin';
import {
  AdoAdapterError,
  createFakeAdoOrgAdapter,
  createHttpAdoOrgAdapter,
  resolveAdoProvisioningConfig,
  type AdoOrgAdapter,
} from './adoOrgAdapter';
import type { ProductRequestsDb } from './intakeService';
import { productRequestNotifier, type ProductRequestNotifier } from './notifications';
import {
  canStartProvisioning,
  completeIfAllMembersConfirmed,
  reconcileCreation,
  retryProvisioning,
} from './transitions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Longer than the longest create poll, so a live run is never resumed twice. */
const STALE_IN_FLIGHT_MS = 5 * 60_000;

export type MemberRole = 'requester' | 'platform-admin';

export interface MembershipEntry {
  email: string;
  displayName: string;
  descriptor: string;
  roles: MemberRole[];
  state: MembershipState;
  error?: string;
}

export interface MemberCandidate {
  email: string | null;
  displayName: string;
  role: MemberRole;
}

export type ResolvedMember =
  | { status: 'resolved'; email: string; displayName: string; descriptor: string; roles: MemberRole[] }
  | { status: 'unresolved'; email: string | null; displayName: string; roles: MemberRole[]; reason: 'no-email' | 'not-in-organization' };

export type ProvisioningErrorCategory =
  | 'name-collision'
  | 'create-failed'
  | 'membership-failed'
  | 'ado-auth'
  | 'reconcile-failed';

export const operationMarker = (operationId: string): string => `apex-product-request-operation:${operationId}`;

const projectDescription = (operationId: string): string =>
  `Created by Apex Request a Product. Reference: ${operationMarker(operationId)}`;

export interface ProvisioningDependencies {
  /** Null when provisioning is not configured in this environment. */
  adapter: () => AdoOrgAdapter | null;
  disabledReason: () => string;
  notifier: ProductRequestNotifier;
  /** Runs work after the response. Tests pass a function that awaits it. */
  schedule: (work: () => Promise<void>) => void;
  pollIntervalMs: number;
  maxPolls: number;
}

/** Merge candidates that resolve to the same ADO identity. Unresolved entries are kept by name. */
export async function resolveMembers(adapter: AdoOrgAdapter, candidates: readonly MemberCandidate[]): Promise<ResolvedMember[]> {
  const resolved = new Map<string, Extract<ResolvedMember, { status: 'resolved' }>>();
  const unresolved: Array<Extract<ResolvedMember, { status: 'unresolved' }>> = [];
  const seenEmails = new Map<string, MemberRole[]>();

  for (const candidate of candidates) {
    const email = candidate.email?.trim().toLowerCase() || null;
    if (!email) {
      unresolved.push({ status: 'unresolved', email: null, displayName: candidate.displayName, roles: [candidate.role], reason: 'no-email' });
      continue;
    }
    const roles = seenEmails.get(email);
    if (roles) {
      if (!roles.includes(candidate.role)) roles.push(candidate.role);
      continue;
    }
    const entryRoles: MemberRole[] = [candidate.role];
    seenEmails.set(email, entryRoles);
    const identity = await adapter.resolveIdentity(email);
    if (!identity) {
      unresolved.push({ status: 'unresolved', email, displayName: candidate.displayName, roles: entryRoles, reason: 'not-in-organization' });
      continue;
    }
    const existing = resolved.get(identity.descriptor);
    if (existing) {
      for (const role of entryRoles) if (!existing.roles.includes(role)) existing.roles.push(role);
      seenEmails.set(email, existing.roles);
      continue;
    }
    resolved.set(identity.descriptor, {
      status: 'resolved',
      email: identity.email,
      displayName: identity.displayName || candidate.displayName,
      descriptor: identity.descriptor,
      roles: entryRoles,
    });
  }
  return [...resolved.values(), ...unresolved];
}

function errorCategory(error: unknown): string {
  return error instanceof AdoAdapterError ? error.category : 'unknown';
}

export function createProvisioningService(database: ProductRequestsDb, deps: ProvisioningDependencies) {
  type Operation = typeof productProvisioningOperations.$inferSelect;

  async function loadState(requestId: string) {
    const request = await database.query.productRequests.findFirst({ where: eq(productRequests.id, requestId) });
    if (!request) return null;
    const versionId = request.activeProposalVersionId;
    const [version] = versionId
      ? await database.select().from(productProposalVersions).where(eq(productProposalVersions.id, versionId))
      : [];
    const [accept] = versionId
      ? await database
        .select({ id: productProposalDecisions.id })
        .from(productProposalDecisions)
        .where(and(eq(productProposalDecisions.proposalVersionId, versionId), eq(productProposalDecisions.decision, 'accepted')))
      : [];
    const [operation] = await database
      .select()
      .from(productProvisioningOperations)
      .where(eq(productProvisioningOperations.requestId, requestId))
      .orderBy(desc(productProvisioningOperations.createdAt))
      .limit(1);
    const decision = (version?.content as { projectDecision?: { decision?: ProjectDecision } } | undefined)?.projectDecision?.decision;
    return {
      request,
      version: version ?? null,
      projectDecision: decision ?? 'no-new-project',
      hasAccept: Boolean(accept),
      operation: operation ?? null,
    };
  }

  function eligibilityOf(state: NonNullable<Awaited<ReturnType<typeof loadState>>>, acceptedVersionId: string) {
    return canStartProvisioning({
      status: state.request.status as ProductRequestStatus,
      projectDecision: state.projectDecision as ProjectDecision,
      acceptedVersionId,
      activeVersionId: state.request.activeProposalVersionId,
      hasAcceptDecisionForVersion: state.hasAccept,
      existingOperation: state.operation !== null,
    });
  }

  async function candidatesFor(requesterOid: string, requesterName: string): Promise<MemberCandidate[]> {
    const adminEmails = listPlatformAdminEmails();
    const users = await database
      .select({ oid: appUsers.oid, email: appUsers.email, displayName: appUsers.displayName })
      .from(appUsers)
      .where(adminEmails.length > 0
        ? sql`${appUsers.oid} = ${requesterOid} OR lower(${appUsers.email}) IN (${sql.join(adminEmails.map((e) => sql`${e}`), sql`, `)})`
        : eq(appUsers.oid, requesterOid));
    const requester = users.find((u) => u.oid === requesterOid);
    const candidates: MemberCandidate[] = [
      { email: requester?.email ?? null, displayName: requester?.displayName || requesterName, role: 'requester' },
    ];
    for (const email of adminEmails) {
      const user = users.find((u) => u.email?.toLowerCase() === email);
      candidates.push({ email, displayName: user?.displayName || email, role: 'platform-admin' });
    }
    return candidates;
  }

  async function updateOperation(id: string, set: Partial<typeof productProvisioningOperations.$inferInsert>, fromStatus?: ProvisioningState) {
    const [row] = await database
      .update(productProvisioningOperations)
      .set({ ...set, updatedAt: sql`now()` })
      .where(fromStatus
        ? and(eq(productProvisioningOperations.id, id), eq(productProvisioningOperations.status, fromStatus))
        : eq(productProvisioningOperations.id, id))
      .returning();
    return row ?? null;
  }

  async function confirmOwnedProject(adapter: AdoOrgAdapter, operation: Operation) {
    const project = await adapter.findProject(operation.projectName ?? '');
    if (!project) return { found: false as const };
    if (!project.description.includes(operationMarker(operation.id))) return { found: true as const, owned: false as const };
    return { found: true as const, owned: true as const, project };
  }

  async function createProject(adapter: AdoOrgAdapter, operation: Operation): Promise<Operation | null> {
    let current = operation;
    if (!current.adoOperationId) {
      const existing = await confirmOwnedProject(adapter, current);
      if (existing.found && existing.owned) {
        return updateOperation(current.id, { status: 'adding_members', adoProjectId: existing.project.id, adoProjectUrl: existing.project.url }, 'creating_project');
      }
      if (existing.found) {
        return updateOperation(current.id, { status: 'failed', lastErrorCategory: 'name-collision' }, 'creating_project');
      }
      try {
        const created = await adapter.createPrivateProject({ name: current.projectName ?? '', description: projectDescription(current.id) });
        const saved = await updateOperation(current.id, { adoOperationId: created.operationId }, 'creating_project');
        if (!saved) return null;
        current = saved;
      } catch (error) {
        const category = errorCategory(error);
        if (category === 'conflict') return updateOperation(current.id, { status: 'failed', lastErrorCategory: 'name-collision' }, 'creating_project');
        if (category === 'auth') return updateOperation(current.id, { status: 'failed', lastErrorCategory: 'ado-auth' }, 'creating_project');
        if (category === 'invalid') return updateOperation(current.id, { status: 'failed', lastErrorCategory: 'create-failed' }, 'creating_project');
        // The request may have reached ADO. Creation is not retried until reconciled.
        return updateOperation(current.id, { status: 'creation_unknown', lastErrorCategory: category }, 'creating_project');
      }
    }

    for (let poll = 0; poll < deps.maxPolls; poll += 1) {
      let status;
      try {
        status = await adapter.getOperationStatus(current.adoOperationId ?? '');
      } catch (error) {
        return updateOperation(current.id, { status: 'creation_unknown', lastErrorCategory: errorCategory(error) }, 'creating_project');
      }
      if (status === 'failed') {
        return updateOperation(current.id, { status: 'failed', adoOperationId: null, lastErrorCategory: 'create-failed' }, 'creating_project');
      }
      if (status === 'succeeded') {
        try {
          const owned = await confirmOwnedProject(adapter, current);
          if (owned.found && owned.owned) {
            return updateOperation(current.id, {
              status: 'adding_members',
              adoProjectId: owned.project.id,
              adoProjectUrl: owned.project.url,
              lastErrorCategory: null,
            }, 'creating_project');
          }
        } catch (error) {
          return updateOperation(current.id, { status: 'creation_unknown', lastErrorCategory: errorCategory(error) }, 'creating_project');
        }
        return updateOperation(current.id, { status: 'creation_unknown', lastErrorCategory: 'reconcile-failed' }, 'creating_project');
      }
      if (deps.pollIntervalMs > 0) await new Promise((resolve) => setTimeout(resolve, deps.pollIntervalMs));
    }
    return updateOperation(current.id, { status: 'creation_unknown', lastErrorCategory: 'still-in-progress' }, 'creating_project');
  }

  async function addMembers(adapter: AdoOrgAdapter, operation: Operation): Promise<Operation | null> {
    const members = (operation.membership as unknown as MembershipEntry[]).map((m) => ({ ...m }));
    for (const member of members) {
      if (member.state === 'confirmed') continue;
      try {
        await adapter.addProjectMember({ projectId: operation.adoProjectId ?? '', descriptor: member.descriptor });
        member.state = 'confirmed';
        delete member.error;
      } catch (error) {
        member.state = 'failed';
        member.error = errorCategory(error);
      }
      await updateOperation(operation.id, { membership: members as unknown as Array<Record<string, unknown>> }, 'adding_members');
    }
    const outcome = completeIfAllMembersConfirmed(members.map((m) => m.state));
    if (!outcome.ok) return updateOperation(operation.id, { status: 'failed', lastErrorCategory: 'membership-failed' }, 'adding_members');
    if (outcome.next.state === 'adding_members') return operation;
    return updateOperation(
      operation.id,
      { status: outcome.next.state, lastErrorCategory: outcome.next.state === 'failed' ? 'membership-failed' : null },
      'adding_members',
    );
  }

  async function execute(operationId: string): Promise<void> {
    const adapter = deps.adapter();
    if (!adapter) return;
    let [operation] = await database.select().from(productProvisioningOperations).where(eq(productProvisioningOperations.id, operationId));
    if (operation?.status === 'creating_project') operation = (await createProject(adapter, operation)) ?? operation;
    if (operation?.status === 'adding_members') operation = (await addMembers(adapter, operation)) ?? operation;
    if (operation?.status === 'complete') {
      const [request] = await database.select().from(productRequests).where(eq(productRequests.id, operation.requestId));
      if (request) {
        const event = { requestId: request.id, title: request.title, event: 'provisioning-complete' as const, key: operation.id };
        await deps.notifier.notifyRequester({ ...event, requesterOid: request.requesterOid });
        await deps.notifier.notifyPlatformAdmins(event);
      }
    }
  }

  function scheduleExecute(operationId: string) {
    deps.schedule(() => execute(operationId).catch((error) => {
      console.warn(`[productRequest] provisioning ${operationId} stopped: ${error instanceof Error ? error.message : String(error)}`);
    }));
  }

  return {
    execute,

    /** Shown to a Platform Admin before confirming: organization, name, visibility, members (ADO-02). */
    async preview(requestId: string) {
      if (!UUID.test(requestId)) return { ok: false as const, reason: 'not-found' as const };
      const state = await loadState(requestId);
      if (!state) return { ok: false as const, reason: 'not-found' as const };
      const eligibility = eligibilityOf(state, state.request.activeProposalVersionId ?? '');
      if (!eligibility.ok) return { ok: false as const, reason: eligibility.reason };
      const adapter = deps.adapter();
      if (!adapter) return { ok: false as const, reason: 'not-configured' as const, message: deps.disabledReason() };
      const projectName = suggestAdoProjectName(state.request.title);
      const members = await resolveMembers(adapter, await candidatesFor(state.request.requesterOid, state.request.requesterName));
      return {
        ok: true as const,
        proposalVersionId: state.request.activeProposalVersionId,
        organization: adapter.organization,
        projectName,
        visibility: 'private' as const,
        members,
      };
    },

    /** Claim the one operation for the accepted version and start it. */
    async start(input: { requestId: string; actor: string; proposalVersionId: string; projectName: string }) {
      if (!UUID.test(input.requestId) || !UUID.test(input.proposalVersionId)) return { ok: false as const, reason: 'not-found' as const };
      const nameError = adoProjectNameError(input.projectName);
      if (nameError) return { ok: false as const, reason: 'invalid-name' as const, message: nameError };
      const state = await loadState(input.requestId);
      if (!state) return { ok: false as const, reason: 'not-found' as const };
      const eligibility = eligibilityOf(state, input.proposalVersionId);
      if (!eligibility.ok) {
        return eligibility.reason === 'already-started' && state.operation
          ? { ok: true as const, operationId: state.operation.id, duplicate: true }
          : { ok: false as const, reason: eligibility.reason };
      }
      const adapter = deps.adapter();
      if (!adapter) return { ok: false as const, reason: 'not-configured' as const, message: deps.disabledReason() };

      const members = await resolveMembers(adapter, await candidatesFor(state.request.requesterOid, state.request.requesterName));
      const unresolved = members.filter((m) => m.status === 'unresolved');
      if (unresolved.length > 0) {
        return { ok: false as const, reason: 'unresolved-members' as const, names: unresolved.map((m) => m.email ?? m.displayName) };
      }
      const membership: MembershipEntry[] = members.map((m) => {
        const r = m as Extract<ResolvedMember, { status: 'resolved' }>;
        return { email: r.email, displayName: r.displayName, descriptor: r.descriptor, roles: r.roles, state: 'pending' };
      });

      let claimed;
      try {
        claimed = await database.transaction(async (tx) => {
          const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, input.requestId)).for('update');
          if (!request) return { ok: false as const, reason: 'not-found' as const };
          const [existing] = await tx
            .select({ id: productProvisioningOperations.id })
            .from(productProvisioningOperations)
            .where(eq(productProvisioningOperations.requestId, input.requestId))
            .limit(1);
          const [accept] = await tx
            .select({ id: productProposalDecisions.id })
            .from(productProposalDecisions)
            .where(and(eq(productProposalDecisions.proposalVersionId, input.proposalVersionId), eq(productProposalDecisions.decision, 'accepted')));
          const recheck = canStartProvisioning({
            status: request.status as ProductRequestStatus,
            projectDecision: state.projectDecision as ProjectDecision,
            acceptedVersionId: input.proposalVersionId,
            activeVersionId: request.activeProposalVersionId,
            hasAcceptDecisionForVersion: Boolean(accept),
            existingOperation: Boolean(existing),
          });
          if (!recheck.ok) {
            return recheck.reason === 'already-started' && existing
              ? { ok: true as const, operationId: existing.id, duplicate: true }
              : { ok: false as const, reason: recheck.reason };
          }
          const [operation] = await tx
            .insert(productProvisioningOperations)
            .values({
              requestId: input.requestId,
              proposalVersionId: input.proposalVersionId,
              status: recheck.next.state,
              projectName: input.projectName,
              adoOrganization: adapter.organization,
              membership: membership as unknown as Array<Record<string, unknown>>,
              createdBy: input.actor,
            })
            .returning({ id: productProvisioningOperations.id });
          return { ok: true as const, operationId: operation.id, duplicate: false };
        });
      } catch (error) {
        if ((error as { code?: string } | null)?.code !== '23505') throw error;
        const [existing] = await database
          .select({ id: productProvisioningOperations.id })
          .from(productProvisioningOperations)
          .where(eq(productProvisioningOperations.proposalVersionId, input.proposalVersionId));
        return { ok: true as const, operationId: existing?.id ?? '', duplicate: true };
      }
      if (claimed.ok && !claimed.duplicate) scheduleExecute(claimed.operationId);
      return claimed;
    },

    /** Retry a failed operation. Confirmed members are never added again (ADO-03). */
    async retry(input: { requestId: string; projectName?: string }) {
      if (!UUID.test(input.requestId)) return { ok: false as const, reason: 'not-found' as const };
      const nameError = input.projectName !== undefined ? adoProjectNameError(input.projectName) : null;
      if (nameError) return { ok: false as const, reason: 'invalid-name' as const, message: nameError };
      const [operation] = await database
        .select()
        .from(productProvisioningOperations)
        .where(eq(productProvisioningOperations.requestId, input.requestId))
        .orderBy(desc(productProvisioningOperations.createdAt))
        .limit(1);
      if (!operation) return { ok: false as const, reason: 'not-found' as const };
      if (!deps.adapter()) return { ok: false as const, reason: 'not-configured' as const, message: deps.disabledReason() };
      // An operation left in flight by a restart resumes from its row. Each step is safe to repeat:
      // creation checks the project marker first, and membership adds are idempotent.
      if (operation.status === 'creating_project' || operation.status === 'adding_members') {
        if (Date.now() - new Date(operation.updatedAt).getTime() < STALE_IN_FLIGHT_MS) {
          return { ok: false as const, reason: 'invalid-status' as const };
        }
        scheduleExecute(operation.id);
        return { ok: true as const, operationId: operation.id, mode: 'resume' as const };
      }
      const step = retryProvisioning({ state: operation.status as ProvisioningState, adoProjectId: operation.adoProjectId });
      if (!step.ok) return step;
      const membership = (operation.membership as unknown as MembershipEntry[]).map((m) =>
        (m.state === 'failed' ? { ...m, state: 'pending' as const, error: undefined } : m));
      const rename = step.next.mode === 'create' && input.projectName !== undefined ? { projectName: input.projectName } : {};
      const updated = await updateOperation(operation.id, {
        ...rename,
        status: step.next.state,
        adoOperationId: step.next.mode === 'create' ? null : operation.adoOperationId,
        lastErrorCategory: null,
        membership: membership as unknown as Array<Record<string, unknown>>,
      }, 'failed');
      if (!updated) return { ok: false as const, reason: 'invalid-status' as const };
      scheduleExecute(operation.id);
      return { ok: true as const, operationId: operation.id, mode: step.next.mode };
    },

    /** Resolve an unknown creation result from the ADO operation id or the project marker. */
    async reconcile(input: { requestId: string }) {
      if (!UUID.test(input.requestId)) return { ok: false as const, reason: 'not-found' as const };
      const [operation] = await database
        .select()
        .from(productProvisioningOperations)
        .where(eq(productProvisioningOperations.requestId, input.requestId))
        .orderBy(desc(productProvisioningOperations.createdAt))
        .limit(1);
      if (!operation) return { ok: false as const, reason: 'not-found' as const };
      if (operation.status !== 'creation_unknown') return { ok: false as const, reason: 'invalid-status' as const };
      const adapter = deps.adapter();
      if (!adapter) return { ok: false as const, reason: 'not-configured' as const, message: deps.disabledReason() };

      let owned;
      try {
        if (operation.adoOperationId) {
          const status = await adapter.getOperationStatus(operation.adoOperationId);
          if (status === 'in-progress') return { ok: true as const, state: 'creation_unknown' as const, stillInProgress: true };
          if (status === 'failed') {
            const next = reconcileCreation({ found: false }).next;
            await updateOperation(operation.id, { status: next.state, adoOperationId: null, lastErrorCategory: 'create-failed' }, 'creation_unknown');
            return { ok: true as const, state: next.state };
          }
        }
        owned = await confirmOwnedProject(adapter, operation);
      } catch (error) {
        await updateOperation(operation.id, { lastErrorCategory: errorCategory(error) }, 'creation_unknown');
        return { ok: false as const, reason: 'ado-unavailable' as const };
      }
      if (owned.found && !owned.owned) {
        await updateOperation(operation.id, { status: 'failed', adoOperationId: null, lastErrorCategory: 'name-collision' }, 'creation_unknown');
        return { ok: true as const, state: 'failed' as const };
      }
      const next = reconcileCreation(owned.found ? { found: true, adoProjectId: owned.project.id } : { found: false }).next;
      if (next.state === 'adding_members' && owned.found) {
        await updateOperation(operation.id, {
          status: next.state,
          adoProjectId: owned.project.id,
          adoProjectUrl: owned.project.url,
          lastErrorCategory: null,
        }, 'creation_unknown');
        scheduleExecute(operation.id);
      } else {
        await updateOperation(operation.id, { status: next.state, adoOperationId: null, lastErrorCategory: 'create-failed' }, 'creation_unknown');
      }
      return { ok: true as const, state: next.state };
    },

    async status(requestId: string) {
      if (!UUID.test(requestId)) return null;
      const [operation] = await database
        .select()
        .from(productProvisioningOperations)
        .where(eq(productProvisioningOperations.requestId, requestId))
        .orderBy(desc(productProvisioningOperations.createdAt))
        .limit(1);
      return operation ?? null;
    },

    /** Operations still in flight, for resuming after a restart. */
    async inFlightOperationIds(): Promise<string[]> {
      const rows = await database
        .select({ id: productProvisioningOperations.id })
        .from(productProvisioningOperations)
        .where(inArray(productProvisioningOperations.status, ['creating_project', 'adding_members']));
      return rows.map((r) => r.id);
    },
  };
}

export type ProvisioningService = ReturnType<typeof createProvisioningService>;

/** In E2E_MODE the in-memory adapter replaces Azure DevOps; no live call is made. */
export const e2eAdoAdapter = createFakeAdoOrgAdapter();

function defaultAdapter(): AdoOrgAdapter | null {
  if (process.env.E2E_MODE === 'true') return e2eAdoAdapter;
  const resolved = resolveAdoProvisioningConfig();
  return resolved.enabled ? createHttpAdoOrgAdapter(resolved.config) : null;
}

export const provisioningService = createProvisioningService(defaultDb, {
  adapter: defaultAdapter,
  disabledReason: () => {
    const resolved = resolveAdoProvisioningConfig();
    return resolved.enabled ? '' : resolved.reason;
  },
  notifier: productRequestNotifier,
  schedule: (work) => {
    setImmediate(() => {
      void work();
    });
  },
  pollIntervalMs: 2000,
  maxPolls: 30,
});
