import { Router, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { requirePermission, requireGroupMembership } from '../middleware/rbac';
import { AzureDevOpsService } from '../services/azureDevOps';
import { getSkillConfig } from '../services/projectSettingsService';
import { adoWriteForRequest, isAdoUserAuthError } from '../services/adoFactory';
import { createThread } from '../services/chatAgentService';
import * as githubCatalog from '../services/skillCatalogGitHub';
import { transitionWorkItemForPullRequest } from '../services/workItemPrLinkService';
import { buildImplementationPullRequestText } from '../services/implementationDelivery';
import {
  checkoutDefaultBranch,
  checkoutFeatureBranch,
  createFeatureBranch,
  computeDiff,
  pushBranch,
  pushMergedBranch,
  syncWithBase,
  listConflicts,
  writeResolvedFile,
  completeMerge,
  abortMerge,
  getWorkspaceDir,
  cleanupWorkspace,
} from '../services/repoCheckoutService';
import { db } from '../db/drizzle';
import { devSessions, interviews, prds, designDocs, testCases } from '../db/schema';
import { eq, and, inArray, desc } from 'drizzle-orm';
import { injectDevContextFiles } from '../services/devContextService';
import {
  bootstrapDevelopmentDependencies,
  type DependencyBootstrapPhase,
} from '../services/dependencyBootstrapService';
import { isFeatureEnabled } from '../services/featureFlagService';
import { resolveGitRemote, type GitRemote } from '../services/repoCacheService';
import { scheduleStaleDevWorkspaceCleanup } from '../services/devWorkspaceCleanupService';
import {
  activateDevSession,
  touchDevSessionSetup,
} from '../services/devSessionSetupService';
import { getUserEmail, getUserId } from '../utils/requestUser';
import { getAdoTokenForUser } from '../services/adoUserToken';
import type {
  StartDevSessionRequest,
  ApexBacklogGroup,
  BacklogFeatureItem,
} from '../../shared/types/devWorkbench';
import {
  evaluateDevStartEligibility,
  isAppNativeRequirementsProject,
} from '../../shared/types/devWorkbench';
import { isSuperAdminRequest } from '../utils/superAdmin';
import type { ProjectSkillConfig, SkillProvider } from '../../shared/types/projectSettings';
import { logMyWorkSession } from '../services/myWorkSessionLogger';
import { buildLocalDevContext } from '../services/localDevContextService';
import { getApexFeatureContext } from '../services/devWorkbenchFeatureContextService';
import { getMyWorkItemContext } from '../services/myWorkItemContextService';
import {
  MyWorkItemNotFoundError,
  openMyWorkItemChatThread,
  parseMyWorkItemChatRef,
} from '../services/myWorkItemChatService';
import {
  attachCloudAgentEligibility,
  cancelCloudAgentRun,
  steerCloudAgentRun,
  CloudAgentConflictError,
  CloudAgentEligibilityError,
  CloudAgentLaunchError,
  getCloudAgentActivityStream,
  getCloudAgentConversationForUser,
  getCloudAgentContextForUser,
  getCloudAgentRunHistory,
  getCloudAgentRunStatus,
  getImplementationLaunchOptions,
  loadCloudAgentSkillChoices,
  startCloudAgentRun,
} from '../services/cloudAgentService';
import { fetchAvailableModels } from '../services/modelsService';
import { parseCloudAgentLaunchIntent } from '../../shared/utils/cloudAgentLaunch';
import { CLOUD_AGENT_GUIDED_LAUNCH_FLAG, MY_WORK_CLOUD_AGENT_FLAG } from '../../shared/types/featureFlags';
import { startSseHeartbeat, writeSseEvent } from '../utils/sseResponse';
import { listAssignedToUser } from '../services/featureRequestService';

/** ADO System.AssignedTo may be an identity object or a plain display-name string. */
function assignedToDisplayName(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed || null;
  }
  if (raw && typeof raw === 'object') {
    const identity = raw as { displayName?: unknown; uniqueName?: unknown };
    if (typeof identity.displayName === 'string' && identity.displayName.trim()) {
      return identity.displayName.trim();
    }
    if (typeof identity.uniqueName === 'string' && identity.uniqueName.trim()) {
      return identity.uniqueName.trim();
    }
  }
  return null;
}

function sameAssignedToCaller(assignedTo: string | null, callerDisplayName: string): boolean {
  if (!assignedTo) return false;
  return assignedTo.toLowerCase() === callerDisplayName.trim().toLowerCase();
}

/** A feature you do not own is startable when one of your items sits under it. */
async function callerCanStartCloudAgent(
  ado: AzureDevOpsService,
  workItemId: number,
  fields: Record<string, unknown>,
  callerDisplayName: string,
): Promise<boolean> {
  const assignedTo = assignedToDisplayName(fields['System.AssignedTo']);
  if (sameAssignedToCaller(assignedTo, callerDisplayName)) return true;
  if (fields['System.WorkItemType'] !== 'Feature') return false;
  const children = await ado.getFeatureChildren(workItemId);
  return children.some((child) => sameAssignedToCaller(child.assignedTo ?? null, callerDisplayName));
}

const router = Router();

router.use(requirePermission('dev-workbench:view'));
router.use(requireGroupMembership('Developer'));

// GET /workitems?project=<project>
router.get('/workitems', async (req: Request, res: Response) => {
  try {
    const project = req.query.project as string;
    if (!project) {
      res.status(400).json({ error: 'project query parameter is required' });
      return;
    }
    if (isAppNativeRequirementsProject(project)) {
      res.status(400).json({ error: 'This project uses app-native PRD requirements' });
      return;
    }

    const displayName = (req.user as any)?.profile?.displayName;
    if (!displayName) {
      res.status(400).json({ error: 'Could not determine user display name' });
      return;
    }

    const adoService = new AzureDevOpsService(project);
    const items = await adoService.getWorkItemsAssignedToUser(displayName, project, { activeOnly: true });
    const userId = getUserId(req);
    const withEligibility = await attachCloudAgentEligibility(items, {
      userId,
      project,
    });

    res.json(withEligibility);
  } catch (err) {
    console.error('[dev-workbench] getWorkItems failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch assigned work items' });
  }
});

// GET /workitems/:id/context?project= — read-only work item and Feature children
router.get('/workitems/:id/context', async (req: Request, res: Response) => {
  try {
    const project = typeof req.query.project === 'string' ? req.query.project : '';
    const workItemId = Number(req.params.id);
    if (!project) {
      res.status(400).json({ error: 'project query parameter is required' });
      return;
    }
    if (!Number.isSafeInteger(workItemId) || workItemId <= 0) {
      res.status(400).json({ error: 'Invalid work item ID' });
      return;
    }
    if (isAppNativeRequirementsProject(project)) {
      res.status(400).json({ error: 'This project uses app-native PRD requirements' });
      return;
    }

    const context = await getMyWorkItemContext(project, workItemId);
    if (!context) {
      res.status(404).json({ error: 'Work item not found' });
      return;
    }
    res.json(context);
  } catch (err) {
    console.error('[dev-workbench] getWorkItemContext failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch work item context' });
  }
});

// POST /work-item-chat/thread — open or reuse the My Work chat for one row.
// Inherits this router's dev-workbench:view and Developer group checks.
router.post('/work-item-chat/thread', async (req: Request, res: Response) => {
  try {
    const body = req.body as { project?: unknown; ref?: unknown };
    const project = typeof body.project === 'string' ? body.project.trim() : '';
    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }
    const ref = parseMyWorkItemChatRef(body.ref);
    if (!ref) {
      res.status(400).json({ error: 'ref must name an Azure DevOps work item or an app-native feature' });
      return;
    }
    const appNative = isAppNativeRequirementsProject(project);
    if (ref.kind === 'apex-feature' && !appNative) {
      res.status(400).json({ error: 'Feature chat requires an app-native requirements project' });
      return;
    }
    if (ref.kind === 'ado' && appNative) {
      res.status(400).json({ error: 'This project uses app-native PRD requirements' });
      return;
    }

    const result = await openMyWorkItemChatThread({ userId: getUserId(req), project, ref });
    res.status(result.created ? 201 : 200).json(result);
  } catch (err) {
    if (err instanceof MyWorkItemNotFoundError) {
      res.status(404).json({ error: 'Work item not found' });
      return;
    }
    console.error('[dev-workbench] openWorkItemChat failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to open work item chat' });
  }
});

