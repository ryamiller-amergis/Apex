-- Up Migration
-- Stands up the "Proposal Front-End Intake" Playbook for project Proposals, with everything it needs, so a
-- fresh environment has it after the pipeline's migrate step and nobody has to build it by hand.
--
-- What it creates, in dependency order. Each insert skips when the row already exists, so an
-- environment that already has its own copy keeps it:
--   1. Project skill settings for Proposals: repository Department-Harness/harness-proposals, branch main.
--      The Playbook reads its templates and checks from this repository.
--   2. Project Playbook Skill "proposal-bid-qualification" v1 with its 3 companion files.
--      The cursor-agent step runs this skill, and a graph names a skill by version id, so the
--      skill must exist before the Playbook that points at it.
--   3. Playbook "Proposal Front-End Intake" with published v1 and a retained draft v2, the same shape
--      publishing leaves behind (the draft number is the last published number plus one).
--   4. The Learning Harness workflow that runs this Playbook, linked to it.
--   5. Menu keys: appends playbooks and learning-harness to a saved Proposals menu row. A project
--      with no saved row already gets every default view, so nothing is written for it. Playbook
--      access also needs a platform admin (see withPlaybookModuleAccess in rbacService.ts).
--
-- Rows 1 to 4 are only inserted. Step 5 is the one UPDATE, and it only adds keys, never removes.
-- The whole seed skips, with a NOTICE, when the owner is not in app_users.
--
-- Published v1 carries no frozen agentPolicy. publishDraft freezes a policy of skill and bundle
-- SHA values at publish time, and the runtime re-checks it against the stored skill; with none
-- frozen, cursorAgentAdapter resolves the policy from the stored skill on each run. Publish the
-- retained draft from the UI when you want a frozen policy for this environment.
--
-- The graph is the local draft that already passed publish validation. Its ai_extract skillPath
-- is rebuilt from whichever published version of the skill this database holds.
--
-- Not created here, because a migration cannot: the files inside the Department-Harness/harness-proposals
-- repository (templates, checks, rules), the Azure DevOps access that reads them, and the
-- user_project_assignments that give non-admin users the project.

