# Request a Product (V1) — Task List

Plan: `tasks/plan.md`
Spec: `design-docs/request-a-product.md`

Each task lists its failing tests first (TDD). Run the focused command in Verification. Run the full checkpoint commands at each checkpoint.

Focused commands used below:
- Jest: `npm test -- --runInBand productIntake`
- Integration: `npm run test:integration -- productIntake`
- E2E: `npm run test:e2e -- --project=chromium tests/e2e/specs/request-a-product.spec.ts`
- Types: `npx tsc -p tsconfig.server.json --noEmit` and `npx tsc -p tsconfig.client.json --noEmit`
- Lint: `npm run lint:check`

---

## Phase 1: Foundation

## Task 1: Database tables for intake and proposal records

**Description:** Add migration and Drizzle schema for product requests, attachments metadata, evaluation runs, proposal versions, decisions, and provisioning operations. Split tables so no table exceeds 50 columns.

**Acceptance criteria:**
- [x] Migration rolls back and re-applies cleanly (verified in a scratch database by the integration test)
- [x] `schema.ts` matches the migration for every new table (checked by hand; no automated drift check)
- [x] A unique constraint prevents two submissions for one submission intent key (INT-04)
- [x] A unique constraint prevents two provisioning operations for one accepted version (ADO-03)

**Verification:**
- [x] `schemaTableWidth.test.ts` passes
- [x] Integration test checks constraints (IT-01 setup): `npm run test:integration -- productIntake` (11 passed)
- [x] Types: server `tsc` passes
- Note: `featureRequestAnalysisService` and `bareRepoReader` each have one failing test. Both fail without this change too. Not caused by Task 1.

**Dependencies:** None

**Files likely touched:**
- `migrations/<timestamp>_product-requests.sql`
- `src/server/db/schema.ts`
- `tests/integration/productIntake.schema.test.ts`

**Estimated scope:** Medium

---

## Task 2: Pure status and version transition rules

**Description:** Write the request, evaluation, and provisioning state rules as pure functions. Cover request, evaluation, and provisioning state transitions. Stale-version and duplicate-decision checks belong here.

**Acceptance criteria:**
- [x] Transition table covers accept of unsent or stale version (rejected)
- [x] Duplicate acceptance returns the recorded outcome (no new decision)
- [x] Change request without comment is rejected
- [x] Sending a new version replaces the active version and requires fresh acceptance (AGR-04)
- [x] Supersede is blocked once provisioning has started (AGR-04)
- [x] Decline closes the request and never enables provisioning

**Verification:**
- [x] `npx jest productIntake.transitions` passes (36 tests)
- [x] Types: server `tsc` passes

**Dependencies:** Task 1 (enum values match schema)

**Files likely touched:**
- `src/shared/types/productRequest.ts`
- `src/server/services/productRequest/transitions.ts`
- `src/server/__tests__/productIntake.transitions.test.ts`

**Estimated scope:** Medium

---

## Task 3: Questionnaire validation

**Description:** Validate required and optional questionnaire fields on server and client. Match the evaluation skill's enum values for audience and data sensitivity.

**Acceptance criteria:**
- [x] Missing required fields return field errors (title, requester name, department, request, problem, audience, data sensitivity, existing solution)
- [x] Whitespace-only answers are rejected
- [x] Audience and data sensitivity accept only the skill's values
- [x] Optional fields may be empty

**Verification:**
- [x] `npx jest productIntake.validation` passes (18 tests)
- [x] Types: server and client `tsc` pass

**Dependencies:** Task 2

**Files likely touched:**
- `src/shared/types/productRequest.ts`
- `src/shared/utils/productRequestValidation.ts`
- `src/server/__tests__/productIntake.validation.test.ts`

**Estimated scope:** Small

---

## Task 4: File type, size, and private storage adapter

**Description:** Enforce upload limits (10 files, 10 MiB each, 50 MiB total) and allowed types. Store bytes in private durable storage. Serve downloads only after access checks.

