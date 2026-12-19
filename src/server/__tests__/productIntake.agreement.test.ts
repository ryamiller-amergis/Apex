/**
 * Request a Product (V1) — agreement transition table (plan Task 11, UT-03).
 * One table of scenarios across send, accept, change request, decline, and AI draft updates.
 * Each row names the spec rule it proves. The database races are in tests/integration/productIntake.race.test.ts.
 */
import { PgDialect } from 'drizzle-orm/pg-core';
import {
  productProposalDecisions, productProposalDrafts, productProposalVersions, productRequestEvaluationRuns, productRequests,
} from '../db/schema';
import { createAgreementService } from '../services/productRequest/agreementService';
import type { ProductRequestsDb } from '../services/productRequest/intakeService';
import {
  acceptVersion,
  declineRequest,
  requestChanges,
  sendVersion,
} from '../services/productRequest/transitions';
import { decideDraftUpdate } from '../services/productRequest/proposalDraft';
import { validateProposal } from '../../shared/utils/productRequestProposal';
import { EVALUATION_FIXTURES } from '../services/productRequest/evaluationFixtures';

jest.mock('../db/drizzle', () => ({ db: {} }));
jest.mock('../services/productRequest/notifications', () => ({ productRequestNotifier: {} }));

type Scenario = { name: string; run: () => unknown; expected: unknown };

const scenarios: Scenario[] = [
  {
    name: 'AGR-01 send a first version from submitted',
    run: () => sendVersion({ status: 'submitted', provisioningStarted: false }),
    expected: { ok: true, next: { status: 'awaiting_requester_review' } },
  },
  {
    name: 'AGR-01 send a new version after a change request',
    run: () => sendVersion({ status: 'changes_requested', provisioningStarted: false }),
    expected: { ok: true, next: { status: 'awaiting_requester_review' } },
  },
  {
    name: 'AGR-04 replace an accepted version before provisioning',
    run: () => sendVersion({ status: 'accepted', provisioningStarted: false }),
    expected: { ok: true, next: { status: 'awaiting_requester_review' } },
  },
  {
    name: 'AGR-04 refuse to replace an accepted version after provisioning started',
    run: () => sendVersion({ status: 'accepted', provisioningStarted: true }),
    expected: { ok: false, reason: 'provisioning-started' },
  },
  {
    name: 'AGR-01 refuse to send on a declined request',
    run: () => sendVersion({ status: 'declined', provisioningStarted: false }),
    expected: { ok: false, reason: 'invalid-status' },
  },
  {
    name: 'AGR-03 accept the active sent version',
    run: () => acceptVersion({ status: 'awaiting_requester_review', versionId: 'v2', activeVersionId: 'v2', acceptedVersionIds: [] }),
    expected: { ok: true, next: { status: 'accepted' }, duplicate: false },
  },
  {
    name: 'AGR-03 refuse a stale version',
    run: () => acceptVersion({ status: 'awaiting_requester_review', versionId: 'v1', activeVersionId: 'v2', acceptedVersionIds: [] }),
    expected: { ok: false, reason: 'stale-version' },
  },
  {
    name: 'AGR-03 refuse an unsent version',
    run: () => acceptVersion({ status: 'submitted', versionId: 'v1', activeVersionId: null, acceptedVersionIds: [] }),
    expected: { ok: false, reason: 'stale-version' },
  },
  {
    name: 'AGR-03 return the recorded result for a duplicate accept',
    run: () => acceptVersion({ status: 'accepted', versionId: 'v2', activeVersionId: 'v2', acceptedVersionIds: ['v2'] }),
    expected: { ok: true, next: { status: 'accepted' }, duplicate: true },
  },
  {
    name: 'AGR-03 refuse acceptance after the request changed state',
    run: () => acceptVersion({ status: 'changes_requested', versionId: 'v2', activeVersionId: 'v2', acceptedVersionIds: [] }),
    expected: { ok: false, reason: 'invalid-status' },
  },
  {
    name: 'AGR-03 refuse a change request without a comment',
    run: () => requestChanges({ status: 'awaiting_requester_review', versionId: 'v2', activeVersionId: 'v2', comment: '   ' }),
    expected: { ok: false, reason: 'comment-required' },
  },
  {
    name: 'AGR-03 refuse a change request on a stale version',
    run: () => requestChanges({ status: 'awaiting_requester_review', versionId: 'v1', activeVersionId: 'v2', comment: 'Shorter' }),
    expected: { ok: false, reason: 'stale-version' },
  },
  {
    name: 'AGR-02 refuse a decline without a reason',
    run: () => declineRequest({ status: 'submitted', reason: '' }),
    expected: { ok: false, reason: 'reason-required' },
  },
  {
    name: 'AGR-02 refuse a decline after acceptance',
    run: () => declineRequest({ status: 'accepted', reason: 'Out of scope' }),
    expected: { ok: false, reason: 'invalid-status' },
  },
  {
    name: 'REV-02 refuse a stale AI result from an older attempt',
    run: () => decideDraftUpdate({ runAttemptNumber: 1, latestAttemptNumber: 2, requestStatus: 'submitted', existingDraft: null }),
    expected: { apply: false, reason: 'stale-result' },
  },
  {
    name: 'REV-02 keep an admin-edited draft when an AI result arrives',
    run: () =>
      decideDraftUpdate({ runAttemptNumber: 2, latestAttemptNumber: 2, requestStatus: 'submitted', existingDraft: { sourceEvaluationRunId: null } }),
    expected: { apply: false, reason: 'manual-draft' },
  },
  {
    name: 'REV-02 apply the latest AI result to an AI draft',
    run: () =>
      decideDraftUpdate({ runAttemptNumber: 2, latestAttemptNumber: 2, requestStatus: 'submitted', existingDraft: { sourceEvaluationRunId: 'run-1' } }),
    expected: { apply: true },
  },
  {
    name: 'REV-02 refuse an AI result after the request moved on',
    run: () => decideDraftUpdate({ runAttemptNumber: 1, latestAttemptNumber: 1, requestStatus: 'awaiting_requester_review', existingDraft: null }),
    expected: { apply: false, reason: 'stale-result' },
  },
];

