-- Up Migration

CREATE TABLE IF NOT EXISTS incident_triage_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id UUID NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
  incident_id UUID NOT NULL REFERENCES incident_triage_incidents(id) ON DELETE CASCADE,
  fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  work_note TEXT,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  created_by TEXT,
  decided_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  CONSTRAINT incident_triage_proposals_status_check
    CHECK (status IN ('pending', 'applied', 'discarded', 'failed'))
);

CREATE INDEX IF NOT EXISTS idx_incident_triage_proposals_thread
  ON incident_triage_proposals(thread_id, created_at);

COMMENT ON TABLE incident_triage_proposals IS
  'A ServiceNow change Ask AI proposed for one incident. Nothing changes in ServiceNow until the user confirms it in the chat.';

-- Down Migration

DROP TABLE IF EXISTS incident_triage_proposals;
