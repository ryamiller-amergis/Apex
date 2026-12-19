/**
 * Request a Product (V1) — requester routes (plan Tasks 5 and 11).
 * Mounted at /api/product-requests behind ensureAuthenticated.
 * The caller is always the session user. Body fields never choose an owner.
 * Platform Admin routes live under /admin (productRequestsAdmin.ts).
 */
import { Router, type ErrorRequestHandler, type Request, type Response } from 'express';
import multer from 'multer';
import { getDisplayName, getUserId } from '../utils/requestUser';
import { intakeService } from '../services/productRequest/intakeService';
import { MAX_FILES, MAX_TOTAL_BYTES } from '../services/productRequest/fileRules';
import { agreementService } from '../services/productRequest/agreementService';
import { evaluationRunService } from '../services/productRequest/evaluationRuns';
import { productRequestNotifier } from '../services/productRequest/notifications';
import adminRoutes from './productRequestsAdmin';

const router = Router();
const MAX_FILES_PER_REQUEST_FORM = MAX_FILES * 5;
const upload = multer({
  storage: multer.memoryStorage(),
  // Per-file size and type rules run in the service. Multer only guards the whole request.
  limits: { fileSize: MAX_TOTAL_BYTES, files: MAX_FILES_PER_REQUEST_FORM },
});
const SUBMISSION_KEY = /^[A-Za-z0-9-]{8,100}$/;
const NOT_FOUND = { error: 'Not found' };

