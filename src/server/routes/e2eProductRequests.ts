/**
 * Request a Product (V1) — E2E-only controls (plan Task 16).
 *
 * Mounted under /e2e/product-requests by e2eSetup.ts, which exists only when E2E_MODE=true.
 * Stands in for Bedrock at the model boundary and for Azure DevOps
 * (drives the in-memory adapter). No AI or ADO call leaves the process.
 */
import express from 'express';
import { like, or } from 'drizzle-orm';
import { db } from '../db/drizzle';
import { notifications, productRequests } from '../db/schema';
import { createEvaluationRunService, defaultEvaluationInputs, evaluationRunService } from '../services/productRequest/evaluationRuns';
import { EVALUATION_FIXTURES, isEvaluationFixtureName, suggestionFixture } from '../services/productRequest/evaluationFixtures';
import { e2eAdoAdapter } from '../services/productRequest/provisioningService';
import type { ProductProposalContent } from '../../shared/types/productRequestProposal';
import { grantE2eSuperAdminEmail } from '../utils/superAdmin';

const router = express.Router();
const E2E_PREFIX = '[E2E]';
const E2E_PERSONA_OID_PREFIX = 'dev-mock-oid-';

/**
 * Removes requests that E2E personas own or that carry the [E2E] title prefix (child rows
 * cascade), and their notifications. Untitled drafts have no prefix, so the owner test is needed.
 */
export async function resetE2eProductRequests(): Promise<void> {
  await db.delete(productRequests).where(or(
    like(productRequests.title, `${E2E_PREFIX}%`),
    like(productRequests.requesterOid, `${E2E_PERSONA_OID_PREFIX}%`),
  ));
  await db.delete(notifications).where(like(notifications.link, '/request-a-product%'));
  e2eAdoAdapter.reset();
}

router.post('/grant-admin', (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email : '';
  if (!email) {
    res.status(400).json({ error: 'email is required' });
    return;
  }
  grantE2eSuperAdminEmail(email);
  res.json({ ok: true });
});

/** Complete the open evaluation run with a fixture, an invalid result, or a run failure. */
router.post('/evaluation-result', async (req, res) => {
  const { requestId, fixture } = (req.body ?? {}) as { requestId?: string; fixture?: string };
  if (!requestId || !fixture) {
    res.status(400).json({ error: 'requestId and fixture are required' });
    return;
  }
  const runId = await evaluationRunService.openEvaluationRunId(requestId);
  if (!runId) {
    res.status(404).json({ error: 'No open evaluation run' });
    return;
  }
  if (fixture === 'run-failed') {
    res.json({ outcome: await evaluationRunService.recordFailure({ runId, reason: 'E2E simulated worker failure.' }) });
    return;
  }
  if (fixture !== 'invalid' && !isEvaluationFixtureName(fixture)) {
    res.status(400).json({ error: `Unknown fixture ${fixture}` });
    return;
  }
  const service = createEvaluationRunService(db, {
    ...defaultEvaluationInputs,
    invokeText: async (prompt, _usage, options) => {
      if (fixture === 'invalid') return '{}';
      const { evaluation, proposal } = EVALUATION_FIXTURES[fixture];
      if (options?.outputSchema?.properties && 'proposal' in Object(options.outputSchema.properties)) return JSON.stringify({ proposal });
      const passageId = prompt.match(/^\[(P\d+)\] Vendor scope notes for E2E\./m)?.[1];
      const evidence = passageId ? [{ passageId, finding: 'Use the attached vendor scope for the pilot.' }] : [];
      return JSON.stringify({ evaluation: { ...evaluation, assessment: { ...evaluation.assessment, evidence } } });
    },
  });
  await service.processNextEvaluation(runId);
  res.json({ runId, outcome: 'evaluation' });
});

/** Complete the open AI edit with the deterministic suggestion fixture. */
router.post('/suggestion-result', async (req, res) => {
  const requestId = typeof req.body?.requestId === 'string' ? req.body.requestId : '';
  const suggestionId = requestId ? await evaluationRunService.openSuggestionId(requestId) : null;
  if (!suggestionId) {
    res.status(404).json({ error: 'No open suggestion' });
    return;
  }
  const service = createEvaluationRunService(db, {
    ...defaultEvaluationInputs,
    invokeText: async (prompt) => JSON.stringify(suggestionFixture(JSON.parse(prompt).draft as ProductProposalContent)),
  });
  await service.processNextSuggestion(suggestionId);
  res.json({ suggestionId, outcome: 'suggestion' });
});

/** Configure the in-memory Azure DevOps adapter for the next provisioning run. */
router.post('/ado', (req, res) => {
  const body = (req.body ?? {}) as {
    unresolvedEmails?: string[];
    failMemberOnce?: string[];
    createOutcome?: 'ok' | 'unknown-after-create' | 'fail';
  };
  e2eAdoAdapter.reset();
  for (const email of body.unresolvedEmails ?? []) e2eAdoAdapter.controls.unresolvedEmails.add(email.toLowerCase());
  for (const email of body.failMemberOnce ?? []) e2eAdoAdapter.controls.failMemberOnce.add(email.toLowerCase());
  if (body.createOutcome) e2eAdoAdapter.controls.createOutcome = body.createOutcome;
  res.json({ ok: true });
});

router.get('/ado/calls', (_req, res) => {
  res.json({ create: e2eAdoAdapter.controls.calls.create, addMember: e2eAdoAdapter.controls.calls.addMember.length });
});

router.post('/reset', async (_req, res) => {
  try {
    await resetE2eProductRequests();
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(500).json({ error: `E2E product request reset failed: ${err instanceof Error ? err.message : String(err)}` });
  }
});

export default router;
