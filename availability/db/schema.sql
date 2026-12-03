-- One row per watched calendar. Idempotent; runs on first use.
CREATE TABLE IF NOT EXISTS availability_calendars (
  calendar_id     text PRIMARY KEY,
  business        text NOT NULL,
  status          text,               -- ok | low | shrink (last status posted/confirmed)
  pending_status  text,               -- a different status seen on recent checks, not yet confirmed
  pending_count   int NOT NULL DEFAULT 0,
  window_days     numeric,            -- allowBookingFor in days at last check
  long_since      timestamptz,        -- first check that saw the window at longWindowDays or more
  long_alerted    boolean NOT NULL DEFAULT false,
  error_count     int NOT NULL DEFAULT 0,
  error_alerted   boolean NOT NULL DEFAULT false,
  last_calls      int,
  last_calls_short int,
  checked_at      timestamptz
);

-- Added for posting limits (safe to rerun).
ALTER TABLE availability_calendars ADD COLUMN IF NOT EXISTS last_posted_at  timestamptz; -- last availability post of any kind
ALTER TABLE availability_calendars ADD COLUMN IF NOT EXISTS last_tighten_at timestamptz; -- last "room to tighten" or long-window post
ALTER TABLE availability_calendars ADD COLUMN IF NOT EXISTS low_window      numeric;     -- window (days) when the last low alert posted
ALTER TABLE availability_calendars ADD COLUMN IF NOT EXISTS fast_until      timestamptz; -- check every 10 min until then (set when the window is made longer)
ALTER TABLE availability_calendars ADD COLUMN IF NOT EXISTS last_low_at     timestamptz; -- last running-low post (for the daily reminder)
ALTER TABLE availability_calendars ADD COLUMN IF NOT EXISTS status_window   numeric;     -- window (days) at the last status post; back in range posts only if it changed
