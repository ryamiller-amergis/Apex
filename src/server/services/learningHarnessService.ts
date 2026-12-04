/**
 * Learning Harness Service — Multi-department workflow configuration, side-by-side
 * document/reference reviews, durable field corrections, golden training datasets,
 * Promptfoo evaluation orchestration, and Knowledge/MCP reference browsing.
 */
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/drizzle';
import {
  harnessEvalRuns,
  harnessFieldCorrections,
  harnessReviews,
  harnessTrainingExamples,
  harnessWorkflows,
  playbookDefinitions,
  playbookDefinitionVersions,
  playbookRuns,
  playbookStepRuns,
} from '../db/schema';
import { getSkillConfig } from './projectSettingsService';
import { listRepoDir } from './skillCatalogFacade';
import { readPlaybookProjectTextFile } from './playbookRepoFileService';
import { listMcpServers } from './mcpServerConnectionService';
import { recordSkillSignal } from './skillSignalService';
import { startRun } from './playbookRunService';
import { advanceRun } from './playbookAdvanceService';
import { decideGate, isProductionGateStepRun } from './playbookGateService';
import { submitApprovalDecision } from './playbookSteps/approvalGateAdapter';
import {
  isApprovalGateStepType,
  isExportTemplateStepType,
  isIngestDocumentsStepType,
} from './playbookSteps/registry';
import {
  evaluatePromptfooAssertions,
  evaluateTrainingExamplesBenchmark,
  listHarnessEvalRuns,
  loadRepoPromptfooAssertions,
  recordHarnessEvalRun,
} from './learningHarnessPromptfooService';
import { buildReviewPackageFromPlaybookRun } from './learningHarnessReviewBuilder';
import type {
  HarnessCitation,
  HarnessCorrectionAction,
  HarnessEvalRunRecord,
  HarnessFieldCorrectionInput,
  HarnessFieldCorrectionRecord,
  HarnessFindingFeedback,
  HarnessFindingItem,
  HarnessKnowledgeFileEntry,
  HarnessKnowledgeResponse,
  HarnessMissedFinding,
  HarnessOverviewResponse,
  HarnessPromptfooAssertion,
  HarnessPromptfooSummary,
  HarnessQualityMetrics,
  HarnessReviewBlueprint,
  HarnessReviewPackageV1,
  HarnessReviewRecord,
  HarnessRunQueueItem,
  HarnessTrainingExampleInput,
  HarnessTrainingExampleRecord,
  HarnessWorkflowInput,
  HarnessWorkflowMode,
  HarnessWorkflowRecord,
} from '../../shared/types/learningHarness';
import {
  HARNESS_CORRECTION_ACTIONS,
  HARNESS_WORKFLOW_MODES,
} from '../../shared/types/learningHarness';

const WORKFLOW_MODE_SET = new Set<string>(HARNESS_WORKFLOW_MODES);
const ACTION_SET = new Set<string>(HARNESS_CORRECTION_ACTIONS);

export class LearningHarnessValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LearningHarnessValidationError';
  }
}

export class LearningHarnessNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LearningHarnessNotFoundError';
  }
}

