-- Up Migration
-- Leave legacy V2 suggestions with a null model. Only new edits join the Bedrock queue.
ALTER TABLE product_proposal_suggestions
  ADD COLUMN bedrock_model_id text,
  ADD COLUMN started_at timestamptz,
  ADD COLUMN context_evaluation_id uuid REFERENCES product_request_evaluation_runs(id) ON DELETE SET NULL;

CREATE INDEX idx_product_proposal_suggestions_pending
  ON product_proposal_suggestions (created_at) WHERE status = 'pending';

-- Down Migration
DROP INDEX idx_product_proposal_suggestions_pending;
ALTER TABLE product_proposal_suggestions
  DROP COLUMN context_evaluation_id,
  DROP COLUMN started_at,
  DROP COLUMN bedrock_model_id;
