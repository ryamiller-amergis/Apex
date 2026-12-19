/**
 * Request a Product (V1) — intake service (plan Task 5).
 *
 * Every method takes the caller's id and checks ownership. A request the caller does not own
 * behaves as if it does not exist. Submission uses a conditional update, so a repeated submit
 * with the same key returns the recorded result instead of creating a second submission.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { db as defaultDb } from '../../db/drizzle';
import { productRequestAttachments, productRequests } from '../../db/schema';
import { validateQuestionnaire } from '../../../shared/utils/productRequestValidation';
import { readRequestFile, removeRequestFile, storeAcceptedFiles } from './fileStorage';
import type { RejectedFile } from './fileRules';

export type ProductRequestsDb = typeof defaultDb;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Answers a requester may set. Status, owner, and ids are never taken from the request body. */
const EDITABLE_FIELDS = [
  'title',
  'requesterName',
  'department',
  'request',
  'problem',
  'audience',
  'dataSensitivity',
  'existingSolution',
  'aiPreference',
  'advantage',
  'constraints',
  'budget',
  'targetDate',
  'requestType',
  'existingSystemStack',
] as const;

function pickEditable(input: Record<string, unknown>): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const key of EDITABLE_FIELDS) {
    if (key in input) picked[key] = input[key];
  }
  return picked;
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === '23505';
}

export type SubmitResult =
  | { ok: true; duplicate: boolean; request: { id: string; title: string; status: string; submittedAt: string | null } }
  | { ok: false; reason: 'not-found' | 'not-draft' | 'intent-key-in-use' }
  | { ok: false; reason: 'validation'; errors: Record<string, string> };

