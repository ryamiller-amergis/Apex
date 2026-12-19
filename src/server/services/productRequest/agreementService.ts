/**
 * Request a Product (V1) — send, decline, accept, and change request (plan Task 11).
 *
 * Each command locks the request row, checks the transition rules in `transitions.ts`, and
 * writes in one transaction. Notifications go out only after the commit, so the losing side of
 * a race emits nothing (IT-01). Acceptance confirms the plan, not funding.
 * Spec: design-docs/request-a-product.md (AGR-02, AGR-03, AGR-04).
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db as defaultDb } from '../../db/drizzle';
import {
  productProposalDecisions,
  productProposalDrafts,
  productProposalVersions,
  productProvisioningOperations,
  productRequestEvaluationRuns,
  productRequestMessages,
  productRequests,
} from '../../db/schema';
import type { ProductRequestStatus, TransitionRejection } from '../../../shared/types/productRequest';
import { validateProposal } from '../../../shared/utils/productRequestProposal';
import { requesterProposal, withDeliveryEstimates } from '../../../shared/utils/deliveryPlan';
import type { ProductRequestsDb } from './intakeService';
import { productRequestNotifier, type ProductRequestNotifier } from './notifications';
import { acceptVersion, declineRequest, declineVersion, requestChanges, sendVersion } from './transitions';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 4000;

export type AgreementFailure =
  | { ok: false; reason: 'not-found' }
  | { ok: false; reason: TransitionRejection }
  | { ok: false; reason: 'no-draft' | 'stale-revision' | 'stale-assessment' }
  | { ok: false; reason: 'validation'; errors: string[] };

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23505';
}

interface ReviewInput {
  requestId: string;
  requesterOid: string;
  proposalVersionId: string;
  comment?: string;
}

export function createAgreementService(database: ProductRequestsDb, notifier: ProductRequestNotifier = productRequestNotifier) {
  async function recordReviewDecision(input: ReviewInput, decision: 'declined' | 'changes_requested'): Promise<
    { ok: true; decisionId: string } | AgreementFailure
  > {
    if (!UUID.test(input.requestId) || !UUID.test(input.proposalVersionId)) return { ok: false, reason: 'not-found' };
    const comment = input.comment?.trim().slice(0, MAX_TEXT) ?? '';
    const result = await database.transaction(async (tx) => {
      const [request] = await tx
        .select()
        .from(productRequests)
        .where(and(eq(productRequests.id, input.requestId), eq(productRequests.requesterOid, input.requesterOid)))
        .for('update');
      if (!request) return { ok: false as const, reason: 'not-found' as const };
      const review = {
        status: request.status as ProductRequestStatus,
        versionId: input.proposalVersionId,
        activeVersionId: request.activeProposalVersionId,
      };
      const step = decision === 'declined' ? declineVersion(review) : requestChanges({ ...review, comment });
      if (!step.ok) return step;
      const [record] = await tx
        .insert(productProposalDecisions)
        .values({
          requestId: input.requestId,
          proposalVersionId: input.proposalVersionId,
          decision,
          decidedBy: input.requesterOid,
          comment: comment || null,
        })
        .returning({ id: productProposalDecisions.id });
      await tx
        .update(productRequests)
        .set({ status: step.next.status, updatedAt: sql`now()` })
        .where(eq(productRequests.id, input.requestId));
      return { ok: true as const, decisionId: record.id, title: request.title };
    });
    if (!result.ok) return result;
    await notifier.notifyPlatformAdmins({
      requestId: input.requestId,
      title: result.title,
      event: decision === 'declined' ? 'proposal-declined' : 'changes-requested',
      key: result.decisionId,
    });
    return { ok: true, decisionId: result.decisionId };
  }

  return {
    /**
     * Send the working draft as a new immutable version. `draftRevision` is the revision the
     * admin reviewed; a newer draft is refused so the admin sends what they saw.
     */
    async sendVersion(input: {
      requestId: string; actor: string; draftRevision: number;
      evaluationId?: string | null; content?: unknown;
    }): Promise<
      { ok: true; versionId: string; versionNumber: number } | AgreementFailure
    > {
      if (!UUID.test(input.requestId)) return { ok: false, reason: 'not-found' };
      const result = await database.transaction(async (tx) => {
        const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, input.requestId)).for('update');
        if (!request || request.status === 'draft') return { ok: false as const, reason: 'not-found' as const };
        const [operation] = await tx
          .select({ id: productProvisioningOperations.id })
          .from(productProvisioningOperations)
          .where(eq(productProvisioningOperations.requestId, input.requestId))
          .limit(1);
        const step = sendVersion({ status: request.status as ProductRequestStatus, provisioningStarted: Boolean(operation) });
        if (!step.ok) return step;

        if (input.evaluationId !== undefined || input.content !== undefined) {
          const runs = productRequestEvaluationRuns;
          const [latest] = await tx.select({ id: runs.id, status: runs.status }).from(runs)
            .where(eq(runs.requestId, input.requestId)).orderBy(desc(runs.attemptNumber)).limit(1);
          if (input.evaluationId !== (latest?.id ?? null) || latest?.status === 'running' || latest?.status === 'pending') {
            return { ok: false as const, reason: 'stale-assessment' as const };
          }
        }
        const [draft] = await tx.select().from(productProposalDrafts).where(eq(productProposalDrafts.requestId, input.requestId)).for('update');
        if (!draft && input.content === undefined) return { ok: false as const, reason: 'no-draft' as const };
        if ((draft?.revision ?? 0) !== input.draftRevision) return { ok: false as const, reason: 'stale-revision' as const };
        const check = validateProposal(input.content === undefined ? draft?.content : input.content, 'send');
        if (!check.ok) return { ok: false as const, reason: 'validation' as const, errors: check.errors };
        if (check.value.recommendation === 'decline') {
          return { ok: false as const, reason: 'validation' as const, errors: ['Use Decline request to confirm the reason.'] };
        }
        const publicCopy = requesterProposal(
          withDeliveryEstimates(check.value, draft?.planningRates), draft?.planningRates?.start, request.answers,
        );
        // A business-only preview must not replace the administrator's underlying delivery plan.
        if (input.content !== undefined && !draft?.content?.delivery) {
          const values = {
            content: check.value as unknown as Record<string, unknown>,
            revision: input.draftRevision + 1, updatedBy: input.actor, sourceEvaluationRunId: null,
          };
          if (draft) {
            await tx.update(productProposalDrafts).set({ ...values, updatedAt: sql`now()` })
              .where(eq(productProposalDrafts.requestId, input.requestId));
          } else {
            const inserted = await tx.insert(productProposalDrafts).values({ requestId: input.requestId, ...values })
              .onConflictDoNothing().returning({ revision: productProposalDrafts.revision });
            if (!inserted.length) return { ok: false as const, reason: 'stale-revision' as const };
          }
        }

        const [last] = await tx
          .select({ versionNumber: productProposalVersions.versionNumber })
          .from(productProposalVersions)
          .where(eq(productProposalVersions.requestId, input.requestId))
          .orderBy(desc(productProposalVersions.versionNumber))
          .limit(1);
        const [version] = await tx
          .insert(productProposalVersions)
          .values({
            requestId: input.requestId,
            versionNumber: (last?.versionNumber ?? 0) + 1,
            content: publicCopy as unknown as Record<string, unknown>,
            sentBy: input.actor,
          })
          .returning();
        await tx
          .update(productRequests)
          .set({ status: step.next.status, activeProposalVersionId: version.id, updatedAt: sql`now()` })
          .where(eq(productRequests.id, input.requestId));
        return {
          ok: true as const,
          versionId: version.id,
          versionNumber: version.versionNumber,
          notify: { requesterOid: request.requesterOid, title: request.title },
        };
      });
      if (!result.ok) return result;
      await notifier.notifyRequester({
        requesterOid: result.notify.requesterOid,
        requestId: input.requestId,
        title: result.notify.title,
        event: 'version-sent',
        key: result.versionId,
      });
      return { ok: true, versionId: result.versionId, versionNumber: result.versionNumber };
    },

    /** Close the request before acceptance. The reason is shown to the requester. */
    async declineRequest(input: { requestId: string; actor: string; reason: string }): Promise<{ ok: true } | AgreementFailure> {
      if (!UUID.test(input.requestId)) return { ok: false, reason: 'not-found' };
      const reason = input.reason.trim().slice(0, MAX_TEXT);
      const result = await database.transaction(async (tx) => {
        const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, input.requestId)).for('update');
        if (!request || request.status === 'draft') return { ok: false as const, reason: 'not-found' as const };
        const step = declineRequest({ status: request.status as ProductRequestStatus, reason });
        if (!step.ok) return step;
        const [message] = await tx
          .insert(productRequestMessages)
          .values({ requestId: input.requestId, authorOid: input.actor, kind: 'decline_reason', body: reason })
          .returning({ id: productRequestMessages.id });
        await tx
          .update(productRequests)
          .set({ status: step.next.status, updatedAt: sql`now()` })
          .where(eq(productRequests.id, input.requestId));
        return { ok: true as const, messageId: message.id, requesterOid: request.requesterOid, title: request.title };
      });
      if (!result.ok) return result;
      await notifier.notifyRequester({
        requesterOid: result.requesterOid,
        requestId: input.requestId,
        title: result.title,
        event: 'declined',
        key: result.messageId,
      });
      return { ok: true };
    },

    /** The requester accepts the active version. A repeat accept returns the recorded outcome. */
    async accept(input: { requestId: string; requesterOid: string; proposalVersionId: string }): Promise<
      { ok: true; duplicate: boolean; decisionId: string } | AgreementFailure
    > {
      if (!UUID.test(input.requestId) || !UUID.test(input.proposalVersionId)) return { ok: false, reason: 'not-found' };
      let result;
      try {
        result = await database.transaction(async (tx) => {
          const [request] = await tx
            .select()
            .from(productRequests)
            .where(and(eq(productRequests.id, input.requestId), eq(productRequests.requesterOid, input.requesterOid)))
            .for('update');
          if (!request) return { ok: false as const, reason: 'not-found' as const };
          const accepted = await tx
            .select({ id: productProposalDecisions.id, versionId: productProposalDecisions.proposalVersionId })
            .from(productProposalDecisions)
            .where(and(eq(productProposalDecisions.requestId, input.requestId), eq(productProposalDecisions.decision, 'accepted')));
          const step = acceptVersion({
            status: request.status as ProductRequestStatus,
            versionId: input.proposalVersionId,
            activeVersionId: request.activeProposalVersionId,
            acceptedVersionIds: accepted.map((a) => a.versionId),
          });
          if (!step.ok) return step;
          if (step.duplicate) {
            const recorded = accepted.find((a) => a.versionId === input.proposalVersionId);
            return { ok: true as const, duplicate: true, decisionId: recorded?.id ?? '', notify: null };
          }
          const [decision] = await tx
            .insert(productProposalDecisions)
            .values({ requestId: input.requestId, proposalVersionId: input.proposalVersionId, decision: 'accepted', decidedBy: input.requesterOid })
            .returning({ id: productProposalDecisions.id });
          await tx
            .update(productRequests)
            .set({ status: step.next.status, updatedAt: sql`now()` })
            .where(eq(productRequests.id, input.requestId));
          return { ok: true as const, duplicate: false, decisionId: decision.id, notify: { title: request.title } };
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const [recorded] = await database
          .select({ id: productProposalDecisions.id })
          .from(productProposalDecisions)
          .where(and(eq(productProposalDecisions.proposalVersionId, input.proposalVersionId), eq(productProposalDecisions.decision, 'accepted')));
        return { ok: true, duplicate: true, decisionId: recorded?.id ?? '' };
      }
      if (!result.ok) return result;
      if (result.notify) {
        await notifier.notifyPlatformAdmins({ requestId: input.requestId, title: result.notify.title, event: 'accepted', key: result.decisionId });
      }
      return { ok: true, duplicate: result.duplicate, decisionId: result.decisionId };
    },

    requestChanges(input: ReviewInput & { comment: string }) {
      return recordReviewDecision(input, 'changes_requested');
    },

    /** Unlike an admin decline, this is a decision on one sent version. */
    declineProposal(input: ReviewInput) {
      return recordReviewDecision(input, 'declined');
    },

    /** The requester answers a clarification question on the same request (EVAL-04). */
    async replyToClarification(input: { requestId: string; requesterOid: string; body: string }): Promise<
      { ok: true; messageId: string } | { ok: false; reason: 'not-found' | 'invalid-status' | 'no-open-question' | 'reply-required' }
    > {
      if (!UUID.test(input.requestId)) return { ok: false, reason: 'not-found' };
      const body = input.body.trim();
      if (body.length === 0 || body.length > MAX_TEXT) return { ok: false, reason: 'reply-required' };
      const result = await database.transaction(async (tx) => {
        const [request] = await tx
          .select()
          .from(productRequests)
          .where(and(eq(productRequests.id, input.requestId), eq(productRequests.requesterOid, input.requesterOid)))
          .for('update');
        if (!request) return { ok: false as const, reason: 'not-found' as const };
        if (request.status !== 'submitted') return { ok: false as const, reason: 'invalid-status' as const };
        const [last] = await tx
          .select({ kind: productRequestMessages.kind })
          .from(productRequestMessages)
          .where(and(
            eq(productRequestMessages.requestId, input.requestId),
            inArray(productRequestMessages.kind, ['clarification_question', 'clarification_reply']),
          ))
          .orderBy(desc(productRequestMessages.createdAt))
          .limit(1);
        if (last?.kind !== 'clarification_question') return { ok: false as const, reason: 'no-open-question' as const };
        const [message] = await tx
          .insert(productRequestMessages)
          .values({ requestId: input.requestId, authorOid: input.requesterOid, kind: 'clarification_reply', body })
          .returning({ id: productRequestMessages.id });
        return { ok: true as const, messageId: message.id, title: request.title };
      });
      if (!result.ok) return result;
      await notifier.notifyPlatformAdmins({ requestId: input.requestId, title: result.title, event: 'clarification-replied', key: result.messageId });
      return { ok: true, messageId: result.messageId };
    },

    /**
     * What the requester may see: sent versions, decisions, clarification messages, the decline
     * reason, and the ADO link once provisioning is complete. Never drafts, AI runs, or suggestions.
     */
    async requesterView(input: { requestId: string; requesterOid: string }) {
      if (!UUID.test(input.requestId)) return null;
      const request = await database.query.productRequests.findFirst({
        where: and(eq(productRequests.id, input.requestId), eq(productRequests.requesterOid, input.requesterOid)),
      });
      if (!request) return null;
      const [versions, decisions, messages, operations] = await Promise.all([
        database.select().from(productProposalVersions).where(eq(productProposalVersions.requestId, input.requestId)).orderBy(desc(productProposalVersions.versionNumber)),
        database.select().from(productProposalDecisions).where(eq(productProposalDecisions.requestId, input.requestId)).orderBy(asc(productProposalDecisions.decidedAt)),
        database.select().from(productRequestMessages).where(eq(productRequestMessages.requestId, input.requestId)).orderBy(asc(productRequestMessages.createdAt)),
        database
          .select({ status: productProvisioningOperations.status, adoProjectUrl: productProvisioningOperations.adoProjectUrl })
          .from(productProvisioningOperations)
          .where(eq(productProvisioningOperations.requestId, input.requestId))
          .orderBy(desc(productProvisioningOperations.createdAt))
          .limit(1),
      ]);
      const operation = operations[0];
      return {
        activeProposalVersionId: request.activeProposalVersionId,
        versions: versions.map((v) => ({ id: v.id, versionNumber: v.versionNumber, content: v.content, sentAt: v.sentAt })),
        decisions: decisions.map((d) => ({ proposalVersionId: d.proposalVersionId, decision: d.decision, comment: d.comment, decidedAt: d.decidedAt })),
        messages: messages.map((m) => ({ id: m.id, kind: m.kind, body: m.body, createdAt: m.createdAt })),
        project: operation?.status === 'complete' && operation.adoProjectUrl ? { url: operation.adoProjectUrl } : null,
      };
    },
  };
}

export type AgreementService = ReturnType<typeof createAgreementService>;

export const agreementService = createAgreementService(defaultDb);
