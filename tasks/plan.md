# Implementation Plan: Request a Product (V1)

Source spec: `design-docs/request-a-product.md`

## Overview

Build a Request a Product workflow in Apex. A requester submits a questionnaire and files. Apex evaluates the request with the existing Product Intake Evaluation skill, drafts a proposal, and a Platform Admin reviews and sends it. The requester accepts or asks for changes. For an accepted proposal that needs a new project, a Platform Admin creates a private Azure DevOps (ADO) project and adds members. Acceptance does not approve funding.

## Architecture Decisions

- **Vertical slices.** Each phase delivers one working path: intake, evaluation, agreement, provisioning. Each slice ships its schema, service, route, UI, and tests together.
- **Pure transition logic first.** Status and version rules live in a pure module with no database or network calls. Jest tests cover the transition table (UT-03) before routes use it.
- **Server-side authority.** Actor identity comes from the server session. Platform Admin checks reuse the pattern in `src/server/routes/platformAdmin.ts`. Request-body actor fields are ignored.
- **Versioned proposals.** Each sent version is immutable. Acceptance names a `proposalVersionId`. The server compares it with the active version inside a transaction (AGR-03, AGR-04).
- **Provisioning is an operation record.** The ADO create and membership steps store progress in a row. Retries resume the recorded project ID. No database transaction stays open during an ADO call.
- **ADO behind an adapter.** Project creation and membership calls live in a new server-side adapter. The existing `azureDevOps.ts` work-item client is not reused for organization-level calls.
- **Evaluation via existing skill.** The evaluation uses the existing `product-intake-evaluation` skill contract. The proposal artifact extends its output without changing the verdict enums.
- **Stubs at the service boundary.** Jest and Playwright stub the AI and ADO adapters. No live credentials or deployed environments are used.
- **Scope discipline.** No changes to `package.json`, `vite.config.ts`, `src/server/index.ts`, auth routes, or CI files without explicit approval (see `.cursor/rules/scope-discipline.mdc`).

## Task List

See `tasks/todo.md` for the ordered task list with acceptance criteria and verification steps.

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| ADO organization-level project creation and membership permissions are unknown | High | Build the adapter with mocks first. Verify the service identity and permissions before enabling live use (Task 14 gate). |
| E2E mode suppresses the product evaluation scheduler | Medium | Use a deterministic seeded result in E2E. Verify the queue and model invocation separately with a scratch database and a mocked provider. |
| Model data-handling rules may block file text from reaching the AI | Medium | Implement the omission path in Task 8. Show manual review when AI processing is not allowed. |
| Concurrent send, accept, and provision requests race | High | Use a database transaction with a version check and a unique constraint on the provisioning operation (Task 12, Task 15). Add IT-01 race tests. |
| File storage on app instances loses data in cloud | High | Use the existing private durable storage path. Do not write to local disk (see `.cursor/rules/pre-deployment-cloud.mdc`). |
| Table width or migration drift | Medium | Run `schemaTableWidth.test.ts` after Task 1. Keep `schema.ts` in sync with each migration. |
| Codemap drift | Low | Update `.cursor/CODEMAP.md` when adding `src/` folders or moving paths (Task 18). |

## Open Questions

1. **Evaluation execution path.**
   - **Decided:** Use Claude Haiku 4.5 on Amazon Bedrock for evaluations and AI edit suggestions. Use the evaluation and suggestion rows as job queues. Neither task needs repository access. Keep V2 only to collect prior results.
2. **ADO target.** Which Azure DevOps organization, process template, and service identity should create projects? Who holds the required organization permissions?
   - **Decided:** The organization in `ADO_ORG`, with a separate `ADO_PROVISIONING_PAT`. Provisioning stays off unless `ADO_PROVISIONING_ENABLED=true` and `ADO_PROVISIONING_PROCESS_TEMPLATE_ID` are set. Members join `ADO_PROVISIONING_MEMBER_GROUP` (default Contributors). Members are matched through Member Entitlements, so nobody is invited.
   - **Still needed:** A person confirms the PAT's organization permissions and the process template before anyone turns the flag on.
3. **Model data eligibility.** Which AI model settings allow customer, candidate, or internal file text? Does a Platform Admin need to confirm this per request?
   - **Decided:** Inspect files locally. Wait for a Platform Admin to approve the submitted files for evaluations and AI edits. Evaluating without attachments withdraws approval. Resolve quotes by passage ID and flag missing references for admin review. Regulated requests stay manual.
   - **Decided:** Requests marked `regulated` are never sent to the AI. The run ends with error category `ai-not-allowed`, and the admin reviews by hand.
4. **File storage container.** Should files use the existing `apexWorkItemAttachments` storage pattern, or a new private container? Confirm before Task 4.
   - **Decided:** Files go under `resolveDataRoot()`, the same durable root as other attachments.
5. **Notifications.** Use the in-app notification service only, or also Teams? The spec assumes in-app.
   - **Decided:** In-app notifications only.
6. **Changelog.** Should Task 18 include a `public/CHANGELOG.json` entry through the `update-changelog` skill?
   - **Decided:** Yes. Version 1.45.0, with a migration that syncs `current_changelog_version`.
7. **Decline path.** The spec allows an admin to decline before acceptance. Should a declined request be reopenable in V1?
   - **Decided:** No. A declined request stays closed in V1. The requester submits a new request.

### Implementation decisions

- **Stalled provisioning.** An in-flight operation with no update for 5 minutes shows a Resume action. A Platform Admin resumes it by hand. The server does not resume operations on startup, because a resume can call ADO and needs a person to start it.
- **Open draft in the URL.** The open draft is kept in `?draft=<id>`, like `?request=<id>`. The app shell can remount the page during startup, and local state alone lost the new draft.