// GET /assigned-backlog?project=<project> — Apex Backlog items assigned to the caller
router.get('/assigned-backlog', async (req: Request, res: Response) => {
  try {
    const project = req.query.project as string;
    if (!project) {
      res.status(400).json({ error: 'project query parameter is required' });
      return;
    }

    const items = await listAssignedToUser(project, getUserId(req));
    res.json(items);
  } catch (err) {
    console.error('[dev-workbench] getAssignedBacklog failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch assigned backlog' });
  }
});

// GET /backlog-features?project=<project> — app-native PRD-sourced feature backlog
router.get('/backlog-features', async (req: Request, res: Response) => {
  try {
    const project = req.query.project as string;
    if (!project) {
      res.status(400).json({ error: 'project query parameter is required' });
      return;
    }
    if (!isAppNativeRequirementsProject(project)) {
      res.status(400).json({ error: 'This project uses Azure DevOps requirements' });
      return;
    }

    // Features belong to whoever owns the design doc on the interview that
    // produced the PRD. The inner join drops PRDs with no interview, and the
    // owner predicate drops PRDs owned by nobody or by someone else — for
    // every caller, super admins included.
    const approvedPrds = await db
      .select({
        id: prds.id,
        title: prds.title,
        backlogJson: prds.backlogJson,
        reviewedAt: prds.reviewedAt,
        updatedAt: prds.updatedAt,
        createdAt: prds.createdAt,
      })
      .from(prds)
      .innerJoin(interviews, eq(prds.interviewId, interviews.id))
      .where(and(
        eq(prds.project, project),
        eq(prds.status, 'approved'),
        eq(interviews.designDocOwnerId, getUserId(req)),
      ));

    const prdIds = approvedPrds.map((prd) => prd.id);
    const docRows = prdIds.length
      ? await db
          .select({
            prdId: designDocs.prdId,
            id: designDocs.id,
            featureIndex: designDocs.featureIndex,
            status: designDocs.status,
          })
          .from(designDocs)
          .where(inArray(designDocs.prdId, prdIds))
      : [];
    const docByPrdFeature = new Map(
      docRows.map((doc) => [`${doc.prdId}:${doc.featureIndex}`, doc]),
    );

    const result: ApexBacklogGroup[] = [];

    for (const prd of approvedPrds) {
      const backlog = prd.backlogJson as any;
      if (!backlog?.epics) continue;

      // Features enter My Work as Ready when the PRD is approved.
      const readyAt = prd.reviewedAt ?? prd.updatedAt ?? prd.createdAt ?? null;

      let globalFeatureIdx = 0;
      const epics: ApexBacklogGroup['epics'] = [];

      for (const epic of backlog.epics) {
        const features: BacklogFeatureItem[] = [];

        for (const feat of epic.features ?? []) {
          const doc = docByPrdFeature.get(`${prd.id}:${globalFeatureIdx}`);
          const items = feat.items ?? [];
          const pbiCount = items.filter((i: any) => i.type === 'PBI' || i.type === 'Product Backlog Item').length;
          const tbiCount = items.filter((i: any) => i.type === 'TBI' || i.type === 'Technical Backlog Item').length;

          features.push({
            featureId: feat.id ?? `FEAT-${String(globalFeatureIdx + 1).padStart(3, '0')}`,
            featureTitle: feat.title ?? 'Untitled Feature',
            featurePriority: feat.priority ?? 'Should',
            epicTitle: epic.title ?? 'Untitled Epic',
            prdId: prd.id,
            prdTitle: prd.title,
            dependsOn: feat.dependsOn ?? [],
            designDocId: doc?.id ?? undefined,
            designDocStatus: doc?.status ?? undefined,
            itemCount: items.length,
            pbiCount,
            tbiCount,
            readyAt,
          });

          globalFeatureIdx++;
        }

        if (features.length > 0) {
          epics.push({ epicTitle: epic.title ?? 'Untitled Epic', features });
        }
      }

      if (epics.length > 0) {
        result.push({ prdId: prd.id, prdTitle: prd.title, readyAt, epics });
      }
    }

    res.json(result);
  } catch (err) {
    console.error('[dev-workbench] getBacklogFeatures failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch backlog features' });
  }
});

// GET /features/:prdId/:featureId/context — lazy app-native feature reference context
router.get('/features/:prdId/:featureId/context', async (req: Request, res: Response) => {
  try {
    const project = req.query.project as string | undefined;
    const { prdId, featureId } = req.params;

    if (!project) {
      res.status(400).json({ error: 'project query parameter is required' });
      return;
    }
    if (!isAppNativeRequirementsProject(project)) {
      res.status(400).json({ error: 'Feature context requires an app-native requirements project' });
      return;
    }
    if (!prdId || !featureId) {
      res.status(400).json({ error: 'prdId and featureId are required' });
      return;
    }

    const context = await getApexFeatureContext(project, prdId, featureId);
    if (!context) {
      res.status(404).json({ error: 'Approved PRD feature context not found' });
      return;
    }

    res.json(context);
  } catch (err) {
    console.error('[dev-workbench] getFeatureContext failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch feature context' });
  }
});

// GET /local-dev-context — assemble an in-memory context pack for local Cursor/VS Code
// (no cloud session, no git clone). Query: project + (workItemId | prdId+featureId).
router.get('/local-dev-context', async (req: Request, res: Response) => {
  try {
    const project = req.query.project as string | undefined;
    const workItemIdRaw = req.query.workItemId as string | undefined;
    const prdId = req.query.prdId as string | undefined;
    const featureId = req.query.featureId as string | undefined;

    if (!project) {
      res.status(400).json({ error: 'project query parameter is required' });
      return;
    }

    let workItemId: number | undefined;
    if (workItemIdRaw !== undefined && workItemIdRaw !== '') {
      workItemId = Number(workItemIdRaw);
      if (!Number.isFinite(workItemId) || workItemId <= 0) {
        res.status(400).json({ error: 'workItemId must be a positive number' });
        return;
      }
    }

    const payload = await buildLocalDevContext({
      project,
      workItemId,
      prdId,
      featureId,
    });
    res.json(payload);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status === 400 || status === 404) {
      res.status(status).json({ error: (err as Error).message });
      return;
    }
    console.error('[dev-workbench] local-dev-context failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to build local development context' });
  }
});

// POST /features/start-local — mark an app-native feature In Progress for local development
// by inserting a synthetic in_progress session (no cloud workspace / chat thread).
router.post('/features/start-local', async (req: Request, res: Response) => {
  try {
    const { prdId, featureId, project } = req.body as { prdId: string; featureId: string; project: string };
    if (!prdId || !featureId || !project) {
      res.status(400).json({ error: 'prdId, featureId, and project are required' });
      return;
    }
    if (!isAppNativeRequirementsProject(project)) {
      res.status(400).json({ error: 'Local PRD feature development requires an app-native requirements project' });
      return;
    }

    const userId = getUserId(req);

    const completed = await db.query.devSessions.findFirst({
      where: and(
        eq(devSessions.project, project),
        eq(devSessions.prdId, prdId),
        eq(devSessions.featureId, featureId),
        eq(devSessions.status, 'completed'),
        eq(devSessions.authorId, userId),
      ),
    });
    if (completed) {
      res.json({ ok: true, sessionId: completed.id, status: 'completed' as const });
      return;
    }

    const active = await db.query.devSessions.findFirst({
      where: and(
        eq(devSessions.project, project),
        eq(devSessions.prdId, prdId),
        eq(devSessions.featureId, featureId),
        eq(devSessions.authorId, userId),
        inArray(devSessions.status, ['setting_up', 'in_progress', 'conflict']),
      ),
    });
    if (active) {
      res.json({ ok: true, sessionId: active.id, status: active.status });
      return;
    }

    const sessionId = uuidv4();
    const now = new Date().toISOString();

    await db.insert(devSessions).values({
      id: sessionId,
      project,
      authorId: userId,
      prdId,
      featureId,
      status: 'in_progress',
      createdAt: now,
      updatedAt: now,
    });

    res.json({ ok: true, sessionId, status: 'in_progress' as const });
  } catch (err) {
    console.error('[dev-workbench] startLocalFeature failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to mark feature as in progress' });
  }
});

