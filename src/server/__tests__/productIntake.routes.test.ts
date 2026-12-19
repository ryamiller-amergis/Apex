/**
 * Request a Product (V1) — intake routes (plan Task 5).
 * Covers REC-01 (ownership, 404 that does not reveal existence), INT-04 (idempotent submit),
 * INT-03 (upload results per file), and 401 for anonymous callers.
 * The service is mocked here. Database behaviour is covered by productIntake.intake.test.ts (integration).
 */
import express from 'express';
import request from 'supertest';
import productRequestsRouter from '../routes/productRequests';
import { intakeService } from '../services/productRequest/intakeService';

jest.mock('../utils/requestUser', () => ({
  getUserId: jest.fn(() => 'user-1'),
  getDisplayName: () => 'Dana Ruiz',
}));

jest.mock('../services/productRequest/intakeService', () => ({
  intakeService: {
    createDraft: jest.fn(),
    saveDraft: jest.fn(),
    listOwn: jest.fn(),
    getOwn: jest.fn(),
    submit: jest.fn(),
    addAttachments: jest.fn(),
    removeAttachment: jest.fn(),
    getAttachmentForOwner: jest.fn(),
  },
}));

jest.mock('../services/productRequest/evaluationRuns', () => ({
  evaluationRunService: { start: jest.fn(async () => ({ ok: true, runId: 'run-1', attemptNumber: 1, status: 'running' })) },
}));
jest.mock('../services/productRequest/notifications', () => ({
  productRequestNotifier: { notifyRequester: jest.fn(), notifyPlatformAdmins: jest.fn() },
}));
jest.mock('../services/productRequest/agreementService', () => ({
  agreementService: { requesterView: jest.fn(), accept: jest.fn(), requestChanges: jest.fn(), replyToClarification: jest.fn() },
}));
jest.mock('../routes/productRequestsAdmin', () => {
  const { Router } = jest.requireActual('express');
  return { __esModule: true, default: Router() };
});

const svc = intakeService as unknown as Record<string, jest.Mock>;
const { evaluationRunService } = jest.requireMock('../services/productRequest/evaluationRuns') as {
  evaluationRunService: { start: jest.Mock };
};
const { productRequestNotifier } = jest.requireMock('../services/productRequest/notifications') as {
  productRequestNotifier: { notifyPlatformAdmins: jest.Mock };
};
const { getUserId } = jest.requireMock('../utils/requestUser') as { getUserId: jest.Mock };
const KEY = 'key-123456';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/product-requests', productRequestsRouter);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  getUserId.mockReturnValue('user-1');
});

describe('authentication', () => {
  it('rejects an anonymous caller with 401 and calls no service', async () => {
    getUserId.mockReturnValue('anonymous');
    await request(buildApp()).get('/api/product-requests').expect(401);
    expect(svc.listOwn).not.toHaveBeenCalled();
  });
});

