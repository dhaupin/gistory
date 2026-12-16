-- 0008_passkeys.sql — WebAuthn identities, challenges, and short-lived sessions.
--
-- A passkey is a public-key credential: the relay stores the COSE-derived JWK
-- and never sees private key material. `credential_id` is the subject for
-- secrets entitlements (prefix `passkey:` is added at issuance), so a caller
-- cannot choose someone else's device id and enroll it.
--
-- Challenges and sessions are short-lived bearer rows. Both are bounded by
-- route throttles and are pruned when expired; they are not audit records.

CREATE TABLE IF NOT EXISTS passkeys (
  credential_id TEXT PRIMARY KEY,
  user_handle   TEXT NOT NULL,
  public_key    TEXT NOT NULL,
  algorithm     INTEGER NOT NULL,
  sign_count    INTEGER NOT NULL DEFAULT 0,
  label         TEXT,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER
);

CREATE TABLE IF NOT EXISTS passkey_challenges (
  id            TEXT PRIMARY KEY,
  challenge     TEXT NOT NULL,
  kind          TEXT NOT NULL,
  user_handle   TEXT,
  credential_id TEXT,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL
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
