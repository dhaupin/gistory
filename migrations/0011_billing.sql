-- 0011_billing.sql — provider-neutral billing state.
--
-- The relay stores entitlements, not payment details. A provider adapter
-- writes plan grants and links subjects to external customers; card data never
-- reaches this database. `subject_plans` is authoritative, so an active
-- Stripe subscription can upgrade an existing session without waiting for a
-- new bearer token.

CREATE TABLE IF NOT EXISTS billing_accounts (
  id         TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_links (
  account_id               TEXT NOT NULL,
  subject                  TEXT NOT NULL,
  provider                 TEXT NOT NULL,
  external_customer_id     TEXT,
  external_subscription_id TEXT,
  updated_at               INTEGER NOT NULL,
  PRIMARY KEY (subject, provider)
);

CREATE INDEX IF NOT EXISTS idx_billing_links_customer
  ON billing_links (provider, external_customer_id);

CREATE INDEX IF NOT EXISTS idx_billing_links_subscription
  ON billing_links (provider, external_subscription_id);

CREATE TABLE IF NOT EXISTS subject_plans (
  subject            TEXT PRIMARY KEY,
  plan               TEXT NOT NULL,
  source             TEXT NOT NULL,
  status             TEXT NOT NULL,
  current_period_end INTEGER,
  updated_at         INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS billing_events (
  provider     TEXT NOT NULL,
  event_id     TEXT NOT NULL,
  payload_hash TEXT,
  received_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, event_id)
);

CREATE INDEX IF NOT EXISTS idx_billing_events_received
  ON billing_events (received_at);
