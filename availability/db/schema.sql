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
