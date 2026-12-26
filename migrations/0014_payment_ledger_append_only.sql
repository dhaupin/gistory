-- 0014_payment_ledger_append_only.sql — make the ledger promise true in D1.
--
-- SQLite has no REVOKE, so the package's append-only guarantee is enforced with
-- triggers. This mirrors @creadev.org/payments D1_DDL 0.4.0. The store never
-- updates or deletes a ledger row; a caller that tries is a bug, not a repair.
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
