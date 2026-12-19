/**
 * Request a Product (V1) — Platform Admin review (plan Task 10).
 *
 * The routes check the Platform Admin role before calling anything here. The working draft
 * changes only through `saveDraft` or `applySuggestion`, and both check the draft revision, so a
 * stale edit or a stale AI suggestion never overwrites newer work (AGR-01).
 * Spec: design-docs/request-a-product.md (AGR-01, EVAL-04).
 */
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { db as defaultDb } from '../../db/drizzle';
import {
  productProposalDecisions,
  productProposalDrafts,
  productProposalHistory as history,
  productProposalSuggestions,
  productProposalVersions,
  productProvisioningOperations,
  productRequestAttachments,
  productRequestEvaluationRuns,
  productRequestMessages,
  productRequests,
} from '../../db/schema';
import type { ProductRequestStatus } from '../../../shared/types/productRequest';
import { validateProposal } from '../../../shared/utils/productRequestProposal';
import { planningRatesSchema, withDeliveryEstimates } from '../../../shared/utils/deliveryPlan';
import { readRequestFile } from './fileStorage';
import { checkAiPolicy, hasFileApproval } from './evaluationAdapter';
import { reviewFiles } from './fileReview';
import type { ProductRequestsDb } from './intakeService';
import { productRequestNotifier, type ProductRequestNotifier } from './notifications';
import { listScreenshots } from './screenshotService';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MESSAGE = 4000;

/** Statuses in which the working draft may still change. */
export const DRAFT_EDITABLE: readonly ProductRequestStatus[] = ['submitted', 'awaiting_requester_review', 'changes_requested', 'accepted'];

export type DraftWriteResult =
  | { ok: true; revision: number }
  | { ok: false; reason: 'not-found' | 'invalid-status' }
  | { ok: false; reason: 'stale-revision'; currentRevision: number }
  | { ok: false; reason: 'validation'; errors: string[] };

