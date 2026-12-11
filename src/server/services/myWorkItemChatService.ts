/**
 * My Work item chat: one thread per My Work row (ADO work item or app-native
 * feature). The thread gets fresh item context on every turn: through the
 * `my-work-item` area's `beforeSend` hook on the harness transport, and through
 * the chat thread send route on the legacy transport.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { chatThreads } from '../db/schema';
import type {
  ApexFeatureContextResponse,
  MyWorkItemChatRef,
  MyWorkItemChatThreadResponse,
  MyWorkItemContext,
} from '../../shared/types/devWorkbench';
import { getAreaProfile } from './chatHarness/areaProfiles';
import {
  registerAreaHooks,
  type HarnessBeforeSendContext,
  type HarnessBeforeSendResult,
} from './chatHarness/areaHooks';
import { createThread } from './chatAgentService';
import { isFeatureEnabled } from './featureFlagService';
import { resolveSkillConfig } from './projectSettingsService';
import { getMyWorkItemContext } from './myWorkItemContextService';
import { getApexFeatureContext } from './devWorkbenchFeatureContextService';
import { MY_WORK_ITEM_CHAT_INSTRUCTIONS } from './myWorkItemChatInstructions';

const SECTION_CHAR_LIMIT = 6_000;
const CONTEXT_CHAR_LIMIT = 24_000;
const V2_TRANSPORT_FLAG = 'ai-runs-v2-transport';

export class MyWorkItemNotFoundError extends Error {
  constructor() {
    super('Work item not found');
    this.name = 'MyWorkItemNotFoundError';
  }
}

/** Validates an untrusted request body. Returns null when the shape is wrong. */
export function parseMyWorkItemChatRef(value: unknown): MyWorkItemChatRef | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.kind === 'ado') {
    const id = candidate.workItemId;
    return typeof id === 'number' && Number.isSafeInteger(id) && id > 0
      ? { kind: 'ado', workItemId: id }
      : null;
  }
  if (candidate.kind === 'apex-feature') {
    const prdId = typeof candidate.prdId === 'string' ? candidate.prdId.trim() : '';
    const featureId = typeof candidate.featureId === 'string' ? candidate.featureId.trim() : '';
    return prdId && featureId ? { kind: 'apex-feature', prdId, featureId } : null;
  }
  return null;
}

function clipSection(text: string | null | undefined): string {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return '(empty)';
  return trimmed.length > SECTION_CHAR_LIMIT
    ? `${trimmed.slice(0, SECTION_CHAR_LIMIT)}\n[truncated]`
    : trimmed;
}

function clipContext(text: string): string {
  return text.length > CONTEXT_CHAR_LIMIT
    ? `${text.slice(0, CONTEXT_CHAR_LIMIT)}\n[truncated]`
    : text;
}

function formatAdoItemContext(item: MyWorkItemContext): string {
  const lines = [
    `## Work item #${item.id}: ${item.title}`,
    `Type: ${item.workItemType}`,
    `State: ${item.state}`,
    '',
    '### Description',
    clipSection(item.description),
    '',
    '### Acceptance criteria',
    clipSection(item.acceptanceCriteria),
  ];
  if (item.reproSteps.trim()) {
    lines.push('', '### Repro steps', clipSection(item.reproSteps));
  }
  if (item.design.trim()) {
    lines.push('', '### Design', clipSection(item.design));
  }
  lines.push('', '### Child items');
  if (item.children.length === 0) {
    lines.push('(none)');
  } else {
    for (const child of item.children) {
      lines.push(`- #${child.id} [${child.workItemType}] ${child.title} (${child.state})`);
    }
  }
  return lines.join('\n');
}

function formatApexFeatureContext(ctx: ApexFeatureContextResponse): string {
  const lines = [
    `## Feature ${ctx.featureId}: ${ctx.featureTitle}`,
    `Priority: ${ctx.featurePriority}`,
    `Epic: ${ctx.epicTitle}`,
    `PRD: ${ctx.prdTitle}`,
    '',
    '### Backlog items for this feature',
  ];
  if (ctx.backlogItems.length === 0) {
    lines.push('(none)');
  }
  for (const item of ctx.backlogItems) {
    lines.push(`- ${item.id} [${item.type}] ${item.title}`);
    if (item.description?.trim()) {
      lines.push(`  Description: ${item.description.trim()}`);
    }
    for (const criterion of item.acceptanceCriteria ?? []) {
      lines.push(`  - Acceptance: ${criterion}`);
    }
  }

  lines.push('', '### Design document');
  const doc = ctx.designDocument;
  if (doc) {
    lines.push(
      `Status: ${doc.status}`,
      '#### Design',
      clipSection(doc.designContent),
      '#### Tech spec',
      clipSection(doc.techSpecContent),
      '#### Assumptions',
      clipSection(doc.assumptionsContent),
    );
  } else {
    lines.push('(not generated)');
  }

  const prototype = ctx.prototype;
  lines.push(
    '',
    prototype
      ? `### Prototype: generated, version ${prototype.mockVersion}. The HTML is not included.`
      : '### Prototype: not generated',
  );
  return lines.join('\n');
}

