-- 0009_passkey_accounts.sql — one account, several passkeys.
--
-- A passkey account is identified by the credential that created it. Linked
-- credentials carry the same account_id, so login with any of them resolves to
-- the same secrets subject (`passkey:<account_id>`). Existing passkeys are
-- backfilled with their own credential id, which keeps every old subject and
-- entitlement exactly where it was.
--
-- `passkey_link_codes` is the cross-device bootstrap: an authenticated account
-- mints a five-minute single-use code, and a second device exchanges it for a
-- registration challenge bound to that account. The relay stores only the
-- SHA-256 of the code.

ALTER TABLE passkeys ADD COLUMN account_id TEXT;

UPDATE passkeys SET account_id = credential_id WHERE account_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_passkeys_account
  ON passkeys (account_id);

ALTER TABLE passkey_challenges ADD COLUMN account_id TEXT;

CREATE TABLE IF NOT EXISTS passkey_link_codes (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_passkey_link_codes_expires
  ON passkey_link_codes (expires_at);
