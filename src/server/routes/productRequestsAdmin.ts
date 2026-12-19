/**
 * Request a Product (V1) — Platform Admin routes (plan Tasks 10, 11, 14).
 * Mounted at /api/product-requests/admin. Every route needs a Platform Admin; anyone else gets 403
 * before any read, write, AI call, or ADO call (REC-01).
 */
import { Router, type Request, type Response } from 'express';
import multer from 'multer';
import path from 'node:path';
import { z } from 'zod';
import { getUserId } from '../utils/requestUser';
import { isSuperAdminRequest } from '../utils/superAdmin';
import { reviewService } from '../services/productRequest/reviewService';
import { agreementService } from '../services/productRequest/agreementService';
import { evaluationRunService } from '../services/productRequest/evaluationRuns';
import { openProposalThread } from '../services/productRequest/proposalChat';
import { generateDecisionPreview, previewInput } from '../services/productRequest/decisionPreview';
import { cacheCanvas, canvasView, readCanvas } from '../services/productRequest/canvasCache';
import { prepareRequesterProposal } from '../services/productRequest/prepareRequesterProposal';
import { provisioningService } from '../services/productRequest/provisioningService';
import { addScreenshot, readScreenshotForAdmin } from '../services/productRequest/screenshotService';
import { MAX_FILE_BYTES } from '../services/productRequest/fileRules';

const router = Router();
const NOT_FOUND = { error: 'Not found' };

const CONFLICT_TEXT: Record<string, string> = {
  'invalid-status': 'The request is not in a state that allows this action. Reload to see the latest state.',
  'stale-version': 'A newer proposal version exists. Reload to see it.',
  'stale-revision': 'The draft changed since you opened it. Reload to see the latest draft.',
  'provisioning-started': 'Provisioning has started, so this version cannot be replaced.',
  'reason-required': 'A reason is required.',
  'question-required': 'A question is required.',
  'instruction-required': 'An instruction is required.',
  'already-started': 'Project creation has already started for this request.',
  'in-progress': 'An evaluation is already running for this request.',
  'stale-assessment': 'The request or its file approval changed. Refresh the page and run a new evaluation.',
  'stale-canvas': 'This comparison changed. Reopen the review before preparing the proposal.',
  'edit-in-progress': 'An AI edit is already in progress for this draft.',
  'awaiting-ai-review': 'Choose whether to include the submitted files.',
  'no-draft': 'There is no draft to use yet.',
  'not-eligible': 'This request is not eligible for an Azure DevOps project.',
  'reconcile-required': 'Check the project creation result before retrying.',
  'ai-not-allowed': 'The data sensitivity of this request does not allow AI processing.',
  'unresolved-members': 'Some members could not be matched to Azure DevOps users.',
  'not-configured': 'Azure DevOps project creation is not configured in this environment.',
  'ado-unavailable': 'Azure DevOps could not be reached. Try again later.',
};

const VALIDATION_REASONS = new Set([
  'validation',
  'invalid-name',
  'reason-required',
  'question-required',
  'instruction-required',
]);

