# Apex codemap

Read before searching. Product overview: `context.md`. Feature → file map: `AGENTS.md`.
Kept in sync by `.cursor/rules/codemap-sync.mdc`; `npm run lint:codemap` checks that every listed path exists.

## Stack

React + Vite client, Express + TypeScript server, PostgreSQL via Drizzle, SQL migrations via node-pg-migrate,
Jest + Testing Library, Playwright E2E, Terraform on Azure.

## Top level

- `src/`: the app, see below.
- `migrations/`: node-pg-migrate SQL, `YYYYMMDDHHMMSS_<slug>.sql`.
- `tests/e2e/`: Playwright. `tests/e2e/specs/`, `tests/e2e/pages/` (page objects), `tests/e2e/support/` (auth capture), `tests/e2e/data/` (seed/reset, hand-written).
- `tests/integration/`: `*.integration.test.ts`, run with `jest.config.integration.js`. Request a Product suites: `tests/integration/productIntake.*.test.ts` with shared setup in `tests/integration/support/product-request-flow.ts`.
- `foundation-skills/`: packaged skills library (`foundation-skills/catalog.json`, `foundation-skills/foundation/`, `foundation-skills/adapters/`); published by `.github/workflows/publish-apex-skills.yml`. `foundation-skills/starters/react-mui-express/` = build starter templates, copied by hand.
- `foundation-skills/foundation/`: Skills an Agent task can run. The picker reads this folder; deploy copies it with the server build.
- `agent-skills/`: pinned engineering kit in `agent-skills/skills/`.
- `templates/full-stack-express/`: isolated pnpm workspace starter (own lockfile and toolchain; not part of the Apex root workspace).
- `desktop/`: isolated Windows x64 Electron shell package (own `package.json`, `tsconfig.json`, and `jest.config.js`; not part of the root workspace).
- `templates/full-stack-express/apps/api/src/persistence/`: the starter's own `app_users` table (UUID key) and store; unrelated to Apex's `app_users` in `src/server/db/schema.ts`.
- `runners/`: container workers, one Dockerfile each: `runners/ai-runs/`, `runners/ai-runs-interactive/`, `runners/repo-read-service/`. Local Dapr components: `runners/ai-runs-interactive/dapr/`.
- `infra/`: Terraform, one `.tf` per capability (`infra/main.tf`, `infra/shared-async.tf`, `infra/ai-runs-acr.tf`, `infra/ai-runs-worker.tf`, `infra/repo-read-service.tf`). Standards: `.cursor/skills/terraform-infra/SKILL.md`.
- `scripts/`: CI checks (`scripts/ci/`), E2E helpers (`scripts/e2e/`), chat harness baseline recorder/comparator (`scripts/chat-harness-baseline/`) and release check (`scripts/chat-harness-release-check.ts`), chat harness k6 smoke (`scripts/load-tests/chat-harness-smoke.k6.js`), local Redis, interactive host, and orchestrator (`scripts/dev/ensure-local-redis.mjs`, `scripts/dev/ensure-local-dapr.mjs`, `scripts/dev/run-interactive-host.mjs`, `scripts/dev/run-ai-orchestrator.mjs`), changelog, dev→prod migration. Cloud-agent scorecard: `scripts/export-cloud-agent-eval-cases.ts`, `scripts/cloud-agent-report.mjs` (`npm run cloud-agent:report`).
- `evals/`: local promptfoo scorecards. Cloud-agent outcomes: `evals/cloud-agent/promptfooconfig.yaml`.
- `design-docs/`: feature design docs. `docs/`: setup and ops (auth, Azure cost, release, security).
- `public/`: static assets; `public/CHANGELOG.json` is the release record.
- `pr-description.md`: pull request description skeleton. My Work fills the Work items line; the cursor pool worker copies it for the agent.
- `teams-app/`: Teams manifests (`teams-app/dev/`, `teams-app/prod/`). `.ai-pilot/`: kickoff transcripts and generated PRD output.
- `.github/workflows/`: `.github/workflows/pr-tests.yml`, `.github/workflows/deploy.yml`, `.github/workflows/deploy-dev-quick.yml`, `.github/workflows/e2e-nightly.yml`, `.github/workflows/e2e-triage.yml`. Terraform plan/apply step shared by the deploy workflows: `.github/actions/terraform/action.yml` (gated by `scripts/ci/has-terraform-changes.sh`).
- Config: `vite.config.ts`, `server.js`, `tsconfig.{client,server,e2e,node,jest.client,jest.server}.json`, `jest.config.js`,
  `jest.config.integration.js`, `playwright.config.ts`. Ask before editing (scope-discipline rule).

