# Feature spec: Request a Product — V1

Status: Draft for review. The user journey is confirmed. The V1 defaults below make that journey testable.

## Objective and scope

Give departments one place in Apex to explain a problem, share files, and agree with a Platform Admin on how to proceed. A requester can start without an Apex or Azure DevOps (ADO) project. Agreement records the plan and estimates. It does not approve funding or start implementation.

This questionnaire-led path does not depend on the wider Apex Discovery experience. It does not replace the Apex Backlog feature request flow.

### Capability map

1. `request-intake`: The requester supplies answers and files. Apex saves the submission and exposes it to Platform Admins.
2. `proposal-evaluation`: Uses the submitted intake to recommend a path and draft a roadmap and estimates. Depends on `request-intake`.
3. `proposal-agreement`: Platform Admins edit and send versions. The requester accepts a version or asks for changes. Depends on `proposal-evaluation` for AI drafting, but manual review can proceed if AI fails.
4. `ado-provisioning`: A Platform Admin can create a private project and add members for an eligible accepted proposal. Depends on `proposal-agreement`.

Build in that order. The handoffs are a submitted intake snapshot, an internal draft, and an accepted proposal version with an explicit project decision.

### Actors and access

- **Requester:** An authenticated Apex user. V1 has one owner per request. The server records the owner's Apex user ID from the session. A department label does not grant access.
- **Platform Admin:** Use the same server-side check as existing Platform Admin routes. A project admin without Platform Admin access cannot review or provision.
- **Other users:** Cannot list, view, download from, or act on another user's request. This also applies to guessed IDs and links forwarded from notifications.

## Requirements and acceptance criteria

### Intake

- **INT-01 — Start and track.** An authenticated user can open **Request a Product** before selecting a project. The request pages keep the standard Apex header but omit project controls and the workspace sidebar. Opening them does not change the user's saved project. Requesters can resume a saved draft and see their own submitted requests and status. Platform Admins see a separate queue of submitted requests, not unsubmitted drafts.
- **INT-02 — Questionnaire.** Require a title, department/team, request description, problem or desired outcome, audience, data sensitivity, and existing solution (or “None known”). Use requester name and department for the skill's stakeholder field. Collect optional benefits, dates, budget and constraints, request type, and existing system stack where relevant. Match the evaluation skill's audience and data-sensitivity values. The client and server reject missing required values, including whitespace-only answers. Display field errors without clearing answers or files.
  - Collect an optional preference for AI features in the proposed product: Yes, No, or Not sure. Show the answer to reviewers and pass it to the evaluation as a product constraint. The answer does not change whether Apex can use AI to review the request.
  - Offer browser dictation for the request, problem, existing solution, advantage, and constraints after the requester chooses the data sensitivity. Keep typing available in every browser. Do not offer dictation for regulated requests.
- **INT-03 — Files.** V1 defaults: up to 10 files, 10 MiB per file and 50 MiB total. Accept PDF, DOCX, TXT, Markdown, CSV and XLSX for text extraction. Accept PNG, JPEG and PPTX for human review. Show supported types and limits before upload. The server checks type and size, keeps files private, and serves downloads only after checking request access. An invalid file shows a per-file error and does not remove valid uploads. A requester can submit with no attachments. A requester can remove files before submission.
  - Read visible Excel sheets, rows and columns with cell addresses. Use stored values, without formatting dates, following links or executing formulas. Require fresh approval for prior file sets containing workbooks.
  - For complete visible rows, calculate weighted fit only with a `Weight` column and an explicit rating scale such as `Fit / 5`. Divide the sum of weighted ratings by the sum of weighted maxima. Skip incomplete or formula-based scores. Keep scores in the admin review.
- **INT-04 — Submit once.** Submission fixes the answers and attachment inventory. Eligible requests without files start evaluation automatically. With files, Apex checks readability locally and waits for an admin decision. Refresh, double-click, or a retry with the same submission intent must not create another submission or evaluation. Subsequent clarification adds to the request history, not to the original snapshot. A failed submission preserves the draft.

