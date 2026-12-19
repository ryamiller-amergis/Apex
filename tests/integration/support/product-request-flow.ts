/**
 * Request a Product (V1) — shared setup for integration tests.
 * Builds every service on one scratch database and drives a request to a chosen stage with
 * deterministic evaluation fixtures. No AI, ADO, or notification calls leave the process.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '../../../src/server/db/schema';
import { createIntakeService } from '../../../src/server/services/productRequest/intakeService';
import { createEvaluationRunService } from '../../../src/server/services/productRequest/evaluationRuns';
import { createReviewService } from '../../../src/server/services/productRequest/reviewService';
import { createAgreementService } from '../../../src/server/services/productRequest/agreementService';
import { createProvisioningService } from '../../../src/server/services/productRequest/provisioningService';
import { createFakeAdoOrgAdapter } from '../../../src/server/services/productRequest/adoOrgAdapter';
import { EVALUATION_FIXTURES } from '../../../src/server/services/productRequest/evaluationFixtures';
import type { ProductRequestNotifier } from '../../../src/server/services/productRequest/notifications';
import { createScratchDatabase, type ScratchDatabase } from './scratch-db';

export const OWNER = 'flow-owner';
export const ADMIN = 'flow-admin';

const answers = {
  title: 'Vendor intake tool',
  department: 'Procurement',
  request: 'A form and tracker for new vendor requests.',
  problem: 'Vendor requests get lost in email.',
  audience: 'internal',
  dataSensitivity: 'internal-only',
  existingSolution: 'None known',
};

export interface RecordingNotifier extends ProductRequestNotifier {
  events: Array<{ to: 'requester' | 'admins'; event: string; key: string }>;
}

export function recordingNotifier(): RecordingNotifier {
  const events: RecordingNotifier['events'] = [];
  return {
    events,
    async notifyRequester(input) {
      events.push({ to: 'requester', event: input.event, key: input.key });
    },
    async notifyPlatformAdmins(input) {
      events.push({ to: 'admins', event: input.event, key: input.key });
    },
  };
}

export type FlowServices = ReturnType<typeof buildServices>;

/** All services on one pool. Scheduled provisioning work is collected so a test can await it. */
export function buildServices(pool: pg.Pool, options: { adapterEnabled?: boolean; dropScheduledWork?: boolean } = {}) {
  const database = drizzle(pool, { schema });
  const notifier = recordingNotifier();
  const ado = createFakeAdoOrgAdapter('contoso');
  const scheduled: Array<Promise<void>> = [];
  const adapterEnabled = { value: options.adapterEnabled ?? true };
  return {
    database,
    notifier,
    ado,
    adapterEnabled,
    intake: createIntakeService(database),
    runs: createEvaluationRunService(database, {
      invokeText: async () => { throw new Error('Use an explicit AI result fixture'); },
      extractText: async () => '',
      loadSkill: () => '# skill',
    }),
    review: createReviewService(database, notifier),
    agreement: createAgreementService(database, notifier),
    provisioning: createProvisioningService(database, {
      adapter: () => (adapterEnabled.value ? ado : null),
      disabledReason: () => 'Azure DevOps project creation is turned off in this environment.',
      notifier,
      schedule: (work) => {
        if (!options.dropScheduledWork) scheduled.push(work());
      },
      pollIntervalMs: 0,
      maxPolls: 3,
    }),
    /** Wait for every provisioning run started so far. */
    async settle() {
      while (scheduled.length > 0) await scheduled.shift();
    },
  };
}

export interface FlowContext {
  scratch: ScratchDatabase;
  pool: pg.Pool;
  dataRoot: string;
  restore: () => void;
}

export async function openFlowDatabase(label: string): Promise<FlowContext> {
  const scratch = await createScratchDatabase(label);
  const pool = new pg.Pool({ connectionString: scratch.connectionString, max: 8 });
  for (const oid of [OWNER, ADMIN, 'flow-other']) {
    await pool.query(`INSERT INTO app_users (oid, display_name, email) VALUES ($1, $1, $1 || '@example.com')`, [oid]);
  }
  const previous = process.env.AI_PILOT_DATA_DIR;
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), `product-intake-${label}-`));
  process.env.AI_PILOT_DATA_DIR = dataRoot;
  return {
    scratch,
    pool,
    dataRoot,
    restore: () => {
      if (previous === undefined) delete process.env.AI_PILOT_DATA_DIR;
      else process.env.AI_PILOT_DATA_DIR = previous;
      fs.rmSync(dataRoot, { recursive: true, force: true });
    },
  };
}

export async function closeFlowDatabase(context: FlowContext | undefined) {
  if (!context) return;
  await context.pool.end();
  await context.scratch.drop();
  context.restore();
}

type FixtureName = 'build' | 'no-new-project' | 'decline';

/** A submitted request with an AI draft at revision 1. */
export async function withDraft(services: FlowServices, fixture: FixtureName = 'build') {
  const draft = await services.intake.createDraft({ requesterOid: OWNER, requesterName: 'Dana Ruiz' });
  await services.intake.saveDraft({ id: draft.id, requesterOid: OWNER, answers });
  const submitted = await services.intake.submit({ id: draft.id, requesterOid: OWNER, submissionIntentKey: `key-${draft.id}` });
  if (!submitted.ok) throw new Error('submit failed');
  const started = await services.runs.start({ requestId: draft.id, requestedBy: null, allowFileText: false });
  if (!started.ok) throw new Error('evaluation did not start');
  await services.runs.recordResult({ runId: started.runId, raw: EVALUATION_FIXTURES[fixture] });
  return draft.id;
}

/** A request with version 1 sent to the requester. */
export async function withSentVersion(services: FlowServices, fixture: FixtureName = 'build') {
  const requestId = await withDraft(services, fixture);
  const sent = await services.agreement.sendVersion({ requestId, actor: ADMIN, draftRevision: 1 });
  if (!sent.ok) throw new Error(`send failed: ${sent.reason}`);
  return { requestId, versionId: sent.versionId };
}

/** A request whose version 1 the requester accepted. */
export async function withAcceptedVersion(services: FlowServices, fixture: FixtureName = 'build') {
  const sent = await withSentVersion(services, fixture);
  const accepted = await services.agreement.accept({ requestId: sent.requestId, requesterOid: OWNER, proposalVersionId: sent.versionId });
  if (!accepted.ok) throw new Error(`accept failed: ${accepted.reason}`);
  return sent;
}