// POST /features/complete — mark a feature as complete by inserting a synthetic
// completed session, which unblocks any downstream features that depend on it.
// Allowed from Ready or In Progress (Start Local / Start Development not required).
router.post('/features/complete', async (req: Request, res: Response) => {
  try {
    const { prdId, featureId, project } = req.body as { prdId: string; featureId: string; project: string };
    if (!prdId || !featureId || !project) {
      res.status(400).json({ error: 'prdId, featureId, and project are required' });
      return;
    }
    if (!isAppNativeRequirementsProject(project)) {
      res.status(400).json({ error: 'Feature completion requires an app-native requirements project' });
      return;
    }

    const userId = getUserId(req);
    const now = new Date().toISOString();

    // Completion belongs to one user's exact PRD feature. Keep every read and
    // write scoped to the same identity so another feature, PRD, project, or
    // developer cannot satisfy or receive this transition.
    const existing = await db.query.devSessions.findFirst({
      where: and(
        eq(devSessions.project, project),
        eq(devSessions.authorId, userId),
        eq(devSessions.prdId, prdId),
        eq(devSessions.featureId, featureId),
        eq(devSessions.status, 'completed'),
      ),
    });

    if (existing) {
      res.json({ ok: true, sessionId: existing.id });
      return;
    }

    // Prefer promoting an active session (cloud or local) to completed.
    const active = await db.query.devSessions.findFirst({
      where: and(
        eq(devSessions.project, project),
        eq(devSessions.authorId, userId),
        eq(devSessions.prdId, prdId),
        eq(devSessions.featureId, featureId),
        inArray(devSessions.status, ['setting_up', 'in_progress', 'conflict']),
      ),
    });

    if (active) {
      await db
        .update(devSessions)
        .set({ status: 'completed', updatedAt: now })
        .where(and(
          eq(devSessions.id, active.id),
          eq(devSessions.project, project),
          eq(devSessions.authorId, userId),
          eq(devSessions.prdId, prdId),
          eq(devSessions.featureId, featureId),
          inArray(devSessions.status, ['setting_up', 'in_progress', 'conflict']),
        ));
      res.json({ ok: true, sessionId: active.id });
      return;
    }

    const sessionId = uuidv4();

    await db.insert(devSessions).values({
      id: sessionId,
      project,
      authorId: userId,
      prdId,
      featureId,
      status: 'completed',
      createdAt: now,
      updatedAt: now,
    });

    res.json({ ok: true, sessionId });
  } catch (err) {
    console.error('[dev-workbench] completeFeature failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to mark feature as complete' });
  }
});