export function createReviewService(database: ProductRequestsDb, notifier: ProductRequestNotifier = productRequestNotifier) {
  async function requestById(id: string) {
    if (!UUID.test(id)) return null;
    const row = await database.query.productRequests.findFirst({ where: eq(productRequests.id, id) });
    return row ?? null;
  }

  return {
    /** Submitted requests only. Unsubmitted drafts are private to the requester (INT-01). */
    async listQueue() {
      const rows = await database
        .select({
          id: productRequests.id,
          title: productRequests.title,
          requesterName: productRequests.requesterName,
          department: productRequests.department,
          status: productRequests.status,
          submittedAt: productRequests.submittedAt,
          updatedAt: productRequests.updatedAt,
          // Drizzle drops the outer table qualifier in single-table selects.
          // Qualify the request ID so inner queries don't compare against their own ID.
          evaluationStatus: sql<string | null>`coalesce((
            SELECT CASE WHEN r.status = 'failed' AND r.result->'evaluation' IS NOT NULL
                        THEN 'assessment_ready' ELSE r.status END
              FROM product_request_evaluation_runs r
             WHERE r.request_id = product_requests.id
             ORDER BY r.attempt_number DESC LIMIT 1),
            CASE WHEN ${productRequests.status} = 'submitted' AND EXISTS (
              SELECT 1 FROM product_request_attachments a WHERE a.request_id = product_requests.id
            ) THEN 'awaiting_ai_review' END)`,
        })
        .from(productRequests)
        .where(ne(productRequests.status, 'draft'))
        .orderBy(desc(productRequests.submittedAt));
      return rows;
    },

    async getForAdmin(id: string) {
      const request = await requestById(id);
      if (!request || request.status === 'draft') return null;
      const [attachments, runs, drafts, suggestions, versions, decisions, messages, operations] = await Promise.all([
        database.select().from(productRequestAttachments).where(eq(productRequestAttachments.requestId, id)).orderBy(asc(productRequestAttachments.createdAt), asc(productRequestAttachments.id)),
        database.select().from(productRequestEvaluationRuns).where(eq(productRequestEvaluationRuns.requestId, id)).orderBy(desc(productRequestEvaluationRuns.attemptNumber)),
        database.select().from(productProposalDrafts).where(eq(productProposalDrafts.requestId, id)),
        database.select().from(productProposalSuggestions).where(eq(productProposalSuggestions.requestId, id)).orderBy(desc(productProposalSuggestions.createdAt)).limit(10),
        database.select().from(productProposalVersions).where(eq(productProposalVersions.requestId, id)).orderBy(desc(productProposalVersions.versionNumber)),
        database.select().from(productProposalDecisions).where(eq(productProposalDecisions.requestId, id)).orderBy(asc(productProposalDecisions.decidedAt)),
        database.select().from(productRequestMessages).where(eq(productRequestMessages.requestId, id)).orderBy(asc(productRequestMessages.createdAt)),
        database.select().from(productProvisioningOperations).where(eq(productProvisioningOperations.requestId, id)).orderBy(desc(productProvisioningOperations.createdAt)).limit(1),
      ]);
      const draft = drafts[0] ?? null;
      const revisions = draft && draft.revision > 1 ? await database.select({
        revision: history.revision, updatedAt: history.updatedAt,
        // Return only the last snapshot for the change markers. Restore older copies on the server.
        previous: sql`CASE WHEN ${history.revision} = ${draft.revision - 1} THEN ${history.content} END`,
      }).from(history).where(and(eq(history.requestId, id), sql`${history.revision} < ${draft.revision}`))
        .orderBy(desc(history.revision)) : [];
      const aiAllowed = checkAiPolicy(request.answers).allowed;
      return {
        id: request.id,
        title: request.title,
        requesterOid: request.requesterOid,
        requesterName: request.requesterName,
        department: request.department,
        status: request.status as ProductRequestStatus,
        answers: request.answers,
        submittedAt: request.submittedAt,
        activeProposalVersionId: request.activeProposalVersionId,
        fileReview: await reviewFiles(attachments, aiAllowed),
        fileTextApproved: aiAllowed && hasFileApproval(runs[0], attachments),
        attachments: attachments.map((a) => ({ id: a.id, fileName: a.fileName, contentType: a.contentType, byteSize: a.byteSize, createdAt: a.createdAt })),
        screenshots: await listScreenshots(id, database),
        evaluationRuns: runs.map((r) => ({
          id: r.id,
          attemptNumber: r.attemptNumber,
          status: r.status,
          bedrockModelId: r.bedrockModelId,
          errorCategory: r.errorCategory,
          failureDetail: r.failureDetail,
          allowFileText: r.allowFileText,
          retryProposalFrom: r.inputSnapshot.retryProposalFrom,
          fileContext: (r.inputSnapshot as { fileContext?: unknown }).fileContext ?? [],
          result: r.result,
          createdAt: r.createdAt,
          completedAt: r.completedAt,
        })),
        revisions,
        draft: draft
          ? { revision: draft.revision, content: draft.content, planningRates: draft.planningRates, fromAi: draft.sourceEvaluationRunId !== null, updatedAt: draft.updatedAt }
          : null,
        suggestions: suggestions.map((s) => ({
          id: s.id,
          instruction: s.instruction,
          baseRevision: s.baseRevision,
          status: s.status,
          content: s.content,
          failureDetail: s.failureDetail,
          createdAt: s.createdAt,
        })),
        versions: versions.map((v) => ({ id: v.id, versionNumber: v.versionNumber, content: v.content, sentBy: v.sentBy, sentAt: v.sentAt })),
        decisions: decisions.map((d) => ({
          id: d.id,
          proposalVersionId: d.proposalVersionId,
          decision: d.decision,
          comment: d.comment,
          decidedBy: d.decidedBy,
          decidedAt: d.decidedAt,
        })),
        messages: messages.map((m) => ({ id: m.id, kind: m.kind, body: m.body, authorOid: m.authorOid, createdAt: m.createdAt })),
        provisioning: operations[0]
          ? {
            id: operations[0].id,
            proposalVersionId: operations[0].proposalVersionId,
            status: operations[0].status,
            projectName: operations[0].projectName,
            organization: operations[0].adoOrganization,
            adoProjectUrl: operations[0].adoProjectUrl,
            membership: operations[0].membership,
            lastErrorCategory: operations[0].lastErrorCategory,
            updatedAt: operations[0].updatedAt,
          }
          : null,
      };
    },

    async getAttachmentForAdmin(input: { requestId: string; attachmentId: string }) {
      if (!UUID.test(input.requestId) || !UUID.test(input.attachmentId)) return null;
      const [attachment] = await database
        .select()
        .from(productRequestAttachments)
        .innerJoin(productRequests, eq(productRequests.id, productRequestAttachments.requestId))
        .where(and(
          eq(productRequestAttachments.id, input.attachmentId),
          eq(productRequestAttachments.requestId, input.requestId),
          ne(productRequests.status, 'draft'),
        ));
      if (!attachment) return null;
      const row = attachment.product_request_attachments;
      return { fileName: row.fileName, contentType: row.contentType, bytes: readRequestFile(row.storagePath) };
    },

    /**
     * Save a manual edit. `baseRevision` is the revision the admin started from; 0 means
     * "no draft yet". A manual edit clears the AI source, so later AI results never replace it.
     */
    async saveDraft(input: {
      requestId: string; actor: string; baseRevision: number; content?: unknown;
      planningRates?: unknown; restoreRevision?: number;
    }): Promise<DraftWriteResult> {
      const request = await requestById(input.requestId);
      if (!request) return { ok: false, reason: 'not-found' };
      if (!DRAFT_EDITABLE.includes(request.status as ProductRequestStatus)) return { ok: false, reason: 'invalid-status' };
      const [snapshot] = input.restoreRevision === undefined ? [] : await database.select().from(history)
        .where(and(eq(history.requestId, input.requestId), eq(history.revision, input.restoreRevision)));
      if (input.restoreRevision !== undefined && !snapshot) return { ok: false, reason: 'not-found' };
      const check = validateProposal(snapshot ? snapshot.content : input.content, 'draft');
      if (!check.ok) return { ok: false, reason: 'validation', errors: check.errors };
      const [currentRates] = !snapshot && input.baseRevision && input.planningRates === undefined && check.value.delivery
        ? await database.select({ rates: productProposalDrafts.planningRates }).from(productProposalDrafts)
          .where(eq(productProposalDrafts.requestId, input.requestId)) : [];
      const rates = planningRatesSchema.safeParse(snapshot?.planningRates ?? input.planningRates ?? currentRates?.rates ?? {});
      if (!rates.success) return { ok: false, reason: 'validation', errors: ['Check the planning rates, dates and price sources.'] };
      const planningRates = rates.data;
      const content = withDeliveryEstimates(check.value, planningRates) as unknown as Record<string, unknown>;

      if (input.baseRevision === 0) {
        const inserted = await database
          .insert(productProposalDrafts)
          .values({ requestId: input.requestId, revision: 1, content, planningRates, sourceEvaluationRunId: null, updatedBy: input.actor })
          .onConflictDoNothing()
          .returning({ revision: productProposalDrafts.revision });
        if (inserted[0]) return { ok: true, revision: inserted[0].revision };
      } else {
        const [updated] = await database
          .update(productProposalDrafts)
          .set({
            content,
            planningRates,
            revision: sql`${productProposalDrafts.revision} + 1`,
            sourceEvaluationRunId: null,
            updatedBy: input.actor,
            updatedAt: sql`now()`,
          })
          .where(and(eq(productProposalDrafts.requestId, input.requestId), eq(productProposalDrafts.revision, input.baseRevision)))
          .returning({ revision: productProposalDrafts.revision });
        if (updated) return { ok: true, revision: updated.revision };
      }
      const [current] = await database
        .select({ revision: productProposalDrafts.revision })
        .from(productProposalDrafts)
        .where(eq(productProposalDrafts.requestId, input.requestId));
      return { ok: false, reason: 'stale-revision', currentRevision: current?.revision ?? 0 };
    },

    /** Apply a ready AI suggestion. Refused when the draft changed since the suggestion was asked for. */
    async applySuggestion(input: { requestId: string; suggestionId: string; actor: string }): Promise<DraftWriteResult> {
      if (!UUID.test(input.requestId) || !UUID.test(input.suggestionId)) return { ok: false, reason: 'not-found' };
      return database.transaction(async (tx) => {
        const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, input.requestId)).for('update');
        if (!request) return { ok: false as const, reason: 'not-found' as const };
        if (!DRAFT_EDITABLE.includes(request.status as ProductRequestStatus)) return { ok: false as const, reason: 'invalid-status' as const };
        const [suggestion] = await tx
          .select()
          .from(productProposalSuggestions)
          .where(and(eq(productProposalSuggestions.id, input.suggestionId), eq(productProposalSuggestions.requestId, input.requestId)))
          .for('update');
        if (!suggestion || suggestion.status !== 'ready' || !suggestion.content) return { ok: false as const, reason: 'not-found' as const };
        const [draft] = await tx.select().from(productProposalDrafts).where(eq(productProposalDrafts.requestId, input.requestId)).for('update');
        if (!draft || draft.revision !== suggestion.baseRevision) {
          await tx.update(productProposalSuggestions).set({ status: 'stale' }).where(eq(productProposalSuggestions.id, suggestion.id));
          return { ok: false as const, reason: 'stale-revision' as const, currentRevision: draft?.revision ?? 0 };
        }
        const check = validateProposal(suggestion.content, 'draft');
        if (!check.ok) return { ok: false as const, reason: 'validation' as const, errors: check.errors };
        const [updated] = await tx
          .update(productProposalDrafts)
          .set({
            content: withDeliveryEstimates(check.value, draft.planningRates) as unknown as Record<string, unknown>,
            revision: draft.revision + 1,
            sourceEvaluationRunId: null,
            updatedBy: input.actor,
            updatedAt: sql`now()`,
          })
          .where(eq(productProposalDrafts.requestId, input.requestId))
          .returning({ revision: productProposalDrafts.revision });
        await tx.update(productProposalSuggestions).set({ status: 'applied' }).where(eq(productProposalSuggestions.id, suggestion.id));
        return { ok: true as const, revision: updated.revision };
      });
    },

    async discardSuggestion(input: { requestId: string; suggestionId: string }): Promise<{ ok: boolean }> {
      if (!UUID.test(input.requestId) || !UUID.test(input.suggestionId)) return { ok: false };
      const [row] = await database
        .update(productProposalSuggestions)
        .set({ status: 'discarded' })
        .where(and(
          eq(productProposalSuggestions.id, input.suggestionId),
          eq(productProposalSuggestions.requestId, input.requestId),
          inArray(productProposalSuggestions.status, ['pending', 'ready']),
        ))
        .returning({ id: productProposalSuggestions.id });
      return { ok: Boolean(row) };
    },

    /** Ask the requester a question while the request is still under evaluation (EVAL-04). */
    async askClarification(input: { requestId: string; actor: string; question: string }) {
      const question = input.question.trim();
      if (question.length === 0 || question.length > MAX_MESSAGE) return { ok: false as const, reason: 'question-required' as const };
      const request = await requestById(input.requestId);
      if (!request) return { ok: false as const, reason: 'not-found' as const };
      if (request.status !== 'submitted') return { ok: false as const, reason: 'invalid-status' as const };
      const [message] = await database
        .insert(productRequestMessages)
        .values({ requestId: input.requestId, authorOid: input.actor, kind: 'clarification_question', body: question })
        .returning({ id: productRequestMessages.id });
      await notifier.notifyRequester({
        requesterOid: request.requesterOid,
        requestId: request.id,
        title: request.title,
        event: 'clarification-asked',
        key: message.id,
      });
      return { ok: true as const, messageId: message.id };
    },
  };
}

export type ReviewService = ReturnType<typeof createReviewService>;

export const reviewService = createReviewService(defaultDb);