/**
 * Returns the item context as Markdown, or null when the ADO work item or the
 * approved app-native feature does not exist.
 */
export async function buildMyWorkItemChatContext(
  project: string,
  ref: MyWorkItemChatRef,
): Promise<string | null> {
  if (ref.kind === 'ado') {
    const item = await getMyWorkItemContext(project, ref.workItemId);
    return item ? clipContext(formatAdoItemContext(item)) : null;
  }
  const feature = await getApexFeatureContext(project, ref.prdId, ref.featureId);
  return feature ? clipContext(formatApexFeatureContext(feature)) : null;
}

/**
 * Uses the same flag and caller as `interactiveWorkflowRouter`, so the client
 * transport matches the route the chat thread send takes on the server.
 */
async function resolveMyWorkItemChatTransport(
  userId: string,
  project: string,
): Promise<MyWorkItemChatThreadResponse['transport']> {
  try {
    const enabled = await isFeatureEnabled(V2_TRANSPORT_FLAG, {
      userId,
      project,
      caller: getAreaProfile('my-work-item').workflowClass,
    });
    // @feature-flag:ai-runs-v2-transport start winner=enabled
    if (!enabled) {
      // @feature-flag:ai-runs-v2-transport disabled-start
      return 'legacy';
      // @feature-flag:ai-runs-v2-transport disabled-end
    }
    // @feature-flag:ai-runs-v2-transport enabled-start
    return 'harness';
    // @feature-flag:ai-runs-v2-transport enabled-end
    // @feature-flag:ai-runs-v2-transport end
  } catch {
    return 'legacy';
  }
}

/**
 * Opens the chat for one My Work row, or reuses the newest one this user has
 * for it. The jsonb containment check matches only the same row reference.
 */
export async function openMyWorkItemChatThread(input: {
  userId: string;
  project: string;
  ref: MyWorkItemChatRef;
}): Promise<MyWorkItemChatThreadResponse> {
  const { userId, project, ref } = input;
  const transport = await resolveMyWorkItemChatTransport(userId, project);

  const [existing] = await db
    .select({ id: chatThreads.id })
    .from(chatThreads)
    .where(and(
      eq(chatThreads.userId, userId),
      sql`${chatThreads.kickoff}->>'project' = ${project}`,
      sql`${chatThreads.kickoff}->'myWorkItem' @> ${JSON.stringify(ref)}::jsonb`,
    ))
    .orderBy(desc(chatThreads.lastActivityAt))
    .limit(1);
  if (existing) {
    return { threadId: existing.id, created: false, transport };
  }

  // Confirm the row still resolves before creating a thread for it.
  const context = await buildMyWorkItemChatContext(project, ref);
  if (context === null) {
    throw new MyWorkItemNotFoundError();
  }

  const profile = getAreaProfile('my-work-item');
  const skillConfig = await resolveSkillConfig({ project }).catch(() => null);
  const thread = await createThread(
    userId,
    {
      project,
      repo: skillConfig?.skillRepo ?? project,
      branch: skillConfig?.skillBranch ?? 'main',
      skillProvider: skillConfig?.skillProvider ?? 'ado',
      myWorkItem: ref,
    },
    {
      skipAutoKickoff: true,
      harness: { area: profile.area, version: profile.version },
    },
  );
  return { threadId: thread.id, created: true, transport };
}

/** Builds the hidden instructions and item context for one turn. */
export async function buildMyWorkItemTurnContext(input: {
  threadId: string;
  project: string;
  ref: MyWorkItemChatRef;
}): Promise<string> {
  let itemContext: string;
  try {
    const markdown = await buildMyWorkItemChatContext(input.project, input.ref);
    itemContext = markdown
      ?? 'The work item is no longer available. Say so, and answer only from what the user tells you.';
  } catch (err) {
    // Log the error type only. Never log the user's text or the item content.
    console.error(JSON.stringify({
      event: 'MyWorkItemChatContextFailed',
      threadId: input.threadId,
      errorType: err instanceof Error ? err.name : 'UnknownError',
    }));
    itemContext = 'The work item context could not be loaded right now. Say so, and answer only from what the user tells you.';
  }
  return `${MY_WORK_ITEM_CHAT_INSTRUCTIONS}\n\n# Work item context\n${itemContext}`;
}

async function beforeSendMyWorkItemChat(
  ctx: HarnessBeforeSendContext,
): Promise<HarnessBeforeSendResult> {
  const ref = ctx.thread.kickoff.myWorkItem;
  if (!ref) {
    return { rejectReason: 'Did not reach the agent' };
  }
  return {
    internalContext: await buildMyWorkItemTurnContext({
      threadId: ctx.threadId,
      project: ctx.thread.kickoff.project,
      ref,
    }),
  };
}

registerAreaHooks('my-work-item', { beforeSend: beforeSendMyWorkItemChat });
