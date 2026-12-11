-- Up Migration
-- Kept separately from input/output: Retry clears the output and re-resolves the input.
ALTER TABLE playbook_step_runs ADD COLUMN github_issue_receipts jsonb;

-- Down Migration
ALTER TABLE playbook_step_runs DROP COLUMN github_issue_receipts;
