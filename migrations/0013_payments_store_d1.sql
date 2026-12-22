-- 0013_payments_store_d1.sql — align the ledger with
-- @creadev.org/payments/store-d1 0.3.1.
--
-- The package's store names the money columns `amount` and `refunded`; the
-- 0012 table used `amount_minor` and `refunded_minor`. Rename in place, so the
-- table-level checks follow the columns and no row is rewritten.
ALTER TABLE payments RENAME COLUMN amount_minor TO amount;
ALTER TABLE payments RENAME COLUMN refunded_minor TO refunded;

-- The package writes JSON text for every ledger entry, including `null`.
-- A row from the local store could carry SQL NULL; normalise it before the
-- package reads the ledger with JSON.parse.
UPDATE payment_ledger SET data = 'null' WHERE data IS NULL;
