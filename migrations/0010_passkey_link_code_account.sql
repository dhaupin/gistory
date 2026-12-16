-- 0010_passkey_link_code_account.sql — index the per-account link-code cap.
--
-- `issuePasskeyLinkCode` keeps the five newest codes for an account and runs on
-- every mint. Without this index that query scans the whole table, which grows
-- with the number of accounts, not with one account's five-row cap.

CREATE INDEX IF NOT EXISTS idx_passkey_link_codes_account
  ON passkey_link_codes (account_id);
