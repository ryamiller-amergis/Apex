-- Add ServiceNow workbench fields (assignee, ADO link, close templates, default ADO assignee)
ALTER TABLE incident_triage_incidents
  ADD COLUMN IF NOT EXISTS assigned_to_sys_id TEXT,
  ADD COLUMN IF NOT EXISTS assigned_to_name TEXT,
  ADD COLUMN IF NOT EXISTS ado_work_item_id INTEGER,
  ADD COLUMN IF NOT EXISTS ado_work_item_url TEXT;

CREATE INDEX IF NOT EXISTS idx_incident_triage_incidents_project_assignee
  ON incident_triage_incidents (project, assigned_to_name);

ALTER TABLE incident_triage_settings
  ADD COLUMN IF NOT EXISTS close_templates JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS ado_production_issue_assignee TEXT;