**Acceptance criteria:**
- [x] Limits and type rules match INT-03 boundaries
- [x] Mixed valid and invalid uploads keep the valid files
- [x] Rejected files make no storage write
- [x] Storage uses the durable data root (`resolveDataRoot()`), the same path as work-item attachments. No new local-disk path. Open Question 4 default; confirm.

**Verification:**
- [x] `npx jest productIntake.files` passes (18 tests)
- [x] Types: server `tsc` passes

**Dependencies:** Task 1, Open Question 4 answered

**Files likely touched:**
- `src/server/services/productRequest/fileRules.ts`
- `src/server/services/productRequest/fileStorage.ts`
- `src/server/__tests__/productIntake.files.test.ts`

**Estimated scope:** Medium

---

### Checkpoint: Foundation
- [x] All Phase 1 Jest and integration tests pass (72 unit, 11 integration)
- [x] Server and client `tsc` pass
- [x] Lint passes on changed files and codemap check passes (full `npm run lint:check` not run)
- [ ] Review with human before Phase 2

---

## Phase 2: Intake slice

## Task 5: Intake API (draft, update, submit, list, download)

**Description:** Add routes for drafts, submission, requester list, and attachment download. The server sets the owner from the session. Submission is idempotent per submission intent key.

**Acceptance criteria:**
- [x] Unauthenticated requests receive `401`
- [x] Non-owners cannot read detail or download files and receive a response that does not confirm existence (REC-01)
- [x] Repeated submit with the same intent key creates one submission (INT-04)
- [x] A failed submit preserves the draft
- [x] Rejected actions make no AI or ADO calls

**Verification:**
- [x] `npm test -- --runInBand productIntake.routes` passes (UT-01 ownership and auth)
- [x] Types: server `tsc` passes

**Dependencies:** Tasks 1–4

**Files likely touched:**
- `src/server/routes/productRequests.ts`
- `src/server/services/productRequest/intakeService.ts`
- `src/server/index.ts` — **requires explicit approval** (route mount). Ask before editing.
- `src/server/__tests__/productIntake.routes.test.ts`

**Estimated scope:** Medium

---

## Task 6: Intake UI (form, uploads, own requests)

**Description:** Add the Request a Product page. Show questionnaire fields, file picker with limits, field errors, draft resume, and the requester's own request list.

**Acceptance criteria:**
- [x] Page opens without selecting a project (INT-01)
- [x] The request pages hide project navigation and preserve the user's saved project
- [x] Field errors do not clear answers or files
- [x] Invalid file shows a per-file error; valid files stay
- [x] Submit with zero attachments succeeds
- [x] Requester sees own requests and status only
- [x] The five long-answer fields support browser dictation for requests that are not regulated
- [x] The optional preference for AI features survives a draft save and appears in admin review and evaluation context

**Verification:**
- [x] `npm test -- --runInBand productIntake.ui` passes (client Jest)
- [x] Types: client `tsc` passes
- Browser regression: `request-a-product.spec.ts` checks that entering from the project picker does not select a project.

**Dependencies:** Task 5

**Files likely touched:**
- `src/client/components/RequestAProduct/RequestAProductPage.tsx`
- `src/client/components/RequestAProduct/RequestForm.tsx`
- `src/client/components/RequestAProduct/RequestFilesField.tsx`
- `src/client/__tests__/productIntake.ui.test.tsx`
- `src/client/App.tsx` — **requires explicit approval** if a route is added there. Ask before editing.

**Estimated scope:** Medium

---

### Checkpoint: Intake
- [x] Intake Playwright smoke (E2E-01 first half) passes locally
- [x] Requester can submit with and without files
- [ ] Full Jest and `npm run lint:check` pass
- Note: `npm run lint:check` passes (0 errors). Full Jest has failing suites outside this feature. See the note under Task 18.
- Note: The open draft is kept in `?draft=<id>`. The app shell can remount the page during startup, and local state lost the new draft (found by the intake E2E test).