## src/server (Express)

- `src/server/index.ts`: entry point, mounts routes. Ask before editing.
- `src/server/routes/`: one router per area, e.g. `src/server/routes/builds.ts`, `src/server/routes/chatHarness.ts`, `src/server/routes/featureRequests.ts`, `src/server/routes/interviews.ts`,
  `src/server/routes/notifications.ts`, `src/server/routes/platformAdmin.ts`, `src/server/routes/productRequests.ts`, `src/server/routes/walkthroughs.ts`.
  `src/server/routes/auth.ts` needs permission to edit.
- `src/server/services/productRequest/`: Request a Product rules (`intakeService.ts` = requester draft, submit, and attachment logic, `transitions.ts` = status and version rules, `fileRules.ts` = attachment limits and type checks, `fileStorage.ts` = private file storage, `fileReview.ts` = local file readiness, `evaluationRuns.ts` + `evaluationAdapter.ts` = queued Bedrock evaluations, citation checks and AI edits, `reviewService.ts` = admin draft, send, and decline, `agreementService.ts` = accept, request changes, and clarification replies, `provisioningService.ts` + `adoOrgAdapter.ts` = Azure DevOps project creation, `notifications.ts` = in-app notifications). Routes: `src/server/routes/productRequests.ts` (requester), `src/server/routes/productRequestsAdmin.ts` (Platform Admin), `src/server/routes/e2eProductRequests.ts` (E2E_MODE only). Evaluation skill: `.cursor/skills/product-intake-evaluation/SKILL.md`.
- `src/server/services/`: business logic, `<area>Service.ts`. `src/server/services/cursorSdkAdapter/` = single Cursor SDK adapter for the V2 hosts. `src/server/services/chatHarness/` = Chat Harness area profiles (`src/server/services/chatHarness/areaProfiles.ts`, `src/server/services/chatHarness/areaProfileResolver.ts`, `src/server/services/chatHarness/areaHooks.ts`, `src/server/services/chatHarness/inferHarnessArea.ts`), commands (`src/server/services/chatHarness/chatHarnessCommandHandler.ts`, `src/server/services/chatHarness/chatHarnessCommandRepository.ts`, `src/server/services/chatHarness/chatHarnessStateFrame.ts`, `src/server/services/chatHarness/chatHarnessMaintenanceScheduler.ts`), custom tools (`src/server/services/chatHarness/customToolRegistry.ts`, `src/server/services/chatHarness/toolGrantResolver.ts`), summary store (`src/server/services/chatHarness/chatHarnessSummaryStore.ts`), recreation (`src/server/services/chatHarness/chatHarnessRecreation.ts`), and control bus (`src/server/services/chatHarness/chatHarnessControlBus.ts`, `src/server/services/interactiveControlBus.ts`). `src/server/services/interactiveActorHost/` = interactive V2 actor host (`src/server/services/interactiveActorHost/agentStoreSync.ts`, `src/server/services/interactiveActorHost/harnessCustomTools.ts`). `src/server/services/observabilityPoDigestService.ts` = Product Owner observability digest telemetry rollup and 6 AM / 6 PM scheduler (`.cursor/skills/observability-po-digest/SKILL.md`); `src/server/services/observabilityPoDigestRuns.ts` = its AI synthesis as an `observability-po-digest` run on the V2 document worker. `src/server/services/brainstorm/` = Brainstorm source clones, citations, and cleanup. `src/server/services/brainstormArtifactVersionStore.ts` = Brainstorm artifact versions; `src/server/services/brainstormHandoffEngine.ts` = Brainstorm next actions and handoffs; `src/server/services/brainstormRepositoryCatalog.ts` = Brainstorm repositories an administrator clones. `src/server/services/buildPreflight/` = build preflight checks (`runPreflight`). `src/server/services/buildOrchestrator/` = start, queue admission, the build Playbook seam, and the task dispatcher with its completion sweep (`dispatchNext`, `reconcileBuildRuns`; timer in `src/server/services/buildReconciliationScheduler.ts`). `src/server/services/buildPlanning/` = plan validator, planner prompt, and the planning repair loop (`validateBuildPlan`, `startPlanning`). `.cursor/skills/build-planner/SKILL.md` is the planner skill.
- `src/server/db/drizzle.ts`, `src/server/db/schema.ts` (large; search it, don't read it whole).
- `src/server/middleware/`: `src/server/middleware/auth.ts`, `src/server/middleware/rbac.ts`, `src/server/middleware/publicApiKeyAuth.ts`,
  `src/server/middleware/aiRunnerAuth.ts`, observability capture.
- `src/server/mcp/`: MCP servers Apex exposes: `src/server/mcp/ado/`, `src/server/mcp/github/`, `src/server/mcp/maxview/`,
  `src/server/mcp/calendarAssistant/`, `src/server/mcp/mcpServers/`, `src/server/mcp/board/`.
- `src/server/utils/` (`src/server/utils/dataDir.ts` = persistent data root), `src/server/skills/`, `src/server/assets/`, `src/server/types/`.
- `src/server/playbookTemplates/`: shipped Playbook templates (`src/server/playbookTemplates/catalog.json`, `src/server/playbookTemplates/interview.json`, `src/server/playbookTemplates/design-doc-validation.json`, `src/server/playbookTemplates/build-from-prompt.json`).
- `src/server/fixtures/`: server-only test fixtures (`src/server/fixtures/chatHarness/recordedStreams.ts`).
- `src/server/__tests__/`: all server unit tests, one flat folder.

## src/client (React)

- `src/client/App.tsx`: routes and views. Large; search for the route instead of reading it whole.
- `src/client/components/`: flat, `Foo.tsx` + `Foo.module.css`; tests in `src/client/components/__tests__/`.
  Subfolders: `src/client/components/agentChat/`, `src/client/components/icons/`, `src/client/components/RequestAProduct/` (Request a Product requester page, status view, admin queue, review page, and project dialog; routes in `src/client/components/RequestAProduct/RequestAProductRoutes.tsx`).
- `src/client/hooks/`: TanStack Query hooks `useXxx.ts`; tests in `src/client/hooks/__tests__/`.
- `src/client/chatHarness/`: Shared client chat harness runtime (`src/client/chatHarness/index.ts`, `connection.ts`, `store.ts`, `reducers/`, `telemetry.ts`, `types.ts`); tests in `src/client/chatHarness/__tests__/`.
- `src/client/utils/`, `src/client/contexts/` (NotificationContext), `src/client/config/` (env, models, release),
  `src/client/observability/`, `src/client/services/`.

## src/shared

- `src/shared/types/productRequest.ts` = Request a Product status and questionnaire contract; `src/shared/utils/productRequestValidation.ts` = questionnaire validation; `src/shared/types/productRequestProposal.ts` + `src/shared/utils/productRequestProposal.ts` = proposal shape and send rules; `src/shared/types/productRequestEvaluation.ts` = evaluation result contract; `src/shared/utils/adoProjectName.ts` = Azure DevOps project name rules.
- `src/shared/types/`: types shared by client and server (`src/shared/types/menuSettings.ts` = nav items and visibility, `src/shared/types/build.ts` = build contract, `src/shared/types/buildPreflight.ts` = Build profile and preflight contract, `src/shared/types/brainstorm.ts` = Brainstorm session contract, `src/shared/types/brainstormSources.ts` = Brainstorm source and citation contract, `src/shared/types/brainstormArtifact.ts` = Brainstorm artifact, version and handoff contract, `src/shared/types/chatHarness.ts` = Chat Harness area ids, frames, and guards). `src/shared/buildPlanSchema.ts` is the build-plan shape check; `src/shared/buildProfileSchema.ts` validates the Build profile.
- `src/shared/fixtures/`: shared test fixtures (`src/shared/fixtures/buildPlanFixtures.ts`, `src/shared/fixtures/preflightRefusalFixture.ts`).
- `src/shared/walkthroughRoutes.ts`, `src/shared/walkthroughAnchors.ts`, `src/shared/skillPaths.ts`, `src/shared/utils/`,
  `src/shared/constants/`, `src/shared/config/`.

## Examples to copy

Feature Requests is a complete slice through every layer:

- Route: `src/server/routes/featureRequests.ts`
- Service: `src/server/services/featureRequestService.ts`
- Server tests: `src/server/__tests__/featureRequestService.test.ts`, `src/server/__tests__/featureRequestRoutes.test.ts`
- Hook: `src/client/hooks/useFeatureRequests.ts` + `src/client/hooks/__tests__/useFeatureRequests.test.ts`
- Component: `src/client/components/FeatureRequestModal.tsx` + `src/client/components/FeatureRequestModal.module.css`
  - `src/client/components/__tests__/FeatureRequestModal.test.tsx`
- Pure util: `src/client/utils/featureRequestRank.ts` + `src/client/utils/__tests__/featureRequestRank.test.ts`
- Migration: newest file in `migrations/`; create with `npm run migrate:create -- <slug>`
- Integration test: `tests/integration/notifications.integration.test.ts`
- E2E: `tests/e2e/specs/access-control.spec.ts` + a page object in `tests/e2e/pages/`
- Rules: `.cursor/rules/react-coding-standards.mdc`, `.cursor/rules/ui-design-standards.mdc`, `.cursor/rules/postgresql-db.mdc`,
  `.cursor/rules/rbac-governance.mdc`, `.cursor/rules/feature-flags.mdc`, `.cursor/rules/agent-chat-surfaces.mdc`, `.cursor/rules/chat-harness.mdc`

## Commands (quietest form)

- One unit test: `npx jest src/server/__tests__/featureRequestService.test.ts --silent`
- One folder: `npx jest src/client/hooks --silent`
- One integration test (needs a database): `npx jest --config jest.config.integration.js tests/integration/<file> --silent`
- Typecheck: `npx tsc -p tsconfig.server.json --noEmit` and `npx tsc -p tsconfig.client.json --noEmit`
- Lint changed files: `ESLINT_USE_FLAT_CONFIG=false npx eslint <files> --ext .ts,.tsx`
- Format check: `npx prettier --check <files>`
- Codemap paths: `npm run lint:codemap`
- One E2E spec: `npx playwright test tests/e2e/specs/<file> --reporter=line`
- Local migrations: `npm run migrate:local:up`

## Cross-repo touchpoints

- MaxView: `src/server/mcp/maxview/`, `src/server/services/maxviewAuthService.ts`
- Azure DevOps: `src/server/services/azureDevOps.ts`, `src/server/mcp/ado/`
- GitHub: `src/server/mcp/github/`
- Which repo's skills a project uses: `src/server/services/projectSettingsService.ts`
- Runner ↔ server contracts: `src/server/routes/aiRunsInternal.ts`, `src/server/middleware/aiRunnerAuth.ts`

## Don't read

`node_modules/`, `dist/`, root `data/`, `package-lock.json`, `playwright-report/`, `test-results/`, `teams-app*.zip`.