// POST /start — creates a session record immediately, then clones + sets up the thread async
router.post('/start', async (req: Request, res: Response) => {
  try {
    const {
      workItemId,
      project,
      model,
      prdId,
      featureId,
    } = req.body as StartDevSessionRequest;

    if (!project) {
      res.status(400).json({ error: 'project is required' });
      return;
    }

    const hasAdoPath = !!workItemId;
    const hasApexPath = !!prdId && !!featureId;
    const sourcePathCount = [hasAdoPath, hasApexPath].filter(Boolean).length;

    if (sourcePathCount !== 1) {
      res.status(400).json({
        error: 'Exactly one source is required: workItemId or prdId + featureId',
      });
      return;
    }
    if ((prdId && !featureId) || (!prdId && featureId)) {
      res.status(400).json({ error: 'prdId and featureId must be provided together' });
      return;
    }
    // Gate ADO work items: non-admins may only start APEX-generated Features in
    // an allowed state (so the required design docs are present); super admins
    // ("platform admins") bypass the type/origin restriction and are limited only
    // by state. Defense-in-depth behind the disabled button; fail-open on a
    // transient ADO lookup error (the UI already gates, and the async setup +
    // resolver still apply).
    if (hasAdoPath) {
      try {
        const stateService = new AzureDevOpsService(project);
        const wiResult = await stateService.queryWorkItemsByWiql({
          wiql: `SELECT [System.Id],[System.State],[System.WorkItemType],[System.Tags] FROM WorkItems WHERE [System.Id] = ${workItemId}`,
          fields: ['System.Id', 'System.State', 'System.WorkItemType', 'System.Tags'],
        });
        const fields = wiResult.items[0]?.fields;
        if (fields) {
          const eligibility = evaluateDevStartEligibility(
            {
              state: (fields['System.State'] ?? '') as string,
              workItemType: (fields['System.WorkItemType'] ?? '') as string,
              tags: (fields['System.Tags'] ?? '') as string,
            },
            { isSuperAdmin: isSuperAdminRequest(req) },
          );
          if (!eligibility.allowed) {
            res.status(403).json({ error: eligibility.reason ?? 'Start Development is not available for this work item.' });
            return;
          }
        }
      } catch (gateErr) {
        console.warn('[dev-workbench] work item start pre-check failed (non-fatal):', (gateErr as Error).message);
      }
    }

    const userId = getUserId(req);
    const sessionId = uuidv4();
    const dependencyBootstrapEnabled = await isFeatureEnabled(
      'dev-dependency-bootstrap',
      { userId, project },
    );
    const prepareDependencies = dependencyBootstrapEnabled
      ? (workspaceDir: string) =>
          bootstrapDevelopmentDependencies(workspaceDir, {
            onPhase: (phase, detail) =>
              recordSetupPhase(sessionId, phase, detail),
          })
      : async (_workspaceDir: string) => {
          await recordSetupPhase(
            sessionId,
            'dependencies_skipped',
            'Server dependency bootstrap is disabled for this session; the agent may install dependencies as needed',
          );
        };
    const completedDependencySetup = dependencyBootstrapEnabled
      ? {
          setupPhase: 'dependencies_ready' as const,
          setupDetail:
            'Package-manager-aware development dependencies are ready',
        }
      : {
          setupPhase: 'dependencies_skipped' as const,
          setupDetail:
            'Server dependency bootstrap was disabled; the agent may install dependencies as needed',
        };

    await db.transaction(async (tx) => {
      await tx.insert(devSessions).values({
        id: sessionId,
        workItemId: workItemId ?? null,
        project,
        authorId: userId,
        prdId: prdId ?? null,
        featureId: featureId ?? null,
        status: 'setting_up',
      });
    });

    logMyWorkSession('session.created', {
      sessionId,
      project,
      status: 'setting_up',
      source: hasApexPath ? 'apex_backlog' : 'ado',
      workItemId: workItemId ?? null,
      prdId: prdId ?? null,
      featureId: featureId ?? null,
      dependencyBootstrapEnabled,
    });
    scheduleStaleDevWorkspaceCleanup();
    res.json({ sessionId });

    // Async setup — clone repo, create branch, create chat thread
    (async () => {
      try {
        const skillConfig = await getSkillConfig(project);
        const developmentSkillPath = skillConfig?.developmentSkillPath ?? undefined;
        const developmentModel = model ?? skillConfig?.developmentModel ?? undefined;
        const { provider, repo, baseBranch } = await resolveCheckoutContext(
          skillConfig,
          project,
        );
        const remote = resolveGitRemote(provider, project, repo);

        if (hasApexPath) {
          // Apex PRD-sourced path — skip ADO
          const prdRow = await db.query.prds.findFirst({ where: eq(prds.id, prdId!) });
          let featureTitle = featureId!;
          if (prdRow?.backlogJson) {
            const backlog = prdRow.backlogJson as any;
            for (const epic of backlog.epics ?? []) {
              for (const feat of epic.features ?? []) {
                if (feat.id === featureId) {
                  featureTitle = feat.title ?? featureId!;
                }
              }
            }
          }

          const kebabTitle = featureTitle
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '')
            .slice(0, 40);

          console.log(
            `[dev-workbench] setup phase=workspace-start session=${sessionId} ` +
            `repo=${provider}/${repo} baseBranch=${baseBranch}`,
          );
          const workspaceDir = await checkoutDefaultBranch({
            project,
            repo,
            branch: baseBranch,
            sessionId,
            provider,
          });
          console.log(`[dev-workbench] setup phase=workspace-ready session=${sessionId}`);

          const branchName = `feature/apex-${featureId!.toLowerCase()}-${kebabTitle}`;
          await checkoutFeatureBranch(workspaceDir, branchName, baseBranch, remote);
          console.log(
            `[dev-workbench] setup phase=branch-ready session=${sessionId} branch=${branchName}`,
          );

          await injectDevContextFiles(workspaceDir, prdId!, featureId!);
          await prepareDependencies(workspaceDir);

          if (!await touchDevSessionSetup(sessionId)) {
            throw new Error('Development session setup expired before agent initialization.');
          }
          const thread = await createThread(userId, {
            project,
            agentModule: 'development',
            repo,
            branch: branchName,
            skillBranch: baseBranch,
            skillProvider: provider,
            skillPath: developmentSkillPath,
            model: developmentModel,
            mode: 'development',
          }, {
            workspaceDirOverride: workspaceDir,
            dependenciesPrepared: dependencyBootstrapEnabled,
          });

          if (!await activateDevSession(sessionId, {
            chatThreadId: thread.id,
            branchName,
            ...completedDependencySetup,
            setupProgressAt: new Date().toISOString(),
          })) {
            throw new Error('Development session setup expired before activation.');
          }

          logMyWorkSession('session.ready', {
            sessionId,
            threadId: thread.id,
            project,
            branch: branchName,
            status: 'in_progress',
            provider,
            source: 'apex_backlog',
          });
          console.log('[dev-workbench] apex session ready:', sessionId);
        } else {
          // Existing ADO path
          const adoService = new AzureDevOpsService(project);

          let workItemTitle = `wi-${workItemId}`;
          let workItemType = '';
          try {
            const wiResult = await adoService.queryWorkItemsByWiql({
              wiql: `SELECT [System.Id],[System.Title],[System.WorkItemType] FROM WorkItems WHERE [System.Id] = ${workItemId}`,
              fields: ['System.Id', 'System.Title', 'System.WorkItemType'],
            });
            const firstItem = wiResult.items[0];
            if (firstItem?.fields?.['System.Title']) {
              workItemTitle = firstItem.fields['System.Title'] as string;
            }
            if (firstItem?.fields?.['System.WorkItemType']) {
              workItemType = firstItem.fields['System.WorkItemType'] as string;
            }
          } catch {
            // Non-fatal — fall back to numeric slug
          }

          console.log(
            `[dev-workbench] setup phase=workspace-start session=${sessionId} ` +
            `repo=${provider}/${repo} baseBranch=${baseBranch}`,
          );
          const workspaceDir = await checkoutDefaultBranch({
            project,
            repo,
            branch: baseBranch,
            sessionId,
            provider,
          });
          console.log(`[dev-workbench] setup phase=workspace-ready session=${sessionId}`);

          const branchName = await createFeatureBranch(
            workspaceDir,
            workItemId!,
            workItemTitle,
            baseBranch,
            remote,
          );
          console.log(
            `[dev-workbench] setup phase=branch-ready session=${sessionId} branch=${branchName}`,
          );

          // Inject design-doc attachments from the Feature work item (Gap 4 fix).
          try {
            await injectAdoAttachments(adoService, workItemId!, workItemTitle, workspaceDir);
          } catch (attachErr) {
            console.warn('[dev-workbench] attachment injection failed (non-fatal):', (attachErr as Error).message);
          }

          try {
            await adoService.setWorkItemState(workItemId!, 'In Progress');
          } catch (adoErr) {
            console.warn('[dev-workbench] setWorkItemState(In Progress) failed (non-fatal):', (adoErr as Error).message);
          }

          // Features have their child PBIs/TBIs/Bugs carry the working state.
          // Move not-yet-started children into "In Progress" alongside the Feature.
          if (workItemType === 'Feature') {
            await cascadeChildStates(adoService, workItemId!, ['New', 'Approved', 'Committed'], 'In Progress');
          }

          await prepareDependencies(workspaceDir);

          if (!await touchDevSessionSetup(sessionId)) {
            throw new Error('Development session setup expired before agent initialization.');
          }
          const thread = await createThread(userId, {
            project,
            agentModule: 'development',
            repo,
            branch: branchName,
            skillBranch: baseBranch,
            skillProvider: provider,
            skillPath: developmentSkillPath,
            model: developmentModel,
            mode: 'development',
            workItemId,
          }, {
            workspaceDirOverride: workspaceDir,
            dependenciesPrepared: dependencyBootstrapEnabled,
          });

          if (!await activateDevSession(sessionId, {
            chatThreadId: thread.id,
            branchName,
            ...completedDependencySetup,
            setupProgressAt: new Date().toISOString(),
          })) {
            throw new Error('Development session setup expired before activation.');
          }

          logMyWorkSession('session.ready', {
            sessionId,
            threadId: thread.id,
            project,
            branch: branchName,
            status: 'in_progress',
            provider,
            source: 'ado',
          });
          console.log('[dev-workbench] session ready:', sessionId);
        }
      } catch (err) {
        const message = (err as Error).message;
        console.error('[dev-workbench] async setup failed:', message);
        console.error('[dev-workbench] stack:', (err as Error).stack);
        logMyWorkSession('session.setup_failed', {
          sessionId,
          project,
          status: 'failed',
          error: message,
        }, 'error');
        try {
          cleanupWorkspace(sessionId);
        } catch (cleanupErr) {
          console.warn(
            '[dev-workbench] failed setup workspace cleanup failed (non-fatal):',
            (cleanupErr as Error).message,
          );
        }
        await db
          .update(devSessions)
          .set({
            status: 'failed',
            setupError: message,
            setupPhase: 'dependencies_failed',
            setupDetail: sanitizeSetupDetail(message),
            setupProgressAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          })
          .where(and(
            eq(devSessions.id, sessionId),
            eq(devSessions.status, 'setting_up'),
          ));
      }
    })();
  } catch (err) {
    const message = (err as Error).message;
    console.error('[dev-workbench] start session failed:', message);
    const status = (err as Error & { status?: number }).status ?? 500;
    res.status(status).json({ error: status === 500 ? `Failed to start development session: ${message}` : message });
  }
});

// GET /cloud-agent/launch-options — recommended skill and model before start
router.get('/cloud-agent/launch-options', async (req: Request, res: Response) => {
  try {
    const project = typeof req.query.project === 'string' ? req.query.project : '';
    const workItemId = Number(req.query.workItemId);
    if (!project || !Number.isInteger(workItemId)) {
      res.status(400).json({ error: 'workItemId and project are required' });
      return;
    }
    const userId = getUserId(req);
    const enabled = await isFeatureEnabled(CLOUD_AGENT_GUIDED_LAUNCH_FLAG, { userId, project });
    // @feature-flag:cloud-agent-guided-launch start winner=enabled
    if (!enabled) {
      // @feature-flag:cloud-agent-guided-launch disabled-start
      res.status(404).json({ error: 'Not found' });
      return;
      // @feature-flag:cloud-agent-guided-launch disabled-end
    }

    // @feature-flag:cloud-agent-guided-launch enabled-start
    const cloudEnabled = await isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, { userId, project });
    if (!cloudEnabled) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const stateService = new AzureDevOpsService(project);
    const wiResult = await stateService.queryWorkItemsByWiql({
      wiql: `SELECT [System.Id],[System.WorkItemType] FROM WorkItems WHERE [System.Id] = ${workItemId}`,
      fields: ['System.Id', 'System.WorkItemType'],
    });
    const workItemType = (wiResult.items[0]?.fields?.['System.WorkItemType'] ?? '') as string;
    if (!workItemType) {
      res.status(404).json({ error: 'Work item not found' });
      return;
    }
    const [skills, models] = await Promise.all([
      loadCloudAgentSkillChoices(project),
      fetchAvailableModels().catch(() => []),
    ]);
    const options = await getImplementationLaunchOptions({
      userId,
      project,
      workItemId,
      workItemType,
      skills,
      models,
    });
    res.json(options);
    // @feature-flag:cloud-agent-guided-launch enabled-end
    // @feature-flag:cloud-agent-guided-launch end
  } catch (err) {
    console.error('[dev-workbench] cloud-agent launch options failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to load Cloud Agent launch options' });
  }
});