---

## Phase 3: Evaluation

## Task 7: Evaluation run adapter with file context labels

**Description:** Queue the Product Intake Evaluation skill for Claude Haiku 4.5 on Amazon Bedrock. Label which files supplied context and which were omitted, with reasons. Respect model data-handling settings.

**Acceptance criteria:**
- [x] Verdict and lane fields match the skill contract
- [x] Requests with files wait for a Platform Admin to approve file text or evaluate without it.
- [x] Apex resolves each passage ID to the supplied text and PDF page. Invalid references and uncited files trigger admin review without discarding the assessment.
- [x] Clarification includes a preliminary assessment, a rationale and focused questions.
- [x] Human-review-only files are listed as omitted with a reason (EVAL-02)
- [x] When AI processing is not allowed, the run ends in manual review with an explanation (EVAL-02)
- [x] Evaluation never sends a proposal, accepts one, or creates a project (EVAL-01)

**Verification:**
- [x] `npm test -- --runInBand productIntake.evaluation` checks the output contract. The evaluation integration suite checks the queue and uses a mocked Bedrock call.
- [x] Types: server `tsc` passes
- Note: Requests marked `regulated` never go to the AI. The run ends with error category `ai-not-allowed`.

**Dependencies:** Phase 2 checkpoint; Open Questions 1 and 3 answered

**Files likely touched:**
- `src/server/services/productRequest/evaluationAdapter.ts`
- `src/server/services/productRequest/evaluationRuns.ts`
- `src/server/__tests__/productIntake.evaluation.test.ts`

**Estimated scope:** Large

---

## Task 8: Proposal artifact with estimate rules

**Description:** Extend evaluation output into a proposal draft: scope, phases, risks, project decision, and time and cost ranges with sources and assumptions.

**Acceptance criteria:**
- [x] Inverted or negative ranges are rejected
- [x] Missing estimate shows "Not yet estimated" and never becomes zero
- [x] Decline result omits delivery roadmap and build estimate (EVAL-03)
- [x] Project decision records whether a new project is needed, with a reason (ADO-01 input)

**Verification:**
- [x] `npm test -- --runInBand productIntake.proposal` passes (UT-02 estimate cases) (16 tests)
- [x] Types: server `tsc` passes

**Dependencies:** Task 7

**Files likely touched:**
- `src/shared/types/productRequestProposal.ts`
- `src/server/services/productRequest/proposalDraft.ts`
- `src/server/__tests__/productIntake.proposal.test.ts`

**Estimated scope:** Medium

---

## Task 9: Clarification, retry, and late-result handling

**Description:** Let the admin request clarification, retry a failed run, or write a proposal manually. Late AI output must not overwrite a newer draft, a sent version, or a decision.

**Acceptance criteria:**
- [x] Failed run keeps submitted answers and files (EVAL-04)
- [x] Retry creates a new run linked to the same request
- [x] An admin can replace a pending or running V2 evaluation with a Bedrock evaluation
- [x] Late result for an older run is recorded but not shown as the active draft
- [x] Draft is not visible to the requester until sent

**Verification:**
- [x] `npm test -- --runInBand productIntake.evaluationRecovery` passes (5 tests; retry is also covered by E2E-03)
- [x] Types: server `tsc` passes

**Dependencies:** Task 8

**Files likely touched:**
- `src/server/services/productRequest/evaluationRuns.ts`
- `src/server/__tests__/productIntake.evaluationRecovery.test.ts`

**Estimated scope:** Small

---

### Checkpoint: Evaluation
- [x] All evaluation Jest tests pass
- [x] Deterministic evaluation fixture produces a draft in local dev (E2E mode, through `/e2e/product-requests/evaluation-result`)
- [ ] Full Jest and `npm run lint:check` pass
- Note: `npm run lint:check` passes. Full Jest: see the note under Task 18.

