# Shared sync conformance vectors

These JSON files are the language-neutral contract for the Gistory sync transport. The browser client (`src/sync/agent.ts`) and the Python dialect (`python/`) must pass the same cases offline. No relay account, Cloudflare binding, D1 database, or network is required.

Run the browser side with:

```sh
bun run sync:vectors
```

Run the Python side with `python -m pytest -q python/tests` from the repository root. Both runners read these files directly; do not translate a case into test code, and do not let a runner silently skip one.

## File envelope

One file per family. The runner requires `token.json`, `crypto.json`, `payload.json`, `relay.json`, `unknown-fields.json`, and `watermark.json` to exist.

```json
{
  "schema": "gistory-vector@1",
  "family": "token",
  "protocol": "gistory-sync@1",
  "source_commit": "1b6a454",
  "cases": []
}
```

`protocol` pins the wire contract and `source_commit` records the tree the corpus was checked against. Both are required and are checked by both runners.

Each case has a unique `id`, a `kind`, an `input` object, and an `expect` object. `why` is optional prose for a surprising case. A duplicate `id`, an unreadable schema, a missing required family, or an unknown `kind` is a failure. A skipped case is a failure.

## Kinds

| Kind | Checks |
|------|--------|
| `token-parse` | `chainIdFromToken` accepts or refuses a token |
| `token-emit` | `pairingTokenFromChain` writes the exact token |
| `crypto-key` | PBKDF2-SHA256, 100000 iterations, 32 bytes |
| `crypto-aes` | AES-GCM with a fixed 12-byte IV, exact payload |
| `crypto-error` | wrong key, corrupt tag, malformed base64, truncation |
| `payload-decrypt` | a fixed `iv.cipher` payload decrypts to the expected value |
| `payload-roundtrip` | encrypt then decrypt preserves the value |
| `payload-error` | unknown tag, malformed envelope, or decompression bomb |
| `relay` | a fake request/response pair drives `SyncAgent` |
| `relay-error` | a 429 or 503 is a retryable `SyncError`, not data |
| `watermark` | the pure pull-watermark rule advances one page safely |

The payload tags are `0x01` raw JSON, `0x02` deflate-raw JSON, and tag-less legacy JSON. The tag byte is inside the authenticated envelope. The inflate cap is `MAX_DECODED_PLAINTEXT_BYTES` (64 MiB).

## Relay cases

`relay` cases use `action` (`handshake`, `push`, `pull`, or `status`) and a `response` object. `expect.request` checks the method, path, a subset of the JSON body, and any headers; `expect.result` checks a subset of the returned object. A pull response carries relay records (`seq`, `deviceId`, `data`, `createdAt`) and `serverSeq`; the browser client returns decrypted payloads, not those metadata records.

The watermark rule is part of the contract: a full page never advances past the last returned `seq`, a short page may jump to `serverSeq` because no matching row remains through that head, and a failed decrypt keeps the watermark before the failed blob so it is retried.

## Adding a case

1. Use the fixed fake chain id `chain-1234` and the fixed fake secret `s` repeated 43 times.
2. Never use a real chain id, passphrase, write secret, or ciphertext.
3. Keep expected bytes and values deterministic; no timestamps, random IVs, network, or machine paths.
4. Run both clients before merging the case. The vectors are the release artifact of the protocol, so a case that only one side passes is a finding.