// POST /cloud-agent/start — enqueue a Cloud Agent implementation run
router.post('/cloud-agent/start', async (req: Request, res: Response) => {
  try {
    const body = req.body as {
      workItemId?: number;
      project?: string;
      intent?: unknown;
      sourceRunId?: unknown;
      skillPath?: unknown;
      model?: unknown;
      customPrompt?: unknown;
    };
    const { workItemId, project } = body;
    if (!project || !workItemId) {
      res.status(400).json({ error: 'workItemId and project are required' });
      return;
    }
    const userId = getUserId(req);
    const enabled = await isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, { userId, project });
    // @feature-flag:my-work-cloud-agent start winner=enabled
    if (!enabled) {
      // @feature-flag:my-work-cloud-agent disabled-start
      res.status(404).json({ error: 'Not found' });
      return;
      // @feature-flag:my-work-cloud-agent disabled-end
    }

    // @feature-flag:my-work-cloud-agent enabled-start
    if (isAppNativeRequirementsProject(project)) {
      res.status(403).json({
        error: 'Cloud Development is only available on Azure DevOps-configured projects.',
      });
      return;
    }

    const displayName = (req.user as any)?.profile?.displayName as string | undefined;
    if (!displayName) {
      res.status(400).json({ error: 'Could not determine user display name' });
      return;
    }

    const stateService = new AzureDevOpsService(project);
    const wiResult = await stateService.queryWorkItemsByWiql({
      wiql: `SELECT [System.Id],[System.Title],[System.State],[System.WorkItemType],[System.Tags],[System.AssignedTo] FROM WorkItems WHERE [System.Id] = ${workItemId}`,
      fields: ['System.Id', 'System.Title', 'System.State', 'System.WorkItemType', 'System.Tags', 'System.AssignedTo'],
    });
    const fields = wiResult.items[0]?.fields;
    if (!fields) {
      res.status(404).json({ error: 'Work item not found' });
      return;
    }

    const canStart = await callerCanStartCloudAgent(stateService, workItemId, fields, displayName);
    if (!canStart) {
      res.status(403).json({
        error: 'You can only start Cloud Development on work items assigned to you.',
      });
      return;
    }

    const adoUserToken = await getAdoTokenForUser(req);
    if (!adoUserToken) {
      console.warn('[cloud-agent] no developer Azure DevOps token; the pull request will be opened by the service account');
    }
    const launchChooser = await isFeatureEnabled(CLOUD_AGENT_GUIDED_LAUNCH_FLAG, { userId, project });
    const intent = parseCloudAgentLaunchIntent(body.intent);
    if (!intent) {
      res.status(400).json({ error: 'intent must be start, resume, or retry' });
      return;
    }
    const sourceRunId = typeof body.sourceRunId === 'string' && body.sourceRunId.trim()
      ? body.sourceRunId.trim()
      : undefined;
    const [skills, models] = launchChooser
      ? await Promise.all([
        loadCloudAgentSkillChoices(project),
        fetchAvailableModels().catch(() => []),
      ])
      : [[], []];
    const result = await startCloudAgentRun({
      userId,
      project,
      workItemId,
      workItemTitle: (fields['System.Title'] ?? `Work item ${workItemId}`) as string,
      initiatorName: displayName,
      initiatorEmail: getUserEmail(req),
      adoUserToken,
      item: {
        state: (fields['System.State'] ?? '') as string,
        workItemType: (fields['System.WorkItemType'] ?? '') as string,
        tags: (fields['System.Tags'] ?? '') as string,
      },
      customPrompt: body.customPrompt,
      intent,
      ...(sourceRunId ? { sourceRunId } : {}),
      ...(launchChooser ? {
        launchChooser: true,
        skillPath: typeof body.skillPath === 'string' ? body.skillPath : undefined,
        model: typeof body.model === 'string' ? body.model : undefined,
        availableSkills: skills,
        allowedModelIds: models.map((model) => model.id),
      } : {}),
    });
    res.json(result);
    // @feature-flag:my-work-cloud-agent enabled-end
    // @feature-flag:my-work-cloud-agent end
  } catch (err) {
    if (err instanceof CloudAgentEligibilityError) {
      res.status(403).json({ error: err.reason });
      return;
    }
    if (err instanceof CloudAgentLaunchError) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (err instanceof CloudAgentConflictError) {
      res.status(409).json({ error: err.message });
      return;
    }
    console.error('[dev-workbench] cloud-agent start failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to start Cloud Development' });
  }
});

// GET /sessions/:id/cloud-agent/stream — replay and follow the Cursor SDK run stream
router.get('/sessions/:id/cloud-agent/stream', async (req: Request, res: Response) => {
  let iterator: AsyncIterator<unknown> | null = null;
  let stopHeartbeat: (() => void) | null = null;
  let closed = false;

  req.on('close', () => {
    closed = true;
    stopHeartbeat?.();
    void iterator?.return?.();
  });

  try {
    const expectedRunId = typeof req.query.runId === 'string' ? req.query.runId : undefined;
    const stream = await getCloudAgentActivityStream(
      req.params.id,
      getUserId(req),
      expectedRunId,
      undefined,
      await getAdoTokenForUser(req),
    );
    iterator = stream[Symbol.asyncIterator]();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    stopHeartbeat = startSseHeartbeat(res);

    while (!closed) {
      const next = await iterator.next();
      if (next.done) break;
      if (!writeSseEvent(res, { type: 'activity', event: next.value })) break;
    }
    if (!closed) {
      writeSseEvent(res, { type: 'stream_end' });
      res.end();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cloud Agent activity stream failed';
    if (res.headersSent) {
      writeSseEvent(res, { type: 'stream_error', error: message });
      res.end();
    } else {
      const status = (err as Error & { status?: number }).status ?? 500;
      res.status(status).json({
        error: status === 500 ? 'Failed to stream Cloud Agent activity' : message,
      });
    }
  } finally {
    stopHeartbeat?.();
  }
});

// POST /sessions/:id/cloud-agent/steer — send a message into the running Cloud Agent run
const MAX_STEER_PROMPT_CHARS = 4000;
router.post('/sessions/:id/cloud-agent/steer', async (req: Request, res: Response) => {
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  if (!prompt || prompt.length > MAX_STEER_PROMPT_CHARS) {
    res.status(400).json({ error: `Message must be 1-${MAX_STEER_PROMPT_CHARS} characters` });
    return;
  }
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);
    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const enabled = await isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, {
      userId,
      project: session.project,
    });
    // @feature-flag:my-work-cloud-agent start winner=enabled
    if (!enabled) {
      // @feature-flag:my-work-cloud-agent disabled-start
      res.status(404).json({ error: 'Not found' });
      return;
      // @feature-flag:my-work-cloud-agent disabled-end
    }
    // @feature-flag:my-work-cloud-agent enabled-start
    const result = await steerCloudAgentRun(sessionId, userId, prompt);
    res.json(result);
    // @feature-flag:my-work-cloud-agent enabled-end
    // @feature-flag:my-work-cloud-agent end
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (err instanceof CloudAgentConflictError) {
      res.status(409).json({ error: err.message });
      return;
    }
    console.error('[dev-workbench] cloud-agent steer failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to send to the Cloud Agent run' });
  }
});

// POST /sessions/:id/cloud-agent/cancel
router.post('/sessions/:id/cloud-agent/cancel', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);
    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    const enabled = await isFeatureEnabled(MY_WORK_CLOUD_AGENT_FLAG, {
      userId,
      project: session.project,
    });
    // @feature-flag:my-work-cloud-agent start winner=enabled
    if (!enabled) {
      // @feature-flag:my-work-cloud-agent disabled-start
      res.status(404).json({ error: 'Not found' });
      return;
      // @feature-flag:my-work-cloud-agent disabled-end
    }
    // @feature-flag:my-work-cloud-agent enabled-start
    const result = await cancelCloudAgentRun(sessionId, userId);
    res.json(result);
    // @feature-flag:my-work-cloud-agent enabled-end
    // @feature-flag:my-work-cloud-agent end
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    if (err instanceof CloudAgentConflictError) {
      res.status(409).json({ error: err.message });
      return;
    }
    console.error('[dev-workbench] cloud-agent cancel failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to cancel Cloud Development' });
  }
});

