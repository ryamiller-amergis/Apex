/** Exercise the real admin routes and evaluation service without Postgres, storage, or Bedrock. */
import express from 'express';
import request from 'supertest';
import { db } from '../db/drizzle';
import {
  chatThreads, productProposalDecisions, productProposalDrafts, productProposalSuggestions, productRequestAttachments, productRequestEvaluationRuns, productRequestMessages, productRequestScreenshots, productRequests,
} from '../db/schema';
import adminRouter from '../routes/productRequestsAdmin';
import { invokeBedrockText } from '../services/bedrockService';
import { attachmentSetKey } from '../services/productRequest/evaluationAdapter';
import { evaluationRunService } from '../services/productRequest/evaluationRuns';
import { reviewService } from '../services/productRequest/reviewService';
import { cacheCanvas, readCanvas } from '../services/productRequest/canvasCache';
import { getAreaHooks } from '../services/chatHarness/areaHooks';
import { getAreaProfile } from '../services/chatHarness/areaProfiles';
import { invokeInteractiveToolProxy } from '../services/interactiveToolProxyService';
import { isPlatformAdmin } from '../utils/rbacHelpers';
import { resolveThreadAccess, canWriteThread } from '../services/threadAccessService';
import { getThread } from '../services/chatAgentService';
import { loadFullThread } from '../services/chatThreadRepository';
import type { ChatThread } from '../../shared/types/chat';
import { EVALUATION_FIXTURES } from '../services/productRequest/evaluationFixtures';
import { readRequestFile } from '../services/productRequest/fileStorage';
import { isSuperAdminRequest } from '../utils/superAdmin';

jest.mock('../utils/requestUser', () => ({ getUserId: () => 'admin' }));
jest.mock('../utils/superAdmin', () => ({ isSuperAdminRequest: jest.fn(() => true) }));
jest.mock('../utils/rbacHelpers', () => ({ isPlatformAdmin: jest.fn(async () => true) }));
jest.mock('../services/chatAgentService', () => ({ getThread: jest.fn() }));
jest.mock('../services/chatThreadRepository', () => ({ loadFullThread: jest.fn() }));
jest.mock('../services/rbacService', () => ({ getUserPermissions: jest.fn(async () => new Set(['chat:view_all'])) }));
jest.mock('../services/chatHarness/areaProfileResolver', () => ({
  resolveAreaProfile: jest.fn(async () => ({ profile: { version: 1 }, model: 'apex-default' })),
}));
jest.mock('../services/productRequest/agreementService', () => ({}));
jest.mock('../services/productRequest/reviewService', () => ({
  reviewService: { applySuggestion: jest.fn(async () => ({ ok: true, revision: 4 })) },
}));
jest.mock('../services/productRequest/provisioningService', () => ({}));
jest.mock('../services/productRequest/fileStorage', () => ({ readRequestFile: jest.fn() }));
jest.mock('../services/bedrockService', () => ({ invokeBedrockText: jest.fn() }));
jest.mock('../services/productRequest/canvasCache', () => ({
  ...jest.requireActual('../services/productRequest/canvasCache'),
  readCanvas: jest.fn(async () => null),
  cacheCanvas: jest.fn(async (_scope, canvas) => canvas),
}));
jest.mock('../db/drizzle', () => ({
  db: {
    query: { productRequests: { findFirst: jest.fn() }, chatThreads: { findFirst: jest.fn() } }, execute: jest.fn(),
    select: jest.fn(), transaction: jest.fn(), insert: jest.fn(), update: jest.fn(), delete: jest.fn(),
  },
}));

