# Sync chain protocol (current)

This is the implementation map for Gistory's encrypted sync relay. `AGENTS.md` carries the deeper mechanics and the operational history; this file is the protocol-level reference that `labs/prd-sync.md` links to. If this file and the code disagree, the code and its smoke tests are the authority.

## Shape

Every device holds the full library locally (IndexedDB, with a localStorage shadow). Sync is a client-side merge over opaque snapshots:

```
device A ── encrypted full state ──▶ Pages Functions ──▶ D1 blob
                                            │
device B ◀── blobs newer than watermark ◀──┘
   decrypt → merge → save locally → push the merged state when content changed
```

The relay is blind: it stores ciphertext, assigns per-chain sequence numbers, and serves blobs by sequence. It cannot read prompts, project names, tags, message text, variables, or attachment bytes. A contentless wake can tell a subscribed device that the chain moved; correctness still comes from watermarks and catch-up pulls.

## Identity and keys

```
passphrase + chainId --PBKDF2(100000, SHA-256)--> AES-GCM 256 key
```

- `chainId` is the PBKDF2 salt and the chain identifier. It is public and travels in the pairing token.
- The passphrase and derived key never leave the device.
- `deviceId` is a random client identity. It attributes a blob, filters a device's own pulls, keys throttles, and identifies a wake target. It is not a capability and not a merge tie-break.
- `writeSecret` is 32 random bytes, base64url. The creating device mints it. The relay stores only `SHA-256(writeSecret)` and compares it in constant time.
- A pairing token is `GS1-<chainId>.<writeSecret>`. `chainIdFromToken` accepts only that shape; there is no read-only token form.

## Relay routes

All routes are Pages Functions under `functions/sync/`, backed by D1 through `GISTRY_DB`.

| Route | Request | Response / behavior |
|---|---|---|
| `POST /sync/handshake` | `{ chainId, deviceId, deviceName, writeSecret? }` | Creates a chain only when a valid write secret is present; registers the device and returns the roster only for a member. A secretless or wrong-secret call on an existing chain still answers `200` with head/version/`writeAuth`, but joins no row and sees no roster. |
| `POST /sync/push` | `{ chainId, deviceId, data, writeSecret }` | Write-auth required. Stores one encrypted blob, assigns `seq`, returns `{ seq, serverSeq }`. |
| `GET /sync/pull` | `?chain=&since=&deviceId=&limit=` | Returns `{ blobs: [{ seq, deviceId, data, createdAt }], serverSeq }`, oldest first, excluding the caller's own rows. A page limit of 500 makes a short page the end marker. |
| `GET /sync/status` | `?chain=&deviceId=` plus `X-Gistry-Write-Secret` | Returns head, chain version, and the member roster. The roster is empty without the chain write secret. |
| `POST /sync/attach` | `{ chainId, deviceId, attId, data, writeSecret }` | Payload-external encrypted image bytes. Write-auth required and charged to the per-chain daily byte budget. |
| `GET /sync/attach` | `?chain=&deviceId=&id=` | Returns encrypted attachment bytes. The client checks the decrypted length against the merged `bytes` claim. |
| `GET /sync/subscribe` | none | Returns `{ enabled, publicKey }` for the VAPID push configuration. |
| `POST /sync/subscribe` | `{ chainId, deviceId, writeSecret, endpoint, keys }` | Upserts one wake target. The endpoint must be an allowed push-service host. |
| `DELETE /sync/subscribe` | `{ chainId, deviceId, writeSecret, endpoint }` | Removes one wake target. |

There is no `/sync/chains`, no client sequence assignment, and no delete-chain route. Real chains are never deleted by the relay.

## Sequence and watermarks

`seq` is assigned per chain inside D1 with `INSERT ... SELECT MAX(seq)+1 ... RETURNING seq`, so concurrent pushes cannot share a number. A device stores its watermark under `gistory_seq_<chainId>`; a side-channel consumer such as the secrets desk uses its own `watermarkKey` so it cannot advance the app's watermark past data it did not merge.

A pull loops until a page is short. The client advances the watermark past its own filtered rows only when the server says the page is complete, and stops before any blob it could not decrypt so a later pull retries that blob instead of skipping it.

## Payload and merge

A sync payload is the full client state:

- threads, messages keyed by thread, projects;
- tombstone registries (`id -> deletedAt`) for threads, projects, and messages;
- synced view state (`rank` and `collapsed`, namespaced by surface);
- settings and variable pools;
- the one-time-secret creator registry and its delete tombstones.

The merge is pure and lives in `src/sync/merge.ts`, with the total order in `src/sync/order.ts`:

1. The higher clock wins, where `clock = max(updatedAt ?? createdAt, deletedAt ?? 0)`.
2. Equal clocks break on the lexicographically greater canonical-JSON SHA-256 of the record. The hash depends only on the record, so every device reaches the same result without knowing the sender.
3. A tombstone hides a record unless a later edit resurrects it. A message whose thread is absent from the merged thread list is dropped.

Optional fields stay mergeable so older package versions and newer ones can share a chain. The sender `deviceId` is accepted in older payloads and ignored by the merge.

## Attachments

Message image metadata (id, MIME, byte count) rides the normal encrypted payload and merges like any other message field. The bytes do not: they ride `/sync/attach`, encrypted under the same chain key with the same `iv.cipher` envelope. A device PUTs at save time and GETs any referenced id it lacks after a merge. The relay cannot see which messages still reference an attachment, so bytes are bounded by the daily per-chain budget rather than age-pruned.

## Guards

Every data route is wrapped by `withBreaker` in `functions/_shared/guards.ts`:

- fixed-window D1 throttles per scope (`push`, `push-chain`, `push-chain-bytes`, `pull`, `handshake`, `attach`, `attach-chain`, `attach-chain-bytes`, `write-fail`, `flood`);
- an in-isolate circuit breaker after five consecutive failures;
- a structural WAF that rejects impossible bodies, prototype keys, control characters, field overflow, and oversized `data`;
- a body-size cap checked on `Content-Length` before the handler and on the real bytes after parsing;
- `Cache-Control: no-store` on relay responses.

A throttled request answers `429` with `Retry-After` and `retryAfterMs`; an open breaker answers `503` the same way. A refused request does not advance its counter. The client QoS debounces, coalesces, backs off, and never drops a failed push.

## Background wake

After a successful push the relay may fan out a silent VAPID-signed, RFC 8291-encrypted wake to the chain's other subscribed devices. The payload is `{ chainId, n }` and carries no library content. The service worker pulls, decrypts, merges, and nudges an open app page; if a page is open it does not merge in parallel. The wake is pacing, not correctness: watermarks and catch-up pulls guarantee convergence when no wake arrives.

## Visibility

The relay sees chain ids, device ids and names, timestamps, ciphertext sizes, sequence numbers, request metadata, wake targets, and one-time-secret claim metadata. It never sees the passphrase, derived key, plaintext, URL fragment key, unwrapped file key, or one-time-secret password.
