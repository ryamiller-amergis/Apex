/**
 * Request a Product (V1) — schema contracts (plan Task 1, IT-01 setup).
 * Covers INT-04 (one submission per intent key), AGR-03 (one accept per version),
 * AGR-04 (sent versions are immutable), ADO-03 (one provisioning operation per version),
 * and REC-02 (cascade cleanup of attachments).
 */
import pg from 'pg';
import {
  createScratchDatabase,
  listTables,
  migrateDown,
  migrateUp,
  migrationsFromFileThroughTip,
  ScratchDatabase,
} from './support/scratch-db';

const MIGRATE_TIMEOUT = 600_000;
const MIGRATION_FILE = '20261217100000_product-requests-intake.sql';

const TABLES = [
  'product_requests',
  'product_request_attachments',
  'product_request_evaluation_runs',
  'product_proposal_drafts',
  'product_proposal_versions',
  'product_proposal_decisions',
  'product_provisioning_operations',
] as const;

const UNIQUE_INDEXES = [
  'uq_product_requests_submission_intent',
  'uq_product_request_evaluation_runs_attempt',
  'uq_product_proposal_versions_number',
  'uq_product_proposal_decisions_one_accept',
  'uq_product_provisioning_operations_version',
] as const;

const USER_OID = 'product-intake-user';

let scratch: ScratchDatabase;
let client: pg.Client;

beforeAll(async () => {
  scratch = await createScratchDatabase('productintake');
  client = new pg.Client({ connectionString: scratch.connectionString });
  await client.connect();
  await client.query(
    `INSERT INTO app_users (oid, display_name, email) VALUES ($1, 'Test Admin', 'admin@example.com')`,
    [USER_OID],
  );
}, MIGRATE_TIMEOUT);

afterAll(async () => {
  await client?.end();
  await scratch?.drop();
}, MIGRATE_TIMEOUT);

async function seedRequest(submissionIntentKey: string | null = null): Promise<string> {
  const status = submissionIntentKey ? 'submitted' : 'draft';
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO product_requests (requester_oid, requester_name, department, title, status, submission_intent_key)
     VALUES ($1, 'Requester', 'Finance', 'Expense tool', $2, $3)
     RETURNING id`,
    [USER_OID, status, submissionIntentKey],
  );
  return rows[0].id;
}

async function seedVersion(requestId: string, versionNumber = 1): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO product_proposal_versions (request_id, version_number, content, sent_by)
     VALUES ($1, $2, '{"outcome":"build"}'::jsonb, $3)
     RETURNING id`,
    [requestId, versionNumber, USER_OID],
  );
  return rows[0].id;
}

describe('Request a Product schema', () => {
  it('creates every Request a Product table', async () => {
    const tables = await listTables(scratch.connectionString);
    for (const table of TABLES) {
      expect(tables).toContain(table);
    }
  });

  it('creates every uniqueness index the spec requires', async () => {
    const { rows } = await client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)`,
      [UNIQUE_INDEXES as unknown as string[]],
    );
    expect(rows.map((row) => row.indexname).sort()).toEqual([...UNIQUE_INDEXES].sort());
  });

  it('rejects a second submission that reuses an intent key (INT-04)', async () => {
    await seedRequest('intent-dup-1');
    await expect(seedRequest('intent-dup-1')).rejects.toMatchObject({ code: '23505' });
  });

  it('allows many unsubmitted drafts with no intent key (INT-04)', async () => {
    await expect(seedRequest(null)).resolves.toEqual(expect.any(String));
    await expect(seedRequest(null)).resolves.toEqual(expect.any(String));
  });

  it('rejects two evaluation runs with the same attempt number', async () => {
    const requestId = await seedRequest(null);
    await client.query(
      `INSERT INTO product_request_evaluation_runs (request_id, attempt_number, status) VALUES ($1, 1, 'pending')`,
      [requestId],
    );
    await expect(
      client.query(
        `INSERT INTO product_request_evaluation_runs (request_id, attempt_number, status) VALUES ($1, 1, 'pending')`,
        [requestId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a second accept for the same proposal version (AGR-03)', async () => {
    const requestId = await seedRequest(null);
    const versionId = await seedVersion(requestId);
    await client.query(
      `INSERT INTO product_proposal_decisions (request_id, proposal_version_id, decision, decided_by)
       VALUES ($1, $2, 'accepted', $3)`,
      [requestId, versionId, USER_OID],
    );
    await expect(
      client.query(
        `INSERT INTO product_proposal_decisions (request_id, proposal_version_id, decision, decided_by)
         VALUES ($1, $2, 'accepted', $3)`,
        [requestId, versionId, USER_OID],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('allows a change request on a version that was not accepted, and requires its comment', async () => {
    const requestId = await seedRequest(null);
    const versionId = await seedVersion(requestId);
    await expect(
      client.query(
        `INSERT INTO product_proposal_decisions (request_id, proposal_version_id, decision, decided_by, comment)
         VALUES ($1, $2, 'changes_requested', $3, 'Please cut scope')`,
        [requestId, versionId, USER_OID],
      ),
    ).resolves.toBeDefined();
    await expect(
      client.query(
        `INSERT INTO product_proposal_decisions (request_id, proposal_version_id, decision, decided_by)
         VALUES ($1, $2, 'changes_requested', $3)`,
        [requestId, versionId, USER_OID],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('keeps sent proposal versions immutable (AGR-04)', async () => {
    const requestId = await seedRequest(null);
    const versionId = await seedVersion(requestId);
    await expect(
      client.query(`UPDATE product_proposal_versions SET content = '{}'::jsonb WHERE id = $1`, [versionId]),
    ).rejects.toThrow(/immutable/);
  });

  it('rejects two provisioning operations for one accepted version (ADO-03)', async () => {
    const requestId = await seedRequest(null);
    const versionId = await seedVersion(requestId);
    await client.query(
      `INSERT INTO product_provisioning_operations (request_id, proposal_version_id, status, created_by)
       VALUES ($1, $2, 'creating_project', $3)`,
      [requestId, versionId, USER_OID],
    );
    await expect(
      client.query(
        `INSERT INTO product_provisioning_operations (request_id, proposal_version_id, status, created_by)
         VALUES ($1, $2, 'creating_project', $3)`,
        [requestId, versionId, USER_OID],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('removes attachments when their request is deleted (REC-02)', async () => {
    const requestId = await seedRequest(null);
    await client.query(
      `INSERT INTO product_request_attachments (request_id, uploaded_by, file_name, content_type, byte_size, storage_path)
       VALUES ($1, $2, 'scope.pdf', 'application/pdf', 1024, 'product-requests/x/scope.pdf')`,
      [requestId, USER_OID],
    );
    await client.query(`DELETE FROM product_requests WHERE id = $1`, [requestId]);
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM product_request_attachments WHERE request_id = $1`,
      [requestId],
    );
    expect(rows[0].count).toBe('0');
  });

  // Runs last: it rolls the scratch database back and forward, so earlier tests must not depend on it.
  it('rolls back and re-applies cleanly', async () => {
    await client.end();
    await migrateDown(scratch.connectionString, migrationsFromFileThroughTip(MIGRATION_FILE));
    const afterDown = await listTables(scratch.connectionString);
    for (const table of TABLES) {
      expect(afterDown).not.toContain(table);
    }

    await migrateUp(scratch.connectionString);
    const afterUp = await listTables(scratch.connectionString);
    for (const table of TABLES) {
      expect(afterUp).toContain(table);
    }
    client = new pg.Client({ connectionString: scratch.connectionString });
    await client.connect();
  });
});
