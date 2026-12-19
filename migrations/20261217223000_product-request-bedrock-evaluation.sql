-- Up Migration
ALTER TABLE product_request_evaluation_runs
  ADD COLUMN bedrock_model_id text,
  ADD COLUMN started_at timestamptz;

CREATE INDEX idx_product_request_evaluation_runs_open
  ON product_request_evaluation_runs (created_at)
  WHERE status IN ('pending', 'running');

-- Down Migration
DROP INDEX idx_product_request_evaluation_runs_open;

ALTER TABLE product_request_evaluation_runs
  DROP COLUMN started_at,
  DROP COLUMN bedrock_model_id;
