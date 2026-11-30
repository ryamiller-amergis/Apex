-- Up Migration: sync in-app changelog banner to 1.44.0

INSERT INTO app_settings (key, value, updated_at)
VALUES ('current_changelog_version', '1.44.0', now())
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value,
    updated_at = EXCLUDED.updated_at;

-- Down Migration
-- DELETE FROM app_settings WHERE key = 'current_changelog_version';