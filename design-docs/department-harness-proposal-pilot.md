# Design Spec: Department Knowledge Harness & Proposal Team Pilot (#1)

**Related Issue:** [Issue #303 — Proposal: Department knowledge harness on Playbooks + Skill Learning](https://github.com/ryamiller-amergis/Apex/issues/303)  
**Pilot Department:** Proposal Team — Jessica Eblan (Director of Proposals), Chris McCaslin  
**Date:** December 2, 2026  
**Status:** Draft for Engineering & Stakeholder Review

---

## 1. Context & Product Boundary

Amergis's Proposal Team handles **40–60 bids per week**. Win rate dropped **10%** this year, and ad-hoc Copilot Pro drafts miss mid-document requirements on long solicitations. The team signed a **1-year contract for Responsive** (50 seats + field guest seats, approved content library, confidence-scored AI drafting, Word/Excel export, Teams integration, and an MCP server).

### Build vs. Buy Boundary (Year 1)

- **Responsive owns the middle:** content library, SME Q&A bank, and narrative response drafting. Apex does **not** rebuild Responsive in Year 1.
- **Apex owns the two unserved front-end workflows** and the department's **knowledge harness**:
  1. **Bid Qualification & Scorecarding (Green bucket):** ingest solicitation packages from email or RecruitCare, apply the Bid Parameter Decision Matrix (`Target Customer`, `Min 14 Days`, `$250K+ Annual Spread`), pre-populate the SLG/ES Qual Sheet (`.docx`) and Bid Scorecard (`.xlsx`), and recommend one of four proposal support tiers.
  2. **High-Recall RFP Shredding & Compliance Matrix (Blue bucket):** achieve near-99% requirement recall across 200+ page solicitations through chunked multi-pass extraction plus a deterministic second-pass verification sweep, producing a cited Compliance Matrix (`.xlsx`), Required Forms checklist, Coverage Audit, and pruned Customer Questions list.
- **Month 8–9 checkpoint:** evaluate Responsive's MCP integration depth and renewal price before deciding Build vs. Renew for Year 2.

### Why This Proves the Generic Harness Model

Every capability required for Pilot #1 is a **generic Apex platform capability** reusable by Legal, HR, Finance, Clinical Ops, and other departments. Department specifics live only in the department's **Project Skill Library** and **harness repository** (`Department-Harness` / `harness-proposals`).

---

## 2. Department Repo & Apex Project Topology (Option A)

### Repo Hosting: Shared `Department-Harness` ADO Project

We use **one** Azure DevOps project (`Department-Harness`) holding one isolated Git repository per department, starting with `harness-proposals`:

```
Department-Harness (ADO Project)
└── harness-proposals (Git repo — restricted to Proposal Team + Apex service identity)
    ├── .cursor/
    │   └── rules/
    │       ├── proposal-triage-policy.mdc      # Bid Parameter Matrix & escalation rules
    │       ├── proposal-citation-rules.mdc     # Mandatory section + PDF page citations
    │       └── proposal-terminology.mdc        # Amergis SLG vs. ES naming (no legacy "Maxim")
    ├── context/
    │   ├── in-bounds-out-of-bounds.md          # Authoritative service scope for Scorecard Q1
    │   ├── proposal-support-tiers.md           # 4 proposal support bucket definitions
    │   ├── bid-scorecard-rubric-slg.json       # Exact lookup labels & weights (80-pt fixed)
    │   └── bid-scorecard-rubric-es.json        # ES lookup labels & RVP approval triggers
    ├── templates/
    │   ├── qual-sheet-slg.docx                 # Normalized from legacy Qual Sheet_SLG_Final.doc
    │   ├── qual-sheet-es.docx                  # Normalized from legacy Qual Sheet_ES_Final.doc
    │   ├── amergis-bid-scorecard-slg.xlsx      # Fixed E19/80 formula; removed legacy "Maxim"
    │   └── amergis-bid-scorecard-es.xlsx       # Fixed E19/80 formula; removed legacy "Maxim"
    ├── skills/
    │   ├── proposal-rfp-shred/SKILL.md
    │   ├── proposal-compliance-verify/SKILL.md
    │   └── proposal-bid-qualification/SKILL.md
    ├── replay-cases/
    │   ├── dph-rfp-2026-005/                   # 213-page LA County DPH benchmark
    │   ├── ccsd-26-01/                         # 52-page ES hard-copy/USB benchmark
    │   ├── nc-dental-ifb/                      # 3-file NC IFB benchmark
    │   └── ukg-excel-rfp/                      # 6-tab Excel RFP benchmark
    ├── CODEOWNERS                              # Jessica Eblan / Proposal Lead approves PRs
    └── README.md
```

### Registration in Apex

- `src/server/services/projectCatalogService.ts` (`listProjectCatalog`) already merges ADO projects with projects referenced in Postgres (`project_skill_settings`, `user_project_assignments`, `project_menu_settings`, `app_groups`).
- Register **`Proposals`** in `project_skill_settings` pointing `skillProvider = 'ado'`, `skillRepo = 'Department-Harness/harness-proposals'`, `skillBranch = 'main'`.
- **RBAC isolation:** assign Proposal Team users and approver groups strictly to project `Proposals` so they see only Proposal Playbooks, Skills, and Runs.
- **Schema rule check:** do **not** add per-workflow columns to `project_skill_settings` (must stay at or below 33 columns per `.cursor/rules/project-skill-settings.mdc`). Any new department-level settings live in dedicated normalized tables.

---

## 3. Six Generic Apex Platform Gaps — Technical Design

Each gap below maps directly to verified codebase locations and findings from the 213-page LA County DPH stress test (`DPH-RFP-2026-005`).

### Gap 1: Inbound Intake Connectors (Email & RecruitCare)

**Current state:** `src/server/services/playbookConnectorRegistry.ts` registers only an outbound `teams` connector (`inboundEvents: []`). `src/server/services/playbookTriggerScheduler.ts` and `playbookWebhookService.ts` already support scheduled and webhook triggers.

**Design:**
1. Extend `PlaybookConnector` in `src/server/services/playbookConnectorRegistry.ts` with typed inbound connector descriptors:
   - `email-intake`: Microsoft Graph webhook / polled shared mailbox (e.g., `rfp-intake@amergis.com`) with sender allowlist, subject filter, and attachment extraction.
   - `recruitcare-intake`: scheduled poll or webhook receiver pulling new opportunity metadata (Customer, Opportunity ID, Sales Owner, Due Date) and attached solicitation files.
2. **Attachment staging:** inbound connectors write raw files directly to a dedicated container (`playbook-intake-files`) on Apex's shared Azure Blob Storage account (following `.cursor/rules/azure-async-infra.mdc` — one shared storage account, per-purpose container, Managed Identity auth).
3. **Trigger payload:** emit a standard `PlaybookTriggerEvent` containing `{ source, externalId, metadata, attachments: [{ blobPath, fileName, mimeType, sizeBytes, sha256 }] }` into `playbookTriggerDispatchService.ts`.
4. **Manual upload parity:** the Playbook launch modal allows a Proposal user to drop 1–N files (`.pdf`, `.docx`, `.xlsx`, `.zip`) directly into the same `playbook-intake-files` container and trigger the identical Playbook graph.

---

### Gap 2: Multi-File Document Ingestion & Native Word/Excel Template Export

**Current state:** `src/server/services/playbookSteps/ingestArtifactAdapter.ts` only accepts `prd` and `design_doc` validation scorecards. There is no generic file ingestion step or `.docx`/`.xlsx` template generator.

**Design:**
1. **New Playbook step type: `ingest-documents`** (kept distinct from `ingest-artifact` so existing PRD/Design Doc validation Playbooks remain unchanged):
   - **Inputs:** array of Blob attachment refs (`attachments[]`), optional `ocrFallback: boolean`, `chunkStrategy: 'section-and-page'`.
   - **Processing (runs on V2 document worker; all config carried on the execution spec per `.cursor/rules/v2-worker-no-policy.mdc`):**
     - **PDF:** parse page-by-page using `pdf-parse` into `[{ file, pageNum, charCount, text }]`. Flag any page with `<100` characters (`scannedCandidate: true`); route flagged pages to Azure Document Intelligence / OCR if `ocrFallback` is enabled, or emit a hard warning in the Coverage Audit.
     - **DOCX / DOC:** extract paragraphs, tables, and headers into structured sections (convert legacy `.doc` via LibreOffice headless in the worker image or reject with an actionable message if unsupported).
     - **XLSX:** parse every worksheet, cell formula, and hidden lookup tab into structured JSON (`UKG` 6-tab Excel RFP pattern).
   - **Outputs (written to Blob `playbook-step-outputs`):**
     - `manifest.json`: file list, page counts, scanned-page flags, detected TOC/section map, total tokens.
     - `pages.jsonl`: page-indexed text chunks ready for parallel or windowed agent passes.
2. **New Playbook step type: `export-template`** (deterministic Node step, no LLM required):
   - **Inputs:** `templateBlobOrRepoPath`, `format: 'docx' | 'xlsx'`, `mappingPayload` (validated JSON from upstream agent + human gate edits).
   - **DOCX engine:** generate valid OOXML `.docx` via `jszip` (already in `node_modules`, proven in the LA County DPH POC in <150 ms with zero Windows COM dependency) or populate token placeholders in a `.docx` template from `harness-<dept>/templates/`.
   - **XLSX engine:** preserve existing formulas (`VLOOKUP`, `SUM`, formatting, hidden lookup tabs) when populating a Scorecard template (e.g., `exceljs` or OOXML sheet XML patching via `jszip`), plus write clean multi-tab workbooks for Compliance Matrices and Coverage Audits.
   - **Outputs:** signed download URLs / Blob refs attached to the Playbook run and surfaced on the run detail page and Teams notification.

---

### Gap 3: Chunked Multi-Pass Extraction + Deterministic Coverage Verifier

**Current state:** `cursor-agent` runs as a single turn over a single prompt. On the 213-page LA County DPH RFP, single-pass prompting risks dropping critical mid-contract clauses (e.g., `p.57` actual-cost clawback, `p.91` `$100/day` liquidated damages, `p.112` 100% employer-paid benefits).

**Design:**
1. **Pass 1 — Section-Windowed `foreach` Extraction:**
   - Use Apex's existing `foreach` + `join` Playbook primitives (`src/server/services/playbookSteps/loopAdapters.ts`, `joinAdapter.ts`) over bounded page windows (e.g., 20–30 pages with 2-page overlap, grouped by detected RFP section: Main RFP, Sample Contract, SOW, Rate Tables, Exhibits).
   - Each chunk worker runs the pinned skill (`proposal-rfp-shred`) and emits strict JSON items: `{ id, category, ref, page, text, riskLevel, ownerBucket, confidence, exactQuote }`.
   - A `join` + consolidation `cursor-agent` step deduplicates cross-chunk items and resolves cross-references.
2. **Pass 2 — New Playbook step type: `deterministic-verify`:**
   - Pure code step (no LLM, zero hallucination risk) configured by a declarative rule pack carried on the execution spec (loaded from `harness-<dept>/checks/*.json` on App Service).
   - **Checks performed over 100% of `pages.jsonl`:**
     - **Page coverage check:** confirms every page `1..N` was assigned to at least one chunk and flags any low-text/OCR-risk pages.
     - **Keyword / clause sweep:** scans every page for high-risk patterns (`shall|must|mandatory`, `disqualif|non-responsive|reject`, `liquidated damages|penalty`, `insurance|additional insured|subrogation`, `invoice|net 30|waived`, `minimum wage|SB 525|prevailing wage`, `Exhibit|Attachment|Form`).
     - **Gap detection:** compares pages with high-risk hits against pages cited in Pass 1 extracted items. Any page with uncited `disqualifier`, `liquidated damages`, or `insurance` hits triggers an automatic **targeted rescue pass** on those exact pages before reaching the human gate.
     - **Cross-reference anomaly detector:** checks whether section references cited in the main RFP match the actual headings in attached contracts/appendices (the check that caught LA County's `6.6–6.8` vs. `6.5–6.7` numbering bug).
   - **Output:** `coverageAudit` JSON (pages scanned, hit counts, rescued pages, open warnings, anomalies) rendered directly in the review UI and exported as a tab in `Compliance_Matrix.xlsx`.

---

### Gap 4: Per-Item Confidence & Accept / Edit / Reject Gate UI

**Current state:** `src/client/components/PlaybookGateReviewPanel.tsx` and `src/server/services/playbookSteps/approvalGateAdapter.ts` only record a binary whole-run `{ decision: 'approved' | 'rejected' }` with no per-item review, inline editing, or rejection reasons.

**Design (preserving the single `suspendStepRun` / `resumeStepRun` engine invariant):**
1. **Schema addition (migration):** add `playbook_gate_item_reviews` table linked to `playbook_step_runs.id`:
   - `id`, `step_run_id`, `item_key`, `category`, `original_value` (jsonb), `edited_value` (jsonb nullable), `confidence` (`high | medium | low | needs_input`), `source_citation` (text), `disposition` (`pending | accepted | edited | rejected | missing_context`), `reason_code` (text nullable), `reason_note` (text nullable), `reviewed_by`, `reviewed_at`.
   - Add `rejection_reason` (text) and `review_summary` (jsonb) columns on `playbook_step_runs` (or gate decision payload) so the gate still resolves with one atomic conditional update when the reviewer clicks **Complete Review**.
2. **Department-owned approver pools:** extend `approvalGateAdapter.ts` / `playbookGateService.ts` so `approverPool` accepts project-scoped RBAC groups (e.g., `group:proposal-leads`, `group:proposal-finance-review`) instead of only hardcoded SDLC document pools (`prd`, `design_doc`).
3. **UI (`PlaybookGateReviewPanel.tsx`):**
   - When a suspended gate carries `reviewItems[]` in its step input, render a structured **Item Review Table** grouped by section (Triage Matrix, Scorecard Rows, High-Risk Traps, Compliance Matrix, Customer Questions):
     - Each row shows extracted value, **confidence badge**, clickable **PDF page citation**, and inline **Accept / Edit / Reject / Flag Missing Context** controls.
     - Rejecting or editing prompts a short reason chip (`Wrong page/quote`, `Outdated rule`, `Missing company doc`, `Nuance/tone`, `False positive`) + optional note.
     - Bulk "Accept all High-Confidence" button keeps review fast (2–3 minutes instead of 2 hours).
   - Submitting the gate passes the finalized edited JSON downstream to `export-template` and writes every edit/rejection/missing-context flag into `skillSignalService.ts`.

---

### Gap 5: Department `.cursor/rules/` Loading & Generalized Skill Learning

**Current state:**
- `src/server/services/chatHarness/areaProfiles.ts` and `cursorExecutionSpecification.ts` force `settingSources: []`, preventing `.cursor/rules/` and `AGENTS.md` from loading.
- `src/server/services/skillReplaySpec.ts` hardcodes `WORKFLOW_FOR_SUBJECT` to `prd` and `design_doc`. `skillMinedChecks.ts` and `skillPromotionService.ts` target single `SKILL.md` SDLC flows.

**Design:**
1. **Opt-in project settings per project/department:**
   - Allow `settingSources: ['project']` on `cursor-agent` Playbook steps and Chat areas when the project's pinned repository is marked `trustedHarnessRepo = true` in Postgres.
   - Resolve `.cursor/rules/*.mdc` and `AGENTS.md` from the pinned repo SHA on App Service and pass the resolved rule bundle explicitly on the V2 execution specification (satisfying `.cursor/rules/v2-worker-no-policy.mdc`).
   - Result: rules authored in `harness-proposals/.cursor/rules/` behave identically in Apex Playbooks, Apex Chat, Cloud Agents, and Cursor IDE.
2. **Generalized Skill Learning (`skillReplaySpec.ts`, `skillSignalService.ts`, `skillPromotionService.ts`):**
   - Add `'playbook_step'` as a first-class `SkillExperimentSubjectType` alongside `'prd'` and `'design_doc'`.
   - Capture signals from `playbook_gate_item_reviews` (`edited`, `rejected`, `missing_context`) tagged with `{ project, skillPath, skillSha256, playbookStepId, reasonCode }`.
   - **Replay against golden cases (`harness-proposals/replay-cases/`):** swap only `SKILL.md` (and/or `.cursor/rules/*.mdc`), run deterministic verifier + rubric judge against saved solicitation fixtures (`dph-rfp-2026-005`, `ccsd-26-01`, `nc-dental-ifb`, `ukg-excel-rfp`), and compare recall + citation accuracy before/after.
   - **Multi-file promotion PR:** allow `skillPromotionService.ts` to propose PRs touching `skills/<name>/SKILL.md`, `.cursor/rules/*.mdc`, or `context/*.md` in `harness-proposals`, gated by `CODEOWNERS` (Jessica Eblan) and previewed inside Apex with a plain-English diff view.

---

### Gap 6: Per-Department MCP Server Wiring (Responsive & Enterprise Tools)

**Current state:** `src/server/services/playbookMcpCapabilityService.ts` only registers `'repository-read-only'` (read) and `'ado-skills'` (write), and `assertCursorAgentsUseReadOnlyMcp` rejects any non-read MCP profile on `cursor-agent` steps at publish time.

**Design:**
1. **Project-scoped MCP registry table (`project_mcp_servers`):**
   - Columns: `id`, `project`, `server_key`, `display_name`, `transport` (`http-sse | streamable-http`), `endpoint_url`, `auth_secret_ref` (Key Vault secret name — never raw tokens in Postgres), `capability_mode` (`read | write`), `allowed_tools` (jsonb explicit allowlist), `max_response_chars` (int — enforces output trimming so raw API responses do not blow up token budgets), `enabled`.
2. **Publish-time safety preserved:**
   - Keep `assertCursorAgentsUseReadOnlyMcp` intact for un-gated `cursor-agent` steps: a `cursor-agent` step can only mount `read` MCP servers (e.g., `responsive-read` to search prior approved answers or check duplicate opportunities).
   - Any `write` MCP operation (e.g., `responsive-create-project` pushing the approved Compliance Matrix + Qual Sheet into Responsive) **must** execute in a dedicated post-gate `connector` or gated step sitting strictly **after** an `approval-gate`, preserving Apex's core rule that nothing mutates an external system without human approval.
3. **V2 worker contract:** App Service resolves allowed MCP server descriptors and short-lived scoped credentials into the execution specification; the worker enforces `allowed_tools` and `max_response_chars` trimming on every tool call.

---

## 4. End-to-End Proposal Front-End Intake Playbook (`Proposals` Pilot #1)

### Playbook Graph: `proposal-front-end-intake` (v1)

```mermaid
flowchart TD
  A["Trigger: Email / RecruitCare / Manual Upload"] --> B["Step 1: ingest-documents<br/>(PDF page index, OCR check, DOCX/XLSX parse)"]
  B --> C["Step 2: foreach window (25p + 2p overlap)<br/>cursor-agent: proposal-rfp-shred"]
  C --> D["Step 3: join + consolidate<br/>cursor-agent: deduplicate & cross-ref"]
  D --> E["Step 4: deterministic-verify<br/>(100% page audit, mandatory/LD/insurance sweep)"]
  E --> F{"Step 5: branch<br/>Uncited high-risk pages > 0?"}
  F -->|Yes| G["Step 5b: cursor-agent rescue pass<br/>(targeted on missed pages only)"]
  G --> H["Step 6: cursor-agent<br/>proposal-bid-qualification"]
  F -->|No| H
  H --> I["Step 7: approval-gate (per-item UI)<br/>Proposal Lead + Sales/Finance escalation flags"]
  I -->|Approved / Edited| J["Step 8: export-template<br/>Qual Sheet .docx + Scorecard .xlsx + Matrix .xlsx"]
  I -->|No-Bid / Rejected| K["Step 8b: notify<br/>Log No-Bid rationale + Skill Learning signal"]
  J --> L["Step 9: notify (Teams + In-App)<br/>+ optional Responsive MCP handoff"]
```

### Skills Created in `Proposals` Project Skill Library

| Skill (`project-skills/`) | Companion Files Loaded | Responsibility |
| --- | --- | --- |
| `proposal-rfp-shred` | `proposal-citation-rules.mdc`, `rfp-taxonomy.json` | Extract requirements, Pass/Fail MMRs, timelines, pricing/margin clauses, SLAs/LDs, insurance, required forms, and anomalies per page window with verbatim citations. |
| `proposal-compliance-verify` | `high-risk-patterns.json` | Configuration + rescue-pass prompt for uncited high-risk pages surfaced by `deterministic-verify`. |
| `proposal-bid-qualification` | `in-bounds-out-of-bounds.md`, `proposal-support-tiers.md`, `bid-scorecard-rubric-slg.json`, `bid-scorecard-rubric-es.json`, `copilot-prompt-matrix.md` | Apply 3-criteria Bid Parameter Matrix (`Needs Review` never counts as `Yes`), score solicitation-verifiable Scorecard rows with exact lookup strings, tag `[Needs Sales Input]` fields, prune answered boilerplate questions, and recommend 1 of 4 support tiers. |

### Deliverables Produced Per Run

1. **`{Solicitation}_Bid_Scorecard.xlsx`** — Populated copy of normalized SLG or ES Scorecard with intact live formulas (`E19/80`), projected min/max rating band, and `Evidence & Citations` tab.
2. **`{Solicitation}_Qual_Sheet_{SLG|ES}.docx`** — Native OOXML Word document matching Jessica's template, with citations, `[Needs Sales Input]` markers, insurance table, and pruned Customer Questions.
3. **`{Solicitation}_Compliance_Matrix.xlsx`** — Multi-tab workbook (`Compliance Matrix`, `Required Forms`, `Coverage Audit`, `Bid Parameter Triage`).
4. **Teams Adaptive Card & Apex Run Summary** — 48-hour urgent deadline callouts (like LA County's Dec 4 Q&A cutoff), top 5 contract/margin traps, support-tier recommendation, and direct download links.

---

## 5. Phased Implementation Plan

| Phase | Target Window | Scope | Exit Criteria |
| --- | --- | --- | --- |
| **Phase 0: Harness Setup & Missing Inputs** | Week 1 | Create `Department-Harness` ADO project + `harness-proposals` repo; register `Proposals` project in Apex; normalize Jessica's 4 templates (`.doc` -> `.docx`, fix `E19/68` -> `E19/80`, scrub `"Maxim"`); collect 3 missing items from Jessica (In-Bounds list, 4 Support Buckets, 1 gold-standard example). | `Proposals` project live in Apex with 4 golden solicitation fixtures in `replay-cases/`. |
| **Phase 1: Core Intake, Shred & Export (Gaps 2 & 3)** | Weeks 2–3 | Build `ingest-documents` step (PDF/DOCX/XLSX + OCR detection), chunked `foreach` shred + `deterministic-verify` step + rescue branch, and `export-template` (`.docx` + `.xlsx`). Author the 3 Proposal skills in Project Skill Library. | End-to-end Playbook run on all 4 starter-pack solicitations (`DPH 213p`, `CCSD 52p`, `NC 3-file IFB`, `UKG 6-tab XLSX`) with 100% page coverage audit and valid Word/Excel downloads. |
| **Phase 2: Review UI & Learning Loop (Gaps 4 & 5)** | Weeks 4–5 | Build `playbook_gate_item_reviews` + per-item Accept/Edit/Reject UI in `PlaybookGateReviewPanel.tsx`; enable `settingSources: ['project']` for trusted harness repos; extend `skillReplaySpec.ts` & `skillSignalService.ts` to `playbook_step`. | Proposal Team reviews live bids in Apex; edits/rejections flow into weekly Skill Learning replay & candidate PRs against `harness-proposals`. |
| **Phase 3: Connectors & Responsive MCP (Gaps 1 & 6)** | Weeks 6–7 | Add `email-intake` and `recruitcare-intake` inbound connectors; add `project_mcp_servers` registry and wire Responsive's MCP (after next week's Responsive demo confirms its tool surface & auth model). | Zero manual upload for standard email/RecruitCare bids; approved matrices hand off cleanly to Responsive. |

---

## 6. Success Metrics & Readiness Gates

- **Recall benchmark:** `>= 98%` recall on mandatory clauses, disqualifiers, LDs, insurance, and pricing traps across the 4 golden solicitation fixtures (`DPH`, `CCSD`, `NC IFB`, `UKG`), verified by `deterministic-verify` + Proposal Team audit.
- **Time saved:** Cut initial bid qualification + compliance matrix prep from **hours to <10 minutes** of human review per bid across 40–60 bids/week.
- **Harness maturity (Issue #303 readiness levels):**
  - *Learning (red):* `<10` reviewed bids or `<70%` unedited item acceptance.
  - *Reliable (yellow):* `>80%` acceptance for 2–3 weeks, zero regression on 4+ golden fixtures.
  - *Solution-ready (green):* `>90%` acceptance; ready to evaluate custom Year 2 workflows or Responsive Build vs. Renew at Month 8–9.

---

## 7. Open Dependencies Before Phase 1 Kickoff

1. **From Jessica Eblan (Proposal Team):**
   - In-Bounds / Out-of-Bounds service list (unlocks Scorecard `Q1`).
   - Definitions of the **4 Proposal Support Buckets** (unlocks automatic tier routing).
   - One completed **gold-standard Qual Sheet + Compliance Matrix** (calibrates column layout and detail depth).
   - Confirmation on whether to send the LA County DPH POC package to Sales/Finance before the **Dec 4, 2026 3:00 PM PST** Q&A cutoff.
2. **From Responsive Demo (Next Week):**
   - Exact MCP server transport, authentication model, and exposed read/write tools.
   - Annual contract cost & renewal terms (baseline for Month 8–9 Build vs. Renew check).
3. **From Engineering / IT:**
   - Provision `Department-Harness` ADO project + `harness-proposals` repo.
   - Confirm shared inbox / RecruitCare API access for Phase 3 inbound intake.
