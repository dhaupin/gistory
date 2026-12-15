-- 0007_secret_usage.sql — append-only daily usage ledger.
--
-- `secrets` remains the source of truth for active storage (a reveal or
-- expiry frees the active slot). The daily counters are different: they must
-- stay spent after the row is revealed or pruned, otherwise deleting a secret
-- would refill the day's create/byte budget. One row per admitted create is
-- the smallest ledger that keeps that promise.

CREATE TABLE IF NOT EXISTS secret_usage (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  subject    TEXT NOT NULL,
  bytes      INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_secret_usage_subject_created
  ON secret_usage (subject, created_at);
