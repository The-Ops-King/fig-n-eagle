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
  -- received | ignored | duplicate | sent | submitted | error
  status            TEXT        NOT NULL DEFAULT 'received',
  reason            TEXT,                                -- why ignored / why it went to the channel
  attempts          INT         NOT NULL DEFAULT 0,
  error             TEXT,
  contact_id        TEXT,                                -- matched (or later chosen) GHL contact
  deal_id           TEXT,                                -- matched (or later chosen) sales deal
  closer_user_id    TEXT,                                -- GHL user the form went to
  notify_slack_id   TEXT,                                -- who got the DM (NULL when posted to the channel)
  form_sent_at      TIMESTAMPTZ,
  nudged_at         TIMESTAMPTZ,
  escalated_at      TIMESTAMPTZ,
  submitted_at      TIMESTAMPTZ,
  submission        JSONB
);
CREATE INDEX IF NOT EXISTS payments_open_forms ON payments (client, status) WHERE status IN ('received', 'error', 'sent');
CREATE INDEX IF NOT EXISTS payments_deal ON payments (client, deal_id);
