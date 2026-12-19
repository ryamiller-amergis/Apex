-- Up Migration

-- Request a Product (V1). Tables for intake, evaluation runs, proposal versions,
-- decisions, and ADO provisioning. Spec: design-docs/request-a-product.md

CREATE TABLE product_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_oid TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  requester_name TEXT NOT NULL,
  department TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (
    status IN (
      'draft',
      'submitted',
      'awaiting_requester_review',
      'changes_requested',
      'accepted',
      'declined'
    )
  ),
  answers JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- Client-generated key per submission attempt. NULL for drafts; NULLs do not collide.
  submission_intent_key TEXT,
  draft_revision INTEGER NOT NULL DEFAULT 0 CHECK (draft_revision >= 0),
  active_proposal_version_id UUID,
  submitted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_product_requests_submission_intent
  ON product_requests (submission_intent_key);
CREATE INDEX idx_product_requests_requester
  ON product_requests (requester_oid, created_at DESC);
CREATE INDEX idx_product_requests_status
  ON product_requests (status, created_at DESC);

CREATE TABLE product_request_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
  storage_path TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_product_request_attachments_request
  ON product_request_attachments (request_id);

CREATE TABLE product_request_evaluation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'running', 'draft_ready', 'clarification_needed', 'failed')
  ),
  input_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB,
  error_category TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_product_request_evaluation_runs_attempt
  ON product_request_evaluation_runs (request_id, attempt_number);

-- One working draft per request. Admin edits change this row only.
CREATE TABLE product_proposal_drafts (
  request_id UUID PRIMARY KEY REFERENCES product_requests (id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  content JSONB NOT NULL,
  source_evaluation_run_id UUID REFERENCES product_request_evaluation_runs (id) ON DELETE SET NULL,
  updated_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Sent versions. Rows are immutable after insert.
CREATE TABLE product_proposal_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  content JSONB NOT NULL,
  sent_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_product_proposal_versions_number
  ON product_proposal_versions (request_id, version_number);

CREATE FUNCTION product_proposal_versions_block_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'product_proposal_versions rows are immutable';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_product_proposal_versions_immutable
  BEFORE UPDATE ON product_proposal_versions
  FOR EACH ROW EXECUTE FUNCTION product_proposal_versions_block_update();

ALTER TABLE product_requests
  ADD CONSTRAINT fk_product_requests_active_version
  FOREIGN KEY (active_proposal_version_id)
  REFERENCES product_proposal_versions (id) ON DELETE SET NULL;

CREATE TABLE product_proposal_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  proposal_version_id UUID NOT NULL REFERENCES product_proposal_versions (id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('accepted', 'changes_requested', 'declined')),
  decided_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  comment TEXT,
  decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_product_proposal_decisions_comment CHECK (
    decision <> 'changes_requested' OR (comment IS NOT NULL AND length(trim(comment)) > 0)
  )
);

-- At most one accept per version (AGR-03). Change requests may repeat.
CREATE UNIQUE INDEX uq_product_proposal_decisions_one_accept
  ON product_proposal_decisions (proposal_version_id)
  WHERE decision = 'accepted';

-- One ADO provisioning operation per accepted version (ADO-03).
CREATE TABLE product_provisioning_operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  proposal_version_id UUID NOT NULL REFERENCES product_proposal_versions (id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (
    status IN ('creating_project', 'adding_members', 'complete', 'failed', 'creation_unknown')
  ),
  ado_project_id TEXT,
  ado_project_url TEXT,
  membership JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_error_category TEXT,
  created_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_product_provisioning_operations_version
  ON product_provisioning_operations (proposal_version_id);

-- Down Migration

DROP TABLE IF EXISTS product_provisioning_operations;
DROP TABLE IF EXISTS product_proposal_decisions;
ALTER TABLE IF EXISTS product_requests DROP CONSTRAINT IF EXISTS fk_product_requests_active_version;
DROP TRIGGER IF EXISTS trg_product_proposal_versions_immutable ON product_proposal_versions;
DROP FUNCTION IF EXISTS product_proposal_versions_block_update();
DROP TABLE IF EXISTS product_proposal_versions;
DROP TABLE IF EXISTS product_proposal_drafts;
DROP TABLE IF EXISTS product_request_evaluation_runs;
DROP TABLE IF EXISTS product_request_attachments;
DROP TABLE IF EXISTS product_requests;
