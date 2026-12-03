-- Up Migration

CREATE TABLE playbook_gate_item_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  step_run_id uuid NOT NULL REFERENCES playbook_step_runs(id) ON DELETE CASCADE,
  item_key text NOT NULL,
  category text NOT NULL DEFAULT 'general',
  label text NOT NULL,
  original_value jsonb NOT NULL,
  edited_value jsonb,
  confidence text NOT NULL DEFAULT 'medium',
  source_citation text,
  skill_path text,
  disposition text NOT NULL DEFAULT 'pending',
  reason_code text,
  reason_note text,
  reviewed_by text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_playbook_gate_item_reviews_step_key UNIQUE (step_run_id, item_key),
  CONSTRAINT playbook_gate_item_reviews_confidence_check
    CHECK (confidence IN ('high', 'medium', 'low', 'needs_input')),
  CONSTRAINT playbook_gate_item_reviews_disposition_check
    CHECK (disposition IN ('pending', 'accepted', 'edited', 'rejected', 'missing_context'))
);

CREATE INDEX idx_playbook_gate_item_reviews_step
  ON playbook_gate_item_reviews (step_run_id);
CREATE INDEX idx_playbook_gate_item_reviews_step_disposition
  ON playbook_gate_item_reviews (step_run_id, disposition);

-- Down Migration

DROP TABLE playbook_gate_item_reviews;