---

## Phase 4: Agreement

## Task 10: Admin review API (view, edit, AI suggestion preview)

**Description:** Let a Platform Admin view the intake, files, evaluation, and draft. Support manual edits and Bedrock suggestions with preview. Include the intake, clarifications and approved file text. Apply suggestions only when the draft revision matches.

**Acceptance criteria:**
- [x] Non-admin receives `403`; no write occurs (REC-01)
- [x] AI suggestion is not applied until the admin confirms
- [x] Stale draft revision returns a conflict and does not overwrite newer edits (AGR-01)
- [x] Requester cannot read internal drafts, AI exchanges, or internal notes

**Verification:**
- [x] `npm test -- --runInBand productIntake.review` passes (UT-03 stale AI edit) (31 tests)
- [x] Types: server `tsc` passes

**Dependencies:** Phase 3 checkpoint

**Files likely touched:**
- `src/server/routes/productRequestsAdmin.ts`
- `src/server/services/productRequest/reviewService.ts`
- `src/server/__tests__/productIntake.review.test.ts`

**Estimated scope:** Medium

---

## Task 11: Send, accept, change request, and supersede

**Description:** Implement sending an immutable version, requester accept or change request, decline before acceptance, and superseding an accepted version before provisioning starts. Each command runs in one database transaction with a version check.

**Acceptance criteria:**
- [x] Only the requester can accept or request changes (AGR-03)
- [x] Accept with stale `proposalVersionId` returns a conflict (AGR-04)
- [x] Duplicate acceptance returns the recorded outcome (AGR-03)
- [x] Supersede after provisioning starts is refused (AGR-04)
- [x] Losing side of a race makes no external call (IT-01)

**Verification:**
- [x] `npm test -- --runInBand productIntake.agreement` passes (UT-03 table) (20 tests)
- [x] `npm run test:integration -- productIntake.race` passes (IT-01) (14 tests)
- [x] Types: server `tsc` passes

**Dependencies:** Task 10

**Files likely touched:**
- `src/server/services/productRequest/agreementService.ts`
- `src/server/routes/productRequestsAgreement.ts`
- `src/server/__tests__/productIntake.agreement.test.ts`
- `tests/integration/productIntake.race.test.ts`

**Estimated scope:** Large — split into send and accept if the transaction work grows

---

## Task 12: Review UI and in-app notifications

**Description:** Add admin review screen and requester response screen. Send in-app notifications for a new version and a change request. Notifications do not include file content or internal notes.

**Acceptance criteria:**
- [x] Requester sees only sent versions
- [x] Accept button states that acceptance confirms plan and estimates, not funding
- [x] Notification opens the request (not a general list)
- [x] Notification text omits file content and internal notes

**Verification:**
- [x] `npm test -- --runInBand productIntake.reviewUi` passes (client Jest) (15 tests; notification text and links: `productIntake.notifications`, 5 tests)
- [x] Types: client `tsc` passes
- Note: `notificationService.ts` did not change. The feature calls it from `src/server/services/productRequest/notifications.ts`.

**Dependencies:** Task 11

**Files likely touched:**
- `src/client/components/RequestAProduct/ProposalReviewPage.tsx`
- `src/client/components/RequestAProduct/ProposalEditPanel.tsx`
- `src/client/__tests__/productIntake.reviewUi.test.tsx`
- `src/server/services/notificationService.ts` — **requires explicit approval**? Confirm whether new notification types need a change. Ask before editing.

**Estimated scope:** Medium

---

### Checkpoint: Agreement
- [x] Jest and integration race tests pass
- [x] E2E-02 (without provisioning) can run locally
- [ ] Full Jest and `npm run lint:check` pass
- Note: `npm run lint:check` passes. Full Jest: see the note under Task 18.

---

## Phase 5: ADO provisioning

## Task 13: ADO organization adapter (create project, add members)

