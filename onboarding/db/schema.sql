-- Onboarding schema. Safe to run repeatedly (created automatically on first use).

-- One row per Whop payment this app received. A row that starts a sale is also its closer form.
CREATE TABLE IF NOT EXISTS payments (
  id                TEXT PRIMARY KEY,                    -- Whop payment id (pay_...)
  client            TEXT        NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  raw               JSONB       NOT NULL,                -- the webhook body, kept for audits and re-runs
  billing_reason    TEXT,
  program_key       TEXT,
  amount_cents      BIGINT,
  email             TEXT,
  name              TEXT,
  paid_at           TIMESTAMPTZ,
  -- received | ignored | duplicate | open | submitted | error | closed (paid before launch) |
  -- deposit (the deposit is recorded and the agreement is held until the balance is paid)
  status            TEXT        NOT NULL DEFAULT 'received',
  reason            TEXT,                                -- why ignored / what couldn't be matched
  attempts          INT         NOT NULL DEFAULT 0,
  error             TEXT,
  contact_id        TEXT,                                -- matched (or later chosen) GHL contact
  deal_id           TEXT,                                -- matched (or later chosen) sales deal
  closer_user_id    TEXT,                                -- closer picked from the last closer appointment
  submitted_at      TIMESTAMPTZ,
  submission        JSONB
);
-- payments_open replaced payments_open_forms when the 'sent' status became 'open'.
DROP INDEX IF EXISTS payments_open_forms;
-- When the GHL agreement workflow was called for a submitted form (agreement.js), and why it last failed.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS agreement_requested_at TIMESTAMPTZ;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS agreement_error TEXT;
-- The second parent's invite (spouse.js): null = none | waiting (for the signature) |
-- held (needs a person) | invited | already | expired (stopped checking).
ALTER TABLE payments ADD COLUMN IF NOT EXISTS spouse_status TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS spouse_reason TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS spouse_contact_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS spouse_invited_at TIMESTAMPTZ;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS spouse_checked_at TIMESTAMPTZ;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS spouse_claimed_until TIMESTAMPTZ;
-- The balance of a deposit form, once it is paid: { paymentId, amountCents, paidAt, source, ref }.
-- Its form is then 'open' again, so the closer submits it and the agreement goes out.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS balance JSONB;
CREATE INDEX IF NOT EXISTS payments_open ON payments (client, status) WHERE status IN ('received', 'error', 'open');
CREATE INDEX IF NOT EXISTS payments_deal ON payments (client, deal_id);

-- Whop dispute / refund events (alerts.js). One row per webhook delivery id.
CREATE TABLE IF NOT EXISTS alert_events (
  id           TEXT PRIMARY KEY,                         -- Whop webhook message id (msg_...)
  client       TEXT        NOT NULL,
  type         TEXT        NOT NULL,                     -- e.g. dispute.created
  received_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  raw          JSONB       NOT NULL,
  status       TEXT        NOT NULL DEFAULT 'received',  -- received | posted | skipped | error
  attempts     INT         NOT NULL DEFAULT 0,
  error        TEXT
);
CREATE INDEX IF NOT EXISTS alert_events_retry ON alert_events (client, status) WHERE status IN ('received', 'error');

-- The Slack message that started each payment's alert thread. ts is null while it is being posted.
CREATE TABLE IF NOT EXISTS alert_threads (
  client      TEXT        NOT NULL,
  thread_key  TEXT        NOT NULL,                      -- <Whop payment id>@<channel> (older rows: the payment id alone)
  channel     TEXT        NOT NULL,
  ts          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client, thread_key)
);

-- Where each alert event went: one row per event and channel, so a retry skips channels already done.
-- ts is the Slack message, null when the event didn't post there (a refund with no thread in it).
CREATE TABLE IF NOT EXISTS alert_posts (
  client      TEXT        NOT NULL,
  event_id    TEXT        NOT NULL,
  channel     TEXT        NOT NULL,
  ts          TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client, event_id, channel)
);

-- Once-a-day posts (missing.js): a row means that day's post is done or under way.
CREATE TABLE IF NOT EXISTS daily_posts (
  client      TEXT        NOT NULL,
  kind        TEXT        NOT NULL,                      -- missing_forms
  day         DATE        NOT NULL,                      -- local day in the client's time zone
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (client, kind, day)
);