describe('agreement transition table (UT-03)', () => {
  it.each(scenarios.map((s) => [s.name, s] as const))('%s', (_name, scenario) => {
    expect(scenario.run()).toEqual(scenario.expected);
  });
});

describe('requester proposal decisions', () => {
  const input = {
    requestId: '00000000-0000-0000-0000-000000000001',
    requesterOid: 'owner',
    proposalVersionId: '00000000-0000-0000-0000-000000000002',
  };
  const awaiting = { status: 'awaiting_requester_review', activeProposalVersionId: input.proposalVersionId, title: 'Tool' };

  function setup(row: typeof awaiting | null) {
    const lock = jest.fn().mockResolvedValue(row ? [row] : []);
    const where = jest.fn().mockReturnValue({ for: lock });
    const values = jest.fn().mockReturnValue({ returning: async () => [{ id: 'd1' }] });
    const set = jest.fn().mockReturnValue({ where: jest.fn() });
    const tx = {
      select: () => ({ from: () => ({ where }) }),
      insert: jest.fn().mockReturnValue({ values }),
      update: jest.fn().mockReturnValue({ set }),
    };
    const commit = jest.fn();
    const database = {
      async transaction(run: (transaction: typeof tx) => Promise<unknown>) {
        const result = await run(tx);
        commit();
        return result;
      },
    };
    const notifier = { notifyRequester: jest.fn(), notifyPlatformAdmins: jest.fn() };
    const service = createAgreementService(database as unknown as ProductRequestsDb, notifier);
    return { service, tx, where, lock, values, set, commit, notifier };
  }

  it.each([undefined, '   ', '  Priorities changed.  '])('locks the owner row and commits before notifying admins (comment: %s)', async (comment) => {
    const { service, tx, where, lock, values, set, commit, notifier } = setup(awaiting);
    expect(await service.declineProposal({ ...input, comment })).toEqual({ ok: true, decisionId: 'd1' });
    const predicate = new PgDialect().sqlToQuery(where.mock.calls[0][0]);
    expect(predicate.sql).toContain('"requester_oid"');
    expect(predicate.params).toEqual([input.requestId, input.requesterOid]);
    expect(lock).toHaveBeenCalledWith('update');
    expect(tx.insert).toHaveBeenCalledTimes(1);
    expect(tx.insert).toHaveBeenCalledWith(productProposalDecisions);
    expect(values).toHaveBeenCalledWith({
      requestId: input.requestId, proposalVersionId: input.proposalVersionId,
      decision: 'declined', decidedBy: 'owner', comment: comment?.trim() || null,
    });
    expect(tx.update).toHaveBeenCalledWith(productRequests);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: 'declined' }));
    expect(notifier.notifyRequester).not.toHaveBeenCalled();
    expect(notifier.notifyPlatformAdmins).toHaveBeenCalledTimes(1);
    expect(notifier.notifyPlatformAdmins).toHaveBeenCalledWith({
      requestId: input.requestId, title: 'Tool', event: 'proposal-declined', key: 'd1',
    });
    expect(commit.mock.invocationCallOrder[0]).toBeLessThan(notifier.notifyPlatformAdmins.mock.invocationCallOrder[0]);
  });

  it.each([
    { row: null, reason: 'not-found' },
    { row: { ...awaiting, activeProposalVersionId: 'newer' }, reason: 'stale-version' },
    { row: { ...awaiting, status: 'accepted' }, reason: 'invalid-status' },
    { row: { ...awaiting, status: 'declined' }, reason: 'invalid-status' },
  ])('writes nothing and sends no decline notification on $reason', async ({ row, reason }) => {
    const { service, tx, notifier } = setup(row);
    expect(await service.declineProposal(input)).toEqual({ ok: false, reason });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(notifier.notifyPlatformAdmins).not.toHaveBeenCalled();
    expect(notifier.notifyRequester).not.toHaveBeenCalled();
  });

  it('still requires a comment for changes and records the distinct decision', async () => {
    const { service, values, notifier } = setup(awaiting);
    expect(await service.requestChanges({ ...input, comment: '  ' })).toEqual({ ok: false, reason: 'comment-required' });
    expect(values).not.toHaveBeenCalled();
    expect(await service.requestChanges({ ...input, comment: '  Shorter  ' })).toEqual({ ok: true, decisionId: 'd1' });
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ decision: 'changes_requested', comment: 'Shorter' }));
    expect(notifier.notifyPlatformAdmins).toHaveBeenCalledWith(expect.objectContaining({ event: 'changes-requested' }));
  });
});