describe('drafts (INT-01, REC-01)', () => {
  it('creates a draft owned by the session user and ignores a requester sent in the body', async () => {
    svc.createDraft.mockResolvedValue({ id: 'r1', status: 'draft' });
    await request(buildApp())
      .post('/api/product-requests')
      .send({ requesterOid: 'someone-else' })
      .expect(201);
    expect(svc.createDraft).toHaveBeenCalledWith({ requesterOid: 'user-1', requesterName: 'Dana Ruiz' });
  });

  it('returns 404 for a request the caller does not own, without saying it exists', async () => {
    svc.getOwn.mockResolvedValue(null);
    const res = await request(buildApp()).get('/api/product-requests/r1').expect(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });

  it('refuses an edit after submission with 409', async () => {
    svc.saveDraft.mockResolvedValue({ ok: false, reason: 'not-draft' });
    await request(buildApp()).put('/api/product-requests/r1').send({ problem: 'New text' }).expect(409);
  });
});

describe('submit (INT-02, INT-04)', () => {
  it('returns 400 and does not submit when the intent key is missing', async () => {
    await request(buildApp()).post('/api/product-requests/r1/submit').send({}).expect(400);
    expect(svc.submit).not.toHaveBeenCalled();
  });

  it('returns 422 with field errors and leaves the draft for correction', async () => {
    svc.submit.mockResolvedValue({ ok: false, reason: 'validation', errors: { problem: 'required' } });
    const res = await request(buildApp())
      .post('/api/product-requests/r1/submit')
      .send({ submissionIntentKey: KEY })
      .expect(422);
    expect(res.body.errors).toEqual({ problem: 'required' });
  });

  it('submits as the session user, not the body user, and starts one evaluation', async () => {
    svc.submit.mockResolvedValue({ ok: true, duplicate: false, request: { id: 'r1', title: 'Tool', status: 'submitted' } });
    await request(buildApp())
      .post('/api/product-requests/r1/submit')
      .send({ submissionIntentKey: KEY, requesterOid: 'someone-else' })
      .expect(200);
    expect(svc.submit).toHaveBeenCalledWith({ id: 'r1', requesterOid: 'user-1', submissionIntentKey: KEY });
    expect(evaluationRunService.start).toHaveBeenCalledWith({ requestId: 'r1', requestedBy: null, allowFileText: false });
    expect(productRequestNotifier.notifyPlatformAdmins).toHaveBeenCalledWith(expect.objectContaining({ event: 'submitted' }));
  });

  it('returns the recorded result for a repeated submit and starts no second evaluation', async () => {
    svc.submit.mockResolvedValue({ ok: true, duplicate: true, request: { id: 'r1', title: 'Tool', status: 'submitted' } });
    const res = await request(buildApp())
      .post('/api/product-requests/r1/submit')
      .send({ submissionIntentKey: KEY })
      .expect(200);
    expect(res.body).toEqual({ id: 'r1', status: 'submitted', duplicate: true });
    expect(evaluationRunService.start).not.toHaveBeenCalled();
  });

  it('keeps the submission when evaluation cannot start', async () => {
    svc.submit.mockResolvedValue({ ok: true, duplicate: false, request: { id: 'r1', title: 'Tool', status: 'submitted' } });
    evaluationRunService.start.mockRejectedValueOnce(new Error('db down'));
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await request(buildApp()).post('/api/product-requests/r1/submit').send({ submissionIntentKey: KEY }).expect(200);
    warn.mockRestore();
  });

  it('returns 409 when a different key is used on a submitted request', async () => {
    svc.submit.mockResolvedValue({ ok: false, reason: 'not-draft' });
    await request(buildApp()).post('/api/product-requests/r1/submit').send({ submissionIntentKey: KEY }).expect(409);
  });
});

describe('attachments (INT-03)', () => {
  it('sends each uploaded file to the service and returns per-file results', async () => {
    svc.addAttachments.mockResolvedValue({
      ok: true,
      stored: [{ id: 'a1', fileName: 'scope.pdf', byteSize: 11, contentType: 'application/pdf', kind: 'extract' }],
      rejected: [{ fileName: 'tool.exe', reason: 'unsupported-type' }],
    });
    const res = await request(buildApp())
      .post('/api/product-requests/r1/attachments')
      .attach('files', Buffer.from('%PDF-1.4 hi'), 'scope.pdf')
      .attach('files', Buffer.from('MZ'), 'tool.exe')
      .expect(200);

    const call = svc.addAttachments.mock.calls[0][0];
    expect(call.files.map((f: { fileName: string }) => f.fileName).sort()).toEqual(['scope.pdf', 'tool.exe']);
    expect(Buffer.isBuffer(call.files[0].bytes)).toBe(true);
    expect(res.body.added).toHaveLength(1);
    expect(res.body.rejected).toEqual([{ fileName: 'tool.exe', reason: 'unsupported-type' }]);
  });

  it('returns 400 when no file is sent', async () => {
    await request(buildApp()).post('/api/product-requests/r1/attachments').expect(400);
    expect(svc.addAttachments).not.toHaveBeenCalled();
  });

  it('returns the file to its owner with safe download headers', async () => {
    svc.getAttachmentForOwner.mockResolvedValue({
      fileName: 'scope.pdf',
      contentType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.4'),
    });
    const res = await request(buildApp()).get('/api/product-requests/r1/attachments/a1').expect(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toContain('attachment');
  });

  it('returns 404 to a non-owner for an attachment', async () => {
    svc.getAttachmentForOwner.mockResolvedValue(null);
    await request(buildApp()).get('/api/product-requests/r1/attachments/a1').expect(404);
  });
});

describe('requester decisions (AGR-03, AGR-04, REV-03)', () => {
  const agreement = jest.requireMock('../services/productRequest/agreementService').agreementService as Record<string, jest.Mock>;

  it('shows sent versions only, merged with the request, and never the internal draft', async () => {
    svc.getOwn.mockResolvedValue({ id: 'r1', status: 'awaiting_requester_review', answers: {} });
    agreement.requesterView.mockResolvedValue({ versions: [{ id: 'v1', versionNumber: 1 }], decisions: [], messages: [], project: null });
    const res = await request(buildApp()).get('/api/product-requests/r1').expect(200);
    expect(res.body.versions).toHaveLength(1);
    expect(res.body).not.toHaveProperty('draft');
    expect(agreement.requesterView).toHaveBeenCalledWith({ requestId: 'r1', requesterOid: 'user-1' });
  });

  it('does not load agreement data for a draft request', async () => {
    svc.getOwn.mockResolvedValue({ id: 'r1', status: 'draft', answers: {} });
    await request(buildApp()).get('/api/product-requests/r1').expect(200);
    expect(agreement.requesterView).not.toHaveBeenCalled();
  });

  it('accepts as the session user for the version the requester saw', async () => {
    agreement.accept.mockResolvedValue({ ok: true, duplicate: false });
    await request(buildApp()).post('/api/product-requests/r1/accept').send({ proposalVersionId: 'v1', requesterOid: 'x' }).expect(200);
    expect(agreement.accept).toHaveBeenCalledWith({ requestId: 'r1', requesterOid: 'user-1', proposalVersionId: 'v1' });
  });

  it('returns 400 when accept has no version id', async () => {
    await request(buildApp()).post('/api/product-requests/r1/accept').send({}).expect(400);
    expect(agreement.accept).not.toHaveBeenCalled();
  });

  it('returns 409 with a reload message when the version is stale', async () => {
    agreement.accept.mockResolvedValue({ ok: false, reason: 'stale-version' });
    const res = await request(buildApp()).post('/api/product-requests/r1/accept').send({ proposalVersionId: 'v1' }).expect(409);
    expect(res.body.code).toBe('stale-version');
  });

  it('returns the recorded result for a repeated accept', async () => {
    agreement.accept.mockResolvedValue({ ok: true, duplicate: true });
    const res = await request(buildApp()).post('/api/product-requests/r1/accept').send({ proposalVersionId: 'v1' }).expect(200);
    expect(res.body.duplicate).toBe(true);
  });

  it('returns 404 to a non-owner', async () => {
    agreement.accept.mockResolvedValue({ ok: false, reason: 'not-found' });
    await request(buildApp()).post('/api/product-requests/r1/accept').send({ proposalVersionId: 'v1' }).expect(404);
  });

  it('returns 422 when a change request has no comment', async () => {
    agreement.requestChanges.mockResolvedValue({ ok: false, reason: 'comment-required' });
    await request(buildApp()).post('/api/product-requests/r1/request-changes').send({ proposalVersionId: 'v1', comment: ' ' }).expect(422);
  });

  it('records a clarification reply as the session user', async () => {
    agreement.replyToClarification.mockResolvedValue({ ok: true, messageId: 'm1' });
    await request(buildApp()).post('/api/product-requests/r1/clarification-reply').send({ body: 'We have 40 users.' }).expect(201);
    expect(agreement.replyToClarification).toHaveBeenCalledWith({ requestId: 'r1', requesterOid: 'user-1', body: 'We have 40 users.' });
  });

  it('returns 409 when there is no open question', async () => {
    agreement.replyToClarification.mockResolvedValue({ ok: false, reason: 'no-open-question' });
    await request(buildApp()).post('/api/product-requests/r1/clarification-reply').send({ body: 'x' }).expect(409);
  });
});
