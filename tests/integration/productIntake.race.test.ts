/**
 * Request a Product (V1) — races and persistence on a real database (plan Task 11, IT-01).
 * Covers INT-04 duplicate submit, AGR-04 immutable sent versions and supersede rules,
 * REC-02 persistence after service reinitialization, and racing send, accept and provision.
 * The losing command of a race emits no notification and no ADO call.
 */
import pg from 'pg';
import { suggestionFixture, EVALUATION_FIXTURES } from '../../src/server/services/productRequest/evaluationFixtures';
import {
  ADMIN,
  OWNER,
  buildServices,
  closeFlowDatabase,
  openFlowDatabase,
  withAcceptedVersion,
  withDraft,
  withSentVersion,
  type FlowContext,
  type FlowServices,
} from './support/product-request-flow';

const MIGRATE_TIMEOUT = 600_000;

let context: FlowContext;
let services: FlowServices;

beforeAll(async () => {
  context = await openFlowDatabase('race');
  services = buildServices(context.pool);
}, MIGRATE_TIMEOUT);

afterAll(async () => {
  await closeFlowDatabase(context);
}, MIGRATE_TIMEOUT);

beforeEach(() => {
  services.notifier.events.length = 0;
  services.ado.reset();
});

async function count(table: string, requestId: string): Promise<number> {
  const { rows } = await context.pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE request_id = $1`, [requestId]);
  return rows[0].n;
}

async function statusOf(requestId: string) {
  const { rows } = await context.pool.query(`SELECT status, active_proposal_version_id FROM product_requests WHERE id = $1`, [requestId]);
  return rows[0];
}

describe('submit (INT-04)', () => {
  it('records one submission when the same submit races', async () => {
    const draft = await services.intake.createDraft({ requesterOid: OWNER, requesterName: 'Dana Ruiz' });
    await services.intake.saveDraft({
      id: draft.id,
      requesterOid: OWNER,
      answers: { title: 'T', department: 'D', request: 'R', problem: 'P', audience: 'internal', dataSensitivity: 'none', existingSolution: 'None' },
    });
    const results = await Promise.all(
      Array.from({ length: 4 }, () => services.intake.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'race-key-1' })),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
  });
});

describe('sent versions (AGR-04)', () => {
  it('cannot be changed after sending', async () => {
    const { versionId } = await withSentVersion(services);
    await expect(
      context.pool.query(`UPDATE product_proposal_versions SET content = '{}'::jsonb WHERE id = $1`, [versionId]),
    ).rejects.toThrow(/immutable/);
  });

  it('keeps every sent version when a new one replaces it', async () => {
    const { requestId, versionId } = await withSentVersion(services);
    const saved = await services.review.saveDraft({
      requestId,
      actor: ADMIN,
      baseRevision: 1,
      content: { ...EVALUATION_FIXTURES.build.proposal, outcome: 'A shorter outcome.' },
    });
    expect(saved).toEqual({ ok: true, revision: 2 });
    const second = await services.agreement.sendVersion({ requestId, actor: ADMIN, draftRevision: 2 });
    expect(second).toMatchObject({ ok: true, versionNumber: 2 });

    const view = await services.agreement.requesterView({ requestId, requesterOid: OWNER });
    expect(view?.versions.map((v) => v.versionNumber)).toEqual([2, 1]);
    expect(view?.versions[1].id).toBe(versionId);
    expect(await services.agreement.accept({ requestId, requesterOid: OWNER, proposalVersionId: versionId })).toEqual({
      ok: false,
      reason: 'stale-version',
    });
  });

  it('refuses to send a revision other than the one the admin saw', async () => {
    const requestId = await withDraft(services);
    expect(await services.agreement.sendVersion({ requestId, actor: ADMIN, draftRevision: 3 })).toEqual({ ok: false, reason: 'stale-revision' });
    expect(await count('product_proposal_versions', requestId)).toBe(0);
  });
});

describe('stale AI edits (REV-02, UT-03)', () => {
  it('refuses a manual save from an older revision', async () => {
    const requestId = await withDraft(services);
    const content = EVALUATION_FIXTURES.build.proposal;
    expect(await services.review.saveDraft({ requestId, actor: ADMIN, baseRevision: 1, content })).toEqual({ ok: true, revision: 2 });
    expect(await services.review.saveDraft({ requestId, actor: ADMIN, baseRevision: 1, content })).toEqual({
      ok: false,
      reason: 'stale-revision',
      currentRevision: 2,
    });
  });

  it('marks an AI suggestion stale when the draft changed after it was asked for', async () => {
    const requestId = await withDraft(services);
    const suggestion = await services.runs.startSuggestion({ requestId, requestedBy: ADMIN, instruction: 'Add a weekly report.' });
    if (!suggestion.ok) throw new Error('suggestion did not start');
    await services.runs.recordResult({ runId: suggestion.suggestionId, raw: suggestionFixture(EVALUATION_FIXTURES.build.proposal) });
    await services.review.saveDraft({ requestId, actor: ADMIN, baseRevision: 1, content: EVALUATION_FIXTURES.build.proposal });

    const applied = await services.review.applySuggestion({ requestId, suggestionId: suggestion.suggestionId, actor: ADMIN });
    expect(applied).toEqual({ ok: false, reason: 'stale-revision', currentRevision: 2 });
    const { rows } = await context.pool.query(`SELECT status FROM product_proposal_suggestions WHERE id = $1`, [suggestion.suggestionId]);
    expect(rows[0].status).toBe('stale');
  });

  it('applies a current suggestion as a new manual revision', async () => {
    const requestId = await withDraft(services);
    const suggestion = await services.runs.startSuggestion({ requestId, requestedBy: ADMIN, instruction: 'Add a weekly report.' });
    if (!suggestion.ok) throw new Error('suggestion did not start');
    await services.runs.recordResult({ runId: suggestion.suggestionId, raw: suggestionFixture(EVALUATION_FIXTURES.build.proposal) });
    expect(await services.review.applySuggestion({ requestId, suggestionId: suggestion.suggestionId, actor: ADMIN })).toEqual({
      ok: true,
      revision: 2,
    });
    const view = await services.review.getForAdmin(requestId);
    expect(view?.draft).toMatchObject({ revision: 2, fromAi: false });
    expect((view?.draft?.content as { outcome: string }).outcome).toContain('weekly summary report');
  });
});

describe('races (IT-01)', () => {
  it('records one acceptance and one notification when accepts race', async () => {
    const { requestId, versionId } = await withSentVersion(services);
    services.notifier.events.length = 0;
    const results = await Promise.all(
      Array.from({ length: 5 }, () => services.agreement.accept({ requestId, requesterOid: OWNER, proposalVersionId: versionId })),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
    expect(await count('product_proposal_decisions', requestId)).toBe(1);
    expect(services.notifier.events.filter((e) => e.event === 'accepted')).toHaveLength(1);
  });

  it('leaves a consistent state when send and accept race', async () => {
    const { requestId, versionId } = await withSentVersion(services);
    await services.review.saveDraft({ requestId, actor: ADMIN, baseRevision: 1, content: EVALUATION_FIXTURES.build.proposal });
    services.notifier.events.length = 0;
    const [sent, accepted] = await Promise.all([
      services.agreement.sendVersion({ requestId, actor: ADMIN, draftRevision: 2 }),
      services.agreement.accept({ requestId, requesterOid: OWNER, proposalVersionId: versionId }),
    ]);
    expect(sent.ok).toBe(true);
    const state = await statusOf(requestId);
    expect(state.status).toBe('awaiting_requester_review');
    expect(state.active_proposal_version_id).toBe(sent.ok ? sent.versionId : null);
    const acceptEvents = services.notifier.events.filter((e) => e.event === 'accepted');
    expect(acceptEvents).toHaveLength(accepted.ok ? 1 : 0);
    if (!accepted.ok) expect(accepted.reason).toBe('stale-version');
  });

  it('lets exactly one of send and provision win, and the loser makes no ADO call', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    await services.review.saveDraft({ requestId, actor: ADMIN, baseRevision: 1, content: EVALUATION_FIXTURES.build.proposal });
    const [sent, provisioned] = await Promise.all([
      services.agreement.sendVersion({ requestId, actor: ADMIN, draftRevision: 2 }),
      services.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: 'Vendor intake race' }),
    ]);
    await services.settle();
    expect([sent.ok, provisioned.ok].filter(Boolean)).toHaveLength(1);
    if (sent.ok) {
      expect(provisioned).toMatchObject({ ok: false });
      expect(services.ado.controls.calls.create).toBe(0);
      expect(await count('product_provisioning_operations', requestId)).toBe(0);
    } else {
      expect(sent.reason).toBe('provisioning-started');
      expect(services.ado.controls.calls.create).toBe(1);
      expect(services.notifier.events.filter((e) => e.event === 'version-sent' && e.key !== versionId)).toHaveLength(0);
    }
  });
});

describe('persistence (REC-02)', () => {
  it('reads the same state through freshly built services', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    const pool = new pg.Pool({ connectionString: context.scratch.connectionString, max: 2 });
    try {
      const fresh = buildServices(pool);
      const view = await fresh.agreement.requesterView({ requestId, requesterOid: OWNER });
      expect(view).toMatchObject({ activeProposalVersionId: versionId });
      expect(view?.decisions).toEqual([expect.objectContaining({ proposalVersionId: versionId, decision: 'accepted' })]);
      const admin = await fresh.review.getForAdmin(requestId);
      expect(admin).toMatchObject({ status: 'accepted', activeProposalVersionId: versionId });
      expect(admin?.evaluationRuns).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });

  it('resumes a provisioning run that a restart left in flight', async () => {
    const { requestId, versionId } = await withAcceptedVersion(services);
    const interrupted = buildServices(context.pool, { dropScheduledWork: true });
    const started = await interrupted.provisioning.start({ requestId, actor: ADMIN, proposalVersionId: versionId, projectName: 'Vendor intake resume' });
    expect(started).toMatchObject({ ok: true, duplicate: false });
    await context.pool.query(
      `UPDATE product_provisioning_operations SET updated_at = now() - interval '10 minutes' WHERE request_id = $1`,
      [requestId],
    );

    const pool = new pg.Pool({ connectionString: context.scratch.connectionString, max: 2 });
    try {
      const fresh = buildServices(pool);
      expect(await fresh.provisioning.retry({ requestId })).toMatchObject({ ok: true, mode: 'resume' });
      await fresh.settle();
      const view = await fresh.review.getForAdmin(requestId);
      expect(view?.provisioning).toMatchObject({ status: 'complete' });
      expect(fresh.ado.controls.calls.create).toBe(1);
    } finally {
      await pool.end();
    }
  });
});

describe('requester view (REV-03)', () => {
  it('never shows drafts, AI runs, or suggestions', async () => {
    const requestId = await withDraft(services);
    const view = await services.agreement.requesterView({ requestId, requesterOid: OWNER });
    expect(view).toEqual({ activeProposalVersionId: null, versions: [], decisions: [], messages: [], project: null });
  });

  it('returns nothing to another user', async () => {
    const requestId = await withDraft(services);
    expect(await services.agreement.requesterView({ requestId, requesterOid: 'flow-other' })).toBeNull();
    expect(await services.agreement.accept({ requestId, requesterOid: 'flow-other', proposalVersionId: requestId })).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });
});