const id = '11111111-1111-4111-8111-111111111111';
const base = `/api/product-requests/admin/${id}`;
const app = express().use(express.json()).use('/api/product-requests/admin', adminRouter);
const open = (body: object = {}) => request(app).post(`${base}/assistant-thread`).send(body);
const suggest = (body: object) => request(app).post(`${base}/suggestions`).send({ instruction: 'Shorten it', ...body });
const binding = { requestId: id, evaluationId: 'run' };
const thread = {
  id: 'thread', userId: 'admin', harnessArea: 'product-intake', harnessVersion: 1,
  kickoff: { project: 'Apex', repo: '', productIntake: binding },
} as ChatThread;
const turn = () => evaluationRunService.proposalTurn(binding);
const attachments = [{ id: 'f1', fileName: 'scope.txt', storagePath: 'private/path' }];
const intake = { status: 'submitted', answers: { problem: 'Duplicate orders' }, attachments };
const { evaluation, proposal } = EVALUATION_FIXTURES.build;
const approvedRun = {
  id: 'run', requestedBy: 'admin', allowFileText: true, result: { evaluation },
  inputSnapshot: { aiAllowed: true, approvedSet: attachmentSetKey(attachments) },
};
const rows = new Map<unknown, unknown[]>();
const lookup = db.query.productRequests.findFirst as jest.Mock;
const invoke = jest.mocked(invokeBedrockText);
const insertValues = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  lookup.mockResolvedValue(intake);
  invoke.mockResolvedValue('  Confirm rates.  ');
  jest.mocked(readRequestFile).mockReturnValue(Buffer.from('Only approved material'));
  rows.set(productRequests, [intake]);
  rows.set(productRequestAttachments, attachments);
  rows.set(productRequestScreenshots, []);
  rows.set(chatThreads, []);
  rows.set(productProposalDecisions, [{ decision: 'changes_requested', comment: 'Revise pricing' }]);
  jest.mocked(getThread).mockResolvedValue(thread);
  jest.mocked(loadFullThread).mockResolvedValue(thread);
  (db.query.chatThreads.findFirst as jest.Mock).mockResolvedValue(thread);
  rows.set(productProposalDrafts, [{ revision: 3, content: proposal }]);
  rows.set(productProposalSuggestions, []);
  rows.set(productRequestEvaluationRuns, [approvedRun]);
  rows.set(productRequestMessages, [{ kind: 'clarification_reply', body: 'Use 25 seats', createdAt: 'today' }]);
  (db.transaction as jest.Mock).mockImplementation((run) => run(db));
  (db.insert as jest.Mock).mockReturnValue({ values: insertValues });
  (db.select as jest.Mock).mockImplementation(() => ({
    from: (table: unknown) => ({
      where: () => {
        const data = rows.get(table)!;
        const limit = (n: number) => data.slice(0, n);
        return Object.assign([...data], { for: () => data, limit, orderBy: () => Object.assign([...data], { limit }) });
      },
    }),
  }));
});