/**
 * Statuses the My Work board lists. 'failed' is included because the row reads
 * its cloud run off this payload — omitting it resets the card to "Start cloud
 * agent" and hides the branch, the error, and the run history.
 */
export const BOARD_SESSION_STATUSES = [
  'setting_up',
  'in_progress',
  'conflict',
  'closed',
  'completed',
  'failed',
] as const;

// GET /sessions — sessions the board can render for the current user
router.get('/sessions', async (req: Request, res: Response) => {
  try {
    const userId = getUserId(req);
    const project = req.query.project as string | undefined;

    const conditions = [
      eq(devSessions.authorId, userId),
      inArray(devSessions.status, [...BOARD_SESSION_STATUSES]),
    ];
    if (project) conditions.push(eq(devSessions.project, project));

    const rows = await db
      .select({
        id: devSessions.id,
        workItemId: devSessions.workItemId,
        chatThreadId: devSessions.chatThreadId,
        branchName: devSessions.branchName,
        status: devSessions.status,
        prUrl: devSessions.prUrl,
        createdAt: devSessions.createdAt,
        updatedAt: devSessions.updatedAt,
        prdId: devSessions.prdId,
        featureId: devSessions.featureId,
        leftoverWork: devSessions.leftoverWork,
      })
      .from(devSessions)
      .where(and(...conditions))
      .orderBy(desc(devSessions.createdAt));

    const adoUserToken = await getAdoTokenForUser(req);
    const withRuns = await Promise.all(rows.map(async (row) => ({
      ...row,
      cloudAgentRun: await getCloudAgentRunStatus(row.id, userId, undefined, adoUserToken),
    })));

    res.json(withRuns);
  } catch (err) {
    console.error('[dev-workbench] getSessions failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch sessions' });
  }
});

// GET /sessions/:id — poll a single session's status
router.get('/sessions/:id', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    res.json({
      id: session.id,
      workItemId: session.workItemId,
      chatThreadId: session.chatThreadId,
      branchName: session.branchName,
      status: session.status,
      setupError: session.setupError,
      setupPhase: session.setupPhase,
      setupDetail: session.setupDetail,
      setupProgressAt: session.setupProgressAt,
      prUrl: session.prUrl,
      branchPushed: session.branchPushed ?? false,
      createdAt: session.createdAt,
      prdId: session.prdId,
      featureId: session.featureId,
      cloudAgentRun: await getCloudAgentRunStatus(
        session.id,
        userId,
        undefined,
        await getAdoTokenForUser(req),
      ),
      leftoverWork: session.leftoverWork ?? null,
    });
  } catch (err) {
    console.error('[dev-workbench] getSession failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch session' });
  }
});

// GET /sessions/:id/cloud-agent/runs — durable run and PR history for the drawer
router.get('/sessions/:id/cloud-agent/runs', async (req: Request, res: Response) => {
  try {
    const runs = await getCloudAgentRunHistory(req.params.id, getUserId(req));
    res.json(runs);
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    console.error('[dev-workbench] cloud-agent run history failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to fetch Cloud Agent run history' });
  }
});

// GET /cloud-agents/:cloudAgentId/conversation — chat of a Cursor cloud agent this user started
router.get('/cloud-agents/:cloudAgentId/conversation', async (req: Request, res: Response) => {
  try {
    const runs = await getCloudAgentConversationForUser(getUserId(req), req.params.cloudAgentId);
    res.json(runs);
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ error: 'Cloud Agent not found' });
      return;
    }
    console.error('[dev-workbench] cloud-agent conversation failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to read Cloud Agent conversation' });
  }
});

// GET /cloud-agents/:cloudAgentId/context — readable, copyable summary of that agent's work
router.get('/cloud-agents/:cloudAgentId/context', async (req: Request, res: Response) => {
  try {
    res.json(await getCloudAgentContextForUser(getUserId(req), req.params.cloudAgentId));
  } catch (err) {
    const status = (err as Error & { status?: number }).status;
    if (status === 404) {
      res.status(404).json({ error: 'Cloud Agent not found' });
      return;
    }
    console.error('[dev-workbench] cloud-agent context failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to build Cloud Agent context' });
  }
});

// POST /sessions/:id/close — mark session closed and clean up workspace
router.post('/sessions/:id/close', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    await db
      .update(devSessions)
      .set({ status: 'closed', updatedAt: new Date().toISOString() })
      .where(eq(devSessions.id, sessionId));

    logMyWorkSession('session.closed', {
      sessionId,
      threadId: session.chatThreadId,
      project: session.project,
      branch: session.branchName,
      status: 'closed',
    });
    try {
      cleanupWorkspace(sessionId);
    } catch (cleanupErr) {
      console.warn('[dev-workbench] workspace cleanup failed (non-fatal):', (cleanupErr as Error).message);
    }

    res.json({ ok: true });
  } catch (err) {
    console.error('[dev-workbench] closeSession failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to close session' });
  }
});

// POST /sessions/:id/push — commit agent changes, merge latest base, then push + open PR
// If the base merge produces conflicts, returns { status: 'conflict', conflictedFiles: [...] }
// and the push/PR are blocked until the conflicts are resolved.
router.post('/sessions/:id/push', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    if (!session.branchName) {
      res.status(400).json({ error: 'Session has no branch to push' });
      return;
    }

    const { sourceProject, provider, repo, baseBranch } = await resolveSessionCheckoutContext(session);
    const remote = resolveGitRemote(provider, sourceProject, repo);

    const workspaceDir = getWorkspaceDir(sessionId);
    const workspaceExists = fs.existsSync(workspaceDir);

    if (workspaceExists) {
      // Workspace is available — do the full sync + merge + push flow
      const syncResult = await syncWithBase(workspaceDir, baseBranch, remote);

      if (syncResult.status === 'conflict') {
        await db
          .update(devSessions)
          .set({ status: 'conflict', updatedAt: new Date().toISOString() })
          .where(eq(devSessions.id, sessionId));

        logMyWorkSession('branch.sync_conflict', {
          sessionId,
          threadId: session.chatThreadId,
          project: session.project,
          branch: session.branchName,
          status: 'conflict',
          conflictedFileCount: syncResult.conflictedFiles.length,
        }, 'warn');
        res.json({
          ok: false,
          status: 'conflict',
          conflictedFiles: syncResult.conflictedFiles,
        });
        return;
      }

      // Clean merge — push only (no PR).
      await pushFeatureBranch(sessionId, session.branchName, remote);
    } else if (session.branchPushed) {
      // Workspace gone but branch already pushed — nothing more to do for push.
      // The /pr endpoint will create the PR when the user clicks "Create PR".
    } else {
      res.status(409).json({
        error: 'Workspace is no longer available and branch was not pushed to remote. The changes have been lost.',
      });
      return;
    }

    logMyWorkSession('branch.pushed', {
      sessionId,
      threadId: session.chatThreadId,
      project: session.project,
      branch: session.branchName,
      status: 'in_progress',
      workspaceExists,
    });
    res.json({ ok: true, status: 'clean', branch: session.branchName, branchPushed: true });
  } catch (err) {
    if (isAdoUserAuthError(err)) {
      res.status(403).json({ error: (err as Error).message });
      return;
    }
    const message = (err as Error).message;
    console.error('[dev-workbench] pushBranch failed:', message);
    res.status(500).json({ error: `Failed to push branch: ${message}` });
  }
});

// GET /sessions/:id/conflicts — list current conflicted files + their content
router.get('/sessions/:id/conflicts', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
    if (session.status !== 'conflict') { res.status(400).json({ error: 'Session is not in conflict status' }); return; }

    const workspaceDir = getWorkspaceDir(sessionId);
    const files = await listConflicts(workspaceDir);
    res.json({ files });
  } catch (err) {
    console.error('[dev-workbench] listConflicts failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to list conflicts' });
  }
});

// PUT /sessions/:id/conflicts — write a resolved file and stage it
router.put('/sessions/:id/conflicts', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);
    const { path: filePath, content } = req.body as { path: string; content: string };

    if (!filePath || content == null) {
      res.status(400).json({ error: 'path and content are required' });
      return;
    }

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
    if (session.status !== 'conflict') { res.status(400).json({ error: 'Session is not in conflict status' }); return; }

    const workspaceDir = getWorkspaceDir(sessionId);
    await writeResolvedFile(workspaceDir, filePath, content);
    res.json({ ok: true });
  } catch (err) {
    console.error('[dev-workbench] writeResolvedFile failed:', (err as Error).message);
    res.status(500).json({ error: `Failed to write resolved file: ${(err as Error).message}` });
  }
});

