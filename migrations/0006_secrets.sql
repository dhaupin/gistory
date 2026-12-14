-- 0006_secrets.sql — one-time share metadata and entitlement tokens.
--
-- The payload itself lives in R2 (GISTRY_SECRETS) when the binding exists;
-- `payload` is the D1 fallback for local/dev/self-host deployments without R2.
-- The relay stays blind: `payload` is the same AES-GCM bytes the client
-- produced, and the server never sees the URL key, the file key, or the
-- password.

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

-- Opaque bearer tokens for no-sync devices and sync chains. Only the SHA-256
-- of the token is stored. The tier is advisory to the UI; the server's limit
-- table is authoritative.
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