describe('send validation (AGR-01)', () => {
  const preview = {
    requestId: '00000000-0000-0000-0000-000000000001', actor: 'admin', evaluationId: 'current',
    draftRevision: 0, content: { ...EVALUATION_FIXTURES.build.proposal!, outcome: 'Reviewed pilot', chat: 'private' },
  };

  function setup(revision: number, status = 'draft_ready') {
    const rows = new Map<unknown, unknown[]>([
      [productRequests, [{ status: 'submitted', title: 'Tool', requesterOid: 'owner' }]],
      [productRequestEvaluationRuns, [{ id: 'current', status }]],
      [productProposalDrafts, revision ? [{ revision }] : []],
    ]);
    const values = jest.fn(() => ({
      onConflictDoNothing: () => ({ returning: async () => [{ revision: 1 }] }),
      returning: async () => [{ id: 'sent', versionNumber: 1 }],
    }));
    const set = jest.fn(() => ({ where: jest.fn() }));
    const tx = {
      select: () => ({ from: (table: unknown) => ({ where: () => {
        const data = rows.get(table) ?? [];
        return { for: () => data, limit: () => data, orderBy: () => ({ limit: () => data }) };
      } }) }),
      insert: jest.fn(() => ({ values })),
      update: jest.fn(() => ({ set })),
    };
    const database = { transaction: (work: (t: typeof tx) => Promise<unknown>) => work(tx) };
    const notifier = { notifyRequester: jest.fn(), notifyPlatformAdmins: jest.fn() };
    return { tx, values, set, notifier, service: createAgreementService(database as unknown as ProductRequestsDb, notifier) };
  }

  it('saves and sends only the confirmed requester fields from a preliminary review', async () => {
    const { service, tx, values, set, notifier } = setup(0);
    await expect(service.sendVersion(preview)).resolves.toMatchObject({ ok: true, versionNumber: 1 });
    expect(tx.insert).toHaveBeenNthCalledWith(1, productProposalDrafts);
    expect(tx.insert).toHaveBeenNthCalledWith(2, productProposalVersions);
    const content = { ...EVALUATION_FIXTURES.build.proposal!, outcome: 'Reviewed pilot' };
    expect(values).toHaveBeenNthCalledWith(1, expect.objectContaining({ content, revision: 1 }));
    expect(values).toHaveBeenNthCalledWith(2, expect.objectContaining({ content, sentBy: 'admin' }));
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: 'awaiting_requester_review' }));
    expect(notifier.notifyRequester).toHaveBeenCalledTimes(1);
  });

  it('replaces the working draft with the exact reviewed scenario on confirmation', async () => {
    const { service, set, values } = setup(3);
    await expect(service.sendVersion({ ...preview, draftRevision: 3 })).resolves.toMatchObject({ ok: true });
    const content = { ...EVALUATION_FIXTURES.build.proposal!, outcome: 'Reviewed pilot' };
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ content, revision: 4 }));
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ content, versionNumber: 1 }));
  });

  it.each([
    { revision: 1, evaluationId: 'current', status: 'draft_ready', reason: 'stale-revision' },
    { revision: 0, evaluationId: 'old', status: 'draft_ready', reason: 'stale-assessment' },
    { revision: 0, evaluationId: 'current', status: 'running', reason: 'stale-assessment' },
  ])('rejects a preview with $reason ($status) before writing or notifying', async ({ revision, evaluationId, status, reason }) => {
    const { service, tx, notifier } = setup(revision, status);
    await expect(service.sendVersion({ ...preview, evaluationId })).resolves.toEqual({ ok: false, reason });
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(notifier.notifyRequester).not.toHaveBeenCalled();
  });

  it('accepts every send-ready fixture', () => {
    for (const name of ['build', 'no-new-project', 'decline'] as const) {
      const proposal = EVALUATION_FIXTURES[name].proposal;
      expect(proposal).not.toBeNull();
      expect(validateProposal(proposal, 'send')).toEqual({ ok: true, value: proposal });
    }
  });

  it('refuses to send a draft with an empty outcome', () => {
    const proposal = { ...EVALUATION_FIXTURES.build.proposal!, outcome: '' };
    expect(validateProposal(proposal, 'send').ok).toBe(false);
    expect(validateProposal(proposal, 'draft').ok).toBe(true);
  });
});
