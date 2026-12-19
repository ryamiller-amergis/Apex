-- Up Migration

-- Request a Product (V1). Evaluation run detail, clarification and decline messages,
-- AI edit suggestions for the working draft, and ADO provisioning detail.
-- Spec: design-docs/request-a-product.md

ALTER TABLE product_request_evaluation_runs
  ADD COLUMN requested_by TEXT REFERENCES app_users (oid) ON DELETE RESTRICT,
  ADD COLUMN allow_file_text BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN failure_detail TEXT;

CREATE INDEX idx_product_request_evaluation_runs_request
  ON product_request_evaluation_runs (request_id, attempt_number DESC);

-- Clarification questions and replies, and the decline reason shown to the requester.
CREATE TABLE product_request_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  author_oid TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('clarification_question', 'clarification_reply', 'decline_reason')),
  body TEXT NOT NULL CHECK (length(trim(body)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_product_request_messages_request
  ON product_request_messages (request_id, created_at);

-- AI edit suggestions for the working draft. The id is also the V2 run id.
-- A suggestion applies only while the draft is still at base_revision.
CREATE TABLE product_proposal_suggestions (
  id UUID PRIMARY KEY,
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  instruction TEXT NOT NULL CHECK (length(trim(instruction)) > 0),
  base_revision INTEGER NOT NULL CHECK (base_revision >= 1),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'ready', 'failed', 'applied', 'discarded', 'stale')
  ),
  content JSONB,
  failure_detail TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX idx_product_proposal_suggestions_request
  ON product_proposal_suggestions (request_id, created_at DESC);

ALTER TABLE product_provisioning_operations
  ADD COLUMN project_name TEXT,
  ADD COLUMN ado_organization TEXT,
  ADD COLUMN ado_operation_id TEXT;

-- Down Migration

ALTER TABLE IF EXISTS product_provisioning_operations
  DROP COLUMN IF EXISTS ado_operation_id,
  DROP COLUMN IF EXISTS ado_organization,
  DROP COLUMN IF EXISTS project_name;
DROP TABLE IF EXISTS product_proposal_suggestions;
DROP TABLE IF EXISTS product_request_messages;
DROP INDEX IF EXISTS idx_product_request_evaluation_runs_request;
ALTER TABLE IF EXISTS product_request_evaluation_runs
  DROP COLUMN IF EXISTS failure_detail,
  DROP COLUMN IF EXISTS allow_file_text,
  DROP COLUMN IF EXISTS requested_by;