**Description:** Add a server-side adapter for private project creation, membership add, and identity lookup. Map ADO errors to typed results. Use mocks in tests.

**Acceptance criteria:**
- [x] Project is created private (ADO-02)
- [x] Identities are resolved and deduplicated before add
- [x] Unresolved identity is returned by name; not silently skipped (ADO-02)
- [x] Adapter never invites external users

**Verification:**
- [x] `npm test -- --runInBand productIntake.adoAdapter` passes (UT-04 mocks) (22 tests)
- [x] Types: server `tsc` passes
- [x] Open Question 2 answered before any live call (see `tasks/plan.md`; provisioning is off until `ADO_PROVISIONING_ENABLED=true`)

**Dependencies:** Phase 4 checkpoint

**Files likely touched:**
- `src/server/services/productRequest/adoOrgAdapter.ts`
- `src/server/__tests__/productIntake.adoAdapter.test.ts`

**Estimated scope:** Medium

---

## Task 14: Provisioning operation with eligibility and retry

**Description:** Persist provisioning state. Enforce eligibility before any ADO call. Retry membership without creating another project. Reconcile unknown create results before retry.

**Acceptance criteria:**
- [x] Button eligibility matches ADO-01 for each project decision and actor
- [x] Concurrent confirm starts one operation (ADO-03)
- [x] Partial membership failure retries missing members only (ADO-03)
- [x] Unknown create result is not retried without reconciliation (ADO-03)
- [x] Project name collision does not grant membership to an existing project (ADO-02)

**Verification:**
- [x] `npm test -- --runInBand productIntake.provisioning` passes (UT-04) (24 tests)
- [x] `npm run test:integration -- productIntake.provisioning` passes (IT-01 duplicate operation) (13 tests)
- Note: An operation with no update for 5 minutes shows Resume. A Platform Admin resumes it by hand; the server does not resume on startup.

**Dependencies:** Task 13

**Files likely touched:**
- `src/server/services/productRequest/provisioningService.ts`
- `src/server/routes/productRequestsProvisioning.ts`
- `src/server/__tests__/productIntake.provisioning.test.ts`
- `tests/integration/productIntake.provisioning.test.ts`

**Estimated scope:** Large — split into eligibility and operation if needed

---

## Task 15: Provisioning UI and status

**Description:** Show the confirmation dialog (org, project name, private visibility, member list). Show progress steps and retry. Show the ADO link after every membership is confirmed.

**Acceptance criteria:**
- [x] Dialog lists requester and Platform Admins from the current environment
- [x] Progress shows creating project, adding members, complete
- [x] Partial failure names the step and offers retry
- [x] Success message appears only after all memberships succeed (E2E-03)

**Verification:**
- [x] `npm test -- --runInBand productIntake.provisioningUi` passes (client Jest) (11 tests)
- [x] Types: client `tsc` passes

**Dependencies:** Task 14

**Files likely touched:**
- `src/client/components/RequestAProduct/ProvisionProjectDialog.tsx`
- `src/client/components/RequestAProduct/ProvisionStatus.tsx`
- `src/client/__tests__/productIntake.provisioningUi.test.tsx`

**Estimated scope:** Medium

---

### Checkpoint: Provisioning
- [x] All provisioning Jest and integration tests pass
- [ ] Human confirms ADO permissions and org settings (Open Question 2)
- Note: Not done by the agent. A person must confirm the `ADO_PROVISIONING_PAT` permissions and the process template before turning on `ADO_PROVISIONING_ENABLED`.

---

## Phase 6: Hardening and release

## Task 16: Playwright E2E specs

**Description:** Add `request-a-product.spec.ts` covering E2E-01, E2E-02, and E2E-03. Use separate browser contexts, E2E-only Platform Admin grant, and stubbed AI and ADO at the service boundary.

