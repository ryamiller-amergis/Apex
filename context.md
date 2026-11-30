# Apex — Product Context Guide

## What is Apex?

Apex (formerly AI-Pilot) is an internal product-building and project-management platform that centralizes the software delivery lifecycle into a single AI-enhanced application. It connects Azure DevOps work items, AI-guided design interviews, automated PRD generation, design doc workflows, daily standups, planning analytics, cloud cost tracking, guided walkthroughs, load testing, UI prototyping, AI cost analytics, and design-module scoping into one cohesive experience — replacing fragmented manual processes with streamlined, AI-assisted workflows.

**Core value proposition:** Apex eliminates context-switching between disconnected tools by bringing work item management, document generation, review workflows, team ceremonies, and analytics into one platform — with AI agents that automate repetitive tasks, enforce consistency, and surface insights that would otherwise require manual effort.

## Key Terminology

- **Diagram** — a freeform, human-drawn, saveable and shareable whiteboard canvas used for ideation. Use Diagram for artifacts managed through the `/diagrams` module and `diagram:*` permissions. A Diagram is not a Design Prototype (approved-feature interactive HTML), a Mermaid diagram generated inside documentation, or a UI Lab mock generated from a prompt. The v1 term does not imply real-time collaboration or embedding in ADRs, PRDs, or design documents.

### Apex Backlog item

- **Definition:** A Feature Request on the shared Apex Backlog, typed as Feature, Issue, or Technical, that a person can be assigned to interview or triage.
- **Use when:** Talking about intake work assigned from Apex Backlog (`/feature-requests`), including the Assigned Backlog section on My Work.
- **Don't confuse with:** A Work Board item (execution board, not Apex Backlog), or an Approved PRD feature (implementation work after a PRD is approved).

### Assigned Backlog

- **Definition:** The My Work section that lists Apex Backlog items assigned to the signed-in user in the current project.
- **Use when:** A developer, Project Admin, or Platform Admin is looking at their personal intake assignments, not the full triage queue.
- **Don't confuse with:** Feature Backlog on My Work (approved PRD features), or the Apex Backlog review page used by triage managers.

### View Context

- **Definition:** The My Work details viewer for a work item. Its tabs and actions follow the **view mode**: intake (Assigned Backlog) shows the request itself; development (Feature Backlog) shows PRD, design, and implementation artifacts.
- **Use when:** Opening details from My Work without leaving the page.
- **Don't confuse with:** The Apex Backlog detail drawer on `/feature-requests`, or a live development session.

### Design Doc Owner

- **Definition:** The person named as owner of the design document for an interview (the design-doc owner assigned at interview kickoff).
- **Use when:** Deciding which Approved PRD features appear on My Work Feature Backlog — only features whose design-doc owner is the signed-in user.
- **Don't confuse with:** PRD reviewers, prototype reviewers, or the Apex Backlog assignee.

### Area profile

- **Definition:** A typed declaration in code (`areaProfiles.ts`) that configures one chat area for the shared Chat Harness: its workflow class, existing RBAC permission, project settings lane, allowed context kinds, tool allowlist, custom tools, write-confirmation rules, safety rules, recreation cap, and rating storage.
- **Use when:** Adding or configuring an interactive chat area on the shared harness.
- **Don't confuse with:** Project settings stored in PostgreSQL (which supply the concrete skill and model when App Service resolves the profile).

### Session binding

- **Definition:** The stored link (`cursor_agent_id`) connecting a chat thread in PostgreSQL to its Cursor SDK agent store.
- **Use when:** Tracking whether a follow-up turn can resume the existing SDK agent; preserved on idle reap and cleared on stalled resume, explicit stop, or new chat.
- **Don't confuse with:** The thread id (`chat_threads.id`) or a single turn's run id (`agent_runs.id`).

### Acquisition mode

