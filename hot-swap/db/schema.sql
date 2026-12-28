-- Hot Swap schema. Safe to run repeatedly.

-- Who is on call for which hour. One row per person per hour.
CREATE TABLE IF NOT EXISTS roster_slots (
  id              BIGSERIAL PRIMARY KEY,
  client          TEXT        NOT NULL,
  day             DATE        NOT NULL,          -- local date in the client's timezone
  hour            SMALLINT    NOT NULL,          -- local hour 0-23
  ghl_user_id     TEXT        NOT NULL,
  block_event_id  TEXT,                          -- GHL blocked-slot id, NULL if blocking failed
  source          TEXT        NOT NULL DEFAULT 'auto',   -- auto | volunteer | replacement
  status          TEXT        NOT NULL DEFAULT 'active', -- active | released
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS roster_slots_active_uniq
  ON roster_slots (client, day, hour, ghl_user_id) WHERE status = 'active';

-- The posted roster message for a day, so it can be edited after swaps.
CREATE TABLE IF NOT EXISTS roster_posts (
  client      TEXT NOT NULL,
  day         DATE NOT NULL,
  channel     TEXT NOT NULL,
  ts          TEXT NOT NULL,
  PRIMARY KEY (client, day)
);

-- Every hot-swap request and what happened to it. This is the SLA log.
CREATE TABLE IF NOT EXISTS swap_requests (
  id                   BIGSERIAL PRIMARY KEY,
  client               TEXT        NOT NULL,
  appointment_id       TEXT        NOT NULL,
  calendar_id          TEXT,
  contact_id           TEXT,
  contact_name         TEXT,
  appt_start           TIMESTAMPTZ NOT NULL,
  from_ghl_user_id     TEXT,
  from_slack_user_id   TEXT        NOT NULL,
  reason               TEXT,
  channel              TEXT,
  ts                   TEXT,
  escalation_msg_id    TEXT,
  status               TEXT        NOT NULL DEFAULT 'open',   -- open | claimed | cancelled
  requested_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at           TIMESTAMPTZ,
  claimed_by_ghl       TEXT,
  claimed_by_slack     TEXT,
  reassign_error       TEXT
);
-- One open request per appointment.
CREATE UNIQUE INDEX IF NOT EXISTS swap_requests_open_uniq
  ON swap_requests (client, appointment_id) WHERE status = 'open';

-- Manager changes to the pool made from Slack (/hotswap add|remove).
CREATE TABLE IF NOT EXISTS pool_overrides (
  client       TEXT        NOT NULL,
  ghl_user_id  TEXT        NOT NULL,
  action       TEXT        NOT NULL,   -- add | remove
  name         TEXT,
  email        TEXT,
  slack_user_id TEXT,
  changed_by   TEXT,
  changed_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client, ghl_user_id)
);

-- Open "can't make it, needs cover" messages, so they can be deleted once the hour is covered.
CREATE TABLE IF NOT EXISTS cover_messages (
  client   TEXT     NOT NULL,
  day      DATE     NOT NULL,
  hour     SMALLINT NOT NULL,
  channel  TEXT     NOT NULL,
  ts       TEXT     NOT NULL,
  PRIMARY KEY (channel, ts)
);

-- Coverage exceptions set from Slack (/hotswap dates). A 'date' rule beats a 'weekday' rule,
-- which beats the config default.
CREATE TABLE IF NOT EXISTS coverage_rules (
  client      TEXT        NOT NULL,
  kind        TEXT        NOT NULL,      -- date | weekday
  key         TEXT        NOT NULL,      -- YYYY-MM-DD | 0-6 (0 = Sunday)
  mode        TEXT        NOT NULL,      -- off | hours
  first_hour  SMALLINT,
  last_hour   SMALLINT,                  -- last hour that starts coverage (8 PM hour = 20)
  updated_by  TEXT,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client, kind, key)
);

-- One "still needs cover" board per day: tags the pool, one button per open hour.
CREATE TABLE IF NOT EXISTS gap_boards (
  client   TEXT NOT NULL,
  day      DATE NOT NULL,
  channel  TEXT NOT NULL,
  ts       TEXT NOT NULL,
  PRIMARY KEY (client, day)
);

-- Hours the manager has already been told about, so each open hour is reported once.
CREATE TABLE IF NOT EXISTS manager_alerts (
  client   TEXT     NOT NULL,
  day      DATE     NOT NULL,
  hour     SMALLINT NOT NULL,
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client, day, hour)
);

-- Posted "unclaimed" alert (so a later claim can delete it).
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS escalation_ts TEXT;

-- Contact tag added before a claim moves the appointment (stops pre-call workflows re-firing);
-- cleared once the call is over.
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS tagged_at TIMESTAMPTZ;
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS tag_cleared_at TIMESTAMPTZ;

-- After-call owner check: every claimed swap must end with the claimer as the appointment's owner.
-- NULL = claimed before this existed (never touched) | pending | done | skipped | failed.
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS owner_state TEXT;
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS owner_attempts SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS owner_moved_at TIMESTAMPTZ;
-- The appointment already moved at claim time, so the original closer owning it later is a hand-back.
ALTER TABLE swap_requests ADD COLUMN IF NOT EXISTS claim_moved BOOLEAN NOT NULL DEFAULT false;

-- Personal calendar used for availability of someone added from Slack.
ALTER TABLE pool_overrides ADD COLUMN IF NOT EXISTS availability_calendar_id TEXT;

-- Every roster message posted (roster_posts keeps only the latest per day, so the
-- night-before plan was lost once the morning roster posted). Used by reset.
CREATE TABLE IF NOT EXISTS roster_messages (
  client   TEXT NOT NULL,
  day      DATE NOT NULL,
  channel  TEXT NOT NULL,
  ts       TEXT NOT NULL,
  PRIMARY KEY (client, channel, ts)
);
