/**
 * ServiceNow changes that Ask AI proposes for one incident. A proposal is stored and shown in the
 * chat. ServiceNow changes only when the user confirms it.
 */
import { and, asc, eq } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { incidentTriageProposals } from '../db/schema';
import type {
  IncidentAssistantAdoIssue,
  IncidentAssistantProposal,
  IncidentAssistantProposalStatus,
} from '../../shared/types/incidentTriage';
import { getThread } from './chatAgentService';
import {
  createIncidentProductionIssue,
  MAX_DESCRIPTION_LENGTH,
  MAX_TITLE_LENGTH,
  type IncidentAdoClient,
} from './incidentTriageAdo';
import { MAX_NOTE_LENGTH, updateIncidentInServiceNow } from './incidentTriageWorkbench';

const MAX_FIELDS_PER_PROPOSAL = 20;
const MAX_FIELD_VALUE_LENGTH = 4000;
const MAX_REASON_LENGTH = 500;
const FIELD_NAME_PATTERN = /^[a-z][a-z0-9_]{0,79}$/;
/** Notes and comments have their own input, so a proposal cannot write them as plain fields. */
const NOTE_FIELDS = new Set(['work_notes', 'comments']);

type ProposalRow = typeof incidentTriageProposals.$inferSelect;

export class IncidentProposalError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409,
  ) {
    super(message);
    this.name = 'IncidentProposalError';
  }
}

export interface IncidentProposalReceipt {
  proposalId: string;
  status: 'pending';
  message: string;
}

const RECEIPT_MESSAGE = 'Shown to the user in the chat. It is applied to ServiceNow only when the user confirms it.';

export async function proposeServiceNowUpdate(input: {
  threadId: string;
  fields?: Record<string, string>;
  workNote?: string;
  reason?: string;
}): Promise<IncidentProposalReceipt> {
  const thread = await getThread(input.threadId);
  const incidentId = thread?.kickoff.incidentTriageIncidentId;
  if (!thread || !incidentId) {
    throw new IncidentProposalError('This is not an incident Ask AI chat', 404);
  }

  const fields = validateFields(input.fields ?? {});
  const workNote = (input.workNote ?? '').trim();
  if (workNote.length > MAX_NOTE_LENGTH) {
    throw new IncidentProposalError(`Work note must be at most ${MAX_NOTE_LENGTH} characters`, 400);
  }
  if (Object.keys(fields).length === 0 && workNote === '') {
    throw new IncidentProposalError('A proposal needs at least one field change or a work note', 400);
  }

  return saveProposal({
    threadId: input.threadId,
    incidentId,
    createdBy: thread.userId,
    fields,
    workNote: workNote === '' ? null : workNote,
    adoIssue: null,
    reason: input.reason,
  });
}

export async function proposeAdoTicket(input: {
  threadId: string;
  title?: string;
  description?: string;
  assignedTo?: string;
  reason?: string;
}): Promise<IncidentProposalReceipt> {
  const thread = await getThread(input.threadId);
  const incidentId = thread?.kickoff.incidentTriageIncidentId;
  if (!thread || !incidentId) {
    throw new IncidentProposalError('This is not an incident Ask AI chat', 404);
  }

  const title = (input.title ?? '').trim();
  if (title === '' || title.length > MAX_TITLE_LENGTH) {
    throw new IncidentProposalError(`Title must be between 1 and ${MAX_TITLE_LENGTH} characters`, 400);
  }
  const description = (input.description ?? '').trim();
  if (description === '' || description.length > MAX_DESCRIPTION_LENGTH) {
    throw new IncidentProposalError(`Description must be between 1 and ${MAX_DESCRIPTION_LENGTH} characters`, 400);
  }

  return saveProposal({
    threadId: input.threadId,
    incidentId,
    createdBy: thread.userId,
    fields: {},
    workNote: null,
    adoIssue: { title, description, assignedTo: (input.assignedTo ?? '').trim() || null },
    reason: input.reason,
  });
}

async function saveProposal(input: {
  threadId: string;
  incidentId: string;
  createdBy: string;
  fields: Record<string, string>;
  workNote: string | null;
  adoIssue: IncidentAssistantAdoIssue | null;
  reason: string | undefined;
}): Promise<IncidentProposalReceipt> {
  const [row] = await db
    .insert(incidentTriageProposals)
    .values({
      threadId: input.threadId,
      incidentId: input.incidentId,
      fields: input.fields,
      workNote: input.workNote,
      adoIssue: input.adoIssue,
      reason: (input.reason ?? '').trim().slice(0, MAX_REASON_LENGTH),
      createdBy: input.createdBy,
    })
    .returning({ id: incidentTriageProposals.id });
  if (!row) throw new Error('Failed to save the proposal');
  return { proposalId: row.id, status: 'pending', message: RECEIPT_MESSAGE };
}