export function createIntakeService(database: ProductRequestsDb) {
  function summary(row: { id: string; title: string; status: string; submittedAt: string | null }) {
    return { id: row.id, title: row.title, status: row.status, submittedAt: row.submittedAt };
  }

  /** Owner-scoped load. Returns null for another user's request or a malformed id. */
  async function owned(id: string, requesterOid: string) {
    if (!UUID.test(id)) return null;
    const row = await database.query.productRequests.findFirst({
      where: and(eq(productRequests.id, id), eq(productRequests.requesterOid, requesterOid)),
      with: { attachments: true },
    });
    return row ?? null;
  }

  function attachmentMeta(a: {
    id: string;
    fileName: string;
    contentType: string;
    byteSize: number;
    createdAt: string;
  }) {
    return { id: a.id, fileName: a.fileName, contentType: a.contentType, byteSize: a.byteSize, createdAt: a.createdAt };
  }

  return {
    async createDraft(input: { requesterOid: string; requesterName: string }) {
      const [row] = await database
        .insert(productRequests)
        .values({
          requesterOid: input.requesterOid,
          requesterName: input.requesterName,
          department: '',
          title: '',
          answers: { requesterName: input.requesterName },
        })
        .returning();
      return { id: row.id, status: row.status, answers: row.answers };
    },

    async listOwn(requesterOid: string) {
      const rows = await database.query.productRequests.findMany({
        where: eq(productRequests.requesterOid, requesterOid),
        orderBy: [desc(productRequests.createdAt)],
      });
      return rows.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        createdAt: row.createdAt,
        submittedAt: row.submittedAt,
      }));
    },

    async getOwn(id: string, requesterOid: string) {
      const row = await owned(id, requesterOid);
      if (!row) return null;
      return {
        id: row.id,
        status: row.status,
        answers: row.answers,
        submittedAt: row.submittedAt,
        attachments: row.attachments.map(attachmentMeta),
      };
    },

    async saveDraft(input: { id: string; requesterOid: string; answers: Record<string, unknown> }) {
      const row = await owned(input.id, input.requesterOid);
      if (!row) return { ok: false as const, reason: 'not-found' as const };
      if (row.status !== 'draft') return { ok: false as const, reason: 'not-draft' as const };

      const merged = { ...(row.answers ?? {}), ...pickEditable(input.answers) };
      const [updated] = await database
        .update(productRequests)
        .set({
          answers: merged,
          draftRevision: sql`${productRequests.draftRevision} + 1`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(productRequests.id, input.id),
            eq(productRequests.requesterOid, input.requesterOid),
            eq(productRequests.status, 'draft'),
          ),
        )
        .returning();
      if (!updated) return { ok: false as const, reason: 'not-draft' as const };
      return { ok: true as const, request: summary(updated) };
    },

    async submit(input: { id: string; requesterOid: string; submissionIntentKey: string }): Promise<SubmitResult> {
      const sameKey = await database.query.productRequests.findFirst({
        where: eq(productRequests.submissionIntentKey, input.submissionIntentKey),
      });
      if (sameKey) {
        if (sameKey.id === input.id && sameKey.requesterOid === input.requesterOid) {
          return { ok: true, duplicate: true, request: summary(sameKey) };
        }
        return { ok: false, reason: 'intent-key-in-use' };
      }

      const row = await owned(input.id, input.requesterOid);
      if (!row) return { ok: false, reason: 'not-found' };
      if (row.status !== 'draft') return { ok: false, reason: 'not-draft' };

      const check = validateQuestionnaire(row.answers);
      if (!check.ok) return { ok: false, reason: 'validation', errors: check.errors };

      try {
        const [updated] = await database
          .update(productRequests)
          .set({
            title: check.value.title,
            requesterName: check.value.requesterName,
            department: check.value.department,
            answers: check.value as unknown as Record<string, unknown>,
            status: 'submitted',
            submissionIntentKey: input.submissionIntentKey,
            submittedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(productRequests.id, input.id),
              eq(productRequests.requesterOid, input.requesterOid),
              eq(productRequests.status, 'draft'),
            ),
          )
          .returning();

        if (updated) return { ok: true, duplicate: false, request: summary(updated) };

        // Another call with the same key won the race. Report its result.
        const won = await owned(input.id, input.requesterOid);
        if (won && won.submissionIntentKey === input.submissionIntentKey) {
          return { ok: true, duplicate: true, request: summary(won) };
        }
        return { ok: false, reason: 'not-draft' };
      } catch (error) {
        if (isUniqueViolation(error)) return { ok: false, reason: 'intent-key-in-use' };
        throw error;
      }
    },

    async addAttachments(input: {
      id: string;
      requesterOid: string;
      files: ReadonlyArray<{ fileName: string; bytes: Buffer }>;
    }): Promise<
      | { ok: true; stored: ReturnType<typeof attachmentMeta>[]; rejected: RejectedFile[] }
      | { ok: false; reason: 'not-found' | 'not-draft' }
    > {
      const row = await owned(input.id, input.requesterOid);
      if (!row) return { ok: false, reason: 'not-found' };
      if (row.status !== 'draft') return { ok: false, reason: 'not-draft' };

      const existingBytes = row.attachments.reduce((sum, a) => sum + a.byteSize, 0);
      const result = storeAcceptedFiles({
        requestId: input.id,
        files: input.files,
        stored: { count: row.attachments.length, bytes: existingBytes },
      });
      if (result.stored.length === 0) return { ok: true, stored: [], rejected: result.rejected };

      // Submission fixes the file set. Serialize attachment changes with that update.
      const inserted = await database.transaction(async (tx) => {
        const [locked] = await tx.select({ status: productRequests.status }).from(productRequests)
          .where(eq(productRequests.id, input.id)).for('update');
        if (locked?.status !== 'draft') return null;
        return tx.insert(productRequestAttachments)
          .values(result.stored.map((file) => ({
            requestId: input.id,
            uploadedBy: input.requesterOid,
            fileName: file.fileName,
            contentType: file.contentType,
            byteSize: file.byteSize,
            storagePath: file.storagePath,
          })))
          .returning();
      });
      if (!inserted) {
        for (const file of result.stored) removeRequestFile(file.storagePath);
        return { ok: false, reason: 'not-draft' };
      }
      return { ok: true, stored: inserted.map(attachmentMeta), rejected: result.rejected };
    },

    async removeAttachment(input: {
      id: string;
      requesterOid: string;
      attachmentId: string;
    }): Promise<{ ok: true } | { ok: false; reason: 'not-found' | 'not-draft' }> {
      const row = await owned(input.id, input.requesterOid);
      if (!row) return { ok: false, reason: 'not-found' };
      if (row.status !== 'draft') return { ok: false, reason: 'not-draft' };

      const attachment = row.attachments.find((a) => a.id === input.attachmentId);
      if (!attachment) return { ok: false, reason: 'not-found' };

      const removed = await database.transaction(async (tx) => {
        const [locked] = await tx.select({ status: productRequests.status }).from(productRequests)
          .where(eq(productRequests.id, input.id)).for('update');
        if (locked?.status !== 'draft') return false;
        await tx.delete(productRequestAttachments).where(eq(productRequestAttachments.id, attachment.id));
        return true;
      });
      if (!removed) return { ok: false, reason: 'not-draft' };
      try {
        removeRequestFile(attachment.storagePath);
      } catch {
        // The row is already gone. A leftover file is cleaned up by storage housekeeping.
      }
      return { ok: true };
    },

    async getAttachmentForOwner(input: { id: string; requesterOid: string; attachmentId: string }) {
      const row = await owned(input.id, input.requesterOid);
      if (!row) return null;
      const attachment = row.attachments.find((a) => a.id === input.attachmentId);
      if (!attachment) return null;
      return {
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        bytes: readRequestFile(attachment.storagePath),
      };
    },
  };
}

/** Default instance used by the routes. */
export const intakeService = createIntakeService(defaultDb);
