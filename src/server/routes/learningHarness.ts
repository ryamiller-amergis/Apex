/**
 * REST routes for the multi-department Learning Harness module (`/api/learning-harness`).
 *
 * Uses existing project-scoped RBAC (`playbooks:view` / `playbooks:run` / `playbooks:author`)
 * and `requireProjectAccess` so departments stay isolated by project automatically.
 */
import express, { type Request, type Response } from 'express';
import * as mammoth from 'mammoth';
import { requirePermission, requireProjectAccess, resolveRequestProject } from '../middleware/rbac';
import { forwardAsyncErrors } from '../utils/forwardAsyncErrors';
import { getUserId } from '../utils/requestUser';
import {
  createHarnessWorkflow,
  createTrainingExample,
  deleteHarnessWorkflow,
  deleteTrainingExample,
  getHarnessKnowledge,
  getHarnessOverview,
  getHarnessReviewById,
  getOrCreateHarnessReviewByRunId,
  launchHarnessWorkflow,
  LearningHarnessNotFoundError,
  LearningHarnessValidationError,
  readHarnessKnowledgeFile,
  runWorkflowPromptfooEvaluation,
  submitHarnessReview,
  updateHarnessWorkflow,
} from '../services/learningHarnessService';
import {
  HarnessSourceFileNotFoundError,
  loadRunSourcePages,
  resolveRunSourceFile,
} from '../services/learningHarnessReviewBuilder';
import { PlaybookRepoFileError } from '../services/playbookRepoFileService';

const router = forwardAsyncErrors(express.Router());

router.use(requireProjectAccess((req) => resolveRequestProject(req) ?? undefined));

function requireProjectParam(req: Request, res: Response): string | null {
  const project = resolveRequestProject(req);
  if (!project) {
    res.status(400).json({ error: 'project is required.' });
    return null;
  }
  return project;
}

function handleError(res: Response, error: unknown): boolean {
  if (error instanceof LearningHarnessValidationError) {
    res.status(400).json({ error: error.message });
    return true;
  }
  if (
    error instanceof LearningHarnessNotFoundError
    || error instanceof HarnessSourceFileNotFoundError
  ) {
    res.status(404).json({ error: error.message });
    return true;
  }
  if (error instanceof PlaybookRepoFileError) {
    res.status(422).json({ error: error.message });
    return true;
  }
  return false;
}

// ── Overview ─────────────────────────────────────────────────────────────────

router.get(
  '/overview',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const overview = await getHarnessOverview(project);
    res.json(overview);
  },
);

// ── Workflow CRUD ────────────────────────────────────────────────────────────