describe('private decision canvas', () => {
  const evaluationId = '22222222-2222-4222-8222-222222222222';
  const preview = (body = {}) => request(app).post(`${base}/canvas`)
    .send({ evaluationId, revision: 3, ...body });
  const env = process.env.NODE_ENV;
  beforeEach(() => {
    process.env.NODE_ENV = 'development';
    rows.set(productRequestEvaluationRuns, [{ ...approvedRun, id: evaluationId }]);
  });
  afterEach(() => { process.env.NODE_ENV = env; });

  it('serves the installed renderer and styles only to admins', async () => {
    const assets = '/api/product-requests/admin/canvas-assets';
    jest.mocked(isSuperAdminRequest).mockReturnValueOnce(false);
    await request(app).get(`${assets}/openui-bundle.min.js`).expect(403);
    await request(app).get(`${assets}/openui-bundle.min.js`).expect('Content-Type', /javascript/).expect(200);
    await request(app).get(`${assets}/openui-styles.css`).expect('Content-Type', /css/).expect(200);
    await request(app).get(`${assets}/package.json`).expect(404);
  });

  it('never sends intake, files, planning assumptions or chat to public search', async () => {
    const search = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      results: [{ url: 'https://example.org/licensing', title: 'Public license terms', content: 'USD 10 per month' }],
    })));
    try {
      await preview({ publicQuery: 'public pricing' }).expect(400);
      expect(search).not.toHaveBeenCalled();
      invoke.mockRejectedValueOnce(new Error('Model offline'));
      await preview({ update: true, publicQuery: 'public pricing', assumptions: 'Private staffing' }).expect(502);
      expect(search).toHaveBeenCalledTimes(1);
      const [url, options] = search.mock.calls[0];
      expect([...new URL(String(url)).searchParams]).toEqual([['q', 'public pricing'], ['format', 'json']]);
      expect(options?.body).toBeUndefined();
      expect(invoke.mock.calls[0][0]).toContain('Public license terms');
      expect(cacheCanvas).not.toHaveBeenCalled();
    } finally {
      search.mockRestore();
    }
  });

  it('requires admin access and the current approved context, including on cache reads', async () => {
    jest.mocked(isSuperAdminRequest).mockReturnValueOnce(false);
    await preview().expect(403);
    await preview({ revision: 2 }).expect(409);
    await preview({ evaluationId: id }).expect(409);
    lookup.mockResolvedValueOnce({ ...intake, answers: { dataSensitivity: 'regulated' } });
    await preview().expect(409);
    process.env.NODE_ENV = 'production';
    await preview({ cachedOnly: true }).expect(200, 'null');
    expect(readCanvas).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('never evaluates or extracts files on open, even on a cache miss', async () => {
    await preview().expect(200, 'null');
    expect(readRequestFile).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    expect(cacheCanvas).not.toHaveBeenCalled();
  });

  it('does not prepare a proposal from an expired scenario or client-supplied private text', async () => {
    const body = { evaluationId, revision: 3, canvasId: 'a'.repeat(64) };
    await request(app).post(`${base}/prepare-proposal`).send({ ...body, text: 'private' }).expect(400);
    await request(app).post(`${base}/prepare-proposal`).send(body).expect(409);
    expect(invoke).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('prices supported charges only, resolves approved passages, and never overwrites a saved proposal', async () => {
    const charge = { item: 'Labor', lowUnits: 2, highUnits: 4, unitPrice: 80, sourceId: 'assumptions', rateQuote: 'USD 80/hour' };
    const option = {
      name: 'Workflow', path: 'Reuse', time: 'One week', benefit: 'Fast', tradeoff: 'Limits', currency: 'USD',
      basis: 'Scenario', missingSetup: false, missingRecurring: false,
      charges: [{ ...charge, period: 'once' }, { ...charge, period: 'month' }],
    };
    invoke.mockResolvedValueOnce(JSON.stringify({
      recommendation: 'Pilot the form', reason: 'Less work', changeIf: 'Routing fails',
      owner: 'IT', action: 'Pilot', success: 'Cycle time falls', sections: [],
      options: [option, { ...option, name: 'App', charges: [{ ...charge, period: 'once', unitPrice: 87 }] }],
      citations: [{ id: 'P1', finding: 'Review scope' }, { id: 'P999', finding: 'Made up' }],
    }));
    const response = await preview({ assumptions: 'Labor USD 80/hour', update: true }).expect(200);
    expect(invoke.mock.calls[0][0]).toContain('Only approved material');
    expect(invoke.mock.calls[0][0]).toContain('Use 25 seats');
    expect(invoke.mock.calls[0][2]?.systemPrompt).toContain('Decision canvas');
    expect(cacheCanvas).toHaveBeenCalledWith({ userId: 'admin', requestId: id, evaluationId, revision: 3 }, expect.anything(), false);
    expect(response.body.sources).toEqual([{ id: 'P1', label: 'scope.txt', excerpt: 'Only approved material' }]);
    expect(response.body.document.options[0]).toMatchObject({ setup: [160, 320], annual: [1920, 3840] });
    expect(response.body.document.options[1].setup).toEqual([]);
    expect(JSON.stringify(response.body)).not.toContain('Made up');
    const cached = jest.mocked(cacheCanvas).mock.calls[0][1];
    jest.mocked(readCanvas).mockResolvedValueOnce(cached).mockResolvedValueOnce(cached);
    invoke.mockResolvedValueOnce(JSON.stringify({ proposal: EVALUATION_FIXTURES['no-new-project'].proposal }));
    const prepared = await request(app).post(`${base}/prepare-proposal`).send({
      evaluationId, revision: 3, canvasId: response.body.id,
    }).expect(200);
    expect(invoke.mock.calls[1][0]).not.toMatch(/USD 80|Only approved material|P1|scope\.txt/);
    expect(prepared.body.content).toMatchObject({
      solutionName: 'Workflow', recommendation: 'buy', oneTimeCost: { range: { min: 160, max: 320 } },
      recurringCost: { range: { min: 1920, max: 3840, interval: 'yearly' } },
    });
    expect(JSON.stringify(prepared.body)).not.toMatch(/USD 80|Only approved material|P1|scope\.txt/);
    expect(db.insert).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
  });

  it.each([0, 3])('updates the open canvas at revision %i and uses it for follow-ups without a second model call', async (revision) => {
    const profile = getAreaProfile('product-intake');
    const tool = profile.customTools.find((item) => item.name === 'render_product_canvas')!;
    if (!revision) {
      rows.set(productProposalDrafts, []);
      rows.set(productRequestEvaluationRuns, [{
        ...approvedRun, id: evaluationId, status: 'clarification_needed',
        result: { evaluation: { ...evaluation, verdict: 'needs-clarification', clarifyingQuestions: ['Which options remain?'] } },
      }]);
    }
    const args = {
      recommendation: 'Test the existing workflow', reason: 'Fewer handoffs', changeIf: 'Routing fails',
      action: 'Run a pilot', owner: 'Operations', success: 'Faster orders', citations: [], sections: [],
      layout: ['sensitivity', 'action', 'optionTabs'],
      options: [{ name: 'Workflow', path: 'Reuse', time: 'One week', benefit: 'Fast', tradeoff: 'Limits',
        currency: 'USD', basis: 'Unknown', missingSetup: true, missingRecurring: true, charges: [] }],
    };
    (db.query.chatThreads.findFirst as jest.Mock).mockResolvedValue({
      ...thread, kickoff: { ...thread.kickoff, productIntake: { requestId: id, evaluationId } },
    });
    const rpc = (revision: number, payload = args) => invokeInteractiveToolProxy({
      claims: { serverName: 'product-intake-canvas' } as never,
      specification: {
        threadId: thread.id, userId: 'admin', projectId: 'Apex', harness: { ...profile, customTools: [tool], productIntakeRevision: revision },
        mcpServers: [{ kind: 'custom-tool', serverName: 'product-intake-canvas', toolName: tool.name, proxyTarget: tool.proxyTarget, writes: false }],
      } as never,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.name, arguments: payload } },
    });
    await expect(rpc(2)).resolves.toMatchObject({ result: { isError: true } });
    await expect(rpc(revision, { ...args, requestId: id } as typeof args)).resolves.toMatchObject({ result: { isError: true } });
    expect(cacheCanvas).not.toHaveBeenCalled();
    await expect(rpc(revision)).resolves.toMatchObject({ result: { content: [{ text: expect.stringContaining('Private canvas updated') }] } });
    expect(cacheCanvas).toHaveBeenCalledWith({ requestId: id, userId: 'admin', evaluationId, revision }, expect.anything(), false);
    const cached = jest.mocked(cacheCanvas).mock.calls[0][1];
    jest.mocked(readCanvas).mockResolvedValueOnce(cached).mockResolvedValueOnce(cached);
    const response = await preview({ cachedOnly: true, revision }).expect(200);
    expect(response.body.document.recommendation).toBe(args.recommendation);
    expect(response.body.document.layout).toEqual(args.layout);
    const current = await db.query.chatThreads.findFirst();
    const next = await getAreaHooks('product-intake')!.beforeSend!({ thread: current, userId: 'admin', attachments: [] } as never);
    expect(next).toMatchObject({ productIntake: { context: expect.stringContaining(args.recommendation) } });
    expect(invoke).not.toHaveBeenCalled();
    expect(db.update).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });
});

