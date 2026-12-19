import { eq } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../../src/server/db/schema';
import { cacheCanvas, canvasView, readCanvas, type PrivateCanvas } from '../../src/server/services/productRequest/canvasCache';
import { createScratchDatabase, type ScratchDatabase } from './support/scratch-db';

let scratch: ScratchDatabase;
let pool: pg.Pool;
let mockDb: NodePgDatabase<typeof schema>;
jest.mock('../../src/server/db/drizzle', () => ({ get db() { return mockDb; } }));

beforeAll(async () => {
  scratch = await createScratchDatabase('proposalstorage');
  pool = new pg.Pool({ connectionString: scratch.connectionString });
  mockDb = drizzle(pool, { schema });
  await mockDb.insert(schema.appUsers).values([{ oid: 'admin' }, { oid: 'other' }]);
}, 600_000);

afterAll(async () => {
  await pool?.end();
  await scratch?.drop();
}, 600_000);

async function createRequest() {
  const [request] = await mockDb.insert(schema.productRequests).values({
    requesterOid: 'admin', requesterName: 'Admin', department: 'Finance', title: 'Expenses',
  }).returning();
  return request.id;
}

function scenario(recommendation: string): PrivateCanvas {
  const document = {
    recommendation, reason: 'Cost', changeIf: '', owner: 'Finance', action: 'Review',
    success: '', citations: [], sections: [], options: [],
  };
  return {
    brief: { document, sources: [], warnings: [], files: [] },
    inputs: document, assumptions: '', publicQuery: '', web: [],
  };
}

it('keeps the winning private canvas and its ID for each scope, even before evaluation', async () => {
  const requestId = await createRequest();
  const scope = { requestId, userId: 'admin', evaluationId: null, revision: 0 };
  const initial = scenario('Initial');
  const refined = scenario('Refined');
  await cacheCanvas(scope, initial, true);
  await cacheCanvas(scope, refined, false);
  expect(await cacheCanvas(scope, initial, true)).toEqual(refined);
  const saved = await readCanvas(scope);
  expect(saved).toEqual(refined);
  expect(canvasView(saved!).id).toBe(canvasView(refined).id);
  expect(await readCanvas({ ...scope, userId: 'other' })).toBeNull();
  expect(await readCanvas({ ...scope, revision: 1 })).toBeNull();
  expect(await readCanvas({ ...scope, requestId: await createRequest() })).toBeNull();

  const [run] = await mockDb.insert(schema.productRequestEvaluationRuns).values({
    requestId, attemptNumber: 1, status: 'draft_ready',
  }).returning();
  const evaluated = { ...scope, evaluationId: run.id };
  expect(await readCanvas(evaluated)).toBeNull();
  await Promise.all([cacheCanvas(evaluated, initial, true), cacheCanvas(evaluated, refined, false)]);
  expect(await readCanvas(evaluated)).toEqual(refined);
  await mockDb.delete(schema.productRequests).where(eq(schema.productRequests.id, requestId));
  expect(await readCanvas(scope)).toBeNull();
  expect(await readCanvas(evaluated)).toBeNull();
});

it('archives the prior draft only on revision change and deletes history with the request', async () => {
  const requestId = await createRequest();
  const { productProposalDrafts: drafts, productProposalHistory: history } = schema;
  const [draft] = await mockDb.insert(drafts).values({
    requestId, updatedBy: 'admin', content: { title: 'First' },
  }).returning();
  expect(draft.planningRates).toEqual({});
  const snapshots = () => mockDb.select().from(history).where(eq(history.requestId, requestId));
  const planningRates = { engineer: 95 };
  await mockDb.update(drafts).set({ planningRates }).where(eq(drafts.requestId, requestId));
  expect(await snapshots()).toEqual([]);
  await mockDb.update(drafts).set({
    revision: 2, content: { title: 'Second' }, planningRates: { engineer: 105 },
    updatedBy: 'other', updatedAt: new Date().toISOString(),
  }).where(eq(drafts.requestId, requestId));
  expect(await snapshots()).toEqual([{
    requestId, revision: 1, content: draft.content, planningRates, updatedBy: 'admin', updatedAt: draft.updatedAt,
  }]);
  await mockDb.delete(schema.productRequests).where(eq(schema.productRequests.id, requestId));
  expect(await snapshots()).toEqual([]);
});
