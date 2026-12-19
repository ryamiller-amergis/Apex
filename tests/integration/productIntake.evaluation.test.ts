/**
 * Request a Product (V1) — evaluation runs on a real database (plan Tasks 7 and 9).
 * Covers EVAL-01 (no agreement or provisioning side effects), EVAL-02 (labels, data handling),
 * and EVAL-04 (failure keeps the request, retry links to the same request, late results).
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../src/server/db/schema';
import { createIntakeService } from '../../src/server/services/productRequest/intakeService';
import { createReviewService } from '../../src/server/services/productRequest/reviewService';
import { createAgreementService } from '../../src/server/services/productRequest/agreementService';
import {
  createEvaluationRunService,
  defaultEvaluationInputs,
} from '../../src/server/services/productRequest/evaluationRuns';
import { EVALUATION_FIXTURES, suggestionFixture } from '../../src/server/services/productRequest/evaluationFixtures';
import { PRODUCT_REQUEST_BEDROCK_MODEL } from '../../src/server/services/productRequest/evaluationAdapter';
import type { invokeBedrockText } from '../../src/server/services/bedrockService';
import { productRequestPdf } from './support/product-request-pdf';
import { createScratchDatabase, ScratchDatabase } from './support/scratch-db';

const MIGRATE_TIMEOUT = 600_000;
const OWNER = 'eval-owner';
const ADMIN = 'eval-admin';

const answers = {
  title: 'Equipment requests',
  department: 'Facilities',
  request: 'A form to request equipment.',
  problem: 'Requests get lost in email.',
  audience: 'internal',
  dataSensitivity: 'internal-only',
  existingSolution: 'None known',
};

let scratch: ScratchDatabase;
let pool: pg.Pool;
let dataRoot: string;
let previousDataDir: string | undefined;
let intake: ReturnType<typeof createIntakeService>;
let review: ReturnType<typeof createReviewService>;
let invokeText: jest.MockedFunction<typeof invokeBedrockText>;
let runs: ReturnType<typeof createEvaluationRunService>;

beforeAll(async () => {
  scratch = await createScratchDatabase('evaluation');
  pool = new pg.Pool({ connectionString: scratch.connectionString, max: 4 });
  const database = drizzle(pool, { schema });
  intake = createIntakeService(database);
  review = createReviewService(database);
  invokeText = jest.fn();
  runs = createEvaluationRunService(database, { ...defaultEvaluationInputs, invokeText });
  for (const oid of [OWNER, ADMIN]) {
    await pool.query(`INSERT INTO app_users (oid, display_name, email) VALUES ($1, $1, $1 || '@example.com')`, [oid]);
  }
  previousDataDir = process.env.AI_PILOT_DATA_DIR;
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'product-intake-eval-'));
  process.env.AI_PILOT_DATA_DIR = dataRoot;
}, MIGRATE_TIMEOUT);

afterAll(async () => {
  await pool?.end();
  await scratch?.drop();
  if (previousDataDir === undefined) delete process.env.AI_PILOT_DATA_DIR;
  else process.env.AI_PILOT_DATA_DIR = previousDataDir;
  fs.rmSync(dataRoot, { recursive: true, force: true });
}, MIGRATE_TIMEOUT);

beforeEach(() => {
  const { evaluation, proposal } = EVALUATION_FIXTURES.build;
  invokeText.mockReset().mockImplementation(async (_prompt, _usage, options) =>
    JSON.stringify((options?.outputSchema?.required as string[])?.includes('evaluation') ? { evaluation, proposal } : { proposal }));
});

afterEach(async () => {
  // No queued work carries over between scheduler tests.
  await pool?.query(`DELETE FROM product_requests`);
});

async function submitted(extra: Record<string, unknown> = {}, files: Array<{ fileName: string; bytes: Buffer }> = []) {
  const draft = await intake.createDraft({ requesterOid: OWNER, requesterName: 'Dana Ruiz' });
  await intake.saveDraft({ id: draft.id, requesterOid: OWNER, answers: { ...answers, ...extra } });
  if (files.length > 0) await intake.addAttachments({ id: draft.id, requesterOid: OWNER, files });
  const result = await intake.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: `key-${draft.id}` });
  if (!result.ok) throw new Error('submit failed');
  return draft.id;
}

async function runRows(requestId: string) {
  const { rows } = await pool.query(
    `SELECT id, attempt_number, status, error_category, failure_detail, input_snapshot, result, bedrock_model_id, started_at
       FROM product_request_evaluation_runs WHERE request_id = $1 ORDER BY attempt_number`,
    [requestId],
  );
  return rows;
}

async function draftOf(requestId: string) {
  const { rows } = await pool.query(`SELECT revision, content, source_evaluation_run_id FROM product_proposal_drafts WHERE request_id = $1`, [requestId]);
  return rows[0] ?? null;
}

describe('start (EVAL-01, EVAL-02)', () => {
  it('waits for approval, then accepts an explicit evaluation without attachments', async () => {
    const id = await submitted({ aiPreference: 'yes' }, [
      { fileName: 'scope.txt', bytes: Buffer.from('Scope notes') },
      { fileName: 'diagram.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) },
    ]);
    expect(await runs.start({ requestId: id, requestedBy: null, allowFileText: false })).toEqual({ ok: false, reason: 'awaiting-ai-review' });
    expect(await runs.processNextEvaluation()).toBe(false);
    expect(await runRows(id)).toEqual([]);
    expect((await review.listQueue())[0].evaluationStatus).toBe('awaiting_ai_review');
    const started = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    expect(started).toMatchObject({ ok: true, attemptNumber: 1, status: 'pending' });
    expect(invokeText).not.toHaveBeenCalled();
    expect(await runs.processNextEvaluation()).toBe(true);
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect(invokeText.mock.calls[0][2]?.outputSchema?.required).toEqual(['evaluation', 'proposal']);
    const [prompt, usage, options] = invokeText.mock.calls[0];
    expect(prompt).not.toContain('Scope notes');
    expect(prompt).toContain('Requester preference for AI features in the proposed product: Yes');
    expect(usage).toMatchObject({ project: 'Apex', feature: 'product-request' });
    expect(options).toMatchObject({
      modelId: PRODUCT_REQUEST_BEDROCK_MODEL,
      maxAttempts: 1,
      systemPrompt: expect.stringContaining('Response contract'),
      temperature: 0.2,
    });

    const [run] = await runRows(id);
    expect(run).toMatchObject({ status: 'draft_ready', bedrock_model_id: PRODUCT_REQUEST_BEDROCK_MODEL, started_at: expect.any(Date) });
    const other = await submitted({}, [{ fileName: 'other.txt', bytes: Buffer.from('Another request') }]);
    expect(await review.listQueue()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id, evaluationStatus: 'draft_ready' }),
      expect.objectContaining({ id: other, evaluationStatus: 'awaiting_ai_review' }),
    ]));
    expect(run.input_snapshot.fileContext).toEqual(expect.arrayContaining([
      expect.objectContaining({ fileName: 'scope.txt', status: 'omitted', reason: 'file-text-not-approved' }),
      expect.objectContaining({ fileName: 'diagram.png', status: 'omitted', reason: 'human-review-only' }),
    ]));
  });

  it('does not start a second run while one is in flight', async () => {
    const id = await submitted();
    await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    expect(await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false })).toEqual({ ok: false, reason: 'in-progress' });
    expect(await runRows(id)).toHaveLength(1);
  });

  it('starts one run when two starts race', async () => {
    const id = await submitted();
    const results = await Promise.all([
      runs.start({ requestId: id, requestedBy: null, allowFileText: false }),
      runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false }),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await runRows(id)).toHaveLength(1);
  });

  it('ends in manual review with an explanation for regulated data, and calls no AI', async () => {
    const id = await submitted({ dataSensitivity: 'regulated' });
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: true });
    expect(started).toMatchObject({ ok: true, status: 'failed' });
    expect(await runs.processNextEvaluation()).toBe(false);
    expect(invokeText).not.toHaveBeenCalled();
    const [run] = await runRows(id);
    expect(run.error_category).toBe('ai-not-allowed');
    expect(run.failure_detail).toMatch(/regulated/i);
  });

  it('extracts a real PDF, checks citations, reuses approved context for edits, and honors withdrawal', async () => {
    const quote = 'Use barcode scan for checkout.';
    const id = await submitted({}, [{ fileName: 'scope.pdf', bytes: productRequestPdf(['Cover page.'], [], [quote]) }]);
    expect(await runs.start({ requestId: id, requestedBy: null, allowFileText: true })).toEqual({ ok: false, reason: 'awaiting-ai-review' });
    const view = await review.getForAdmin(id);
    expect(view?.fileReview).toMatchObject([{ status: 'included', truncated: false }]);
    expect(view?.fileTextApproved).toBe(false);
    expect(invokeText).not.toHaveBeenCalled();
    const fixture = EVALUATION_FIXTURES.build;
    const evidence = [{ passageId: 'P2', finding: 'Support barcode scanners.' }];
    invokeText.mockResolvedValueOnce(JSON.stringify({
      evaluation: { ...fixture.evaluation, canvasLayout: ['action', 'section2'], assessment: { ...fixture.evaluation.assessment, evidence } },
      proposal: fixture.proposal,
    }));
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: true });
    await runs.processNextEvaluation();
    expect(invokeText.mock.calls[0][0]).toContain(`[P2] ${quote}`);
    expect(invokeText).toHaveBeenCalledTimes(1);
    const [run] = await runRows(id);
    expect(run.status).toBe('draft_ready');
    expect(run.input_snapshot.fileContext[0]).toMatchObject({ status: 'included' });
    expect(JSON.stringify(run.input_snapshot)).not.toContain(quote);
    expect((await review.getForAdmin(id))?.fileTextApproved).toBe(true);
    expect(run.result.evaluation.assessment.evidence[0]).toMatchObject({ attachmentId: view!.attachments[0].id, page: 3, quote });
    expect(run.result.evaluation.assessment.citationReview).toBeUndefined();
    expect(run.result.evaluation.canvasLayout).toEqual(['action', 'section2']);
    expect((await draftOf(id)).content).toEqual(fixture.proposal);
    const edit = { requestId: id, requestedBy: ADMIN, instruction: 'Explain the pilot.' };
    await runs.startSuggestion(edit);
    invokeText.mockResolvedValueOnce(JSON.stringify(suggestionFixture(fixture.proposal)));
    await runs.processNextSuggestion();
    expect(invokeText.mock.calls[1][0]).toContain(quote);
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    await runs.processNextEvaluation();
    expect((await review.getForAdmin(id))?.fileTextApproved).toBe(false);
    await runs.startSuggestion(edit);
    invokeText.mockResolvedValueOnce(JSON.stringify(suggestionFixture(fixture.proposal)));
    await runs.processNextSuggestion();
    expect(invokeText.mock.calls[3][0]).not.toContain(quote);
  });

  it('keeps valid PDF findings when another source is uncited, without repeating the assessment', async () => {
    const id = await submitted({}, [
      { fileName: 'spec.pdf', bytes: productRequestPdf(['Use violet labels.']) },
      { fileName: 'rates.txt', bytes: Buffer.from('Pilot costs USD 95 per hour.') },
    ]);
    const view = await review.getForAdmin(id);
    const doc = view!.attachments.find((file) => file.fileName === 'spec.pdf')!;
    const rates = view!.attachments.find((file) => file.fileName === 'rates.txt')!;
    const { evaluation, proposal } = EVALUATION_FIXTURES.build;
    invokeText.mockImplementationOnce(async (prompt) => {
      const passageId = prompt.match(/\[(P\d+)\] Use violet labels\./)?.[1];
      const evidence = [{ passageId, finding: 'Print labels.' }, { passageId: 'P999', finding: 'Check rate.' }];
      return JSON.stringify({ evaluation: { ...evaluation, assessment: { ...evaluation.assessment, evidence } }, proposal });
    });
    const start = { requestId: id, requestedBy: ADMIN, allowFileText: true };
    await runs.start(start);
    await runs.processNextEvaluation();
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect(invokeText.mock.calls[0][0]).toContain('Pilot costs USD 95 per hour.');
    const [run] = await runRows(id);
    expect(run).toMatchObject({ status: 'draft_ready', failure_detail: null });
    expect(run.result.evaluation.assessment.evidence).toEqual([
      { attachmentId: doc.id, page: 1, quote: 'Use violet labels.', finding: 'Print labels.' },
    ]);
    expect(run.result.evaluation.assessment.citationReview).toEqual({
      uncitedAttachmentIds: [rates.id], unsupportedFindings: ['Check rate.'], malformedCount: 0,
    });
    expect((await draftOf(id)).content).toEqual(proposal);
    expect(JSON.stringify(await intake.getOwn(id, OWNER))).not.toContain('Check rate.');
  });

  it('keeps a draft with no matching citations but shows the document for manual review', async () => {
    const id = await submitted({}, [{ fileName: 'scope.pdf', bytes: productRequestPdf(['Review this requirement.']) }]);
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: true });
    await runs.processNextEvaluation();
    const view = await review.getForAdmin(id);
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect(view?.evaluationRuns[0]).toMatchObject({
      status: 'draft_ready',
      result: { evaluation: { assessment: { evidence: [], citationReview: { uncitedAttachmentIds: [view!.attachments[0].id] } } } },
    });
    expect(view?.draft?.revision).toBe(1);
  });

  it('does not silently fall back to a form-only evaluation for an approved scan without text', async () => {
    const id = await submitted({}, [{ fileName: 'scan.pdf', bytes: productRequestPdf([]) }]);
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: true });
    await runs.processNextEvaluation();
    expect(invokeText).not.toHaveBeenCalled();
    expect((await runRows(id))[0]).toMatchObject({ status: 'failed', error_category: 'no-readable-files' });
  });

  it('does not resend an edit with file text if approval changes before a retry', async () => {
    const id = await submitted({}, [{ fileName: 'scope.txt', bytes: Buffer.from('Offline scanning') }]);
    const run = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: true });
    if (!run.ok) throw new Error('not started');
    await runs.recordResult({ runId: run.runId, raw: EVALUATION_FIXTURES.build });
    await runs.startSuggestion({ requestId: id, requestedBy: ADMIN, instruction: 'Explain the pilot.' });
    invokeText.mockImplementationOnce(async () => {
      await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
      return '{}';
    });
    await runs.processNextSuggestion();
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect(invokeText.mock.calls[0][0]).toContain('Offline scanning');
    expect((await review.getForAdmin(id))?.suggestions[0].status).toBe('stale');
  });

  it('requires fresh approval if the file set changes before execution', async () => {
    const id = await submitted({}, [{ fileName: 'scope.txt', bytes: Buffer.from('Scope notes') }]);
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: true });
    await pool.query(`UPDATE product_request_attachments SET file_name='changed.txt' WHERE request_id=$1`, [id]);
    await runs.processNextEvaluation();
    expect(invokeText).not.toHaveBeenCalled();
    expect((await runRows(id))[0].error_category).toBe('request-changed');
  });

  it('refuses a draft request', async () => {
    const draft = await intake.createDraft({ requesterOid: OWNER, requesterName: 'Dana Ruiz' });
    expect(await runs.start({ requestId: draft.id, requestedBy: null, allowFileText: false })).toEqual({ ok: false, reason: 'invalid-status' });
  });
});

describe('results', () => {
  it('writes a build result to the draft and records nothing else', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    expect(await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build })).toBe('evaluation');

    const [run] = await runRows(id);
    expect(run.status).toBe('draft_ready');
    const draft = await draftOf(id);
    expect(draft).toMatchObject({ revision: 1, source_evaluation_run_id: started.runId });
    expect(draft.content.recommendation).toBe('build');

    const { rows } = await pool.query(
      `SELECT (SELECT count(*) FROM product_proposal_versions WHERE request_id = $1)::int AS versions,
              (SELECT count(*) FROM product_proposal_decisions WHERE request_id = $1)::int AS decisions,
              (SELECT count(*) FROM product_provisioning_operations WHERE request_id = $1)::int AS operations,
              (SELECT status FROM product_requests WHERE id = $1) AS status`,
      [id],
    );
    expect(rows[0]).toEqual({ versions: 0, decisions: 0, operations: 0, status: 'submitted' });
  });

  it('records a clarification without a draft', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    invokeText.mockResolvedValueOnce(JSON.stringify(EVALUATION_FIXTURES.clarification));
    await runs.processNextEvaluation();
    expect(invokeText).toHaveBeenCalledTimes(1);
    const [run] = await runRows(id);
    expect(run.status).toBe('clarification_needed');
    expect(run.result.questions).toEqual(['Which teams will submit requests?']);
    expect(await draftOf(id)).toBeNull();
  });

  it('marks a malformed result as failed and keeps answers and files (EVAL-04)', async () => {
    const id = await submitted({}, [{ fileName: 'scope.txt', bytes: Buffer.from('Scope notes') }]);
    const started = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    invokeText.mockResolvedValue('This output is not JSON.');
    await runs.processNextEvaluation();
    expect(invokeText).toHaveBeenCalledTimes(1);
    const [run] = await runRows(id);
    expect(run).toMatchObject({ status: 'failed', error_category: 'invalid-output' });
    const own = await intake.getOwn(id, OWNER);
    expect(own?.answers).toMatchObject({ title: 'Equipment requests' });
    expect(own?.attachments).toHaveLength(1);
  });

  it('recovers from a malformed response only after an explicit retry', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    invokeText.mockResolvedValueOnce('Invalid model text');
    await runs.processNextEvaluation();
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect((await runRows(id))[0].failure_detail).not.toContain('Invalid model text');
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    await runs.processNextEvaluation();
    expect(invokeText).toHaveBeenCalledTimes(2);
    const [prompt, , options] = invokeText.mock.calls[1];
    expect(prompt).not.toContain('Invalid model text');
    expect(options?.systemPrompt).not.toContain('Invalid model text');
    expect((await runRows(id))[1].status).toBe('draft_ready');
  });

  it('ignores a second result for a finished run', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build });
    expect(await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.decline })).toBe('already-finished');
    expect((await draftOf(id)).content.recommendation).toBe('build');
  });
});

describe('recovery (EVAL-04)', () => {
  it('saves the assessment and retries only the rejected proposal on request without resending the PDF', async () => {
    const quote = 'Review offline receipts at closing.';
    const id = await submitted({}, [{ fileName: 'returns.pdf', bytes: productRequestPdf(['Returns'], [quote]) }]);
    const { evaluation, proposal } = EVALUATION_FIXTURES.build;
    const start = { requestId: id, requestedBy: ADMIN, allowFileText: true };
    await runs.start(start);
    const evidence = [{ passageId: 'P2', finding: 'Review receipts.' }];
    invokeText.mockResolvedValueOnce(JSON.stringify({
      evaluation: { ...evaluation, assessment: { ...evaluation.assessment, evidence } },
      proposal: { ...proposal, oneTimeCost: { status: 'not-estimated', missing: '' } },
    }));
    await runs.processNextEvaluation();
    const [failed] = await runRows(id);
    expect(failed.result.evaluation.assessment.evidence).toMatchObject([{ page: 2, quote }]);
    expect(failed.result.proposal).toBeUndefined();
    expect(failed).toMatchObject({ status: 'failed', error_category: 'proposal-incomplete', failure_detail: expect.stringContaining('one-time cost') });
    expect((await review.listQueue())[0].evaluationStatus).toBe('assessment_ready');
    expect(await draftOf(id)).toBeNull();
    expect(invokeText).toHaveBeenCalledTimes(1);
    const retry = { ...start, retryProposalFrom: failed.id };
    expect(await runs.start({ ...retry, allowFileText: false })).toEqual({ ok: false, reason: 'stale-assessment' });
    expect(await runs.start(retry)).toMatchObject({ ok: true });
    await runs.processNextEvaluation();
    expect(invokeText).toHaveBeenCalledTimes(2);
    for (const [prompt, , options] of invokeText.mock.calls.slice(1)) {
      expect(options?.outputSchema?.required).toEqual(['proposal']);
      expect(prompt).not.toContain(quote);
    }
    const [, next] = await runRows(id);
    expect(next.status).toBe('draft_ready');
    expect(next.result.evaluation).toEqual(failed.result.evaluation);
    expect((await draftOf(id)).content).toEqual(proposal);
    expect(await runs.start(retry)).toEqual({ ok: false, reason: 'stale-assessment' });
  });

  it('keeps a legacy assessment through a proposal retry outage and refuses reuse after a request change', async () => {
    const id = await submitted();
    const start = { requestId: id, requestedBy: ADMIN, allowFileText: false };
    await runs.start(start);
    invokeText.mockResolvedValueOnce(JSON.stringify({ evaluation: EVALUATION_FIXTURES.build.evaluation }))
      .mockRejectedValueOnce(new Error('Sensitive provider error text'));
    await runs.processNextEvaluation();
    const [legacy] = await runRows(id);
    expect(legacy.error_category).toBe('proposal-incomplete');
    expect(invokeText).toHaveBeenCalledTimes(1);
    await runs.start({ ...start, retryProposalFrom: legacy.id });
    await runs.processNextEvaluation();
    const [, run] = await runRows(id);
    expect(run.result.evaluation).toEqual(EVALUATION_FIXTURES.build.evaluation);
    expect(run.failure_detail).not.toContain('Sensitive');
    await pool.query(`UPDATE product_requests SET updated_at = updated_at + interval '1 second' WHERE id = $1`, [id]);
    expect(await runs.start({ ...start, retryProposalFrom: run.id })).toEqual({ ok: false, reason: 'stale-assessment' });
    expect(invokeText).toHaveBeenCalledTimes(2);
  });

  it('records a provider failure without storing error details and lets an admin retry', async () => {
    const id = await submitted();
    invokeText.mockRejectedValueOnce(new Error('Sensitive provider error text'));
    const first = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    expect(first).toMatchObject({ ok: true, status: 'pending' });
    await runs.processNextEvaluation();

    const retry = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    expect(retry).toMatchObject({ ok: true, attemptNumber: 2, status: 'pending' });
    await runs.processNextEvaluation();
    const rows = await runRows(id);
    expect(rows.map((r) => [r.attempt_number, r.status, r.error_category])).toEqual([
      [1, 'failed', 'run-failed'],
      [2, 'draft_ready', null],
    ]);
    expect(rows[0].failure_detail).not.toContain('Sensitive provider error text');
  });

  it('claims a queued run once across separate scheduler services', async () => {
    const id = await submitted();
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    const secondScheduler = createEvaluationRunService(drizzle(pool, { schema }), {
      ...defaultEvaluationInputs, invokeText,
    });
    const claims = await Promise.all([runs.processNextEvaluation(), secondScheduler.processNextEvaluation()]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect((await runRows(id))[0].status).toBe('draft_ready');
  });

  it('expires interrupted invocations and overdue V2 runs, but keeps queued Bedrock evaluations', async () => {
    const queued = await submitted();
    const interrupted = await submitted();
    const legacy = await submitted();
    const stillActiveV2 = await submitted();
    for (const id of [queued, interrupted, legacy, stillActiveV2]) {
      await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    }
    await pool.query(`UPDATE product_request_evaluation_runs SET created_at = now() - interval '46 minutes' WHERE request_id IN ($1, $2)`, [queued, legacy]);
    await pool.query(`UPDATE product_request_evaluation_runs SET status = 'running', started_at = now() - interval '7 minutes' WHERE request_id = $1`, [interrupted]);
    await pool.query(`UPDATE product_request_evaluation_runs SET bedrock_model_id = NULL WHERE request_id IN ($1, $2)`, [legacy, stillActiveV2]);
    await runs.expireInterruptedEvaluations();
    expect((await runRows(queued))[0].status).toBe('pending');
    expect((await runRows(interrupted))[0]).toMatchObject({ status: 'failed', error_category: 'run-timeout' });
    expect((await runRows(legacy))[0]).toMatchObject({ status: 'failed', error_category: 'run-timeout' });
    expect((await runRows(stillActiveV2))[0].status).toBe('pending');
  });

  it('replaces an open V2 run on request and ignores its late result', async () => {
    const id = await submitted();
    const first = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    if (!first.ok) throw new Error('not started');
    await pool.query(`UPDATE product_request_evaluation_runs SET bedrock_model_id = NULL, status = 'running' WHERE id = $1`, [first.runId]);

    expect(await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false })).toEqual({ ok: false, reason: 'in-progress' });
    const retry = { requestId: id, requestedBy: ADMIN, allowFileText: false, replaceLegacy: true };
    expect(await runs.start(retry)).toMatchObject({ ok: true, attemptNumber: 2, status: 'pending' });
    expect(await runs.start(retry)).toEqual({ ok: false, reason: 'in-progress' });
    expect(await runs.recordResult({ runId: first.runId, raw: EVALUATION_FIXTURES.decline })).toBe('already-finished');
    await runs.processNextEvaluation();
    expect((await runRows(id))[0]).toMatchObject({ status: 'failed', error_category: 'run-replaced' });
    expect((await draftOf(id)).content.recommendation).toBe('build');
  });

  it('does not send an evaluation if the request changed after it queued', async () => {
    const id = await submitted();
    await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: true });
    await pool.query(`UPDATE product_requests SET updated_at = updated_at + interval '1 second' WHERE id = $1`, [id]);
    await runs.processNextEvaluation();
    expect(invokeText).not.toHaveBeenCalled();
    expect((await runRows(id))[0]).toMatchObject({ status: 'failed', error_category: 'request-changed' });
  });

  it('records a harvest failure on the run', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    expect(await runs.recordFailure({ runId: started.runId, reason: 'Document generation failed.' })).toBe('evaluation');
    const [run] = await runRows(id);
    expect(run).toMatchObject({ status: 'failed', error_category: 'run-failed', failure_detail: 'Document generation failed.' });
  });

  it('records a late result from an older attempt but keeps the newer draft', async () => {
    const id = await submitted();
    const first = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!first.ok) throw new Error('not started');
    await runs.recordFailure({ runId: first.runId, reason: 'timed out' });
    const second = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    if (!second.ok) throw new Error('not started');
    await runs.recordResult({ runId: second.runId, raw: EVALUATION_FIXTURES.build });

    // The first run's row is already failed; force a late result through a fresh pending row.
    await pool.query(`UPDATE product_request_evaluation_runs SET status = 'running' WHERE id = $1`, [first.runId]);
    await runs.recordResult({ runId: first.runId, raw: EVALUATION_FIXTURES.decline });

    const rows = await runRows(id);
    expect(rows[0].status).toBe('draft_ready');
    expect(rows[0].result).toMatchObject({ draftApplied: false, notAppliedReason: 'stale-result' });
    const draft = await draftOf(id);
    expect(draft).toMatchObject({ source_evaluation_run_id: second.runId });
    expect(draft.content.recommendation).toBe('build');
  });

  it('never replaces a draft an admin edited', async () => {
    const id = await submitted();
    const first = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!first.ok) throw new Error('not started');
    await runs.recordResult({ runId: first.runId, raw: EVALUATION_FIXTURES.build });
    await pool.query(`UPDATE product_proposal_drafts SET source_evaluation_run_id = NULL, revision = 2 WHERE request_id = $1`, [id]);

    const second = await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false });
    if (!second.ok) throw new Error('not started');
    await runs.recordResult({ runId: second.runId, raw: EVALUATION_FIXTURES.decline });
    const draft = await draftOf(id);
    expect(draft).toMatchObject({ revision: 2, source_evaluation_run_id: null });
    expect(draft.content.recommendation).toBe('build');
  });

  it('keeps the draft out of the requester view', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build });
    const own = await intake.getOwn(id, OWNER);
    expect(JSON.stringify(own)).not.toContain(EVALUATION_FIXTURES.build.proposal.outcome);
  });
});

describe('AI edit suggestions (AGR-01)', () => {
  it('recalculates a saved plan after chat, restores private inputs and sends only business milestones', async () => {
    const requestId = await submitted();
    const started = await runs.start({ requestId, requestedBy: ADMIN, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build });
    const delivery = {
      platform: 'web', developers: 1, confidence: 'medium', basis: 'Private work notes', contingency: 25,
      stages: [{
        phase: 'Pilot', release: 'MVP', development: 65, integration: 10, testing: 15, product: 10,
        migration: 0, waitWeeks: 0, dependency: 'Test data', acceptance: 'The team can submit requests.',
      }],
      resources: [{ item: 'Compute', category: 'hosting', unit: 'hour', monthlyUnits: 730 }],
    };
    const content = { ...(await draftOf(requestId)).content, delivery, phases: [{ name: 'Pilot', deliverables: ['Form'] }] };
    const planningRates = { engineer: 95, product: 80, extras: 0, prices: [
      { item: 'Compute', unit: 'hour', price: 0.01, source: 'Internal quote' },
    ] };
    const input = { requestId, actor: ADMIN };
    expect(await review.saveDraft({ ...input, baseRevision: 1, content, planningRates })).toMatchObject({ revision: 2 });
    const edit = { requestId, requestedBy: ADMIN, instruction: 'Use two developers', baseRevision: 2, expectedEvaluationId: started.runId };
    expect(await runs.startSuggestion({ ...edit, changes: { scopeIncluded: ['New scope'] } })).toMatchObject({ reason: 'invalid-edit' });
    const staged = await runs.startSuggestion({ ...edit, changes: { delivery: { ...delivery, developers: 2 } } });
    if (!staged.ok) throw new Error(staged.reason);
    expect(await review.applySuggestion({ ...input, suggestionId: staged.suggestionId })).toMatchObject({ revision: 3 });
    expect((await draftOf(requestId)).content).toMatchObject({
      deliveryTime: { range: { min: 2, max: 3 } }, oneTimeCost: { range: { min: 9350 } },
      recurringCost: { range: { min: 7.3, max: 7.3 } },
    });
    expect(JSON.stringify(await runs.proposalTurn({ requestId, evaluationId: started.runId }))).not.toMatch(/Internal quote|planningRates/);
    expect(await review.saveDraft({ ...input, baseRevision: 3, content, planningRates: {} })).toMatchObject({ revision: 4 });
    expect((await review.getForAdmin(requestId))?.revisions.map(r => r.revision)).toEqual([3, 2, 1]);
    expect(await review.saveDraft({ ...input, baseRevision: 3, restoreRevision: 2 })).toMatchObject({ reason: 'stale-revision' });
    expect(await review.saveDraft({ ...input, baseRevision: 4, restoreRevision: 2 })).toMatchObject({ revision: 5 });
    expect((await review.getForAdmin(requestId))?.draft).toMatchObject({ planningRates, content: { deliveryTime: { range: { min: 3 } } } });
    const agreement = createAgreementService(drizzle(pool, { schema }), { notifyRequester: jest.fn(), notifyPlatformAdmins: jest.fn() });
    expect(await agreement.sendVersion({ ...input, draftRevision: 5, evaluationId: started.runId })).toMatchObject({ ok: true });
    const sent = (await review.getForAdmin(requestId))?.versions[0].content;
    expect(sent).toMatchObject({ phases: [{ name: 'MVP · Pilot' }], oneTimeCost: { range: { min: 9350 } } });
    expect(JSON.stringify(sent)).not.toMatch(/Internal quote|Private work notes|planningRates|developers":/);
  });

  it('stages a single Ask Apex edit for review without a background call and applies only the requested field', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build });
    const original = await draftOf(id);
    const edit = {
      requestId: id, requestedBy: ADMIN, instruction: 'Clarify the next step.',
      baseRevision: original.revision, expectedEvaluationId: started.runId,
      changes: { nextStep: 'Confirm the pilot group with operations.' },
    };
    expect(await runs.startSuggestion({ ...edit, expectedEvaluationId: null })).toEqual({ ok: false, reason: 'stale-assessment' });
    const results = await Promise.all([runs.startSuggestion(edit), runs.startSuggestion(edit)]);
    expect(results).toContainEqual({ ok: false, reason: 'edit-in-progress' });
    const staged = results.find((result) => result.ok);
    if (!staged?.ok) throw new Error('not staged');
    expect(staged.status).toBe('ready');
    expect(await runs.processNextSuggestion(staged.suggestionId)).toBe(false);
    expect(invokeText).not.toHaveBeenCalled();
    expect(await draftOf(id)).toEqual(original);
    const applied = await review.applySuggestion({ requestId: id, actor: ADMIN, suggestionId: staged.suggestionId });
    expect(applied).toEqual({ ok: true, revision: original.revision + 1 });
    expect((await draftOf(id)).content).toEqual({ ...original.content, ...edit.changes });
    expect(await runs.startSuggestion(edit)).toMatchObject({ ok: false, reason: 'stale-revision' });
  });

  it('invalidates a ready chat suggestion when a new evaluation starts, even with the same draft revision', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build });
    const original = await draftOf(id);
    const staged = await runs.startSuggestion({
      requestId: id, requestedBy: ADMIN, instruction: 'Update the estimate.',
      baseRevision: original.revision, expectedEvaluationId: started.runId,
      changes: { recurringCost: { status: 'not-estimated', missing: 'Confirm the annual fee.' } },
    });
    if (!staged.ok) throw new Error('not staged');
    expect(await runs.start({ requestId: id, requestedBy: ADMIN, allowFileText: false })).toMatchObject({ ok: true });
    expect((await review.getForAdmin(id))?.suggestions[0].status).toBe('stale');
    expect(await review.applySuggestion({ requestId: id, actor: ADMIN, suggestionId: staged.suggestionId })).toMatchObject({ ok: false });
    expect(await draftOf(id)).toEqual(original);
  });

  it('stores a suggestion without changing the draft', async () => {
    const id = await submitted();
    const started = await runs.start({ requestId: id, requestedBy: null, allowFileText: false });
    if (!started.ok) throw new Error('not started');
    await runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES.build });

    const suggestion = await runs.startSuggestion({ requestId: id, requestedBy: ADMIN, instruction: 'Add a weekly report.' });
    expect(suggestion).toMatchObject({ ok: true, status: 'pending' });
    if (!suggestion.ok) return;
    expect(await runs.startSuggestion({ requestId: id, requestedBy: ADMIN, instruction: 'Duplicate' })).toEqual({ ok: false, reason: 'edit-in-progress' });
    invokeText.mockResolvedValueOnce(JSON.stringify(suggestionFixture(EVALUATION_FIXTURES.build.proposal)));
    await Promise.all([runs.processNextSuggestion(), runs.processNextSuggestion()]);
    expect(invokeText).toHaveBeenCalledTimes(1);
    expect(invokeText.mock.calls[0][0]).toContain('Add a weekly report.');
    expect(invokeText.mock.calls[0][1].entityType).toBe('product-proposal-edit');
    expect(invokeText.mock.calls[0][2]?.modelId).toBe(PRODUCT_REQUEST_BEDROCK_MODEL);

    const { rows } = await pool.query(`SELECT status, base_revision, content FROM product_proposal_suggestions WHERE id = $1`, [suggestion.suggestionId]);
    expect(rows[0]).toMatchObject({ status: 'ready', base_revision: 1 });
    expect(rows[0].content.outcome).toContain('weekly summary report');
    expect((await draftOf(id)).revision).toBe(1);
  });

  it('refuses a suggestion with no draft or an empty instruction', async () => {
    const id = await submitted();
    expect(await runs.startSuggestion({ requestId: id, requestedBy: ADMIN, instruction: 'Shorter' })).toEqual({ ok: false, reason: 'no-draft' });
    expect(await runs.startSuggestion({ requestId: id, requestedBy: ADMIN, instruction: '  ' })).toEqual({ ok: false, reason: 'instruction-required' });
  });
});
