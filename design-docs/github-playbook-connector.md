---
name: GitHub Playbook Connector and Default-On Connector Writes
overview: Add a full-featured GitHub integration to Playbook connectors reusing the existing connector catalog, step adapter, UI inspector, and approval-gate guard, while retiring per-operation connector write checkboxes in the Skill Library so connector writes are enabled by default behind approval gates.
status: implemented
scope:
  - Add `github` to `PLAYBOOK_CONNECTOR_IDS` and `PLAYBOOK_CONNECTORS`
  - Implement server-side GitHub REST handlers (`githubConnectorOperations.ts`) scoped to the project's allowed GitHub owners
  - Retire per-operation `ConnectorWriteAllowList` gating so connector writes work out of the box behind an upstream approval gate
out_of_scope:
  - Inbound GitHub webhooks / Playbook trigger subscriptions (separate trigger work)
  - Per-user GitHub OAuth tokens (uses the server's GitHub token, matching `skillCatalogGitHub` and `adoConnectorOperations`)
  - GraphQL endpoint support (REST covers the target workflows plus `rest-get` / `rest-write`)
---

# GitHub Playbook Connector

## Summary

Playbooks already ship a single `connector` step type backed by a shared catalog (`src/shared/types/playbookConnectors.ts`) and a server handler table (`src/server/services/playbookConnectorHandlers.ts`). Azure DevOps is the first live integration on that foundation.

This change does two things:

1. **Adds `github` to Playbook connectors** with a practical set of read and write operations covering repositories, branches and tags, file reads, ref comparisons, pull requests, issues, comments, GitHub Actions workflow runs and dispatches, releases, and org-scoped REST escape hatches (`rest-get`, `rest-write`).
2. **Makes connector writes enabled by default** by removing the per-operation Skill Library checkbox allow-list (`ConnectorWriteAllowList` / `playbookConnectorWriteAllowListService.ts`). Every write operation still requires an upstream `approval-gate` on all graph paths, Playbook RBAC (`playbooks:author`, `playbooks:run`), project access, and server-enforced host/owner scoping.

## What Reuses Existing Code Without Changes

Because the connector step was built around a declarative catalog, adding GitHub requires **no changes** to the Playbook engine, graph schema, canvas, step inspector, binding resolver, or approval-gate guard:

| Existing module | What we get for free |
| --- | --- |
| `src/client/components/PlaybookStepFields.tsx` (`ConnectorFields`) | Renders `GitHub` in the Integration picker, lists every GitHub action, displays required markers and field hints, wires `${steps.<id>....}` / `${input....}` token insertion via `PlaybookBindingText`, and shows the approval-gate notice on `write` actions. |
| `src/client/components/PlaybookCanvas.tsx` & `playbookStepCatalog.ts` | Renders `GitHub · <Action>` on the connector node automatically via `connectorSummary()`. |
| `src/server/services/playbookSteps/registry.ts` | `CONNECTOR_INPUT_SCHEMA` validates `integration` against `z.enum(PLAYBOOK_CONNECTOR_IDS)`. Adding `'github'` enables publish-time and runtime Zod validation. |
| `src/server/services/playbookSteps/connectorAdapter.ts` | Validates required fields, calls `playbookConnectorHandler('github', operation)`, caps output at `PLAYBOOK_CONNECTOR_RESULT_LIMIT` (100,000 chars), and writes `${steps.<id>.result}`. |
| `src/server/services/playbookGuardService.ts` | `connectorConfigWrites()` inspects `operation.access === 'write'`. Every GitHub write step is classified as `leaves-apex` and refused at publish time and runtime unless every path into it crosses an `approval-gate`. Read steps need no gate. |
| `src/client/components/PlaybookGateReviewPanel.tsx` | Pooled approval gates render the resolved input fields of the gated connector step so reviewers see the exact repo, branch, title, or payload before approving. |
| `src/server/__tests__/playbookAdoConnector.test.ts` | The catalog-handler consistency test verifies that every non-`recordsOnly` operation in `PLAYBOOK_CONNECTORS` has a matching handler in `playbookConnectorHandlers.ts`. |

We also align credential lookup with `src/server/services/skillCatalogGitHub.ts`, `src/server/services/repoCacheService.ts`, and `src/server/services/brainstorm/cloneCredentials.ts`, which already read `GITHUB_TOKEN || GITHUB_PAT || GH_SKILL_TOKEN` and `GITHUB_ORG`.

## Architecture

```mermaid
flowchart LR
  Author[Playbook Author] --> Inspector[ConnectorFields UI]
  Inspector --> Catalog[PLAYBOOK_CONNECTORS]
  Publish[Publish / Run Guard] --> GateCheck[connectorConfigWrites -> Approval Gate Check]
  Adapter[executeConnectorStep] --> HandlerTable[playbookConnectorHandlers]
  HandlerTable -->|azure-devops| AdoOps[adoConnectorOperations]
  HandlerTable -->|github| GhOps[githubConnectorOperations]
  GhOps --> ScopeCheck[Allowed Owner & URL Guard]
  ScopeCheck --> GhApi[https://api.github.com]
```

## Simplifying Connector Permissions (Writes On by Default)

### Current behavior

Today, a `write` operation on a connector faces two separate checks:

1. **Graph approval gate (`playbookGuardService.ts`)**: Every path reaching a `write` connector step must pass through an `approval-gate`.
2. **Per-operation Skill Library allow-list (`playbookConnectorWriteAllowListService.ts`)**: A Super Admin must open each project's Skill Library page and tick individual checkboxes (`azure-devops/create-work-item`, `azure-devops/post-comment`, etc.) before a playbook can publish or run that write.

With GitHub adding 7 write operations on top of Azure DevOps's 5, that checkbox list grows to 12+ toggles per project even though an approval gate already pauses every run for a human decision before any external write executes.

### Target behavior

Remove the per-operation Skill Library allow-list so all catalog connector writes are available by default in every project, governed by the same safety controls as `apex-action` and `cloud-agent`:

- **Keep `access: 'read' | 'write'` on every operation** in `PLAYBOOK_CONNECTORS`. That field drives `connectorConfigWrites()`, which enforces the upstream `approval-gate` at publish time (`findUngatedLeavesApexSteps`) and before step execution (`assertStepGateSatisfied`), and drives the UI hint in `ConnectorFields`.
- **Keep RBAC and project checks**: Publishing requires `playbooks:author` + project access; starting and running steps re-checks `playbooks:run` on the initiator via `executeStep`.
- **Remove Skill Library allow-list UI and checks**:
  - Remove `ConnectorWriteAllowList` from `src/client/components/ProjectSkillLibraryPage.tsx` and its hooks (`useProjectConnectorWrites`, `useSetProjectConnectorWrites`) from `src/client/hooks/useProjectSkillLibrary.ts`.
  - Remove `assertConnectorWritesAllowedForGraph` from `src/server/services/playbookDefinitionService.ts`.
  - Remove `assertConnectorWriteAllowed` from `src/server/services/playbookSteps/connectorAdapter.ts`.
  - Remove `GET /api/playbooks/connector-writes` and `PUT /api/playbooks/connector-writes` from `src/server/routes/playbooks.ts`, delete `src/server/services/playbookConnectorWriteAllowListService.ts`, and remove `playbookConnectorWriteOptions` from `src/shared/types/playbookConnectors.ts`.
  - Drop `project_playbook_connector_writes` in a small SQL migration (`migrations/YYYYMMDDHHMMSS_drop-project-playbook-connector-writes.sql`) and remove `projectPlaybookConnectorWrites` from `src/server/db/schema.ts`.

## GitHub Authentication and Project / Owner Scoping

### Why GitHub scoping differs from Azure DevOps

In `adoConnectorOperations.ts`, every request URL is rooted at `${ADO_ORG}/${encodeURIComponent(project)}/` because Azure DevOps nests repositories, work items, and builds under an ADO project URL.

GitHub has no project path segment. REST endpoints live under `https://api.github.com/repos/{owner}/{repo}/...`, `/orgs/{org}/...`, and `/search/...`. Without an owner check, a playbook step could pass `some-other-org/repo` or `../` in a path and send the server's `GITHUB_TOKEN` to an unrelated repository on `github.com`.

### Credential resolution

`githubConnectorOperations.ts` resolves credentials from server environment variables (never exposed to step configs, step outputs, or agent prompts):

- **Token**: `process.env.GITHUB_TOKEN || process.env.GITHUB_PAT || process.env.GH_SKILL_TOKEN` (trimmed; throws `GitHubConnectorError` when unset).
- **Headers**:
  - `Authorization: Bearer <token>`
  - `Accept: application/vnd.github+json`
  - `X-GitHub-Api-Version: 2022-11-28`
  - `User-Agent: apex-playbook-connector`
- **Timeout**: `AbortSignal.timeout(30_000)` matching `adoConnectorOperations.ts` and `skillCatalogGitHub.ts`.

### Allowed GitHub owners for a run's project

For a connector call with `{ project }`, Apex resolves the set of allowed GitHub owners (case-insensitive) from:

1. `process.env.GITHUB_ORG` (when set, serves as the platform default owner).
2. Any `owner` prefix configured on that project's GitHub rows in `project_skill_settings` (`skillProvider = 'github'`, where `skillRepo` is `owner/repo`) and `brainstorm_repositories` (`https://github.com/<owner>/<repo>`).

If neither `GITHUB_ORG` nor a project GitHub repository owner is configured, the handler throws a clear precondition error (`GitHub organization is not configured for project "<project>" (set GITHUB_ORG or configure a GitHub repository in Project Settings).`).

### Repository parameter resolution (`resolveRepository`)

Every repo-scoped operation accepts `repository` as either:

- **`repo`** (for example `Apex`): paired with the project's primary GitHub owner (from the project's default GitHub `project_skill_settings` row if present, otherwise `GITHUB_ORG`).
- **`owner/repo`** (for example `ryamiller-amergis/Apex`): validated so `owner` is in the project's allowed owners set, and both `owner` and `repo` match `/^[A-Za-z0-9._-]+$/` (excluding `.` and `..`). If `owner` is outside the allowed set, throw `GitHubConnectorError` refusing cross-organization access.

