import { eq, or } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { adrs, agentRuns, designDocs, interviews, playbookRuns, playbookStepRuns, prds } from '../db/schema';
import type { ChatThread } from '../../shared/types/chat';
import { loadFullThread } from './chatThreadRepository';
import { getThread } from './chatAgentService';
import { getUserPermissions } from './rbacService';
import { isAdminUser, isPlatformAdmin, isProjectAdmin } from '../utils/rbacHelpers';
import { isAssignedApprover } from './documentApprovalService';
import { isBuildIntakeThread } from './buildIntakeThread';
import { canActOnBuildIntakeInterview, isBuildIntakeInterview } from './buildIntakeAccess';
import { isBrainstormThread, resolveBrainstormThreadAccess } from './brainstormThread';

export type ThreadAccess = 'owner' | 'read';

export interface ThreadAccessResult {
  access: ThreadAccess;
  thread: ChatThread;
  /** Set only after the environment admin, owner, request and evaluation checks. */
  verifiedProductIntake?: true;
}

type ThreadLinkKind =
  | 'interview'
  | 'adr'
  | 'adr_assistant'
  | 'prd'
  | 'design_doc'
  | 'design_doc_qa'
  | 'design_doc_assistant'
  | 'design_doc_validation';

interface ThreadLink {
  kind: ThreadLinkKind;
  documentId: string;
}

async function findThreadLink(threadId: string): Promise<ThreadLink | null> {
  const interview = await db.query.interviews.findFirst({
    where: eq(interviews.chatThreadId, threadId),
    columns: { id: true },
  });
  if (interview) return { kind: 'interview', documentId: interview.id };

  const prd = await db.query.prds.findFirst({
    where: eq(prds.chatThreadId, threadId),
    columns: { id: true },
  });
  if (prd) return { kind: 'prd', documentId: prd.id };

  const adr = await db.query.adrs.findFirst({
    where: or(
      eq(adrs.chatThreadId, threadId),
      eq(adrs.adrAssistantThreadId, threadId),
    ),
    columns: { id: true, chatThreadId: true, adrAssistantThreadId: true },
  });
  if (adr?.chatThreadId === threadId) return { kind: 'adr', documentId: adr.id };
  if (adr?.adrAssistantThreadId === threadId) return { kind: 'adr_assistant', documentId: adr.id };

  const doc = await db.query.designDocs.findFirst({
    where: or(
      eq(designDocs.chatThreadId, threadId),
      eq(designDocs.docAssistantThreadId, threadId),
      eq(designDocs.validationThreadId, threadId),
    ),
    columns: {
      id: true,
      chatThreadId: true,
      docAssistantThreadId: true,
      validationThreadId: true,
    },
  });
  if (!doc) return null;

  if (doc.chatThreadId === threadId) return { kind: 'design_doc', documentId: doc.id };
  if (doc.docAssistantThreadId === threadId) return { kind: 'design_doc_assistant', documentId: doc.id };
  if (doc.validationThreadId === threadId) return { kind: 'design_doc_validation', documentId: doc.id };

  return null;
}

async function findPlaybookStepThreadProject(threadId: string): Promise<string | null> {
  if (typeof db.select !== 'function') return null;
  const [byResume] = await db
    .select({ project: playbookRuns.project })
    .from(playbookStepRuns)
    .innerJoin(playbookRuns, eq(playbookStepRuns.runId, playbookRuns.id))
    .where(eq(playbookStepRuns.resumeToken, threadId))
    .limit(1);
  if (byResume?.project) return byResume.project;

  const [byAgentRun] = await db
    .select({ project: playbookRuns.project })
    .from(agentRuns)
    .innerJoin(playbookStepRuns, eq(playbookStepRuns.agentRunId, agentRuns.id))
    .innerJoin(playbookRuns, eq(playbookStepRuns.runId, playbookRuns.id))
    .where(eq(agentRuns.threadId, threadId))
    .limit(1);
  return byAgentRun?.project ?? null;
}

/**
 * Who may see a build intake: the requester, a Project Admin of the build's
 * project, or a Platform Admin. The build-intake write rule uses the same check.
 */
export async function isBuildIntakeParticipant(
  userId: string,
  requesterUserId: string,
  project: string | null | undefined,
): Promise<boolean> {
  return canActOnBuildIntakeInterview(userId, { authorId: requesterUserId, project: project ?? null });
}

/**
 * Resolve read access to a chat thread. Returns null when the thread does not
 * exist or the user may not read it (callers should respond with 404).
 */
