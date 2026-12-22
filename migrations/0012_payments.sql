-- 0012_payments.sql — the @creadev.org/payments ledger, D1 dialect.
--
-- The package ships a Postgres schema.sql (jsonb/timestamptz/revoke); this is
-- the SQLite form D1 can apply. The port deliberately has no transaction
-- requirement, so the only atomicity needed is one statement per operation.

CREATE TABLE IF NOT EXISTS payments (
  id              TEXT PRIMARY KEY,
  status          TEXT NOT NULL,
  amount_minor    INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency        TEXT NOT NULL CHECK (length(currency) = 3),
  refunded_minor  INTEGER NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  version         INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL,
  provider_ref    TEXT,
  metadata        TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  CHECK (refunded_minor <= amount_minor)
);

-- The race the idempotency key exists for: two callers, one row.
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
