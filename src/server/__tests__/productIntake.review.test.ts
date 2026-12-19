/**
 * Request a Product (V1) — Platform Admin routes (plan Tasks 10, 11, 14).
 * Covers REC-01 (403 before any read, write, AI call, or ADO call), REV-01 stale draft revision,
 * REV-04 suggestion preview conflicts, AGR-01 send with the revision the admin saw, and PRV error mapping.
 * Services are mocked. Database behaviour is covered by tests/integration/productIntake.*.test.ts.
 */
import express from 'express';
import request from 'supertest';
import adminRouter from '../routes/productRequestsAdmin';

jest.mock('../utils/requestUser', () => ({ getUserId: jest.fn(() => 'admin-1') }));
jest.mock('../utils/superAdmin', () => ({ isSuperAdminRequest: jest.fn(() => true) }));
jest.mock('../services/productRequest/reviewService', () => ({
  reviewService: {
    listQueue: jest.fn(),
    getForAdmin: jest.fn(),
    getAttachmentForAdmin: jest.fn(),
    saveDraft: jest.fn(),
    applySuggestion: jest.fn(),
    discardSuggestion: jest.fn(),
    askClarification: jest.fn(),
  },
}));
jest.mock('../services/productRequest/agreementService', () => ({
  agreementService: { sendVersion: jest.fn(), declineRequest: jest.fn() },
}));
jest.mock('../services/productRequest/evaluationRuns', () => ({
  evaluationRunService: { start: jest.fn(), startSuggestion: jest.fn() },
}));
jest.mock('../services/productRequest/provisioningService', () => ({
  provisioningService: { preview: jest.fn(), start: jest.fn(), retry: jest.fn(), reconcile: jest.fn() },
}));

type MockGroup = Record<string, jest.Mock>;
const { isSuperAdminRequest } = jest.requireMock('../utils/superAdmin') as { isSuperAdminRequest: jest.Mock };
const review = jest.requireMock('../services/productRequest/reviewService').reviewService as MockGroup;
const agreement = jest.requireMock('../services/productRequest/agreementService').agreementService as MockGroup;
const runs = jest.requireMock('../services/productRequest/evaluationRuns').evaluationRunService as MockGroup;
const provisioning = jest.requireMock('../services/productRequest/provisioningService').provisioningService as MockGroup;
const allServiceMocks = [review, agreement, runs, provisioning].flatMap((group) => Object.values(group));

const ID = '11111111-1111-4111-8111-111111111111';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/product-requests/admin', adminRouter);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  isSuperAdminRequest.mockReturnValue(true);
});

describe('access (REC-01)', () => {
  const calls: Array<[string, string, object]> = [
    ['get', '/queue', {}],
    ['get', `/${ID}`, {}],
    ['get', `/${ID}/attachments/a1`, {}],
    ['post', `/${ID}/evaluation`, { allowFileText: true }],
    ['post', `/${ID}/clarification`, { question: 'How many users?' }],
    ['put', `/${ID}/draft`, { baseRevision: 1, content: {} }],
    ['post', `/${ID}/suggestions`, { instruction: 'Shorter' }],
    ['post', `/${ID}/suggestions/s1/apply`, {}],
    ['post', `/${ID}/suggestions/s1/discard`, {}],
    ['post', `/${ID}/send`, { draftRevision: 1 }],
    ['post', `/${ID}/decline`, { reason: 'Out of scope' }],
    ['get', `/${ID}/provisioning/preview`, {}],
    ['post', `/${ID}/provisioning`, { proposalVersionId: 'v1', projectName: 'Tool' }],
    ['post', `/${ID}/provisioning/retry`, {}],
    ['post', `/${ID}/provisioning/reconcile`, {}],
  ];

  it.each(calls)('returns 403 to a non-admin for %s %s and calls no service', async (method, path, body) => {
    isSuperAdminRequest.mockReturnValue(false);
    const agent = request(buildApp());
    const url = `/api/product-requests/admin${path}`;
    const pending = method === 'get' ? agent.get(url) : method === 'put' ? agent.put(url).send(body) : agent.post(url).send(body);
    await pending.expect(403);
    for (const mock of allServiceMocks) expect(mock).not.toHaveBeenCalled();
  });
});