### URL guard for `rest-get` and `rest-write` (`buildGitHubApiUrl`)

Mirrors `buildProjectUrl` in `adoConnectorOperations.ts`:

- Rejects blank strings, schemes (`https:...`), protocol-relative paths (`//...`), backslashes, `#`, control characters, and `..` path segments (raw or percent-encoded).
- Strips a single optional leading `/` so both `repos/org/repo/releases` and `/repos/org/repo/releases` work naturally for authors copying paths from GitHub docs.
- Resolves against `https://api.github.com/` and verifies `url.origin === 'https://api.github.com'`.
- Enforces an allow-list of path shapes tied to the project's allowed owners:
  - `repos/{owner}/{repo}` or `repos/{owner}/{repo}/...` where `{owner}` is an allowed owner (permitted for both `rest-get` and `rest-write`).
  - `orgs/{owner}` or `orgs/{owner}/...` where `{owner}` is an allowed owner (`rest-get` only, so arbitrary org-level settings cannot be mutated via `rest-write`).
  - `search/issues`, `search/code`, `search/commits`, or `search/repositories` (`rest-get` only, requiring the `q` query parameter to include `org:<allowedOwner>` or `repo:<allowedOwner>/` — or prepending `org:<defaultOwner>` when omitted — so searches stay inside the organization).