function requirePlatformAdmin(req: Request, res: Response, next: () => void) {
  if (!isSuperAdminRequest(req)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  next();
}

function sendFailure(res: Response, result: { reason: string; errors?: unknown; message?: string; currentRevision?: number; names?: string[] }) {
  if (result.reason === 'not-found') {
    res.status(404).json(NOT_FOUND);
    return;
  }
  if (VALIDATION_REASONS.has(result.reason)) {
    res.status(422).json({ error: result.message ?? CONFLICT_TEXT[result.reason] ?? 'Validation failed', code: result.reason, errors: result.errors });
    return;
  }
  if (result.reason === 'not-configured') {
    res.status(503).json({ error: result.message || CONFLICT_TEXT['not-configured'], code: result.reason });
    return;
  }
  res.status(409).json({
    error: CONFLICT_TEXT[result.reason] ?? 'The action conflicts with the current state. Reload and try again.',
    code: result.reason,
    ...(result.currentRevision !== undefined ? { currentRevision: result.currentRevision } : {}),
    ...(result.names ? { names: result.names } : {}),
  });
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const draftRevision = z.int().positive();

router.use(requirePlatformAdmin);

router.get('/canvas-assets/:file', (req, res) => {
  const file = req.params.file;
  if (!['openui-bundle.min.js', 'openui-styles.css'].includes(file)) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.sendFile(file, {
    root: path.resolve('node_modules/@openuidev/browser-bundle/dist'),
  });
});

router.post('/:id/canvas', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const input = previewInput.safeParse(req.body);
  const requestId = req.params.id;
  if (!input.success || !z.guid().safeParse(requestId).success ||
    (!input.data.update && (input.data.publicQuery || input.data.assumptions))) {
    res.status(400).json({ error: 'Check the request, search terms and assumptions.' });
    return;
  }
  const { evaluationId, revision, cachedOnly, update } = input.data;
  const scope = { requestId, evaluationId, revision, userId: getUserId(req) };
  const current = async () => {
    const state = await evaluationRunService.proposalScope(requestId);
    return state.ok && state.evaluationId === evaluationId && state.revision === revision;
  };
  if (!(await current())) {
    sendFailure(res, { reason: 'stale-assessment' });
    return;
  }
  // Seeded browser tests use the saved review and must never call external services.
  if (process.env.E2E_MODE === 'true') {
    res.json(null);
    return;
  }
  try {
    const previous = await readCanvas(scope);
    // Opening the review only restores explicit refinements. The saved evaluation is the base canvas.
    if (!update || cachedOnly) {
      if (!(await current())) return sendFailure(res, { reason: 'stale-assessment' });
      res.json(previous ? canvasView(previous) : null);
      return;
    }
    const review = await evaluationRunService.reviewContext({ requestId, evaluationId });
    if (!review || review.turn.revision !== revision) {
      sendFailure(res, { reason: 'stale-assessment' });
      return;
    }
    const result = await generateDecisionPreview(review, input.data, scope, previous);
    if (!(await current())) return sendFailure(res, { reason: 'stale-assessment' });
    const cached = await cacheCanvas(scope, result, false);
    if (!cached) {
      res.status(503).json({ error: 'Could not save this comparison. The previous review is unchanged.' });
      return;
    }
    res.json(canvasView(cached));
  } catch {
    res.status(502).json({ error: 'Could not prepare the decision canvas. Your saved review is unchanged.' });
  }
});

const prepareInput = previewInput.pick({ evaluationId: true, revision: true }).extend({
  canvasId: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
});

router.post('/:id/prepare-proposal', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const input = prepareInput.safeParse(req.body);
  const requestId = req.params.id;
  if (!input.success || !z.guid().safeParse(requestId).success) {
    res.status(400).json({ error: 'Check the evaluation and draft revision.' });
    return;
  }
  if (process.env.E2E_MODE === 'true') return sendFailure(res, { reason: 'not-configured' });
  try {
    const result = await prepareRequesterProposal({ ...input.data, requestId, userId: getUserId(req) });
    if (!result.ok) return sendFailure(res, result);
    res.json({ content: result.content });
  } catch (error) {
    // Log only the failure reason. Request content, drafts and model output stay out of logs.
    console.error(JSON.stringify({
      event: 'ProductRequestPrepareProposalFailed',
      requestId: req.params.id,
      reason: error instanceof Error ? error.message : String(error),
    }));
    res.status(502).json({ error: 'Could not prepare the requester preview. Nothing was sent. Try again or edit the draft.' });
  }
});

router.get('/queue', async (_req, res) => {
  res.json(await reviewService.listQueue());
});

router.get('/:id', async (req, res) => {
  const view = await reviewService.getForAdmin(req.params.id);
  if (!view) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.json(view);
});

router.get('/:id/attachments/:attachmentId', async (req, res) => {
  const file = await reviewService.getAttachmentForAdmin({ requestId: req.params.id, attachmentId: req.params.attachmentId });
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

const screenshotUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_BYTES, files: 1 } });
const SCREENSHOT_STATUS: Record<string, number> = {
  'not-found': 404,
  'describe-failed': 502,
  'invalid-status': 409,
  'ai-not-allowed': 409,
  'screenshot-limit': 409,
};

/** Ask Apex screenshot (SHOT-01). The upload is the admin's approval to read the image. */
router.post('/:id/screenshots', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  screenshotUpload.single('file')(req, res, async (uploadErr: unknown) => {
    if (uploadErr) {
      const tooLarge = uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 422 : 400).json({
        error: tooLarge ? 'Each screenshot can be up to 10 MB.' : 'Send one PNG or JPEG screenshot.',
        code: tooLarge ? 'too-large' : 'invalid-upload',
      });
      return;
    }
    if (!z.guid().safeParse(req.params.id).success) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    if (!req.file?.buffer) {
      res.status(422).json({ error: 'Send one PNG or JPEG screenshot.', code: 'empty' });
      return;
    }
    try {
      const result = await addScreenshot({
        requestId: req.params.id,
        actor: getUserId(req),
        fileName: req.file.originalname,
        bytes: req.file.buffer,
      });
      if (!result.ok) {
        res.status(SCREENSHOT_STATUS[result.reason] ?? 422).json({ error: result.message, code: result.reason });
        return;
      }
      res.status(201).json({ screenshot: result.screenshot });
    } catch (error) {
      console.error(JSON.stringify({
        event: 'ProductRequestScreenshotFailed',
        requestId: req.params.id,
        reason: error instanceof Error ? error.message : String(error),
      }));
      res.status(500).json({ error: 'Could not save the screenshot. Nothing was saved. Try again.', code: 'save-failed' });
    }
  });
});