// POST /sessions/:id/conflicts/complete — finalise the merge, push, and open PR
router.post('/sessions/:id/conflicts/complete', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
    if (session.status !== 'conflict') { res.status(400).json({ error: 'Session is not in conflict status' }); return; }
    if (!session.branchName) { res.status(400).json({ error: 'Session has no branch' }); return; }

    const workspaceDir = getWorkspaceDir(sessionId);
    await completeMerge(workspaceDir);

    const { sourceProject, provider, repo } = await resolveSessionCheckoutContext(session);
    const remote = resolveGitRemote(provider, sourceProject, repo);
    await pushFeatureBranch(sessionId, session.branchName, remote);

    logMyWorkSession('branch.conflict_resolved', {
      sessionId,
      threadId: session.chatThreadId,
      project: session.project,
      branch: session.branchName,
      status: 'in_progress',
    });
    res.json({ ok: true, branchPushed: true });
  } catch (err) {
    if (isAdoUserAuthError(err)) {
      res.status(403).json({ error: (err as Error).message });
      return;
    }
    const message = (err as Error).message;
    console.error('[dev-workbench] completeMerge failed:', message);
    res.status(500).json({ error: `Failed to complete merge: ${message}` });
  }
});

// POST /sessions/:id/conflicts/abort — abort the merge, return to in_progress
router.post('/sessions/:id/conflicts/abort', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
    if (session.status !== 'conflict') { res.status(400).json({ error: 'Session is not in conflict status' }); return; }

    const workspaceDir = getWorkspaceDir(sessionId);
    await abortMerge(workspaceDir);

    await db
      .update(devSessions)
      .set({ status: 'in_progress', updatedAt: new Date().toISOString() })
      .where(eq(devSessions.id, sessionId));

    logMyWorkSession('branch.conflict_aborted', {
      sessionId,
      threadId: session.chatThreadId,
      project: session.project,
      branch: session.branchName,
      status: 'in_progress',
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[dev-workbench] abortMerge failed:', (err as Error).message);
    res.status(500).json({ error: `Failed to abort merge: ${(err as Error).message}` });
  }
});

// POST /sessions/:id/pr — create a PR for an already-pushed branch (idempotent)
router.post('/sessions/:id/pr', async (req: Request, res: Response) => {
  try {
    const sessionId = req.params.id;
    const userId = getUserId(req);

    const session = await db.query.devSessions.findFirst({
      where: and(eq(devSessions.id, sessionId), eq(devSessions.authorId, userId)),
    });

    if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
    if (!session.branchName) { res.status(400).json({ error: 'Session has no branch' }); return; }
    if (!session.branchPushed) { res.status(400).json({ error: 'Branch has not been pushed yet' }); return; }
    if (session.prUrl) {
      // Idempotent — PR already created
      res.json({ prUrl: session.prUrl });
      return;
    }

    const { sourceProject, provider, repo, baseBranch } = await resolveSessionCheckoutContext(session);
    const adoService = provider === 'ado' ? await adoWriteForRequest(req, sourceProject) : null;

    await createSessionPr(
      sessionId,
      session.branchName,
      baseBranch,
      repo,
      sourceProject,
      session.workItemId,
      provider,
      adoService,
    );

    const updated = await db.query.devSessions.findFirst({ where: eq(devSessions.id, sessionId) });
    logMyWorkSession('pull_request.created', {
      sessionId,
      threadId: session.chatThreadId,
      project: session.project,
      branch: session.branchName,
      status: session.status,
      provider,
      hasPrUrl: Boolean(updated?.prUrl),
    });
    res.json({ prUrl: updated?.prUrl ?? null });
  } catch (err) {
    if (isAdoUserAuthError(err)) {
      res.status(403).json({ error: (err as Error).message });
      return;
    }
    const message = (err as Error).message;
    console.error('[dev-workbench] createPr failed:', message);
    res.status(500).json({ error: `Failed to create pull request: ${message}` });
  }
});

