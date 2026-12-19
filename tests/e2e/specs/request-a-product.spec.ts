/**
 * @smoke
 * Request a Product (V1) — E2E-01, E2E-02, E2E-03 from design-docs/request-a-product.md.
 *
 * Separate browser contexts sign in as the requester (ba), a Platform Admin (product-owner,
 * granted through the E2E-only endpoint), and an unrelated user (qa). The V2 worker and Azure
 * DevOps are replaced at the service boundary by /e2e/product-requests/*: no live AI or ADO call.
 */
import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect, SeedApi } from '../support/fixtures';
import { productRequestPdf } from '../../integration/support/product-request-pdf';
import type { Persona } from '../support/fixtures';
import { devLogin } from '../support/auth';
import { suppressSseStreams, suppressBetaAnnouncement } from '../support/api-stubs';

const ADMIN_EMAIL = 'po-dev@localhost';
const REQUESTER_EMAIL = 'ba-dev@localhost';

async function fillRequiredAnswers(page: import('@playwright/test').Page, title: string) {
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByLabel('Department', { exact: true }).fill('Operations');
  await page.getByLabel('What do you want to build?', { exact: true }).fill('A roster planning tool for shift leads.');
  await page.getByLabel('What problem does it solve?', { exact: true }).fill('Rosters take two days to build by hand.');
  await page.getByLabel('What do you use today?', { exact: true }).fill('Shared spreadsheets.');
  await page.getByLabel('Who will use it?', { exact: true }).selectOption('internal');
  await page.getByLabel('Data sensitivity', { exact: true }).selectOption('internal-only');
}

test('opening Request a Product from the picker leaves the project workspace @smoke', async ({ page, loginAsPersona }) => {
  await suppressSseStreams(page);
  await suppressBetaAnnouncement(page);
  await loginAsPersona('ba');
  await page.addInitScript(() => localStorage.setItem('selectedProject', 'Apex'));

  const projectSelections: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/projects\/[^/]+\/select$/.test(new URL(request.url()).pathname)) {
      projectSelections.push(request.url());
    }
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Request a Product', exact: true }).click();
  await expect(page).toHaveURL(/\/request-a-product$/);
  const standalone = page.getByTestId('product-request-standalone');
  await expect(standalone).toBeVisible();
  const header = standalone.getByRole('banner');
  await expect(header.getByTestId('app-header-brand')).toHaveAccessibleName('Back to projects');
  await expect(header.getByRole('button', { name: 'User menu' })).toBeVisible();
  expect(await header.evaluate((element) => element.clientWidth)).toBe(
    await standalone.evaluate((element) => element.clientWidth),
  );
  await expect(page.getByRole('heading', { name: 'Request a product', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /select an apex project/i })).toHaveCount(0);
  await expect(header.getByTestId('app-header-quick-links')).toHaveCount(0);
  await expect(header.getByTestId('app-header-repo-switcher')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('selectedProject'))).toBe('Apex');

  await page.getByRole('link', { name: 'Back to projects' }).click();
  await expect(page.getByRole('button', { name: 'Request a Product', exact: true })).toBeVisible();
  expect(projectSelections).toEqual([]);
});

test.describe('Request a Product intake @smoke', () => {
  test.beforeEach(async ({ page }) => {
    await suppressSseStreams(page);
    await suppressBetaAnnouncement(page);
  });

  test.afterEach(async ({ e2eApi }) => {
    await SeedApi.reset(e2eApi);
  });

  test('requester submits a request with an attached file', async ({ page, loginAsPersona }) => {
    await loginAsPersona('ba');
    await page.goto('/request-a-product');

    await expect(page.getByRole('heading', { name: 'Request a product', level: 1 })).toBeVisible();
    await page.getByTestId('start-product-request').click();
    await expect(page.getByTestId('product-request-form')).toBeVisible();

    await fillRequiredAnswers(page, 'E2E roster tool with file');
    const aiPreference = page.getByLabel('Should the product include AI features? (optional)', { exact: true });
    await aiPreference.selectOption('no');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(aiPreference).toHaveValue('no');
    await page.getByTestId('request-files-input').setInputFiles({
      name: 'scope-notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Shift lead scope notes.'),
    });
    await expect(page.getByTestId('request-files-list')).toContainText('scope-notes.txt');

    await page.getByRole('button', { name: 'Submit request' }).click();

    await expect(page.getByTestId('product-request-status')).toContainText('submitted');
    await expect(page.getByTestId('product-request-form')).toHaveCount(0);
  });

  test('requester submits a request with no files', async ({ page, loginAsPersona }) => {
    await loginAsPersona('ba');
    await page.goto('/request-a-product');

    await page.getByTestId('start-product-request').click();
    await expect(page.getByTestId('product-request-form')).toBeVisible();

    await fillRequiredAnswers(page, 'E2E roster tool without file');
    await page.getByRole('button', { name: 'Submit request' }).click();

    await expect(page.getByTestId('product-request-status')).toContainText('submitted');
  });
});

