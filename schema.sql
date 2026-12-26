-- Gistory sync storage (Cloudflare D1 / SQLite)
--
-- The server is a blind relay: it stores opaque AES-GCM blobs and hands out
-- monotonically increasing sequence numbers per chain. Encryption keys are
-- derived on-device from the user's passphrase + chainId and never sent here.
--
-- Apply with:
--   npx wrangler d1 execute gistory --remote --file=schema.sql
--   npx wrangler d1 execute gistory --local  --file=schema.sql
--
-- PREFER THE MIGRATIONS over this file. `schema.sql` is a flattened snapshot
-- that can only ever BUILD a database: re-running it on a database that
-- already exists is a no-op, so it cannot add a column to an existing D1
-- database. Once the schema needs to change, add `migrations/NNNN_*.sql` and
-- run `bun run db:migrate:local` / `db:migrate:remote`, which applies pending
-- migrations in order and records what each database has already applied.
-- `db:migrate:check` builds a fresh database from the full migration history.
--
-- Keep this file in sync with the full `migrations/` history — it is the same
-- schema those produce, flattened. `db:migrate:check` asserts that.

CREATE TABLE IF NOT EXISTS chains (
  id         TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  push_hash  TEXT
);

CREATE TABLE IF NOT EXISTS devices (
  chain_id  TEXT NOT NULL,
  id        TEXT NOT NULL,
  name      TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  last_ip   TEXT,
  PRIMARY KEY (chain_id, id)
);

CREATE INDEX IF NOT EXISTS idx_devices_chain ON devices (chain_id);

CREATE TABLE IF NOT EXISTS blobs (
  chain_id   TEXT NOT NULL,
  seq        INTEGER NOT NULL,
  device_id  TEXT NOT NULL,
  data       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_blobs_chain_seq ON blobs (chain_id, seq);

CREATE INDEX IF NOT EXISTS idx_chains_push_hash ON chains (push_hash);

-- Throttle bookkeeping for the guards (migrations/0003_guards.sql).
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits (window_start);

-- Attachment byte storage for /sync/attach (migrations/0005_attachments.sql).
-- `data` is AES-GCM ciphertext (iv.cipher, base64) — the relay stays blind.
CREATE TABLE IF NOT EXISTS attachments (
  chain_id   TEXT NOT NULL,
  att_id     TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  data       TEXT NOT NULL,
  size       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, att_id)
);

CREATE INDEX IF NOT EXISTS idx_attachments_chain_created
  ON attachments (chain_id, created_at);

-- Background-sync wake targets (migrations/0005_push_subscriptions.sql).
-- One row per browser push endpoint; the relay uses it to wake closed tabs.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  chain_id   TEXT NOT NULL,
  device_id  TEXT NOT NULL,
  endpoint   TEXT NOT NULL,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  PRIMARY KEY (endpoint)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_chain
  ON push_subscriptions (chain_id);

-- One-time share metadata and entitlement tokens (migrations/0006_secrets.sql).
-- Payload bytes live in R2 when bound; `payload` is the D1 fallback.
CREATE TABLE IF NOT EXISTS secrets (
  id                 TEXT PRIMARY KEY,
  object_key         TEXT NOT NULL,
  payload            TEXT,
  size               INTEGER NOT NULL,
  key_check          TEXT NOT NULL,
  wrapped_key        TEXT NOT NULL,
  password_required  INTEGER NOT NULL DEFAULT 0,
  creator_subject    TEXT NOT NULL,
  status             TEXT NOT NULL DEFAULT 'active',
  version            INTEGER NOT NULL DEFAULT 1,
  created_at         INTEGER NOT NULL,
  expires_at         INTEGER,
  claimed_at         INTEGER,
  claim_id           TEXT,
  claim_ip           TEXT,
  claim_ua           TEXT,
  claim_country      TEXT,
  views              INTEGER NOT NULL DEFAULT 0,
  payload_deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_secrets_creator_status
  ON secrets (creator_subject, status);

CREATE INDEX IF NOT EXISTS idx_secrets_expires
  ON secrets (expires_at);

CREATE INDEX IF NOT EXISTS idx_secrets_claimed
  ON secrets (claimed_at);

CREATE TABLE IF NOT EXISTS secret_entitlements (
  token_hash  TEXT PRIMARY KEY,
  subject     TEXT NOT NULL,
  tier        TEXT NOT NULL DEFAULT 'free',
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  last_seen   INTEGER
);

CREATE INDEX IF NOT EXISTS idx_secret_entitlements_subject
  ON secret_entitlements (subject);

-- Append-only daily usage ledger (migrations/0007_secret_usage.sql).
-- Deleting or revealing a secret frees active storage but must not refill the
-- day's create/byte budget.
CREATE TABLE IF NOT EXISTS secret_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  subject    TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_secret_usage_subject_created
  ON secret_usage (subject, created_at);

-- Passkey identities, short-lived challenges, and sessions (migrations/0008_passkeys.sql).
-- The relay stores public keys only; private material stays in the authenticator.
CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,
  user_handle   TEXT NOT NULL,
  public_key    TEXT NOT NULL,
  algorithm     INTEGER NOT NULL,
  sign_count    INTEGER NOT NULL DEFAULT 0,
  label         TEXT,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  account_id    TEXT
);