router.get('/:id/screenshots/:screenshotId', async (req, res) => {
  const file = await readScreenshotForAdmin({ requestId: req.params.id, screenshotId: req.params.screenshotId });
  if (!file) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.bytes);
});

/** Run evaluation again. `allowFileText` records the admin's approval to send file text to AI. */
router.post('/:id/evaluation', async (req, res) => {
  const result = await evaluationRunService.start({
    requestId: req.params.id,
    requestedBy: getUserId(req),
    allowFileText: req.body?.allowFileText === true,
    replaceLegacy: req.body?.replaceLegacy === true,
    ...(text(req.body?.retryProposalFrom) ? { retryProposalFrom: text(req.body.retryProposalFrom) } : {}),
  });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.status(202).json(result);
});

router.post('/:id/clarification', async (req, res) => {
  const result = await reviewService.askClarification({ requestId: req.params.id, actor: getUserId(req), question: text(req.body?.question) });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.status(201).json(result);
});

router.put('/:id/draft', async (req, res) => {
  const baseRevision = req.body?.baseRevision;
  if (!Number.isInteger(baseRevision) || baseRevision < 0) {
    res.status(400).json({ error: 'baseRevision is required' });
    return;
  }
  const { restoreRevision, content, planningRates } = req.body;
  if (restoreRevision !== undefined && (!draftRevision.safeParse(restoreRevision).success ||
      restoreRevision >= baseRevision || content !== undefined || planningRates !== undefined)) {
    res.status(400).json({ error: 'Select an earlier draft revision.' });
    return;
  }
  const result = await reviewService.saveDraft({ requestId: req.params.id, actor: getUserId(req), baseRevision, content, planningRates, restoreRevision });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.json(result);
});

router.post('/:id/assistant-thread', async (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  const result = await openProposalThread(req.params.id, getUserId(req));
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.json({ threadId: result.threadId, model: result.model });
});

router.post('/:id/suggestions', async (req, res) => {
  const revision = draftRevision.optional().safeParse(req.body?.baseRevision);
  if (!revision.success) {
    res.status(400).json({ error: 'baseRevision must be a positive integer' });
    return;
  }
  const result = await evaluationRunService.startSuggestion({
    requestId: req.params.id,
    requestedBy: getUserId(req),
    instruction: text(req.body?.instruction),
    ...(revision.data !== undefined ? { baseRevision: revision.data } : {}),
  });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.status(202).json(result);
});

router.post('/:id/suggestions/:suggestionId/apply', async (req, res) => {
  const result = await reviewService.applySuggestion({ requestId: req.params.id, suggestionId: req.params.suggestionId, actor: getUserId(req) });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.json(result);
});

router.post('/:id/suggestions/:suggestionId/discard', async (req, res) => {
  const result = await reviewService.discardSuggestion({ requestId: req.params.id, suggestionId: req.params.suggestionId });
  if (!result.ok) {
    res.status(404).json(NOT_FOUND);
    return;
  }
  res.status(204).end();
});

const sendInput = z.strictObject({
  draftRevision: z.int().nonnegative(),
  evaluationId: z.guid().nullable().optional(),
  content: z.record(z.string(), z.unknown()).optional(),
});

router.post('/:id/send', async (req, res) => {
  const input = sendInput.safeParse(req.body);
  if (!input.success || (!input.data.content && !input.data.draftRevision) ||
    (input.data.content && input.data.evaluationId === undefined)) {
    res.status(400).json({ error: 'draftRevision is required' });
    return;
  }
  const result = await agreementService.sendVersion({ requestId: req.params.id, actor: getUserId(req), ...input.data });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.status(201).json(result);
});

router.post('/:id/decline', async (req, res) => {
  const result = await agreementService.declineRequest({ requestId: req.params.id, actor: getUserId(req), reason: text(req.body?.reason) });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.json(result);
});

router.get('/:id/provisioning/preview', async (req, res) => {
  const result = await provisioningService.preview(req.params.id);
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.json(result);
});

router.post('/:id/provisioning', async (req, res) => {
  const result = await provisioningService.start({
    requestId: req.params.id,
    actor: getUserId(req),
    proposalVersionId: text(req.body?.proposalVersionId),
    projectName: text(req.body?.projectName),
  });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.status(result.duplicate ? 200 : 202).json(result);
});

router.post('/:id/provisioning/retry', async (req, res) => {
  const projectName = text(req.body?.projectName).trim();
  const result = await provisioningService.retry({ requestId: req.params.id, ...(projectName ? { projectName } : {}) });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.status(202).json(result);
});

router.post('/:id/provisioning/reconcile', async (req, res) => {
  const result = await provisioningService.reconcile({ requestId: req.params.id });
  if (!result.ok) {
    sendFailure(res, result);
    return;
  }
  res.json(result);
});

export default router;