// ── Review, agreement, and provisioning ─────────────────────────────────────

const openContexts: BrowserContext[] = [];

async function openAs(browser: Browser, persona: Persona): Promise<Page> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  openContexts.push(context);
  const page = await context.newPage();
  await suppressSseStreams(page);
  await suppressBetaAnnouncement(page);
  await devLogin(page, persona);
  return page;
}

/** Submit a request as the requester and return its id. */
async function submitRequest(page: Page, title: string, withFile: boolean): Promise<string> {
  await page.goto('/request-a-product');
  await page.getByTestId('start-product-request').click();
  await expect(page.getByTestId('product-request-form')).toBeVisible();
  await fillRequiredAnswers(page, title);
  if (withFile) {
    await page.getByTestId('request-files-input').setInputFiles({
      name: 'vendor-scope.pdf',
      mimeType: 'application/pdf',
      buffer: productRequestPdf(['Vendor scope notes for E2E.']),
    });
    await expect(page.getByTestId('request-files-list')).toContainText('vendor-scope.pdf');
  }
  await page.getByRole('button', { name: 'Submit request' }).click();
  await expect(page.getByTestId('product-request-status')).toContainText('submitted');

  const list = await page.request.get('/api/product-requests');
  const rows = (await list.json()) as Array<{ id: string; title: string }>;
  const row = rows.find((r) => r.title === title);
  if (!row) throw new Error(`Submitted request "${title}" not found`);
  return row.id;
}

async function openReview(admin: Page, requestId: string) {
  await admin.goto(`/request-a-product/admin/${requestId}`);
  await expect(admin.getByTestId('proposal-review-page')).toBeVisible();
}

async function sendDraft(admin: Page) {
  await admin.getByTestId('preview-proposal').click();
  await expect(admin.getByTestId('requester-preview')).toBeVisible();
  await expect(admin.getByTestId('ai-suggestion')).toHaveCount(0);
  await admin.getByTestId('send-proposal').click();
  await expect(admin.getByTestId('review-message')).toContainText('The proposal was sent to the requester.');
  await expect(admin.getByTestId('review-status')).toHaveText('Waiting for requester');
}

async function acceptCurrent(requester: Page, requestId: string, versionNumber: number) {
  await requester.goto(`/request-a-product?request=${requestId}`);
  await expect(requester.getByRole('heading', { name: `Proposal version ${versionNumber}` })).toBeVisible();
  await expect(requester.getByTestId('acceptance-disclaimer')).toContainText('does not approve funding');
  await requester.getByTestId('accept-proposal').click();
  await expect(requester.getByTestId('request-status')).toHaveText('Accepted');
}

async function evaluate(e2eApi: APIRequestContext, requestId: string, fixture: Parameters<typeof SeedApi.completeProductRequestEvaluation>[2]) {
  await SeedApi.completeProductRequestEvaluation(e2eApi, requestId, fixture);
}

