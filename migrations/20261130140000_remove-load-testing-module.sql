-- Up Migration: Remove Load Testing module (tables, RBAC, menu, skill workflow)

DELETE FROM project_skill_workflow_settings
WHERE workflow = 'load_test_generation';

UPDATE project_menu_settings
SET enabled_views = enabled_views - 'load-tests',
    updated_at    = now()
WHERE enabled_views @> '["load-tests"]'::jsonb;

DELETE FROM app_role_permissions
WHERE permission_id IN (
  SELECT id FROM app_permissions WHERE key IN ('load-test:view', 'load-test:run', 'load-test:manage')
);

DELETE FROM app_permissions
WHERE key IN ('load-test:view', 'load-test:run', 'load-test:manage');

DROP TABLE IF EXISTS load_test_run;
DROP TABLE IF EXISTS load_test;
DROP TABLE IF EXISTS load_test_target;

-- Down Migration
-- Module removal is not reversible from SQL alone.