export async function resolveThreadAccess(
  userId: string,
  threadId: string,
): Promise<ThreadAccessResult | null> {
  // Prefer in-memory thread (has the latest messages even before Postgres
  // inserts complete), fall back to Postgres for cold / restarted threads.
  const thread = (await getThread(threadId)) ?? (await loadFullThread(threadId));
  if (!thread) return null;

  if (thread.harnessArea === 'product-intake' || thread.kickoff.productIntake !== undefined) {
    const { verifyProposalThread } = await import('./productRequest/proposalChat');
    return await verifyProposalThread(userId, thread)
      ? { access: 'owner', thread, verifiedProductIntake: true }
      : null;
  }

  // Runs before the owner shortcut so the flag, project and policy bind the creator too.
  if (isBrainstormThread(thread)) {
    const access = await resolveBrainstormThreadAccess(userId, threadId);
    return access ? { access, thread } : null;
  }

  if (thread.userId === userId) {
    return { access: 'owner', thread };
  }

  // chat:view_all and interviews:view do not reach a build-intake thread.
  if (isBuildIntakeThread(thread)) {
    return (await isBuildIntakeParticipant(userId, thread.userId, thread.kickoff.project))
      ? { access: 'read', thread }
      : null;
  }

  const perms = await getUserPermissions(userId);
  if (perms.has('chat:view_all')) {
    return { access: 'read', thread };
  }

  const link = await findThreadLink(threadId);
  if (!link) {
    const playbookProject = await findPlaybookStepThreadProject(threadId);
    if (playbookProject) {
      const projectPerms = await getUserPermissions(userId, playbookProject);
      if (projectPerms.has('playbooks:view')) {
        return { access: 'read', thread };
      }
    }
    return null;
  }

  if ((link.kind === 'adr' || link.kind === 'adr_assistant') && perms.has('adr:view')) {
    return { access: 'read', thread };
  }

  if (perms.has('interviews:view')) {
    return { access: 'read', thread };
  }

  return null;
}

/**
 * Whether the user may send messages / mutate the thread workspace.
 */
export async function canWriteThread(userId: string, threadId: string): Promise<boolean> {
  const thread = await loadFullThread(threadId);
  if (!thread) return false;

  // Only harness commands can write a private proposal thread.
  if (thread.harnessArea === 'product-intake' || thread.kickoff.productIntake !== undefined) return false;

  // Brainstorm writes go through /api/brainstorm only.
  if (isBrainstormThread(thread)) return false;

  if (thread.userId === userId) return true;

  const link = await findThreadLink(threadId);
  if (!link) return false;

  if (link.kind === 'interview') {
    return canAnswerInterview(userId, link.documentId);
  }

  if (link.kind !== 'design_doc_assistant') return false;

  if (await isAdminUser(userId) || await isPlatformAdmin(userId)) return true;
  return isAssignedApprover(link.documentId, 'design_doc', userId);
}

/**
 * Interview author, a selected section owner, a project admin, or a platform admin
 * may answer questions on the interview thread.
 */
async function canAnswerInterview(userId: string, interviewId: string): Promise<boolean> {
  const row = await db.query.interviews.findFirst({
    where: eq(interviews.id, interviewId),
    columns: {
      authorId: true,
      project: true,
      prdOwnerId: true,
      designDocOwnerId: true,
      designPrototypeOwnerId: true,
      testCaseOwnerId: true,
      discoveryAssigneeId: true,
      deliveryAssigneeId: true,
      technicalAssigneeId: true,
      playbookProfileKey: true,
    },
  });
  if (!row) return false;
  // Section owners and phase assignees do not reach a build-intake interview.
  if (isBuildIntakeInterview(row)) return canActOnBuildIntakeInterview(userId, row);
  if (
    row.authorId === userId
    || row.prdOwnerId === userId
    || row.designDocOwnerId === userId
    || row.designPrototypeOwnerId === userId
    || row.testCaseOwnerId === userId
    || row.discoveryAssigneeId === userId
    || row.deliveryAssigneeId === userId
    || row.technicalAssigneeId === userId
  ) {
    return true;
  }
  if (await isPlatformAdmin(userId)) return true;
  if (row.project && await isProjectAdmin(userId, row.project)) return true;
  return false;
}

/** Author, admin, or assigned approver may create / replace doc_assistant_thread_id on a design doc. */
export async function canCreateDesignDocAssistantThread(
  userId: string,
  designDocId: string,
): Promise<boolean> {
  const doc = await db.query.designDocs.findFirst({
    where: eq(designDocs.id, designDocId),
    columns: { authorId: true },
  });
  if (!doc) return false;
  if (doc.authorId === userId) return true;
  if (await isAdminUser(userId)) return true;
  return isAssignedApprover(designDocId, 'design_doc', userId);
}