CREATE TABLE IF NOT EXISTS passkey_challenges (
  id            TEXT PRIMARY KEY,
  challenge     TEXT NOT NULL,
  kind          TEXT NOT NULL,
  user_handle   TEXT,
  credential_id TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  account_id    TEXT
);

CREATE INDEX IF NOT EXISTS idx_passkey_challenges_expires
  ON passkey_challenges (expires_at);

CREATE TABLE IF NOT EXISTS passkey_sessions (
  token_hash    TEXT PRIMARY KEY,
  credential_id TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_passkey_sessions_credential
  ON passkey_sessions (credential_id);

CREATE INDEX IF NOT EXISTS idx_passkey_sessions_expires
  ON passkey_sessions (expires_at);

CREATE INDEX IF NOT EXISTS idx_passkeys_account
  ON passkeys (account_id);

-- One-time, five-minute codes that let an authenticated account link a passkey
-- on another device (migrations/0009_passkey_accounts.sql).
CREATE TABLE IF NOT EXISTS passkey_link_codes (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_passkey_link_codes_expires
  ON passkey_link_codes (expires_at);

CREATE INDEX IF NOT EXISTS idx_passkey_link_codes_account
  ON passkey_link_codes (account_id);

-- Provider-neutral billing state (migrations/0011_billing.sql).
-- `subject_plans` is authoritative; provider webhooks update it, and session
-- tokens resolve the current plan instead of carrying a stale tier forever.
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

-- @creadev.org/payments ledger, D1 dialect (migrations/0012 + 0013).
CREATE TABLE IF NOT EXISTS payments (
  id              TEXT PRIMARY KEY,
  status          TEXT NOT NULL,
  amount          INTEGER NOT NULL CHECK (amount >= 0),
  currency        TEXT NOT NULL CHECK (length(currency) = 3),
  refunded        INTEGER NOT NULL DEFAULT 0 CHECK (refunded >= 0),
  version         INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL,
  provider_ref    TEXT,
  metadata        TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (refunded <= amount)
);

CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key_key
  ON payments (idempotency_key);

CREATE TABLE IF NOT EXISTS payment_ledger (
  payment_id TEXT NOT NULL REFERENCES payments (id),
  seq        INTEGER NOT NULL,
  at         INTEGER NOT NULL,
  type       TEXT NOT NULL,
  data       TEXT,
  PRIMARY KEY (payment_id, seq)
);

-- Append-only at the database, not only in the store. SQLite has no REVOKE;
-- these triggers mirror @creadev.org/payments D1_DDL 0.4.0.
CREATE TRIGGER IF NOT EXISTS payment_ledger_no_update
BEFORE UPDATE ON payment_ledger
BEGIN
  SELECT RAISE(ABORT, 'payment_ledger is append-only');
END;

CREATE TRIGGER IF NOT EXISTS payment_ledger_no_delete
BEFORE DELETE ON payment_ledger
BEGIN
  SELECT RAISE(ABORT, 'payment_ledger is append-only');
END;
