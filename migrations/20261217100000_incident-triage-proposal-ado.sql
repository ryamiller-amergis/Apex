-- Up Migration

ALTER TABLE incident_triage_proposals
  ADD COLUMN IF NOT EXISTS ado_issue JSONB,
  ADD COLUMN IF NOT EXISTS ado_work_item JSONB;

COMMENT ON COLUMN incident_triage_proposals.ado_issue IS
  'Azure DevOps Production Issue Ask AI drafted for this incident. Null for a ServiceNow change.';

COMMENT ON COLUMN incident_triage_proposals.ado_work_item IS
  'The Azure DevOps work item created when the user confirmed the proposal (id and url).';

-- Down Migration

ALTER TABLE incident_triage_proposals
  DROP COLUMN IF EXISTS ado_work_item,
  DROP COLUMN IF EXISTS ado_issue;