DO $seed_proposal_front_end_intake$
DECLARE
  v_owner CONSTANT text := '110b196f-3f0d-4890-969f-5571085039de';
  v_project CONSTANT text := 'Proposals';
  v_definition_id CONSTANT uuid := '56fa756b-d6d8-41c5-bb19-998d682a0e9b';
  v_skill_id uuid;
  v_skill_version_id uuid;
  v_linked_definition_id uuid;
  v_rows integer;
  v_graph jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_users WHERE oid = v_owner) THEN
    RAISE NOTICE 'Skipping Proposal Front-End Intake seed: owner % is not in app_users.', v_owner;
    RETURN;
  END IF;

  -- 1. Project skill settings. The column defaults fill the rest, as they do for a project
  -- registered in the UI. A project that already has a default repository keeps it.
  INSERT INTO project_skill_settings (
    id, project, skill_repo, skill_branch, skill_provider, friendly_name, is_default, updated_by
  )
  VALUES (
    '8c25acfc-a730-421b-bc70-d96cc2dd3a6c',
    v_project,
    'Department-Harness/harness-proposals',
    'main',
    'ado',
    'Proposal Team Harness',
    true,
    v_owner
  )
  ON CONFLICT DO NOTHING;

  -- 2. Project Playbook Skill.
  INSERT INTO project_playbook_skills (id, project, name, created_by)
  VALUES ('7a5fcee9-d1a1-42b9-b7c0-b603ffcbd82a', v_project, 'proposal-bid-qualification', v_owner)
  ON CONFLICT DO NOTHING;

  SELECT s.id INTO v_skill_id
  FROM project_playbook_skills s
  WHERE s.project = v_project
    AND lower(btrim(s.name)) = lower(btrim('proposal-bid-qualification'));

  INSERT INTO project_playbook_skill_versions (
    id, skill_id, version_number, content, skill_type, output_kind,
    content_sha256, bundle_sha256, status, created_by
  )
  VALUES (
    'cf759e92-7a05-43c0-8a9b-bc16739370bb',
    v_skill_id,
    1,
    E'---\r\n'
      || E'name: proposal-bid-qualification\r\n'
      || E'description: Applies Amergis Bid Parameter Decision Matrix, populates SLG/ES Bid Scorecard lookup answers, drafts the Qual Sheet, and prunes Customer Q&A to RFP-specific gaps.\r\n'
      || E'metadata:\n'
      || E'  apex:\n'
      || E'    skill-type: autonomous\n'
      || E'    output-kind: report@1\n'
      || E'playbook-capabilities: [project-rules]\r\n'
      || E'---\r\n'
      || E'\r\n'
      || E'# Proposal Bid Qualification\r\n'
      || E'\r\n'
      || E'## Objective\r\n'
      || E'Turn verified shredded RFP data into decision-ready qualification artifacts:\r\n'
      || E'1. **Bid Parameter Decision Matrix** (`Target Customer`, `Min 14 Days`, `$250K+ Annual Spread`).\r\n'
      || E'2. **Bid Scorecard Mapping** (exact lookup text strings for `amergis-bid-scorecard-slg.xlsx` or `amergis-bid-scorecard-es.xlsx` on solicitation-verifiable questions; leave Sales/Ops rows blank).\r\n'
      || E'3. **Qual Sheet Payload** (all sections + insurance table + `[Needs Sales/Ops Input]` tags).\r\n'
      || E'4. **Tailored Customer Q&A** (remove boilerplate already answered in the RFP; keep real gaps and drafting contradictions).\r\n'
      || E'\r\n'
      || E'## Rules\r\n'
      || E'1. Never count `Needs Review` as `Met`.\r\n'
      || E'2. Compute both the **auto-scored subtotal** and the **projected min/max range** given unanswered Sales/Ops rows (e.g., `26–66 / 80`, explicitly noting if Rating A is unreachable).\r\n'
      || E'3. Recommend one of the 4 Proposal Support Tiers (`context/proposal-support-tiers.md`).\r\n'
      || E'\r\n'
      || E'\r\n'
      || E'\r\n',
    'autonomous',
    'report@1',
    '4389674a108b2e3c7b75092627d49bed211db9d6ef8b1fe69a347f65d37613c3',
    '927fe1fa7f1a133cd53e327ff229fe7d34fb4e0ddb3aa9a84f1d6c6370c1922b',
    'published',
    v_owner
  )
  ON CONFLICT DO NOTHING;

  -- Companion files attach to the version row with this migration's id.
  INSERT INTO project_playbook_skill_files (id, version_id, file_name, content, classification)
  SELECT f.id::uuid, f.version_id::uuid, f.file_name, f.content, f.classification
  FROM (VALUES
    ('55f34366-58cb-4441-9ddb-62064b95858f', 'cf759e92-7a05-43c0-8a9b-bc16739370bb', 'in-bounds-out-of-bounds.md',
      E'# Amergis In-Bounds / Out-of-Bounds Service Scope\r\n'
      || E'\r\n'
      || E'> **Status:** Placeholder awaiting Jessica Eblan''s authoritative In-Bounds / Out-of-Bounds document.\r\n'
      || E'> Until populated, leave Scorecard Question 1 blank and mark `[Needs Sales Input — awaiting In-Bounds/Out-of-Bounds doc]`.\r\n'
      || E'\r\n'
      || E'## Expected Sections (to populate on receipt)\r\n'
      || E'- In-Bounds Core Healthcare & Educational Staffing Modalities\r\n'
      || E'- Conditional / Escalation Modalities (require Clinical/Legal/Finance sign-off)\r\n'
      || E'- Out-of-Bounds Services (automatic No-Bid unless Executive override)\r\n',
      'reference'),
    ('2cf6e9ef-3025-497c-a74a-a3ed0b19f31b', 'cf759e92-7a05-43c0-8a9b-bc16739370bb', 'proposal-support-tiers.md',
      E'# Proposal Support Buckets (4 Tiers)\r\n'
      || E'\r\n'
      || E'> **Status:** Placeholder awaiting Jessica Eblan''s formal 4-tier routing rules.\r\n'
      || E'> Until confirmed, recommend a provisional tier based on Bid Parameter Matrix + Scorecard projected range and mark `[Provisional Tier — confirm against formal 4-tier rubric]`.\r\n'
      || E'\r\n'
      || E'| Tier | Provisional Trigger | Support Level |\r\n'
      || E'| --- | --- | --- |\r\n'
      || E'| Tier 1 — Full Proposal Support | Rating A/B, 3/3 Matrix, high strategic value | Dedicated Proposal Manager + full shred + SME orchestration + Responsive build |\r\n'
      || E'| Tier 2 — Standard Support | Rating B/C, 2–3/3 Matrix | Standard compliance matrix + Responsive library draft |\r\n'
      || E'| Tier 3 — Light / Self-Service | Small/renewal/low-complexity bid | Pre-filled Qual Sheet + templated response pack |\r\n'
      || E'| Tier 4 — No-Bid / Decline | Rating D or <=1/3 Matrix or unmitigated Pass/Fail MMR fail | Documented No-Bid rationale + archive |\r\n',
      'reference'),
    ('8e46d915-1123-46ec-bead-ea6a0046292a', 'cf759e92-7a05-43c0-8a9b-bc16739370bb', 'proposal-triage-policy.md',
      E'---\r\n'
      || E'description: Amergis Proposal Team bid qualification triage and escalation rules\r\n'
      || E'alwaysApply: true\r\n'
      || E'---\r\n'
      || E'\r\n'
      || E'# Proposal Triage Policy\r\n'
      || E'\r\n'
      || E'Apply the 3-criteria **Bid Parameter Decision Matrix** on every incoming solicitation:\r\n'
      || E'\r\n'
      || E'1. **Target Customer:** Confirmed target SLG or Educational Services customer and relationship posture.\r\n'
      || E'2. **Minimum 14 Days to Submit:**\r\n'
      || E'   - `21+ days` -> Proceed\r\n'
      || E'   - `14–20 days` -> Team Lead review\r\n'
      || E'   - `<14 days` -> Director escalation\r\n'
      || E'   - Always call out earlier **Q&A / Intent-to-Bid / Pre-Bid Conference** cutoffs separately (especially cutoffs within 5 business days).\r\n'
      || E'3. **$250K+ Annual Spread:** Confirmed estimated annual spread of at least $250,000.\r\n'
      || E'\r\n'
      || E'## Decision Rule\r\n'
      || E'\r\n'
      || E'- **3/3 Met:** Proceed\r\n'
      || E'- **2/3 Met:** Discuss with Director\r\n'
      || E'- **<=1/3 Met:** No Bid (or escalate if remaining criteria are `Needs Review`)\r\n'
      || E'- **Strict invariant:** Never count `Needs Review` as `Met`. If internal Sales/Finance data is absent, mark `Needs Review` and emit explicit `[Needs Sales Input]` or `[Needs Finance Input]` tags.\r\n',
      'instruction')
  ) AS f(id, version_id, file_name, content, classification)
  WHERE EXISTS (
    SELECT 1 FROM project_playbook_skill_versions v WHERE v.id = 'cf759e92-7a05-43c0-8a9b-bc16739370bb'::uuid
  )
  ON CONFLICT DO NOTHING;

  -- 3. Playbook definition, published v1 and retained draft v2.
  SELECT v.id INTO v_skill_version_id
  FROM project_playbook_skill_versions v
  WHERE v.skill_id = v_skill_id
    AND v.status = 'published'
  ORDER BY v.version_number DESC
  LIMIT 1;

  IF v_skill_version_id IS NULL THEN
    RAISE NOTICE 'Skipping the Playbook: skill % has no published version.', 'proposal-bid-qualification';
  ELSE
    INSERT INTO playbook_definitions (id, project, name, description, created_by)
    VALUES (
      v_definition_id,
      v_project,
      'Proposal Front-End Intake',
      E'Upload solicitation files -> 100% page coverage audit -> AI Bid Qualification extraction -> Proposal Lead side-by-side review -> dynamic formula-preserving SLG Scorecard (.xlsx), Coverage Audit (.xlsx), and Qual Sheet (.docx).',
      v_owner
    )
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;

    IF v_rows = 0 THEN
      RAISE NOTICE 'Playbook "Proposal Front-End Intake" already exists in project %; leaving it unchanged.', v_project;
    ELSE
      -- Each node already carries its stepTypeVersion (all v1), so the published copy and the
      -- retained draft hold the same graph, as they do right after a publish.
      v_graph := replace(
        $proposal_graph$
{
  "edges": [
    {
      "to": "verify",
      "from": "ingest"
    },
    {
      "to": "ai_extract",
      "from": "verify"
    },
    {
      "to": "lead_review",
      "from": "ai_extract"
    },
    {
      "to": "export_matrix",
      "from": "lead_review"
    },
    {
      "to": "export_scorecard",
      "from": "export_matrix"
    },
    {
      "to": "export_qual",
      "from": "export_scorecard"
    },
    {
      "to": "notify_team",
      "from": "export_qual"
    }
  ],
  "nodes": [
    {
      "id": "ingest",
      "title": "Ingest Solicitation Package (PDF / DOCX / XLSX)",
      "config": {
        "files": "${input.files}",
        "windowSizePages": 25,
        "ocrMinCharsPerPage": 100,
        "windowOverlapPages": 2
      },
      "stepType": "ingest-documents",
      "stepTypeVersion": 1
    },
    {
      "id": "verify",
      "title": "Deterministic 100% Page Coverage Audit",
      "config": {
        "pages": "${steps.ingest.pages}",
        "patternsFilePath": "checks/high-risk-patterns.json",
        "ocrMinCharsPerPage": 100
      },
      "stepType": "deterministic-verify",
      "stepTypeVersion": 1
    },
    {
      "id": "ai_extract",
      "title": "AI Bid Qualification Extraction",
      "config": {
        "prompt": "Analyze the ingested solicitation document windows and deterministic high-risk findings below.\nExtract answers for the SLG Bid Scorecard fields grounded ONLY in the uploaded document text.\n\nCRITICAL OUTPUT FORMAT: End your response with a single ```json code block matching this exact schema:\n{\n  \"summaryMarkdown\": \"2-3 sentence executive qualification summary citing key pages\",\n  \"extractedFields\": {\n    \"<fieldKey>\": {\n      \"value\": \"<exact allowed option string or null if not stated in document>\",\n      \"origin\": \"found | missing_from_source\",\n      \"confidence\": \"high | medium | low\",\n      \"pageNum\": 1,\n      \"sectionRef\": \"<section heading>\",\n      \"verbatimQuote\": \"<exact 10-30 word verbatim quote copied from that page>\",\n      \"reasoning\": \"<1 concise sentence explaining why this option was chosen>\"\n    }\n  }\n}\n\nFIELDS TO EVALUATE (use exact option strings verbatim — never invent options):\n- core_service_offering (D8): [\"Green\", \"Yellow\", \"Red\"] (set missing_from_source if document is general T&Cs with no scope of services)\n- liquidated_damages (D9): [\"No, penalties for non-performance\", \"Yes, there are penalties for non-performance\"]\n- subcontractor_requirement (D10): [\"No requirement\", \"Yes requirement but good faith effort option \", \"Optional, but 10% or less of total evaluation scoring at risk\", \"Optional, but 11% or higher of total evaluation scoring at risk\", \"Yes requirement \"]\n- award_structure (D11): [\"Multi but currently 1st tier supplier\", \"Multi but no preference determined\", \"Multi and we’re unaware of customer’s tier structure or Amergis’s placement\", \"Single Award\", \"Award will result in Amergis being added onto a preferred vendor list\"]\n- key_personnel_resumes (D15): [\"No requirement\", \"Yes, there is a requirement and we have identified the full team and have all resumes on hand\", \"Yes, there is a requirement and we have identified the full team but will need to collect resumes\", \"Yes, there is a requirement and we have not identified the full team but have some resumes\", \"Yes, there is a requirement and we have not identified the full team, therefore have no resumes\"]\n- submission_timeframe (D17): [\"21 + days (over 3 weeks)\", \"14 – 20 days (between 2-3 weeks)\", \"7 – 13 days (between 1-2 weeks)\", \"4-6 days\", \"0-3 days\"]\n- pricing_primary_factor (D18): [\"No\", \"Yes\"]\n\nALWAYS leave Sales & Ops fields (anticipated_annual_spread, customer_relationship, incumbent_intelligence, admin_requirements_met) as {\"value\": null, \"origin\": \"missing_from_source\"} — never guess internal Sales/Finance/Ops answers.\n\n--- DETERMINISTIC HIGH-RISK FINDINGS ---\n${steps.verify.uncitedHighRiskPages}\n\n--- INGESTED DOCUMENT WINDOWS ---\n${steps.ingest.windows}",
        "skillPath": "__PROJECT_SKILL_PATH__",
        "mcpProfile": "repository-read-only"
      },
      "stepType": "cursor-agent",
      "stepTypeVersion": 1
    },
    {
      "id": "lead_review",
      "title": "Proposal Lead Qualification Review",
      "config": {
        "body": "Ingested **${steps.ingest.totalFiles}** file(s) across **${steps.ingest.totalPages}** pages (**${steps.ingest.scannedCandidateCount}** OCR-risk pages; **${steps.verify.uncitedHighRiskCount}** high-risk pages). Review AI-extracted scorecard answers and Sales/Ops inputs, then approve to export deliverables.",
        "subject": "Approve Proposal Qualification Pack & Export Deliverables",
        "notifyApprovers": false
      },
      "stepType": "approval-gate",
      "stepTypeVersion": 1
    },
    {
      "id": "export_matrix",
      "title": "Export Coverage Audit Workbook (.xlsx)",
      "config": {
        "format": "xlsx",
        "sheets": [
          {
            "name": "Coverage Audit",
            "rows": "${steps.verify.auditRows}",
            "headers": [
              "Audit Check",
              "Deterministic Result",
              "Pages / Scope",
              "Notes"
            ]
          }
        ],
        "fileName": "Coverage_Audit.xlsx"
      },
      "stepType": "export-template",
      "stepTypeVersion": 1
    },
    {
      "id": "export_scorecard",
      "title": "Export Formula-Preserving SLG Bid Scorecard (.xlsx)",
      "config": {
        "format": "xlsx",
        "fileName": "Bid_Scorecard_SLG.xlsx",
        "cellUpdates": "${steps.lead_review.cellUpdates}",
        "templatePath": "templates/amergis-bid-scorecard-slg.xlsx"
      },
      "stepType": "export-template",
      "stepTypeVersion": 1
    },
    {
      "id": "export_qual",
      "title": "Export Qualification Sheet (.docx)",
      "config": {
        "title": "SLG Qualification Sheet",
        "format": "docx",
        "fileName": "Qual_Sheet_SLG.docx",
        "sections": [
          {
            "table": {
              "rows": [
                [
                  "Source Files Ingested",
                  "${steps.ingest.totalFiles}"
                ],
                [
                  "Total Pages Scanned",
                  "${steps.ingest.totalPages}"
                ],
                [
                  "OCR-Risk Pages Flagged",
                  "${steps.ingest.scannedCandidateCount}"
                ],
                [
                  "High-Risk Pages Flagged",
                  "${steps.verify.uncitedHighRiskCount}"
                ]
              ],
              "headers": [
                "Field",
                "Value"
              ]
            },
            "heading": "1. Opportunity Overview"
          },
          {
            "heading": "2. Human Review Outcome",
            "paragraphs": [
              "Proposal Lead decision: ${steps.lead_review.decision}.",
              "Download Coverage_Audit.xlsx and Bid_Scorecard_SLG.xlsx for full page citations and live calculated scorecard points."
            ]
          }
        ],
        "subtitle": "Generated by Apex Learning Harness from Department-Harness/harness-proposals"
      },
      "stepType": "export-template",
      "stepTypeVersion": 1
    },
    {
      "id": "notify_team",
      "title": "Notify Proposal Team Deliverables Ready",
      "config": {
        "body": "Coverage audit, SLG Bid Scorecard (.xlsx), and Qualification Sheet (.docx) are ready on the Playbook run page.",
        "title": "Proposal Qualification Pack Ready for Download"
      },
      "stepType": "notify",
      "stepTypeVersion": 1
    }
  ]
}
        $proposal_graph$,
        '__PROJECT_SKILL_PATH__',
        'project-skills/' || v_skill_version_id::text || '/SKILL.md'
      )::jsonb;

      INSERT INTO playbook_definition_versions (
        definition_id, version_number, graph, status, published_by, published_at
      )
      VALUES (v_definition_id, 1, v_graph, 'published', v_owner, now());

      INSERT INTO playbook_definition_versions (definition_id, version_number, graph, status)
      VALUES (v_definition_id, 2, v_graph, 'draft');
    END IF;
  END IF;

  -- 4. Learning Harness workflow, linked to whichever Playbook of this name the project has.
  SELECT d.id INTO v_linked_definition_id
  FROM playbook_definitions d
  WHERE d.project = v_project
    AND lower(btrim(d.name)) = lower(btrim('Proposal Front-End Intake'));

  INSERT INTO harness_workflows (
    id, project, name, description, mode, playbook_definition_id, skill_path,
    repo_context_paths, mcp_server_ids, promptfoo_suite_path, promptfoo_assertions,
    review_blueprint, created_by
  )
  SELECT
    '6dbb3671-3bc9-4159-b273-106ec958de65'::uuid,
    v_project,
    'Proposal Front-End Intake',
    E'Ingest solicitation PDFs/DOCX, verify compliance clauses & SLG Bid Scorecard facts side-by-side against source pages, capture Sales-only inputs, and export populated deliverables.',
    'document-validation',
    v_linked_definition_id,
    'skills/proposal-bid-qualification/SKILL.md',
    $wf_context$