function validateFields(fields: Record<string, string>): Record<string, string> {
  const entries = Object.entries(fields);
  if (entries.length > MAX_FIELDS_PER_PROPOSAL) {
    throw new IncidentProposalError(`A proposal can change at most ${MAX_FIELDS_PER_PROPOSAL} fields`, 400);
  }
  for (const [name, value] of entries) {
    if (!FIELD_NAME_PATTERN.test(name) || NOTE_FIELDS.has(name)) {
      throw new IncidentProposalError(`Field "${name}" cannot be changed by a proposal`, 400);
    }
    if (typeof value !== 'string' || value.length > MAX_FIELD_VALUE_LENGTH) {
      throw new IncidentProposalError(`Value for field "${name}" must be text of at most ${MAX_FIELD_VALUE_LENGTH} characters`, 400);
    }
  }
  return Object.fromEntries(entries);
}

/** Pending and failed proposals, and created Azure DevOps tickets, of the user's incident chat, oldest first. */
export async function listIncidentProposals(
  threadId: string,
  userId: string,
  project: string,
): Promise<IncidentAssistantProposal[]> {
  await requireOwnIncidentThread(threadId, userId, project);
  const rows = await db.query.incidentTriageProposals.findMany({
    where: eq(incidentTriageProposals.threadId, threadId),
    orderBy: [asc(incidentTriageProposals.createdAt)],
  });
  return rows
    .filter((row) => row.status === 'pending' || row.status === 'failed' || Boolean(row.adoWorkItem))
    .map(toProposal);
}

/**
 * Applies one pending or failed proposal. A ServiceNow change updates the incident. An ADO draft
 * creates the Production Issue. A failure is saved on the proposal and returned.
 */
export async function confirmIncidentProposal(input: {
  threadId: string;
  proposalId: string;
  userId: string;
  project: string;
  actorName: string;
  actorEmail?: string;
  ado: () => Promise<IncidentAdoClient>;
}): Promise<IncidentAssistantProposal> {
  const thread = await requireOwnIncidentThread(input.threadId, input.userId, input.project);
  const row = await findDecidable(input.threadId, input.proposalId);
  const incidentId = thread.kickoff.incidentTriageIncidentId as string;
  try {
    if (row.adoIssue) {
      const created = await createIncidentProductionIssue(await input.ado(), {
        project: input.project,
        incidentId,
        title: row.adoIssue.title,
        description: row.adoIssue.description,
        assignedTo: row.adoIssue.assignedTo ?? undefined,
        reportedBy: input.actorEmail,
      });
      if (!created) throw new IncidentProposalError('The incident was not found', 404);
      return toProposal(await decide(row.id, {
        status: 'applied',
        decidedBy: input.userId,
        error: null,
        adoWorkItem: { id: created.id, url: created.url },
      }));
    }
    const updated = await updateIncidentInServiceNow(
      input.project,
      incidentId,
      {
        fields: row.fields,
        ...(row.workNote ? { workNotes: row.workNote } : {}),
      },
      input.actorName,
    );
    if (!updated) throw new IncidentProposalError('The incident was not found', 404);
    return toProposal(await decide(row.id, { status: 'applied', decidedBy: input.userId, error: null }));
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The change could not be applied';
    if (!(error instanceof IncidentProposalError)) {
      console.error(`[incidentTriage] Applying proposal ${row.id} failed`, error);
    }
    return toProposal(await decide(row.id, { status: 'failed', decidedBy: input.userId, error: message }));
  }
}

export async function discardIncidentProposal(input: {
  threadId: string;
  proposalId: string;
  userId: string;
  project: string;
}): Promise<IncidentAssistantProposal> {
  await requireOwnIncidentThread(input.threadId, input.userId, input.project);
  const row = await findDecidable(input.threadId, input.proposalId);
  return toProposal(await decide(row.id, { status: 'discarded', decidedBy: input.userId }));
}

async function requireOwnIncidentThread(threadId: string, userId: string, project: string) {
  const thread = await getThread(threadId);
  if (
    !thread
    || thread.userId !== userId
    || thread.kickoff.project !== project
    || !thread.kickoff.incidentTriageIncidentId
  ) {
    throw new IncidentProposalError('This is not your incident Ask AI chat', 404);
  }
  return thread;
}

async function findDecidable(threadId: string, proposalId: string): Promise<ProposalRow> {
  const row = await db.query.incidentTriageProposals.findFirst({
    where: and(eq(incidentTriageProposals.id, proposalId), eq(incidentTriageProposals.threadId, threadId)),
  });
  if (!row) throw new IncidentProposalError('Proposal not found', 404);
  if (row.status !== 'pending' && row.status !== 'failed') {
    throw new IncidentProposalError(`This change was already ${row.status}`, 409);
  }
  return row;
}

async function decide(
  id: string,
  values: {
    status: IncidentAssistantProposalStatus;
    decidedBy: string;
    error?: string | null;
    adoWorkItem?: { id: number; url: string };
  },
): Promise<ProposalRow> {
  const [row] = await db
    .update(incidentTriageProposals)
    .set({ ...values, decidedAt: new Date().toISOString() })
    .where(eq(incidentTriageProposals.id, id))
    .returning();
  if (!row) throw new IncidentProposalError('Proposal not found', 404);
  return row;
}

function toProposal(row: ProposalRow): IncidentAssistantProposal {
  return {
    id: row.id,
    status: row.status,
    fields: row.fields,
    workNote: row.workNote,
    adoIssue: row.adoIssue ?? null,
    adoWorkItem: row.adoWorkItem ?? null,
    reason: row.reason,
    error: row.error,
    createdAt: row.createdAt,
  };
}