describe('private product-intake harness', () => {
  it('adds admin screenshot descriptions to the Ask Apex context, never requester-visible text', async () => {
    rows.set(productRequestScreenshots, [{ id: 's1', fileName: 'flow.png', description: 'Approval button on step two', createdAt: 'today' }]);
    const result = await getAreaHooks('product-intake')!.beforeSend!({ thread, userId: 'admin', attachments: [] } as never);
    if (!result || result.rejectReason || !result.productIntake) throw new Error('Missing turn');
    expect(JSON.parse(result.productIntake.context).adminScreenshots).toMatchObject({
      items: [{ fileName: 'flow.png', description: 'Approval button on step two' }],
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('refuses a non-image screenshot before any model call', async () => {
    await request(app).post(`${base}/screenshots`).attach('file', Buffer.from('plain text'), 'notes.txt')
      .expect(422).expect((res) => expect(res.body.code).toBe('unsupported-type'));
    expect(invoke).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('requires a Platform Admin before any read or model call', async () => {
    jest.mocked(isSuperAdminRequest).mockReturnValueOnce(false);
    await open().expect(403);
    jest.mocked(isPlatformAdmin).mockResolvedValueOnce(false);
    await open().expect(404);
    expect(lookup).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('opens or reuses a server-bound chat without sending a message', async () => {
    const result = await open({ userId: 'spoofed', project: 'Selected', allowFileText: true, history: ['secret'] })
      .expect('Cache-Control', 'private, no-store').expect(200);
    expect(result.body).toEqual({ threadId: expect.any(String), model: 'apex-default' });
    expect(insertValues).toHaveBeenCalledWith({
      id: result.body.threadId, userId: 'admin', harnessArea: 'product-intake', harnessVersion: 1,
      kickoff: { project: 'Apex', repo: '', model: 'apex-default', productIntake: binding },
    });
    rows.set(chatThreads, [{ id: result.body.threadId }]);
    await open().expect(200, result.body);
    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(readRequestFile).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
    await request(app).post(`${base}/ask`).send({}).expect(404);
  });

  it('rejects nonowners, revoked admins, wrong areas, legacy writes, and old evaluation sessions', async () => {
    await expect(resolveThreadAccess('admin', thread.id)).resolves.toMatchObject({ verifiedProductIntake: true });
    await expect(resolveThreadAccess('other', thread.id)).resolves.toBeNull();
    jest.mocked(isPlatformAdmin).mockResolvedValueOnce(false);
    await expect(resolveThreadAccess('admin', thread.id)).resolves.toBeNull();
    jest.mocked(getThread).mockResolvedValueOnce({ ...thread, harnessArea: 'agent-home' });
    await expect(resolveThreadAccess('admin', thread.id)).resolves.toBeNull();
    await expect(canWriteThread('admin', thread.id)).resolves.toBe(false);
    rows.set(productRequestEvaluationRuns, []);
    await expect(resolveThreadAccess('admin', thread.id)).resolves.toBeNull();
  });

  it('grounds send and retry in the latest revision, feedback and approved files without creating a message', async () => {
    const hooks = getAreaHooks('product-intake')!;
    const ctx = { thread, userId: 'admin', attachments: [] };
    const result = await hooks.beforeSend!(ctx as never);
    if (!result || result.rejectReason || !result.productIntake) throw new Error('Missing turn');
    const prompt = result.productIntake.context;
    expect(JSON.parse(prompt)).toMatchObject({
      reviewCriteria: expect.stringContaining('Never treat a missing cost as zero'),
      revision: 3, draft: proposal, intake: expect.stringContaining('Duplicate orders'),
      assessment: { businessCase: evaluation.assessment!.businessCase }, references: expect.stringContaining('Only approved material'),
    });
    expect(prompt).toContain('Use 25 seats');
    expect(prompt).toContain('Revise pricing');
    expect(prompt).not.toContain('private/path');
    rows.set(productProposalDrafts, [{ revision: 4, content: proposal }]);
    await expect(hooks.beforeRetry!(ctx as never)).resolves.toMatchObject({ productIntake: { revision: 4 } });
    expect(hooks.beforeSend!({ ...ctx, skill: { name: 'other' } } as never)).toHaveProperty('rejectReason');
    expect(hooks.beforeSend!({ ...ctx, attachments: [{}] } as never)).toHaveProperty('rejectReason');
    expect(invoke).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it('does not reuse old files, chat history or assessments when the newest run omits files', async () => {
    rows.set(productRequestEvaluationRuns, [{ id: 'new', allowFileText: false, inputSnapshot: {}, result: null }, approvedRun]);
    expect(await turn()).toBeNull();
    const result = await evaluationRunService.proposalTurn({ ...binding, evaluationId: 'new' });
    expect(readRequestFile).not.toHaveBeenCalled();
    expect(result!.references).toBeNull();
    expect(result).not.toHaveProperty('history');
    expect(result!.assessment).toBeUndefined();
  });

  it('supports a manual draft without attachments or any evaluation', async () => {
    lookup.mockResolvedValue({ ...intake, attachments: [] });
    rows.set(productRequestEvaluationRuns, []);
    const result = await evaluationRunService.proposalTurn({ ...binding, evaluationId: null });
    expect(result).toMatchObject({ draft: proposal, references: null });
  });

  it('omits stored citations, oversized assessments and older clarifications', async () => {
    const evidence = [{ attachmentId: 'f1', page: 1, quote: 'Old quote', finding: 'Prior finding' }];
    const assessment = { ...evaluation.assessment, evidence };
    rows.set(productRequestMessages, Array.from({ length: 13 }, (_, i) => ({
      kind: 'clarification_reply', body: `Reply number ${i}`, createdAt: 'today',
    })));
    rows.set(productRequestEvaluationRuns, [{ ...approvedRun, result: { evaluation: { ...evaluation, assessment } } }]);
    const prompt = (await turn())!;
    expect(prompt.assessment?.businessCase).toEqual(assessment.businessCase);
    expect(prompt.assessment?.evidence).toBeUndefined();
    expect(prompt.intake).not.toContain('Reply number 0');
    expect(prompt.intake).toContain('Reply number 12');

    rows.set(productRequestEvaluationRuns, [{ ...approvedRun, result: { evaluation: { ...evaluation, rationale: 'x'.repeat(25_000) } } }]);
    expect((await turn())!.assessment).toBeUndefined();
  });

  it('returns a conflict if approval changes during extraction', async () => {
    jest.mocked(readRequestFile).mockImplementationOnce(() => {
      rows.set(productRequestEvaluationRuns, [{ id: 'new', allowFileText: false, inputSnapshot: {} }]);
      return Buffer.from('Withdrawn text');
    });
    expect(await turn()).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('does not send an older draft when someone saves a revision during extraction', async () => {
    jest.mocked(readRequestFile).mockImplementationOnce(() => {
      rows.set(productProposalDrafts, [{ revision: 4, content: proposal }]);
      return Buffer.from('Approved text');
    });
    expect(await turn()).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('rejects a changed attachment set or regulated request before extraction', async () => {
    lookup.mockResolvedValueOnce({ ...intake, attachments: [{ ...attachments[0], id: 'replacement' }] });
    await open().expect(409);
    lookup.mockResolvedValueOnce({ ...intake, answers: { dataSensitivity: 'regulated' } });
    await open().expect(409);
    rows.set(productRequestEvaluationRuns, [{ ...approvedRun, inputSnapshot: { aiAllowed: false } }]);
    await open().expect(409);
    expect(await turn()).toBeNull();
    expect(readRequestFile).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('supports private questions about a preliminary assessment without a saved draft or write permission', async () => {
    rows.set(productProposalDrafts, []);
    rows.set(productRequestEvaluationRuns, [{
      ...approvedRun, status: 'clarification_needed',
      result: { evaluation: { ...evaluation, verdict: 'needs-clarification', clarifyingQuestions: ['Which locations?'] } },
    }]);
    await open().expect(200);
    const context = await turn();
    expect(context).toMatchObject({
      revision: 0, draft: null, references: expect.stringContaining('Only approved material'),
      assessment: { clarifyingQuestions: ['Which locations?'] },
    });
    expect(await evaluationRunService.startSuggestion({
      requestId: id, requestedBy: 'admin', instruction: 'Make an edit', baseRevision: 0,
    })).toMatchObject({ ok: false, reason: 'no-draft' });
    expect(db.insert).not.toHaveBeenCalledWith(productProposalSuggestions);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('requires a valid saved draft or a completed assessment', async () => {
    rows.set(productProposalDrafts, []);
    await open().expect(409);
    rows.set(productProposalDrafts, [{ revision: 3, content: {} }]);
    await open().expect(409);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('mounts the proposal tool, applies a valid edit to the working draft and refuses a stale revision or client IDs', async () => {
    const profile = getAreaProfile('product-intake');
    const tool = profile.customTools[0];
    const rpc = (method: string, args = {}) => invokeInteractiveToolProxy({
      claims: { serverName: profile.area } as never,
      specification: {
        threadId: thread.id, userId: 'admin', projectId: 'Apex',
        harness: { ...profile, productIntakeRevision: 3 },
        toolGrant: { userId: 'admin', projectId: 'Apex', expiresAt: '2099-01-01', encryptedAdoToken: null },
        mcpServers: [{ kind: 'custom-tool', serverName: profile.area, toolName: tool.name, proxyTarget: tool.proxyTarget, writes: true }],
      } as never,
      body: { jsonrpc: '2.0', id: 1, method, params: { name: tool.name, arguments: args } },
    });
    const edit = { instruction: 'Shorten it', changes: { summary: 'Start with a pilot.' } };
    await expect(rpc('tools/list')).resolves.toMatchObject({ result: { tools: [{
      name: tool.name, inputSchema: { required: ['instruction', 'changes'] },
    }] } });
    for (const args of [
      { instruction: edit.instruction }, { ...edit, requestId: 'other' }, { ...edit, changes: {} },
      { ...edit, changes: { ...edit.changes, requestId: 'other' } },
      { ...edit, changes: { options: [{ name: 'Pilot', benefit: 'Fast', tradeoff: 'Limited', score: 99 }] } },
      { ...edit, changes: { recommendation: 'decline' } },
      { ...edit, changes: { oneTimeCost: { status: 'estimated', basis: 'Rate', range: { min: 50, max: 20, currency: 'USD' } } } },
    ]) {
      await expect(rpc('tools/call', args)).resolves.toMatchObject({ result: { isError: true } });
    }
    rows.set(productRequestAttachments, []);
    await expect(rpc('tools/call', edit)).resolves.toMatchObject({ result: { isError: true } });
    rows.set(productRequestAttachments, attachments);
    await expect(rpc('tools/call', edit)).resolves.toMatchObject({ result: { content: [{ text: expect.stringContaining('Draft updated to revision 4') }] } });
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({
      baseRevision: 3, requestedBy: 'admin', requestId: id, status: 'ready', contextEvaluationId: 'run',
      content: { ...proposal, ...edit.changes },
    }));
    expect(insertValues.mock.calls[0][0]).not.toHaveProperty('bedrockModelId');
    expect(reviewService.applySuggestion).toHaveBeenCalledWith(expect.objectContaining({ requestId: id, actor: 'admin' }));
    expect(invoke).not.toHaveBeenCalled();
    rows.set(productProposalDrafts, [{ revision: 4, content: proposal }]);
    await expect(rpc('tools/call', edit)).resolves.toMatchObject({ result: { isError: true } });
    expect(db.insert).toHaveBeenCalledTimes(1);
    expect(db.insert).toHaveBeenCalledWith(productProposalSuggestions);
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('optional edit revision', () => {
  it('rejects invalid and stale revisions without queueing an edit', async () => {
    await suggest({ baseRevision: '3' }).expect(400);
    const stale = await suggest({ baseRevision: 2 }).expect(409);
    expect(stale.body).toMatchObject({ code: 'stale-revision', currentRevision: 3 });
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([{}, { baseRevision: 3 }])('queues a current or legacy edit using the saved revision (case %#)', async (input) => {
    await suggest(input).expect(202);
    expect(db.insert).toHaveBeenCalledWith(productProposalSuggestions);
    expect(insertValues).toHaveBeenCalledWith(expect.objectContaining({ baseRevision: 3, requestedBy: 'admin' }));
  });
});
