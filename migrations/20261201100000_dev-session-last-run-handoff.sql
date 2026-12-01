-- Up Migration
--
-- Short handoff from the latest finished cloud agent run on a work item: its status, branch,
-- pull request, and the agent's last reply. The next run on the same item reads it.

ALTER TABLE dev_sessions ADD COLUMN IF NOT EXISTS last_run_handoff text;

-- Down Migration

ALTER TABLE dev_sessions DROP COLUMN IF EXISTS last_run_handoff;
