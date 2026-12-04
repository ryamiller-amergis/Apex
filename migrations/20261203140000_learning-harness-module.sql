-- Up Migration
-- Learning Harness module tables (multi-department workflows, side-by-side document/reference
-- reviews, durable human field corrections, golden training examples, and Promptfoo eval runs).

CREATE TABLE IF NOT EXISTS harness_workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  mode TEXT NOT NULL DEFAULT 'document-validation'
    CHECK (mode IN ('document-validation', 'qa-grounding', 'rubric-audit')),
  playbook_definition_id UUID REFERENCES playbook_definitions(id) ON DELETE SET NULL,
  skill_path TEXT,
  repo_context_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  mcp_server_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  promptfoo_suite_path TEXT,
  promptfoo_assertions JSONB NOT NULL DEFAULT '[]'::jsonb,
  review_blueprint JSONB,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harness_workflows_project
  ON harness_workflows (project, updated_at DESC);

CREATE TABLE IF NOT EXISTS harness_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project TEXT NOT NULL,
  workflow_id UUID REFERENCES harness_workflows(id) ON DELETE SET NULL,
  playbook_run_id UUID REFERENCES playbook_runs(id) ON DELETE CASCADE,
  gate_step_run_id UUID REFERENCES playbook_step_runs(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  review_package JSONB NOT NULL,
  finalized_payload JSONB,
  promptfoo_summary JSONB,
  reviewed_by TEXT,
  reviewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_harness_reviews_gate_step UNIQUE (gate_step_run_id)
);

CREATE INDEX IF NOT EXISTS idx_harness_reviews_project_status
  ON harness_reviews (project, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_harness_reviews_run
  ON harness_reviews (playbook_run_id);

CREATE TABLE IF NOT EXISTS harness_field_corrections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id UUID NOT NULL REFERENCES harness_reviews(id) ON DELETE CASCADE,
  view_id TEXT NOT NULL,
  field_key TEXT NOT NULL,
  label TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'found'
    CHECK (origin IN ('found', 'missing_from_source')),
  ai_value JSONB,
  human_value JSONB,
  action TEXT NOT NULL
    CHECK (action IN ('confirmed', 'edited', 'filled', 'flagged_wrong', 'missing_context')),
  reason_code TEXT,
  reason_note TEXT,
  confidence TEXT
    CHECK (confidence IS NULL OR confidence IN ('high', 'medium', 'low')),
  citation JSONB,
  skill_path TEXT,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harness_field_corrections_review
  ON harness_field_corrections (review_id, created_at ASC);

CREATE TABLE IF NOT EXISTS harness_training_examples (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project TEXT NOT NULL,
  workflow_id UUID REFERENCES harness_workflows(id) ON DELETE SET NULL,
  source_review_id UUID REFERENCES harness_reviews(id) ON DELETE SET NULL,
  mode TEXT NOT NULL DEFAULT 'document-validation'
    CHECK (mode IN ('document-validation', 'qa-grounding', 'rubric-audit')),
  title TEXT NOT NULL,
  input_summary TEXT NOT NULL,
  input_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  expected_output JSONB NOT NULL DEFAULT '{}'::jsonb,
  reference_citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  assertions JSONB NOT NULL DEFAULT '[]'::jsonb,
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harness_training_examples_project
  ON harness_training_examples (project, created_at DESC);

CREATE TABLE IF NOT EXISTS harness_eval_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project TEXT NOT NULL,
  workflow_id UUID REFERENCES harness_workflows(id) ON DELETE SET NULL,
  review_id UUID REFERENCES harness_reviews(id) ON DELETE SET NULL,
  engine TEXT NOT NULL DEFAULT 'promptfoo'
    CHECK (engine IN ('promptfoo')),
  suite_ref TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('passed', 'failed')),
  total_checks INTEGER NOT NULL DEFAULT 0,
  passed_checks INTEGER NOT NULL DEFAULT 0,
  pass_rate NUMERIC(5, 2) NOT NULL DEFAULT 0,
  results JSONB NOT NULL DEFAULT '[]'::jsonb,
  triggered_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harness_eval_runs_project
  ON harness_eval_runs (project, created_at DESC);

-- Down Migration
DROP TABLE IF EXISTS harness_eval_runs;
DROP TABLE IF EXISTS harness_training_examples;
DROP TABLE IF EXISTS harness_field_corrections;
DROP TABLE IF EXISTS harness_reviews;
DROP TABLE IF EXISTS harness_workflows;