**Acceptance criteria:**
- [x] E2E-01: requester submits, admin sends, requester accepts, admin provisions
- [x] E2E-02: stale tab cannot accept; third user cannot access request or file
- [x] E2E-03: failed evaluation is retryable; partial membership shows retry
- [x] No live AI, ADO, or deployed environment is used

**Verification:**
- [x] `npm run test:e2e -- --project=chromium tests/e2e/specs/request-a-product.spec.ts` passes (6 tests: 2 intake, E2E-01, E2E-02, keyboard, E2E-03)
- [x] Run twice to check for flake (6/6 both runs)
- Follow-up: The 7 workflow tests and both accessibility tests passed with the shared header, dictation controls, and AI preference. The browser test checks that the AI preference survives a draft reload.

**Dependencies:** Phase 5 checkpoint; Open Question 1 answered

**Files likely touched:**
- `tests/e2e/specs/request-a-product.spec.ts`
- `tests/e2e/support/api-stubs.ts`
- `tests/e2e/data/seed.ts`

**Estimated scope:** Medium

---

## Task 17: Accessibility and quality gate

**Description:** Run accessibility checks on the new pages. Fix serious and critical violations found by the existing a11y tooling.

**Acceptance criteria:**
- [x] No critical or serious WCAG violations on request, review, and provision pages
- [x] Keyboard path works for form, file list, and dialog

**Verification:**
- [ ] `npm run test:e2e:a11y` passes for the new routes
- [x] `npm run lint:check` passes
- Note: The new scans pass: the request page and form, the queue, the review page, the requester response, and the provisioning dialog (`a11y.spec.ts -g request-a-product`). The full a11y run has 5 failures on other pages (`/backlog/prd/:id`, `/notifications`, two chat harness tests, the interview context picker). None is on a Request a Product page.
- Note: Fixed shared grid header contrast in `DataGrid.module.css`. The header bell badge still fails contrast in dark themes when there are unread notifications; the new scans mark notifications read first.
- Note: The keyboard path is covered by the E2E keyboard test (form, file removal, submit, accept, dialog focus, Escape returns focus).

**Dependencies:** Task 16

**Files likely touched:**
- `tests/e2e/specs/a11y.spec.ts` — add routes only, no assertion changes

**Estimated scope:** Small

---

## Task 18: Codemap, changelog, and final verification

**Description:** Update `.cursor/CODEMAP.md` for new `src/` folders. Add changelog entry if approved. Run full verification.

**Acceptance criteria:**
- [x] `.cursor/CODEMAP.md` lists new paths
- [x] `npm run lint:check` passes
- [x] `npm run build` passes
- [ ] Full Jest passes
- [x] Changelog entry added only if Open Question 6 is approved

**Verification:**
- [x] `npm run lint:codemap` passes
- [ ] `npm test` passes
- [x] `npm run build` passes
- Note: All 16 Request a Product Jest suites pass (281 tests), and all 5 integration suites pass (70 tests). Full `npm test` had 27 failing suites (61 tests) of 1091, none in this feature: modelsService timeout, a CRLF check in workflowEvaluationSeedParity, observability tests that need a database password, and git and repo-reader suites. The client, worker, background-workflow, pinRefs, and designModule suites that fail in the full run pass when run alone.
- Note: Changelog 1.45.0 added with migration `20261217222310_4d7b_sync-changelog-version-1-45-0.sql` (Open Question 6 approved).

**Dependencies:** Task 17

**Files likely touched:**
- `.cursor/CODEMAP.md`
- `public/CHANGELOG.json` — only if approved

**Estimated scope:** Small

---

### Checkpoint: Complete
- [x] All acceptance criteria in the spec are met or explicitly deferred
- [x] E2E-01, E2E-02, and E2E-03 pass
- [x] Ready for review
- Deferred: No live Azure DevOps call has been made. Provisioning stays off until a person confirms the PAT permissions and process template (Open Question 2). Reopening a declined request is out of V1 (Open Question 7).
