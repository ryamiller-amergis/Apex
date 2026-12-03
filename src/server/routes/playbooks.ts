/**
 * The Phase 0 endpoints: start a run, decide a gate it is parked on, and read run status.
 *
 * Deliberately thin and deliberately unlovely. PBI-001 rules out any richer UI, and records
 * accessibility as not applicable, precisely because this is a developer-facing endpoint that the
 * seed script and the tests call. Anything more would be building the Phase 1 surface early and
 * having to unpick it.
 *
 * `requirePermission` resolves the project from `req.body.project`, so the guard is scoped to the
 * project the caller names rather than to the platform.
 */
import express, { NextFunction, Request, RequestHandler, Response } from 'express';
import { requireAnyPermission, requirePermission, resolveRequestProject } from '../middleware/rbac';
import { getUserId } from '../utils/requestUser';
import { forwardAsyncErrors } from '../utils/forwardAsyncErrors';
import { isSuperAdminRequest } from '../utils/superAdmin';
import { getRun, listRuns } from '../services/playbookRunProjectionService';
import {
  PlaybookDefinitionNotFoundError,
  PlaybookEmptyGraphError,
  PlaybookNoPublishedVersionError,
  PlaybookVersionPinNotFoundError,
  PlaybookVersionPinNotPublishedError,
  PlaybookVersionPinReasonRequiredError,
  startRun,
} from '../services/playbookRunService';
import {
  PlaybookGuardViolationError,
  assertCanvasConnection,
  collectGraphIssues,
  nodeIdOfError,
} from '../services/playbookGuardService';
import { PlaybookMcpCapabilityError } from '../services/playbookMcpCapabilityService';
import { PlaybookExecutionCapabilityError } from '../services/playbookExecutionCapabilityService';
import {
  PlaybookConnectorWriteError,
  listAllowedConnectorWrites,
  setAllowedConnectorWrites,
} from '../services/playbookConnectorWriteAllowListService';
import { PLAYBOOK_GATE_NOTE_MAX } from '../../shared/types/playbook';
import { playbookConnectorWriteOptions } from '../../shared/types/playbookConnectors';
import { listPlaybookStepPaletteItems } from '../services/playbookStepPaletteService';
import {
  CLOUD_AGENT_SETUP_REASON,
  cloudAgentPlaybookSetupGap,
} from '../services/cloudAgentDeliverySettings';
import { listPlaybookSkillOptions } from '../services/playbookSkillCatalogService';
import { listPlaybookAssignees } from '../services/playbookAssigneeService';
import {
  ensureMaxviewIncidentProjectSkill,
  listProjectPlaybookSkillOptions,
  listProjectSkillLibrary,
  ProjectPlaybookSkillError,
  saveProjectPlaybookSkill,
} from '../services/playbookProjectSkillService';
import { PlaybookSkillFrontmatterError } from '../services/playbookSkillFrontmatter';
import {
  listAllowedPlaybookTools,
  PlaybookToolAllowListError,
  setAllowedPlaybookTools,
} from '../services/playbookToolAllowListService';
import { PLAYBOOK_SKILL_TOOLS } from '../../shared/constants/playbookSkillTools';
import {
  extractSkillFileText,
  generateProjectSkillDraft,
  listSkillDraftModels,
  ProjectSkillDraftError,
} from '../services/playbookSkillDraftService';
import type { SkillBundleCompanion } from '../services/playbookSkillBundle';
import { saveRequestAdoRefreshToken } from '../services/adoStoredUserToken';
import { getPlaybookStepActivity } from '../services/playbookStepActivityService';
import {
  PlaybookRecommendationError,
  acceptPlaybookRecommendation,
  recommendPlaybookSteps,
} from '../services/playbookRecommenderService';
import {
  getVersionLayout,
  replaceDraftVersionLayout,
} from '../services/playbookVersionLayoutService';
import {
  PlaybookDefinitionNotFoundError as PlaybookLifecycleDefinitionNotFoundError,
  PlaybookDefinitionBusyError,
  PlaybookDraftConflictError,
  PlaybookDraftNotFoundError,
  PlaybookVersionImmutableError,
  PlaybookInterviewProfilePublishError,
  PlaybookVersionNotFoundError,
  PlaybookVersionTransitionError,
  createDefinition,
  deleteDefinition,
  deprecateVersion,
  getDefinitionDetail,
  getVersionGraph,
  listDefinitions,
  publishDraft,
  updateDraft,
} from '../services/playbookDefinitionService';
import { dryRunPlaybookDraft } from '../services/playbookDryRunService';
import {
  ensurePlaybookRunNotifyListener,
  subscribePlaybookRunEvents,
} from '../services/playbookRunNotifyService';
import { PlaybookBranchConditionError } from '../services/playbookSteps/branchConditionEvaluator';
import { PlaybookStepSchemaError } from '../services/playbookSteps/descriptorValidation';
import {
  PlaybookStepTypeError,
  UnknownPlaybookStepTypeError,
} from '../services/playbookSteps/registry';
import {
  AgentTaskChatError,
  decideInteractiveProposal,
  sendInteractiveTurn,
} from '../services/playbookSteps/agentTaskChat';
import { advanceRun } from '../services/playbookAdvanceService';
import {
  ApprovalMissingDeadlineError,
  ApprovalNotAwaitingError,
  ApprovalNotPermittedError,
  submitApprovalDecision,
} from '../services/playbookSteps/approvalGateAdapter';
import {
  PlaybookSpendCapExceededError,
  PlaybookSpendConfigurationError,
  PlaybookSpendPolicyValidationError,
  playbookSpendPolicyService,
} from '../services/playbookSpendPolicyService';
import {
  PlaybookRunActionConflictError,
  PlaybookRunActionForbiddenError,
  PlaybookRunActionNotFoundError,
  cancelPlaybookRun,
  retryPlaybookStep,
} from '../services/playbookRunActionService';
import {
  PlaybookGateEmptyPoolError,
  PlaybookGateForbiddenError,
  PlaybookGateInputRenderError,
  PlaybookGateNotFoundError,
  decideGate,
  getGateDetail,
  isProductionGateStepRun,
} from '../services/playbookGateService';
import {
  listGateReviewItemsForRunStep,
  PlaybookGateItemReviewValidationError,
  validateGateItemDecisions,
} from '../services/playbookGateItemReviewService';
import { getUserPermissions } from '../services/rbacService';
import {
  PlaybookTemplateAlreadyPublishedError,
  PlaybookTemplateConfirmationRequiredError,
  PlaybookTemplateInvalidError,
  PlaybookTemplateNotFoundError,
  PlaybookTemplatePrerequisiteError,
  PlaybookTemplateVersionError,
  applyPlaybookTemplate,
  assertTemplatePrerequisites,
  getPlaybookTemplateDetail,
  installPlaybookTemplate,
  listPlaybookTemplates,
} from '../services/playbookTemplateService';
import {
  PlaybookSharedTemplateInvalidError,
  PlaybookSharedTemplateNameTakenError,
  PlaybookSharedTemplateNotFoundError,
  archiveSharedTemplate,
  sharePlaybookAsTemplate,
} from '../services/playbookSharedTemplateService';
import multer from 'multer';
import {
  getPlaybookStepOutput,
  PlaybookStepOutputNotFoundError,
  type PlaybookOutputPart,
} from '../services/playbookStepOutputService';
import {
  PLAYBOOK_INTAKE_MAX_FILE_BYTES,
  PLAYBOOK_INTAKE_MAX_FILES,
  PlaybookExportArtifactIntegrityError,
  PlaybookExportArtifactNotFoundError,
  PlaybookFileInputError,
  resolvePlaybookStepExportArtifact,
  stagePlaybookIntakeFiles,
} from '../services/playbookFileService';
import playbookTriggersRouter from './playbookTriggers';

const intakeUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: PLAYBOOK_INTAKE_MAX_FILE_BYTES,
    files: PLAYBOOK_INTAKE_MAX_FILES,
  },
});

// Express 4 leaves a request open when an async handler throws. Forwarding the error lets the
// app's error middleware answer it, so no Playbook route can hang on an error it forgot to map.
const router = forwardAsyncErrors(express.Router());

router.use('/triggers', playbookTriggersRouter);

/** The display cap. A larger `limit` is clamped rather than refused; `total` reports the truth. */
const MAX_RUN_PAGE = 50;

type RequestBody = Record<string, unknown>;

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPlaybookGraph(value: unknown): value is {
  nodes: Array<{ id: string; stepType: string; config?: Record<string, unknown> }>;
  edges: Array<{ from: string; to: string; condition?: string }>;
} {
  if (!value || typeof value !== 'object') return false;
  const graph = value as Record<string, unknown>;
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return false;

  const nodesAreValid = graph.nodes.every((node) => {
    if (!node || typeof node !== 'object') return false;
    const candidate = node as Record<string, unknown>;
    if (!isNonBlankString(candidate.id) || !isNonBlankString(candidate.stepType)) return false;
    return (
      candidate.config === undefined ||
      (candidate.config !== null &&
        typeof candidate.config === 'object' &&
        !Array.isArray(candidate.config))
    );
  });
  const edgesAreValid = graph.edges.every((edge) => {
    if (!edge || typeof edge !== 'object') return false;
    const candidate = edge as Record<string, unknown>;
    return (
      isNonBlankString(candidate.from) &&
      isNonBlankString(candidate.to) &&
      (candidate.condition === undefined || typeof candidate.condition === 'string')
    );
  });

  return nodesAreValid && edgesAreValid;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function sendDefinitionError(error: unknown, res: Response): boolean {
  // `nodeId` names the step a validation error is about, so the canvas can select it.
  const nodeId = nodeIdOfError(error);
  const scope = nodeId ? { nodeId } : {};

  if (error instanceof PlaybookGuardViolationError) {
    res.status(400).json({ error: error.message, violation: error.violation, ...scope });
    return true;
  }

  if (
    error instanceof PlaybookBranchConditionError ||
    error instanceof PlaybookMcpCapabilityError ||
    error instanceof PlaybookExecutionCapabilityError ||
    error instanceof PlaybookConnectorWriteError ||
    error instanceof UnknownPlaybookStepTypeError ||
    error instanceof PlaybookStepSchemaError ||
    error instanceof PlaybookStepTypeError
  ) {
    res.status(400).json({ error: error.message, ...scope });
    return true;
  }

  if (
    error instanceof PlaybookInterviewProfilePublishError
    || error instanceof PlaybookTemplateInvalidError
    || error instanceof PlaybookSharedTemplateInvalidError
    || error instanceof PlaybookTemplateVersionError
    || error instanceof PlaybookTemplateConfirmationRequiredError
  ) {
    res.status(400).json({ error: error.message });
    return true;
  }

  if (error instanceof PlaybookTemplatePrerequisiteError) {
    res.status(403).json({ error: error.message, missingFlags: error.missingFlags });
    return true;
  }

  if (
    error instanceof PlaybookLifecycleDefinitionNotFoundError ||
    error instanceof PlaybookDraftNotFoundError ||
    error instanceof PlaybookVersionNotFoundError ||
    error instanceof PlaybookTemplateNotFoundError ||
    error instanceof PlaybookSharedTemplateNotFoundError
  ) {
    res.status(404).json({ error: error.message });
    return true;
  }

  if (
    error instanceof PlaybookDraftConflictError ||
    error instanceof PlaybookVersionImmutableError ||
    error instanceof PlaybookVersionTransitionError ||
    error instanceof PlaybookTemplateAlreadyPublishedError ||
    error instanceof PlaybookSharedTemplateNameTakenError ||
    error instanceof PlaybookDefinitionBusyError ||
    isUniqueViolation(error)
  ) {
    res.status(409).json({
      error: error instanceof Error ? error.message : 'A conflicting Playbook definition exists.',
    });
    return true;
  }

  return false;
}

/**
 * Query, body, and `x-apex-project` must name one project. Permission checks use the first of
 * those that is present, so a second, different value would run the handler in another project.
 */
function requestProjectsDisagree(req: Request): boolean {
  const resolved = resolveRequestProject(req);
  const named = [
    req.query?.project,
    (req.body as { project?: unknown } | undefined)?.project,
    req.get?.('x-apex-project') ?? req.headers?.['x-apex-project'],
  ];
  return named.some((value) => typeof value === 'string' && value.length > 0 && value !== resolved);
}

/** Reject project-scoped requests that do not name a project. */
const requirePlaybooksProject: express.RequestHandler = async (req, res, next) => {
  try {
    const project = resolveRequestProject(req);
    if (!project) {
      res.status(404).json({ error: 'Not found' });
      return;
    }

    next();
  } catch (error) {
    next(error);
  }
};

router.use(requirePlaybooksProject);

router.get(
  '/spend-policy',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    res.json(await playbookSpendPolicyService.getPolicy(project));
  },
);