[
  ".cursor/rules/proposals-grounding.mdc",
  "checks/rfp-verify-patterns.json",
  "context/slg-scorecard-guide.md"
]
    $wf_context$::jsonb,
    $wf_mcp$
[]
    $wf_mcp$::jsonb,
    NULL,
    $wf_assertions$
[
  {
    "id": "req-cit",
    "type": "required-citations",
    "description": "Every extracted RFP fact cites an exact source page"
  },
  {
    "id": "opt-check",
    "type": "allowed-options",
    "description": "Scorecard dropdown selections match template options"
  },
  {
    "id": "no-uncited-crit",
    "type": "no-uncited-critical",
    "description": "Critical risk findings (Living Wage, LD, bonding) include verbatim citations"
  }
]
    $wf_assertions$::jsonb,
    $wf_blueprint$
{
  "fields": [
    {
      "label": "In-Bounds / Core Service Offering (D8)",
      "options": [
        "Green",
        "Yellow",
        "Red"
      ],
      "section": "Solicitation Facts",
      "fieldKey": "core_service_offering",
      "inputType": "select",
      "exportTarget": {
        "cell": "D8",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Verify whether the requested services are In-Bounds (Green), Conditional (Yellow), or Out-of-Bounds (Red)."
    },
    {
      "label": "Penalties / Liquidated Damages (D9)",
      "options": [
        "No, penalties for non-performance",
        "Yes, there are penalties for non-performance"
      ],
      "section": "Solicitation Facts",
      "fieldKey": "liquidated_damages",
      "inputType": "select",
      "exportTarget": {
        "cell": "D9",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Check solicitation terms for liquidated damages, service credits, or non-performance penalties."
    },
    {
      "label": "Subcontractor / MBE / DBE / WBE Requirement (D10)",
      "options": [
        "No requirement",
        "Yes requirement but good faith effort option ",
        "Optional, but 10% or less of total evaluation scoring at risk",
        "Optional, but 11% or higher of total evaluation scoring at risk",
        "Yes requirement "
      ],
      "section": "Solicitation Facts",
      "fieldKey": "subcontractor_requirement",
      "inputType": "select",
      "exportTarget": {
        "cell": "D10",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Check for mandatory or scored MBE/DBE/WBE/HUB/SBE subcontracting goals."
    },
    {
      "label": "Single Award vs. Multiple Award (D11)",
      "options": [
        "Multi but currently 1st tier supplier",
        "Multi but no preference determined",
        "Multi and we’re unaware of customer’s tier structure or Amergis’s placement",
        "Single Award",
        "Award will result in Amergis being added onto a preferred vendor list"
      ],
      "section": "Solicitation Facts",
      "fieldKey": "award_structure",
      "inputType": "select",
      "exportTarget": {
        "cell": "D11",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Confirm whether the solicitation specifies Single Award or Multiple Award."
    },
    {
      "label": "Key Personnel Resumes Requirement (D15)",
      "options": [
        "No requirement",
        "Yes, there is a requirement and we have identified the full team and have all resumes on hand",
        "Yes, there is a requirement and we have identified the full team but will need to collect resumes",
        "Yes, there is a requirement and we have not identified the full team but have some resumes",
        "Yes, there is a requirement and we have not identified the full team, therefore have no resumes"
      ],
      "section": "Solicitation Facts",
      "fieldKey": "key_personnel_resumes",
      "inputType": "select",
      "exportTarget": {
        "cell": "D15",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Check whether the solicitation requires resumes for Key Personnel / Program Management."
    },
    {
      "label": "Timeframe Until Proposal Due Date (D17)",
      "options": [
        "21 + days (over 3 weeks)",
        "14 – 20 days (between 2-3 weeks)",
        "7 – 13 days (between 1-2 weeks)",
        "4-6 days",
        "0-3 days"
      ],
      "section": "Solicitation Facts",
      "fieldKey": "submission_timeframe",
      "inputType": "select",
      "exportTarget": {
        "cell": "D17",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Verify submission deadline from solicitation cover/schedule and select days remaining."
    },
    {
      "label": "Is Pricing a Primary Evaluation Factor (>30%)? (D18)",
      "options": [
        "No",
        "Yes"
      ],
      "section": "Solicitation Facts",
      "fieldKey": "pricing_primary_factor",
      "inputType": "select",
      "exportTarget": {
        "cell": "D18",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Check evaluation weights to see whether Pricing exceeds 30% or is LPTA."
    },
    {
      "label": "Anticipated Annual Spread (D12)",
      "options": [
        "1 million +",
        "500k – 999k",
        "250k – 499k",
        "100k – 250k",
        "Unknown"
      ],
      "section": "Sales & Ops Context",
      "fieldKey": "anticipated_annual_spread",
      "inputType": "select",
      "exportTarget": {
        "cell": "D12",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Not in RFP — confirm anticipated annual spread with Sales/Finance."
    },
    {
      "label": "Active Favorable Customer Relationship (D13)",
      "options": [
        "Yes, our relationship is favorable and our contact is directly involved in the evaluation process ",
        "Yes, our relationship is favorable but our contact is not directly involved in the evaluation process ",
        "Yes our relationship is favorable but we don’t know if our contact is directly involved in the evaluation process ",
        "No active relationship",
        "No, the relationship we have is not favorable"
      ],
      "section": "Sales & Ops Context",
      "fieldKey": "customer_relationship",
      "inputType": "select",
      "exportTarget": {
        "cell": "D13",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Not in RFP — select current Amergis relationship with this agency."
    },
    {
      "label": "Pre-Bid Knowledge & Incumbent Position (D14)",
      "options": [
        "Yes, we are the sole provider and the customer is highly satisfied with our services. We helped shape the current solicitation/",
        "Yes, we understand the customer needs and have proven success in overcoming similar challenges",
        "Yes, new program; no incumbent",
        "Yes, we were tracking the solicitation but have limited pre-bid intelligence",
        "No, pre-bid intelligence on performance challenges; incumbent is  favored"
      ],
      "section": "Sales & Ops Context",
      "fieldKey": "incumbent_intelligence",
      "inputType": "select",
      "exportTarget": {
        "cell": "D14",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Not in RFP — confirm pre-bid knowledge and incumbent intelligence with Sales."
    },
    {
      "label": "Administrative Requirements Met (Licensure / Reg) (D16)",
      "options": [
        "Yes, we currently meet appropriate administrative requirements",
        "Yes, partially, but willing to commit to meeting all by required time",
        "No, but willing to commit to meeting all by required time",
        "No but we will fill to the best of our ability",
        "No and will not invest in new resources for this opportunity"
      ],
      "section": "Sales & Ops Context",
      "fieldKey": "admin_requirements_met",
      "inputType": "select",
      "exportTarget": {
        "cell": "D16",
        "sheet": "Gov Scorecard",
        "deliverableId": "scorecard"
      },
      "defaultMissingPrompt": "Confirm licensure, registration, and administrative readiness with Ops/Legal."
    }
  ],
  "templatePath": "templates/amergis-bid-scorecard-slg.xlsx",
  "defaultViewKind": "sheet",
  "deliverableTitle": "SLG Bid Scorecard & Solicitation Review"
}
    $wf_blueprint$::jsonb,
    'seed:learning-harness'
  WHERE NOT EXISTS (
    SELECT 1 FROM harness_workflows w
    WHERE w.project = v_project AND lower(btrim(w.name)) = lower(btrim('Proposal Front-End Intake'))
  )
  ON CONFLICT DO NOTHING;

  -- 5. Menu keys, only on a saved row. Adds, never removes.
  UPDATE project_menu_settings
  SET enabled_views = enabled_views || '["playbooks"]'::jsonb, updated_at = now()
  WHERE project = v_project AND NOT enabled_views @> '["playbooks"]'::jsonb;

  UPDATE project_menu_settings
  SET enabled_views = enabled_views || '["learning-harness"]'::jsonb, updated_at = now()
  WHERE project = v_project AND NOT enabled_views @> '["learning-harness"]'::jsonb;
END
$seed_proposal_front_end_intake$;

-- Down Migration
-- Removes only the rows this migration owns, by id. The menu keys stay, because the migration
-- cannot tell whether an admin added them first. A Playbook that has a run is kept, because
-- playbook_runs restricts deletion of the version a run pinned, and its skill and settings stay
-- with it.

DELETE FROM harness_workflows
WHERE id = '6dbb3671-3bc9-4159-b273-106ec958de65'::uuid;

DELETE FROM playbook_definitions d
WHERE d.id = '56fa756b-d6d8-41c5-bb19-998d682a0e9b'::uuid
  AND NOT EXISTS (
    SELECT 1
    FROM playbook_runs r
    JOIN playbook_definition_versions v ON v.id = r.definition_version_id
    WHERE v.definition_id = d.id
  );

-- Skill versions and files cascade from the skill row.
DELETE FROM project_playbook_skills
WHERE id = '7a5fcee9-d1a1-42b9-b7c0-b603ffcbd82a'::uuid
  AND NOT EXISTS (
    SELECT 1 FROM playbook_definitions WHERE id = '56fa756b-d6d8-41c5-bb19-998d682a0e9b'::uuid
  );

DELETE FROM project_skill_settings
WHERE id = '8c25acfc-a730-421b-bc70-d96cc2dd3a6c'::uuid
  AND NOT EXISTS (
    SELECT 1 FROM playbook_definitions WHERE id = '56fa756b-d6d8-41c5-bb19-998d682a0e9b'::uuid
  );