- **Definition:** How the SDK adapter (`cursorSdkAdapter`) obtained the agent for a turn: `warm` (reused from host memory), `resumed` (reloaded from the agent store via session binding), or `recreated` (started fresh with a bounded handoff).
- **Use when:** Reading turn telemetry or diagnosing whether a deploy, replica move, or idle eviction forced an agent rebuild.
- **Don't confuse with:** Turn status (`running`, `completed`, `failed`).

### Steer

- **Definition:** A mid-turn instruction a user sends while an agent is working (up to 5 per turn).
- **Use when:** Redirecting a running agent without stopping the turn; the harness applies it at the next safe step, holds it while summarizing, merges it if the agent is still starting, or queues it as a follow-up message if the turn already ended.
- **Don't confuse with:** Cancel (which stops the active turn) or a regular send (which starts a new turn).

## Key Features

### 0. Agent Home

The default landing experience for AI-assisted work within a project.

- **Skill pills** — project-configured shortcuts that start a chat with a specific skill and model
- **Thread history** — resume prior agent conversations from a sidebar
- **Streaming chat** — SSE-powered agent responses with attachment support
- **MCP servers** — optional quick-launch pills for configured MCP servers
- **Gated by** — `home:view` permission and the `agent-home` feature flag (both granted to all roles by default)
- **Artifact cycle time** — a home dashboard card for how long work items take through the pipeline. It is not a Planning tab

### 1. AI-Guided Design Interviews

Apex provides a structured interview workflow where a BA, Product Owner, or Manager starts a design interview with an AI agent. The agent uses the `/grill-with-docs` skill to challenge design decisions, ask clarifying questions, and capture requirements through a multi-turn conversation grounded in project context (architecture docs, ADRs, UI knowledge base).

- **Start an interview** from the Interview dashboard (requires BA, Manager, or Product Owner group membership)
- **Select reviewers** at kickoff — PRD, Design Doc, Design Prototype, and QA reviewers are assigned upfront
- **Mark complete** when the conversation has captured sufficient requirements
- **Generate a PRD** with one click from a completed interview — the AI uses the `/to-prd` skill to produce a structured PRD with epics, features, PBIs, and TBIs organized into delivery waves

### Architecture Decision Records

Apex provides repository-grounded architecture decision interviews for developers. A senior-principal-engineer agent challenges constraints and alternatives, then generates a consistent MADR-style record that can be accepted or superseded.

- **Structured decision interview** — one question at a time, grounded in the selected project repository
- **Explicit trade-offs** — captures decision drivers, considered options, and positive and negative consequences
- **Durable ADR artifact** — generated markdown is stored in PostgreSQL and remains available after the agent workspace is cleaned up

### 2. PRD Generation & Review

PRDs are automatically generated from interview transcripts by an AI agent. The output includes a structured markdown document and a `backlog.json` with a full work item hierarchy.

- **Inline review comments** — reviewers highlight text and leave threaded comments; approval is blocked until all comments are resolved
- **Apex Assistant** — a slide-out AI chat panel pre-loaded with the PRD, backlog, and all reviewer comments that can bulk-address feedback and propose content changes with GitHub-style diff review (Accept/Reject)
- **Two-step approval** — assigned reviewers approve first, then the document owner gives final approval
- **Per-section editing** — hover a section heading to edit just that section; backlog items are also editable inline
- **Test case generation** — AI generates QA test cases from the PRD; QA reviewers can approve them independently

### 3. Design Documents

Design docs are generated automatically when a design prototype is approved, grounded in the interview transcript, PRD, and prototype HTML.

- **AI validation** — a configurable validation skill produces a structured scorecard; approval is blocked until the score reaches 90%
- **AI fix** — users can trigger an AI-powered fix for validation gaps with a side-by-side review panel
- **Per-feature docs** — when a PRD covers multiple features, separate design docs are created per feature
- **Mermaid diagrams** — generated design docs render Mermaid diagrams with theme-aware styling
- **Design Doc Assistant** — persistent AI chat panel for interactive editing and refinement

### 4. Design Prototypes

