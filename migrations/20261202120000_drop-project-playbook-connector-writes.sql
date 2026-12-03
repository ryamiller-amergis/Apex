-- Up Migration
--
-- Connector write operations no longer use a per-project Skill Library allow-list.
-- Every write operation in PLAYBOOK_CONNECTORS remains gated by an upstream approval
-- gate in the Playbook graph and by Playbook RBAC.

DROP TABLE IF EXISTS project_playbook_connector_writes;

-- Down Migration

CREATE TABLE IF NOT EXISTS project_playbook_connector_writes (
  project text NOT NULL,
  integration text NOT NULL,
  operation text NOT NULL,
  enabled_by text NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project, integration, operation),
  CONSTRAINT project_playbook_connector_writes_project_not_blank CHECK (length(btrim(project)) > 0),
  CONSTRAINT project_playbook_connector_writes_integration_not_blank CHECK (length(btrim(integration)) > 0),
  CONSTRAINT project_playbook_connector_writes_operation_not_blank CHECK (length(btrim(operation)) > 0)
);