// GET /threads/:id/diff
router.get('/threads/:id/diff', async (req: Request, res: Response) => {
  try {
    const threadId = req.params.id;

    const session = await db.query.devSessions.findFirst({
      where: eq(devSessions.chatThreadId, threadId),
    });

    if (!session) {
      res.status(404).json({ error: 'Dev session not found for this thread' });
      return;
    }

    const workspaceDir = getWorkspaceDir(session.id);
    const workspaceExists = fs.existsSync(workspaceDir);

    if (workspaceExists) {
      const { diffText, changedFiles } = await computeDiff(workspaceDir);

      // Always persist diff to DB (even when empty) so the UI panel
      // doesn't show stale "No changes" from a previous run.
      await db
        .update(devSessions)
        .set({
          cachedDiffText: diffText,
          cachedChangedFiles: changedFiles,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(devSessions.id, session.id));

      res.json({
        diffText,
        changedFiles,
        branch: session.branchName ?? '',
      });
      return;
    }

    // Workspace gone — serve cached diff from DB
    const cachedFiles = (session.cachedChangedFiles as string[] | null) ?? [];
    res.json({
      diffText: session.cachedDiffText ?? '',
      changedFiles: cachedFiles,
      branch: session.branchName ?? '',
      branchPushed: session.branchPushed ?? false,
    });
  } catch (err) {
    console.error('[dev-workbench] computeDiff failed:', (err as Error).message);
    res.status(500).json({ error: 'Failed to compute diff' });
  }
});

// ── Internal helpers ──────────────────────────────────────────────────────────

async function recordSetupPhase(
  sessionId: string,
  phase: DependencyBootstrapPhase,
  detail: string,
): Promise<void> {
  const safeDetail = sanitizeSetupDetail(detail);
  const progressAt = new Date().toISOString();
  logMyWorkSession('session.setup_phase', {
    sessionId,
    status: 'setting_up',
    phase,
    detail: safeDetail,
  });
  console.log(`[dev-workbench] ${phase} (sessionId=${sessionId}): ${safeDetail}`);
  await db
    .update(devSessions)
    .set({
      setupPhase: phase,
      setupDetail: safeDetail,
      setupProgressAt: progressAt,
      updatedAt: progressAt,
    })
    .where(and(eq(devSessions.id, sessionId), eq(devSessions.status, 'setting_up')));
}

function sanitizeSetupDetail(detail: string): string {
  return detail
    .replace(/:\/\/[^/\s@:]+:[^/\s@]+@/g, '://[redacted]@')
    .replace(/\b(token|password|secret|api[_-]?key)\s*[=:]\s*\S+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

/**
 * Fetches design-doc attachments from the ADO Feature work item (or its parent
 * Feature if the assigned item is a PBI/TBI) and writes them into
 * `.ai-pilot/output/{slug}-design-spec/` in the workspace, so the dev prompt's
 * "pre-loaded design context" claim is true for ADO sessions.
 *
 * Non-fatal — caller wraps in try/catch.
 */
/**
 * Maps a raw ADO attachment file name to the canonical design-spec file name the
 * dev prompt/skill expects, or returns null if the attachment is not a design doc.
 *
 * Tolerant of real-world naming: case, singular/typo variants of "assumptions",
 * and an optional leading `{slug}-` prefix (e.g. `blackout-design.md`).
 */
function canonicalizeDesignAttachmentName(rawName: string): string | null {
  const base = (rawName.split(/[\\/]/).pop() ?? '').toLowerCase().trim();
  if (!base) return null;
  if (base.endsWith('design.md')) return 'design.md';
  if (base.endsWith('tech-spec.md') || base.endsWith('techspec.md')) return 'tech-spec.md';
  if (
    base.endsWith('assumptions.md') || base.endsWith('assumption.md') ||
    base.endsWith('asumptions.md') || base.endsWith('asumption.md')
  ) {
    return 'assumptions.md';
  }
  if (base.endsWith('prototype.html') || base.endsWith('prototype.htm')) return 'prototype.html';
  return null;
}

async function injectAdoAttachments(
  adoService: AzureDevOpsService,
  workItemId: number,
  workItemTitle: string,
  workspaceDir: string,
): Promise<void> {
  // Query the assigned work item with relations to get attachments + type.
  const wiResult = await adoService.queryWorkItemsByWiql({
    wiql: `SELECT [System.Id],[System.Title],[System.WorkItemType],[System.Parent] FROM WorkItems WHERE [System.Id] = ${workItemId}`,
    fields: ['System.Id', 'System.Title', 'System.WorkItemType', 'System.Parent'],
    includeRelations: true,
  });

  let targetItem = wiResult.items[0];
  if (!targetItem) return;

  const workItemType: string = targetItem.fields['System.WorkItemType'] ?? '';

  // If not a Feature, walk up to the parent Feature for attachments.
  if (workItemType !== 'Feature') {
    const parentId: number | undefined = targetItem.fields['System.Parent'];
    if (parentId) {
      const parentResult = await adoService.queryWorkItemsByWiql({
        wiql: `SELECT [System.Id],[System.Title],[System.WorkItemType] FROM WorkItems WHERE [System.Id] = ${parentId}`,
        fields: ['System.Id', 'System.Title', 'System.WorkItemType'],
        includeRelations: true,
      });
      if (parentResult.items[0]) {
        targetItem = parentResult.items[0];
      }
    }
  }

  const relations = targetItem.relations ?? [];
  const attachments = relations
    .map((rel) => {
      if (rel.rel !== 'AttachedFile' || !rel.url) return null;
      const rawName = rel.attributes?.['name'] as string | undefined;
      if (!rawName) return null;
      const canonicalName = canonicalizeDesignAttachmentName(rawName);
      if (!canonicalName) return null;
      return { url: rel.url, rawName, canonicalName };
    })
    .filter((a): a is { url: string; rawName: string; canonicalName: string } => a !== null);

  const featureTitleForLog = (targetItem.fields['System.Title'] as string | undefined) ?? workItemTitle;
  if (attachments.length === 0) {
    console.warn(
      `[dev-workbench] injectAdoAttachments: no design-doc attachments found on work item ${workItemId} ` +
        `("${featureTitleForLog}") — .ai-pilot/output will have no design spec`,
    );
    return;
  }

  // Derive slug from the Feature title or fall back to the work item ID.
  const featureTitle: string = (targetItem.fields['System.Title'] as string | undefined) ?? workItemTitle;
  const slug = featureTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || `feature-${workItemId}`;

  const outputDir = path.join(workspaceDir, '.ai-pilot', 'output');
  const specDir = path.join(outputDir, `${slug}-design-spec`);
  fs.mkdirSync(specDir, { recursive: true });

  let written = 0;
  for (const att of attachments) {
    try {
      const content = await adoService.getAttachmentText(att.url);
      if (content) {
        fs.writeFileSync(path.join(specDir, att.canonicalName), content, 'utf-8');
        written++;
      } else {
        console.warn(`[dev-workbench] injectAdoAttachments: empty content for attachment ${att.rawName}`);
      }
    } catch (fileErr) {
      console.warn(`[dev-workbench] failed to write attachment ${att.rawName}:`, (fileErr as Error).message);
    }
  }
  console.log(
    `[dev-workbench] injectAdoAttachments: wrote ${written}/${attachments.length} design-doc attachment(s) ` +
      `for work item ${workItemId} to ${specDir}`,
  );

  // Write placeholder PRD and backlog so the prompt's references to those files don't fail silently.
  const prdPath = path.join(outputDir, `${slug}.prd.md`);
  if (!fs.existsSync(prdPath)) {
    const featureWiTitle = featureTitle;
    fs.writeFileSync(prdPath, `# ${featureWiTitle}\n\n_Work item #${workItemId}_\n`, 'utf-8');
  }
  const backlogPath = path.join(outputDir, `${slug}.backlog.json`);
  if (!fs.existsSync(backlogPath)) {
    fs.writeFileSync(backlogPath, '{}', 'utf-8');
  }
}

async function resolveSessionCheckoutContext(session: {
  project: string;
}): Promise<{
  sourceProject: string;
  provider: SkillProvider;
  repo: string;
  baseBranch: string;
}> {
  const sourceProject = session.project;
  const skillConfig = await getSkillConfig(sourceProject);
  const checkout = await resolveCheckoutContext(skillConfig, sourceProject);
  return { sourceProject, ...checkout };
}

async function resolveCheckoutContext(
  skillConfig: ProjectSkillConfig | null,
  project: string,
): Promise<{ provider: SkillProvider; repo: string; baseBranch: string }> {
  const provider = skillConfig?.skillProvider ?? 'ado';
  const repo = skillConfig?.skillRepo ?? project;

  if (provider === 'github') {
    const baseBranch = skillConfig?.skillBranch
      ?? await githubCatalog.getDefaultBranch(repo);
    return { provider, repo, baseBranch };
  }

  const adoService = new AzureDevOpsService(project);
  const baseBranch = skillConfig?.skillBranch
    ?? await adoService.getDefaultBranch(repo, project);
  return { provider, repo, baseBranch };
}

/**
 * Cascades a work-item state transition to a Feature's child PBIs/TBIs/Bugs.
 * Only children whose current state is in `fromStates` are moved to `toState`.
 * Fully non-throwing — every failure (child lookup or an individual transition)
 * is logged and swallowed so it never aborts PR creation or session setup.
 */
async function cascadeChildStates(
  adoService: AzureDevOpsService,
  featureId: number,
  fromStates: string[],
  toState: string,
): Promise<void> {
  try {
    const children = await adoService.getFeatureChildren(featureId);
    for (const child of children) {
      if (!fromStates.includes(child.state)) continue;
      try {
        await adoService.setWorkItemState(child.id, toState);
      } catch (err) {
        console.warn(
          `[dev-workbench] cascade setWorkItemState(${child.id} -> ${toState}) failed (non-fatal):`,
          (err as Error).message,
        );
      }
    }
  } catch (err) {
    console.warn(
      `[dev-workbench] cascadeChildStates for feature ${featureId} failed (non-fatal):`,
      (err as Error).message,
    );
  }
}

/**
 * Pushes the feature branch (commit + merge + push) and sets branchPushed = true
 * on the session. Does NOT create a PR.
 */
async function pushFeatureBranch(
  sessionId: string,
  branchName: string,
  remote?: GitRemote,
): Promise<void> {
  const workspaceDir = getWorkspaceDir(sessionId);
  await pushMergedBranch(workspaceDir, branchName, remote);

  await db
    .update(devSessions)
    .set({
      status: 'in_progress',
      branchPushed: true,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(devSessions.id, sessionId));
}

/**
 * Creates a PR from an already-pushed branch, moves the Azure DevOps work
 * item for that PR (a Feature moves to "In Progress" and its active children
 * move to "In Pull Request"; any other work item moves itself), attaches the
 * PR hyperlink, and persists the PR URL on the session record. Used by both
 * the /pr endpoint and the remote-only fallback (workspace gone but branch
 * already pushed).
 */
async function createSessionPr(
  sessionId: string,
  branchName: string,
  baseBranch: string,
  repo: string,
  project: string,
  workItemId: number | null,
  provider: SkillProvider,
  adoService: AzureDevOpsService | null,
): Promise<void> {
  let prUrl: string | null = null;
  try {
    const { title, description } = buildImplementationPullRequestText({
      branchName,
      workItemId,
    });

    if (provider === 'github') {
      prUrl = await githubCatalog.createPullRequest({
        repo,
        sourceBranch: branchName,
        targetBranch: baseBranch,
        title,
        description,
      });
    } else if (adoService) {
      prUrl = await adoService.createPullRequest({
        repo,
        project,
        sourceBranch: branchName,
        targetBranch: baseBranch,
        title,
        description,
        workItemId: workItemId ?? undefined,
      });

      if (workItemId) {
        await transitionWorkItemForPullRequest(adoService, workItemId);
        await adoService.addWorkItemHyperlink(workItemId, prUrl, 'Implementation PR');
      }
    }
  } catch (prErr) {
    console.warn('[dev-workbench] PR creation failed (non-fatal):', (prErr as Error).message);
  }

  await db
    .update(devSessions)
    .set({
      status: 'in_progress',
      prUrl,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(devSessions.id, sessionId));
}

export default router;