Design prototypes are generated as interactive HTML from approved features, providing a visual reference for developers and stakeholders.

- **AI model audit trail** — records which AI model was used for generation
- **Review workflow** — prototypes go through the same two-step approval process as PRDs and design docs

### 5. Azure DevOps Integration & Export

Apex deeply integrates with Azure DevOps for work item management and export.

- **Calendar view** — month and week views with drag-and-drop to schedule/unschedule work items by due date
- **Hierarchical backlog** — Epic → Feature → PBI/Bug tree with expand/collapse, filtered by iteration, type, assignee, and state
- **Work item details** — comprehensive panel with type-specific fields, rich text, discussions, tags, related items, and navigation history
- **Create in ADO** — exports PRD backlogs to Azure DevOps as PBIs, Features, Technical Backlog Items, dependency links, attached design docs, prototype HTML, and QA test cases
- **Selective PBI creation** — push individual approved PBIs to ADO without creating the entire epic hierarchy
- **Two-way sync** — changes in Azure DevOps are reflected in the app within the polling interval
- **Work-item assistant** — AI chat launched from the details panel to propose Description and Acceptance Criteria changes; user reviews a diff and explicitly confirms before ADO writes (feature-flagged per project)

### 6. Daily Standup Ceremonies

AI-facilitated daily standups where each team member interacts with a personal standup agent.

- **Automated context** — the agent queries the participant's active work items and yesterday's changes from Azure DevOps, then verifies status accuracy rather than passively reading back a list
- **Release awareness** — release-targeted items are highlighted; missing target dates are flagged as actionable gaps
- **Facilitator agent** — automatically summarizes team updates, creates cross-cutting follow-up discussions, and publishes a session summary
- **Standup Management** — admins configure scheduled standups per project and group, run sessions on demand, trigger the facilitator early, and review session status
- **Standup Summary** — completed session summaries and follow-up items for the team
- **Notifications** — participants receive in-app and Teams notifications when a session starts, with periodic reminders until they submit

### 7. Planning & Analytics

Planning has two tabs:

- **Roadmap** — visual timeline with sticky work item columns and horizontal scrolling for 12+ months
- **Releases** — release epic management with progress tracking, configurable target platforms, child item counts, an executive changelog, and a flagged Create CAB request action that confirms dry-run vs prod snow then streams the project `cab-release` skill on the same page

Developer Stats, QA Metrics, and AI Analysis are not Planning tabs. `planning:qa` remains for QA Lab and test cases.

### 8. Cloud Cost Tracking

Per-project Azure cloud cost visualization and analysis.

### 9. Feature Requests

A global submission system where any authenticated user can request product features. The shared Apex Backlog review module can be exposed in any project through Platform Admin menu visibility.

- **Global submit** — a floating action button lets any user submit a feature request with title, description, and expected advantage
- **AI analysis** — each request is automatically analyzed by an AI skill that suggests priority (low/medium/high/critical), risk (low/medium/high), and rationale
- **Team triage** — Apex admins review requests with AI suggestions, override priority/risk, change status, assign an owner, and manually re-rank
- **Assignment notifications** — when an Apex Backlog item is assigned to someone else, they receive an in-app (and Teams) notification that opens My Work on that item
- **Notifications** — Apex reviewers receive in-app and Teams notifications when new requests are submitted

### 10. In-App Notification Center

Real-time notification system with SSE delivery.

- **Bell icon** with unread badge in the header
- **Notification center** — dropdown panel listing notifications grouped by date
- **Toast popups** — fixed bottom-right stack (max 3, auto-dismiss 5s)
- **Per-type preferences** — users toggle notifications and toast alerts on/off per type (system, AI, user-action, background)
- **Teams integration** — notifications also delivered via Microsoft Teams Bot Framework

### 11. Feature Flag Management

Platform admins can create and manage feature flags for targeted rollout.