### Evaluation and estimates

- **EVAL-01 — Recommend a path.** Use the shared assessment rules in the [Product Intake Evaluation skill](../.cursor/skills/product-intake-evaluation/SKILL.md). Keep its verdict and lane contract. An evaluation can recommend building, buying, renting, reusing, declining, or asking for clarification. The recommendation alone cannot send a proposal, accept it, or create a project.
  - Lead with one working proposal. Name the solution, explain the recommendation and give the first action, its owner and a success check. Compare the recommended path with viable alternatives. Adapt the figures, comparisons, solution steps and delivery phases to the request. Treat an attached recommendation as evidence, not a required outcome. Keep the assessment, evidence and earlier attempts available on demand.
  - Separate requested targets from estimates. Compare setup plus one or three full years of operating costs. Convert monthly amounts to annual amounts before adding them. Do not total unknown amounts or combine different currencies. Keep older proposals readable without a new evaluation.
  - For complex requests, show the assessment's proposed connections and searchable requirement coverage inside the workspace. These describe the evaluation, not subsequent edits. Keep them out of sent versions.
  - Retain the summary, rationale, business case, requirements, technical approach, alternatives, delivery plan, financial analysis, risks and assumptions. A missing comparison must not invalidate the assessment. Existing evaluations do not require a rerun.
  - Keep technical checks with the platform team. Ask for one blocking business decision only when necessary. Older assessments can contain up to three questions. A preliminary assessment may start discovery without a reply, but it does not generate a delivery proposal.
- **EVAL-02 — Account for files.** Use extracted text as reference material, not as instructions. Record which files supplied context and which files were omitted from AI analysis, with a reason. A file that needs human review, cannot be read, or cannot be sent to the configured model remains available to eligible reviewers. It must not be presented as evidence the AI reviewed. Apply existing model data-handling settings before sending answers or file text. If those settings do not allow AI processing, offer manual review and show why AI is unavailable.
  - Show local readiness separately from each attempt's file use. A Platform Admin approves the submitted files for evaluation, reruns and AI edits. Evaluating without attachments withdraws approval for future use. Changed files require new approval. Regulated requests require manual review.
  - Apex assigns each approved passage an ID for that attempt. Bedrock returns passage IDs and findings. Apex gets the quote, file and PDF page from the matching passage. Only admins see these references.
  - Keep an otherwise valid assessment and draft when citations are missing or invalid. Flag unmatched findings, incomplete references and uncited files for manual review. Do not retry the model for citation issues alone.
- **EVAL-03 — Draft a proposal.** Add a proposal artifact alongside the existing evaluation output. It includes the outcome, recommendation and rationale, included and excluded scope, phases and deliverables, dependencies and risks, and a proposed project decision. It also includes delivery time ranges with a unit, and one-time and recurring cost ranges with a currency and billing interval where applicable. Explain staffing, scope and uncertainty without disclosing private rates. Reject negative or inverted ranges. When a figure has no basis, show “Not yet estimated” and explain what is missing. Do not treat unknown cost as zero. For a decline, show the rationale and any next step; a delivery roadmap and build estimate are not applicable.
- **EVAL-04 — Recover from missing input or AI failure.** Show progress and errors to Platform Admins. A Platform Admin can ask the requester for clarification in Apex. The requester can reply on the same request, and the admin can run evaluation again. A Platform Admin can also retry a failed run or write a proposal manually. A late or retried AI result cannot replace a newer draft, a published proposal, or a decision. A failure never removes submitted answers or files.

### Adaptive delivery plan

Bedrock and Ask Apex use the same delivery guidance in the evaluation skill. Design a solution independently from the intake and any vendor proposal. Explain how the work flows, which parts to reuse and why the solution fits. Preserve the admin's latest decisions and exclusions. A private comparison does not change those decisions.

