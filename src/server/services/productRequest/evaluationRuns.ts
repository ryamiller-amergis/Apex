/**
 * Bedrock runs unattended evaluations and instruction-only jobs. Ask Apex supplies
 * edits directly for review. No workflow publishes a proposal.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { db as defaultDb } from '../../db/drizzle';
import {
  productProposalDrafts,
  productProposalSuggestions,
  productRequestAttachments,
  productRequestEvaluationRuns,
  productRequestMessages,
  productRequests,
} from '../../db/schema';
import { PRODUCT_REQUEST_RESULT_FILE } from '../../../shared/types/aiRunV2DocumentSpec';
import type { EvaluationStatus, ProductRequestStatus } from '../../../shared/types/productRequest';
import type { IntakeEvaluation } from '../../../shared/types/productRequestEvaluation';
import { validateProposal } from '../../../shared/utils/productRequestProposal';
import { withDeliveryEstimates } from '../../../shared/utils/deliveryPlan';
import { BedrockModelTruncatedError, invokeBedrockText, type BedrockUsageContext } from '../bedrockService';
import { checkJudgeOutput, type JudgeOutputCheck } from '../workflowEvaluationJudgeOutput';
import {
  PRODUCT_REQUEST_BEDROCK_MODEL,
  PRODUCT_REQUEST_PROJECT_ID,
  PRODUCT_REQUEST_SKILL_PATH,
  attachmentSetKey,
  buildBedrockEvaluationPrompt,
  buildBedrockProposalPrompt,
  buildBedrockSuggestionPrompt,
  buildFileContext,
  buildKickoffContext,
  checkAiPolicy,
  checkBedrockEvaluationJson,
  checkBedrockProposalJson,
  checkBedrockSuggestionJson,
  extractStoredFileText,
  hasFileApproval,
  parseEvaluation,
  parseEvaluationOutput,
  parseSuggestionOutput,
  type ClarificationEntry,
  type ExtractText,
} from './evaluationAdapter';
import { readRequestFile } from './fileStorage';
import { reviewFiles } from './fileReview';
import type { ProductRequestsDb } from './intakeService';
import { decideDraftUpdate } from './proposalDraft';
import { PROPOSAL_EDIT_SCHEMA } from './proposalContract';
import { startEvaluationAttempt } from './transitions';

// Previous V2 deadline: 30 minutes to queue plus 10 to run, with time for the harvest.
const LEGACY_EXPIRY_MINUTES = 45;
const BEDROCK_EXPIRY_MINUTES = 5;
const EVALUATION_POLL_MS = 5_000;
const MAX_DETAIL = 500;
const MAX_INSTRUCTION = 2000;
const MAX_ASSESSMENT_CHARS = 24_000;
const MAX_CLARIFICATIONS = 12;

class EditContextChanged extends Error {}

/** Statuses in which the working draft may still change. */
const DRAFT_EDITABLE: readonly ProductRequestStatus[] = ['submitted', 'awaiting_requester_review', 'changes_requested', 'accepted'];

export interface EvaluationRunDependencies {
  extractText: ExtractText;
  loadSkill: () => string;
  invokeText: typeof invokeBedrockText;
}

export type StartEvaluationResult =
  | { ok: true; runId: string; attemptNumber: number; status: EvaluationStatus }
  | { ok: false; reason: 'not-found' | 'invalid-status' | 'in-progress' | 'awaiting-ai-review' | 'stale-assessment' };

export type StartSuggestionResult =
  | { ok: true; suggestionId: string; status: 'pending' | 'ready' | 'failed' }
  | { ok: false; reason: 'stale-revision'; currentRevision: number }
  | { ok: false; reason: 'not-found' | 'invalid-status' | 'no-draft' | 'ai-not-allowed' | 'instruction-required' | 'edit-in-progress' | 'stale-assessment' | 'invalid-edit' };

export type RecordOutcome = 'evaluation' | 'suggestion' | 'already-finished' | 'unknown-run';

