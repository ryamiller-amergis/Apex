-- Personal events on Agent Home (per user, per project)

CREATE TABLE IF NOT EXISTS home_personal_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL,
  project TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT home_personal_events_ends_after_start CHECK (ends_at >= starts_at),
  CONSTRAINT home_personal_events_title_not_blank CHECK (length(btrim(title)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_home_personal_events_user_project_starts
  ON home_personal_events (user_id, project, starts_at);