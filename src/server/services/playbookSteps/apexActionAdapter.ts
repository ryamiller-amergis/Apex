/**
 * Deterministic Playbook actions. Each operation calls an existing Apex service.
 * None of them call a model.
 */
import { AzureDevOpsService } from '../azureDevOps';
import { reviewDesignDoc } from '../designDocService';
import { reviewPrd } from '../prdService';
import { markdownToAdoHtml } from './adoDescriptionHtml';
import { apexActionParameterSchema } from './registry';
import { parseStepInput, parseStepOutput } from './descriptorValidation';
import { completeStepRun, type PlaybookStepExecutionContext, type PlaybookStepOutcome } from './stepRuns';

const STEP_TYPE = 'apex-action';
const IDENTITY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CommentParameters {
  workItemId: number;
  text: string;
  format?: 'html' | 'markdown';
  tag?: string;
  mentionCreator?: boolean;
  mentions?: string;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Azure DevOps mention markup for each person or group to notify. A name that cannot be found is
 * reported rather than failing the step, so the reply still reaches the work item.
 */
async function commentMentions(
  ado: AzureDevOpsService,
  body: CommentParameters,
): Promise<{ html: string; missing: string[] }> {
  const found = new Map<string, string>();
  const missing: string[] = [];
  const add = (identity: { id: string; displayName: string } | null, label: string) => {
    if (identity && IDENTITY_ID.test(identity.id)) found.set(identity.id.toLowerCase(), identity.displayName);
    else missing.push(label);
  };
  const lookupFailed = (label: string) => (error: unknown) => {
    console.warn(
      `[playbook] could not look up ${label} to mention on work item ${body.workItemId}:`,
      error instanceof Error ? error.message : String(error),
    );
    return null;
  };
  if (body.mentionCreator) {
    const label = 'the person who filed it';
    add(await ado.getWorkItemCreatorIdentity(body.workItemId).catch(lookupFailed(label)), label);
  }
  const names = (body.mentions ?? '')
    .split(',')
    .map((name) => name.trim().replace(/^@+/, '').trim())
    .filter(Boolean);
  for (const name of names) {
    add(await ado.findMentionIdentity(name).catch(lookupFailed(name)), name);
  }
  const html = [...found.entries()]
    .map(([id, displayName]) => `<a href="#" data-vss-mention="version:2.0,${id}">@${escapeHtml(displayName)}</a>`)
    .join(' ');
  return { html, missing };
}

export async function executeApexActionStep(
  context: PlaybookStepExecutionContext,
): Promise<PlaybookStepOutcome> {
  const config = parseStepInput<{ operation: string; parameters: Record<string, unknown> }>(
    STEP_TYPE,
    context.config,
  );
  const parameters = apexActionParameterSchema(config.operation).parse(config.parameters);
  const result = await runApexAction(context, config.operation, parameters);
  const output = parseStepOutput(STEP_TYPE, {
    operation: config.operation,
    summary: result.summary,
    ...(result.workItemId !== undefined ? { workItemId: result.workItemId } : {}),
  });
  await completeStepRun({ stepRunId: context.stepRunId, output });
  return { kind: 'completed', output };
}

async function runApexAction(
  context: PlaybookStepExecutionContext,
  operation: string,
  parameters: unknown,
): Promise<{ summary: string; workItemId?: number }> {
  if (operation === 'create-ado-items') {
    const body = parameters as {
      epic: { id: string; title: string };
      features: Array<{ id: string; title: string }>;
      pbis: Array<{ id: string; parentId: string; title: string }>;
    };
    const created = await new AzureDevOpsService(context.project).createBacklogItemsInADO(
      body.epic,
      body.features,
      body.pbis,
    );
    return { summary: `Created Azure DevOps epic ${created.epicAdoId}.` };
  }
  if (operation === 'create-work-item') {
    const body = parameters as { workItemType: string; title: string; description: string };
    const html = markdownToAdoHtml(body.description);
    // Description is the field a PBI, TBI, or Feature shows. A Bug form shows Repro Steps instead.
    const isBug = body.workItemType.trim().toLowerCase() === 'bug';
    const created = await new AzureDevOpsService(context.project).createWorkItemForPrd({
      type: body.workItemType,
      title: body.title,
      description: html,
      reproStepsHtml: isBug ? html : undefined,
    });
    return {
      summary: `Created Azure DevOps ${body.workItemType} ${created.id}.`,
      workItemId: created.id,
    };
  }
  if (operation === 'post-ado-comment') {
    const body = parameters as CommentParameters;
    const ado = new AzureDevOpsService(context.project);
    const html = body.format === 'markdown' ? markdownToAdoHtml(body.text) : body.text;
    const mentions = await commentMentions(ado, body);
    const comment = await ado.addWorkItemComment(
      body.workItemId,
      mentions.html ? `<p>${mentions.html}</p>${html}` : html,
    );
    const missed = mentions.missing.length
      ? ` Could not find ${mentions.missing.join(', ')} in Azure DevOps to mention.`
      : '';
    if (!body.tag) return { summary: `Posted Azure DevOps comment ${comment.id}.${missed}` };
    await ado.addTagToWorkItem(body.workItemId, body.tag);
    return { summary: `Posted Azure DevOps comment ${comment.id} and tagged the work item ${body.tag}.${missed}` };
  }
  const body = parameters as { documentType: 'design_doc' | 'prd'; documentId: string; status: 'approved' };
  if (body.documentType === 'design_doc') {
    await reviewDesignDoc(body.documentId, context.initiatorUserId, { action: 'approve' });
  } else {
    await reviewPrd(body.documentId, context.initiatorUserId, { action: 'approve' });
  }
  return { summary: `Set ${body.documentType} ${body.documentId} to ${body.status}.` };
}
