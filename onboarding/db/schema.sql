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
  -- received | ignored | duplicate | open | submitted | error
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
CREATE INDEX IF NOT EXISTS payments_open ON payments (client, status) WHERE status IN ('received', 'error', 'open');
CREATE INDEX IF NOT EXISTS payments_deal ON payments (client, deal_id);