test.describe('Request a Product review and provisioning @smoke', () => {
  // Each scenario drives two or three signed-in browser contexts through the full flow.
  test.describe.configure({ timeout: 120_000 });

  test.beforeEach(async ({ e2eApi }) => {
    await SeedApi.grantProductRequestAdmin(e2eApi, ADMIN_EMAIL);
    await SeedApi.setProductRequestAdo(e2eApi, {});
  });

  test.afterEach(async ({ e2eApi }) => {
    await Promise.all(openContexts.splice(0).map((context) => context.close()));
    await SeedApi.reset(e2eApi);
  });

  test('E2E-01: submit, evaluate, AI edit, send, accept, and create the project', async ({ browser, e2eApi }) => {
    const requester = await openAs(browser, 'ba');
    const admin = await openAs(browser, 'product-owner');
    const title = `[E2E] Vendor intake ${Date.now()}`;
    const requestId = await submitRequest(requester, title, true);

    await admin.goto('/request-a-product/admin');
    const row = admin.getByTestId('product-request-queue-row').filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row).toContainText('Awaiting AI review');
    await row.getByTestId('product-request-queue-open').click();
    await expect(admin.getByTestId('proposal-review-page')).toBeVisible();
    await expect(admin.getByTestId('evaluation-run-status')).toHaveCount(0);
    await admin.getByTestId('run-evaluation').click();
    await expect(admin.getByTestId('evaluation-run-status')).toBeVisible();
    await evaluate(e2eApi, requestId, 'build');
    await expect(admin.getByTestId('evaluation-run-status').first()).toHaveText('Draft ready', { timeout: 15_000 });
    await expect(admin.getByTitle('Interactive decision brief')).toBeVisible();
    await expect(admin.getByTestId('draft-view')).not.toBeVisible();
    await admin.getByRole('button', { name: /Review sources and evaluation/ }).click();
    await expect(admin.getByTestId('evaluation-summary')).not.toBeVisible();
    await admin.getByTestId('evaluation-run').first().locator('summary').first().click();
    await admin.getByTestId('document-findings').locator('summary').click();
    await expect(admin.getByTestId('evaluation-file-context').first()).toContainText('vendor-scope.pdf: sent to AI as reference text');
    await expect(admin.getByTestId('document-findings')).toContainText('Use the attached vendor scope for the pilot.');
    await expect(admin.getByTestId('document-findings')).toContainText('vendor-scope.pdf · Page 1');
    await expect(admin.getByTestId('document-findings')).toContainText('Vendor scope notes for E2E.');
    await expect(admin.getByTestId('run-evaluation')).toHaveText('Evaluate with approved attachments');
    await expect(admin.getByTestId('ai-edit-context')).toContainText('vendor-scope.pdf');
    await expect(admin.getByTestId('draft-source')).toContainText('from AI');

    // Supply the edit normally staged by the harness tool without starting a live model turn.
    await expect(admin.getByTestId('ai-suggestion').locator('[data-harness-area="product-intake"]')).toBeVisible();
    const staged = await admin.request.post(`/api/product-requests/admin/${requestId}/suggestions`, {
      data: { instruction: 'Add a weekly summary report.', baseRevision: 1 },
    });
    expect(staged.status()).toBe(202);
    await admin.reload();
    await expect(admin.getByText('AI is preparing an edit…')).toBeVisible();
    await SeedApi.completeProductRequestSuggestion(e2eApi, requestId);
    await expect(admin.getByTestId('suggestion-preview')).toContainText('Includes a weekly summary report.', { timeout: 15_000 });
    await admin.getByTestId('apply-suggestion').click();
    await expect(admin.getByTestId('draft-source')).toContainText('Revision 2, edited by an admin');
    await sendDraft(admin);

    await acceptCurrent(requester, requestId, 1);
    await expect(requester.getByTestId('proposal-outcome').first()).toContainText('Includes a weekly summary report.');
    const requesterProvision = await requester.request.post(`/api/product-requests/admin/${requestId}/provisioning`, {
      data: { proposalVersionId: requestId, projectName: 'Nope' },
    });
    expect(requesterProvision.status()).toBe(403);

    await openReview(admin, requestId);
    await admin.getByTestId('open-provision-dialog').click();
    const dialog = admin.getByTestId('provision-project-dialog');
    await expect(dialog.getByTestId('provision-visibility')).toHaveText('Private');
    await expect(dialog.getByTestId('provision-members')).toContainText(REQUESTER_EMAIL);
    await expect(dialog.getByTestId('provision-members')).toContainText(ADMIN_EMAIL);
    await dialog.getByLabel('Project name').fill(`E2E Vendor ${Date.now()}`);
    await dialog.getByTestId('provision-confirm').click();
    await expect(admin.getByTestId('provision-complete')).toBeVisible({ timeout: 20_000 });
    expect((await SeedApi.productRequestAdoCalls(e2eApi)).create).toBe(1);

    await requester.reload();
    await expect(requester.getByTestId('ado-project-link')).toBeVisible();
  });

  test('E2E-02: a stale tab cannot accept, no project for a no-new-project outcome, and other users are kept out', async ({ browser, e2eApi }) => {
    const requester = await openAs(browser, 'ba');
    const admin = await openAs(browser, 'product-owner');
    const other = await openAs(browser, 'qa');
    const title = `[E2E] Stale tab ${Date.now()}`;
    const requestId = await submitRequest(requester, title, true);
    await openReview(admin, requestId);
    await admin.getByTestId('run-without-attachments').click();
    await expect(admin.getByTestId('evaluation-run-status')).toBeVisible();
    await evaluate(e2eApi, requestId, 'clarification');
    const assessment = admin.getByTestId('review-assessment');
    await expect(assessment.getByTitle('Interactive decision brief')).toBeVisible({ timeout: 15_000 });
    await expect(assessment.locator('[data-harness-area="product-intake"]')).toBeVisible();
    await expect(assessment.getByTestId('preview-proposal')).toBeDisabled();
    await expect(assessment.getByRole('button', { name: 'Request clarification' })).toBeVisible();
    await expect(assessment.getByTestId('decline-toggle')).toBeVisible();
    await assessment.getByRole('button', { name: /Review sources and evaluation/ }).click();
    await expect(admin.getByTestId('evaluation-summary')).toContainText('Preliminary assessment', { timeout: 15_000 });
    await expect(admin.getByTestId('ask-clarification-form')).toHaveCount(0);
    await admin.getByRole('button', { name: 'Start discovery' }).click();
    await expect(admin.getByTestId('discovery-brief')).toBeVisible();
    await admin.getByRole('button', { name: 'Start discovery' }).click();
    await expect(admin.getByTestId('evaluation-file-context')).toContainText('vendor-scope.pdf: not reviewed by AI');
    await expect(admin.getByTestId('document-findings')).toHaveCount(0);
    await admin.getByRole('button', { name: 'Approve and evaluate with attachments' }).click();
    await expect(admin.getByTestId('evaluation-run-status').first()).toHaveText('Queued');
    await evaluate(e2eApi, requestId, 'no-new-project');
    await expect(admin.getByTestId('evaluation-run-status').first()).toHaveText('Draft ready', { timeout: 15_000 });
    await expect(admin.getByTestId('document-findings')).toContainText('Vendor scope notes for E2E.');
    await expect(admin.getByTestId('evaluation-file-context').last()).toContainText('not reviewed by AI');
    await sendDraft(admin);

    const staleTab = await requester.context().newPage();
    await suppressSseStreams(staleTab);
    await suppressBetaAnnouncement(staleTab);
    await staleTab.goto(`/request-a-product?request=${requestId}`);
    await expect(staleTab.getByRole('heading', { name: 'Proposal version 1' })).toBeVisible();

    await requester.goto(`/request-a-product?request=${requestId}`);
    await requester.getByTestId('request-changes-toggle').click();
    await requester.getByLabel('What should change?').fill('Please add a reporting phase.');
    await requester.getByRole('button', { name: 'Send change request' }).click();
    await expect(requester.getByTestId('request-status')).toHaveText('Changes requested');

    await openReview(admin, requestId);
    await expect(admin.getByTestId('review-decision')).toContainText('Please add a reporting phase.');
    await admin.getByTestId('edit-draft').click();
    await admin.getByLabel('Outcome', { exact: true }).fill('Vendor requests are tracked with a reporting phase.');
    await admin.getByTestId('proposal-save').click();
    await expect(admin.getByTestId('review-message')).toContainText('Draft saved.');
    await sendDraft(admin);

    await expect(staleTab.getByRole('heading', { name: 'Proposal version 1' })).toBeVisible();
    await staleTab.getByTestId('accept-proposal').click();
    await expect(staleTab.getByTestId('request-action-error')).toContainText('A newer proposal version exists');
    await expect(staleTab.getByRole('heading', { name: 'Proposal version 2' })).toBeVisible();
    await staleTab.getByTestId('accept-proposal').click();
    await expect(staleTab.getByTestId('request-status')).toHaveText('Accepted');

    await openReview(admin, requestId);
    await expect(admin.getByTestId('review-status')).toHaveText('Accepted');
    await expect(admin.getByTestId('open-provision-dialog')).toHaveCount(0);

    const detail = await requester.request.get(`/api/product-requests/${requestId}`);
    const attachmentId = ((await detail.json()) as { attachments: Array<{ id: string }> }).attachments[0].id;
    expect((await other.request.get(`/api/product-requests/${requestId}`)).status()).toBe(404);
    expect((await other.request.get(`/api/product-requests/${requestId}/attachments/${attachmentId}`)).status()).toBe(404);
    expect((await other.request.get(`/api/product-requests/admin/${requestId}`)).status()).toBe(403);
    await other.goto(`/request-a-product?request=${requestId}`);
    await expect(other.getByText('This request could not be loaded.')).toBeVisible();
  });

  test('keyboard: form fields, file removal, submit, accept, and the project dialog work without a mouse', async ({ browser, e2eApi }) => {
    const requester = await openAs(browser, 'ba');
    const admin = await openAs(browser, 'product-owner');
    const title = `[E2E] Keyboard ${Date.now()}`;

    await requester.goto('/request-a-product');
    await requester.getByTestId('start-product-request').focus();
    await requester.keyboard.press('Enter');
    await expect(requester.getByTestId('product-request-form')).toBeVisible();
    await requester.getByLabel('Title', { exact: true }).focus();
    await requester.keyboard.type(title);
    await requester.keyboard.press('Tab');
    await expect(requester.getByLabel('Your name', { exact: true })).toBeFocused();
    await fillRequiredAnswers(requester, title);

    await requester.getByTestId('request-files-input').setInputFiles({
      name: 'remove-me.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Remove this file.'),
    });
    await requester.getByRole('button', { name: 'Remove remove-me.txt' }).focus();
    await requester.keyboard.press('Enter');
    await expect(requester.getByTestId('request-files-list')).toHaveCount(0);

    await requester.getByRole('button', { name: 'Submit request' }).focus();
    await requester.keyboard.press('Enter');
    await expect(requester.getByTestId('product-request-status')).toContainText('submitted');
    const rows = (await (await requester.request.get('/api/product-requests')).json()) as Array<{ id: string; title: string }>;
    const requestId = rows.find((r) => r.title === title)!.id;

    await evaluate(e2eApi, requestId, 'build');
    await openReview(admin, requestId);
    await admin.getByTestId('preview-proposal').focus();
    await admin.keyboard.press('Enter');
    await admin.getByTestId('send-proposal').focus();
    await admin.keyboard.press('Enter');
    await expect(admin.getByTestId('review-status')).toHaveText('Waiting for requester');

    await requester.goto(`/request-a-product?request=${requestId}`);
    await requester.getByTestId('accept-proposal').focus();
    await requester.keyboard.press('Enter');
    await expect(requester.getByTestId('request-status')).toHaveText('Accepted');

    await openReview(admin, requestId);
    const trigger = admin.getByTestId('open-provision-dialog');
    await trigger.focus();
    await admin.keyboard.press('Enter');
    const dialog = admin.getByTestId('provision-project-dialog');
    await expect(dialog.getByTestId('provision-organization')).toBeVisible();
    await expect(dialog.getByLabel('Project name')).toBeFocused();
    await admin.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('E2E-03: a failed evaluation can be retried, and a failed membership shows progress and a retry', async ({ browser, e2eApi }) => {
    const requester = await openAs(browser, 'ba');
    const admin = await openAs(browser, 'product-owner');
    const title = `[E2E] Recovery ${Date.now()}`;
    const requestId = await submitRequest(requester, title, false);
    await evaluate(e2eApi, requestId, 'run-failed');

    await openReview(admin, requestId);
    await expect(admin.getByTestId('evaluation-run-status').first()).toHaveText('Failed');
    await expect(admin.getByTestId('evaluation-run-error').first()).toContainText('The evaluation run failed.');
    await expect(admin.getByTestId('edit-draft')).toHaveText('Write the draft by hand');
    await admin.getByTestId('run-evaluation').click();
    await expect(admin.getByTestId('evaluation-run-status').first()).toHaveText('Queued');
    await evaluate(e2eApi, requestId, 'build');
    await expect(admin.getByTestId('evaluation-run-status').first()).toHaveText('Draft ready', { timeout: 15_000 });
    await expect(admin.getByTestId('draft-source')).toContainText('from AI');
    await sendDraft(admin);

    await acceptCurrent(requester, requestId, 1);

    await SeedApi.setProductRequestAdo(e2eApi, { failMemberOnce: [REQUESTER_EMAIL] });
    await openReview(admin, requestId);
    await admin.getByTestId('open-provision-dialog').click();
    const dialog = admin.getByTestId('provision-project-dialog');
    await dialog.getByLabel('Project name').fill(`E2E Recovery ${Date.now()}`);
    await dialog.getByTestId('provision-confirm').click();

    await expect(admin.getByTestId('provision-failure')).toBeVisible({ timeout: 20_000 });
    await expect(admin.getByTestId('provision-step-creating_project')).toHaveAttribute('data-state', 'done');
    await expect(admin.getByTestId('provision-step-adding_members')).toHaveAttribute('data-state', 'failed');
    await expect(admin.getByTestId('provision-complete')).toHaveCount(0);
    await requester.reload();
    await expect(requester.getByTestId('ado-project-link')).toHaveCount(0);

    await admin.getByTestId('provision-retry').click();
    await expect(admin.getByTestId('provision-complete')).toBeVisible({ timeout: 20_000 });
    expect((await SeedApi.productRequestAdoCalls(e2eApi)).create).toBe(1);
    await requester.reload();
    await expect(requester.getByTestId('ado-project-link')).toBeVisible();
  });
});
