/**
 * Request a Product (V1) — intake service on a real database (plan Task 5).
 * Covers INT-01 (drafts), INT-03 (attachments on drafts only), INT-04 (one submission per key),
 * REC-01 (owner-only reads and writes), and failed submits keeping the draft.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../src/server/db/schema';
import { createIntakeService } from '../../src/server/services/productRequest/intakeService';
import { createScratchDatabase, ScratchDatabase } from './support/scratch-db';

const MIGRATE_TIMEOUT = 600_000;
const OWNER = 'intake-owner';
const OTHER = 'intake-other';
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64)]);

const complete = {
  title: 'Expense approval tool',
  department: 'Finance',
  request: 'Route expense approvals to managers.',
  problem: 'Approvals take three days by email.',
  audience: 'internal',
  dataSensitivity: 'internal-only',
  existingSolution: 'None known',
};

let scratch: ScratchDatabase;
let pool: pg.Pool;
let svc: ReturnType<typeof createIntakeService>;
let dataRoot: string;
let previousDataDir: string | undefined;

beforeAll(async () => {
  scratch = await createScratchDatabase('intake');
  pool = new pg.Pool({ connectionString: scratch.connectionString, max: 2 });
  svc = createIntakeService(drizzle(pool, { schema }));
  for (const oid of [OWNER, OTHER]) {
    await pool.query(`INSERT INTO app_users (oid, display_name, email) VALUES ($1, $1, $1 || '@example.com')`, [oid]);
  }
  previousDataDir = process.env.AI_PILOT_DATA_DIR;
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'product-intake-service-'));
  process.env.AI_PILOT_DATA_DIR = dataRoot;
}, MIGRATE_TIMEOUT);

afterAll(async () => {
  await pool?.end();
  await scratch?.drop();
  if (previousDataDir === undefined) delete process.env.AI_PILOT_DATA_DIR;
  else process.env.AI_PILOT_DATA_DIR = previousDataDir;
  fs.rmSync(dataRoot, { recursive: true, force: true });
}, MIGRATE_TIMEOUT);

async function newDraft(requesterOid = OWNER) {
  return svc.createDraft({ requesterOid, requesterName: 'Dana Ruiz' });
}

async function statusOf(id: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(`SELECT status FROM product_requests WHERE id = $1`, [id]);
  return rows[0].status;
}

describe('drafts (INT-01)', () => {
  it('creates a draft that carries the requester name as a prefilled answer', async () => {
    const draft = await newDraft();
    expect(draft.status).toBe('draft');
    const stored = await svc.getOwn(draft.id, OWNER);
    expect(stored?.answers).toMatchObject({ requesterName: 'Dana Ruiz' });
  });

  it('saves known answers and ignores fields the requester may not set', async () => {
    const draft = await newDraft();
    const result = await svc.saveDraft({
      id: draft.id,
      requesterOid: OWNER,
      answers: { problem: 'Slow approvals', status: 'accepted', requesterOid: OTHER },
    });
    expect(result.ok).toBe(true);
    const stored = await svc.getOwn(draft.id, OWNER);
    expect(stored?.answers).toMatchObject({ problem: 'Slow approvals' });
    expect(stored?.answers).not.toHaveProperty('status');
    expect(stored?.answers).not.toHaveProperty('requesterOid');
    expect(stored?.status).toBe('draft');
  });
});

describe('submit (INT-02, INT-04)', () => {
  it('keeps the draft when the questionnaire is incomplete', async () => {
    const draft = await newDraft();
    await svc.saveDraft({ id: draft.id, requesterOid: OWNER, answers: { ...complete, problem: '' } });
    const result = await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-fail-01' });
    expect(result).toMatchObject({ ok: false, reason: 'validation' });
    expect(await statusOf(draft.id)).toBe('draft');
  });

  it('submits a complete draft once', async () => {
    const draft = await newDraft();
    await svc.saveDraft({ id: draft.id, requesterOid: OWNER, answers: complete });
    const result = await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-ok-0001' });
    expect(result).toMatchObject({ ok: true, duplicate: false, request: { id: draft.id, status: 'submitted' } });
    expect(await statusOf(draft.id)).toBe('submitted');
  });

  it('keeps the AI product preference when a draft is saved and submitted', async () => {
    const draft = await newDraft();
    await svc.saveDraft({ id: draft.id, requesterOid: OWNER, answers: { ...complete, aiPreference: 'no' } });
    expect(await svc.getOwn(draft.id, OWNER)).toMatchObject({ answers: { aiPreference: 'no' } });
    const result = await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-ai-preference' });
    expect(result.ok).toBe(true);
    expect(await svc.getOwn(draft.id, OWNER)).toMatchObject({ status: 'submitted', answers: { aiPreference: 'no' } });
  });

  it('returns the recorded result for a repeated submit with the same key', async () => {
    const draft = await newDraft();
    await svc.saveDraft({ id: draft.id, requesterOid: OWNER, answers: complete });
    await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-rep-0001' });
    const again = await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-rep-0001' });
    expect(again).toMatchObject({ ok: true, duplicate: true });

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM product_requests WHERE submission_intent_key = $1`, [
      'intent-rep-0001',
    ]);
    expect(rows[0].n).toBe(1);
  });

  it('refuses a different key on a request that is already submitted', async () => {
    const draft = await newDraft();
    await svc.saveDraft({ id: draft.id, requesterOid: OWNER, answers: complete });
    await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-first-01' });
    const result = await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-second-1' });
    expect(result).toEqual({ ok: false, reason: 'not-draft' });
  });

  it('refuses a key that another request already used', async () => {
    const first = await newDraft();
    await svc.saveDraft({ id: first.id, requesterOid: OWNER, answers: complete });
    await svc.submit({ id: first.id, requesterOid: OWNER, submissionIntentKey: 'intent-shared-1' });

    const second = await newDraft();
    await svc.saveDraft({ id: second.id, requesterOid: OWNER, answers: complete });
    const result = await svc.submit({ id: second.id, requesterOid: OWNER, submissionIntentKey: 'intent-shared-1' });
    expect(result).toEqual({ ok: false, reason: 'intent-key-in-use' });
    expect(await statusOf(second.id)).toBe('draft');
  });
});

describe('ownership (REC-01)', () => {
  it('hides another user\'s request, edits, and submits behind not-found', async () => {
    const draft = await newDraft();
    expect(await svc.getOwn(draft.id, OTHER)).toBeNull();
    expect(await svc.saveDraft({ id: draft.id, requesterOid: OTHER, answers: { problem: 'x' } })).toEqual({
      ok: false,
      reason: 'not-found',
    });
    expect(await svc.submit({ id: draft.id, requesterOid: OTHER, submissionIntentKey: 'intent-other-01' })).toEqual({
      ok: false,
      reason: 'not-found',
    });
  });

  it('lists only the caller\'s own requests', async () => {
    const mine = await newDraft(OWNER);
    const theirs = await newDraft(OTHER);
    const ids = (await svc.listOwn(OWNER)).map((r) => r.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
  });

  it('treats a malformed id as not found without a database error', async () => {
    expect(await svc.getOwn('not-a-uuid', OWNER)).toBeNull();
  });
});

describe('attachments on drafts (INT-03)', () => {
  it('stores an accepted file on a draft and lists it with the request', async () => {
    const draft = await newDraft();
    const result = await svc.addAttachments({
      id: draft.id,
      requesterOid: OWNER,
      files: [{ fileName: 'scope.pdf', bytes: PDF }],
    });
    expect(result).toMatchObject({ ok: true, rejected: [] });
    const stored = await svc.getOwn(draft.id, OWNER);
    expect(stored?.attachments).toHaveLength(1);
    expect(stored?.attachments[0]).toMatchObject({ fileName: 'scope.pdf', byteSize: PDF.length });
  });

  it('returns the file bytes to its owner and nothing to another user', async () => {
    const draft = await newDraft();
    const added = await svc.addAttachments({ id: draft.id, requesterOid: OWNER, files: [{ fileName: 'scope.pdf', bytes: PDF }] });
    if (!added.ok) throw new Error('setup failed');
    const attachmentId = added.stored[0].id;

    const owned = await svc.getAttachmentForOwner({ id: draft.id, requesterOid: OWNER, attachmentId });
    expect(owned?.bytes.equals(PDF)).toBe(true);
    expect(await svc.getAttachmentForOwner({ id: draft.id, requesterOid: OTHER, attachmentId })).toBeNull();
  });

  it('refuses new files after submission', async () => {
    const draft = await newDraft();
    await svc.saveDraft({ id: draft.id, requesterOid: OWNER, answers: complete });
    await svc.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: 'intent-files-01' });
    const result = await svc.addAttachments({ id: draft.id, requesterOid: OWNER, files: [{ fileName: 'late.pdf', bytes: PDF }] });
    expect(result).toEqual({ ok: false, reason: 'not-draft' });
  });

  it('removes a file from a draft and from disk', async () => {
    const draft = await newDraft();
    const added = await svc.addAttachments({ id: draft.id, requesterOid: OWNER, files: [{ fileName: 'scope.pdf', bytes: PDF }] });
    if (!added.ok) throw new Error('setup failed');
    const [stored] = added.stored;
    // The service never exposes storagePath to callers, so read it from the row for this check.
    const { rows: storedRows } = await pool.query<{ storage_path: string }>(
      `SELECT storage_path FROM product_request_attachments WHERE id = $1`,
      [stored.id],
    );
    const absolute = path.join(dataRoot, storedRows[0].storage_path);
    expect(fs.existsSync(absolute)).toBe(true);

    const removed = await svc.removeAttachment({ id: draft.id, requesterOid: OWNER, attachmentId: stored.id });
    expect(removed).toEqual({ ok: true });
    expect(fs.existsSync(absolute)).toBe(false);
    const after = await svc.getOwn(draft.id, OWNER);
    expect(after?.attachments).toHaveLength(0);
  });

  it('keeps the request row when a removal targets an unknown attachment', async () => {
    const draft = await newDraft();
    const result = await svc.removeAttachment({
      id: draft.id,
      requesterOid: OWNER,
      attachmentId: '6f1d2c3e-4b5a-4987-8a6b-1c2d3e4f5a6b',
    });
    expect(result).toEqual({ ok: false, reason: 'not-found' });
    const { rows } = await pool.query(`SELECT id FROM product_requests WHERE id = $1`, [draft.id]);
    expect(rows).toHaveLength(1);
  });
});
