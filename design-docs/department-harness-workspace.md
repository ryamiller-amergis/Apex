# Design Spec: Department Harness Workspace (Multi-Department Document Review, Promptfoo Evals & Skill Learning)

**Related Spec:** `design-docs/department-harness-proposal-pilot.md`  
**Related Issue:** [Issue #303 — Proposal: Department knowledge harness on Playbooks + Skill Learning](https://github.com/ryamiller-amergis/Apex/issues/303)  
**Date:** December 3, 2026  
**Status:** Draft for Review

---

## 1. Problem & Architectural Boundary

Business teams (Proposals, Legal, Finance, HR, Clinical Ops) run repeatable document workflows: drop incoming files, extract facts and risks against company rules, fill missing internal inputs, verify claims against source pages, export Word/Excel deliverables, and improve accuracy over time.

Putting that document-review and training UX inside Playbooks' floating `approval-gate` panel causes two problems:
1. It bloats the generic Playbook orchestrator with rich document-editing UI that does not belong inside a step-execution card.
2. A flat list of Q&A items detached from the source file and the deliverable leaves reviewers guessing what they are editing and why.

Apex already solved this split for PRDs and Design Docs: **Playbooks orchestrates the run**, while **dedicated workspace views** (`PrdReviewView`, `DesignDocReviewView`) let humans inspect and edit the real artifact.

### Four-Layer Separation of Concerns

| Layer | Existing Apex Engine | Responsibility | What It Does **Not** Own |
| --- | --- | --- | --- |
| **1. Workflow Execution** | **Playbooks** (`ingest-documents`, `cursor-agent`, `deterministic-verify`, `approval-gate`, `export-template`) | Runs graphs, stages uploaded files, resolves repo-relative templates/rules, pauses at gates, exports `.docx`/`.xlsx`. | Document-review UI, side-by-side source viewers, or department dashboards. |
| **2. Human Review & Operator Workspace** | **Harness Workspace** *(new generic module)* | Business-user surface: run a workflow, review a live visual representation of deliverables next to source document quotes, fill missing inputs, approve/export, inspect knowledge files & quality trends. | DAG editing, node bindings, or department-specific React components. |
| **3. Grading & Regression Testing** | **Promptfoo + LLM Judge** (`workflow_evaluations`, `promptfooExecution.ts`) | Grades every run and every proposed skill/rule change against deterministic checks + rubrics on saved benchmark cases. | Runtime orchestration or `.docx`/`.xlsx` generation. |
| **4. Continuous Improvement** | **Skill Learning** (`skillSignalService.ts`, `skillExperimentService.ts`, `skillPromotionService.ts`) | Turns repeated human edits + Promptfoo failures into `SKILL.md` / `.cursor/rules/` improvement PRs gated by Promptfoo before merge. | Manual review UI. |

---

## 2. Multi-Department Generality Rule

Zero Proposal-specific code lives in this module. Every department configures only its **harness repository** (for example `Department-Harness/harness-proposals`, `Department-Harness/harness-legal`, `Department-Harness/harness-finance`).

| Department | Incoming Files | Deliverable Shapes Used | Repo-Owned Assets |
| --- | --- | --- | --- |
| **Proposals** | RFP PDFs, rate `.xlsx`, addenda | `document` (Qual Sheet) + `sheet` (Bid Scorecard) + `findings` (Compliance Audit) | Skills, `.cursor/rules/`, `checks/high-risk-patterns.json`, Scorecard `.xlsx` templates, Promptfoo suite |
| **Legal** | MSAs, BAA drafts, redlines | `findings` (Clause Risk Checklist) + `document` (Redline Summary Memo) | Contract playbook rules, fallback clauses, Promptfoo suite |
| **Finance / Billing** | Vendor invoices, rate tables, contracts | `sheet` (Variance & Rate Reconciliation) + `findings` (Audit Exceptions) | Rate rules, tolerance checks, Excel templates, Promptfoo suite |
| **HR / Compliance** | Policy packets, credentialing docs | `findings` (Policy Gaps) + `document` (Compliance Summary) | Regulatory checklists, templates, Promptfoo suite |

Any new department onboards by creating a repo, registering its project/repo mapping, and publishing a Playbook—with **zero frontend or backend code changes** in Apex.

---

## 3. User Experience — Four Tabs in Harness Workspace

Route: `/workspace` (or `/harness`), gated by feature flag `department-harness-workspace` and existing project-scoped RBAC (`playbooks:view` / `playbooks:run` / `playbooks:approve`). Business operators never see Playbook DAGs, `${steps.*}` bindings, or step inspectors.

### Tab 1: Run & Queue (Operator Home)
- **Start a run:** Cards for published workflows in the current project. Clicking **Start** opens the file dropzone (`POST /api/playbooks/intake-files`) and launches the published Playbook.
- **Needs Review queue:** Active runs suspended at a review gate, showing source file names, age, count of missing inputs, and count of AI-filled items awaiting verification.
- **Completed runs:** Direct one-click downloads of exported `.docx`/`.xlsx` deliverables plus Promptfoo pass/fail badge.

### Tab 2: Side-by-Side Document Review (Core Screen)
When a user opens a suspended run, they work in a **two-pane document-grounded workspace** instead of a blind Q&A list:

```
┌─────────────────────────────────────────┬────────────────────────────────────────┐
│ LEFT: Deliverable Representation        │ RIGHT: Source Evidence Viewer          │
│ [Tab: Qual Sheet] [Tab: Scorecard] [Tab:│ File: DPH_RFP_2026_005.pdf  Page 91/213│
│  Compliance Audit]                      │                                        │
│                                         │ ┌────────────────────────────────────┐ │
│ ⚠ Needs your input (2)                  │ │ Section 6.41 Liquidated Damages    │ │
│ ┌─────────────────────────────────────┐ │ │ ...County may assess liquidated    │ │
│ │ Q1 Service Scope In-Bounds          │ │ │ damages of [$100 per day] for each │ │
│ │ Not found in uploaded files         │ │ │ calendar day of non-performance... │ │
│ │ [ Select / enter answer...       ▼] │ │ └────────────────────────────────────┘ │
│ │ [ Mark still waiting on owner ]     │ │                                        │
│ └─────────────────────────────────────┘ │ Showing verbatim excerpt from ingested │
│                                         │ page index · [Open original PDF ↗]     │
│ ✓ Found in document — verify (12)       │                                        │
│ [Confirm all high-confidence (9)]       │                                        │
│ ┌─────────────────────────────────────┐ │                                        │
│ │ Q2 Non-Performance Penalties  HIGH  │ │                                        │
│ │ [Yes, penalties for non-perf...  ▼] │ │                                        │
│ │ Source: RFP p.91 §6.41  [Show ▸]    │ │                                        │
│ └─────────────────────────────────────┘ │                                        │
│                                         │                                        │
│              [Reject / No-Go]  [Approve & Export Deliverables]                   │
└─────────────────────────────────────────┴────────────────────────────────────────┘
```

#### Three Universal Deliverable Renderers
A Playbook run produces a generic **`review_package@1`** JSON artifact containing one or more **deliverable views**. The left pane renders any combination of three standard view types:

1. **`document` (Form / Report view):** Sections containing key-value fields, prose paragraphs, and tables (for example Qual Sheets, Legal Memos, Executive Briefs). Missing fields render immediately as editable inputs—never with an "Accept" button on placeholder text.
2. **`sheet` (Interactive Grid / Scorecard view):** Rows and columns with typed editors (text, number, allowed dropdown options), read-only calculated formulas/totals, and explicit `.xlsx` target mappings (`sheet`, `cell`) so edits flow straight into `export-template`.
3. **`findings` (Checklist / Risk Audit view):** Categorized findings with severity (`critical | high | medium | low`), status (`pass | fail | warning | info`), and clickable source citations.

#### Grounded Evidence & Fast Correction
- **Two clear mental modes:** Every view surfaces **Needs your input** (`missing_from_source`) at the top with open input fields, separated from **Found in document** (`high | medium | low` confidence) below.
- **Zero hunting in 200-page PDFs:** Clicking any item (or its citation pill) scrolls the right pane directly to that exact ingested page/sheet from `ingest-documents`, highlights the verbatim quote, and provides a direct link to open the original uploaded file (`GET /api/harness/runs/:runId/source-files/:fileIndex`).
- **Inline edits capture training data automatically:** Changing any AI-filled field records `(fieldKey, aiValue, humanValue, confidence, citation, skillPath)` and reveals optional 1-click reason chips (`Wrong page/quote`, `Outdated rule`, `Missing company doc`, `Nuance/tone`, `False positive`) without blocking fast editing.
- **Exact mirror on export:** Clicking **Approve & Export** submits the finalized deliverable data to resume the Playbook gate; the downstream `export-template` steps receive the reviewer's exact edited values so the downloaded `.docx`/`.xlsx` files match what the user saw on screen.

### Tab 3: Knowledge & Templates
- Read-only browser of the department's harness repo (`skills/`, `.cursor/rules/`, `checks/`, `context/`, `templates/`) loaded via `skillCatalogFacade.ts`.
- Displays a lightweight optional `sources.json` manifest (canonical SharePoint URL, owner, last synced date) so departments can track where templates and policies originated without breaking Git pinning.

### Tab 4: Quality & Learning (Powered by Promptfoo + Skill Learning)
- **Promptfoo eval scorecards:** Pass rate, failing assertions, and trend over recent runs (read directly from `workflow_evaluations` / `workflow_evaluation_jobs`).
- **Human edit rate:** Unedited acceptance percentage and top corrected fields/reasons (read from `harness_field_corrections`).
- **Pending Harness Improvements:** Plain-English diff view of Skill Learning PRs proposed against the department repo, with before/after Promptfoo replay scores on saved benchmark cases.

---

## 4. Data Contracts & Storage

### A. Generic `review_package@1` Contract (Produced by `cursor-agent` Step)

Any Playbook can opt into the Harness Review Workspace by having its extraction/synthesis step emit a `reviewPackage` object conforming to `review_package@1`:

```ts
export interface HarnessReviewPackageV1 {
  schemaVersion: 'review_package@1';
  title: string;
  summaryMarkdown: string;
  sourceFiles: Array<{
    fileIndex: number;
    fileName: string;
    mimeType: string;
    totalPages: number;
  }>;
  views: Array<HarnessDocumentView | HarnessSheetView | HarnessFindingsView>;
}

export interface HarnessReviewField {
  fieldKey: string;
  label: string;
  /** 'found' = extracted from source files; 'missing_from_source' = requires human input. */
  origin: 'found' | 'missing_from_source';
  value: string | number | boolean | null;
  inputType: 'text' | 'textarea' | 'select' | 'number' | 'boolean';
  options?: string[]; // Exact dropdown labels (e.g. Excel VLOOKUP keys)
  confidence?: 'high' | 'medium' | 'low';
  citation?: {
    fileIndex: number;
    pageNum?: number;
    sheetName?: string;
    sectionRef?: string;
    verbatimQuote?: string;
  };
  /** Optional target mapping so finalized edits patch export-template automatically. */
  exportTarget?: {
    deliverableId: string;
    sheet?: string;
    cell?: string;
    section?: string;
  };
  skillPath?: string;
}
```

### B. Dedicated Harness Module Tables (Outside Playbook Core)

Add one migration owned by the Harness Workspace module (leaving `playbook_step_runs` untouched):

- **`harness_reviews`**
  - `id` (uuid PK), `project`, `playbook_run_id` (FK → `playbook_runs.id` ON DELETE CASCADE), `gate_step_run_id` (FK → `playbook_step_runs.id` ON DELETE CASCADE, unique), `status` (`pending | approved | rejected`), `package_blob_ref` (jsonb — pointer to `review_package@1`), `finalized_payload` (jsonb — merged human edits passed into the gate decision), `reviewed_by`, `reviewed_at`, `created_at`.
- **`harness_field_corrections`**
  - `id` (uuid PK), `review_id` (FK → `harness_reviews.id` ON DELETE CASCADE), `view_id`, `field_key`, `origin` (`found | missing_from_source`), `ai_value` (jsonb), `human_value` (jsonb), `action` (`confirmed | edited | filled | flagged_wrong | missing_context`), `reason_code`, `reason_note`, `confidence`, `source_citation` (jsonb), `skill_path`, `created_by`, `created_at`.

### C. Clean Bridge to Playbooks (Zero Playbook Gate UI Changes)
- Playbooks' `approval-gate` stays simple (`{ decision: 'approved' | 'rejected', comment?, payload? }`) — `payload` is an optional generic JSON object carried onto the gate output (`${steps.review_gate.payload}`).
- When the user clicks **Approve & Export** in Harness Workspace:
  1. `harnessReviewService.ts` saves `harness_reviews` + `harness_field_corrections`.
  2. Calls the existing `decideGate(...)` with `{ decision: 'approved', payload: finalizedExportMappings }`.
  3. Downstream `export-template` steps read `${steps.review_gate.payload.cellUpdates}` / `${steps.review_gate.payload.sections}` so the exported `.xlsx`/`.docx` reflects every human edit automatically.
  4. Emits Skill Learning signals (`surface: 'harness'`, `subjectType: 'harness_review'`) and enqueues a **Promptfoo evaluation job** on `workflow_evaluations`.

---

## 5. Integrating Apex's Existing Promptfoo Engine

Apex already runs Promptfoo safely on the V2 document worker (`src/server/services/aiRunsV2Worker/promptfooExecution.ts`, `workflowEvaluationSpecificationBuilder.ts`, `workflow_evaluations` / `workflow_evaluation_jobs`):
- Isolated child process with outbound network blocked (`PROMPTFOO_BLOCKED_PROXY`).
- Deterministic assertions (`contains`, `not-regex`, `is-json`, `javascript`/schema checks) plus Bedrock LLM-graded rubrics (`promptfooBedrockGrader.ts`).
- Durable `promptfoo-summary.json` + `promptfoo-results.json` artifacts in Blob.

### Two Small Extensions to Reuse It Across Every Department

1. **Repo-loaded Promptfoo suites (`evals/promptfoo-suite.json`):**
   - Today `src/server/services/workflowEvaluationSuites.ts` only looks up hardcoded SDLC suites (`prd_human_review`, `design_doc_human_review`, `test_cases_human_review`).
   - Add a repo-backed resolver (using `readPlaybookProjectTextFile(project, suitePath)` from `playbookRepoFileService.ts`) when `promptfoo_suite_ref` uses the prefix `repo:` (for example `repo:evals/promptfoo-suite.json`).
   - App Service still pins the resolved suite JSON and `suiteSha256` onto the V2 execution specification (preserving `.cursor/rules/v2-worker-no-policy.mdc`).
2. **New evaluation workflow type (`harness_review`):**
   - When a Harness run produces `review_package@1` (and again after human review), enqueue an `evaluation-promptfoo` + `evaluation-judge` pair against the department's `repo:evals/promptfoo-suite.json`.
   - **Example assertions any department can declare in JSON:**
     - Every `origin: "found"` field has a non-empty `citation.verbatimQuote` and valid `pageNum`.
     - Every `select` field's value matches one of its allowed `options` (prevents broken Excel `VLOOKUP` strings).
     - Zero uncited critical findings remain when `deterministic-verify` reported high-risk hits.
     - LLM rubric checks tone, completeness, and domain terminology (for example no legacy brand names).
3. **Training & Regression Loop:**
   - Human corrections from `harness_field_corrections` can be promoted with one click into the repo's saved benchmark fixtures (`replay-cases/`).
   - Before Skill Learning opens or merges a PR modifying `SKILL.md` or `.cursor/rules/*.mdc`, it replays the candidate skill against those saved cases and runs the exact same Promptfoo suite—showing a clear before/after pass-rate table in Tab 4.

---

## 6. Phased Delivery Plan

| Phase | Scope | Verification |
| --- | --- | --- |
| **Phase 1: Review Data Contract & Side-by-Side Document Viewer** | Add `harness_reviews` + `harness_field_corrections` migration; add optional generic `payload` pass-through on `approval-gate`; build `/workspace` module (`HarnessWorkspacePage`, `HarnessDocumentReviewView` with `document`/`sheet`/`findings` renderers + side-by-side ingested page/quote viewer + original file link). | Run `Proposals` Playbook with real `cursor-agent` extraction on LA County DPH PDF → verify missing inputs vs. cited findings side-by-side → edit a Scorecard cell → confirm exported `.xlsx` reflects the edit and preserves live formulas. |
| **Phase 2: Promptfoo Integration (`repo:` Suites + Quality Tab)** | Extend `workflowEvaluationSpecificationBuilder.ts` to resolve `repo:evals/promptfoo-suite.json` via `playbookRepoFileService.ts`; enqueue Promptfoo evaluation on Harness runs; build Tab 3 (Knowledge & Templates) and Tab 4 (Quality & Learning). | Add `evals/promptfoo-suite.json` to `harness-proposals`; run a live evaluation through the V2 Promptfoo worker and verify scorecard results render in Tab 4. |
| **Phase 3: Skill Learning Replay & Second-Department Proof** | Feed `harness_field_corrections` into Skill Learning candidate generation + Promptfoo regression replay; onboard a second department repo (Legal or Finance) using only repo config + Playbook definition. | Second department runs end-to-end (upload → side-by-side review → Promptfoo grade → export) with zero changes to Apex module code. |

---

## 7. Open Questions to Confirm Before Phase 1

1. **Navigation & naming:** Should the top-level module be named **Workspace**, **Harness**, or **Workflows** in `AppHeader` / `menuSettings.ts`?
2. **Source file preview depth for Phase 1:** Is showing the ingested page text with highlighted verbatim quotes + a button to open the original PDF in a new browser tab sufficient for Phase 1, or do you want an embedded PDF canvas renderer (`pdfjs-dist`) right in the right pane from day one?
3. **Project vs. Repo scoping:** Keep one virtual Apex project per department (`Proposals` → `Department-Harness/harness-proposals`, `Legal` → `Department-Harness/harness-legal`) so existing RBAC isolates departments automatically?