- **Targeting rules** — flags can target everyone, specific projects, users, or groups
- **Enable/disable toggles** — kill switch per flag
- **Lifecycle status** — active, stale, archived with full audit log
- **Client evaluation** — `useFeatureFlag` hook evaluates flags per user and project so rollouts can be scoped without redeploying

### 12. My Work (Developer Workbench)

A personal work view for managing assigned intake items, approved features, and development sessions (visible to users in the Developer group, plus Project Admin and Platform Admin).

- **Assigned Backlog** lists Apex Backlog items (Feature, Issue, or Technical) assigned to the signed-in user in the current project. **View Context** opens in intake mode: type, title, request, advantage, status, and linked ADRs — not PRD or design-doc tabs. Feature and Technical items can start or resume a design interview from this page when the user may start interviews; Issues show details only.
- **Apex and Amego Feature Backlog** appears as PRD → Epic → Feature rows from approved in-app PRDs, **only when the signed-in user is the Design Doc Owner** for that work. Each feature offers **View Context** in development mode (read-only PRD, backlog, design doc, tech spec, assumptions, and sandboxed prototype), **Start Local Development**, **Mark Complete**, and **Clear Progress** when in progress. Their requirements remain in Apex and are not loaded from Azure DevOps.
- **Work Board assignments** remain a separate section from Assigned Backlog.
- **Other projects** list ADO assigned work items with **Start Local Development** and the Cloud Agent run controls (start, cancel, resume run).

### 13. What's New / Changelog

- **Auto-popup** — What's New modal opens automatically after each deployment if there's a new release
- **Non-blocking banner** on the project selector page
- **User control** — "Show automatically on login" toggle; unread indicator on the profile icon
- **Server-tracked** — release version synced through a server-side setting via database migration

### 14. Guided Walkthroughs

In-app guided tours that onboard users to Apex workflows without leaving the product.