describe('review (REV-01, REV-04, AGR-01)', () => {
  it('returns 404 for an unknown request', async () => {
    review.getForAdmin.mockResolvedValue(null);
    await request(buildApp()).get(`/api/product-requests/admin/${ID}`).expect(404);
  });

  it('records who asked for an evaluation and whether file text is allowed', async () => {
    runs.start.mockResolvedValue({ ok: true, runId: 'r', attemptNumber: 2, status: 'pending' });
    await request(buildApp()).post(`/api/product-requests/admin/${ID}/evaluation`)
      .send({ allowFileText: 'yes', replaceLegacy: 'yes' }).expect(202);
    expect(runs.start).toHaveBeenCalledWith({ requestId: ID, requestedBy: 'admin-1', allowFileText: false, replaceLegacy: false });
  });

  it('only replaces an old evaluation when the admin requests it', async () => {
    runs.start.mockResolvedValue({ ok: true, runId: 'r', attemptNumber: 2, status: 'pending' });
    await request(buildApp()).post(`/api/product-requests/admin/${ID}/evaluation`)
      .send({ allowFileText: true, replaceLegacy: true }).expect(202);
    expect(runs.start).toHaveBeenCalledWith({ requestId: ID, requestedBy: 'admin-1', allowFileText: true, replaceLegacy: true });
  });

  it('returns 409 when an evaluation is already running', async () => {
    runs.start.mockResolvedValue({ ok: false, reason: 'in-progress' });
    const res = await request(buildApp()).post(`/api/product-requests/admin/${ID}/evaluation`).send({}).expect(409);
    expect(res.body.code).toBe('in-progress');
  });

  it('returns 409 with the current revision when the draft changed', async () => {
    review.saveDraft.mockResolvedValue({ ok: false, reason: 'stale-revision', currentRevision: 4 });
    const res = await request(buildApp())
      .put(`/api/product-requests/admin/${ID}/draft`)
      .send({ baseRevision: 3, content: {} })
      .expect(409);
    expect(res.body).toMatchObject({ code: 'stale-revision', currentRevision: 4 });
  });

  it('returns 400 when the draft has no base revision', async () => {
    await request(buildApp()).put(`/api/product-requests/admin/${ID}/draft`).send({ content: {} }).expect(400);
    expect(review.saveDraft).not.toHaveBeenCalled();
  });

  it('returns 422 with field errors for an invalid draft', async () => {
    review.saveDraft.mockResolvedValue({ ok: false, reason: 'validation', errors: ['oneTimeCost: max must be at least min'] });
    const res = await request(buildApp())
      .put(`/api/product-requests/admin/${ID}/draft`)
      .send({ baseRevision: 0, content: {} })
      .expect(422);
    expect(res.body.errors).toEqual(['oneTimeCost: max must be at least min']);
  });

  it('marks an AI suggestion stale when the draft moved on', async () => {
    review.applySuggestion.mockResolvedValue({ ok: false, reason: 'stale-revision', currentRevision: 5 });
    await request(buildApp()).post(`/api/product-requests/admin/${ID}/suggestions/s1/apply`).expect(409);
  });

  it('refuses an AI suggestion for a regulated request', async () => {
    runs.startSuggestion.mockResolvedValue({ ok: false, reason: 'ai-not-allowed' });
    const res = await request(buildApp())
      .post(`/api/product-requests/admin/${ID}/suggestions`)
      .send({ instruction: 'Add a phase' })
      .expect(409);
    expect(res.body.code).toBe('ai-not-allowed');
  });

  it('sends the draft revision the admin saw', async () => {
    agreement.sendVersion.mockResolvedValue({ ok: true, proposalVersionId: 'v2', versionNumber: 2 });
    await request(buildApp()).post(`/api/product-requests/admin/${ID}/send`).send({ draftRevision: 7 }).expect(201);
    expect(agreement.sendVersion).toHaveBeenCalledWith({ requestId: ID, actor: 'admin-1', draftRevision: 7 });
  });

  it('refuses to replace a version once provisioning started', async () => {
    agreement.sendVersion.mockResolvedValue({ ok: false, reason: 'provisioning-started' });
    const res = await request(buildApp()).post(`/api/product-requests/admin/${ID}/send`).send({ draftRevision: 7 }).expect(409);
    expect(res.body.code).toBe('provisioning-started');
  });

  it('returns 422 when a decline has no reason', async () => {
    agreement.declineRequest.mockResolvedValue({ ok: false, reason: 'reason-required' });
    await request(buildApp()).post(`/api/product-requests/admin/${ID}/decline`).send({ reason: '' }).expect(422);
  });
});

describe('provisioning (PRV-01..PRV-05)', () => {
  it('returns 503 when project creation is not configured', async () => {
    provisioning.start.mockResolvedValue({ ok: false, reason: 'not-configured', message: 'ADO_PROVISIONING_ENABLED is not true.' });
    const res = await request(buildApp())
      .post(`/api/product-requests/admin/${ID}/provisioning`)
      .send({ proposalVersionId: 'v1', projectName: 'Tool' })
      .expect(503);
    expect(res.body.error).toContain('ADO_PROVISIONING_ENABLED');
  });

  it('returns 422 for an invalid project name', async () => {
    provisioning.start.mockResolvedValue({ ok: false, reason: 'invalid-name', message: 'The name cannot end with a period.' });
    const res = await request(buildApp())
      .post(`/api/product-requests/admin/${ID}/provisioning`)
      .send({ proposalVersionId: 'v1', projectName: 'Tool.' })
      .expect(422);
    expect(res.body.error).toBe('The name cannot end with a period.');
  });

  it('names the members who could not be matched', async () => {
    provisioning.start.mockResolvedValue({ ok: false, reason: 'unresolved-members', names: ['dana@example.com'] });
    const res = await request(buildApp())
      .post(`/api/product-requests/admin/${ID}/provisioning`)
      .send({ proposalVersionId: 'v1', projectName: 'Tool' })
      .expect(409);
    expect(res.body.names).toEqual(['dana@example.com']);
  });

  it('returns 202 for a new operation and 200 for a repeated start', async () => {
    provisioning.start.mockResolvedValueOnce({ ok: true, duplicate: false, operationId: 'op' });
    provisioning.start.mockResolvedValueOnce({ ok: true, duplicate: true, operationId: 'op' });
    const send = () =>
      request(buildApp()).post(`/api/product-requests/admin/${ID}/provisioning`).send({ proposalVersionId: 'v1', projectName: 'Tool' });
    await send().expect(202);
    await send().expect(200);
  });

  it('returns 409 when retry needs a reconcile first', async () => {
    provisioning.retry.mockResolvedValue({ ok: false, reason: 'reconcile-required' });
    const res = await request(buildApp()).post(`/api/product-requests/admin/${ID}/provisioning/retry`).expect(409);
    expect(res.body.code).toBe('reconcile-required');
  });
});
