/**
 * ServiceNow incident triage routes. Mounted at /api/incident-triage after ensureAuthenticated.
 * Every route needs project access plus an incident-triage permission, behind one flag split.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  requirePermission,
  requireProjectAccess,
  resolveRequestProject,
} from '../middleware/rbac';
import { getDisplayName, getUserEmail, getUserId } from '../utils/requestUser';
import { adoWriteForRequest, isAdoUserAuthError } from '../services/adoFactory';
import { isFeatureEnabled } from '../services/featureFlagService';
import {
  defaultSettings,
  getIncidentDetail,
  getSettings,
  listIncidents,
  listProjectAssignees,
  upsertSettings,
} from '../services/incidentTriageStore';
import { requestIncidentAnalysis } from '../services/incidentTriageRuns';
import { openIncidentAssistantThread } from '../services/incidentTriageAssistant';
import {
  confirmIncidentProposal,
  discardIncidentProposal,
  IncidentProposalError,
  listIncidentProposals,
} from '../services/incidentTriageProposalService';
import {
  createIncidentProductionIssue,
  IncidentAdoInputError,
  IncidentAdoRejectedError,
} from '../services/incidentTriageAdo';
import {
  getIncidentAttachmentFile,
  IncidentWorkbenchInputError,
  loadIncidentLiveDetails,
  MAX_INCIDENT_ATTACHMENT_BYTES,
  MAX_INCIDENT_ATTACHMENTS_PER_REQUEST,
  postIncidentNoteWithAttachments,
  updateIncidentInServiceNow,
  uploadIncidentFiles,
} from '../services/incidentTriageWorkbench';
import { IncidentTriageSweepUnavailableError, sweepProject } from '../services/incidentTriageSweep';
import { sendIncidentTriageTestCard } from '../services/incidentTriageTeams';
import { isTeamsWorkflowsWebhookUrl } from '../services/incidentTriageWebhookCrypto';
import {
  type AssignmentGroup,
  lookupAssignmentGroupNames,
  lookupAssignmentGroupsByName,
  searchServiceNowUsers,
  ServiceNowRequestError,
  UnknownAssignmentGroupError,
} from '../services/serviceNowClient';
import { INCIDENT_TRIAGE_FLAG } from '../../shared/types/featureFlags';
import {
  INCIDENT_TRIAGE_PERMISSIONS,
  INCIDENT_TRIAGE_VERDICTS,
  type IncidentTriageCloseTemplate,
  type IncidentTriageListResponse,
  type IncidentTriageSettings,
  type IncidentTriageSettingsRequest,
  type IncidentTriageSettingsUpdate,
  type IncidentTriageSettingsView,
  type IncidentTriageVerdict,
} from '../../shared/types/incidentTriage';

const router = Router();

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MAX_QUERY_LENGTH = 200;
const MAX_ASSIGNMENT_GROUPS = 20;
const MAX_GROUP_NAME_LENGTH = 100;
const GROUP_NAME_FORBIDDEN = /[,^]/;
const MIN_BACKFILL_DAYS = 1;
const MAX_BACKFILL_DAYS = 30;
const MAX_CLOSE_TEMPLATES = 30;
const MAX_TEMPLATE_TEXT = 4000;
const MAX_ASSIGNEE_LENGTH = 200;
const INVALID_WEBHOOK_MESSAGE = 'Webhook must be a Teams Workflows URL';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYS_ID = /^[0-9a-f]{32}$/i;
const INLINE_ATTACHMENT_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/pdf',
  'text/plain',
]);
const attachmentUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_INCIDENT_ATTACHMENT_BYTES,
    files: MAX_INCIDENT_ATTACHMENTS_PER_REQUEST,
  },
}).array('files', MAX_INCIDENT_ATTACHMENTS_PER_REQUEST);

const { view, run, manage } = INCIDENT_TRIAGE_PERMISSIONS;
const access = requireProjectAccess(resolveRequestProject);

function projectOf(req: Request): string {
  return resolveRequestProject(req) as string;
}

function queryString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function queryList(value: unknown): string[] {
  const parts = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const items = parts
    .flatMap((part) => (typeof part === 'string' ? part.split(',') : []))
    .map((item) => item.trim())
    .filter(Boolean);
  return [...new Set(items)];
}

function parseLimit(value: unknown): number {
  const parsed = Number(queryString(value));
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_LIST_LIMIT;
  return Math.min(parsed, MAX_LIST_LIMIT);
}

function isVerdict(value: string): value is IncidentTriageVerdict {
  return (INCIDENT_TRIAGE_VERDICTS as readonly string[]).includes(value);
}

type SettingsParse = { update: IncidentTriageSettingsRequest } | { error: string };

function parseSettingsUpdate(body: Record<string, unknown>): SettingsParse {
  const update: IncidentTriageSettingsRequest = {};

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return { error: 'enabled must be a boolean' };
    update.enabled = body.enabled;
  }

  if (body.assignmentGroupNames !== undefined) {
    const names = body.assignmentGroupNames;
    if (!Array.isArray(names) || names.length > MAX_ASSIGNMENT_GROUPS) {
      return { error: `assignmentGroupNames must be an array of at most ${MAX_ASSIGNMENT_GROUPS} group names` };
    }
    const trimmed = names.map((name) => (typeof name === 'string' ? name.trim() : ''));
    if (trimmed.some((name) => name === '' || name.length > MAX_GROUP_NAME_LENGTH || GROUP_NAME_FORBIDDEN.test(name))) {
      return {
        error: `Each assignment group name must be 1 to ${MAX_GROUP_NAME_LENGTH} characters and cannot contain commas or carets`,
      };
    }
    update.assignmentGroupNames = [...new Set(trimmed)];
  }

  if (body.backfillDays !== undefined) {
    const days = body.backfillDays;
    if (
      typeof days !== 'number'
      || !Number.isInteger(days)
      || days < MIN_BACKFILL_DAYS
      || days > MAX_BACKFILL_DAYS
    ) {
      return { error: `backfillDays must be a whole number from ${MIN_BACKFILL_DAYS} to ${MAX_BACKFILL_DAYS}` };
    }
    update.backfillDays = days;
  }

  if (body.teamsWebhookUrl !== undefined) {
    const url = body.teamsWebhookUrl;
    if (url === null) {
      update.teamsWebhookUrl = null;
    } else {
      const trimmed = typeof url === 'string' ? url.trim() : '';
      if (!isTeamsWorkflowsWebhookUrl(trimmed)) return { error: INVALID_WEBHOOK_MESSAGE };
      update.teamsWebhookUrl = trimmed;
    }
  }

  if (body.closeTemplates !== undefined) {
    if (!Array.isArray(body.closeTemplates) || body.closeTemplates.length > MAX_CLOSE_TEMPLATES) {
      return { error: `closeTemplates must be an array of at most ${MAX_CLOSE_TEMPLATES} templates` };
    }
    const parsedTemplates: IncidentTriageCloseTemplate[] = [];
    for (const raw of body.closeTemplates) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        return { error: 'Each close template must be an object' };
      }
      const rec = raw as Record<string, unknown>;
      const id = typeof rec.id === 'string' ? rec.id.trim() : '';
      const name = typeof rec.name === 'string' ? rec.name.trim() : '';
      const closeCode = typeof rec.closeCode === 'string' ? rec.closeCode.trim() : '';
      const closeNotes = typeof rec.closeNotes === 'string' ? rec.closeNotes.trim() : '';
      const comment = typeof rec.comment === 'string' ? rec.comment.trim() : '';
      if (!id || id.length > 80) return { error: 'Each close template needs an id (1 to 80 characters)' };
      if (!name || name.length > 100) return { error: 'Each close template needs a name (1 to 100 characters)' };
      if (closeCode.length > 100) return { error: 'Close code must be at most 100 characters' };
      if (!closeNotes || closeNotes.length > MAX_TEMPLATE_TEXT) {
        return { error: `Close notes must be 1 to ${MAX_TEMPLATE_TEXT} characters` };
      }
      if (comment.length > MAX_TEMPLATE_TEXT) {
        return { error: `Template comment must be at most ${MAX_TEMPLATE_TEXT} characters` };
      }
      parsedTemplates.push({
        id,
        name,
        closeCode,
        closeNotes,
        ...(comment !== '' && { comment }),
      });
    }
    update.closeTemplates = parsedTemplates;
  }

  if (body.adoProductionIssueAssignee !== undefined) {
    const raw = body.adoProductionIssueAssignee;
    if (raw === null) {
      update.adoProductionIssueAssignee = null;
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > MAX_ASSIGNEE_LENGTH) {
        return { error: `ADO Production Issue assignee must be at most ${MAX_ASSIGNEE_LENGTH} characters` };
      }
      update.adoProductionIssueAssignee = trimmed === '' ? null : trimmed;
    } else {
      return { error: 'adoProductionIssueAssignee must be a string or null' };
    }
  }

  if (Object.keys(update).length === 0) return { error: 'No settings to update' };
  return { update };
}

router.use(async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const project = resolveRequestProject(req);
    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    const enabled = await isFeatureEnabled(INCIDENT_TRIAGE_FLAG, { userId: getUserId(req), project });
    // @feature-flag:servicenow-incident-triage start winner=enabled
    if (!enabled) {
      // @feature-flag:servicenow-incident-triage disabled-start
      res.status(404).json({ error: 'Not found' });
      return;
      // @feature-flag:servicenow-incident-triage disabled-end
    }
    // @feature-flag:servicenow-incident-triage enabled-start
    next();
    // @feature-flag:servicenow-incident-triage enabled-end
    // @feature-flag:servicenow-incident-triage end
  } catch (err) {
    next(err);
  }
});

router.get('/incidents', access, requirePermission(view), async (req, res, next) => {
  try {
    const rawVerdicts = queryList(req.query.verdict);
    if (rawVerdicts.some((v) => !isVerdict(v))) {
      res.status(400).json({ error: 'Unknown verdict' });
      return;
    }
    const verdicts = rawVerdicts as IncidentTriageVerdict[];
    const states = queryList(req.query.state);
    const assignees = queryList(req.query.assignedTo);
    const project = projectOf(req);
    const [incidents, projectAssignees] = await Promise.all([
      listIncidents(project, {
        ...(verdicts.length === 1 && { verdict: verdicts[0] }),
        ...(verdicts.length > 0 && { verdicts }),
        ...(states.length === 1 && { state: states[0] }),
        ...(states.length > 0 && { states }),
        ...(assignees.length > 0 && { assignees }),
        q: queryString(req.query.q)?.slice(0, MAX_QUERY_LENGTH),
        limit: parseLimit(req.query.limit),
      }),
      listProjectAssignees(project),
    ]);
    const body: IncidentTriageListResponse = { incidents, assignees: projectAssignees };
    res.json(body);
  } catch (err) {
    next(err);
  }
});

router.get('/incidents/:id', access, requirePermission(view), async (req, res, next) => {
  try {
    const id = req.params.id;
    const detail = UUID.test(id) ? await getIncidentDetail(projectOf(req), id) : null;
    if (!detail) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(detail);
  } catch (err) {
    next(err);
  }
});

router.post('/incidents/:id/analyze', access, requirePermission(run), async (req, res, next) => {
  try {
    const id = req.params.id;
    const outcome = UUID.test(id)
      ? await requestIncidentAnalysis({ project: projectOf(req), incidentId: id, requestedBy: getUserId(req) })
      : { status: 'not_found' as const };
    switch (outcome.status) {
      case 'admitted':
        res.json({ runId: outcome.runId });
        return;
      case 'already_running':
        res.status(409).json({ error: 'An analysis for this incident is already running' });
        return;
      case 'not_found':
        res.status(404).json({ error: 'Not found' });
        return;
    }
  } catch (err) {
    next(err);
  }
});

router.post('/incidents/:id/assistant-thread', access, requirePermission('incident-triage:view'), async (req, res, next) => {
  try {
    const { threadId } = (req.body ?? {}) as { threadId?: unknown };
    if (threadId !== undefined && threadId !== null && typeof threadId !== 'string') {
      res.status(400).json({ error: 'threadId must be a string' });
      return;
    }
    const id = req.params.id;
    const opened = UUID.test(id)
      ? await openIncidentAssistantThread({
        project: projectOf(req),
        incidentId: id,
        userId: getUserId(req),
        threadId: threadId ?? null,
      })
      : null;
    if (!opened) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(opened);
  } catch (err) {
    next(err);
  }
});

router.get('/assistant-threads/:threadId/proposals', access, requirePermission(view), async (req, res, next) => {
  try {
    const threadId = req.params.threadId;
    if (!UUID.test(threadId)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({ proposals: await listIncidentProposals(threadId, getUserId(req), projectOf(req)) });
  } catch (err) {
    if (err instanceof IncidentProposalError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/assistant-threads/:threadId/proposals/:proposalId/confirm', access, requirePermission(run), async (req, res, next) => {
  try {
    const { threadId, proposalId } = req.params;
    if (!UUID.test(threadId) || !UUID.test(proposalId)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const project = projectOf(req);
    const proposal = await confirmIncidentProposal({
      threadId,
      proposalId,
      userId: getUserId(req),
      project,
      actorName: getDisplayName(req),
      actorEmail: getUserEmail(req),
      ado: () => adoWriteForRequest(req, project),
    });
    res.json(proposal);
  } catch (err) {
    if (err instanceof IncidentProposalError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/assistant-threads/:threadId/proposals/:proposalId/discard', access, requirePermission(run), async (req, res, next) => {
  try {
    const { threadId, proposalId } = req.params;
    if (!UUID.test(threadId) || !UUID.test(proposalId)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(await discardIncidentProposal({
      threadId,
      proposalId,
      userId: getUserId(req),
      project: projectOf(req),
    }));
  } catch (err) {
    if (err instanceof IncidentProposalError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    next(err);
  }
});

function handleMulterUpload(
  req: Request,
  res: Response,
  handler: (files: Array<{ fileName: string; contentType: string; buffer: Buffer }>) => Promise<void>,
  next: NextFunction,
): void {
  attachmentUpload(req, res, async (uploadErr: unknown) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: `Each attachment must be at most ${MAX_INCIDENT_ATTACHMENT_BYTES / (1024 * 1024)} MB` });
        return;
      }
      if (uploadErr instanceof multer.MulterError) {
        res.status(400).json({ error: `At most ${MAX_INCIDENT_ATTACHMENTS_PER_REQUEST} files can be attached at once` });
        return;
      }
      next(uploadErr);
      return;
    }
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    for (const file of uploaded) {
      if (!file.buffer || file.buffer.length === 0) {
        res.status(400).json({ error: 'Attachments cannot be empty' });
        return;
      }
    }
    const files = uploaded.map((file) => ({
      fileName: file.originalname.slice(0, 200),
      contentType: file.mimetype || 'application/octet-stream',
      buffer: file.buffer,
    }));
    try {
      await handler(files);
    } catch (err) {
      if (err instanceof IncidentWorkbenchInputError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof ServiceNowRequestError) {
        res.status(502).json({ error: err.message });
        return;
      }
      next(err);
    }
  });
}

router.get('/incidents/:id/servicenow', access, requirePermission('incident-triage:view'), async (req, res, next) => {
  try {
    const id = req.params.id;
    const live = UUID.test(id) ? await loadIncidentLiveDetails(projectOf(req), id) : null;
    if (!live) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(live);
  } catch (err) {
    if (err instanceof ServiceNowRequestError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.patch('/incidents/:id/servicenow', access, requirePermission('incident-triage:run'), async (req, res, next) => {
  try {
    const id = req.params.id;
    if (!UUID.test(id)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const body = (req.body ?? {}) as {
      fields?: Record<string, string>;
      workNotes?: string;
      comments?: string;
    };
    const updated = await updateIncidentInServiceNow(projectOf(req), id, body, getDisplayName(req));
    if (!updated) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json(updated);
  } catch (err) {
    if (err instanceof IncidentWorkbenchInputError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof ServiceNowRequestError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/incidents/:id/servicenow/notes', access, requirePermission('incident-triage:run'), (req, res, next) => {
  const id = req.params.id;
  if (!UUID.test(id)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  handleMulterUpload(
    req,
    res,
    async (files) => {
      const body = (req.body ?? {}) as { kind?: unknown; text?: unknown };
      const kind = body.kind === 'comments' ? 'comments' : body.kind === 'work_notes' ? 'work_notes' : null;
      if (!kind) {
        res.status(400).json({ error: 'kind must be work_notes or comments' });
        return;
      }
      const text = typeof body.text === 'string' ? body.text : '';
      const result = await postIncidentNoteWithAttachments(
        projectOf(req),
        id,
        { kind, text, files },
        getDisplayName(req),
      );
      if (!result) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.status(201).json(result);
    },
    next,
  );
});

router.post('/incidents/:id/servicenow/attachments', access, requirePermission('incident-triage:run'), (req, res, next) => {
  const id = req.params.id;
  if (!UUID.test(id)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  handleMulterUpload(
    req,
    res,
    async (files) => {
      const attachments = await uploadIncidentFiles(projectOf(req), id, files);
      if (!attachments) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      res.status(201).json({ attachments });
    },
    next,
  );
});

router.get(
  '/incidents/:id/servicenow/attachments/:attachmentSysId',
  access,
  requirePermission('incident-triage:view'),
  async (req, res, next) => {
    try {
      const { id, attachmentSysId } = req.params;
      if (!UUID.test(id) || !SYS_ID.test(attachmentSysId)) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const file = await getIncidentAttachmentFile(projectOf(req), id, attachmentSysId);
      if (!file) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const safeName = file.fileName.replace(/["\\\r\n]/g, '_');
      const disposition = INLINE_ATTACHMENT_TYPES.has(file.contentType) ? 'inline' : 'attachment';
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
      res.send(file.buffer);
    } catch (err) {
      if (err instanceof ServiceNowRequestError) {
        res.status(502).json({ error: err.message });
        return;
      }
      next(err);
    }
  },
);

router.get('/servicenow/users', access, requirePermission('incident-triage:run'), async (req, res, next) => {
  try {
    const q = queryString(req.query.q)?.slice(0, 100) ?? '';
    if (q.length < 2) {
      res.json({ users: [] });
      return;
    }
    const users = await searchServiceNowUsers(q);
    res.json({ users });
  } catch (err) {
    if (err instanceof ServiceNowRequestError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/incidents/:id/ado-issue', access, requirePermission('incident-triage:run'), async (req, res, next) => {
  try {
    const id = req.params.id;
    if (!UUID.test(id)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const project = projectOf(req);
    const body = (req.body ?? {}) as { title?: unknown; description?: unknown; assignedTo?: unknown };
    const ado = await adoWriteForRequest(req, project);
    const created = await createIncidentProductionIssue(ado, {
      project,
      incidentId: id,
      title: typeof body.title === 'string' ? body.title : '',
      description: typeof body.description === 'string' ? body.description : '',
      assignedTo: typeof body.assignedTo === 'string' ? body.assignedTo : undefined,
      reportedBy: getUserEmail(req),
    });
    if (!created) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.status(201).json(created);
  } catch (err) {
    if (err instanceof IncidentAdoInputError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (isAdoUserAuthError(err)) {
      res.status(403).json({ error: err.message });
      return;
    }
    if (err instanceof IncidentAdoRejectedError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/sweep', access, requirePermission(run), async (req, res, next) => {
  try {
    const counts = await sweepProject(projectOf(req), { requestedBy: getUserId(req) });
    res.json(counts);
  } catch (err) {
    if (err instanceof IncidentTriageSweepUnavailableError) {
      res.status(err.reason === 'not_enabled' ? 409 : 503).json({ error: err.message });
      return;
    }
    if (err instanceof ServiceNowRequestError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

async function settingsView(
  settings: IncidentTriageSettings,
  groups?: AssignmentGroup[],
): Promise<IncidentTriageSettingsView> {
  const assignmentGroups = groups ?? (await lookupAssignmentGroupNames(settings.assignmentGroupIds));
  return { ...settings, assignmentGroups };
}

router.get('/settings', access, requirePermission(manage), async (req, res, next) => {
  try {
    const project = projectOf(req);
    res.json(await settingsView((await getSettings(project)) ?? defaultSettings(project)));
  } catch (err) {
    if (err instanceof ServiceNowRequestError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.put('/settings', access, requirePermission(manage), async (req, res, next) => {
  try {
    const parsed = parseSettingsUpdate((req.body ?? {}) as Record<string, unknown>);
    if ('error' in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const { assignmentGroupNames, ...rest } = parsed.update;
    const groups = assignmentGroupNames === undefined ? undefined : await lookupAssignmentGroupsByName(assignmentGroupNames);
    const update: IncidentTriageSettingsUpdate = groups
      ? { ...rest, assignmentGroupIds: groups.map((group) => group.sysId) }
      : rest;
    const settings = await upsertSettings(projectOf(req), update, getUserId(req));
    res.json(await settingsView(settings, groups));
  } catch (err) {
    if (err instanceof UnknownAssignmentGroupError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof ServiceNowRequestError) {
      res.status(502).json({ error: err.message });
      return;
    }
    next(err);
  }
});

router.post('/settings/test-post', access, requirePermission(manage), async (req, res, next) => {
  try {
    const project = projectOf(req);
    const settings = await getSettings(project);
    if (!settings?.teamsWebhookMasked) {
      res.status(409).json({ error: 'No Teams webhook is set for this project' });
      return;
    }
    const outcome = await sendIncidentTriageTestCard(project);
    if (outcome.ok) {
      res.json({ ok: true });
      return;
    }
    res.status(502).json({ error: outcome.status === null ? 'Teams did not respond' : `Teams returned ${outcome.status}` });
  } catch (err) {
    next(err);
  }
});

export default router;