## Operation Catalog (`github`)

Operations are grouped around complete user tasks rather than micro-mutations so the Action picker stays concise while covering day-to-day GitHub workflows directly. Long-tail endpoints (PR reviews, branch protection, check runs, Dependabot/code-scanning alerts, deployments, environments, git refs) use `rest-get` and `rest-write`.

### Read operations (`access: 'read'`, no approval gate required)

| Operation ID | Label | Parameters (`*` = required) | GitHub Endpoint & Trimmed Output |
| --- | --- | --- | --- |
| `list-repositories` | List repositories | `startsWith`, `top` (default 100, max 200) | `GET /orgs/{owner}/repos` (fallback `/users/{owner}/repos`, matching `skillCatalogGitHub.ts`). Returns `[{ id, name, fullName, defaultBranch, isPrivate, archived, htmlUrl, updatedAt }]`. |
| `list-refs` | List branches or tags | `repository*`, `kind` (`branches` default, or `tags`), `startsWith` | `GET /repos/{owner}/{repo}/git/matching-refs/{heads\|tags}/{startsWith}`. Returns sorted ref names without `refs/heads/` or `refs/tags/`. |
| `get-file` | Read a file or folder | `repository*`, `path*` (`/` for repo root), `ref` (branch, tag, or SHA; default repo default branch) | `GET /repos/{owner}/{repo}/contents/{path}?ref={ref}`. Returns raw file text when `path` is a file, or JSON directory entries `[{ name, path, type, size }]` when `path` is a directory. |
| `compare-refs` | Compare two branches or tags | `repository*`, `base*`, `head*` | `GET /repos/{owner}/{repo}/compare/{base}...{head}`. Returns `{ status, aheadBy, behindBy, totalCommits, commits: [{ sha, message, author, date }], files: [{ filename, status, additions, deletions }] }` — ideal for release notes and deploy checks. |
| `list-pull-requests` | List pull requests | `repository*`, `state` (`open`, `closed`, `merged`, `all`; default `open`), `base`, `head`, `top` (default 50, max 200) | `GET /repos/{owner}/{repo}/pulls`. Supports `state=merged` directly (fetches `state=closed` and filters `merged_at !== null`) so changelog playbooks need no extra filtering step. |
| `get-pull-request` | Get a pull request | `repository*`, `pullRequestNumber*` | `GET /repos/{owner}/{repo}/pulls/{number}` plus best-effort `/reviews` and `/commits/{headSha}/check-runs`. Returns `{ number, title, state, merged, isDraft, author, headBranch, headSha, baseBranch, body, labels, reviewers, checksSummary, url }`. |
| `list-issues` | List or search issues | `repository` (optional when searching across org), `state` (`open`, `closed`, `all`; default `open`), `labels`, `query`, `top` (default 50, max 200) | Uses `GET /repos/{owner}/{repo}/issues` (filtering out PR entries where `pull_request` is present) or `GET /search/issues` with `is:issue` + `repo:`/`org:` qualifiers when `query` is provided or `repository` is omitted. |
| `get-issue` | Get an issue | `repository*`, `issueNumber*` | `GET /repos/{owner}/{repo}/issues/{number}` plus up to 50 comments from `/comments`. Returns `{ number, title, state, author, labels, assignees, body, createdAt, updatedAt, url, comments }`. |
| `list-workflow-runs` | List Actions workflow runs | `repository*`, `workflow` (file name like `pr-tests.yml` or workflow id), `branch`, `status` (`completed`, `in_progress`, `queued`, `failure`, `success`, etc.), `top` (default 25, max 100) | `GET /repos/{owner}/{repo}/actions/runs` (or `/actions/workflows/{workflow}/runs`). Returns `[{ id, name, event, status, conclusion, branch, headSha, runNumber, createdAt, updatedAt, url }]`. |
| `list-releases` | List releases | `repository*`, `top` (default 20, max 100) | `GET /repos/{owner}/{repo}/releases`. Returns `[{ id, tagName, name, isDraft, isPrerelease, createdAt, publishedAt, author, body, url }]`. |
| `rest-get` | Read anything (REST GET) | `path*` | `GET https://api.github.com/{path}` validated by `buildGitHubApiUrl`. Returns parsed JSON response. |