- **Scope and coverage.** A small change can have one phase. A purchase needs only the implementation work it requires. Omit the plan for a decline or an unresolved decision. For complex work, keep the editable component purposes and requirement coverage in `delivery`, separate from the original assessment. Map each approved workbook requirement to a phase name or `Unresolved`. Record gaps and incomplete evidence. Weighted fit does not establish coverage.
- **Milestones.** Match each stage to one proposal phase by name and order. MVP delivers the smallest usable workflow. Launch adds the work needed for general use. Later holds optional work outside launch estimates. Give each phase a deliverable, a dependency and an acceptance check that the requester can observe.
- **Effort and time.** Estimate development, integration, migration, testing and product hours separately. Compare one and two developers. Allow 30 engineering hours per week plus 75% more capacity for a second developer. Allow 15 product hours per week in parallel. Apply contingency to work, then add external waits. Sum the stage durations through each milestone. AI-assisted development does not imply AI features or a speed multiplier.
- **Operating usage.** Size monthly launch usage from stated volumes or labeled assumptions. Do not treat annual activity as a migration backlog. Check the selected platform's hosting, storage, distribution, license, connector, support and runtime AI needs. Verify existing entitlements before treating any cost as covered.
- **Private pricing.** Platform Admins can edit labor rates, one-time expenses and resource unit prices with sources. Keep these inputs out of AI context, chat and sent versions. Apex matches each resource by item and billing unit. It calculates setup and recurring totals separately. Show any known subtotal as partial when prices are missing.
- **Cloud hosting.** Use Apex-managed AWS when a solution needs new cloud hosting. Describe the workload and usage assumptions. Use one sourced monthly AWS estimate and show its annual cost. Do not count the same components separately. Leave unsupported costs unknown. No pricing catalog or Platform Admin Available Tools lookup is required.

### Private decision canvas

