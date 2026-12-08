-- Up Migration
-- Personal standup planning events on Agent Home (per authenticated user).

CREATE TABLE IF NOT EXISTS home_standup_calendar_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id TEXT NOT NULL REFERENCES app_users(oid) ON DELETE CASCADE,
  title TEXT NOT NULL,
  event_date DATE NOT NULL,
  event_time TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT home_standup_calendar_events_title_not_blank CHECK (length(btrim(title)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_home_standup_calendar_events_owner_date
  ON home_standup_calendar_events (owner_user_id, event_date);

-- Down Migration
DROP INDEX IF EXISTS idx_home_standup_calendar_events_owner_date;
DROP TABLE IF EXISTS home_standup_calendar_events;