const detail = (text: string): string => (text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL - 3)}...` : text);

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23505';
}

/** Do not resend stored quotes or internal citation notes as a second file source. */
function assessmentForQuestion(latest: typeof productRequestEvaluationRuns.$inferSelect | undefined, approved: boolean) {
  if (latest?.inputSnapshot.aiAllowed !== true || !latest.result?.evaluation) return undefined;
  const parsed = parseEvaluation(latest.result.evaluation);
  if (!parsed.ok || !parsed.value.assessment) return undefined;
  const { assessment, verdict, rationale, buildBuyRentSummary, decision, clarifyingQuestions } = parsed.value;
  if (!approved && assessment.evidence.length) return undefined;
  const context = { ...assessment, verdict, rationale, buildBuyRentSummary, decision, clarifyingQuestions, evidence: undefined, citationReview: undefined };
  return JSON.stringify(context).length <= MAX_ASSESSMENT_CHARS ? context : undefined;
}

// Report the failing section, never response text or a path supplied by the model.
function validationMessage(errors: readonly string[], stage: 'assessment' | 'proposal'): string {
  const issue = errors[0] ?? '';
  if (issue.startsWith('Response too long')) return `The ${stage} exceeded the response length limit.`;
  if (issue.includes('not valid JSON')) return `The AI returned an unreadable ${stage}.`;
  const sections: Record<string, string> = {
    buildBuyRentSummary: 'executive summary', rationale: 'rationale', requirements: 'requirements',
    technicalApproach: 'technical approach', businessCase: 'business case', alternatives: 'alternatives',
    financialAnalysis: 'financial analysis', deliveryPlan: 'delivery plan', clarifyingQuestions: 'questions',
    risks: 'risks', assumptions: 'assumptions', recommendation: 'recommendation', phases: 'phases',
    deliveryTime: 'timeline', oneTimeCost: 'one-time cost', recurringCost: 'recurring cost',
    projectDecision: 'project decision', scopeIncluded: 'scope', scopeExcluded: 'exclusions', nextStep: 'next step',
  };
  const section = Object.keys(sections).find((key) => issue.includes(key));
  return section ? `The ${stage} did not pass checks for ${sections[section]}.` : `The AI returned an incomplete ${stage}.`;
}

export function createEvaluationRunService(database: ProductRequestsDb, deps: EvaluationRunDependencies) {
  const evaluations = productRequestEvaluationRuns;
  const suggestions = productProposalSuggestions;

  async function invokeChecked(
    mode: 'evaluation' | 'proposal' | 'edit',
    input: { prompt: string; systemPrompt: string; outputSchema: Record<string, unknown> },
    modelId: string,
    usage: BedrockUsageContext,
    check: (text: string) => JudgeOutputCheck,
    beforeSend?: () => Promise<void>,
  ): Promise<JudgeOutputCheck> {
    const options = {
      modelId, maxAttempts: 1, temperature: 0.2, outputSchema: input.outputSchema,
      maxTokens: mode === 'evaluation' ? 14_000 : 9500,
      timeoutMs: mode === 'evaluation' ? 145_000 : 70_000,
    };
    async function attempt(systemPrompt: string): Promise<JudgeOutputCheck> {
      await beforeSend?.();
      try {
        return check(await deps.invokeText(input.prompt, usage, { ...options, systemPrompt }));
      } catch (error) {
        if (error instanceof BedrockModelTruncatedError) return { ok: false, errors: ['Response too long. Use shorter sentences and fewer list items.'] };
        throw error;
      }
    }
    const first = await attempt(input.systemPrompt);
    // A new evaluation or an explicit proposal retry gets exactly one model call.
    if (first.ok || mode !== 'edit') return first;
    return attempt(`${input.systemPrompt}\n\nValidation failed: ${first.errors.slice(0, 5).join('; ')}. Return only the corrected JSON.`);
  }

  async function latestEvaluation(requestId: string) {
    const [latest] = await database.select().from(evaluations).where(eq(evaluations.requestId, requestId))
      .orderBy(desc(evaluations.attemptNumber)).limit(1);
    return latest;
  }

  function requestWithAttachments(requestId: string) {
    return database.query.productRequests.findFirst({
      where: eq(productRequests.id, requestId),
      with: { attachments: { orderBy: [asc(productRequestAttachments.createdAt), asc(productRequestAttachments.id)] } },
    });
  }

  async function clarificationsFor(requestId: string, cutoff?: string): Promise<ClarificationEntry[]> {
    const rows = await database
      .select({ kind: productRequestMessages.kind, body: productRequestMessages.body, createdAt: productRequestMessages.createdAt })
      .from(productRequestMessages)
      .where(and(
        eq(productRequestMessages.requestId, requestId),
        inArray(productRequestMessages.kind, ['clarification_question', 'clarification_reply']),
        cutoff ? lte(productRequestMessages.createdAt, cutoff) : undefined,
      ))
      .orderBy(asc(productRequestMessages.createdAt));
    return rows as ClarificationEntry[];
  }

  async function proposalState(requestId: string) {
    const request = await requestWithAttachments(requestId);
    if (!request) return { ok: false, reason: 'not-found' } as const;
    if (!DRAFT_EDITABLE.includes(request.status as ProductRequestStatus)) return { ok: false, reason: 'invalid-status' } as const;
    if (!checkAiPolicy(request.answers).allowed) return { ok: false, reason: 'ai-not-allowed' } as const;
    const latest = await latestEvaluation(requestId);
    if (latest?.inputSnapshot.aiAllowed === false || latest?.errorCategory === 'ai-not-allowed') {
      return { ok: false, reason: 'ai-not-allowed' } as const;
    }
    const approved = hasFileApproval(latest, request.attachments);
    if (latest?.allowFileText && !approved) return { ok: false, reason: 'stale-assessment' } as const;
    const [draft] = await database.select().from(productProposalDrafts).where(eq(productProposalDrafts.requestId, requestId));
    // Revision zero is a saved assessment, not an editable or sendable proposal.
    if (!draft && request.status === 'submitted' && latest?.result?.evaluation &&
        ['clarification_needed', 'failed', 'draft_ready'].includes(latest.status) &&
        latest.inputSnapshot.aiAllowed === true && parseEvaluation(latest.result.evaluation).ok) {
      return { ok: true, request, latest, approved, evaluationId: latest.id, draft: null, revision: 0 } as const;
    }
    const current = draft && validateProposal(draft.content, 'draft');
    if (!current?.ok) return { ok: false, reason: 'no-draft' } as const;
    return {
      ok: true, request, latest, approved, evaluationId: latest?.id ?? null,
      draft: current.value, revision: draft.revision,
    } as const;
  }

  async function reviewContext({ requestId, evaluationId }: { requestId: string; evaluationId: string | null }) {
    const state = await proposalState(requestId);
    if (!state.ok || state.evaluationId !== evaluationId) return null;
    const { request, latest, approved, revision, draft } = state;
    const files = await buildFileContext({
      attachments: request.attachments, aiAllowed: true, allowFileText: approved, extract: deps.extractText,
    });
    if (approved && !files.referenceText) return null;
    const clarifications = await clarificationsFor(requestId);
    // Approval and the saved revision can change while extracting file text.
    const now = await proposalState(requestId);
    if (!now.ok || now.revision !== revision || now.evaluationId !== evaluationId || now.approved !== approved) return null;
    return {
      files,
      turn: {
        revision, draft,
        intake: buildKickoffContext({ answers: request.answers, clarifications: clarifications.slice(-MAX_CLARIFICATIONS) }),
        references: files.referenceText,
        assessment: assessmentForQuestion(latest, approved),
      },
    };
  }

  async function failRunningEvaluation(runId: string, category: string, reason: string, evaluation?: IntakeEvaluation): Promise<void> {
    await database
      .update(evaluations)
      .set({
        status: 'failed', errorCategory: category, failureDetail: reason, completedAt: sql`now()`,
        ...(evaluation ? { result: { evaluation } } : {}),
      })
      .where(and(eq(evaluations.id, runId), eq(evaluations.status, 'running')));
  }

  async function draftFromAssessment(evaluation: IntakeEvaluation, kickoff: string, model: string, usage: BedrockUsageContext, runId: string) {
    let checked: JudgeOutputCheck;
    try {
      checked = await invokeChecked('proposal', buildBedrockProposalPrompt(evaluation, kickoff), model, usage,
        (text) => checkBedrockProposalJson(text, evaluation));
    } catch {
      await failRunningEvaluation(runId, 'proposal-incomplete', 'The drafting service did not finish.');
      return;
    }
    if (!checked.ok) {
      await failRunningEvaluation(runId, 'proposal-incomplete', validationMessage(checked.errors, 'proposal'));
      return;
    }
    await recordEvaluation(runId, { evaluation, proposal: checked.output.proposal });
  }

  async function recordEvaluation(runId: string, raw: unknown): Promise<RecordOutcome> {
    const [found] = await database
      .select({ requestId: productRequestEvaluationRuns.requestId })
      .from(productRequestEvaluationRuns)
      .where(eq(productRequestEvaluationRuns.id, runId));
    if (!found) return 'unknown-run';
    const outcome = parseEvaluationOutput(raw);

    return database.transaction(async (tx) => {
      // Lock order everywhere: request, then its child rows.
      const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, found.requestId)).for('update');
      const [run] = await tx.select().from(productRequestEvaluationRuns).where(eq(productRequestEvaluationRuns.id, runId)).for('update');
      if (!request || !run) return 'unknown-run';
      if (run.status !== 'pending' && run.status !== 'running') return 'already-finished';

      if (outcome.kind === 'invalid') {
        await tx
          .update(productRequestEvaluationRuns)
          .set({
            status: 'failed',
            errorCategory: 'invalid-output',
            failureDetail: detail(`The AI result did not pass checks: ${outcome.errors.slice(0, 5).join('; ')}`),
            completedAt: sql`now()`,
          })
          .where(eq(productRequestEvaluationRuns.id, runId));
        return 'evaluation';
      }

      if (outcome.kind === 'clarification') {
        await tx
          .update(productRequestEvaluationRuns)
          .set({
            status: 'clarification_needed',
            result: { evaluation: outcome.evaluation, questions: outcome.questions },
            completedAt: sql`now()`,
          })
          .where(eq(productRequestEvaluationRuns.id, runId));
        return 'evaluation';
      }

      const [latest] = await tx
        .select({ attemptNumber: productRequestEvaluationRuns.attemptNumber })
        .from(productRequestEvaluationRuns)
        .where(eq(productRequestEvaluationRuns.requestId, run.requestId))
        .orderBy(desc(productRequestEvaluationRuns.attemptNumber))
        .limit(1);
      const [existingDraft] = await tx
        .select()
        .from(productProposalDrafts)
        .where(eq(productProposalDrafts.requestId, run.requestId))
        .for('update');
      const requestChanged = run.bedrockModelId !== null && request.updatedAt !== run.inputSnapshot.requestUpdatedAt;
      const decision = requestChanged ? { apply: false as const, reason: 'stale-result' as const } : decideDraftUpdate({
        runAttemptNumber: run.attemptNumber,
        latestAttemptNumber: latest?.attemptNumber ?? run.attemptNumber,
        requestStatus: request.status as ProductRequestStatus,
        existingDraft: existingDraft ?? null,
      });

      await tx
        .update(productRequestEvaluationRuns)
        .set({
          status: 'draft_ready',
          result: {
            evaluation: outcome.evaluation,
            proposal: outcome.proposal,
            draftApplied: decision.apply,
            ...(decision.apply ? {} : { notAppliedReason: decision.reason }),
          },
          completedAt: sql`now()`,
        })
        .where(eq(productRequestEvaluationRuns.id, runId));

      if (!decision.apply) return 'evaluation';
      const content = withDeliveryEstimates(outcome.proposal, existingDraft?.planningRates) as unknown as Record<string, unknown>;
      const updatedBy = run.requestedBy ?? request.requesterOid;
      if (existingDraft) {
        await tx
          .update(productProposalDrafts)
          .set({
            content,
            revision: sql`${productProposalDrafts.revision} + 1`,
            sourceEvaluationRunId: runId,
            updatedBy,
            updatedAt: sql`now()`,
          })
          .where(eq(productProposalDrafts.requestId, run.requestId));
      } else {
        await tx.insert(productProposalDrafts).values({
          requestId: run.requestId,
          revision: 1,
          content,
          sourceEvaluationRunId: runId,
          updatedBy,
        });
      }
      return 'evaluation';
    });
  }

  async function recordSuggestion(runId: string, raw: unknown): Promise<RecordOutcome> {
    const [row] = await database.select().from(productProposalSuggestions).where(eq(productProposalSuggestions.id, runId));
    if (!row) return 'unknown-run';
    if (row.status !== 'pending') return 'already-finished';
    const parsed = parseSuggestionOutput(raw);
    const [base] = parsed.ok ? await database.select().from(productProposalDrafts).where(and(
      eq(productProposalDrafts.requestId, row.requestId), eq(productProposalDrafts.revision, row.baseRevision),
    )) : [];
    const losesPlan = parsed.ok && base?.content.delivery && !parsed.proposal.delivery &&
      !['decline', 'needs-clarification'].includes(parsed.proposal.recommendation);
    await database
      .update(productProposalSuggestions)
      .set(parsed.ok && !losesPlan
        ? { status: 'ready', content: withDeliveryEstimates(parsed.proposal, base?.planningRates) as unknown as Record<string, unknown>, completedAt: sql`now()` }
        : {
          status: 'failed',
          failureDetail: parsed.ok ? 'The edit omitted the saved delivery plan.' :
            detail(`The AI result did not pass checks: ${parsed.errors.slice(0, 5).join('; ')}`),
          completedAt: sql`now()`,
        })
      .where(and(eq(productProposalSuggestions.id, runId), eq(productProposalSuggestions.status, 'pending')));
    return 'suggestion';
  }

  return {
    /**
     * Start an evaluation of a submitted request. File text goes to the AI only when
     * `allowFileText` is true, which records a Platform Admin's confirmation (Q3).
     */
    async start(input: { requestId: string; requestedBy: string | null; allowFileText: boolean; replaceLegacy?: boolean; retryProposalFrom?: string }): Promise<StartEvaluationResult> {
      const runId = randomUUID();
      // On first submission, inspect locally but wait for an explicit admin
      // choice before spending a model call on an incomplete request.
      if (!input.requestedBy) {
        const submitted = await database.query.productRequests.findFirst({
          where: eq(productRequests.id, input.requestId),
          with: { attachments: { orderBy: [asc(productRequestAttachments.createdAt), asc(productRequestAttachments.id)] } },
        });
        if (submitted?.status === 'submitted' && submitted.attachments.length && checkAiPolicy(submitted.answers).allowed) {
          await reviewFiles(submitted.attachments, true);
          return { ok: false, reason: 'awaiting-ai-review' };
        }
      }
      try {
        return await database.transaction(async (tx): Promise<StartEvaluationResult> => {
          const [request] = await tx
            .select()
            .from(productRequests)
            .where(eq(productRequests.id, input.requestId))
            .for('update');
          if (!request) return { ok: false, reason: 'not-found' };
          if (request.status !== 'submitted') return { ok: false, reason: 'invalid-status' };
          const [latest] = await tx
            .select()
            .from(evaluations)
            .where(eq(evaluations.requestId, input.requestId))
            .orderBy(desc(evaluations.attemptNumber))
            .limit(1);
          const replace = input.replaceLegacy && latest?.bedrockModelId === null
            && (latest.status === 'pending' || latest.status === 'running');
          if (replace) {
            await tx.update(evaluations)
              .set({
                status: 'failed',
                errorCategory: 'run-replaced',
                failureDetail: 'An admin replaced this document-worker evaluation with a Bedrock evaluation.',
                completedAt: sql`now()`,
              })
              .where(and(eq(evaluations.id, latest.id), inArray(evaluations.status, ['pending', 'running'])));
          }
          const step = startEvaluationAttempt({
            latestAttemptNumber: latest?.attemptNumber ?? 0,
            latestStatus: replace ? 'failed' : (latest?.status as EvaluationStatus | undefined) ?? null,
          });
          if (!step.ok) return { ok: false, reason: 'in-progress' };

          const policy = checkAiPolicy(request.answers);
          const attachments = await tx.select().from(productRequestAttachments)
            .where(eq(productRequestAttachments.requestId, input.requestId));
          const allowFileText = Boolean(policy.allowed && input.requestedBy && input.allowFileText && attachments.length);
          let resume: typeof latest | undefined;
          if (input.retryProposalFrom) {
            if (!input.requestedBy || !policy.allowed || latest?.id !== input.retryProposalFrom || latest.status !== 'failed'
              || !latest.result?.evaluation || latest.inputSnapshot.requestUpdatedAt !== request.updatedAt
              || latest.allowFileText !== allowFileText || (allowFileText && !hasFileApproval(latest, attachments))) {
              return { ok: false, reason: 'stale-assessment' };
            }
            resume = latest;
          }
          const files = policy.allowed ? null : await buildFileContext({
            attachments,
            aiAllowed: false,
            allowFileText: false,
            extract: deps.extractText,
          });
          const status = policy.allowed ? 'pending' : 'failed';
          // Even if the draft survives a rerun, an edit based on the old evidence must not.
          await tx.update(suggestions).set({ status: 'stale', completedAt: sql`coalesce(${suggestions.completedAt}, now())` })
            .where(and(eq(suggestions.requestId, input.requestId), inArray(suggestions.status, ['pending', 'ready'])));
          await tx.insert(evaluations).values({
            id: runId,
            requestId: input.requestId,
            attemptNumber: step.next.attemptNumber,
            status,
            bedrockModelId: policy.allowed ? PRODUCT_REQUEST_BEDROCK_MODEL : null,
            result: resume ? { evaluation: resume.result?.evaluation } : null,
            inputSnapshot: resume ? { ...resume.inputSnapshot, retryProposalFrom: resume.id } : {
              requestUpdatedAt: request.updatedAt,
              aiAllowed: policy.allowed,
              fileContext: files?.labels ?? [],
              ...(allowFileText ? { approvedSet: attachmentSetKey(attachments) } : {}),
            },
            requestedBy: input.requestedBy,
            allowFileText,
            errorCategory: policy.allowed ? null : 'ai-not-allowed',
            failureDetail: policy.allowed ? null : policy.explanation,
            createdAt: sql`clock_timestamp()`,
            completedAt: policy.allowed ? null : sql`now()`,
          });
          return { ok: true, runId, attemptNumber: step.next.attemptNumber, status };
        });
      } catch (error) {
        if (isUniqueViolation(error)) return { ok: false, reason: 'in-progress' };
        throw error;
      }
    },

    /** Claim one durable job. Other App Service instances skip the locked row. */
    async processNextEvaluation(runId?: string): Promise<boolean> {
      const run = await database.transaction(async (tx) => {
        const [next] = await tx.select({ id: evaluations.id })
          .from(evaluations)
          .where(and(eq(evaluations.status, 'pending'), isNotNull(evaluations.bedrockModelId), runId ? eq(evaluations.id, runId) : undefined))
          .orderBy(asc(evaluations.createdAt), asc(evaluations.id))
          .limit(1)
          .for('update', { skipLocked: true });
        if (!next) return;
        const [claimed] = await tx.update(evaluations)
          .set({ status: 'running', startedAt: sql`now()` })
          .where(eq(evaluations.id, next.id))
          .returning();
        return claimed;
      });
      if (!run?.bedrockModelId) return false;

      const request = await database.query.productRequests.findFirst({
        where: eq(productRequests.id, run.requestId),
        with: { attachments: { orderBy: [asc(productRequestAttachments.createdAt), asc(productRequestAttachments.id)] } },
      });
      if (!request || request.status !== 'submitted' || request.updatedAt !== run.inputSnapshot.requestUpdatedAt) {
        await failRunningEvaluation(run.id, 'request-changed', 'The request changed while it was queued. Run the evaluation again.');
        return true;
      }

      const policy = checkAiPolicy(request.answers);
      if (!policy.allowed) {
        await failRunningEvaluation(run.id, 'ai-not-allowed', policy.explanation);
        return true;
      }

      if (run.allowFileText && !hasFileApproval(run, request.attachments)) {
        await failRunningEvaluation(run.id, 'request-changed', 'The file set changed. Review the files and approve the evaluation again.');
        return true;
      }
      const clarifications = await clarificationsFor(run.requestId, run.createdAt);
      const kickoffContext = buildKickoffContext({ answers: request.answers, clarifications });
      const usage: BedrockUsageContext = {
        feature: 'product-request', project: PRODUCT_REQUEST_PROJECT_ID, entityType: 'product-request-evaluation',
        entityId: run.id, userId: run.requestedBy ?? undefined,
      };
      if (run.inputSnapshot.retryProposalFrom) {
        const saved = parseEvaluation(run.result?.evaluation);
        if (!saved.ok || !saved.value.assessment || saved.value.verdict === 'needs-clarification'
          || run.inputSnapshot.clarificationCount !== clarifications.length) {
          await failRunningEvaluation(run.id, 'request-changed', 'Run a new assessment to include the latest information.');
          return true;
        }
        await draftFromAssessment(saved.value, kickoffContext, run.bedrockModelId, usage, run.id);
        return true;
      }
      const files = await buildFileContext({
        attachments: request.attachments,
        aiAllowed: true,
        allowFileText: run.allowFileText,
        extract: deps.extractText,
      });
      const [active] = await database.update(evaluations)
        .set({ inputSnapshot: { ...run.inputSnapshot, fileContext: files.labels, clarificationCount: clarifications.length } })
        .where(and(eq(evaluations.id, run.id), eq(evaluations.status, 'running')))
        .returning({ id: evaluations.id });
      if (!active) return true;
      if (run.allowFileText && !files.referenceText) {
        await failRunningEvaluation(run.id, 'no-readable-files', 'No approved file text could be read. Check the files or select Evaluate without attachments.');
        return true;
      }

      let checked: JudgeOutputCheck;
      try {
        const input = buildBedrockEvaluationPrompt({
          skillMarkdown: deps.loadSkill(),
          kickoffContext,
          referenceText: files.referenceText,
        });
        checked = await invokeChecked('evaluation', input, run.bedrockModelId, usage, (text) => checkBedrockEvaluationJson(text, files.passages));
      } catch {
        // AWS errors can contain details from the prompt. Do not log or store them.
        await failRunningEvaluation(run.id, 'run-failed', 'Bedrock could not complete the evaluation. Retry, or write the proposal by hand.');
        return true;
      }
      if (!checked.ok) {
        // Do not persist model output, quotes or document content in failure details.
        await failRunningEvaluation(run.id, 'invalid-output', validationMessage(checked.errors, 'assessment'));
        return true;
      }
      const evaluation = checked.output.evaluation as IntakeEvaluation;
      const { proposal, proposalErrors } = checked.output;
      if (evaluation.verdict !== 'needs-clarification' && !proposal) {
        // Preserve the assessment and citations for an explicit proposal-only retry.
        await failRunningEvaluation(run.id, 'proposal-incomplete',
          validationMessage(Array.isArray(proposalErrors) ? proposalErrors : [], 'proposal'), evaluation);
        return true;
      }
      await recordEvaluation(run.id, { evaluation, proposal: proposal ?? null });
      return true;
    },

    /**
     * Leave jobs that never started available after a restart. A lost Bedrock
     * call can be retried by an admin without automatically billing it twice.
     * V2 evaluations may finish normally until their previous deadline passes.
     */
    async expireInterruptedEvaluations(): Promise<void> {
      await database.update(evaluations)
        .set({
          status: 'failed',
          errorCategory: 'run-timeout',
          failureDetail: 'The evaluation did not finish in time. Run it again, or write the proposal by hand.',
          completedAt: sql`now()`,
        })
        .where(and(
          inArray(evaluations.status, ['pending', 'running']),
          or(
            and(isNotNull(evaluations.bedrockModelId), eq(evaluations.status, 'running'),
              lt(evaluations.startedAt, sql`now() - make_interval(mins => ${BEDROCK_EXPIRY_MINUTES})`)),
            and(isNull(evaluations.bedrockModelId),
              lt(evaluations.createdAt, sql`now() - make_interval(mins => ${LEGACY_EXPIRY_MINUTES})`)),
          ),
        ));
      await database.update(suggestions)
        .set({ status: 'failed', failureDetail: 'The AI edit timed out. Ask for the edit again.', completedAt: sql`now()` })
        .where(and(eq(suggestions.status, 'pending'), or(
          lt(suggestions.startedAt, sql`now() - make_interval(mins => ${BEDROCK_EXPIRY_MINUTES})`),
          and(isNull(suggestions.bedrockModelId), lt(suggestions.createdAt, sql`now() - make_interval(mins => ${LEGACY_EXPIRY_MINUTES})`)),
        )));
    },

    /** Check the chat binding without extracting files or exposing intake data. */
    async proposalScope(requestId: string) {
      const state = await proposalState(requestId);
      if (!state.ok) return state;
      return { ok: true, evaluationId: state.evaluationId, revision: state.revision } as const;
    },

    reviewContext,

    /** Only forward the bounded turn, not the server-side source index. */
    async proposalTurn(binding: { requestId: string; evaluationId: string | null }) {
      return (await reviewContext(binding))?.turn ?? null;
    },

    /** Stage a harness edit directly. Only the instruction-only API needs a background job. */
    async startSuggestion(input: {
      requestId: string; requestedBy: string; instruction: string;
    } & ({ changes: unknown; baseRevision: number; expectedEvaluationId: string | null } |
      { changes?: never; baseRevision?: number; expectedEvaluationId?: never })): Promise<StartSuggestionResult> {
      const instruction = input.instruction.trim();
      if (instruction.length === 0 || instruction.length > MAX_INSTRUCTION) return { ok: false, reason: 'instruction-required' };
      const direct = 'changes' in input;
      if (direct && !checkJudgeOutput(JSON.stringify({ instruction, changes: input.changes }), PROPOSAL_EDIT_SCHEMA).ok) {
        return { ok: false, reason: 'invalid-edit' };
      }
      return database.transaction(async (tx): Promise<StartSuggestionResult> => {
        const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, input.requestId)).for('update');
        if (!request) return { ok: false, reason: 'not-found' };
        if (!DRAFT_EDITABLE.includes(request.status as ProductRequestStatus)) return { ok: false, reason: 'invalid-status' };
        if (!checkAiPolicy(request.answers).allowed) return { ok: false, reason: 'ai-not-allowed' };
        const [draft] = await tx.select().from(productProposalDrafts).where(eq(productProposalDrafts.requestId, input.requestId)).for('update');
        if (!draft || !validateProposal(draft.content, 'draft').ok) return { ok: false, reason: 'no-draft' };
        if (input.baseRevision !== undefined && input.baseRevision !== draft.revision) {
          return { ok: false, reason: 'stale-revision', currentRevision: draft.revision };
        }
        const [open] = await tx.select({ id: suggestions.id }).from(suggestions)
          .where(and(eq(suggestions.requestId, input.requestId), or(
            eq(suggestions.status, 'pending'),
            and(eq(suggestions.status, 'ready'), eq(suggestions.baseRevision, draft.revision)),
          ))).limit(1);
        if (open) return { ok: false, reason: 'edit-in-progress' };
        const [latest] = await tx.select({
          id: evaluations.id, allowFileText: evaluations.allowFileText, requestedBy: evaluations.requestedBy,
          inputSnapshot: evaluations.inputSnapshot, errorCategory: evaluations.errorCategory,
        }).from(evaluations)
          .where(eq(evaluations.requestId, input.requestId)).orderBy(desc(evaluations.attemptNumber)).limit(1);
        let content: Record<string, unknown> | undefined;
        if (direct) {
          if (input.expectedEvaluationId !== (latest?.id ?? null)) return { ok: false, reason: 'stale-assessment' };
          if (latest?.inputSnapshot.aiAllowed === false || latest?.errorCategory === 'ai-not-allowed') {
            return { ok: false, reason: 'ai-not-allowed' };
          }
          if (latest?.allowFileText) {
            const files = await tx.select().from(productRequestAttachments).where(eq(productRequestAttachments.requestId, input.requestId));
            if (!hasFileApproval(latest, files)) return { ok: false, reason: 'stale-assessment' };
          }
          const changes = input.changes as Record<string, unknown>;
          const merged = { ...draft.content, ...changes };
          if (merged.recommendation === 'decline' || merged.recommendation === 'needs-clarification') {
            delete merged.delivery;
          } else if (draft.content.delivery && !changes.delivery &&
            ['phases', 'scopeIncluded', 'scopeExcluded', 'recommendation', 'deliveryTime', 'oneTimeCost', 'recurringCost']
              .some(key => key in changes && JSON.stringify(changes[key]) !== JSON.stringify(draft.content[key]))) {
            return { ok: false, reason: 'invalid-edit' };
          }
          const parsed = parseSuggestionOutput({ proposal: merged });
          if (!parsed.ok) return { ok: false, reason: 'invalid-edit' };
          content = withDeliveryEstimates(parsed.proposal, draft.planningRates) as unknown as Record<string, unknown>;
        }
        const suggestionId = randomUUID();
        await tx.insert(suggestions).values({
          id: suggestionId,
          requestId: input.requestId,
          requestedBy: input.requestedBy,
          instruction,
          baseRevision: draft.revision,
          contextEvaluationId: latest?.id,
          ...(content
            ? { status: 'ready', content, completedAt: sql`clock_timestamp()` }
            : { bedrockModelId: PRODUCT_REQUEST_BEDROCK_MODEL }),
          createdAt: sql`clock_timestamp()`,
        });
        return { ok: true, suggestionId, status: content ? 'ready' : 'pending' };
      });
    },

    async processNextSuggestion(suggestionId?: string): Promise<boolean> {
      const edit = await database.transaction(async (tx) => {
        const [next] = await tx.select({ id: suggestions.id }).from(suggestions)
          .where(and(eq(suggestions.status, 'pending'), isNotNull(suggestions.bedrockModelId), isNull(suggestions.startedAt),
            suggestionId ? eq(suggestions.id, suggestionId) : undefined))
          .orderBy(asc(suggestions.createdAt), asc(suggestions.id)).limit(1).for('update', { skipLocked: true });
        if (!next) return;
        const [claimed] = await tx.update(suggestions).set({ startedAt: sql`now()` })
          .where(eq(suggestions.id, next.id)).returning();
        return claimed;
      });
      if (!edit?.bedrockModelId) return false;
      const finish = async (failureDetail: string, status: 'failed' | 'stale' = 'failed') => {
        await database.update(suggestions).set({ status, failureDetail, completedAt: sql`now()` })
          .where(and(eq(suggestions.id, edit.id), eq(suggestions.status, 'pending')));
        return true;
      };
      const request = await requestWithAttachments(edit.requestId);
      if (!request || !DRAFT_EDITABLE.includes(request.status as ProductRequestStatus) || !checkAiPolicy(request.answers).allowed) {
        return finish('AI editing is not available for this request.');
      }
      const [draft] = await database.select().from(productProposalDrafts).where(eq(productProposalDrafts.requestId, edit.requestId));
      const current = draft && validateProposal(draft.content, 'draft');
      if (!current?.ok || draft.revision !== edit.baseRevision) return finish('The draft changed. Ask for the edit again.', 'stale');
      const latest = await latestEvaluation(edit.requestId);
      if ((latest?.id ?? null) !== edit.contextEvaluationId || (latest?.allowFileText && !hasFileApproval(latest, request.attachments))) {
        return finish('The evaluation or file approval changed. Ask for the edit again.', 'stale');
      }
      const files = await buildFileContext({
        attachments: request.attachments, aiAllowed: true, allowFileText: Boolean(latest?.allowFileText), extract: deps.extractText,
      });
      if (latest?.allowFileText && !files.referenceText) return finish('The approved files could not be read. Review them before retrying.');
      const clarifications = await clarificationsFor(edit.requestId, edit.createdAt);
      let checked: JudgeOutputCheck;
      try {
        const input = buildBedrockSuggestionPrompt({
          skillMarkdown: deps.loadSkill(),
          kickoffContext: buildKickoffContext({ answers: request.answers, clarifications }),
          referenceText: files.referenceText,
          currentDraft: current.value,
          instruction: edit.instruction,
        });
        checked = await invokeChecked('edit', input, edit.bedrockModelId, {
          feature: 'product-request', project: PRODUCT_REQUEST_PROJECT_ID,
          entityType: 'product-proposal-edit', entityId: edit.id, userId: edit.requestedBy,
        }, checkBedrockSuggestionJson, async () => {
          // Approval can change during extraction or while waiting for a retry.
          if (((await latestEvaluation(edit.requestId))?.id ?? null) !== edit.contextEvaluationId) throw new EditContextChanged();
        });
      } catch (error) {
        if (error instanceof EditContextChanged) return finish('The evaluation or file approval changed. Ask for the edit again.', 'stale');
        return finish('Bedrock could not complete the edit. Try again or edit the proposal by hand.');
      }
      if (!checked.ok) return finish('The AI edit did not pass proposal checks. Try again or edit the proposal by hand.');
      await recordSuggestion(edit.id, checked.output);
      return true;
    },

    /** Record a finished legacy V2 run's JSON from the harvest. */
    async recordResult(input: { runId: string; raw: unknown }): Promise<RecordOutcome> {
      const evaluation = await recordEvaluation(input.runId, input.raw);
      if (evaluation !== 'unknown-run') return evaluation;
      const suggestion = await recordSuggestion(input.runId, input.raw);
      if (suggestion === 'unknown-run') {
        console.warn(`[productRequest] run ${input.runId} has no evaluation or suggestion row; result dropped`);
      }
      return suggestion;
    },

    async recordFailure(input: { runId: string; reason: string }): Promise<RecordOutcome> {
      const [run] = await database
        .update(productRequestEvaluationRuns)
        .set({ status: 'failed', errorCategory: 'run-failed', failureDetail: detail(input.reason), completedAt: sql`now()` })
        .where(and(
          eq(productRequestEvaluationRuns.id, input.runId),
          inArray(productRequestEvaluationRuns.status, ['pending', 'running']),
        ))
        .returning({ id: productRequestEvaluationRuns.id });
      if (run) return 'evaluation';
      const [suggestion] = await database
        .update(productProposalSuggestions)
        .set({ status: 'failed', failureDetail: detail(input.reason), completedAt: sql`now()` })
        .where(and(eq(productProposalSuggestions.id, input.runId), eq(productProposalSuggestions.status, 'pending')))
        .returning({ id: productProposalSuggestions.id });
      return suggestion ? 'suggestion' : 'already-finished';
    },

    /** The newest evaluation run still waiting for a result, if any. */
    async openEvaluationRunId(requestId: string): Promise<string | null> {
      const [row] = await database
        .select({ id: productRequestEvaluationRuns.id })
        .from(productRequestEvaluationRuns)
        .where(and(
          eq(productRequestEvaluationRuns.requestId, requestId),
          inArray(productRequestEvaluationRuns.status, ['pending', 'running']),
        ))
        .orderBy(desc(productRequestEvaluationRuns.attemptNumber))
        .limit(1);
      return row?.id ?? null;
    },

    /** The newest suggestion still waiting for a result, if any. */
    async openSuggestionId(requestId: string): Promise<string | null> {
      const [row] = await database
        .select({ id: productProposalSuggestions.id })
        .from(productProposalSuggestions)
        .where(and(eq(productProposalSuggestions.requestId, requestId), eq(productProposalSuggestions.status, 'pending')))
        .orderBy(desc(productProposalSuggestions.createdAt))
        .limit(1);
      return row?.id ?? null;
    },
  };
}

export type EvaluationRunService = ReturnType<typeof createEvaluationRunService>;

export const defaultEvaluationInputs = {
  extractText: (attachment: Parameters<ExtractText>[0]) => extractStoredFileText(attachment, readRequestFile),
  loadSkill: () => fs.readFileSync(path.join(process.cwd(), PRODUCT_REQUEST_SKILL_PATH), 'utf8'),
};

export const evaluationRunService = createEvaluationRunService(defaultDb, {
  ...defaultEvaluationInputs,
  invokeText: invokeBedrockText,
});

/** Poll only on server instances that run shared background jobs. */
export function startProductRequestEvaluationScheduler(): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await evaluationRunService.expireInterruptedEvaluations();
      await Promise.all([evaluationRunService.processNextEvaluation(), evaluationRunService.processNextSuggestion()]);
    } catch {
      console.warn('[productRequest] Evaluation scheduler could not finish this poll.');
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void tick(), EVALUATION_POLL_MS);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

/** Harvest hook: the run finished and its result file is in `outputDir`. */
export async function applyProductRequestRunCompleted(input: { runId: string; outputDir: string }): Promise<void> {
  let raw: unknown = null;
  try {
    raw = JSON.parse(await fsp.readFile(path.join(input.outputDir, PRODUCT_REQUEST_RESULT_FILE), 'utf8'));
  } catch {
    // An unreadable result is recorded as an invalid output below.
  }
  await evaluationRunService.recordResult({ runId: input.runId, raw });
}

/** Harvest hook: the run failed, was cancelled, or produced no usable artifact. */
export async function applyProductRequestRunFailed(input: { runId: string; reason: string }): Promise<void> {
  await evaluationRunService.recordFailure({ runId: input.runId, reason: input.reason });
}
