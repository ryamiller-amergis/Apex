-- Up Migration

ALTER TABLE product_proposal_drafts
  ADD COLUMN planning_rates JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE product_proposal_history (
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  content JSONB NOT NULL,
  planning_rates JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  updated_by TEXT NOT NULL REFERENCES app_users (oid) ON DELETE RESTRICT,
  PRIMARY KEY (request_id, revision)
);

CREATE FUNCTION snapshot_product_proposal_draft() RETURNS trigger AS $$
BEGIN
  INSERT INTO product_proposal_history
    (request_id, revision, content, planning_rates, updated_at, updated_by)
  VALUES
    (OLD.request_id, OLD.revision, OLD.content, OLD.planning_rates, OLD.updated_at, OLD.updated_by);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_snapshot_product_proposal_draft
  AFTER UPDATE ON product_proposal_drafts
  FOR EACH ROW WHEN (OLD.revision IS DISTINCT FROM NEW.revision)
  EXECUTE FUNCTION snapshot_product_proposal_draft();

CREATE TABLE product_request_canvases (
  request_id UUID NOT NULL REFERENCES product_requests (id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app_users (oid) ON DELETE CASCADE,
  evaluation_id UUID REFERENCES product_request_evaluation_runs (id) ON DELETE CASCADE,
  -- On PostgreSQL 14, a nullable unique column would allow duplicate pre-evaluation canvases.
  evaluation_key TEXT GENERATED ALWAYS AS (COALESCE(evaluation_id::text, '')) STORED,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  -- The canvas ID hashes the serialized brief. JSONB would change its key order.
  canvas JSON NOT NULL,
  PRIMARY KEY (request_id, user_id, evaluation_key, revision)
);

-- Down Migration

DROP TABLE IF EXISTS product_request_canvases;
DROP TRIGGER IF EXISTS trg_snapshot_product_proposal_draft ON product_proposal_drafts;
DROP FUNCTION IF EXISTS snapshot_product_proposal_draft();
DROP TABLE IF EXISTS product_proposal_history;
ALTER TABLE product_proposal_drafts DROP COLUMN IF EXISTS planning_rates;