- **Authoring** — platform admins create walkthroughs in Platform Admin with manual editor or AI-assisted draft generation
- **Step types** — modal steps and coachmark steps anchored to approved+active DB catalog keys (resolved to `data-testid` at serve time)
- **Anchor Management** — Super Admins sync the UI for static `data-testid`s, review new/missing candidates, apply AI smart tags to newly discovered IDs only, and approve/reject catalog rows
- **Targeting** — publish to everyone, specific projects, users, or groups; lifecycle states (draft → published → archived)
- **Automatic launch** — eligible users see new walkthroughs on login (after What's New settles)
- **Help replay** — users reopen walkthroughs from the Apex FAB help panel (`?help=walkthroughs` deep link)
- **Progress tracking** — per-user acknowledgement with reporting and anchor-miss telemetry; stale/soft-deleted anchors fall back to centered guidance
- **Repo-grounded generation** — AI generation validates routes (`walkthroughRoutes.ts`), ranked DB catalog anchors, and image assets before proposing steps

### 15. UI Lab

AI-assisted UI prototyping for the UI/UX group.

- **Prompt-to-mock** — generate interactive HTML mockups from natural-language prompts
- **Target routes** — designs can be scoped to a specific Apex page for context
- **Versioning and comments** — iterate on designs with version history and threaded feedback
- **Gated by** — `ui-lab:view` permission, UI/UX group membership, and menu visibility

### 16. AI Cost Analytics

Platform-wide visibility into AI spend across Apex capabilities.

- **Usage events** — tracks token usage and cost per feature, model, provider, and project
- **Dashboards** — summary, timeseries, breakdowns by feature/model/project, and reconciliation views
- **Cursor usage** — ingests Cursor analytics events alongside Bedrock/SDK usage
- **Gated by** — `analytics:ai-cost:view` permission (admin by default)

### 17. Design Module

Project-scoped repository slices that ground AI agents on specific areas of the codebase.

- **Module catalog** — define modules with name, description, and source globs
- **AI scoping** — the design-module-scoping skill proposes source globs from a natural-language description
- **Documentation** — attach or regenerate module docs for agent context
- **Gated by** — `design-module:view` permission and menu visibility

### 18. Load Testing

k6-based load test definitions and runs scoped per project.

- **Definition builder** — guided form or raw k6 script editor with AI script generation
- **Thresholds and profiles** — configure VUs, duration, RPS caps, and pass/fail thresholds
- **Target allowlist** — admins configure permitted targets; prod-pattern hostnames are blocked
- **Run history** — view run status, threshold results, and script details
- **Gated by** — `load-test:view` / `load-test:run` / `load-test:manage` permissions

### 19. User Profile

Per-user settings accessible from the header user menu.

- **Avatar** — upload or choose an avatar; resolved via `avatarResolverService`
- **Bio and display name** — plain-text profile fields with validation
- **Theme** — Light, Dark, or Amergis theme selection
- **Notification preferences** — per-type notification and toast toggles

### 20. Chat Harness

Shared server and adapter layer that runs every interactive chat area in Apex through one contract instead of per-area SDK code.

- **Area profiles** — 12 interactive chat areas (Agent Home, Interview, ADR, PRD Assistant, Design Doc Assistant, Ask Apex, Calendar work-item assistant, QA Lab, Brainstorm, CAB release assistant, Build intake, and Standup participant) declare their permissions, tools, write confirmation, safety rules, and rating storage in code; App Service resolves project settings into the execution specification with no defaults in workers
- **Single SDK adapter** — V2 hosts and new chat areas call `@cursor/sdk` only through `cursorSdkAdapter` (only listed non-chat App Service helpers import the SDK directly)
- **Commands and receipts** — one command handler serves `send`, `steer`, `summarize`, `cancel`, and `retry` over the two-way thread socket and an HTTP fallback, with once-only deduplication by command id and a receipt for every command
- **Session memory and summaries** — stores auto, user-requested, and fallback summaries; when an agent must be recreated, App Service builds a bounded handoff from the area skill, the latest non-fallback summary, recent turns, and key area context rather than sending the full transcript
- **Confirmed writes** — custom tools marked as writes stage proposals and wait for explicit user confirmation through each area's existing confirm endpoint

### 21. Incident Triage

Triage of MaxView ServiceNow incidents, behind the `servicenow-incident-triage` feature flag.

- **Intake** — Apex reads incidents for the configured assignment groups from ServiceNow every 15 minutes and on demand; it never writes to ServiceNow
- **Redaction** — personal data is removed before an incident is stored or sent to the AI
- **AI analysis** — each meaningful change to an incident gets one analysis: a summary, a verdict (bug, config, data, infra, not a bug, or insufficient evidence), the affected MaxView area, a severity, and evidence from MaxView code and telemetry, plus a suggested fix for a bug
- **Teams** — a card with no personal data posts to a Teams channel through a Workflows webhook on the first analysis and again when the verdict or severity changes
- **Page** — `/incident-triage` lists incidents with their analysis, shows detail with a Re-analyze button, and holds the project settings
- **Gated by** — `incident-triage:view` / `incident-triage:run` / `incident-triage:manage` permissions, the flag, and an opt-in menu item

## User Workflows

### How do I start a design interview?

1. Navigate to **Interview** in the nav bar
2. Click **Start New Interview** (requires BA, Manager, or Product Owner group membership)
3. Select reviewers for PRD, Design Doc, Design Prototype, and QA
4. Choose an AI model if different from the project default
5. The AI agent begins a structured interview, challenging your design decisions and capturing requirements
6. When done, click **Mark Complete**
7. Click **Generate PRD** to produce a structured PRD from the interview

### How do I review a PRD?

1. Navigate to **Interview** → **PRDs** tab
2. Click on a PRD with "Pending Review" status
3. Read the PRD in the Preview tab; highlight text to leave inline comments
4. Use the Backlog tab to review the generated work item hierarchy
5. Once all comments are resolved, click **Approve** (or **Request Revision** with feedback)
6. The document owner gives final approval after all reviewers approve

### How do I submit my daily standup?

1. Navigate to **Standup** in the nav bar (when a session is active)
2. An AI agent presents your yesterday's ADO activity and current assignments
3. Verify/correct the information, discuss today's plans and any blockers
4. The agent produces a structured summary and submits your update
5. After all participants submit (or the deadline is reached), the facilitator generates a team summary

### How do I request a feature?

1. Click the floating **Request a Feature** button (available on any page)
2. Fill in the title, what you want, and what advantage it would bring
3. Submit — Apex admins are notified and an AI automatically analyzes priority and risk
4. Track your request through Apex Backlog when Platform Admin has enabled that menu for the selected project

### How do I get notified?

1. Notifications appear automatically via the **bell icon** in the header
2. Toast popups appear for real-time events (assignment, approval, standup reminders)
3. An Apex Backlog assignment notification opens **My Work** on that Assigned Backlog item
4. Configure preferences in the **Notifications** page — toggle per-type notifications and toast alerts
5. Teams notifications are delivered automatically if the Teams bot is configured

### How do I manage work items on the calendar?

1. Navigate to **Calendar** in the nav bar
2. Drag work items from the unscheduled sidebar onto calendar dates to set due dates
3. Drag items back to unscheduled to clear due dates
4. Click any item to open the details panel for editing
5. Use filters to narrow by iteration, work item type, assignee, or state

### How do I use a guided walkthrough?

1. New walkthroughs launch automatically after login when you are in the targeted audience (What's New takes priority)
2. Step through modal or coachmark steps using Next / Back / Dismiss
3. Reopen any walkthrough from the **Apex FAB** → **Help** → **Walkthroughs**
4. Platform admins author and publish walkthroughs in **Platform Admin** → **Walkthroughs**

## How Apex Cuts Down Workflows

### Before Apex (Manual / Fragmented)

- **Design interviews** required scheduling meetings, taking notes in Word/OneNote, and manually writing PRDs in separate documents
- **PRD reviews** happened via email chains or Word comments with no structured approval workflow
- **Design docs** were written from scratch by developers, often missing requirements
- **Standups** were verbal meetings with no persistent record, no ADO status verification, and no automated follow-up
- **Work item tracking** required switching between ADO, email, and spreadsheets
- **Feature requests** went into email, Slack, or got lost entirely
- **Release planning** involved manual cross-referencing of work items, dates, and dependencies

### With Apex (Streamlined)

- **Design interviews** are AI-guided conversations that challenge assumptions and capture requirements in a structured format — no scheduling, no manual note-taking
- **PRDs are auto-generated** from interviews with a full backlog hierarchy, then exported directly to ADO — what took days now takes minutes
- **Design docs generate automatically** when prototypes are approved, grounded in the actual interview and PRD — no starting from a blank page
- **Standups are AI-facilitated** with ADO context pre-loaded, status accuracy verified proactively, and structured summaries produced automatically
- **One platform** for work items, docs, reviews, analytics, and notifications — no context-switching
- **Feature requests** are submitted, AI-analyzed, and triaged in one place with priority/risk suggestions
- **Release tracking** is visual and connected to actual work item data

## How Apex Enhances User Experience

- **Centralized platform** — everything lives in one place with consistent navigation and search
- **Consistent UI** — all views share the same design language, theming (Light/Dark/Amergis), and interaction patterns
- **Real-time updates** — SSE-powered notifications, live chat streaming, and polling-based ADO sync keep everything current
- **Role-based access** — admins can assign global roles or project-specific roles; project roles override global roles when present so access and navigation can differ by project
- **AI assistance everywhere** — from interviews to PRD generation to design doc validation to standup facilitation, AI agents reduce manual effort at every step
- **Mobile responsive** — hamburger menu and responsive layouts work on mobile devices
- **Accessible** — keyboard navigation, ARIA labels, and focus management throughout

## Architecture Overview

### Frontend
- **React 18** with TypeScript
- **Vite** for development and production builds
- **React Router** for client-side routing
- **TanStack Query** for server state management
- **React DnD** for drag-and-drop (calendar, backlog)
- **CSS Modules** for component styles (CSS custom properties for theming)
- **Code splitting** via React.lazy + Suspense for all major views
- **ErrorBoundary** wrapping for graceful error handling

### Backend
- **Express** with TypeScript
- **PostgreSQL** via **Drizzle ORM** for all data persistence
- **node-pg-migrate** for database migrations
- **Azure DevOps API** (`azure-devops-node-api`) for work item operations
- **Cursor SDK** (`@cursor/sdk`) for AI agent interactions
- **AWS Bedrock** for additional AI model access
- **Server-Sent Events (SSE)** for real-time notification delivery
- **Microsoft Bot Framework** for Teams notifications
- **Azure Application Insights** for telemetry

### Data Storage
- **PostgreSQL** — all persistent data: users, roles, permissions, chat threads, interviews, PRDs, design docs, notifications, feature flags, feature requests, standup sessions, walkthroughs, load tests, UI Lab designs, design modules, AI usage events, project settings
- **Azure DevOps** — work items, iterations, area paths (accessed via API, not stored locally)

### AI Integration
- **Cursor SDK agents** — used for design interviews, PRD generation, design doc generation, validation, standup facilitation, feature request analysis, and the Ask Apex assistant
- **Skill-based workflows** — each AI capability is defined by a SKILL.md file that provides instructions and procedure; skills are configurable per project
- **Per-project model selection** — admins can override the default AI model per project and per workflow

## Modules & Navigation

| Nav Item | Route | Permission | Description |
|----------|-------|------------|-------------|
| Home | `/home` | `home:view` permission + `agent-home` feature flag (both granted to all roles by default) | Agent chat home with skill pills for guided conversations |
| Calendar | `/calendar` | `calendar:view` + menu enabled | Work item calendar with drag-and-drop scheduling |
| Planning | `/planning/*` | `planning:view` + menu enabled | Roadmap and Releases. Releases includes target platforms and the executive changelog |
| Cloud Cost | `/cloud-cost` | `cost:view` + menu enabled | Azure cloud cost visualization |
| Interview | `/backlog` | `interviews:view` + menu enabled | Interview dashboard, PRD review, design docs, prototypes |
| ADR | `/adr` | `adr:view` + menu enabled | Architecture decision interviews and MADR records |
| My Work | `/my-work` | `dev-workbench:view` + (Developer group or Project Admin or Platform Admin) + menu enabled | Assigned Backlog, Feature Backlog, work board/ADO items, and sessions |
| Standup | `/standup` | `standup:participate` + menu enabled | Daily standup ceremony participation |
| UI Lab | `/ui-lab` | `ui-lab:view` + UI/UX group + menu enabled | AI-assisted UI mockup generation |
| Apex Backlog | `/feature-requests` | `feature-requests:view` + menu enabled | Shared feature request review and triage; availability is configured per project |
| AI Cost Analytics | `/ai-cost` | `analytics:ai-cost:view` + menu enabled | AI usage and cost dashboards |
| Design Module | `/design-module` | `design-module:view` + menu enabled | Repository module catalog and AI scoping |
| Load Tests | `/load-tests` | `load-test:view` + menu enabled | k6 load test definitions and run history |
| Incident Triage | `/incident-triage` | `incident-triage:view` + `servicenow-incident-triage` flag + menu enabled (opt-in; `run` starts a check or re-analysis, `manage` edits settings) | MaxView ServiceNow incidents with AI verdicts and Teams cards |
| Profile | `/profile` | Authenticated user | Avatar, bio, theme, and notification preferences |
| Admin | `/admin/*` | `admin:roles` | Roles, Users, Groups, Project Settings, Notifications, Load Test Targets |
| Platform Admin | `/platform-admin` | Super admin only | Access & Users, Menu Visibility, Feature Flags, Walkthroughs, Walkthrough Reports |

Navigation is controlled by three layers:
1. **RBAC permissions** — determined from project-specific roles when assigned, otherwise from global roles; permissions refresh when the user switches projects
2. **Menu visibility** — per-project menu settings configured in Platform Admin control which modules appear
3. **Group membership** — some modules (My Work, Standup) require membership in specific groups

## Admin Capabilities

### Project Admin (`/admin`)
- **Roles** — create, edit, delete roles; manage permission assignments per role
- **Users** — view project users and assign/revoke global or project-specific roles; project assignments override global roles for that project
- **Groups** — manage project groups (Developer, BA, QA, etc.) that gate certain features; member selection is limited to users assigned to the active project
- **Project Settings** — per-project configuration for AI skills, models, approval mode, designated approvers
- **Notifications** — admin notification management
- **Load Test Targets** — configure the allowlisted hostnames/environments load tests may target
- **Incident triage** — the Project Settings workflow sets the skill, model, and effort. The Incident Triage page settings (`incident-triage:manage`) turn triage on per project and set the ServiceNow assignment group sys_ids, the backfill days, and the Teams webhook. The ServiceNow connection reads `SERVICENOW_INSTANCE_URL`, `SERVICENOW_CLIENT_ID`, `SERVICENOW_CLIENT_SECRET`, `SERVICENOW_USERNAME`, and `SERVICENOW_PASSWORD` from configuration

### Platform Admin (`/platform-admin`, super admin only)
- **Access & Users** — manage project access requests and pending email assignments
- **Menu Visibility** — toggle which modules are visible per project
- **Feature Flags** — create flags with targeting rules, enable/disable toggles, lifecycle management, audit log
- **Walkthroughs** — author, AI-draft, publish, and archive guided walkthroughs with targeting rules
- **Walkthrough Reports** — acknowledgement status, replay metrics, and anchor-miss telemetry

## AI Capabilities

| Capability | Skill | What it Does |
|-----------|-------|-------------|
| Agent Home Chat | (project-configured) | General-purpose agent conversations with skill pills and thread history |
| Design Interview | `/grill-with-docs` | Structured interview that challenges design decisions using project context |
| ADR Interview and Generation | `/adr-interview`, `/adr-finalize` | Challenges an architecture decision against repository evidence and writes a MADR record |
| PRD Generation | `/to-prd` | Generates structured PRD + backlog hierarchy from interview transcript |
| Design Doc Generation | (project-configured) | Auto-generates design docs from approved prototypes |
| Design Doc Validation | (project-configured) | Scores design docs against a validation rubric; blocks approval below 90% |
| Design Doc Fix | (project-configured) | Proposes targeted edits to fix validation gaps |
| Design Module Scoping | `/design-module-scoping` | Proposes repository source globs for a design module from a description |
| UI Lab Generation | `/ui-lab` | Generates interactive HTML UI mockups from prompts |
| Walkthrough Generation | `/walkthrough-generation` | Repo-grounded walkthrough draft from natural-language intent |
| Load Test Script Generation | `/k6-load-test-generation` | Generates k6 load test scripts from flow hints |
| Calendar Work-Item Assistant | (project-configured) | Proposes ADO Description/AC changes from calendar context; user confirms before write |
| Daily Standup | Daily Standup skill | Facilitates individual standup conversations with ADO context |
| Standup Facilitation | Facilitator skill | Summarizes team updates and creates cross-cutting follow-ups |
| Feature Request Analysis | Feature Request Analysis skill | Suggests priority, risk, and rationale for submitted requests |
| PRD Assistant | (contextual) | Bulk-addresses reviewer feedback with proposed content changes |
| Incident Triage | `maxview-incident-investigation` | Classifies each MaxView ServiceNow incident and verifies it against MaxView code and telemetry; runs on the V2 document worker |
| Ask Apex | `/app-knowledge` | Product knowledge assistant that helps users understand and navigate Apex |

Each AI capability can be configured per project with a specific skill path and model in Admin → Project Settings. The system supports Cursor SDK models and AWS Bedrock models.