router.post(
  '/workflows',
  requirePermission('playbooks:author'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const created = await createHarnessWorkflow({ ...req.body, project }, userId);
      res.status(201).json(created);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.patch(
  '/workflows/:workflowId',
  requirePermission('playbooks:author'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    try {
      const updated = await updateHarnessWorkflow(project, req.params.workflowId, req.body ?? {});
      res.json(updated);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.delete(
  '/workflows/:workflowId',
  requirePermission('playbooks:author'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    try {
      await deleteHarnessWorkflow(project, req.params.workflowId);
      res.status(204).end();
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

// ── Launch Workflow & Run Promptfoo Evaluation ───────────────────────────────

router.post(
  '/workflows/:workflowId/run',
  requirePermission('playbooks:run'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const result = await launchHarnessWorkflow({
        project,
        workflowId: req.params.workflowId,
        userId,
        runLabel: typeof req.body?.runLabel === 'string' ? req.body.runLabel : undefined,
        files: Array.isArray(req.body?.files) ? req.body.files : undefined,
        uploadBatchId: typeof req.body?.uploadBatchId === 'string' ? req.body.uploadBatchId : undefined,
        questions: Array.isArray(req.body?.questions) ? req.body.questions : undefined,
        notes: typeof req.body?.notes === 'string' ? req.body.notes : undefined,
      });
      res.status(201).json(result);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.post(
  '/workflows/:workflowId/evaluate',
  requirePermission('playbooks:run'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const evalRun = await runWorkflowPromptfooEvaluation({
        project,
        workflowId: req.params.workflowId,
        userId,
        reviewId: typeof req.body?.reviewId === 'string' ? req.body.reviewId : undefined,
      });
      res.status(201).json(evalRun);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

// ── Side-by-Side Document & Reference Review ─────────────────────────────────

router.get(
  '/reviews/by-run/:runId',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    try {
      const review = await getOrCreateHarnessReviewByRunId(project, req.params.runId);
      res.json(review);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.get(
  '/reviews/:reviewId',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    try {
      const review = await getHarnessReviewById(project, req.params.reviewId);
      res.json(review);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.post(
  '/reviews/:reviewId/submit',
  requirePermission('playbooks:run'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const decision = req.body?.decision;
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'decision must be "approved" or "rejected".' });
      return;
    }
    if (req.body.corrections !== undefined && !Array.isArray(req.body.corrections)) {
      res.status(400).json({ error: 'corrections must be an array.' });
      return;
    }
    try {
      const result = await submitHarnessReview({
        project,
        reviewId: req.params.reviewId,
        userId,
        decision,
        comment: typeof req.body?.comment === 'string' ? req.body.comment : undefined,
        corrections: req.body.corrections ?? [],
        findingDecisions: req.body?.findingDecisions,
        missedFindings: req.body?.missedFindings,
      });
      res.json(result);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

// ── Source Document Evidence & Original File Streaming ───────────────────────

router.get(
  '/runs/:runId/source-pages',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const pageRaw = typeof req.query.page === 'string' ? Number.parseInt(req.query.page, 10) : undefined;
    const limitRaw = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : undefined;
    try {
      const result = await loadRunSourcePages({
        project,
        runId: req.params.runId,
        file: typeof req.query.file === 'string' ? req.query.file : undefined,
        page: Number.isInteger(pageRaw) ? pageRaw : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        limit: Number.isInteger(limitRaw) ? limitRaw : undefined,
      });
      res.json(result);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.get(
  '/runs/:runId/source-files/:fileIndex',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const fileIndex = Number.parseInt(req.params.fileIndex, 10);
    if (!Number.isInteger(fileIndex) || fileIndex < 0) {
      res.status(400).json({ error: 'Invalid fileIndex.' });
      return;
    }
    try {
      const file = await resolveRunSourceFile({ project, runId: req.params.runId, fileIndex });
      res.setHeader('Content-Type', file.mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${file.fileName.replace(/"/g, '')}"`);
      res.setHeader('Content-Length', String(file.bytes.byteLength));
      res.setHeader('Accept-Ranges', 'bytes');
      res.send(file.bytes);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.get(
  '/runs/:runId/source-files/:fileIndex/html',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const fileIndex = Number.parseInt(req.params.fileIndex, 10);
    if (!Number.isInteger(fileIndex) || fileIndex < 0) {
      res.status(400).json({ error: 'Invalid fileIndex.' });
      return;
    }
    try {
      const file = await resolveRunSourceFile({ project, runId: req.params.runId, fileIndex });
      if (/\.docx$/i.test(file.fileName)) {
        const result = await mammoth.convertToHtml({ buffer: file.bytes });
        // Strip any embedded script/iframe/object tags defensively
        const safeHtml = result.value
          .replace(/<script[\s\S]*?<\/script>/gi, '')
          .replace(/<(iframe|object|embed)[\s\S]*?>[\s\S]*?<\/\1>/gi, '')
          .replace(/\son\w+="[^"]*"/gi, '');
        res.json({
          fileName: file.fileName,
          format: 'html',
          html: safeHtml,
          warnings: result.messages.map((m) => m.message),
        });
        return;
      }
      res.json({
        fileName: file.fileName,
        format: 'text',
        text: file.bytes.toString('utf8'),
        warnings: [],
      });
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

// ── Golden Training Examples ─────────────────────────────────────────────────

router.post(
  '/training-examples',
  requirePermission('playbooks:run'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    try {
      const created = await createTrainingExample({ ...req.body, project }, userId);
      res.status(201).json(created);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

router.delete(
  '/training-examples/:exampleId',
  requirePermission('playbooks:author'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    try {
      await deleteTrainingExample(project, req.params.exampleId);
      res.status(204).end();
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

// ── Department Knowledge & MCP References ────────────────────────────────────

router.get(
  '/knowledge',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const knowledge = await getHarnessKnowledge(project);
    res.json(knowledge);
  },
);

router.get(
  '/knowledge/file',
  requirePermission('playbooks:view'),
  async (req, res) => {
    const project = requireProjectParam(req, res);
    if (!project) return;
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    if (!filePath.trim()) {
      res.status(400).json({ error: 'path query parameter is required.' });
      return;
    }
    try {
      const file = await readHarnessKnowledgeFile(project, filePath);
      res.json(file);
    } catch (error) {
      if (!handleError(res, error)) throw error;
    }
  },
);

export default router;