function mapWorkflowRow(row: typeof harnessWorkflows.$inferSelect): HarnessWorkflowRecord {
  return {
    id: row.id,
    project: row.project,
    name: row.name,
    description: row.description,
    mode: row.mode as HarnessWorkflowMode,
    playbookDefinitionId: row.playbookDefinitionId,
    skillPath: row.skillPath,
    repoContextPaths: Array.isArray(row.repoContextPaths) ? row.repoContextPaths : [],
    mcpServerIds: Array.isArray(row.mcpServerIds) ? row.mcpServerIds : [],
    promptfooSuitePath: row.promptfooSuitePath,
    promptfooAssertions: (row.promptfooAssertions ?? []) as unknown as HarnessPromptfooAssertion[],
    reviewBlueprint: (row.reviewBlueprint ?? null) as unknown as HarnessReviewBlueprint | null,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapCorrectionRow(
  row: typeof harnessFieldCorrections.$inferSelect,
): HarnessFieldCorrectionRecord {
  return {
    id: row.id,
    reviewId: row.reviewId,
    viewId: row.viewId,
    fieldKey: row.fieldKey,
    label: row.label,
    origin: row.origin as 'found' | 'missing_from_source',
    aiValue: row.aiValue,
    humanValue: row.humanValue,
    action: row.action as HarnessCorrectionAction,
    reasonCode: row.reasonCode,
    reasonNote: row.reasonNote,
    confidence: row.confidence as 'high' | 'medium' | 'low' | null,
    citation: (row.citation ?? null) as unknown as HarnessCitation | null,
    skillPath: row.skillPath,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

function mapReviewRow(
  row: typeof harnessReviews.$inferSelect,
  corrections: HarnessFieldCorrectionRecord[] = [],
): HarnessReviewRecord {
  return {
    id: row.id,
    project: row.project,
    workflowId: row.workflowId,
    playbookRunId: row.playbookRunId,
    gateStepRunId: row.gateStepRunId,
    title: row.title,
    status: row.status as 'pending' | 'approved' | 'rejected',
    reviewPackage: row.reviewPackage as unknown as HarnessReviewPackageV1,
    finalizedPayload: row.finalizedPayload ?? null,
    promptfooSummary: (row.promptfooSummary ?? null) as unknown as HarnessPromptfooSummary | null,
    reviewedBy: row.reviewedBy,
    reviewedAt: row.reviewedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    corrections,
  };
}

function mapTrainingExampleRow(
  row: typeof harnessTrainingExamples.$inferSelect,
): HarnessTrainingExampleRecord {
  return {
    id: row.id,
    project: row.project,
    workflowId: row.workflowId,
    sourceReviewId: row.sourceReviewId,
    mode: row.mode as HarnessWorkflowMode,
    title: row.title,
    inputSummary: row.inputSummary,
    inputPayload: row.inputPayload ?? {},
    expectedOutput: row.expectedOutput ?? {},
    referenceCitations: (row.referenceCitations ?? []) as unknown as HarnessCitation[],
    assertions: (row.assertions ?? []) as unknown as HarnessPromptfooAssertion[],
    tags: Array.isArray(row.tags) ? row.tags : [],
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function countPackageItems(pkg: HarnessReviewPackageV1 | null): {
  missingInputCount: number;
  foundItemCount: number;
} {
  if (!pkg || !Array.isArray(pkg.views)) return { missingInputCount: 0, foundItemCount: 0 };
  let missingInputCount = 0;
  let foundItemCount = 0;
  for (const view of pkg.views) {
    if (view.kind === 'document') {
      for (const sec of view.sections) {
        for (const f of sec.fields) {
          if (f.origin === 'missing_from_source') missingInputCount += 1;
          else foundItemCount += 1;
        }
      }
    } else if (view.kind === 'sheet') {
      for (const row of view.rows) {
        if (row.field.origin === 'missing_from_source') missingInputCount += 1;
        else foundItemCount += 1;
      }
    } else if (view.kind === 'findings') {
      foundItemCount += view.items.length;
    } else if (view.kind === 'qa') {
      for (const item of view.items) {
        if (item.origin === 'missing_from_source') missingInputCount += 1;
        else foundItemCount += 1;
      }
    }
  }
  return { missingInputCount, foundItemCount };
}

// ── Workflow CRUD ────────────────────────────────────────────────────────────

export async function listHarnessWorkflows(project: string): Promise<HarnessWorkflowRecord[]> {
  const rows = await db
    .select()
    .from(harnessWorkflows)
    .where(eq(harnessWorkflows.project, project))
    .orderBy(desc(harnessWorkflows.updatedAt));
  return rows.map(mapWorkflowRow);
}

export async function createHarnessWorkflow(
  input: HarnessWorkflowInput,
  createdBy: string,
): Promise<HarnessWorkflowRecord> {
  const name = input.name?.trim();
  if (!name) throw new LearningHarnessValidationError('Workflow name is required.');
  if (!WORKFLOW_MODE_SET.has(input.mode)) {
    throw new LearningHarnessValidationError(`Unsupported workflow mode "${String(input.mode)}".`);
  }

  const [row] = await db
    .insert(harnessWorkflows)
    .values({
      project: input.project,
      name,
      description: input.description?.trim() || null,
      mode: input.mode,
      playbookDefinitionId: input.playbookDefinitionId || null,
      skillPath: input.skillPath?.trim() || null,
      repoContextPaths: Array.isArray(input.repoContextPaths) ? input.repoContextPaths : [],
      mcpServerIds: Array.isArray(input.mcpServerIds) ? input.mcpServerIds : [],
      promptfooSuitePath: input.promptfooSuitePath?.trim() || null,
      promptfooAssertions: (input.promptfooAssertions ?? []) as unknown as Array<Record<string, unknown>>,
      reviewBlueprint: (input.reviewBlueprint ?? null) as unknown as Record<string, unknown> | null,
      createdBy,
    })
    .returning();

  return mapWorkflowRow(row);
}

export async function updateHarnessWorkflow(
  project: string,
  workflowId: string,
  patch: Partial<HarnessWorkflowInput>,
): Promise<HarnessWorkflowRecord> {
  const [existing] = await db
    .select()
    .from(harnessWorkflows)
    .where(and(eq(harnessWorkflows.id, workflowId), eq(harnessWorkflows.project, project)))
    .limit(1);
  if (!existing) throw new LearningHarnessNotFoundError(`Workflow ${workflowId} not found.`);

  if (patch.mode !== undefined && !WORKFLOW_MODE_SET.has(patch.mode)) {
    throw new LearningHarnessValidationError(`Unsupported workflow mode "${String(patch.mode)}".`);
  }

  const [updated] = await db
    .update(harnessWorkflows)
    .set({
      ...(patch.name !== undefined ? { name: patch.name.trim() || existing.name } : {}),
      ...(patch.description !== undefined ? { description: patch.description?.trim() || null } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.playbookDefinitionId !== undefined ? { playbookDefinitionId: patch.playbookDefinitionId || null } : {}),
      ...(patch.skillPath !== undefined ? { skillPath: patch.skillPath?.trim() || null } : {}),
      ...(patch.repoContextPaths !== undefined ? { repoContextPaths: patch.repoContextPaths } : {}),
      ...(patch.mcpServerIds !== undefined ? { mcpServerIds: patch.mcpServerIds } : {}),
      ...(patch.promptfooSuitePath !== undefined ? { promptfooSuitePath: patch.promptfooSuitePath?.trim() || null } : {}),
      ...(patch.promptfooAssertions !== undefined
        ? { promptfooAssertions: patch.promptfooAssertions as unknown as Array<Record<string, unknown>> }
        : {}),
      ...(patch.reviewBlueprint !== undefined
        ? { reviewBlueprint: (patch.reviewBlueprint ?? null) as unknown as Record<string, unknown> | null }
        : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(harnessWorkflows.id, workflowId), eq(harnessWorkflows.project, project)))
    .returning();

  return mapWorkflowRow(updated);
}

export async function deleteHarnessWorkflow(project: string, workflowId: string): Promise<void> {
  const deleted = await db
    .delete(harnessWorkflows)
    .where(and(eq(harnessWorkflows.id, workflowId), eq(harnessWorkflows.project, project)))
    .returning({ id: harnessWorkflows.id });
  if (deleted.length === 0) {
    throw new LearningHarnessNotFoundError(`Workflow ${workflowId} not found.`);
  }
}

// ── Launch Workflow (Document Playbook Run OR Direct Q&A / Rubric Session) ──

export async function launchHarnessWorkflow(input: {
  project: string;
  workflowId: string;
  userId: string;
  runLabel?: string;
  files?: Array<{ path: string; label?: string; mimeType?: string }>;
  uploadBatchId?: string;
  questions?: string[];
  notes?: string;
}): Promise<{ kind: 'playbook-run'; runId: string } | { kind: 'direct-review'; reviewId: string }> {
  const [wfRow] = await db
    .select()
    .from(harnessWorkflows)
    .where(and(eq(harnessWorkflows.id, input.workflowId), eq(harnessWorkflows.project, input.project)))
    .limit(1);
  if (!wfRow) throw new LearningHarnessNotFoundError(`Workflow ${input.workflowId} not found.`);
  const workflow = mapWorkflowRow(wfRow);

  if (workflow.playbookDefinitionId) {
    const runInput: Record<string, unknown> = {
      harnessWorkflowId: workflow.id,
      ...(workflow.reviewBlueprint?.templatePath
        ? { templatePath: workflow.reviewBlueprint.templatePath }
        : {}),
      ...(input.runLabel?.trim() ? { runLabel: input.runLabel.trim() } : {}),
      ...(input.files && input.files.length > 0 ? { files: input.files } : {}),
      ...(input.uploadBatchId ? { uploadBatchId: input.uploadBatchId } : {}),
      ...(input.questions && input.questions.length > 0 ? { questions: input.questions } : {}),
      ...(input.notes?.trim() ? { notes: input.notes.trim() } : {}),
    };
    const started = await startRun({
      project: input.project,
      definitionId: workflow.playbookDefinitionId,
      initiatorUserId: input.userId,
      runInput,
    });
    return { kind: 'playbook-run', runId: started.runId };
  }

  // Direct Q&A or Rubric review session (no Playbook required) — immediately creates a
  // grounded review session backed by repo context paths & connected MCP references!
  const questions = (input.questions ?? []).map((q) => q.trim()).filter(Boolean);
  const firstRepoCitation: HarnessCitation | undefined = workflow.repoContextPaths[0]
    ? {
        sourceType: 'repo-file',
        repoPath: workflow.repoContextPaths[0],
        sectionRef: workflow.repoContextPaths[0],
        verbatimQuote: `Reference source configured on "${workflow.name}".`,
      }
    : undefined;

  const views: HarnessReviewPackageV1['views'] = [];
  if (workflow.mode === 'qa-grounding') {
    const qaItems = (questions.length > 0
      ? questions
      : ['What are the key policy rules or decision criteria for this request?']
    ).map((question, idx) => ({
      qaId: `qa-${idx + 1}`,
      category: workflow.name,
      question,
      answer: '',
      origin: 'missing_from_source' as const,
      citation: firstRepoCitation,
      skillPath: workflow.skillPath ?? undefined,
    }));
    views.push({
      viewId: 'qa-session',
      kind: 'qa',
      title: workflow.reviewBlueprint?.deliverableTitle || `${workflow.name} — Q&A Grounding`,
      subtitle: 'Provide or refine reference-grounded answers; save confirmed pairs to the golden dataset.',
      items: qaItems,
    });
  } else {
    const fields = (workflow.reviewBlueprint?.fields ?? []).map((bf) => ({
      fieldKey: bf.fieldKey,
      label: bf.label,
      description: bf.defaultMissingPrompt,
      origin: 'missing_from_source' as const,
      value: null,
      inputType: bf.inputType,
      options: bf.options,
      citation: firstRepoCitation,
      exportTarget: bf.exportTarget,
      skillPath: workflow.skillPath ?? undefined,
    }));
    views.push({
      viewId: 'rubric-session',
      kind: 'document',
      title: workflow.reviewBlueprint?.deliverableTitle || `${workflow.name} — Review`,
      subtitle: 'Complete fields and capture golden examples for Promptfoo & Skill Learning.',
      sections: [
        {
          sectionId: 'main',
          heading: 'Workflow Evaluation Fields',
          fields: fields.length > 0
            ? fields
            : [
                {
                  fieldKey: 'primary_outcome',
                  label: 'Primary Assessment / Decision',
                  origin: 'missing_from_source',
                  value: null,
                  inputType: 'textarea',
                  citation: firstRepoCitation,
                  skillPath: workflow.skillPath ?? undefined,
                },
              ],
        },
      ],
    });
  }

  const reviewPackage: HarnessReviewPackageV1 = {
    schemaVersion: 'review_package@1',
    title: input.runLabel?.trim()
      ? `${workflow.name} — ${input.runLabel.trim()}`
      : `${workflow.name} — Review Session`,
    summaryTitle: workflow.reviewBlueprint?.summaryTitle,
    summaryMarkdown: [
      `**Mode:** ${workflow.mode}`,
      workflow.repoContextPaths.length > 0
        ? `**Repo references:** ${workflow.repoContextPaths.join(', ')}`
        : null,
      workflow.mcpServerIds.length > 0
        ? `**Connected MCP servers:** ${workflow.mcpServerIds.length}`
        : null,
      input.notes?.trim() ? `**Notes:** ${input.notes.trim()}` : null,
    ]
      .filter(Boolean)
      .join('\n\n'),
    sourceFiles: [],
    views,
  };

  const [created] = await db
    .insert(harnessReviews)
    .values({
      project: input.project,
      workflowId: workflow.id,
      title: reviewPackage.title,
      status: 'pending',
      reviewPackage: reviewPackage as unknown as Record<string, unknown>,
    })
    .returning();

  return { kind: 'direct-review', reviewId: created.id };
}

// ── Side-by-Side Review Load & Submit ────────────────────────────────────────

export async function getOrCreateHarnessReviewByRunId(
  project: string,
  runId: string,
): Promise<HarnessReviewRecord> {
  const [existing] = await db
    .select()
    .from(harnessReviews)
    .where(and(eq(harnessReviews.project, project), eq(harnessReviews.playbookRunId, runId)))
    .orderBy(desc(harnessReviews.createdAt))
    .limit(1);

  if (existing && (existing.status !== 'pending' || Boolean(existing.gateStepRunId))) {
    const corrections = await db
      .select()
      .from(harnessFieldCorrections)
      .where(eq(harnessFieldCorrections.reviewId, existing.id))
      .orderBy(asc(harnessFieldCorrections.createdAt));
    return mapReviewRow(existing, corrections.map(mapCorrectionRow));
  }

  const [runRow] = await db
    .select({
      runId: playbookRuns.id,
      project: playbookRuns.project,
      runInput: playbookRuns.runInput,
      definitionId: playbookDefinitions.id,
      definitionName: playbookDefinitions.name,
    })
    .from(playbookRuns)
    .innerJoin(
      playbookDefinitionVersions,
      eq(playbookDefinitionVersions.id, playbookRuns.definitionVersionId),
    )
    .innerJoin(
      playbookDefinitions,
      eq(playbookDefinitions.id, playbookDefinitionVersions.definitionId),
    )
    .where(and(eq(playbookRuns.id, runId), eq(playbookRuns.project, project)))
    .limit(1);

  if (!runRow) {
    throw new LearningHarnessNotFoundError(`Playbook run ${runId} not found in project ${project}.`);
  }

  const runInput = (runRow.runInput ?? {}) as Record<string, unknown>;
  const explicitWorkflowId = typeof runInput.harnessWorkflowId === 'string'
    ? runInput.harnessWorkflowId
    : null;

  const wfRows = await db
    .select()
    .from(harnessWorkflows)
    .where(eq(harnessWorkflows.project, project));
  const matchedWfRow =
    (explicitWorkflowId ? wfRows.find((w) => w.id === explicitWorkflowId) : null)
    ?? wfRows.find((w) => w.playbookDefinitionId === runRow.definitionId)
    ?? null;
  const workflow = matchedWfRow ? mapWorkflowRow(matchedWfRow) : null;

  const { reviewPackage, gateStepRunId } = await buildReviewPackageFromPlaybookRun({
    project,
    runId,
    definitionName: runRow.definitionName,
    workflow,
  });

  // Pre-flight Promptfoo structural evaluation
  const repoSuite = await loadRepoPromptfooAssertions(project, workflow?.promptfooSuitePath);
  const combinedAssertions = [
    ...repoSuite.assertions,
    ...(workflow?.promptfooAssertions ?? []),
  ];
  const promptfooSummary = evaluatePromptfooAssertions({
    reviewPackage,
    assertions: combinedAssertions,
    suiteRef: repoSuite.suiteRef,
  });

  if (existing) {
    const [updated] = await db
      .update(harnessReviews)
      .set({
        gateStepRunId,
        title: reviewPackage.title,
        reviewPackage: reviewPackage as unknown as Record<string, unknown>,
        promptfooSummary: promptfooSummary as unknown as Record<string, unknown>,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(harnessReviews.id, existing.id))
      .returning();
    const corrections = await db
      .select()
      .from(harnessFieldCorrections)
      .where(eq(harnessFieldCorrections.reviewId, existing.id))
      .orderBy(asc(harnessFieldCorrections.createdAt));
    return mapReviewRow(updated, corrections.map(mapCorrectionRow));
  }

  const [inserted] = await db
    .insert(harnessReviews)
    .values({
      project,
      workflowId: workflow?.id ?? null,
      playbookRunId: runId,
      gateStepRunId,
      title: reviewPackage.title,
      status: 'pending',
      reviewPackage: reviewPackage as unknown as Record<string, unknown>,
      promptfooSummary: promptfooSummary as unknown as Record<string, unknown>,
    })
    .onConflictDoUpdate({
      target: harnessReviews.gateStepRunId,
      set: {
        reviewPackage: reviewPackage as unknown as Record<string, unknown>,
        promptfooSummary: promptfooSummary as unknown as Record<string, unknown>,
        updatedAt: new Date().toISOString(),
      },
    })
    .returning();

  return mapReviewRow(inserted, []);
}

export async function getHarnessReviewById(
  project: string,
  reviewId: string,
): Promise<HarnessReviewRecord> {
  const [row] = await db
    .select()
    .from(harnessReviews)
    .where(and(eq(harnessReviews.id, reviewId), eq(harnessReviews.project, project)))
    .limit(1);
  if (!row) throw new LearningHarnessNotFoundError(`Review ${reviewId} not found.`);

  const corrections = await db
    .select()
    .from(harnessFieldCorrections)
    .where(eq(harnessFieldCorrections.reviewId, row.id))
    .orderBy(asc(harnessFieldCorrections.createdAt));
  return mapReviewRow(row, corrections.map(mapCorrectionRow));
}

export function finalizeHarnessReviewValues(
  reviewPackage: HarnessReviewPackageV1,
  corrections: readonly Pick<HarnessFieldCorrectionInput, 'fieldKey' | 'humanValue'>[],
) {
  const finalizedValues: Record<string, unknown> = {};
  const cellUpdates: Array<{ sheet: string; cell: string; value: string | number }> = [];
  const fieldTargetMap = new Map<string, { sheet?: string; cell?: string }>();

  const fieldOptions = new Map<string, readonly string[]>();

  for (const view of reviewPackage.views) {
    if (view.kind === 'document') {
      for (const sec of view.sections) {
        for (const f of sec.fields) {
          finalizedValues[f.fieldKey] = f.value;
          if (Array.isArray(f.options) && f.options.length > 0) fieldOptions.set(f.fieldKey, f.options);
          if (f.exportTarget?.sheet && f.exportTarget?.cell) {
            fieldTargetMap.set(f.fieldKey, f.exportTarget);
          }
        }
      }
    } else if (view.kind === 'sheet') {
      for (const r of view.rows) {
        finalizedValues[r.field.fieldKey] = r.field.value;
        if (Array.isArray(r.field.options) && r.field.options.length > 0) {
          fieldOptions.set(r.field.fieldKey, r.field.options);
        }
        if (r.field.exportTarget?.sheet && r.field.exportTarget?.cell) {
          fieldTargetMap.set(r.field.fieldKey, r.field.exportTarget);
        }
      }
    } else if (view.kind === 'qa') {
      for (const item of view.items) {
        finalizedValues[item.qaId] = item.answer;
      }
    }
  }

  for (const c of corrections) {
    finalizedValues[c.fieldKey] = c.humanValue;
  }

  // The review form trims what a person picks, but a template list item can end in a space
  // ("...evaluation process "). Excel matches the list text exactly, so write the template's spelling.
  for (const [fieldKey, options] of fieldOptions.entries()) {
    const val = finalizedValues[fieldKey];
    if (typeof val !== 'string' || options.includes(val)) continue;
    const canonical = options.find((option) => option.trim() === val.trim());
    if (canonical) finalizedValues[fieldKey] = canonical;
  }

  // Emit one cell update per mapped exportTarget whose merged value (AI-confirmed or human-filled)
  // is a non-empty string or number, so downstream `export-template` steps receive every answer.
  for (const [fieldKey, target] of fieldTargetMap.entries()) {
    const val = finalizedValues[fieldKey];
    if (
      target.sheet
      && target.cell
      && (typeof val === 'number' || (typeof val === 'string' && val.trim().length > 0))
    ) {
      cellUpdates.push({ sheet: target.sheet, cell: target.cell, value: val });
    }
  }

  return { finalizedValues, cellUpdates };
}

const nonBlank = z.string().trim().min(1);
const citationSchema = z.strictObject({
  sourceType: z.enum(['uploaded-document', 'repo-file', 'mcp-reference']),
  fileIndex: z.number().int().nonnegative().optional(),
  fileName: nonBlank.optional(),
  pageNum: z.number().int().positive().optional(),
  sheetName: nonBlank.optional(),
  repoPath: nonBlank.optional(),
  mcpServerId: nonBlank.optional(),
  mcpServerName: nonBlank.optional(),
  toolName: nonBlank.optional(),
  recordLabel: nonBlank.optional(),
  sectionRef: nonBlank.optional(),
  verbatimQuote: z.string().optional(),
  matchQuality: z.enum(['exact', 'possible', 'page-only']).optional(),
});

const feedbackSchema = z.object({
  findingDecisions: z.array(z.strictObject({
    viewId: z.string().min(1),
    findingId: z.string().min(1),
    verdict: z.enum(['supported', 'unsupported', 'uncertain']),
    reason: z.enum(['wrong-passage', 'wrong-conclusion']).optional(),
    note: z.string().trim().optional(),
  })).optional(),
  missedFindings: z.array(z.strictObject({
    title: nonBlank,
    severity: z.enum(['critical', 'high', 'medium', 'low']),
    citation: citationSchema,
  })).optional(),
});

function resolveMissedCitation(pkg: HarnessReviewPackageV1, submitted: HarnessCitation): HarnessCitation {
  const citation = { ...submitted };
  // A reviewer can supply a passage, but only the source matcher can verify it.
  delete citation.matchQuality;
  if (citation.sourceType === 'uploaded-document') {
    if (citation.fileIndex === undefined && !citation.fileName) {
      throw new LearningHarnessValidationError('An uploaded-document citation needs a file name or index.');
    }
    if (!citation.pageNum && !citation.sheetName) {
      throw new LearningHarnessValidationError('An uploaded-document citation needs a page or sheet.');
    }
    const matches = pkg.sourceFiles.filter((file) =>
      (citation.fileIndex === undefined || file.fileIndex === citation.fileIndex)
      && (citation.fileName === undefined || file.fileName === citation.fileName));
    if (matches.length !== 1) {
      throw new LearningHarnessValidationError('The citation must identify one uploaded file in this review.');
    }
    const [file] = matches;
    if (citation.pageNum && file.totalPages > 0 && citation.pageNum > file.totalPages) {
      throw new LearningHarnessValidationError(`The cited page exceeds the page count of ${file.fileName}.`);
    }
    return { ...citation, fileIndex: file.fileIndex, fileName: file.fileName };
  }
  if (citation.sourceType === 'repo-file' && !citation.repoPath) {
    throw new LearningHarnessValidationError('A repository citation needs a repository path.');
  }
  if (citation.sourceType === 'mcp-reference' && !(citation.mcpServerId || citation.mcpServerName)) {
    throw new LearningHarnessValidationError('An MCP citation needs a server ID or name.');
  }
  return citation;
}

function missedFindingKey({ title, citation }: HarnessMissedFinding): string {
  return JSON.stringify([title.toLowerCase(), citation.sourceType, citation.fileIndex,
    citation.pageNum, citation.sheetName, citation.repoPath, citation.mcpServerId ?? citation.mcpServerName,
    citation.toolName, citation.recordLabel, citation.sectionRef, citation.verbatimQuote]);
}

function readFindingFeedback(pkg: HarnessReviewPackageV1, input: HarnessFindingFeedback) {
  const parsed = feedbackSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new LearningHarnessValidationError(`${issue.path.join('.')}: ${issue.message}`);
  }
  const findings = new Map<string, HarnessFindingItem | null>();
  const keyOf = (viewId: string, findingId: string) => JSON.stringify([viewId, findingId]);
  for (const view of pkg.views) {
    if (view.kind !== 'findings') continue;
    for (const item of view.items) {
      const key = keyOf(view.viewId, item.findingId);
      findings.set(key, findings.has(key) ? null : item);
    }
  }
  const seen = new Set<string>();
  const reviewed = (parsed.data.findingDecisions ?? []).map((decision) => {
    const key = keyOf(decision.viewId, decision.findingId);
    const finding = findings.get(key);
    if (!finding) throw new LearningHarnessValidationError(`Unknown or ambiguous finding ${key}.`);
    if (seen.has(key)) throw new LearningHarnessValidationError(`Duplicate decision for finding ${key}.`);
    if (decision.reason && decision.verdict !== 'unsupported') {
      throw new LearningHarnessValidationError('Only unsupported findings can have a rejection reason.');
    }
    seen.add(key);
    return { decision, finding };
  });
  const seenMissed = new Set<string>();
  const missedFindings = (parsed.data.missedFindings ?? []).map((missed) => {
    const citation = resolveMissedCitation(pkg, missed.citation);
    const key = missedFindingKey({ ...missed, citation });
    if (seenMissed.has(key)) throw new LearningHarnessValidationError(`Duplicate missed finding "${missed.title}".`);
    seenMissed.add(key);
    return { ...missed, citation };
  });
  return { reviewed, findingDecisions: reviewed.map(({ decision }) => decision), missedFindings };
}

export async function submitHarnessReview(input: HarnessFindingFeedback & {
  project: string;
  reviewId: string;
  userId: string;
  decision: 'approved' | 'rejected';
  comment?: string;
  corrections: HarnessFieldCorrectionInput[];
}): Promise<{
  review: HarnessReviewRecord;
  evalRun: HarnessEvalRunRecord;
  gateAdvanced: boolean;
}> {
  const [row] = await db
    .select()
    .from(harnessReviews)
    .where(and(eq(harnessReviews.id, input.reviewId), eq(harnessReviews.project, input.project)))
    .limit(1);
  if (!row) throw new LearningHarnessNotFoundError(`Review ${input.reviewId} not found.`);

  for (const c of input.corrections) {
    if (!ACTION_SET.has(c?.action)) {
      throw new LearningHarnessValidationError(`Invalid correction action "${String(c?.action)}".`);
    }
  }

  const now = new Date().toISOString();
  const reviewPackage = row.reviewPackage as unknown as HarnessReviewPackageV1;
  const { reviewed, findingDecisions, missedFindings } = readFindingFeedback(reviewPackage, input);
  const { finalizedValues, cellUpdates } = finalizeHarnessReviewValues(reviewPackage, input.corrections);
  const finalizedPayload: Record<string, unknown> = {
    reviewId: row.id,
    decision: input.decision,
    values: finalizedValues,
    findingDecisions,
    missedFindings,
    cellUpdates,
    correctionCount: input.corrections.filter((c) => c.action !== 'confirmed').length,
    reviewedBy: input.userId,
    reviewedAt: now,
  };

  // Run Promptfoo evaluation against finalized values
  let workflow: HarnessWorkflowRecord | null = null;
  if (row.workflowId) {
    const [wf] = await db
      .select()
      .from(harnessWorkflows)
      .where(eq(harnessWorkflows.id, row.workflowId))
      .limit(1);
    if (wf) workflow = mapWorkflowRow(wf);
  }

  const repoSuite = await loadRepoPromptfooAssertions(input.project, workflow?.promptfooSuitePath);
  const promptfooSummary = evaluatePromptfooAssertions({
    reviewPackage,
    assertions: [...repoSuite.assertions, ...(workflow?.promptfooAssertions ?? [])],
    suiteRef: repoSuite.suiteRef,
    valueOverrides: finalizedValues,
  });
  // Persist corrections and update review
  const savedCorrections = await db.transaction(async (tx) => {
    await tx.delete(harnessFieldCorrections).where(eq(harnessFieldCorrections.reviewId, row.id));
    const inserted = input.corrections.length > 0
      ? await tx
          .insert(harnessFieldCorrections)
          .values(
            input.corrections.map((c) => ({
              reviewId: row.id,
              viewId: c.viewId,
              fieldKey: c.fieldKey,
              label: c.label,
              origin: c.origin,
              aiValue: c.aiValue ?? null,
              humanValue: c.humanValue ?? null,
              action: c.action,
              reasonCode: c.reasonCode?.trim() || null,
              reasonNote: c.reasonNote?.trim() || null,
              confidence: c.confidence ?? null,
              citation: (c.citation ?? null) as unknown as Record<string, unknown> | null,
              skillPath: c.skillPath?.trim() || workflow?.skillPath || null,
              createdBy: input.userId,
            })),
          )
          .returning()
      : [];

    await tx
      .update(harnessReviews)
      .set({
        status: input.decision,
        finalizedPayload,
        promptfooSummary: promptfooSummary as unknown as Record<string, unknown>,
        reviewedBy: input.userId,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(harnessReviews.id, row.id));

    return inserted;
  });

  const evalRun = await recordHarnessEvalRun({
    project: input.project,
    workflowId: row.workflowId,
    reviewId: row.id,
    summary: promptfooSummary,
    triggeredBy: input.userId,
  });

  // Resume Playbook approval gate if this review is attached to a Playbook run!
  let gateAdvanced = false;
  if (row.playbookRunId && row.gateStepRunId) {
    try {
      const useProdGate = await isProductionGateStepRun(row.gateStepRunId);
      const gateResult = useProdGate
        ? await decideGate({
            project: input.project,
            runId: row.playbookRunId,
            stepRunId: row.gateStepRunId,
            userId: input.userId,
            decision: input.decision,
            comment: input.comment,
            payload: finalizedPayload,
          })
        : await submitApprovalDecision({
            stepRunId: row.gateStepRunId,
            runId: row.playbookRunId,
            deciderUserId: input.userId,
            decision: input.decision,
            note: input.comment,
            payload: finalizedPayload,
          });
      if (gateResult.outcome === 'recorded' && 'stepId' in gateResult && gateResult.stepId) {
        await advanceRun(row.playbookRunId, gateResult.stepId);
        gateAdvanced = true;
      }
    } catch {
      // Gate may already be decided or expired; review & corrections are still durably recorded.
    }
  }

  // Emit Skill Learning signals for every reviewed item (confirmed -> accepted; edited/flagged/missing -> rejected)
  for (const c of savedCorrections) {
    const isPositive = c.action === 'confirmed' || c.action === 'filled';
    try {
      await recordSkillSignal({
        project: input.project,
        surface: 'playbook',
        subjectType: 'playbook_step',
        subjectId: `${row.id}:${c.fieldKey}`,
        kind: isPositive ? 'accepted' : 'rejected',
        actorId: input.userId,
        provenance: c.skillPath ? { skillPath: c.skillPath } : undefined,
        comment: c.reasonNote ?? undefined,
        metadata: {
          reviewId: row.id,
          workflowId: row.workflowId,
          playbookRunId: row.playbookRunId,
          fieldKey: c.fieldKey,
          origin: c.origin,
          action: c.action,
          reasonCode: c.reasonCode,
          confidence: c.confidence,
        },
        idempotencyKey: `learning-harness:${row.id}:${c.fieldKey}:${c.action}`,
      });
    } catch {
      // Non-fatal: signal ingestion must never fail a completed review submission.
    }
  }

  const signalContext = {
    project: input.project, surface: 'playbook' as const, actorId: input.userId,
    subjectType: 'harness_finding',
  };
  const source = { reviewId: row.id, workflowId: row.workflowId, playbookRunId: row.playbookRunId };
  for (const { decision, finding } of reviewed) {
    await recordSkillSignal({
      ...signalContext,
      subjectId: JSON.stringify([row.id, decision.viewId, decision.findingId]),
      kind: decision.verdict === 'supported' ? 'accepted' : decision.verdict === 'unsupported' ? 'rejected' : 'judged',
      provenance: { skillPath: finding.skillPath ?? workflow?.skillPath ?? null },
      comment: decision.note,
      metadata: { ...source, ...decision, finding },
    });
  }
  for (const missed of missedFindings) {
    const key = createHash('sha256').update(missedFindingKey(missed)).digest('hex');
    await recordSkillSignal({
      ...signalContext,
      subjectType: 'harness_missed_finding',
      subjectId: `${row.id}:${key}`,
      kind: 'rejected',
      provenance: { skillPath: workflow?.skillPath ?? null },
      metadata: { ...source, missedFinding: missed },
    });
  }

  const updatedReview = await getHarnessReviewById(input.project, row.id);
  return { review: updatedReview, evalRun, gateAdvanced };
}

// ── Golden Training Examples & Promptfoo Benchmark Runs ──────────────────────

export async function listTrainingExamples(
  project: string,
  workflowId?: string,
): Promise<HarnessTrainingExampleRecord[]> {
  const rows = await db
    .select()
    .from(harnessTrainingExamples)
    .where(
      workflowId
        ? and(eq(harnessTrainingExamples.project, project), eq(harnessTrainingExamples.workflowId, workflowId))
        : eq(harnessTrainingExamples.project, project),
    )
    .orderBy(desc(harnessTrainingExamples.createdAt));
  return rows.map(mapTrainingExampleRow);
}

export async function createTrainingExample(
  input: HarnessTrainingExampleInput,
  createdBy: string,
): Promise<HarnessTrainingExampleRecord> {
  const title = input.title?.trim();
  if (!title) throw new LearningHarnessValidationError('Training example title is required.');
  const inputSummary = input.inputSummary?.trim();
  if (!inputSummary) throw new LearningHarnessValidationError('Input summary is required.');
  if (!WORKFLOW_MODE_SET.has(input.mode)) {
    throw new LearningHarnessValidationError(`Unsupported mode "${String(input.mode)}".`);
  }

  // Feedback describes the source review. It is not a corrected field value or an assertion.
  const inputPayload = { ...input.inputPayload };
  if (input.sourceReviewId) {
    const review = await getHarnessReviewById(input.project, input.sourceReviewId);
    if (input.workflowId && input.workflowId !== review.workflowId) {
      throw new LearningHarnessValidationError('The source review belongs to a different workflow.');
    }
    const feedback = review.finalizedPayload;
    if (feedback?.findingDecisions?.length || feedback?.missedFindings?.length) {
      inputPayload.findingFeedback = {
        reviewedBy: review.reviewedBy,
        findingDecisions: feedback.findingDecisions ?? [],
        missedFindings: feedback.missedFindings ?? [],
        findingsViews: review.reviewPackage.views.filter((view) => view.kind === 'findings'),
      };
    }
  }

  const [row] = await db
    .insert(harnessTrainingExamples)
    .values({
      project: input.project,
      workflowId: input.workflowId || null,
      sourceReviewId: input.sourceReviewId || null,
      mode: input.mode,
      title,
      inputSummary,
      inputPayload,
      expectedOutput: input.expectedOutput ?? {},
      referenceCitations: (input.referenceCitations ?? []) as unknown as Array<Record<string, unknown>>,
      assertions: (input.assertions ?? []) as unknown as Array<Record<string, unknown>>,
      tags: Array.isArray(input.tags) ? input.tags.map((t) => t.trim()).filter(Boolean) : [],
      createdBy,
    })
    .returning();

  return mapTrainingExampleRow(row);
}

export async function deleteTrainingExample(project: string, exampleId: string): Promise<void> {
  const deleted = await db
    .delete(harnessTrainingExamples)
    .where(and(eq(harnessTrainingExamples.id, exampleId), eq(harnessTrainingExamples.project, project)))
    .returning({ id: harnessTrainingExamples.id });
  if (deleted.length === 0) {
    throw new LearningHarnessNotFoundError(`Training example ${exampleId} not found.`);
  }
}

export async function runWorkflowPromptfooEvaluation(input: {
  project: string;
  workflowId: string;
  userId: string;
  reviewId?: string;
}): Promise<HarnessEvalRunRecord> {
  const [wfRow] = await db
    .select()
    .from(harnessWorkflows)
    .where(and(eq(harnessWorkflows.id, input.workflowId), eq(harnessWorkflows.project, input.project)))
    .limit(1);
  if (!wfRow) throw new LearningHarnessNotFoundError(`Workflow ${input.workflowId} not found.`);
  const workflow = mapWorkflowRow(wfRow);

  const repoSuite = await loadRepoPromptfooAssertions(input.project, workflow.promptfooSuitePath);
  const assertions = [...repoSuite.assertions, ...workflow.promptfooAssertions];

  // Evaluate target review (or latest review for workflow) + saved golden training examples!
  const targetReviewRow = input.reviewId
    ? (await db
        .select()
        .from(harnessReviews)
        .where(and(eq(harnessReviews.id, input.reviewId), eq(harnessReviews.project, input.project)))
        .limit(1))[0]
    : (await db
        .select()
        .from(harnessReviews)
        .where(and(eq(harnessReviews.project, input.project), eq(harnessReviews.workflowId, workflow.id)))
        .orderBy(desc(harnessReviews.createdAt))
        .limit(1))[0];

  const examples = await listTrainingExamples(input.project, workflow.id);
  const allChecks = [];

  if (targetReviewRow) {
    const revSummary = evaluatePromptfooAssertions({
      reviewPackage: targetReviewRow.reviewPackage as unknown as HarnessReviewPackageV1,
      assertions,
      suiteRef: repoSuite.suiteRef,
      valueOverrides: (targetReviewRow.finalizedPayload?.values as Record<string, unknown> | undefined) ?? undefined,
    });
    allChecks.push(...revSummary.checks);
  }

  if (examples.length > 0) {
    const benchSummary = evaluateTrainingExamplesBenchmark({
      examples,
      suiteRef: repoSuite.suiteRef,
    });
    allChecks.push(...benchSummary.checks);
  }

  if (allChecks.length === 0) {
    throw new LearningHarnessValidationError('No checks ran. Add a review or a training example to evaluate.');
  }

  const totalChecks = allChecks.length;
  const passedChecks = allChecks.filter((c) => c.passed).length;
  const passRate = Math.round((passedChecks / totalChecks) * 10000) / 100;

  return recordHarnessEvalRun({
    project: input.project,
    workflowId: workflow.id,
    reviewId: targetReviewRow?.id ?? null,
    summary: {
      engine: 'promptfoo',
      suiteRef: repoSuite.suiteRef,
      totalChecks,
      passedChecks,
      passRate,
      evaluatedAt: new Date().toISOString(),
      checks: allChecks,
    },
    triggeredBy: input.userId,
  });
}

// ── Knowledge & MCP Connections Browser ──────────────────────────────────────

const KNOWLEDGE_FOLDERS: ReadonlyArray<{ folder: string; label: string }> = [
  { folder: 'skills', label: 'Skills (SKILL.md)' },
  { folder: '.cursor/rules', label: 'Department Rules (.cursor/rules)' },
  { folder: 'checks', label: 'Deterministic Rule Packs (checks)' },
  { folder: 'context', label: 'Reference Context Docs (context)' },
  { folder: 'templates', label: 'Deliverable Templates (templates)' },
  { folder: 'evals', label: 'Promptfoo Suites (evals)' },
];

export async function getHarnessKnowledge(project: string): Promise<HarnessKnowledgeResponse> {
  const [skillConfig, mcpServers] = await Promise.all([
    getSkillConfig(project).catch(() => null),
    listMcpServers(project).catch(() => []),
  ]);

  const mappedMcps = mcpServers.map((s) => ({
    id: s.id,
    name: s.name,
    provider: s.provider,
    status: s.status,
    toolCount: Array.isArray(s.toolNames) ? s.toolNames.length : 0,
  }));

  const repo = skillConfig?.skillRepo?.trim() || null;
  const provider = skillConfig?.skillProvider ?? null;
  const branch = skillConfig?.skillBranch?.trim() || 'main';

  if (!repo || !provider) {
    return {
      project,
      configured: false,
      provider,
      repo,
      branch,
      folders: [],
      mcpServers: mappedMcps,
    };
  }

  const folders = await Promise.all(
    KNOWLEDGE_FOLDERS.map(async ({ folder, label }) => {
      try {
        const dirPath = provider === 'ado' ? `/${folder}` : folder;
        const entries = await listRepoDir(project, repo, dirPath, branch, provider);
        const files: HarnessKnowledgeFileEntry[] = entries.map((entry) => ({
          path: entry.path.replace(/^\/+/, ''),
          name: entry.name,
          folder,
          isFolder: entry.isFolder,
        }));
        return { folder, label, files };
      } catch {
        return { folder, label, files: [] as HarnessKnowledgeFileEntry[] };
      }
    }),
  );

  return {
    project,
    configured: true,
    provider,
    repo,
    branch,
    folders: folders.filter((f) => f.files.length > 0),
    mcpServers: mappedMcps,
  };
}

export async function readHarnessKnowledgeFile(
  project: string,
  repoPath: string,
): Promise<{ path: string; content: string; binary: boolean }> {
  const clean = repoPath.trim().replace(/^\/+/, '');
  if (/\.(xlsx|docx|pdf|png|jpg|jpeg|zip)$/i.test(clean)) {
    return {
      path: clean,
      content: `Binary asset stored in project repository (${clean}). Referenced automatically at runtime by Playbook steps.`,
      binary: true,
    };
  }
  const content = await readPlaybookProjectTextFile(project, clean);
  return { path: clean, content, binary: false };
}

// ── Full Module Overview Aggregation ─────────────────────────────────────────

export async function getHarnessOverview(project: string): Promise<HarnessOverviewResponse> {
  const [
    workflows,
    publishedPlaybooks,
    mcpServers,
    recentRuns,
    reviews,
    trainingExamples,
    recentEvalRuns,
    skillConfig,
  ] = await Promise.all([
    listHarnessWorkflows(project),
    db
      .select({
        definitionId: playbookDefinitions.id,
        name: playbookDefinitions.name,
        description: playbookDefinitions.description,
        versionNumber: playbookDefinitionVersions.versionNumber,
        graph: playbookDefinitionVersions.graph,
      })
      .from(playbookDefinitions)
      .innerJoin(
        playbookDefinitionVersions,
        and(
          eq(playbookDefinitionVersions.definitionId, playbookDefinitions.id),
          eq(playbookDefinitionVersions.status, 'published'),
        ),
      )
      .where(eq(playbookDefinitions.project, project))
      .orderBy(desc(playbookDefinitionVersions.versionNumber)),
    listMcpServers(project).catch(() => []),
    db
      .select({
        runId: playbookRuns.id,
        status: playbookRuns.status,
        startedAt: playbookRuns.startedAt,
        completedAt: playbookRuns.completedAt,
        runInput: playbookRuns.runInput,
        definitionId: playbookDefinitions.id,
        definitionName: playbookDefinitions.name,
      })
      .from(playbookRuns)
      .innerJoin(
        playbookDefinitionVersions,
        eq(playbookDefinitionVersions.id, playbookRuns.definitionVersionId),
      )
      .innerJoin(
        playbookDefinitions,
        eq(playbookDefinitions.id, playbookDefinitionVersions.definitionId),
      )
      .where(eq(playbookRuns.project, project))
      .orderBy(desc(playbookRuns.startedAt))
      .limit(20),
    db
      .select()
      .from(harnessReviews)
      .where(eq(harnessReviews.project, project))
      .orderBy(desc(harnessReviews.createdAt))
      .limit(50),
    listTrainingExamples(project),
    listHarnessEvalRuns(project, 15),
    getSkillConfig(project).catch(() => null),
  ]);

  // Deduplicate published Playbooks to latest published version per definition
  const latestPlaybooksMap = new Map<string, HarnessOverviewResponse['availablePlaybooks'][number]>();
  for (const row of publishedPlaybooks) {
    if (latestPlaybooksMap.has(row.definitionId)) continue;
    const graph = (row.graph ?? { nodes: [] }) as { nodes?: Array<{ stepType?: string }> };
    latestPlaybooksMap.set(row.definitionId, {
      definitionId: row.definitionId,
      name: row.name,
      description: row.description,
      hasIngestDocuments: Boolean(graph.nodes?.some((n) => Boolean(n.stepType && isIngestDocumentsStepType(n.stepType)))),
      publishedVersionNumber: row.versionNumber,
    });
  }

  // Load step runs for recent Playbook runs (to find pending gates + exported deliverables)
  const runIds = recentRuns.map((r) => r.runId);
  const allSteps = runIds.length > 0
    ? await db
        .select({
          id: playbookStepRuns.id,
          runId: playbookStepRuns.runId,
          stepId: playbookStepRuns.stepId,
          stepType: playbookStepRuns.stepType,
          status: playbookStepRuns.status,
          outputInline: playbookStepRuns.outputInline,
        })
        .from(playbookStepRuns)
        .where(inArray(playbookStepRuns.runId, runIds))
    : [];

  const stepsByRun = new Map<string, typeof allSteps>();
  for (const s of allSteps) {
    const bucket = stepsByRun.get(s.runId) ?? [];
    bucket.push(s);
    stepsByRun.set(s.runId, bucket);
  }

  const reviewByRunId = new Map<string, typeof harnessReviews.$inferSelect>();
  for (const rev of reviews) {
    if (rev.playbookRunId && !reviewByRunId.has(rev.playbookRunId)) {
      reviewByRunId.set(rev.playbookRunId, rev);
    }
  }

  const workflowById = new Map(workflows.map((w) => [w.id, w]));
  const workflowByDefId = new Map<string, HarnessWorkflowRecord>();
  for (const w of workflows) {
    if (w.playbookDefinitionId && !workflowByDefId.has(w.playbookDefinitionId)) {
      workflowByDefId.set(w.playbookDefinitionId, w);
    }
  }

  const runItems: HarnessRunQueueItem[] = recentRuns.map((r) => {
    const steps = stepsByRun.get(r.runId) ?? [];
    const pendingGate = steps.find((s) => isApprovalGateStepType(s.stepType) && s.status === 'suspended');
    const review = reviewByRunId.get(r.runId) ?? null;
    const counts = countPackageItems((review?.reviewPackage as unknown as HarnessReviewPackageV1 | null) ?? null);
    const runInput = (r.runInput ?? {}) as Record<string, unknown>;
    const wf =
      (typeof runInput.harnessWorkflowId === 'string'
        ? workflowById.get(runInput.harnessWorkflowId)
        : undefined)
      ?? workflowByDefId.get(r.definitionId)
      ?? null;

    const exportedArtifacts: HarnessRunQueueItem['exportedArtifacts'] = [];
    for (const step of steps) {
      if (isExportTemplateStepType(step.stepType) && step.status === 'completed' && step.outputInline) {
        const fileName = typeof step.outputInline.fileName === 'string' ? step.outputInline.fileName : null;
        const format = step.outputInline.format === 'docx' || step.outputInline.format === 'xlsx'
          ? step.outputInline.format
          : null;
        if (fileName && format) {
          exportedArtifacts.push({
            stepRunId: step.id,
            stepId: step.stepId,
            fileName,
            format,
            sizeBytes: typeof step.outputInline.sizeBytes === 'number' ? step.outputInline.sizeBytes : undefined,
          });
        }
      }
    }

    return {
      runId: r.runId,
      definitionId: r.definitionId,
      definitionName: r.definitionName,
      workflowId: wf?.id ?? null,
      workflowName: wf?.name ?? null,
      status: r.status,
      startedAt: r.startedAt,
      completedAt: r.completedAt,
      hasPendingGate: Boolean(pendingGate),
      gateStepRunId: pendingGate?.id ?? null,
      reviewId: review?.id ?? null,
      reviewStatus: (review?.status as 'pending' | 'approved' | 'rejected' | undefined) ?? null,
      missingInputCount: counts.missingInputCount,
      foundItemCount: counts.foundItemCount,
      exportedArtifacts,
    };
  });

  // Also include standalone direct reviews (Q&A / Rubric sessions not tied to a Playbook run)
  for (const rev of reviews) {
    if (rev.playbookRunId) continue;
    const wf = rev.workflowId ? workflowById.get(rev.workflowId) ?? null : null;
    const counts = countPackageItems(rev.reviewPackage as unknown as HarnessReviewPackageV1);
    runItems.unshift({
      runId: `review:${rev.id}`,
      definitionId: '',
      definitionName: rev.title,
      workflowId: wf?.id ?? null,
      workflowName: wf?.name ?? rev.title,
      status: rev.status === 'pending' ? 'suspended' : rev.status === 'approved' ? 'completed' : 'failed',
      startedAt: rev.createdAt,
      completedAt: rev.reviewedAt,
      hasPendingGate: rev.status === 'pending',
      gateStepRunId: null,
      reviewId: rev.id,
      reviewStatus: rev.status as 'pending' | 'approved' | 'rejected',
      missingInputCount: counts.missingInputCount,
      foundItemCount: counts.foundItemCount,
      exportedArtifacts: [],
    });
  }

  // Quality metrics across corrections & Promptfoo evals
  const reviewIds = reviews.map((r) => r.id);
  const allCorrections = reviewIds.length > 0
    ? await db
        .select({
          action: harnessFieldCorrections.action,
          origin: harnessFieldCorrections.origin,
          reasonCode: harnessFieldCorrections.reasonCode,
        })
        .from(harnessFieldCorrections)
        .where(inArray(harnessFieldCorrections.reviewId, reviewIds))
    : [];

  const foundDecisions = allCorrections.filter((c) => c.origin === 'found');
  const confirmedFound = foundDecisions.filter((c) => c.action === 'confirmed').length;
  const reasonCounts = new Map<string, number>();
  for (const c of allCorrections) {
    if (c.reasonCode) {
      reasonCounts.set(c.reasonCode, (reasonCounts.get(c.reasonCode) ?? 0) + 1);
    }
  }

  const metrics: HarnessQualityMetrics = {
    totalReviews: reviews.length,
    approvedReviews: reviews.filter((r) => r.status === 'approved').length,
    totalDecisions: allCorrections.length,
    uneditedAcceptanceRate: foundDecisions.length > 0
      ? Math.round((confirmedFound / foundDecisions.length) * 1000) / 10
      : null,
    latestPromptfooPassRate: recentEvalRuns[0] ? recentEvalRuns[0].passRate : null,
    trainingExampleCount: trainingExamples.length,
    topReasonCodes: [...reasonCounts.entries()]
      .map(([reasonCode, count]) => ({ reasonCode, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
  };

  return {
    project,
    workflows,
    availablePlaybooks: [...latestPlaybooksMap.values()],
    connectedMcpServers: mcpServers.map((s) => ({
      id: s.id,
      name: s.name,
      provider: s.provider,
      status: s.status,
      toolCount: Array.isArray(s.toolNames) ? s.toolNames.length : 0,
    })),
    runs: runItems.slice(0, 25),
    trainingExamples,
    recentEvalRuns,
    metrics,
    repoSummary: {
      configured: Boolean(skillConfig?.skillRepo?.trim()),
      provider: skillConfig?.skillProvider ?? null,
      repo: skillConfig?.skillRepo?.trim() || null,
      branch: skillConfig?.skillBranch?.trim() || null,
    },
  };
}