### Write operations (`access: 'write'`, upstream approval gate required, enabled by default)

| Operation ID | Label | Parameters (`*` = required) | GitHub Endpoint & Result |
| --- | --- | --- | --- |
| `create-pull-request` | Create a pull request | `repository*`, `head*` (source branch), `base*` (target branch), `title*`, `body` (multiline Markdown), `draft` (`true`/`false`) | `POST /repos/{owner}/{repo}/pulls`. Returns `{ number, state, isDraft, url }`. |
| `update-pull-request` | Update or merge a pull request | `repository*`, `pullRequestNumber*`, `title`, `body` (multiline), `state` (`open` or `closed`), `mergeMethod` (`merge`, `squash`, or `rebase`) | Runs `PATCH /repos/{owner}/{repo}/pulls/{number}` when metadata fields are given, and `PUT /repos/{owner}/{repo}/pulls/{number}/merge` when `mergeMethod` is set. Requires at least one change or `mergeMethod`. Returns `{ number, state, merged, url }`. |
| `create-issue` | Create an issue | `repository*`, `title*`, `body` (multiline Markdown), `labels` (comma-separated), `assignees` (comma-separated GitHub usernames) | `POST /repos/{owner}/{repo}/issues`. Returns `{ number, title, url }`. |
| `update-issue` | Update an issue | `repository*`, `issueNumber*`, `title`, `body` (multiline), `state` (`open` or `closed`), `labels` (comma-separated; replaces labels when set), `assignees` (comma-separated) | `PATCH /repos/{owner}/{repo}/issues/{number}`. Requires at least one field to update. Returns `{ number, state, url }`. |
| `post-comment` | Post a comment | `repository*`, `number*` (issue or pull request number), `body*` (multiline Markdown) | `POST /repos/{owner}/{repo}/issues/{number}/comments` (GitHub's unified comments endpoint for both issues and pull requests). Returns `{ commentId, number, url }`. |
| `dispatch-workflow` | Run an Actions workflow | `repository*`, `workflow*` (file name such as `deploy.yml` or workflow id), `ref*` (branch or tag), `inputs` (optional JSON object) | `POST /repos/{owner}/{repo}/actions/workflows/{workflow}/dispatches` (returns 204). Returns `{ dispatched: true, workflow, ref }`. |
| `create-release` | Create a release | `repository*`, `tagName*`, `targetCommitish` (branch or SHA), `name`, `body` (multiline Markdown), `draft` (`true`/`false`), `prerelease` (`true`/`false`), `generateReleaseNotes` (`true`/`false`) | `POST /repos/{owner}/{repo}/releases`. Returns `{ id, tagName, name, isDraft, url }`. |
| `rest-write` | Change anything (REST POST, PATCH, PUT, DELETE) | `method*` (`POST`, `PATCH`, `PUT`, `DELETE`), `path*`, `body` (optional JSON) | Calls `https://api.github.com/{path}` validated by `buildGitHubApiUrl` (`repos/{allowedOwner}/{repo}/...`). Returns parsed JSON or `{ status: 'ok' }` on 204. |

## Error Handling & Output Shaping

Following `adoConnectorOperations.ts`:

- **Dedicated error class**: `GitHubConnectorError` with human-readable validation and HTTP messages (including HTTP status, endpoint pathname, and rate-limit reset hint when GitHub returns `403`/`429` with `x-ratelimit-remaining: 0` or `retry-after`).
- **Response trimming**: GitHub REST payloads include verbose `*_url` templates (`followers_url`, `events_url`, `node_id`, avatar URLs, user objects) that waste context window and hit the 100 KB connector result limit early. Typed operations project each item down to the fields downstream agent and branch steps actually read; `rest-get` returns the raw JSON body untouched.
- **204 / non-JSON handling**: `204 No Content` (such as `workflow_dispatch`) resolves cleanly to `null` / `{ status: 'ok' }`. Unexpected HTML responses throw `GitHubConnectorError` indicating invalid credentials or an upstream gateway error.

## File-by-File Implementation Plan

### Phase 1 — Retire Per-Operation Connector Write Allow-List

1. **`migrations/YYYYMMDDHHMMSS_drop-project-playbook-connector-writes.sql`**: Drop `project_playbook_connector_writes` (with reversible `down` recreating it).
2. **`src/server/db/schema.ts`**: Remove `projectPlaybookConnectorWrites`.
3. **`src/shared/types/playbookConnectors.ts`**: Remove `PlaybookConnectorWriteOption` and `playbookConnectorWriteOptions`. Keep `access: 'read' | 'write'` and `connectorConfigWrites`.
4. **`src/server/services/playbookConnectorWriteAllowListService.ts`**: Delete file.
5. **`src/server/services/playbookDefinitionService.ts` & `src/server/services/playbookSteps/connectorAdapter.ts` & `src/server/routes/playbooks.ts`**: Remove allow-list assertions and `/connector-writes` endpoints.
6. **`src/client/components/ProjectSkillLibraryPage.tsx` & `src/client/hooks/useProjectSkillLibrary.ts`**: Remove `ConnectorWriteAllowList` and its query/mutation hooks.
7. **Tests**:
   - Delete `src/server/__tests__/playbookConnectorWriteAllowList.test.ts` (move the real-catalog `findUngatedLeavesApexSteps` read-vs-write test into `src/server/__tests__/playbookConnectorGuard.test.ts`).
   - Update `src/server/__tests__/playbookConnector.test.ts`, `src/client/components/__tests__/ProjectSkillLibraryTools.test.tsx`, and `tests/integration/playbook-schema.integration.test.ts`.

### Phase 2 — Add GitHub Connector Catalog & Handlers

1. **`src/shared/types/playbookConnectors.ts`**:
   - Add `'github'` to `PLAYBOOK_CONNECTOR_IDS` (`['teams', 'azure-devops', 'github', 'azure']`).
   - Add the `github` `PlaybookConnectorDefinition` with the 11 read operations and 8 write operations listed above.
2. **`src/server/services/githubConnectorOperations.ts`** *(new)*:
   - Implement token lookup, project allowed-owner resolution (`GITHUB_ORG` + project GitHub repositories), `resolveRepository`, `buildGitHubApiUrl`, `githubRequest`, `GITHUB_OPERATIONS`, and `GITHUB_WRITE_OPERATIONS`.
3. **`src/server/services/playbookConnectorHandlers.ts`**:
   - Register `'github'` alongside `'azure-devops'` in `HANDLERS`.
4. **Tests**:
   - **`src/server/__tests__/playbookGitHubConnector.test.ts`** *(new)*: Unit tests covering catalog/handler parity, `read` vs `write` classification + `findUngatedLeavesApexSteps` gate enforcement, `resolveRepository` & `buildGitHubApiUrl` traversal/cross-org rejections, missing token/org errors, rate-limit error formatting, and every read and write operation (including `state=merged` PR filtering, file vs directory `get-file`, 204 `dispatch-workflow`, and `rest-get` / `rest-write`).
   - Run `npx tsc -p tsconfig.server.json --noEmit`, `npx tsc -p tsconfig.client.json --noEmit`, Jest unit suites, ESLint, and `npm run lint:codemap`.