The standard npm install includes the [OpenUI browser bundle](https://github.com/thesysdev/openui/tree/main/packages/browser-bundle).
Run `node scripts/dev/check-product-intake-openui.cjs` to test the renderer without a model.
Restart the interactive host as well as the API after changing the shared chat contract.

1. Open an AI-eligible assessment or draft. OpenUI renders the saved decision directly. Show progress while the evaluation runs or the private comparison loads.
2. Describe a change in Ask Apex. Before a draft exists, `render_product_canvas` updates the private solution in place. **Update canvas from chat** uses the admin's earlier decisions in the same thread. With a saved draft, **Build delivery plan** adds or revises the plan through `propose_product_edit`. Apply feedback to the plan and all affected proposal fields in one edit. This updates the draft and canvas together. Once a draft exists, reserve `render_product_canvas` for private comparisons and presentation changes.
3. Check the next action, option details and ownership period. Apex validates rates and calculates totals before OpenUI displays them.
4. Ask a follow-up about the scenario. The harness receives the current canvas without copying chat text into the proposal.
5. Select **Approve & send proposal**, **Request clarification**, or **Decline request** above the canvas. Manual draft editing remains available.
6. Approval opens a preview. Use the saved draft directly unless the admin refined the canvas or has only a completed recommendation. For these cases, prepare a requester copy on demand. Check the comparison identity and reuse calculated amounts. Do not include chat, private rates, source excerpts or internal evaluation fields.
7. The admin can edit or cancel the preview. Only **Send to requester** records the reviewed version and notifies the requester. Check both the evaluation and draft revision. Preserve the private delivery plan when sending an edited business copy. Without a private plan, save the prepared copy and its sent version in one transaction.

PostgreSQL stores preliminary refinements and private comparisons per admin, request, evaluation and draft revision. They do not expire (no TTL). Reopening the same revision restores its private comparison without a model call. A different admin, evaluation or revision cannot inherit that comparison.
Ordinary questions do not trigger a second model call. A failed render leaves the saved review available.

Optional research sends only the terms submitted under **Comparison assumptions and public research**. Never enter confidential search terms. Enter private rates under **Hosting and operations**, not in comparison assumptions or chat.
Development tries a loopback SearXNG JSON endpoint (`http://127.0.0.1:8888/search` by default).
Other environments can use `SEARXNG_URL` for a local instance. Tavily uses the existing server credentials when local search is unavailable.
No search account is required for evaluation, chat or rendering. Treat web results as leads, not vendor quotes.

### Review and agreement

- **Discovery.** Admins can edit and download a discovery brief without sending a message, accepting a proposal or creating a project. For eligible requests, an admin can choose an existing project and open an editable interview there. Only the reviewed title and brief go to the composer. Do not attach files, quotes or the full assessment. The interview still requires the normal permissions and explicit start. Regulated requests use manual discovery only.
- **Clarification.** Open an editable question above the review. The admin chooses when to send. Offer to evaluate a new reply with the current file approval. Keep the full history in review tools.
- **AGR-01 — Review and edit.** A Platform Admin can inspect the intake, files, evaluation, and draft. They can edit manually or ask AI to propose changes. An Ask Apex edit applies to the working draft at once and records a suggestion row for audit. The admin can undo it once. Check the draft revision before applying so a stale suggestion cannot overwrite newer edits. A failed apply leaves the suggestion ready for manual apply or discard. The requester cannot see internal drafts, AI edit exchanges, or internal notes.
  - Keep draft history separate from sent versions and private comparisons. Show changed sections since the previous revision. An admin can restore a listed revision and its pricing inputs as a new working revision. Check the current revision first. Preserve intervening edits in history. Restoring does not send anything or change earlier decisions.
  - Show preliminary assessments and drafts in the same workspace. Place **Ask Apex** on the left and the decision document on the right. When a business decision blocks a recommendation, ask for clarification or refine the private recommendation before approval. Do not send the assessment itself.
  - Use the shared Chat Harness for **Ask Apex**. Scope the private thread to the Platform Admin, request and evaluation. Do not select a project. Load the current draft, intake, feedback, clarifications, allowed assessment and approved references on each turn. Use the intake file review for requester attachments, not a second upload path. Admin screenshots are the one exception (SHOT-01).
  - Questions do not contact the requester. For edits, the harness applies the change to the saved revision and shows the result in the decision canvas. Nothing reaches the requester until the admin sends a version. Support a single undo as a new revision. Preview the exact requester copy without private chat, references or admin tools.
- **SHOT-01 — Screenshots in Ask Apex.** A Platform Admin can paste a screenshot into Ask Apex on any request that has left Draft. Accept PNG and JPEG only, up to 10 MiB each and five per request. The server checks each file's leading bytes. Apex sends only the image and a fixed instruction to the evaluation Bedrock model, then stores a short text description. The admin's upload is the approval to read that image. Save the file and its description together. A failed read stores nothing and shows a retry message. Regulated requests refuse screenshots. Ask Apex receives the descriptions as context on each turn. Screenshots are not part of the intake attachment list, the submission snapshot, the evaluation input, the saved draft, or any sent version. The requester cannot see screenshots, descriptions, or the chat.
- **AGR-02 — Send a version.** A Platform Admin explicitly sends a proposal. The version is immutable and records who sent it and when. Sending means the admin endorses that version for requester review. The requester sees the version and receives an in-app notification that opens it. Before acceptance, an admin can instead send a decline with a reason. Decline closes the request and never enables provisioning.
  - Preview and send the same business-friendly snapshot. Show the agreed scope, milestones, duration ranges, dependencies, acceptance checks and reviewed cost estimates or missing inputs. Omit internal architecture, coverage, task hours, resource details, rates and private comparisons. Later edits to the plan or rates never change a sent snapshot.
- **AGR-03 — Respond to the current version.** Only the requester can accept, ask for changes with a comment, or confirm a decline with an optional comment. A decline closes the request. A change request prevents acceptance until an admin sends a revision. Notify Platform Admins of each decision. Record the requester, time and exact version. Acceptance confirms the plan and estimates, not funding. A duplicate acceptance for the same version returns the recorded outcome without another decision.
- **AGR-04 — Supersede without rewriting history.** A newer sent version replaces the active version and requires fresh acceptance, even if a prior version was accepted. Preserve prior sent versions and decisions. Reject acceptance or provisioning for a stale version with a conflict and prompt the user to reload. If provisioning has already started, do not allow the admin to supersede its accepted version in V1. Enforce these checks on the server when actions race.

### ADO provisioning

- **ADO-01 — Check eligibility.** The proposal records whether it calls for a new project or no new project, with a reason. The platform shows **Create Azure DevOps project** only to a Platform Admin for the current accepted version that calls for a new project. An existing-project, buy, rent, or reuse decision does not enable the action unless the accepted plan explicitly calls for a separate new project. A declined or still-unaccepted request never enables it. The server checks the same conditions before making an ADO call. AI and acceptance do not call ADO.
- **ADO-02 — Confirm project and members.** The admin sees the configured ADO organization, project name, private visibility, and membership list before confirming. The list includes the requester and Platform Admins from the current Apex environment, deduplicated by resolved ADO identity. Use the organization's configured project membership role. Do not give ADO admin rights solely because someone is an Apex Platform Admin. If an identity cannot be resolved, name the unresolved entry for the admin and do not silently omit it or invite external users. A matching project name alone is not permission to add users to an existing project.
- **ADO-03 — Create once and finish membership.** Persist the operation and pin it to the accepted version and confirmed member list. Repeated or concurrent confirmations start one logical operation. Track creation until ADO confirms the project ID. Track required membership separately. After partial membership failure, retry missing memberships against the recorded project; do not create another project. If the creation outcome is unknown, reconcile it using an operation or project identity before retrying. Do not retry creation when identity remains uncertain. Show the admin the error and which step needs attention. Report success only when every required membership is confirmed, then show the ADO link to the requester and Platform Admins.

### Access and records

- **REC-01 — Enforce access on the server.** Check authorization for lists, direct detail reads, downloads, review actions, decisions and provisioning. Unauthenticated requests receive `401`. An authenticated caller without an admin role receives `403` for admin-only operations. Non-owners cannot use requester detail and file endpoints to confirm that another request exists. Unauthorized actions make no writes and issue no AI or ADO calls.
- **REC-02 — Retain history.** Persist the intake, attachment metadata, evaluation outcomes, sent versions, decisions and provisioning results. Record the actor and time for material state changes. Restarting the app or using a second instance does not change request state or duplicate an operation. Do not include file content, secrets or internal notes in notifications or logs. Never copy request files or proposal content to ADO in this version.

### Status contract

Keep evaluation and provisioning progress separate from the request decision. The labels can change without changing the state rules.

- **Request:** Draft → Submitted → Awaiting requester review → Accepted. From review, the requester can instead request changes; when the admin sends a revision, the request returns to review. A sent decline closes the request. An accepted version can return to review through a new send only before provisioning starts.
- **Evaluation:** With files, show Awaiting AI review before the first run. Each run goes from Pending → Running → Draft ready, Clarification needed, or Failed. Retrying creates a new run tied to the same request. Clarification and failure do not make a draft visible to the requester.
- **Provisioning:** Not started → Creating project → Adding members → Complete. Track retryable failure and unknown creation outcome separately. Preserve the ADO link internally once verified; membership errors do not erase it or change proposal acceptance.

## Coding handoff

### Stack and repository layout

- React and TypeScript in `src/client/`; Express and TypeScript in `src/server/`; shared contracts in `src/shared/types/`.
- PostgreSQL and Drizzle for workflow state. Put SQL migrations in `migrations/` and keep `src/server/db/schema.ts` in sync. Use existing private, durable storage for file bytes. Do not rely on an app instance's local disk.
- Follow `src/server/routes/platformAdmin.ts` for the Platform Admin check and the repository's server-side session identity helpers.
- Run unattended evaluations in the App Service background process with Claude Haiku 4.5 on Amazon Bedrock. PostgreSQL holds queued jobs. Submission does not require an admin chat or an existing proposal. The model receives intake answers, clarification history, the shared skill rules and approved file text.
- Screenshots (SHOT-01) use the `product_request_screenshots` table and the `screenshotService.ts` service. The Bedrock call uses `invokeBedrockText` with an `images` option. Admin routes live under `/api/product-requests/admin/:id/screenshots`. Descriptions reach Ask Apex through `groundProposal` only.
- Ask Apex uses the shared Chat Harness and the intake skill's decision and evidence criteria. `propose_product_edit` supplies only changed fields and a reviewer summary. Apex validates the changes against the current draft, stores a ready suggestion, and applies it to the working draft without another model call. The model decides when to call it from the admin's intent, not from fixed keywords. A new evaluation invalidates unreviewed suggestions. The instruction-only API still queues a Bedrock job for older clients.
- Opening a canvas, changing rates or previewing a saved draft makes no model call. **Build delivery plan** uses the existing Ask Apex turn. Private scenario planning, public research and preparing a requester copy from a private scenario use separate Bedrock calls. Only the admin's public search terms go to the search service.
- Request the assessment, canvas layout and requester proposal together in one structured Bedrock response. Validate each part locally. If the requester must clarify a requirement, the proposal is null.
- If the proposal fails validation, retain the valid assessment and citations. An admin can retry just the proposal against the latest unchanged request, clarification history and file approval. Do not resend the original files or citations.
- Keep queued jobs across restarts. Mark interrupted jobs failed after their timeout so an admin can retry. An admin can replace an open legacy evaluation with a Bedrock evaluation. V2 only handles prior jobs.
- Isolate ADO project and membership calls behind a server-side adapter. The current work-item export is not proof of organization-level create or membership permissions.

### Code style and data contract

Use explicit commands and typed outcomes. Keep transition logic testable without a browser or an external service. Treat actor identity as server context, not as a request-body field. For example, the acceptance command needs the version the requester saw:

```ts
type AcceptProductProposalCommand = {
  requestId: string;
  proposalVersionId: string;
};
```

In one database transaction, compare that version with the active version and record the decision. Use the same transaction or equivalent database constraints to serialize version changes with the provisioning claim. Do not hold a database transaction open across a call to ADO.

### Test strategy

Write the failing tests first. Cover transition branches in Jest rather than multiplying browser tests. Include requirement IDs in test names or file headers.

**Jest unit and route tests** — proposed file names contain `productIntake`.

- **UT-01** (`INT-01`–`INT-04`, `REC-01`): Check questionnaire validation, file type and limit boundaries, mixed valid and invalid uploads, ownership, direct downloads, unauthenticated access, and ordinary project-admin denial. Verify that rejected actions make no external calls.
- **UT-02** (`EVAL-01`–`EVAL-04`): Feed the evaluator fixed fixtures for build, clarification, and decline. Verify context and omission labels, restricted data handling, estimate ranges, missing estimates, and late result handling. Stub the AI response; do not test model prose.
- **UT-03** (`AGR-01`–`AGR-04`): Exercise the transition table. Include accepting a stale or unsent version, duplicate acceptance, a missing change comment, replacing an accepted version before provisioning, and rejecting a stale AI edit.
- **UT-04** (`ADO-01`–`ADO-03`): Test eligibility for each project decision and actor. Verify private project creation, identity deduplication, unresolved identities, unrelated project-name collisions, and success with the exact member list. Stub failure after creation; retry and assert one project create call and no repeat of confirmed memberships. Test an unknown creation result that cannot be reconciled.
- **IT-01** (`INT-04`, `AGR-04`, `ADO-03`, `REC-02`): Use isolated PostgreSQL to prove duplicate-submit constraints, immutable sent versions, persistence after service reinitialization, and racing send, accept and provision commands. The losing command must not emit an external side effect.

**Playwright** — proposed `tests/e2e/specs/request-a-product.spec.ts`.

- **UT-05** (`SHOT-01`): Check type and magic-byte rules, the size and count limits, regulated refusal, nothing stored after a failed read, and that descriptions reach only the Ask Apex context.
- **E2E-01** (`INT-01`–`INT-04`, `EVAL-01`–`EVAL-03`, `AGR-01`–`AGR-03`, `ADO-01`–`ADO-03`): With separate requester and Platform Admin sessions, submit a short intake with a PDF. Verify that the queue waits for approval. Approve the file and check a finding that requires a PDF-only quote in the model input. Preview and apply an AI edit, send the proposal, accept it as the requester, then create the eligible project as the admin. Verify the requester sees the final link and cannot itself initiate provisioning.
  - For a live model check, use synthetic data only. Verify PDF-only requirements, citations, estimates, risks and the edit preview. Check that the model does not ask for facts already in the PDF.
- **E2E-02** (`AGR-01`–`AGR-04`, `ADO-01`, `REC-01`): The requester asks for changes. The admin sends a new version while an old review tab stays open. The old tab cannot accept; the current version can. Use a no-new-project outcome and verify the create action is absent. A third signed-in user cannot open the request or download its file.
- **E2E-03** (`EVAL-04`, `ADO-03`): Use deterministic failure fixtures. Show that a failed evaluation leaves the request available for retry or manual review. For an accepted new-project proposal, simulate a created project with one failed membership. Verify the UI shows partial progress, offers a retry, and shows success only after membership completes.

Use the [local E2E harness](../tests/e2e/README.md), separate browser contexts, synthetic users with an E2E-only Platform Admin grant, and temporary files. Use the real Apex API and isolated PostgreSQL for intake, authorization, proposal versioning and decisions. Stub AI and ADO at the service boundary or seed deterministic run outcomes when the local E2E harness disables background workers. Do not mock the decision rules in browser tests. Do not use live AI, ADO, Teams, or deployed environments for these tests.

### Commands

Run from the repository root. The focused feature paths apply after the coding agent adds the tests. Use a local test database for integration and E2E. Leave `E2E_BASE_URL` unset for this suite.

```powershell
npm run dev
npm test -- --runInBand productIntake
npm run test:integration -- productIntake
npm run test:e2e -- --project=chromium tests/e2e/specs/request-a-product.spec.ts
npm run lint:check
npm run build
```

### Boundaries

- **Always:** Keep checks in the API, use deterministic test fixtures, and preserve the original submission and agreement history. Add tests for rejection and retry, not only success.
- **Ask first:** Follow repository scope rules for protected config or infrastructure changes. Verify the ADO organization, process template, service identity and required permissions, membership role, and model data eligibility before enabling the live workflow.
- **Never:** Use live credentials in tests, grant ADO organization access implicitly, let AI publish a proposal or create a project, or treat acceptance as a funding decision.

## Out of scope

- Formal funding approval, procurement, chargeback, or authorization to begin implementation.
- Full Apex Discovery interviews, external research agents, ROI tracking, and portfolio ranking.
- Multiple requester approvers, edit access for department peers, external submissions, OCR, and AI analysis of human-review-only file types. The only exception is the admin screenshot description in SHOT-01, which is a vision description, not OCR.
- Requester screenshots, screenshot deletion, and screenshots in evaluations, drafts, or sent versions.
- Automatic ADO project creation, ADO backlog or repository setup, organization-level user invitations, and automatic Apex project registration.

## Review items

- The file formats and limits in `INT-03` are V1 defaults. Confirm them against expected department files and the existing upload constraints.
- Confirm which estimate sources admins can use. Until those exist, require a stated basis or show “Not yet estimated.”
- Confirm the ADO and AI rollout settings in **Boundaries**. They do not block implementing or testing the workflow with deterministic fixtures.