function requireRequester(req: Request, res: Response, next: () => void) {
  if (getUserId(req) === 'anonymous') {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

const CONFLICT_TEXT: Record<string, string> = {
  'stale-version': 'A newer proposal version exists. Reload to see it.',
  'invalid-status': 'This proposal can no longer be answered. Reload to see the latest state.',
  'no-open-question': 'There is no open question to answer.',
};

/** After first submit, inspect attachments locally or queue an eligible request without files. */
async function afterFirstSubmit(requestId: string, title: string) {
  try {
    await evaluationRunService.start({ requestId, requestedBy: null, allowFileText: false });
  } catch {
    console.warn(`[productRequest] could not prepare evaluation for ${requestId}`);
  }
  await productRequestNotifier.notifyPlatformAdmins({ requestId, title, event: 'submitted', key: requestId });
}

router.use(requireRequester);
router.use('/admin', adminRoutes);

router.get('/', async (req, res) => {
  res.json(await intakeService.listOwn(getUserId(req)));
});

router.post('/', async (req, res) => {
  const draft = await intakeService.createDraft({
    requesterOid: getUserId(req),
    requesterName: getDisplayName(req),
  });
  res.status(201).json(draft);
});

router.get('/:id', async (req, res) => {
  const requesterOid = getUserId(req);
  const row = await intakeService.getOwn(req.params.id, requesterOid);
  if (!row) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  if (row.status === 'draft') {
    res.json(row);
    return;
  }
  const view = await agreementService.requesterView({ requestId: req.params.id, requesterOid });
  res.json({ ...row, ...view });
});

router.put('/:id', async (req, res) => {
  const answers = req.body;
  if (typeof answers !== 'object' || answers === null || Array.isArray(answers)) {
    res.status(400).json({ error: 'Answers must be an object' });
    return;
  }
  const result = await intakeService.saveDraft({
    id: req.params.id,
    requesterOid: getUserId(req),
    answers: answers as Record<string, unknown>,
  });
  if (!result.ok) {
    if (result.reason === 'not-found') res.status(404).json(NOT_FOUND);
    else res.status(409).json({ error: 'This request is no longer a draft' });
    return;
  }
  res.json(result.request);
});

router.post('/:id/submit', async (req, res) => {
  const key = req.body?.submissionIntentKey;
  if (typeof key !== 'string' || !SUBMISSION_KEY.test(key)) {
    res.status(400).json({ error: 'submissionIntentKey is required' });
    return;
  }
  const result = await intakeService.submit({
    id: req.params.id,
    requesterOid: getUserId(req),
    submissionIntentKey: key,
  });
  if (result.ok) {
    if (!result.duplicate) await afterFirstSubmit(result.request.id, result.request.title);
    res.json({ id: result.request.id, status: result.request.status, duplicate: result.duplicate });
    return;
  }
  if (result.reason === 'validation') {
    res.status(422).json({ error: 'Validation failed', errors: result.errors });
    return;
  }
  if (result.reason === 'not-found') {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.status(409).json({ error: result.reason });
});

router.post('/:id/attachments', upload.array('files', MAX_FILES_PER_REQUEST_FORM), async (req, res) => {
  const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (uploaded.length === 0) {
    res.status(400).json({ error: 'No files were sent' });
    return;
  }
  const result = await intakeService.addAttachments({
    id: req.params.id,
    requesterOid: getUserId(req),
    files: uploaded.map((file) => ({ fileName: file.originalname, bytes: file.buffer })),
  });
  if (!result.ok) {
    if (result.reason === 'not-found') res.status(404).json(NOT_FOUND);
    else res.status(409).json({ error: 'Files can only change on a draft' });
    return;
  }
  res.json({ added: result.stored, rejected: result.rejected });
});

router.delete('/:id/attachments/:attachmentId', async (req, res) => {
  const result = await intakeService.removeAttachment({
    id: req.params.id,
    requesterOid: getUserId(req),
    attachmentId: req.params.attachmentId,
  });
  if (!result.ok) {
    if (result.reason === 'not-found') res.status(404).json(NOT_FOUND);
    else res.status(409).json({ error: 'Files can only change on a draft' });
    return;
  }
  res.status(204).end();
});

router.get('/:id/attachments/:attachmentId', async (req, res) => {
  const file = await intakeService.getAttachmentForOwner({
    id: req.params.id,
    requesterOid: getUserId(req),
    attachmentId: req.params.attachmentId,
  });
  if (!file) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  const safeName = file.fileName.replace(/["\\\r\n]/g, '');
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.bytes);
});

function sendDecisionFailure(res: Response, reason: string) {
  if (reason === 'not-found') {
    res.status(404).json(NOT_FOUND);
    return;
  }
  if (reason === 'comment-required' || reason === 'reply-required') {
    res.status(422).json({ error: reason === 'comment-required' ? 'A comment is required.' : 'A reply is required.', code: reason });
    return;
  }
  res.status(409).json({ error: CONFLICT_TEXT[reason] ?? 'Reload to see the latest state.', code: reason });
}

/** Acceptance confirms the plan and estimates, not funding (AGR-03). */
router.post('/:id/accept', async (req, res) => {
  const proposalVersionId = req.body?.proposalVersionId;
  if (typeof proposalVersionId !== 'string') {
    res.status(400).json({ error: 'proposalVersionId is required' });
    return;
  }
  const result = await agreementService.accept({ requestId: req.params.id, requesterOid: getUserId(req), proposalVersionId });
  if (!result.ok) {
    sendDecisionFailure(res, result.reason);
    return;
  }
  res.json({ duplicate: result.duplicate, status: 'accepted' });
});

router.post('/:id/request-changes', async (req, res) => {
  const proposalVersionId = req.body?.proposalVersionId;
  if (typeof proposalVersionId !== 'string') {
    res.status(400).json({ error: 'proposalVersionId is required' });
    return;
  }
  const comment = typeof req.body?.comment === 'string' ? req.body.comment : '';
  const result = await agreementService.requestChanges({ requestId: req.params.id, requesterOid: getUserId(req), proposalVersionId, comment });
  if (!result.ok) {
    sendDecisionFailure(res, result.reason);
    return;
  }
  res.json({ status: 'changes_requested' });
});

router.post('/:id/decline', async (req, res) => {
  const { proposalVersionId, comment } = req.body ?? {};
  if (typeof proposalVersionId !== 'string') {
    res.status(400).json({ error: 'proposalVersionId is required' });
    return;
  }
  if (comment !== undefined && typeof comment !== 'string') {
    res.status(400).json({ error: 'comment must be a string' });
    return;
  }
  const result = await agreementService.declineProposal({ requestId: req.params.id, requesterOid: getUserId(req), proposalVersionId, comment });
  if (!result.ok) {
    sendDecisionFailure(res, result.reason);
    return;
  }
  res.json({ status: 'declined' });
});

router.post('/:id/clarification-reply', async (req, res) => {
  const body = typeof req.body?.body === 'string' ? req.body.body : '';
  const result = await agreementService.replyToClarification({ requestId: req.params.id, requesterOid: getUserId(req), body });
  if (!result.ok) {
    sendDecisionFailure(res, result.reason);
    return;
  }
  res.status(201).json({ messageId: result.messageId });
});

const uploadErrors: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof multer.MulterError) {
    res.status(413).json({ error: 'Upload is too large or has too many files' });
    return;
  }
  next(err);
};
router.use(uploadErrors);

export default router;