router.patch(
  '/spend-policy',
  requirePermission('playbooks:admin'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const { reason, capUsd, enabled: policyEnabled } = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(reason)) {
      res.status(400).json({ error: 'reason is required' });
      return;
    }
    if (capUsd !== undefined && typeof capUsd !== 'string') {
      res.status(400).json({ error: 'capUsd must be a decimal string' });
      return;
    }
    if (policyEnabled !== undefined && typeof policyEnabled !== 'boolean') {
      res.status(400).json({ error: 'enabled must be a boolean' });
      return;
    }
    const actorUserId = getUserId(req);
    if (!actorUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      res.json(await playbookSpendPolicyService.updatePolicy({
        project,
        actorUserId,
        reason,
        ...(capUsd !== undefined ? { capUsd } : {}),
        ...(policyEnabled !== undefined ? { enabled: policyEnabled } : {}),
      }));
    } catch (error) {
      if (
        error instanceof PlaybookSpendPolicyValidationError ||
        error instanceof PlaybookSpendConfigurationError
      ) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

router.get(
  '/templates',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    res.json({ templates: await listPlaybookTemplates(project) });
  },
);

router.get(
  '/templates/:templateKey',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    try {
      res.json(await getPlaybookTemplateDetail(project, req.params.templateKey));
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.post(
  '/templates/:templateKey/install',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const actorUserId = getUserId(req);
    if (!actorUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      await assertTemplatePrerequisites({
        templateKey: req.params.templateKey,
        userId: actorUserId,
        project,
      });
      const installed = await installPlaybookTemplate({
        project,
        templateKey: req.params.templateKey,
        createdByUserId: actorUserId,
        name: typeof (req.body as { name?: unknown } | undefined)?.name === 'string'
          ? (req.body as { name: string }).name
          : undefined,
      });
      res.status(installed.created ? 201 : 200).json(installed.detail);
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

/** Platform admins are super admins. A shared template reaches every project, so only they may change one. */
const requirePlatformAdmin: RequestHandler = (req: Request, res: Response, next: NextFunction): void => {
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (!isSuperAdminRequest(req)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  next();
};
// Sharing is a platform decision: a template reaches every project, so only a platform admin
// (super admin) may publish or remove one. Installing stays a project author action above.
router.post(
  '/definitions/:definitionId/share-as-template',
  requirePlatformAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const actorUserId = getUserId(req);
    if (!actorUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const body = (req.body ?? {}) as { name?: unknown; summary?: unknown };
    if (
      (body.name !== undefined && typeof body.name !== 'string')
      || (body.summary !== undefined && typeof body.summary !== 'string')
    ) {
      res.status(400).json({ error: 'name and summary must be strings' });
      return;
    }
    try {
      const shared = await sharePlaybookAsTemplate({
        project,
        definitionId: req.params.definitionId,
        actorUserId,
        name: body.name as string | undefined,
        summary: body.summary as string | undefined,
      });
      res.status(201).json(shared);
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.delete(
  '/templates/:templateKey',
  requirePlatformAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const actorUserId = getUserId(req);
    if (!actorUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      await archiveSharedTemplate(req.params.templateKey, actorUserId);
      res.status(204).end();
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.post(
  '/definitions/:definitionId/apply-template',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const actorUserId = getUserId(req);
    const body = (req.body ?? {}) as RequestBody;
    if (!actorUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!isNonBlankString(body.templateKey) || typeof body.templateVersion !== 'number') {
      res.status(400).json({ error: 'templateKey and templateVersion are required' });
      return;
    }
    if (!isNonBlankString(body.expectedDraftUpdatedAt)) {
      res.status(400).json({ error: 'expectedDraftUpdatedAt is required' });
      return;
    }
    try {
      await assertTemplatePrerequisites({
        templateKey: body.templateKey,
        userId: actorUserId,
        project,
      });
      res.json(await applyPlaybookTemplate({
        project,
        definitionId: req.params.definitionId,
        templateKey: body.templateKey,
        templateVersion: body.templateVersion,
        expectedDraftUpdatedAt: body.expectedDraftUpdatedAt,
        confirmed: body.confirmed === true,
        actorUserId,
      }));
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.post(
  '/definitions/:definitionId/recommend',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const goal = (req.body ?? {}).goal;
    if (typeof goal !== 'string' || !goal.trim()) {
      res.status(400).json({ error: 'goal is required' });
      return;
    }
    const plan = recommendPlaybookSteps(goal, resolveRequestProject(req));
    console.info('[playbook-recommender]', JSON.stringify({
      event: plan.kind === 'suggestions' ? 'suggest' : 'gap',
      definitionId: req.params.definitionId,
      stepTypes: plan.kind === 'suggestions' ? plan.suggestions.map((item) => item.stepType) : [],
    }));
    res.json(plan);
  },
);

router.post(
  '/definitions/:definitionId/recommend/accept',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const body = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(body.expectedDraftUpdatedAt)) {
      res.status(400).json({ error: 'expectedDraftUpdatedAt is required' });
      return;
    }
    try {
      const detail = await getDefinitionDetail(project, req.params.definitionId);
      const graph = acceptPlaybookRecommendation(detail.draft.graph, body.suggestion);
      const saved = await updateDraft({
        project,
        definitionId: req.params.definitionId,
        name: detail.definition.name,
        description: detail.definition.description,
        graph,
        expectedDraftUpdatedAt: body.expectedDraftUpdatedAt,
      });
      console.info('[playbook-recommender]', JSON.stringify({
        event: 'accept',
        definitionId: req.params.definitionId,
      }));
      res.json(saved);
    } catch (error) {
      if (error instanceof PlaybookRecommendationError) {
        res.status(400).json({ error: error.message });
        return;
      }
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.get(
  '/definitions',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    res.json(await listDefinitions(project));
  }
);

router.post(
  '/definitions',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const { project, name, description, graph } = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (!isNonBlankString(name)) {
      res.status(400).json({ error: 'name is required' });
      return;
    }
    if (description !== undefined && typeof description !== 'string') {
      res.status(400).json({ error: 'description must be a string' });
      return;
    }
    if (!isPlaybookGraph(graph)) {
      res.status(400).json({ error: 'graph must contain valid nodes and edges arrays' });
      return;
    }

    const createdByUserId = getUserId(req);
    if (!createdByUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await createDefinition({
        project,
        name,
        description,
        graph,
        createdByUserId,
      });
      res.status(201).json(result);
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  }
);

router.get(
  '/definitions/:definitionId',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    try {
      res.json(await getDefinitionDetail(project, req.params.definitionId));
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  }
);

router.delete(
  '/definitions/:definitionId',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    try {
      await deleteDefinition(project, req.params.definitionId);
      res.status(204).end();
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  }
);

router.put(
  '/definitions/:definitionId/draft',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const { project, name, description, graph, expectedDraftUpdatedAt } = (req.body ??
      {}) as RequestBody;
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (!isNonBlankString(name)) {
      res.status(400).json({ error: 'name is required' });
      return;
    }
    if (description !== undefined && typeof description !== 'string') {
      res.status(400).json({ error: 'description must be a string' });
      return;
    }
    if (!isPlaybookGraph(graph)) {
      res.status(400).json({ error: 'graph must contain valid nodes and edges arrays' });
      return;
    }
    if (!isNonBlankString(expectedDraftUpdatedAt)) {
      res.status(400).json({ error: 'expectedDraftUpdatedAt is required' });
      return;
    }

    await saveRequestAdoRefreshToken(req);
    try {
      res.json(
        await updateDraft({
          project,
          definitionId: req.params.definitionId,
          name,
          description,
          graph,
          expectedDraftUpdatedAt,
        })
      );
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  }
);

router.post(
  '/definitions/:definitionId/publish',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const { project, expectedDraftUpdatedAt, sampleRunInput } = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (!isNonBlankString(expectedDraftUpdatedAt)) {
      res.status(400).json({ error: 'expectedDraftUpdatedAt is required' });
      return;
    }
    if (sampleRunInput !== undefined && !isPlainRecord(sampleRunInput)) {
      res.status(400).json({ error: 'sampleRunInput must be an object' });
      return;
    }

    const publishedByUserId = getUserId(req);
    if (!publishedByUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    await saveRequestAdoRefreshToken(req);
    try {
      const result = await publishDraft({
        project,
        definitionId: req.params.definitionId,
        publishedByUserId,
        expectedDraftUpdatedAt,
        authoredInBuilder: true,
        ...(isPlainRecord(sampleRunInput) ? { sampleRunInput } : {}),
      });
      res.status(201).json(result);
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  }
);

router.post(
  '/definitions/:definitionId/versions/:versionId/deprecate',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const { project } = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }

    try {
      res.json(
        await deprecateVersion({
          project,
          definitionId: req.params.definitionId,
          versionId: req.params.versionId,
        })
      );
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  }
);

router.get(
  '/step-types',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    const cloudAgentGap = project
      ? await cloudAgentPlaybookSetupGap(project).catch(() => CLOUD_AGENT_SETUP_REASON)
      : null;
    res.json({
      items: listPlaybookStepPaletteItems().map((item) =>
        item.stepType === 'cloud-agent' && cloudAgentGap ? { ...item, unavailableReason: cloudAgentGap } : item,
      ),
    });
  },
);

router.get(
  '/skills',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    const base = await listPlaybookSkillOptions();
    if (!project) {
      res.json({ skills: base });
      return;
    }
    const userId = getUserId(req);
    if (userId) {
      await ensureMaxviewIncidentProjectSkill(project, userId).catch(() => undefined);
    }
    const projectSkills = await listProjectPlaybookSkillOptions(project).catch(() => []);
    const skills = projectSkills.length > 0
      ? [...base, ...projectSkills]
      : [
          ...base,
          {
            path: 'project-skills/none',
            name: 'No project skills yet',
            description: 'Skills this project writes show up here.',
            capabilities: null,
            runnable: false,
            unavailableReason: 'This project has no skills yet.',
            group: 'project' as const,
          },
        ];
    res.json({ skills });
  },
);

router.get(
  '/assignees',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    try {
      res.json({ assignees: await listPlaybookAssignees(project) });
    } catch (error) {
      console.error('[playbooks] assignee list failed:', error);
      res.status(502).json({ error: 'Azure DevOps team members could not be loaded.' });
    }
  },
);

function readSkillCompanions(value: unknown): SkillBundleCompanion[] | undefined {
  if (value == null) return undefined;
  if (!Array.isArray(value)) {
    throw new ProjectPlaybookSkillError('companions must be a list.');
  }
  return value.map((item) => {
    if (!item || typeof item !== 'object') {
      throw new ProjectPlaybookSkillError('Each companion needs a path, content, and classification.');
    }
    const record = item as Record<string, unknown>;
    if (typeof record.path !== 'string' || typeof record.content !== 'string') {
      throw new ProjectPlaybookSkillError('Each companion needs a path and content.');
    }
    if (record.classification !== 'instruction' && record.classification !== 'reference') {
      throw new ProjectPlaybookSkillError('A companion is an instruction or a reference.');
    }
    return { path: record.path, content: record.content, classification: record.classification };
  });
}

router.post(
  '/skills',
  requirePermission('skills:manage'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    const content = (req.body ?? {}).content;
    const userId = getUserId(req);
    if (!project || typeof content !== 'string' || !content.trim() || !userId) {
      res.status(400).json({ error: 'project, content, and a signed-in user are required' });
      return;
    }
    try {
      const companions = readSkillCompanions((req.body ?? {}).companions);
      const saved = await saveProjectPlaybookSkill({ project, content, createdBy: userId, companions });
      res.status(201).json(saved);
    } catch (error) {
      if (error instanceof ProjectPlaybookSkillError || error instanceof PlaybookSkillFrontmatterError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

router.get(
  '/project-skills',
  requireAnyPermission('skills:view', 'skills:manage'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    res.json({ skills: await listProjectSkillLibrary(project) });
  },
);

router.get(
  '/project-skills/tools',
  requireAnyPermission('skills:view', 'skills:manage'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    res.json({ catalog: PLAYBOOK_SKILL_TOOLS, allowed: await listAllowedPlaybookTools(project) });
  },
);

router.get(
  '/connector-writes',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    res.json({ catalog: playbookConnectorWriteOptions(), allowed: await listAllowedConnectorWrites(project) });
  },
);

// Which connector writes a project's playbooks may run is a platform decision.
router.put(
  '/connector-writes',
  requirePlatformAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    const actorUserId = getUserId(req);
    const operations = (req.body ?? {}).operations;
    if (!project || !actorUserId) {
      res.status(400).json({ error: 'project and a signed-in user are required' });
      return;
    }
    if (!Array.isArray(operations) || operations.some((id) => typeof id !== 'string')) {
      res.status(400).json({ error: 'operations must be a list of operation ids.' });
      return;
    }
    try {
      res.json({
        catalog: playbookConnectorWriteOptions(),
        allowed: await setAllowedConnectorWrites({ project, operations, actorUserId }),
      });
    } catch (error) {
      if (error instanceof PlaybookConnectorWriteError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

// Which tools a project's skills may name is a platform decision, like sharing a template.
router.put(
  '/project-skills/tools',
  requirePlatformAdmin,
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    const actorUserId = getUserId(req);
    const tools = (req.body ?? {}).tools;
    if (!project || !actorUserId) {
      res.status(400).json({ error: 'project and a signed-in user are required' });
      return;
    }
    if (!Array.isArray(tools) || tools.some((tool) => typeof tool !== 'string')) {
      res.status(400).json({ error: 'tools must be a list of tool ids.' });
      return;
    }
    try {
      res.json({ catalog: PLAYBOOK_SKILL_TOOLS, allowed: await setAllowedPlaybookTools({ project, tools, actorUserId }) });
    } catch (error) {
      if (error instanceof PlaybookToolAllowListError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

router.get(
  '/project-skills/draft-models',
  requirePermission('skills:manage'),
  async (_req: Request, res: Response): Promise<void> => {
    try {
      res.json({ models: await listSkillDraftModels() });
    } catch (error) {
      console.error('[playbooks] skill draft model list failed:', error);
      res.status(502).json({ error: 'The model list could not be loaded.' });
    }
  },
);

router.post(
  '/project-skills/draft',
  requirePermission('skills:manage'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req);
    const userId = getUserId(req);
    const { title, skillType, request, modelId } = (req.body ?? {}) as Record<string, unknown>;
    if (!project || !userId) {
      res.status(400).json({ error: 'project and a signed-in user are required' });
      return;
    }
    if (typeof title !== 'string' || typeof request !== 'string') {
      res.status(400).json({ error: 'title and request are required' });
      return;
    }
    if (skillType !== 'autonomous' && skillType !== 'interactive') {
      res.status(400).json({ error: 'skillType must be autonomous or interactive' });
      return;
    }
    if (modelId !== undefined && typeof modelId !== 'string') {
      res.status(400).json({ error: 'modelId must be a string' });
      return;
    }
    try {
      res.json(await generateProjectSkillDraft({
        project,
        userId,
        title,
        skillType,
        request,
        ...(typeof modelId === 'string' ? { modelId } : {}),
      }));
    } catch (error) {
      if (error instanceof ProjectSkillDraftError) {
        res.status(400).json({ error: error.message });
        return;
      }
      console.error('[playbooks] skill draft failed:', error);
      res.status(502).json({ error: 'The AI draft could not be generated. Try again.' });
    }
  },
);

router.post(
  '/project-skills/extract-text',
  requirePermission('skills:manage'),
  async (req: Request, res: Response): Promise<void> => {
    const { fileName, base64 } = (req.body ?? {}) as Record<string, unknown>;
    if (typeof fileName !== 'string' || typeof base64 !== 'string' || !fileName.trim()) {
      res.status(400).json({ error: 'fileName and base64 are required' });
      return;
    }
    try {
      res.json(await extractSkillFileText({ fileName: fileName.trim(), base64 }));
    } catch (error) {
      if (error instanceof ProjectSkillDraftError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

/**
 * Every problem in a graph, for the canvas to mark on the steps and connections they are on.
 * Takes the graph in the body, so it also checks edits that are not saved yet.
 */
router.post(
  '/graph/validate',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const { project, graph } = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (!isPlaybookGraph(graph)) {
      res.status(400).json({ error: 'graph must contain valid nodes and edges arrays' });
      return;
    }
    res.json({ issues: collectGraphIssues(graph) });
  },
);

router.post(
  '/graph/validate-connection',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    const { project, graph } = (req.body ?? {}) as RequestBody;
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (!isPlaybookGraph(graph)) {
      res.status(400).json({ error: 'graph must contain valid nodes and edges arrays' });
      return;
    }

    try {
      assertCanvasConnection(graph);
      res.json({ ok: true });
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.get(
  '/definitions/:definitionId/versions/:versionId/layout',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    try {
      res.json(
        await getVersionLayout(project, req.params.definitionId, req.params.versionId)
      );
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.get(
  '/definitions/:definitionId/versions/:versionId/graph',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    try {
      res.json({
        graph: await getVersionGraph(project, req.params.definitionId, req.params.versionId),
      });
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.post(
  '/definitions/:definitionId/dry-run',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    if (requestProjectsDisagree(req)) {
      res.status(400).json({ error: 'project does not match the request project' });
      return;
    }
    const project = resolveRequestProject(req)!;
    const { stubs } = (req.body ?? {}) as RequestBody;
    const stubMap =
      stubs && typeof stubs === 'object' && !Array.isArray(stubs)
        ? (stubs as Record<string, unknown>)
        : {};
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      res.json(
        await dryRunPlaybookDraft({
          project,
          definitionId: req.params.definitionId,
          stubs: stubMap,
          userId,
        })
      );
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

router.get(
  '/runs/:runId/events',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const run = await getRun(project, req.params.runId);
    if (!run) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    await ensurePlaybookRunNotifyListener();
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const unsubscribe = subscribePlaybookRunEvents(req.params.runId, () => {
      res.write(`event: invalidated\ndata: ${JSON.stringify({ runId: req.params.runId })}\n\n`);
    });

    req.on('close', () => {
      unsubscribe();
    });
  },
);

router.put(
  '/definitions/:definitionId/versions/:versionId/layout',
  requirePermission('playbooks:author'),
  async (req: Request, res: Response): Promise<void> => {
    if (requestProjectsDisagree(req)) {
      res.status(400).json({ error: 'project does not match the request project' });
      return;
    }
    const project = resolveRequestProject(req)!;
    const { positions } = (req.body ?? {}) as RequestBody;
    if (
      !positions ||
      typeof positions !== 'object' ||
      Array.isArray(positions)
    ) {
      res.status(400).json({ error: 'positions must be an object' });
      return;
    }

    try {
      res.json(
        await replaceDraftVersionLayout({
          project,
          definitionId: req.params.definitionId,
          versionId: req.params.versionId,
          positions: positions as Record<string, { x: number; y: number }>,
        })
      );
    } catch (error) {
      if (!sendDefinitionError(error, res)) throw error;
    }
  },
);

/**
 * `GET /api/playbooks/runs?project=&limit=` — runs in a project, most recent first.
 *
 * A pass-through, and deliberately dull. TBI-025 (a) requires every field on screen to trace to the
 * projection, and the way that rule breaks is not a decision to break it — it is one convenience
 * added to a route, then another. So this resolves the project, clamps the limit, calls the
 * projection and returns what it got. There is no error path that reads an engine table, because
 * there is no error path that reads anything.
 */
router.get(
  '/runs',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    // Non-null because `requirePlaybooksProject` refuses a request that names no project, and it
    // runs in front of every route on this router.
    const project = resolveRequestProject(req)!;

    const requested = Number.parseInt(String(req.query.limit ?? ''), 10);
    const limit =
      Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_RUN_PAGE) : MAX_RUN_PAGE;

    const filter = req.query.filter;
    if (filter !== undefined && filter !== 'assigned-to-me') {
      res.status(400).json({ error: 'Unknown Playbook run filter.' });
      return;
    }
    if (filter === 'assigned-to-me') {
      const userId = getUserId(req);
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
      res.json(await listRuns(project, limit, userId));
      return;
    }
    res.json(await listRuns(project, limit));
  }
);

/**
 * `GET /api/playbooks/runs/:runId?project=` — one run, its ordered steps and what it waits on.
 *
 * The projection scopes by project in its own query, so a run belonging to another project is
 * indistinguishable from one that does not exist. That is the intended answer rather than a lossy
 * one: telling a caller a run exists but is not theirs is more than the guard established.
 */
router.get(
  '/runs/:runId',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;

    const run = await getRun(project, req.params.runId);
    if (!run) {
      res.status(404).json({ error: 'No such Playbook run in this project.' });
      return;
    }

    res.json(run);
  }
);

router.get(
  '/runs/:runId/steps/:stepRunId/output',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const part = (typeof req.query.part === 'string' ? req.query.part : 'full') as
      PlaybookOutputPart;
    if (!['full', 'reportMd', 'scorecard'].includes(part)) {
      res.status(400).json({ error: 'part must be full, reportMd, or scorecard' });
      return;
    }
    try {
      const result = await getPlaybookStepOutput({
        project,
        runId: req.params.runId,
        stepRunId: req.params.stepRunId,
        part,
      });
      if (part === 'full') {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="playbook-step-${req.params.stepRunId}.json"`
        );
      }
      if (part === 'reportMd' && typeof result.value === 'string') {
        res.type('text/markdown').send(result.value);
        return;
      }
      res.json(result.value);
    } catch (error) {
      if (error instanceof PlaybookStepOutputNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      throw error;
    }
  }
);

router.get(
  '/runs/:runId/steps/:stepRunId/artifact',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    try {
      const artifact = await resolvePlaybookStepExportArtifact({
        project,
        runId: req.params.runId,
        stepRunId: req.params.stepRunId,
      });
      const safeHeaderName = artifact.fileName.replace(/["\\\r\n]/g, '_');
      res.setHeader('Content-Type', artifact.contentType);
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${safeHeaderName}"; filename*=UTF-8''${encodeURIComponent(artifact.fileName)}`,
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Length', String(artifact.sizeBytes));
      res.send(artifact.buffer);
    } catch (error) {
      if (error instanceof PlaybookExportArtifactNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof PlaybookExportArtifactIntegrityError) {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }
  }
);

router.post(
  '/intake-files',
  requirePermission('playbooks:run'),
  (req: Request, res: Response, next: NextFunction): void => {
    intakeUpload.array('files', PLAYBOOK_INTAKE_MAX_FILES)(req, res, (uploadErr: unknown) => {
      if (uploadErr) {
        if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            error: `Each file can be up to ${Math.round(PLAYBOOK_INTAKE_MAX_FILE_BYTES / (1024 * 1024))} MB.`,
          });
          return;
        }
        if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_COUNT') {
          res.status(400).json({
            error: `Upload at most ${PLAYBOOK_INTAKE_MAX_FILES} files per run.`,
          });
          return;
        }
        res.status(400).json({ error: 'Invalid file upload.' });
        return;
      }

      const project = resolveRequestProject(req)!;
      const uploaded = Array.isArray(req.files) ? req.files : [];
      stagePlaybookIntakeFiles({
        project,
        files: uploaded.map((file) => ({
          originalName: file.originalname,
          buffer: file.buffer,
          mimeType: file.mimetype,
        })),
      })
        .then((result) => {
          res.status(201).json(result);
        })
        .catch((error: unknown) => {
          if (error instanceof PlaybookFileInputError) {
            res.status(400).json({ error: error.message });
            return;
          }
          next(error);
        });
    });
  },
);

router.get(
  '/runs/:runId/steps/:stepRunId/activity',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const activity = await getPlaybookStepActivity({
      project: resolveRequestProject(req)!,
      runId: req.params.runId,
      stepRunId: req.params.stepRunId,
    });
    if (!activity) {
      res.status(404).json({ error: 'No such Playbook step in this project.' });
      return;
    }
    res.json(activity);
  }
);

router.get(
  '/runs/:runId/steps/:stepRunId/gate',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const userId = getUserId(req);
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    try {
      res.json(await getGateDetail({
        project,
        runId: req.params.runId,
        stepRunId: req.params.stepRunId,
        userId,
      }));
    } catch (error) {
      if (error instanceof PlaybookGateForbiddenError) {
        res.status(403).json({ error: error.message });
        return;
      }
      if (error instanceof PlaybookGateNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (
        error instanceof PlaybookGateInputRenderError
        || error instanceof PlaybookGateEmptyPoolError
      ) {
        res.status(409).json({ error: error.message, code: error.name });
        return;
      }
      throw error;
    }
  },
);

router.post(
  '/runs',
  requirePermission('playbooks:run'),
  async (req: Request, res: Response): Promise<void> => {
    const { project, definitionId, definitionVersionId, versionPinReason, runInput } = (req.body ??
      {}) as RequestBody;

    if (typeof project !== 'string' || !project.trim()) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (typeof definitionId !== 'string' || !definitionId.trim()) {
      res.status(400).json({ error: 'definitionId is required' });
      return;
    }
    const hasVersionId = definitionVersionId !== undefined;
    const hasPinReason = versionPinReason !== undefined;
    if (hasVersionId !== hasPinReason) {
      res.status(400).json({
        error: 'definitionVersionId and versionPinReason must be provided together',
      });
      return;
    }
    if (hasVersionId && !isNonBlankString(definitionVersionId)) {
      res.status(400).json({ error: 'definitionVersionId must be a non-blank string' });
      return;
    }
    if (hasPinReason && !isNonBlankString(versionPinReason)) {
      res.status(400).json({ error: 'versionPinReason must be a non-blank string' });
      return;
    }
    if (runInput !== undefined && !isPlainRecord(runInput)) {
      res.status(400).json({ error: 'runInput must be an object' });
      return;
    }

    const initiatorUserId = getUserId(req);
    if (!initiatorUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    await saveRequestAdoRefreshToken(req);
    try {
      const result = await startRun({
        project,
        definitionId,
        ...(definitionVersionId !== undefined
          ? { definitionVersionId, versionPinReason: versionPinReason as string }
          : {}),
        ...(isPlainRecord(runInput) ? { runInput } : {}),
        initiatorUserId,
      });
      res.status(201).json(result);
    } catch (error) {
      /*
       * A missing published version is the caller's mistake, not a server fault, and PBI-001 asks
       * for the reason to be named rather than generic — someone hitting this is likely to have
       * forgotten to publish a draft, and the message should say so.
       */
      if (
        error instanceof PlaybookNoPublishedVersionError ||
        error instanceof PlaybookEmptyGraphError ||
        error instanceof PlaybookVersionPinReasonRequiredError
      ) {
        res.status(400).json({ error: error.message });
        return;
      }

      if (
        error instanceof PlaybookDefinitionNotFoundError ||
        error instanceof PlaybookVersionPinNotFoundError
      ) {
        // 404 rather than 403: the permission check already passed for this project, so the caller
        // is allowed to know that no such definition exists in it.
        res.status(404).json({ error: error.message });
        return;
      }

      if (error instanceof PlaybookVersionPinNotPublishedError) {
        res.status(409).json({ error: error.message });
        return;
      }

      if (error instanceof PlaybookSpendCapExceededError) {
        res.status(409).json({
          error: error.message,
          code: error.code,
          currentSpendUsd: error.currentSpendUsd,
          capUsd: error.capUsd,
          requiredPermission: error.requiredPermission,
        });
        return;
      }

      if (error instanceof PlaybookGuardViolationError) {
        // Refused by a structural guard. 400 because the graph or the project's concurrency is the
        // problem, and `kind` lets a caller tell "too many steps" from "too many runs".
        res.status(400).json({ error: error.message, violation: error.violation });
        return;
      }

      throw error;
    }
  }
);

function sendRunActionError(error: unknown, res: Response): boolean {
  if (error instanceof PlaybookRunActionForbiddenError) {
    res.status(403).json({ error: error.message });
    return true;
  }
  if (error instanceof PlaybookRunActionNotFoundError) {
    res.status(404).json({ error: error.message });
    return true;
  }
  if (error instanceof PlaybookRunActionConflictError) {
    res.status(409).json({ error: error.message });
    return true;
  }
  return false;
}

router.post(
  '/runs/:runId/cancel',
  async (req: Request, res: Response): Promise<void> => {
    const { project, reason } = (req.body ?? {}) as RequestBody;
    if (!req.user || !getUserId(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    if (reason !== undefined && typeof reason !== 'string') {
      res.status(400).json({ error: 'reason must be a string' });
      return;
    }

    try {
      res.json(
        await cancelPlaybookRun({
          runId: req.params.runId,
          project,
          actorUserId: getUserId(req)!,
          isSuperAdmin: isSuperAdminRequest(req),
          ...(reason?.trim() ? { reason: reason.trim() } : {}),
        })
      );
    } catch (error) {
      if (!sendRunActionError(error, res)) throw error;
    }
  }
);

router.post(
  '/runs/:runId/steps/:stepRunId/retry',
  async (req: Request, res: Response): Promise<void> => {
    const { project } = (req.body ?? {}) as RequestBody;
    if (!req.user || !getUserId(req)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (!isNonBlankString(project)) {
      res.status(400).json({ error: 'project is required' });
      return;
    }

    try {
      res.json(
        await retryPlaybookStep({
          runId: req.params.runId,
          stepRunId: req.params.stepRunId,
          project,
          actorUserId: getUserId(req)!,
          isSuperAdmin: isSuperAdminRequest(req),
        })
      );
    } catch (error) {
      if (!sendRunActionError(error, res)) throw error;
    }
  }
);

/**
 * `POST /api/playbooks/runs/:runId/steps/:stepRunId/decision` — approve or reject a parked gate.
 *
 * Nested under the run because that is what the caller has: the status view lists runs, and a
 * parked one names the step waiting. It also means the run id is available to check the step
 * belongs to it, rather than trusting a step id from a path that says nothing about its parent.
 *
 * Gated on `playbooks:run` rather than a distinct approval permission. Phase 0 restricts deciding
 * to the run's initiator, enforced in the adapter, so a separate permission would have nobody
 * different to grant it to.
 */
router.post(
  '/runs/:runId/steps/:stepRunId/interactive-turn',
  requirePermission('playbooks:run'),
  async (req: Request, res: Response): Promise<void> => {
    const userId = getUserId(req);
    const message = (req.body ?? {}).message;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (typeof message !== 'string') {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    try {
      await sendInteractiveTurn({
        runId: req.params.runId,
        stepRunId: req.params.stepRunId,
        userId,
        message,
      });
      res.status(202).json({ ok: true });
    } catch (error) {
      if (error instanceof AgentTaskChatError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

router.post(
  '/runs/:runId/steps/:stepRunId/interactive-decision',
  requirePermission('playbooks:run'),
  async (req: Request, res: Response): Promise<void> => {
    const userId = getUserId(req);
    const decision = (req.body ?? {}).decision;
    const feedback = (req.body ?? {}).feedback;
    if (!userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: "decision must be 'approved' or 'rejected'" });
      return;
    }
    if (feedback !== undefined && typeof feedback !== 'string') {
      res.status(400).json({ error: 'feedback must be text' });
      return;
    }
    try {
      const result = await decideInteractiveProposal({
        runId: req.params.runId,
        stepRunId: req.params.stepRunId,
        userId,
        decision,
        ...(typeof feedback === 'string' ? { feedback } : {}),
      });
      if (result.outcome === 'recorded' && result.stepId && decision === 'approved') {
        await advanceRun(req.params.runId, result.stepId);
      }
      res.status(200).json(result);
    } catch (error) {
      if (error instanceof AgentTaskChatError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

router.get(
  '/runs/:runId/steps/:stepRunId/gate/items',
  requirePermission('playbooks:view'),
  async (req: Request, res: Response): Promise<void> => {
    const project = resolveRequestProject(req)!;
    const items = await listGateReviewItemsForRunStep({
      project,
      runId: req.params.runId,
      stepRunId: req.params.stepRunId,
    });
    if (items === null) {
      res.status(404).json({ error: 'No such Playbook step in this project.' });
      return;
    }
    res.json({ reviewItems: items });
  },
);

router.post(
  '/runs/:runId/steps/:stepRunId/decision',
  async (req: Request, res: Response): Promise<void> => {
    const { runId, stepRunId } = req.params;
    const { decision, comment, itemReviews: rawItemReviews } = (req.body ?? {}) as Record<string, unknown>;

    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: "decision must be 'approved' or 'rejected'" });
      return;
    }
    if (comment !== undefined && (typeof comment !== 'string' || comment.length > PLAYBOOK_GATE_NOTE_MAX)) {
      res.status(400).json({ error: `The note must be text of at most ${PLAYBOOK_GATE_NOTE_MAX} characters.` });
      return;
    }

    let itemReviews: ReturnType<typeof validateGateItemDecisions> | undefined;
    if (rawItemReviews !== undefined) {
      try {
        itemReviews = validateGateItemDecisions(rawItemReviews);
      } catch (error) {
        if (error instanceof PlaybookGateItemReviewValidationError) {
          res.status(400).json({ error: error.message });
          return;
        }
        throw error;
      }
    }

    const deciderUserId = getUserId(req);
    if (!deciderUserId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const project = resolveRequestProject(req)!;
      const useProductionGate = await isProductionGateStepRun(stepRunId);
      if (!useProductionGate) {
        const permissions = await getUserPermissions(deciderUserId, project);
        if (!permissions.has('playbooks:run')) {
          res.status(403).json({ error: 'Missing required permission: playbooks:run' });
          return;
        }
      }
      const result = useProductionGate
        ? await decideGate({
            project,
            stepRunId,
            runId,
            userId: deciderUserId,
            decision,
            ...(typeof comment === 'string' ? { comment } : {}),
            ...(itemReviews && itemReviews.length > 0 ? { itemReviews } : {}),
          })
        : await submitApprovalDecision({
            stepRunId,
            runId,
            deciderUserId,
            decision,
            ...(typeof comment === 'string' ? { note: comment } : {}),
            ...(itemReviews && itemReviews.length > 0 ? { itemReviews } : {}),
          });

      /*
       * PBI-004 asks for the next step to be under way before the response returns, so this is
       * awaited rather than left to the sweep — a person who approves a gate and immediately
       * refreshes should see the run moving, not still sitting where they left it.
       *
       * Only on `recorded`. An `already-decided` outcome moved nothing, so whatever did move the
       * step has already advanced the run.
       *
       * `advanceRun` does not throw, which is what makes awaiting it safe here: the decision is
       * already durably recorded, and failing this response would tell the caller their approval
       * did not happen when it did.
       */
      if (result.outcome === 'recorded' && 'stepId' in result && result.stepId) {
        await advanceRun(runId, result.stepId);
      }

      res.status(200).json(result);
    } catch (error) {
      if (error instanceof ApprovalNotPermittedError) {
        res.status(403).json({ error: error.message });
        return;
      }
      if (error instanceof PlaybookGateForbiddenError) {
        res.status(403).json({ error: error.message });
        return;
      }
      if (error instanceof PlaybookGateNotFoundError) {
        res.status(404).json({ error: error.message });
        return;
      }
      if (error instanceof PlaybookGateEmptyPoolError) {
        res.status(409).json({ error: error.message, code: error.name });
        return;
      }

      /*
       * 409 for both: the request is well formed and the caller is allowed to make it, but the
       * step is not in a state where it means anything. Retrying the identical request after the
       * step moves is exactly what a caller should do, which is what separates this from a 400.
       */
      if (
        error instanceof ApprovalNotAwaitingError ||
        error instanceof ApprovalMissingDeadlineError
      ) {
        res.status(409).json({ error: error.message });
        return;
      }

      throw error;
    }
  }
);

export default router;
