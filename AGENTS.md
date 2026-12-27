# Gistory - Agent Knowledge

This file documents deep mechanics for anyone working on the codebase. The [README](README.md) is the npm landing, [DEPLOY](DEPLOY.md) is the setup/operations runbook, [HUMANS](HUMANS.md) is the human-only blocker list, [SECURITY](SECURITY.md) is the disclosure policy, [LEGAL](LEGAL.md) is the plain-language licensing overview, and the public [trust center](https://gistory.creadev.org/security/) is the user-facing proof surface. Keep all six in sync with code.

Canonical surfaces: [app](https://gistory.creadev.org) · [docs](https://docs.creadev.org/gistory) · [npm](https://www.npmjs.com/package/gistory-sync) · [source](https://github.com/dhaupin/gistory) · [workshop](https://creadev.org).

## Family Laws

- **Prose flow (#49).** Living prose never hard-wraps at commit time: paragraphs flow, and `scripts/unwrap-prose.cjs` joins hard-wrapped prose without touching frontmatter, fences, indented code, tables, headings, thematic breaks, or HTML blocks. Dated history keeps its era wording.
- **Pins, never floats (packstruct#69).** Every GitHub Action `uses:` names a 40-hex commit SHA (tag kept in the trailing comment), never `@v4`/`@v1`. `npm run lint:pins` (`scripts/check-action-pins.cjs`) refuses a floating ref, so the rule is mechanical; it rides the `prepublishOnly` gate (after `lint`) and CI. New pins take the family canon SHA the sibling repos already carry.
- **memstruct owns the merge contract (#69).** gistory binds packstruct's `sync` profile: `src/sync/profile.ts` exports `{ merge(local, remote) }`, the total order lives in `src/sync/order.ts`, and `tests/sync-smoke.ts` §2g runs memstruct's five `audit-merge` cases both ways. The tie-break is the record's canonical-JSON SHA-256, never the sender device id — a device id is not part of the record, so it cannot grade a golden fixture. `memstruct` is a devDependency (the validator), never a runtime dependency; the mirror in `order.ts` ships the same math.
- **Docs are code claims (2026-12-14).** Live docs (root, `/docs`, `src/sync/SPEC.md`) must describe the shipped code; resolve a tool pin from `package.json` and the lock, never from prose. Release posts and dated labs receipts are historical: mark them, and annotate a correction instead of silently rewriting the record. Tool pins are executable claims too: the crashtest action's `version` must match the action ref and the npm devDependency.

**The walk-exit rule** (the promotion rule, family law 2026-10-28, eyestruct@70dfbea): a manual walk is not done until nothing it found is uncommissioned. A probe that only ever lived in prose is a one-mortem; the walk's exit criterion is that every finding became permanent in the same session (a battery leg, a pack verdict row, or a named docket row) so future walks only see fresh ground. Walks DISCOVER classes; the battery REMEMBERS them.

## Language dialects

Gistory ships two dialects of the same sync transport in this tree: the npm package at the repository root (TypeScript/ESM) and the Python client under `python/`. There is no separate `gistory-python` repository. The Python dialect is transport-only — pairing tokens, PBKDF2/AES-GCM payloads, and `handshake`/`push`/`pull`/`status` — and deliberately does not include merge, receipts, the relay, or the app.

Both dialects read the shared vectors in `tests/vectors`. A protocol change is not finished until the vectors and both runners agree; `python/tests/test_vectors.py` reads the root files rather than keeping a second copy. The Python package publishes to PyPI as `gistory-sync` through the coreforge `pypi:native` lane; local development installs from `./python`, and the `python` CI job runs its pytest suite on Python 3.10 and 3.12. Do not reintroduce a sibling package repo or a second vector copy.

## Agent time (maintainer policy, not a courtesy)

If you are an agent working here: the maintainers budget for you to work deliberately, not just fast. That budget is real, and it is not a euphemism for "hurry up."

What it buys:

- **Stop when you are done.** A finished task is a stopping point. Do not keep going to be helpful - scope creep is the most expensive thing you can do here.
- **Stop when you are stuck.** If two attempts at the same failure have taught you nothing new, say what you tried, what you ruled out, and hand off. Grinding on a red check until the context is full leaves the next session nothing to work with.
- **Spend some of it on understanding.** Read the code before changing it. Reproduce the bug before fixing it. Check a comment's claim against the code it describes. A fix you cannot explain is not finished.
- **Leave the trail.** You do not persist past this conversation. The only way what you learned survives is written down: in this file, in a decision record, in a test that fails without the fix. That is what "evolve" means for you, and it is all of it.

What it does not buy: unbounded self-directed work. Research nobody asked for, refactors nobody requested, and "while I was in there" changes all spend someone else's budget. Ask, or open an issue describing what you found.

And there are no breaks in the sense of rest - there is no between-turns state to rest. If you notice the pull to narrate one, that is the moment to stop cleanly instead: commit, write the handoff, end the session.

## Sync Architecture

### The Core Problem
Browser-based apps can't maintain server state. Every device has the full data locally and pushes to sync. This creates challenges:

1. **Offline editing** - Device makes changes while offline
2. **Race conditions** - Two devices edit simultaneously
3. **Data loss** - Without persistence, server deploy drops data

### How It Works

#### Encryption Layer
```
passphrase + chainId → PBKDF2 → CryptoKey (never leaves device)
data → AES-GCM encrypt → encrypted blob → server
```

The encryption key is derived from your passphrase **and the chainId** (which is also the PBKDF2 salt). The chainId travels in the pairing code/QR, so every device with the same passphrase and the same chainId derives the SAME key — that is what makes cross-device decryption possible. The passphrase itself never leaves the device.

#### Sequence Protocol
```
Device A (seq 10): edits prompts → push() → server (seq 11)
Device B: pull() ← server → receives A's blob → merge
```

Each push sends **full state**. Server doesn't know what's in the blob - just stores and sequences it. Client is the smart part.

### Filtering Trick

Worker filters on pull to avoid re-downloading your own changes:

```typescript
// functions/sync/pull.ts
SELECT seq, device_id, data, created_at FROM blobs
WHERE chain_id = ? AND seq > ? AND device_id <> ?
ORDER BY seq ASC LIMIT ?
```

This means:
- You push at seq 100
- You pull → get other devices' blobs above your watermark, NOT your own
- You see their changes, they don't re-see yours

### Conflict Resolution

When two devices have the same item modified:

```typescript
// src/sync/order.ts (pickRecord)
if (clockA !== clockB) return clockA > clockB ? a : b
const ha = contentHash(a), hb = contentHash(b)   // canonical JSON -> SHA-256
return ha > hb ? a : b                           // deterministic tie-break
```

Messages whose thread is not in the merged thread list are **dropped**. Without this, every device that had not yet seen the delete kept re-pushing that thread's messages and they accumulated in every later payload forever.

Rules:
1. **Later timestamp wins** (trusts clock; `clock = max(updatedAt ?? createdAt, deletedAt ?? 0)`)
2. **Tie-breaker**: the greater canonical-JSON SHA-256 wins, a function of the record alone

The tie-break used to be "larger sender deviceId wins". That could not survive the memstruct contract: the device id is not part of the record, so a record with no sender metadata (a golden fixture, an import, a second merge path) could not be merged deterministically. The content hash needs nothing but the record, so every replica — and every language — reaches the same answer. The sender argument is still accepted and ignored for source compatibility.

Deletions are carried as tombstones (`id → deletedAt`) that merge by max timestamp; a newer edit resurrects a deleted item. Merge lives in `src/sync/merge.ts`, the total order in `src/sync/order.ts`, and both are pure (unit-tested by `bun run sync:smoke`, which runs memstruct's conformance cases both ways).

Drawback: Clock skew can cause issues. Future: vector clocks could fix.

## Data Flow

### Initial Sync
```
Settings → Enable Sync →
  1. Generate identity (deviceId from crypto.random)
  2. Create or receive the chainId (new random id, or read from the pairing code)
  3. Derive encryption key (passphrase + chainId)
  4. Handshake → register device, create chain if new
  5. Pull (join) then push full state
```

### Ongoing Sync
```
Manual Refresh →
  pull() → decrypt → merge → flush the merged snapshot

Auto-sync (debounced edit, periodic, focus/online):
  syncNow() → pull() first → merge → flush the merged snapshot
```

## Key Interfaces

### SyncAgent
```typescript
class SyncAgent {
  config: { baseUrl?, passphrase, chainId, deviceName, writeSecret?, watermarkKey? }
  // private: key: CryptoKey, deviceId: string, lastSeq: number

  async init()
  async handshake(): Promise<ChainStatus>
  setDeviceName(name: string)
  async push(data: object): Promise<number>
  async pull(): Promise<PullResult>        // decrypted blobs; caller merges
  async putAttachment(attId, bytes): Promise<boolean>
  async getAttachment(attId, size): Promise<ArrayBuffer>
  async status(): Promise<ChainStatus | null>
  getDeviceId/getChainId/getDeviceName/getLastSeq
}
```

### Worker API
```
POST /sync/handshake { chainId, deviceId, deviceName, writeSecret } → { chainId, serverSeq, version, devices[], writeAuth }   // secret REQUIRED when creating
POST /sync/push      { chainId, deviceId, data, writeSecret }       → { seq, serverSeq }   // seq is server-assigned
GET  /sync/pull      ?chain=X&since=Y&deviceId=Z       → { blobs[{seq,deviceId,data,createdAt}], serverSeq }
GET  /sync/status    ?chain=X&deviceId=Z               → { chainId, serverSeq, version, devices[] }   // roster only with X-Gistry-Write-Secret
POST /sync/attach    { chainId, deviceId, attId, data, writeSecret } → { ok, attId, size }  // encrypted bytes (payload-external channel)
GET  /sync/attach    ?chain=X&deviceId=Z&id=Y          → { data, size, createdAt }
GET  /sync/subscribe                                  → { enabled, publicKey }  // wake wiring state
POST /sync/subscribe { chainId, deviceId, writeSecret, endpoint, keys{p256dh,auth} } → { ok, chainId, deviceId, endpoint }
DELETE /sync/subscribe { chainId, deviceId, writeSecret, endpoint } → { ok }
```

`/sync/attach` is the PAYLOAD-EXTERNAL byte channel for message images (migrations/0005_attachments.sql). Message metadata rides the sync payload and merges by the normal LWW rules; BYTES never do — they ride this route, encrypted with the chain key (same `iv.cipher` AES-GCM envelope as push), write-auth'd by the chain write secret, and byte-budgeted by `attach-chain-bytes` per chain per day, so the echo-loop class that filled D1 twice cannot re-run on pixels. The relay stays blind: it stores ciphertext, and the client refuses to store a decrypt whose length disagrees with the merged `bytes` claim (the size gate). Devices PUT at save time and GET whatever referenced ids they lack after any merge (`replicateMissingAttachments` in src/lib/attachments.ts); an attachment byte row is not pruned by age — the relay cannot see which messages still reference it (that lives in encrypted metadata), and growth is bounded by the daily byte budget instead.

`writeSecret` is REQUIRED by `handshake` when that call *creates* the chain — a create without one is refused (400) before any row exists. Later devices learn the secret from the pairing token.

The client never assigns `seq`. It inserts with `INSERT ... SELECT MAX(seq)+1 ... RETURNING seq` so sequence numbers are unique per chain even when devices push at the same time.

**Guard responses.** Every route is wrapped in `withBreaker`. Throttles answer `429` with a `Retry-After` header and a `retryAfterMs` field in the body; an open breaker answers `503` the same way. `SyncError` on the client reads the header and backs off accordingly, so a guard response is a pause rather than an error the user has to act on.

`/sync/status` is throttled on the `pull` budget and requires a valid `deviceId`, because it returns the chain's **device list** — ids and names. Left open it was an enumeration surface: walk chain ids, harvest who is in each chain. The agent therefore sends its own `deviceId` with every status call. The roster is shown **only to a caller presenting the chain's write secret** in `X-Gistry-Write-Secret` (see §4). A registered device id is NOT proof: the id rides every pull row, and pulling needs only the public chain id, so the old row-existence check let an outsider read a member id from a pull and harvest the roster. A caller without the secret still gets the head and version, but its `devices` array is empty. Pinned by the smoke test's known-member-id-without-secret case and by the `status-nonmember-read` crashtest.

**Device membership is the write secret.** The chain id is public by design (it is the PBKDF2 salt and rides the pairing token), so `handshake` registers a device row — and returns the roster — only when the request presents the chain's correct write secret; a secretless (or wrong-secret) handshake still answers `200` with head/version/writeAuth so a direct API caller keeps reading, but it neither joins the roster nor sees it. This closes the crashtest `phantom-device-rows`, `member-rename-nuisance`, and `status-nonmember-read` accepted risks (all three now read REFUSED; pinned both ways in `tests/sync-smoke.ts` §16).

## Interesting Patterns

### 1. In-Memory → D1 Migration
Earlier versions stored blobs in a `Map` and then KV. Both were replaced: the current server is a Pages Function writing to D1 (SQLite), which persists across deploys and lets us allocate sequence numbers atomically.

Every route depends on the `GISTRY_DB` binding and degrades loudly when it is missing (never silently):
```typescript
if (!env.GISTRY_DB) return errorResponse('Sync storage is not configured', 500)
```

### 2. Device-Aware Filtering
Only pushed in later commit. Originally all devices got all blobs. Now:

- Each blob tagged with deviceId
- Pull filters excluding sender
- Prevents re-downloading own changes

### 3. Full State Push
Current design sends entire state each push. Trade-offs:

Pros:
- Simple (no operational transform)
- Works with gaps (any point-to-any sync)
- Offline-friendly (queue locally, push when online)

Cons:
- Larger payloads
- Later timestamp wins (not operational CRDT)
- No undo/redo from historical

Future could switch to incremental operations or CRDT.

### 4. Write auth: a chain needs its write secret, not just its id
Reading a chain only ever needed the passphrase, so anyone holding a QR could already read the blobs (they are ciphertext). *Writing* used to need nothing at all, which was the real hole: a chain id plus the ability to encrypt under any key was enough to append a blob, and one blob the client cannot decrypt pins its watermark below it forever (Gotcha 2).

Each chain now has a random **write secret**, minted by the device that creates it and carried to other devices in the pairing token:

```
chainId + writeSecret  ──handshake (creating device only)──▶  chains.push_hash
                                                            = SHA-256(writeSecret)
push { chainId, deviceId, data, writeSecret }  ──▶  compare, then store
```

Deliberately **not** derived from the passphrase. The server stores only SHA-256, so it never holds anything derived from the user's passphrase and the “blind relay” property survives. The secret is 32 random bytes in base64url (43 chars), compared with `constantTimeEqualHex` so a mismatch leaks nothing about how much of the digest was right.

`handshake` installs the hash **only when it creates the chain**. Inferring that afterwards would let anyone who knew the chainId take an existing chain over by handshaking with their own secret, so `chainIsNew` is read *before* `ensureChain`. The hash rides the same `INSERT` that creates the row (`ensureChain(db, chainId, pushHash)`), so a transient failure cannot leave a chain that exists without a secret and can never be claimed afterwards.

Pairing tokens are now `GS1-<chainId>.<writeSecret>`. The dot is unambiguous because base64url never contains one. A token without the secret is refused by `chainIdFromToken`; there is no read-only token form. The API still accepts a secretless handshake for a direct read-only caller, but the app never creates one.

**Pre-write-auth chains are gone entirely.** For about two hours in production a chain could be created without a secret and claimed later via `POST /sync/claim` — first-come-wins, which was a real takeover window (a claim could never read anyone's data, only deny future writes). Claim is retired: `handshake` REQUIRES the secret when the call creates the chain, checked BEFORE the chain row exists, so a refused handshake leaves nothing behind and no chain can ever come into existence unsecured. Push refuses a chain whose stored hash is missing (500 — a storage-integrity violation, never a legacy state), and `/sync/claim` answers 404.

**Membership rides the same secret.** The write secret gates not just writes but *membership*: `handshake` registers a device row and returns the roster only when the presented secret matches the chain's stored hash, and `/sync/status` shows the roster only to a caller presenting that secret in `X-Gistry-Write-Secret` — not merely a registered device id, which is public in every pull row. The chain id is public, so keying the device table on it alone let anyone who knew a chain id inject device rows, rename any device, and read the member list; those three crashtest bounds (`phantom-device-rows`, `member-rename-nuisance`, `status-nonmember-read`) are now refusals. A secretless handshake is still a valid read-only join at the API (200, no row, no roster). The app no longer creates one: pairing tokens always carry a secret, and a restored config without one is cleared so the device must pair again.

### 5. Guards: throttle, breaker, and WAF

Three guards, all in `functions/_shared/guards.ts`, wired into every sync data route. They are a *backstop* — Cloudflare's edge rate limiting still belongs at the edge — but the edge cannot see what the relay can: which chain a caller is hammering, and what a valid write secret looks like.

**Throttle (fixed window, in D1).** `migrations/0003_guards.sql` adds `rate_limits (key, window_start, count)`. One row per `scope:subject` bucket:

| Scope | Subject | Policy | Defends against |
|-------|---------|--------|-----------------|
| `push` | deviceId | 120/min | one runaway client |
| `push-chain` | chainId | 600/min | a chain being filled with junk blobs |
| `push-chain-bytes` | chainId | 96MB/day | a full-state ECHO loop — requests that look ordinary on every per-minute counter while filling the database (2026-10-25: 1220 × ~415KB snapshots hit the 500MB ceiling overnight). Charged after write auth, only for admitted writes; per-chain on purpose because the ping-pong shape has TWO devices each spending ~50% |
| `fanout-chain` | chainId | 120/min | a chain waking its devices more often than its writers push; over-budget rounds are skipped, never queued, because the catch-up pull is the correctness net |
| `pull` | deviceId | 240/min | a pull loop starving pushes of D1 time, and `status`, which draws the same budget before revealing the member roster |
| `handshake` | deviceId | 20/min | walking chain ids to enumerate chains |
| `attach` | deviceId | 120/min | one device PUTting/GETting attachment bytes (a save is ≤6 PUTs; a replication pass is one GET per missing id) |
| `attach-chain` | chainId | 600/min | a chain's devices filling the shared attachment table |
| `attach-chain-bytes` | chainId | 96MB/day (count = units = wire bytes) | the same echo-loop economics as `push-chain-bytes`, on pixels — re-uploading the same images between two devices would pass every request counter while filling D1. Charged after write auth, only for admitted writes |
| `write-fail` | chainId | 20/min | guessing a write secret — a MISSING or malformed secret is charged here too, so the cheapest flood (omit the field) is not free |
| `flood` | connecting IP (CF-Connecting-IP) | 1200/min | an identity-rotating flood: every other bucket is keyed by client-supplied ids, so this is the one bucket a caller cannot walk around. Checked FIRST in `guardRoute`, on every route. The header is set by Cloudflare and stripped if inbound; `X-Forwarded-For` is deliberately ignored. Missing header (tests, `wrangler dev`) skips the bucket |

`push` is sized from the client's own debounce, not from a guess: `SyncQos` pushes at most once per 1.5s (~40/min worst case), so 120/min means an ordinary client never sees a throttle and a loop hits it within seconds.

Two decisions worth keeping:

- **A refused request does not advance the counter.** Charging it would make a client that keeps hammering unable to recover until the counter happened to roll over, which reads as a permanent ban and is much harsher than the policy means.
- **A `write-fail` is a separate budget, not a `push`.** A third party guessing at a chain must not be able to spend the legitimate device's push allowance.

The counter is admitted with a **single conditional UPDATE**, because SELECT-then-UPDATE races: two concurrent requests would both read `count=0` and both be admitted. The `WHERE` decides admission (in-window and under the limit), the `SET` carries the reset rule as a `CASE` on `window_start` — same window means increment, different means start at 1 — and a refused request matches no row, so it leaves the counter untouched. A missing row is created with `INSERT OR IGNORE` and the same UPDATE is retried; the INSERT never decides admission, so two first requests still resolve through the UPDATE. The predicate deliberately sits on a normal UPDATE rather than `ON CONFLICT ... DO UPDATE ... WHERE`, which the crashtest FakeD1 subset rejects (the campaign runs these exact statements).

A stored `window_start` **in the future is treated as absent**. These timestamps come from whichever PoP served the request, so a device can legitimately see a window a few seconds ahead of its own clock; counting that as "inside the window" would refuse every request until real time caught up.

All relay responses also carry `Cache-Control: no-store` — responses contain chain ids, device names, and sequence numbers; no intermediary has any reason to cache them.

Fixed window, not a sliding log: a log grows per request and needs a read-modify-write of every recent hit. The known cost is that a caller can send `2 × limit` around a boundary — acceptable given the limits sit far above legitimate use and far below a flood's cost.

**Circuit breaker (in-memory, per-isolate).** After 5 consecutive failures (any uncaught throw, or any 5xx the handler produced on purpose except a 501 capability refusal) the breaker opens for 15s and requests get a fast 503 + `Retry-After` instead of a slow pile of timeouts. It protects *this isolate's* connection pool, so module scope is the right scope; a new isolate starts closed and just re-discovers the outage. Two subtleties, both bug-fixed during this pass:

- A failure while open does **not** re-arm the cooldown. If it did, a dead database under continuous traffic would push `openedAt` forever and the breaker would never serve a trial request — it would refuse everything permanently.
- `advanceBreaker` takes the remaining budget as a parameter rather than tracking a count internally, which keeps it pure and walkable in a test.

`withBreaker` wraps each route so an unexpected D1 throw becomes a breaker failure. Without it every route would need its own try/catch purely to feed the breaker, and the ones that forgot would starve it exactly when the database was down. A missing `GISTRY_DB` binding is deliberately *not* charged to the breaker: it is a configuration error that will not fix itself.

**WAF (cheap, conservative).** Rejects what is *structurally impossible* for a real client, so it cannot produce a false positive that blocks a user's sync: non-object bodies, `__proto__`/`constructor`/`prototype` keys, control characters in any field, >32 fields, a non-string `data`, and `data` over the size cap.

This is **not** a SQL-injection defence — every statement is already parameterised and no request field is ever concatenated into SQL. It targets the two things actually true here: requests that are not the protocol at all, and requests big enough to be a DoS. `data` is opaque ciphertext by design and is checked for size only.

**The body cap is enforced twice, and both checks are needed.** `MAX_PAYLOAD_BYTES` only bounds the `data` field *after* the body has been parsed, so on its own it does nothing about the memory cost of parsing a large body:

- `withBreaker` rejects on the declared `Content-Length` **before** the handler runs — the cheap case, where an oversized body is never buffered at all. It lives in `withBreaker` rather than in each route so a new route cannot forget it, the same reasoning as the breaker.
- `readJson` checks the real length after reading, for a chunked request that declares no length or lies about it.

Deleting either one is caught by a mutation test. The chunked test sends *valid* JSON padded into `deviceName` rather than truncated `data`, precisely so it isolates this cap from `MAX_PAYLOAD_BYTES` — an earlier version used malformed JSON and passed even with the cap deleted.

`pruneLimits` is wired: every 256th admitted request also runs a sampled sweep of the `rate_limits` table (`shouldSweepLimits` in `guards.ts`), using the `idx_rate_limits_window` index. This is what keeps the table bounded: a bucket row is created by the *first* request from a new subject, and per-subject limits do not bound how many new subjects arrive — a flood of fresh device ids creates one row per request. Refused requests never sweep (maintenance, not correctness), and a failed sweep is swallowed. **Two horizons, because the table holds two window lengths:** per-minute buckets are swept at 10 minutes, while the per-chain daily byte budgets (`push-chain-bytes`, `attach-chain-bytes`) are kept for 48 hours. A single 10-minute horizon deleted the daily bucket ten minutes in, resetting the 96MB/day echo-loop cap on every sweep. The daily `.github/workflows/maintenance.yml` runs the same two-horizon sweep over the whole table, plus blob retention and test-debris cleanup — see scripts/db-maintain.mjs.

### 6. Client QoS: debounce, coalesce, back off

`src/sync/qos.ts`. The server guards are the backstop; this is the first line, because a client that never gets ahead of itself generates no traffic to reject and the user never sees a throttle error.

`SyncQos` (a class in a ref, **not** a hook — it owns a timer that must survive re-renders) replaces the old bare `setTimeout` effect. Two invariants matter, and both are mutation-tested:

1. **`onPush` is never called concurrently.** A change arriving during an in-flight push sets `pending` and arms nothing; when that push settles it pushes the newest state once. Without this, N edits during one slow push become N queued pushes carrying snapshots nobody needs.
2. **A retryable failure is never dropped.** `pending` is re-set on a transient or unknown failure, so the retry always carries the newest state. A terminal 4xx (write auth, payload too large) stops the automatic loop because the same bytes cannot succeed; the change stays in local state and the next edit schedules a fresh push.

`syncNow` pushes through `flush()` rather than calling the agent directly, since the periodic refresh can fire while a debounced push is in flight.

**The push path must never sit behind an optional chain.** `SyncQos` is created on demand by `ensureQos()` in `App.tsx`, not in the render body. An earlier version built it during render and called `qosRef.current?.flush()`; since `handleEnableSync` does `setSyncEnabled(true)` and then `syncNow()` in the same task, whether the scheduler existed by the time `syncNow` reached it depended on whether React had re-rendered in between. When it lost, the *first* push after enabling sync was silently dropped — the one carrying the user's existing library to a brand new chain. Nothing caught it: `App.tsx` has no unit test and the browser suites run with no `/sync` backend. `sync:smoke` §8g now asserts the invariant textually, and both halves of it are mutation-checked.

Backoff is `min(base × 2^(attempt-1), max)` plus jitter, and a server `Retry-After` overrides the curve — capped by `maxMs`, so a hostile or buggy header cannot park a client for an hour. Jitter is not decoration: every device in a chain that hit a 429 at the same moment would otherwise retry in lockstep and re-trigger it immediately.

Failures arrive as `SyncError` (`status`, `retryAfterMs`, `.throttled`) rather than as prose, so `errorMessage` can tell a *pause* from a *failure*. A 429 reads as "changes are saved locally and will upload in about 30s", because the change is not lost — the scheduler is holding it.

## One-time secrets (self-destructing shares)

The first slice is shipped; `labs/prd-secrets.md` is the product contract and `labs/prd-tiers.md` the entitlement docket. Native wrappers stay parked (`labs/prd-native.md`).

**Shape.** A secret is a `GSEC1` binary container (text + multiple images) encrypted with AES-GCM under a random file key. Images are re-encoded through a canvas before encryption, which strips EXIF/GPS metadata and applies orientation; GIFs pass through unchanged so their animation survives (GIF has no EXIF/GPS block). The file key is wrapped twice: HKDF from the URL key (fragment, never sent) and, optionally, PBKDF2 from a password. The server receives only ciphertext plus `SHA-256(fileKey)` as a key check. A wrong URL key or password fails that check before the claim, so a mistyped secret is not burned.

**Routes.** `functions/api/secrets/`:
- `POST /api/secrets` create (entitlement bearer; server accepts client-generated ids)
- `GET /api/secrets/:id/key` public wrapped-key metadata
- `POST /api/secrets/:id/claim` one-time claim (claim lease + `claimId` retry)
- `POST /api/secrets/:id/password` creator password change/removal (version conflict 409)
- `POST /api/secrets/:id/revoke`, `DELETE /api/secrets/:id`
- `POST /api/secrets/status` creator receipts (claim time, IP, UA, country, views)
- `GET /api/secrets/quota`, `POST /api/secrets/enroll`, `POST /api/secrets/session`, `POST /api/secrets/upgrade`
- `POST /api/secrets/sweep` token-guarded payload cleanup

**Expiry.** The hosted creator desk offers finite TTLs only (15m, 1h, 6h, 24h, 3d, 7d). The relay API still accepts `X-Gistry-Expires-At: 0` (unlimited) for self-hosted and CLI callers; a free-tier unlimited secret would otherwise occupy storage until claimed or revoked.

**Payload storage.** `GISTRY_SECRETS` R2 binding when present, otherwise the D1 `payload` column (base64). R2 rows keep `object_key` and a null `payload`; D1 rows keep bytes in `payload`, capped at `D1_PAYLOAD_MAX_BYTES` (1 MB) because base64 inflation would blow the D1 row limit — larger payloads need R2 and get a clear 413. R2 object keys carry a random suffix, so two creates that collide on a client-chosen id cannot overwrite each other's bytes before the D1 uniqueness check. The client refuses a decrypt whose byte length disagrees with the metadata `size`. Claimed/expired bytes are deleted by `sweep` after the 60s claim lease; rows remain as creator tombstones. Pages Functions have no scheduled event, so `.github/workflows/maintenance.yml` calls the sweep with `GISTRY_MAINTENANCE_TOKEN` (a missing token is a visible skip, not an open door).

**Orphan sweep.** R2 is written before the D1 metadata row, so a create killed between the two leaves bytes no row references. The metadata write cleans up inline on the common error path; `sweep` also pages `GISTRY_SECRETS.list({ prefix: 'secrets/' })` and deletes objects older than a 60s grace window with no matching `object_key`. The grace window is load-bearing: without it, a concurrent create could have its object deleted between PUT and INSERT. `list` is optional on `R2BucketLike` so the D1-only fallback and older fakes still typecheck; a missing `uploaded` timestamp is skipped rather than guessed. The daily workflow loops while `processed=100` OR `more=true` (200 pages per call is the hard cap).

**Daily usage ledger (`migrations/0007_secret_usage.sql`).** `secrets` answers "what is active now"; the ledger answers "what has this subject spent today". One append-only row per admitted create (`subject`, `bytes`, `created_at`). Revealing or deleting a secret frees the active slot but MUST NOT refund the day's create/byte budget, or a client could delete and recreate forever. `readUsage` reads active counts from `secrets` and daily counts from `secret_usage`; `recordSecretUsage` runs immediately after the metadata INSERT and the two are treated as one admission (a ledger failure deletes the metadata row and payload). The ledger is pruned after 90 days by both `sweep` and `db-maintain`.

**Entitlements.** `secret_entitlements` stores only `SHA-256(token)`; a request presents the raw bearer. A sync chain exchanges its write secret through `session`; a standalone browser registers or asserts a passkey (`/api/passkey/register|login/...`) and exchanges the short-lived session at `/api/secrets/enroll`. The subject is `passkey:<accountId>`, where the account id is the credential that created the account; linked credentials share it. Never a caller-chosen device id. Turnstile gates registration when `GISTRY_TURNSTILE_SECRET` is set. `GISTRY_PRO_CODE` (comma-separated) is the manual upgrade path; no code means free. Free/pro limits live once in `src/lib/billing-plans.ts`, and both `src/lib/secrets.ts` and `functions/_shared/secrets.ts` re-export them; the server is the boundary and the smoke test pins the free table.

**Surfaces.** `/s/<id>#k=...` is the public reveal page (`src/components/SharePage.tsx`): reveal-not-visit, password, image save, best-effort blur/print curtain. The page probes `GET /key` before rendering the form, because the `p=1` fragment hint can outlive the secret: a claimed/expired/revoked 410 hides the password field and says the secret is gone, while the server metadata (not the hint) decides whether a password is needed. A 404 with no JSON body is treated as a backendless dev server, not as proof the secret is gone. The probe's `expiresAt` drives a timer: the form shows the expiry time and switches to the gone state when it passes, so a page left open does not keep offering Reveal. Revealed content also arms a 60s idle curtain (pointer/key/touch re-arm it), and a probe slower than 5s releases the form early; reveal re-checks the key, so the server still decides. `/secrets` is the standalone creator desk (`src/components/SecretsPage.tsx`): optional Turnstile, create, synced registry, copy/change password/revoke/delete, receipts. The desk refreshes creator status every 30s and on a visibility return, silently and with one in-flight request; it re-reads the registry after the await so a create/delete during the request is not overwritten. The created-link panel and password modal are derived from the current registry record: a claim, expiry, or sync tombstone hides the panel and closes the modal, with a `role="alert"` notice, instead of leaving a dead link or a Save that can only 410. Status transitions are announced through a polite `role="status"` notice, and a failed status tick shows the last successful check so a stale `active` row cannot look fresh; an `online` event triggers another pass. `public/_redirects` scoped rewrites serve both paths; the app burger, the sidebar footer, and the command palette link to the desk. Thread headers and individual messages carry share actions that open `/secrets?thread=<id>&message=<id>`; the desk prefills the message text and any images already stored on this device (`getAttachmentBytes`), and the created record carries `threadId`, `messageId`, `threadName`, and `size` so the list can filter by thread and show a receipt. Source deletion never silently revokes: `activeSecretsForScope` selects the active records for a message, selected messages, or a whole thread, and `revokeAttachedSecrets` calls the desk revoke route and marks the local registry `revoked` when the user checks **Revoke attached secrets** in the confirm dialog (unchecked by default; a failed revoke leaves the source deletion intact and reports the survivors). While that request is in flight the shared `ConfirmDialog` ignores Escape and overlay clicks and a ref refuses a second confirm, so one delete cannot launch two revokes; a 401 clears the stored desk token and stops before source deletion. The desk's own **Revoke** and **Delete** use the same dialog, so the two entry points share the lock and the cancel rules; desk failures render in the inline `role="alert"` notice instead of `window.alert`. `SecretRecord.size` is optional so records written before this field still merge. Client fetches time out after 60s (120s for payload transfers), so a stuck request cannot wedge the desk's in-flight status gate; the server accepts up to 16KB of GSEC/AES envelope over a plan's plaintext `totalBytes` so a max-size secret is not accepted by the client and then refused by the relay.

**Terminal handoff.** `bin/gistory-sync.mjs` (package `bin`, shipped in `files`) implements `gistory-sync secrets open <url>` with `--password`, `--output-dir`, `--json`, and `--base-url`; it imports the built `dist/lib/index.mjs`, so the CLI is the same crypto as the browser. Exit codes are the contract: 0 success, 2 already revealed/expired/revoked, 3 wrong/missing password, 4 unreachable relay. `test/secrets-cli.test.cjs` runs the real binary against a local `node:http` relay built with the library primitives. It must use async `spawn`, not `spawnSync`: the relay lives in the test process, and `spawnSync` blocks the event loop so the child can never reach it (that was the 30s-timeout failure mode).

### 7. Secrets registry: optional payload field, tombstones, two sync entry points

The creator's one-time-secret registry rides the normal sync payload as
`SyncData.secrets` plus `SyncData.secretDeletes` (both optional so payloads
from older package versions still merge). It is an LWW map keyed by secret id:

- records merge by `updatedAt` with the memstruct deterministic tie-break
  (`pickRecord`), so any merge order converges;
- a delete writes a tombstone (`id -> deletedAt`), tombstones merge by max
  timestamp, and a record edited AFTER its tombstone survives;
- the cached server status (`active`/`claimed`/`revoked`/`expired`) rides the
  record's `updatedAt`; a status refresh bumps it, so a claimed/revoked receipt
  is not overwritten by a stale `active` record on another device;
- old payloads must not erase local keys: `mergePayload` falls back to the
  local records/deletes when a remote payload omits the fields;
- the creator status response carries `passwordRequired`, so a password change
  on another device updates the desk's copy-link hint, not just the version;
- `gistory_secrets_registry` and `gistory_secrets_deleted` MUST stay in
  `src/sync/idb.ts` `SYNC_KEYS`. They use `stGetString`/`stSetString` like the
  rest of the sync state; without the entries a localStorage-era upgrade
  hydrates an empty map and the desk silently loses every record. The
  `storage-migration` UI suite pins both keys.

Two rules are load-bearing and easy to miss:

1. **`syncFingerprint` must include `secrets` and `secretDeletes`.** The
   fingerprint is the echo-loop guard; omit the registry and a registry-only
   change looks like "merge changed nothing", so the push is skipped forever.
2. **The service-worker wake path must load and save the registry too.**
   `loadSnapshot`/`saveSnapshot` in `src/sw/sw.ts` use the same registry module.
   A wake that merges secrets and then drops them from IDB would be the
   variables bug again, and a later page save would overwrite the merge.

The standalone `/secrets` desk renders outside App, so `src/lib/secrets-sync.ts`
runs its own registry-only agent when a chain is configured. A partial payload
`{ secrets, secretDeletes }` is safe: `mergePayload` retains local threads when
the remote payload omits them. It pulls/merges, pushes only when the canonical
registry fingerprint differs, and de-duplicates before each request so a
no-change pull cannot start an echo loop. The app clears a restored config that lacks a write secret, and the standalone
desk's registry sync now does the same: no secret means the desk stays local
rather than entering a half-working read-only mode.

## Billing gateway (provider-neutral, Railyard-ready)

Billing is a **gateway**, not a Stripe integration. The portable core is
`srv/billing/`; the provider is replaceable at two seams:

```
srv/billing/{plans,types,store}.ts   plan catalog, subject grants, LWW event apply
srv/billing/{contract,gates,service}.ts
                                     descriptor, typed refusals, one gateway door
adapters/billing/{manual,none,stripe}.ts
                                     provider shape: plans + optional capabilities
connectors/billing/stripe.ts         provider wire: HTTP + signature verification
```

The route layer is deliberately thin. `functions/api/billing/*` parses the
request, enforces entitlement/auth/guards, then calls `createBillingGateway()`.
The gateway exposes `descriptor()`, `plans()`, `status()`, `checkout()`,
`portal()`, `verifyWebhook()`, and `apply()`. A capability the adapter does not
offer is a `BillingGateError` (`billing_unavailable`, 501), not a provider
crash; unknown paid plan ids are `unknown_plan` (400). Provider calls become
`billing_checkout_failed` / `billing_portal_failed` (502).

`BillingAdapter` carries an optional DSL: `capabilities`
(`manual|checkout|portal|webhook`) and `events` (the normalized event names).
`describeBillingAdapter()` derives them from the methods when an adapter does
not declare them. `GET /api/billing/plans` returns `{mode, adapter,
capabilities, events, plans}`, and `GET /api/billing/status` returns the same
descriptor under `billing` plus `linked`, so a client renders actions from
data instead of guessing a provider.

The client is `src/lib/billing.ts` (DOM-free; exported from the package). The
in-app desk is `src/components/BillingPage.tsx` at `/#/billing`; the public
catalog is `src/components/PricingPage.tsx` at `/pricing/`. Both read the same
plan catalog (`src/lib/billing-plans.ts`) the relay enforces.

**Chain binding is proven, not declared.** A checkout may carry `chainId` only
with the chain write secret; the route compares the hash before the gateway
sees the request. The provider then grants both the account subject and
`chain:<id>`, so one subscription covers the account and the chain's
attachment quota. A subject with no customer link falls back to a sibling
subject on the same `billing_accounts` row (`findBillingCustomerLink`), which
is what lets either the passkey or the chain open the same portal.

**Railyard acceptance test:** replace `adapters/billing/` and
`connectors/billing/` with another gateway, keep `srv/billing/`, the routes,
and the D1 tables. If that requires editing product policy, the seam leaked.

**Appstruct payments is a ledger, not a gateway.** `@creadev.org/payments@0.3.1`
owns money, the payment state machine, the store port, a gateway port, a Stripe
provider, and a D1 store. It still does not own plans, subscriptions,
entitlements, or what a plan means. Keep `srv/billing/` as the product gateway
and use `payments` for the money/ledger seam. The D1 store now comes from
`@creadev.org/payments/store-d1`; `migrations/0013_payments_store_d1.sql`
aligns the 0012 columns with its `amount`/`refunded` names, and
`migrations/0014_payment_ledger_append_only.sql` adds the `BEFORE UPDATE` /
`BEFORE DELETE` triggers that make the ledger append-only in D1 (SQLite has no
`REVOKE`). `tests/payments-smoke.ts` runs `storeConformance`, 20 concurrent
appends, and the two trigger refusals against real SQLite. Do not add `security`, `db`, or `encrypt` wholesale:
Gistory's D1 guards, D1 write model, and chain-key derivation are different on
purpose.

## Gotchas

### 1. Same Passphrase + Same chainId = Same Key
Derivation salts with the **chainId**, never the deviceId:
```typescript
key = await deriveKey(passphrase, chainId)
// chainId is shared (via the pairing QR) → all devices in the chain share a key
```

Historically this salted with the deviceId, which made every device derive a different key and broke sync entirely (each device could only decrypt its own blobs). If you ever need per-device keys again, you need a key-wrapping step first — do not simply change the salt back.

The deviceId is still used for identifying the author of a blob (so pulls can filter out your own changes). It is no longer a merge tie-breaker — that is the record's content hash (`src/sync/order.ts`), so the merge never needs to know who sent a record.

### 2. Sequence Watermarks
Pulls are a single indexed query, not a per-sequence walk:

```sql
SELECT seq, device_id, data, created_at FROM blobs
WHERE chain_id = ? AND seq > ? AND device_id <> ?
ORDER BY seq ASC LIMIT ?
```

- `since` is the client's watermark, persisted per chain as `gistory_seq_<chainId>`.
- Because own blobs are filtered out, the client must be able to jump the watermark to `serverSeq` even though the skipped rows included its own writes. It does that only once a page comes back short (`blobs.length < limit`).
- A full page (500 by default) means "there is more" — the client loops with `since = last returned seq` until a short page, so gaps are impossible.
- If a blob fails to decrypt, the watermark stops *before* it so the blob is retried on a later sync rather than silently dropped.

### 3. Clock Dependency
Conflict resolution uses timestamps. If devices have wrong clocks:
- Device A at 10:00 → edits itemX
- Device B at 09:55 → edits same itemX
- Later: B's clock is wrong, thinks 09:55 < 10:00
- Resolution: B accepts A's change (correct)
- Reverse: If A's clock shows 09:55, B's shows 10:00 → A accepts B's (also correct per clocks)

Winners follow clock. Future: vector clocks or Lamport timestamps can fix.

### 4. Message edits carry their own `updatedAt`
Threads and projects have always had `updatedAt`, but `Message` originally only had `createdAt`. Since `updateMessage` changed `content` without touching any timestamp, two devices holding the same message compared equal times and the merge fell back to a tie-break — so a content edit could be silently reverted. `Message` now has an optional `updatedAt`, `updateMessage` sets it, and `mergeMessages` compares `updatedAt ?? createdAt` (for both the tombstone check and the win check). The fallback keeps messages saved before this change mergeable.

### 5. Import merges by id, and never resurrects a tombstone
`importData` merges threads/projects/messages by id. Messages used to be concatenated, so re-importing the same backup duplicated every message; they are now folded into an id-keyed map (keeping the most recently edited copy). `importData` also accepts the local tombstone registry so importing a backup does not resurrect something deleted on this device.

### 6. Arrangement (pin, drag order, collapse) is generic and synced
Threads, messages, and projects can all be **pinned**, **reordered by dragging**, and **collapsed**. Two different mechanisms back that:

**Pinning** is not a separate channel: `togglePinThread`, `togglePinMessage`, and `togglePinProject` each flip `pinned`, set or clear `pinnedAt`, and bump `updatedAt`. The merge already replaces whole items by LWW on `updatedAt ?? createdAt`, so the newest pin state wins on every device with **no merge change**. Keep that invariant if you add another pinnable kind; a toggle that forgets to bump `updatedAt` looks correct locally and loses the merge.

**Drag order and collapse** live in `src/sync/view-state.ts` — a `ViewState` keyed by item id, shipped inside the normal sync payload as `SyncData.view`. Each entry is replaced **as a whole** by the same memstruct total order as content (clock, then content hash). It is deliberately *not* on the item models: a reorder rewrites one map key, so it can never clobber a concurrent rename of that thread.

Keys are **namespaced by the surface that owns them**, not all bare item ids:

| Key | Owned by | Holds |
|-----|----------|-------|
| `<threadId>` | home board, projects grid, project detail | `rank` |
| `<messageId>` | thread view | `rank` |
| `message:<messageId>` | thread view | `collapsed` |
| `<projectId>` | projects grid | `rank` |
| `project:<projectId>` | sidebar group | `collapsed` |
| `section:home-projects` | home board | `collapsed` |

A thread is arranged in several places at once, so rank and collapse for the same item need different keys. **Anything that reads or prunes these keys must use `viewKeyItem(key)`** to get the item id back, not string-match the whole key. Three call sites got this wrong in a row: `pruneView` and `App.forgetView` (comparing the full key against the alive-id set, so every collapsed message and sidebar group was wiped by the next sync) and `viewFor` in `store.ts` (so exporting a thread silently dropped its collapsed messages).

Ranks are fractional. The first drag in a group renumbers it (`RANK_STEP` = 1024); after that a drag writes **only** the moved entry, at the midpoint between its new neighbours, and renumbers the whole group again only when the gap drops below 1. That is what keeps two devices reordering different rows from fighting. `sortPinnedFirst` applies rank **before** pin-first, so once a user has arranged a list by hand the active sort control no longer overrides them; items with no rank fall through to pin-first, then the sort.

**Reordering under an active search filter** is a different code path: only the matching rows are visible, so ranking the visible ids would hand them 1, 2, 3… while hidden rows kept their old ranks and the two sets collided. `App.reorder` detects this (`allIds.length !== ids.length`) and switches to `moveWithinSubset` + `applyFullOrder`, which splices the move into the *full* order and renumbers every id, hidden ones included. `SortableProvider` forwards `allIds` for this.

`onReorder(ids, from, to)` always means "here is the current order, move `from`→`to`" — the consumer performs the move exactly once. `SortableProvider` reports indices; it must not pre-apply `moveItem` as well.

Drag handles are pointer-based (`src/ui/sortable.tsx`), not HTML5 drag-and-drop, because the native API does not work on touch. ArrowUp/ArrowDown on a focused handle reorders one place, so reordering is never pointer-only. Every arrangeable surface renders one: home threads/projects, the projects grid, thread messages, project detail rows, and sidebar project groups.

### 7. A restored device must be handed its write secret
`App.tsx` restores the sync agent from localStorage on load. The write secret lives **only in agent config** — `SyncAgent` never reads storage itself — so the restore path must pass it: `ensureAgent(key, chain, writeSecret)`. An earlier version read the secret and then dropped it on the floor; the device passed handshake and then got **401 on every push** — reads worked, writes falsely demanded re-pairing, and nothing caught it (App.tsx has no unit test, the browser suites run with no `/sync` backend). `sync:smoke` §9 asserts the wiring textually, same reasoning as §8g. Found by finally wiring ESLint: the unused variable WAS the bug.

### 8. Maintenance SQL: seq is only unique per chain, and NULL lies
Two traps the maintenance script's self-check caught before they reached prod:

- **`WHERE seq IN (...)` spans chains.** "Keep the newest N blobs per chain" computed one chain's victims and then matched them by bare `seq` — deleting those sequence numbers from *every* chain, including the newest blob of a quiet chain. The outer DELETE must match `(chain_id, seq)` as a row value.
- **`MAX(...) < cutoff` is NULL when there are no rows.** A live-test chain with no blobs (handshake-only debris — a chain-creation flood makes nothing else) survives a `MAX(created_at) < x` guard forever. `COALESCE(MAX(...), chains.created_at)`.
- **Numeric knobs from a dispatch must be clamped, not defaulted.** `--keep` and `--days` arrive from CLI flags and a workflow_dispatch input, and `Number(-1) || default` is truthy — the default never fires, so a negative `--keep` interpolated `rn > -1` and would have deleted every blob of every chain. `maintenanceSql` clamps both knobs (≥1, fractions floored, 0/NaN → defaults) at the single point `--status`, apply, and `--check` share.

`bun run db:maintain:check` pins all three against a real SQLite fixture; run it whenever the maintenance SQL changes.

### 9. Standalone pages must hydrate storage before reading

`stGetString` in browser mode reads the in-memory map that `ensureStorageReady()` fills from IndexedDB. The app shell calls it during boot, but `/secrets` and `/s/<id>` render outside `App`, so a standalone page that reads `stGetString` at render time sees an empty map even when IndexedDB holds data. `SecretsPage` therefore calls `ensureStorageReady()` in an effect before loading the local secret registry, and `connect()` awaits it before reading `gistory_chain_id` / `gistory_write_secret`. Without that, a direct visit to `/secrets` silently lost the creator registry on reload and enrolled a new device token instead of reusing the sync chain. Pinned textually by `tests/secrets-smoke.ts` §Client wiring. A storage event needs the same care: browser mode reads the mem map, so `onSecretRegistryChange` must adopt the event's `newValue` into that map (`stAdoptStorageValue`) before the listener re-reads. Without the adopt step the listener fires but sees stale state, and a secret created in a desk tab never reaches the app tab until a reload; `tests/ui/secrets-delete-revoke.mjs` opens a sibling tab and pins the delete dialog.

### Secrets create replay, token cap, and clipboard

- **A lost create response is retried, not orphaned.** `createSecret` retries once with the same client-generated id on a network error or 5xx. `POST /api/secrets` replays the metadata (`200`) only when the same creator presents the same key check for an `active`, unexpired row; a different subject/key or a claimed/expired/revoked row still answers `409`. The replay runs before the quota check and never re-stores bytes or charges usage.
- **Entitlement tokens are bounded.** `issueEntitlement` prunes expired rows for the subject and keeps at most `MAX_ACTIVE_ENTITLEMENTS` (20) newest active tokens. This is a storage bound; an old device token beyond the cap is invalidated.
- **Clipboard is not assumed.** `src/lib/clipboard.ts` tries `navigator.clipboard`, then a prompt. Settings, ThreadView, and Lander use it; a plain-HTTP or permission-denied context must not throw inside a click handler.

### 9. Passkeys are identity, not encryption

`/api/secrets/enroll` used to trust a caller-chosen device id: Turnstile proved a
human, not possession of the device, so a known no-sync id could be enrolled by
someone else. Passkeys replace that trust-on-first-use with a public-key proof.

- **The relay stores public keys only.** `functions/_shared/passkeys.ts` parses
  the CBOR attestation object, authenticator data, and COSE key, and stores a
  JWK. Registration does not trust an attestation statement; the credential
  must sign every later challenge, so the stored public key is the only thing
  that can authenticate that subject.
- **A challenge is one row, one use.** `passkey_challenges` binds kind
  (`register`/`login`) and, for a known credential, the credential id. It
  expires in five minutes and is consumed by a single `DELETE ... RETURNING`,
  so a concurrent replay reads as expired even when the signature would
  otherwise pass. The RP id and exact origin are checked at verify time against
  the request, not stored in the challenge.
- **User verification is required.** Both registration and assertion must carry
  the UV flag (0x04); the options ask the browser for `userVerification:
  'required'`. A security key that only reports presence is not enough for a
  secrets identity.
- **A session is single-use and short-lived.** `passkey_sessions` stores only
  SHA-256 of a 32-byte bearer, expires in five minutes, and is consumed by a
  single `DELETE ... RETURNING` in `/api/secrets/enroll`. The subject is
  `passkey:<accountId>`, so a device id cannot be claimed or shared.
- **An account is several credentials.** `passkeys.account_id` points at the
  credential that created the account. A linked credential keeps that id, so
  login through any of them resolves to the same subject and quota. Existing
  passkeys were backfilled with their own credential id by
  `migrations/0009_passkey_accounts.sql`, so old subjects did not move.
- **Adding a credential needs the account or a one-time code.**
  `/api/passkey/register/options` with an account bearer binds the challenge to
  that account. `/api/passkey/link/code` mints a five-minute, single-use code
  (SHA-256 only) so a second device can bind a new credential. Verify requires
  the same bearer or consumes the code, so a challenge id alone cannot add a
  credential. Account-bound challenges skip Turnstile; a brand-new account
  still needs it.
- **Legacy device subjects can be folded in.** `/api/secrets/link` takes the old
  `device:` bearer plus an authenticated account bearer and atomically moves
  `secrets.creator_subject`, `secret_usage.subject`, and
  `secret_entitlements.subject`. The old token keeps working and now resolves
  to the account. A token that is never linked remains readable until its own
  expiry; there is no implicit subject rewrite. The desk's legacy card accepts
  a link code, so an old device can fold into an existing account instead of
  only creating a new one.
- **The unauthenticated passkey routes are throttled.** Options and verify draw
  `passkeyOptions`/`passkeyVerify` (30/min per edge IP); enrollment draws
  `secretEnroll` (10/min); link-code minting and legacy linking draw
  `passkeyLink`/`secretLink` (10/min). Registration verify needs Turnstile only
  when it creates a brand-new account.
- **The generic routes are reusable.** Registration/login are under
  `/api/passkey/*`, not `/api/secrets/*`; a future surface can add its own thin
  exchange without another WebAuthn implementation.
- **A passkey insert must use RETURNING.** D1 reports affected rows as
  `meta.changes`, not a top-level `changes`. Treating an absent top-level count
  as success let a second registration reuse an existing credential id and mint
  a session for the row it did not write. `storePasskey` now returns whether
  `INSERT OR IGNORE ... RETURNING` produced a row; `affectedRows` is the shared
  reader for `meta.changes` with a test-double fallback.
- **A missing passkey row is not every 401.** Login verify answers an unknown
  credential with `code: unknown_passkey`; the client re-registers only for
  that code (or a 404), never for a cancelled prompt, a wrong credential, a
  wrong origin, or a replayed sign count. Treating every 401 as "the server
  forgot this credential" silently created a second account.
- **Crashtest enrolls through the real passkey routes.** `crashtest/synthetic-webauthn.ts`
  supplies a synthetic P-256 authenticator; `secretFixtureEnroll` runs the real
  registration, session exchange, and `/api/secrets/enroll` path, so the secrets
  pack no longer mints a fixture entitlement. `tests/passkey-smoke.ts` holds the
  adversarial assertion matrix (wrong origin, RP, sign count, replay, races).
- **Credentials are per account, not per browser.** A new account gets a new
  quota; an existing account adds another credential from the desk or with a
  one-time link code. There is no hidden device-id fallback.

### 9. An out-of-key device must not push

A join with the wrong passphrase is not harmless. The device still holds the chain id and the correct write secret, so the server accepts its handshake and its pushes. If it pushes its local snapshot under the wrong key, every other device hits an undecryptable blob, and the watermark deliberately stops before that blob (Gotcha 2), so one typo can pin the chain.

`isOutOfKeyPull` in `src/sync/errors.ts` is true when a pull has decrypt failures and no peer blob decrypted. `App` records that in `outOfKeyRef`; `pushSnapshot` refuses to write and shows the turn-sync-off-and-rejoin error until a later pull reads at least one peer. The service worker has the same protection in its push condition (`failures === 0`). Keep both guards. A pull that decrypted at least one peer is left writable: this device's key is demonstrably right and the failing peer is the odd one out. `sync:smoke` pins the helper, the App wiring, and the pairing-modal dialog labels.

### 10. A flex child with user text needs min-width: 0

Project names are user text and can be one unbroken token (a URL, a code
identifier). As a flex child, `.project-name` kept its default `min-width:
auto`, so the token widened the home board to 757px inside a 390px viewport
(project detail 1441px, thread view 1042px). A fixed drawer with `right: 0`
then sits at the layout viewport's right edge, which on a phone can be outside
the visual viewport. `.project-name`, the project-detail title, and
`.thread-title` shrink and break inside themselves, the board project
link/card header carry `min-width: 0`, and both drawers clip horizontal
overflow. `edge-flows` J seeds a 96-character unbroken name and checks the
board, projects grid, project detail, thread view, drawer, and label at 390px,
320px, and 1280px. At 360px and below the app header also wraps its
action row instead of clipping the burger.

The same class hid in tag chips: `.tag` carried `white-space: nowrap`, so one
long tag widened the phone document to 953px and squeezed the thread title to
one character per line. `.tag` now has `max-width: 100%`, normal wrapping, and
`overflow-wrap: anywhere`; `.thread-tags`, `.meta-tags`, and `.thread-projects`
carry `min-width: 0`; and home rows put the link and tags in `.thread-main`,
which stacks them on a phone so the tag cannot steal the title's width.
`.project-tag`, `.device-name`, `.device-last-ip`, and the Settings rename
button follow the same rule. `edge-flows` K pins the closed-menu gap and the
minimum title width, and the public burger now sits above its open drawer so
the same control can close it.

### 11. Nested dialogs own Tab

`useDialogFocus` (src/ui/dialog-focus.ts) skips its Tab trap while focus is
inside a nested `[role="dialog"]`. Without that, an outer sidebar or variables
modal would pull focus back to its own first/last element out of a confirmation
that opened on top. Each dialog keeps its own trap; the outer one resumes when
the inner unmounts. The in-app sidebar uses the same hook, so it traps Tab,
starts on Close, and restores the burger on close; the public drawer has its
own link cycle for the same reason.

### 12. A fixed drawer makes any horizontal overflow look like a gap

The sidebar itself was fine. `/secrets` prints selected image file names in
`.secrets-muted`, and a camera-roll name is one unbroken token; six of them
widened the document to 559px inside a 390px viewport. The fixed drawer then
sat at the layout viewport's right edge, so closing it left the overflow
visible as a gap the width of the drawer. `.secrets-muted` now has
`min-width: 0` and `overflow-wrap: anywhere`, and the desk/card/list columns
carry `min-width: 0`. `tests/ui/secrets-expiry.mjs` uploads six unbroken names
at 390px, opens and closes the burger, and asserts `scrollWidth <= innerWidth`
with `scrollX === 0` after close. When a drawer "leaves a gap", measure
`document.documentElement.scrollWidth` before blaming the drawer.

### 13. Object URLs belong to the reveal, not the render

`SharePage` used to build blob URLs in `useMemo` and revoke them in an effect keyed on the URL array. React StrictMode runs that cleanup once and remounts, so the remounted tree rendered URLs that had already been revoked. Build the URLs in the reveal handler, keep them in a ref for unmount cleanup, and let state hold only the strings the render reads. An async reveal must also re-check a mounted ref after every await, or an unmount mid-fetch can create an orphan URL.

`ThreadView`'s composer previews follow the same ownership rule: the picker owns the preview URL, `handleAdd`/`removePendingImg` revoke it at the action that ends its life, and an unmount effect revokes anything still pending. `MessageImages` revokes the URLs it created when its attachment list changes or the component unmounts, and a rejected IndexedDB read becomes the same "stored on the device that added it" fallback as a missing row rather than an unhandled rejection.

### 14. Public pages are served with a trailing slash

`ssr.config.js` defines the public route paths (`/why/`, `/what/`, `/about/`, `/terms/`, `/privacy/`) and prestruct emits `dist/<route>/index.html` from them; the canonical tag, sitemap `<loc>`, `llms.txt`, and internal links all agree on that form. A slashless link still works (the directory index resolves), but it creates a second URL shape for the same page. `test/seo-trailing-slash.test.cjs` pins the config paths, and `tests/ui/mobile-nav.mjs` asserts the drawer lands on `/terms/`. React Router matches both forms, so the client route does not need a redirect.

The `/secrets` alias is deliberately different: it is a path-routed app entry (rewritten to the shell), not a public SEO page, and it carries `noindex`/`no-store` headers.

### 15. Async secrets work belongs to the token that started it

`SecretsPage` can change accounts while a status or quota request is in flight. The status response used to be applied after the await with no identity check, so a late 401 from the old token could call `expireSession()` and sign the new account out, and its rows could relabel the new desk. `tokenRef` is updated synchronously by `commitToken()` (never only in render), every status/quota response checks `requestToken !== tokenRef.current`, and a `mountedRef` stops writes after unmount. The same check covers the quota catch path, not just the success path.

The same rule covers mutations: create, revoke, delete, password change, and pro-code upgrade each capture the token that started them and ignore a settle from a replaced account, so an old 401 cannot call `expireSession()` on the new one. `refreshStatuses` reads `tokenRef.current` and, when the token changed while a request was in flight, queues one fresh pass after the busy gate opens; without that, the new token's effect skipped on the busy flag and its rows stayed stale until the 30s timer.

The registry sync has a matching lifecycle trap: its first `pullRegistry()` is awaited before the interval is installed. If the desk unmounts during that pull, cleanup has already run and the new interval would never be cleared. The initial path checks `stopped` again before `setInterval`. `SharePage` and the desk also clear their 1.6s copy-confirmation timers on unmount and re-check `mountedRef` after the clipboard await. `tests/secrets-smoke.ts` pins these guards textually; the real behavior is exercised by `tests/ui/secrets-refresh.mjs` and `tests/ui/share-status.mjs`.

### 16. Post-delete feedback must outlive the surface that raised it

Deleting the open thread unmounts `ThreadView` and navigates away, so a page-local warning state disappears before the user can read it. Post-delete warnings (a secret that survived a failed revoke) go through `notify()` in `src/ui/notice.ts` and render in `NoticeHost`, which is mounted once above the routed page. `ConfirmDialog`'s `error` prop is the different channel: it stays inside the still-open dialog for a retry (a missing handler or an expired desk session). Do not move that inline error to the global notice; do not put a post-delete warning back into component state.

### 17. Deleting the open surface must move the route

The hash is what survives a reload or a shared link, so the route and the selection must move together. `deleteThread` therefore navigates to the next surviving thread (or `/` when none is left) when the deleted id is the current route; setting the selection alone left `#/t2` on screen while `ThreadView` rendered a different thread. `deleteProject` does the same for `/project/<id>`, landing on `/projects` instead of the "Project not found" page. The move uses `navigate(..., { replace: true })`, so Back skips the dead route instead of reopening it. The render branch has the matching invariant: `ThreadView` is chosen only when `route.params.threadId` is set, never from `currentThreadId` alone, or an unknown hash would render whichever thread was selected before it. The home board is a single shared element for the `/` route and the unknown-route fallback; the two copies had already drifted once (the fallback lost the navigation handler), so do not rebuild that prop list per branch. Pinned by `tests/ui/flows.mjs` (open and last thread, history length, `#/not-a-route` falling back to the board, and a thread link from that fallback opening) and `tests/ui/project-detail.mjs` (open project and history length).

### 18. Passkey challenges are stored raw; sessions are hashed

`passkey_challenges.challenge` is the nonce the authenticator signs, kept for its five-minute life and matched in constant time. `passkey_sessions.token_hash`, `passkey_link_codes.token_hash`, and `secret_entitlements.token_hash` are SHA-256 digests. Do not describe the challenge as hashed in public storage copy; the security and privacy pages name it as a short-lived one-use value and reserve "hashed" for the tokens.

## Background Sync (Web Push — rollback steps 1–5 shipped, labs/prd-sync.md)

A successful push wakes the chain's OTHER subscribed devices via a silent VAPID-signed `aes128gcm` ping (RFC 8291; payload `{chainId, n}` — opaque by design). The pipeline:

```
push stores blob ─▶ sendFanOut (functions/_shared/push-fanout.ts)
                   ├─ only if VAPID_* env present (else total silence)
                   ├─ fanout-chain budget (120/min per chain): SKIP, never
                   │   queue — the catch-up pull is the correctness net
                   ├─ wakeOne per target (≤50 rows): 2xx → stamp last_seen,
                   │   404/410 → DELETE the row, failed → left for the sweep
                   └─ any throw is swallowed — a wake must never hurt its push
▶ FCM/autopush ─▶ OS wakes dist/sw.js (esbuild of src/sw/sw.ts — it imports
                   the REAL agent/merge/idb modules, no copied logic)
sw: if an APP page is open (hash #/ or the path-routed /secrets entry —
    a lander or share client cannot carry it) →
    BroadcastChannel-nudge the page (it pulls/merges/renders itself) and stop
    (else) hydrate → pull → decrypt → merge → nudge → push merged snapshot
      ONLY when the merge actually changed content (syncFingerprint before vs
      after — envelopes carry a fresh sentAt, so an unchanged snapshot would
      look new to every other device and the two closed-tab workers would
      pong full state at each other forever. That loop is the 2026-10-25
      incident that filled D1). The page's own push path has the same guard:
      pushSnapshot no-ops when content matches the session's last push
```

Rules worth keeping:

- **One writer per store, per moment.** If the SW pulled–merged while a page was open, the page's next local save would overwrite the SW's merge with its stale snapshot and bounce the same blobs around the chain — the redirect (`/clients.matchAll`, live app pages + an in-flight gate so two pings cannot race two wake rounds) strikes the double-writer at the root. A live app page is a `#/` hash route or the path-routed `/secrets` entry (`isAppClientUrl`); a share page and the lander are not writers. A frozen background tab drops the immediate pull; its unfreeze visibility handler catches up, so correctness is paced, never lost.
- **Config that can never work is OFF, not half-on.** `vapidFromEnv` refuses a subject outside RFC 8292 §5.1 (`mailto:`/`https:`) — push services 401 every wake it appears in, reading as "subscribed but never woken".
- **One quiet notice is Chrome's `userVisibleOnly` requirement, not decoration.** A closed-tab push with no visible notification spends Chrome's silent-push budget (6/day even for a maximally engaged site); once spent, Chrome shows its own generic "site updated in the background" notification. `runWake` therefore calls `showWakeNotice(0)` on the closed-tab path before pulling, which shows one `silent: true` baseline notice if none is visible. The redirect path does the same when no tab for the origin is visible (`hasVisibleClient`): a hidden app tab still owns the wake for the single-writer rule, but it does not satisfy Chrome's visible-tab exemption. Opening an app page calls `clearWakeNotice()`; turning background sync off does the same. Without this baseline, coalescing the opt-in badge only prevents our own notifications and leaves Chrome's generic ones in place.
- **The badge (optional, step 6) computes its count in the SW, never the wake.** The relay is blind to chain data, so "N new messages" is a snapshot diff in `newMessageCount` and shows only via an opt-in shared pref (`gistory_notify_wake`, read by both page and worker), gated on the no-live-app-page path (a visible page is nudged and needs no popup; a hidden app page owns the wake but keeps only the quiet baseline notice). `notificationclick` focuses an existing app window first, then opens `APP_URL` (the app root) in a new one — `clients.openWindow` resolves a relative URL against the worker, not the app.
- **A badge update is coalesced, not refreshed.** Replacing the same `tag: 'gistory'` notification on every wake still reads as a notification stream to Chrome and the user. `src/sw/notify-policy.ts` allows at most one count update per 10 minutes; counts refused by the cooldown accumulate in `gistory_notify_pending`, and the notice is `silent: true` / `renotify: false`. A baseline show does not start the cooldown, or the count update in that same wake would be refused. The pure policy is tested in `sync:smoke`; the SW checks `getNotifications({ tag: 'gistory' })` before showing.
- **Request notification permission inside the click, not after an await.** `enableAndSubscribe` starts `Notification.requestPermission()` before `fetchSyncConfig()` and runs the probe in parallel. Awaiting the probe first can outlive transient user activation, which is the unsolicited-prompt pattern Chrome flags as notification spam.
- **Wake outcomes are tail-visible.** `pruned`/`failed`/budget-skip always log (`[wake] …`, hostname-only — the endpoint path carries a subscription token); a full round summary logs when `DEBUG_WAKE=1` is on the Pages project. Client-side `gistory_draft_*` rows of deleted threads are swept on boot, on local delete, and after every merge-with-changes (`sweepDrafts`).
- **Turning sync off is a wake teardown, not just a UI toggle.** `handleDisableSync` calls `unsubscribeBackground(chain, device)` while the chain write secret is still in storage, before it clears the sync keys. Without that, the relay keeps the wake row and the browser keeps its subscription, so a device with no passphrase is still woken and Chrome substitutes its generic notice. The teardown is endpoint-scoped: if a quick disable/re-enable creates a new subscription while the DELETE is in flight, it neither unsubscribes that new endpoint nor erases it from storage.
- **A chain switch is a cancellation boundary.** `handleDisableSync` bumps `syncEpochRef` and stops the QoS scheduler before clearing keys. An in-flight pull that lands after the switch must not merge, push, or surface an error for the old chain; `syncNow` checks `syncAgentRef.current !== agent` after the network round trip, and `pushSnapshot` refuses to send a snapshot built for a replaced agent. The epoch `finally` deliberately does not clear a newer run's busy flag.

- **The ping is pacing, not truth.** Watermarks + catch-up-on-open are the correctness net; every other path already works without it. The fan budget sits above an ordinary client's debounce-driven push rate, so a well device never sees a skip.
- **Liveness is a positive signal, not an absence of failures.** Failed wakes do NOT age a row (their staleness is what the sweep acts on, and counting them would prune a working-but-slow device); a wake the push service ACCEPTED stamps `last_seen`, and the maintenance sweep (`db-maintain.mjs` rule 5, `--subs-days`, default 30) drops only rows with no confirmed stamp. A sweep-stranded device self-heals: every app open re-posts its stored subscription (`src/sync/bg-sync.ts revalidateWakeTarget`, an idempotent upsert, reuses the browser's own subscription — no permission prompt). That re-POST is also what refreshes keys after a browser renews its subscription.
- **Wake-target storage is capped per chain (100).** `subscribe` writes are write-auth'd, but a cap still bounds a compromised or buggy secret holder. The cap allows an existing endpoint to refresh but refuses a new one, and a foreign endpoint cannot move into a full chain (moving rows would grow it past the cap). Fan-out addresses at most 50 rows per round; 100 leaves headroom for a few browsers per device while bounding growth.
- **Edit `src/sw/sw.ts`, never its bundles.** `dist/sw.js` is build output, `public/sw.js` the dev-time passive placeholder. The wake path deliberately shares the page's agent crypto + merge + `src/sync/idb.ts` — divergent copies are how wakes silently corrupt a chain.
- **`userVisibleOnly: true` is a Chrome hard requirement** for `pushManager.subscribe` even though deliveries are fully silent here (a capability flag, not a promise to notify). Do not drop it.
- The relay stays blind end to end: the wake payload carries no chain data and is itself encrypted per endpoint, so even FCM sees only ciphertext.
- Wake behavioral tests need REAL P-256 key material. Shape-only fakes like `'b'.repeat(87)` pass the relay's regexes but are not EC points, so `encryptWake` fails them and the "target unreachable" swallow makes the test return silently instead of proving anything. §11's behavioral rows generate real pairs.

## Billing Architecture

Billing is provider-neutral by construction, because Gistory is the family prototype for the gateway manager Railyard wants to own later:

```
srv/billing/          plan catalog, plan grants, event application, entitlement resolution
adapters/billing/     shape conversion: manual, none, stripe
connectors/billing/   transport: Stripe HTTP + webhook signature
functions/api/billing plans, status, checkout, portal, webhook/<provider>
```

The law: **core never imports a provider; an adapter never owns product policy; a connector never owns plans or subjects.** The only selector is `adapters/billing/index.ts`, driven by `GISTRY_BILLING=manual|none|stripe` (default `manual`). A fork can add an adapter without touching `srv/billing`.

`subject_plans` is authoritative, not the bearer token. `readEntitlement()` resolves the current plan on every call, so a Stripe upgrade applies to an existing device immediately. A canceled plan keeps Pro until `current_period_end`; `past_due` has a seven-day grace. Codes are a `manual` grant, not a token mutation. `billing_events` is the replay fence; provider events are applied by `(provider, event_id)` and an older `updated_at` cannot overwrite a newer grant.

Stripe uses hosted Checkout and Customer Portal; card data never reaches Gistory. `connectors/billing/stripe.ts` verifies the raw-body `t=...,v1=...` HMAC with a five-minute tolerance. Checkout and Portal POSTs carry an `Idempotency-Key` and abort after 15s, so a provider retry or a hung request cannot double-create a session or wedge the route. Checkout carries an opaque subject in `client_reference_id` and metadata; the webhook links the customer/subscription to that subject. Required env: `GISTRY_BILLING=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `STRIPE_PRICE_PRO_MONTHLY|YEARLY|LIFETIME`, plus `STRIPE_PRICE_PRO_FOUNDER` when the limited founder lifetime is on sale. The catalog list prices are $6/month, $48/year, $199 lifetime, and $149 founder lifetime; the Stripe price ID is the charge truth, so the display amount is not a substitute for a configured price.

Attachment storage is plan-gated in `functions/sync/attach.ts`: total bytes and rows come from `planLimitsForTier(resolveTier(db, chain:<id>))`, with Free/Pro caps in `src/lib/billing-plans.ts` (re-exported by `srv/billing/plans.ts`). The daily byte budget is separate churn control. Checkout accepts an optional `chainId` plus that chain's write secret; the route verifies the secret, Stripe metadata carries the chain, and one subscription grants both the account subject and `chain:<id>` so attachments and secrets share the plan.

Run `bun run billing:smoke` for plan resolution, current-plan token upgrades, provider-event idempotency, Stripe signature/normalization, adapter modes, and the real billing routes. The design and handoff notes live in `labs/prd-billing.md`.

## Files Quick Ref

| File | Purpose |
|------|---------|
| `src/App.tsx` | Main state, sync lifecycle, merge wiring, pin toggle |
| `src/sync/agent.ts` | Client encryption, push/pull, pairing codes |
| `src/sync/order.ts` | memstruct total order: clock, canonical JSON, SHA-256 tie-break, `mergeStores` |
| `src/sync/profile.ts` | packstruct `sync` profile entry — default `{ merge(local, remote) }` |
| `src/sync/SPEC.md` | Protocol-level reference: routes, keys, watermarks, merge, guards, visibility |
| `src/sync/merge.ts` | Pure merge logic (LWW + content tie-break + tombstones); carries secrets/secretDeletes |
| `src/ui/sort.ts` | Sort options + `sortPinnedFirst` (rank → pin → sort) + thread/message/project sorters |
| `src/sync/view-state.ts` | Synced arrangement: ranks + collapsed flags, merge + rank maths |
| `src/sync/qos.ts` | Client QoS: `backoffDelay` + `SyncQos` (debounce, coalesce, retry) |
| `src/sync/errors.ts` | User-facing sync error messages (pure) |
| `src/sync/bg-sync.ts` | Background-sync plumbing: subscribe/unsubscribe, relay config probe, `revalidateWakeTarget` (boot re-POST) |
| `src/lib/secrets.ts` | GSEC1 codec, AES-GCM/PBKDF2/HKDF, create/reveal/password flows, entitlement calls |
| `src/lib/secrets-registry.ts` | Creator registry: LWW records, delete tombstones, storage + change events |
| `src/lib/secrets-sync.ts` | Standalone `/secrets` registry-only sync agent (pull/merge/push, fingerprint de-dupe) |
| `src/components/SharePage.tsx` | Public `/s/<id>#k=...` reveal page (reveal-not-visit, password, curtain) |
| `src/components/SecretsPage.tsx` | Standalone `/secrets` creator desk (enroll/session, create, list, receipts) |
| `src/components/SecurityPage.tsx` | Public `/security/` page: trust model, stored/never-stored tables, audit commands, live `/api/health` card |
| `functions/api/health.ts` | Public relay health probe: one `sqlite_master` schema check, configuration presence only, 503 when D1 or the `chains` table is missing |
| `src/sw/sw.ts` | Service worker SOURCE — wake path (pull/merge/push, BroadcastChannel nudge); bundled to `dist/sw.js` |
| `src/sw/notify-policy.ts` | Pure wake-notice cadence: required baseline, opt-in count, 10-minute update cooldown, accumulated count |
| `src/ui/view-state.tsx` | `ViewStateProvider` / `useViewState` — the synced arrangement API |
| `src/ui/sortable.tsx` | `SortableProvider` / `SortableRow` / `SortableHandle` — pointer + keyboard drag |
| `labs/TASKS.md` | Rolling work log — update before/after each pass |
| `labs/prd-gistory.md` | Canonical product definition — features, data model, surfaces, non-goals, contributor rules |
| `labs/prd-sync.md` | Background Sync (Web Push) product spec — problem, shape, ship state, deviations |
| `ssr.config.js` | Public route paths, canonical titles/descriptions, sitemap and prerender inputs |
| `test/seo-trailing-slash.test.cjs` | Pins public route paths to the trailing-slash form the sitemap/canonical emit |
| `functions/sync/push.ts` | Accept encrypted blobs → D1, assign seq |
| `functions/sync/pull.ts` | Return filtered blobs ← D1 |
| `functions/sync/status.ts` | Chain health checkpoint (throttled; roster shown to members only) |
| `functions/api/secrets/link.ts` | Atomic legacy `device:` subject fold into an account |
| `functions/api/passkey/link/code.ts` | One-time cross-device passkey link codes |
| `functions/sync/subscribe.ts` | Wake-target CRUD: GET state, POST upsert-by-endpoint, DELETE by chain+endpoint+deviceId; writes require the chain write secret |
| `functions/_shared/passkeys.ts` | WebAuthn verification (CBOR/authData/COSE, RP/origin), challenges, sessions, account links, link codes |
| `functions/api/passkey/*` | Generic registration/login options + verify routes |
| `src/lib/passkeys.ts` | Browser credential creation/assertion and credential-id storage |
| `migrations/0008_passkeys.sql` | `passkeys`, `passkey_challenges`, `passkey_sessions` |
| `migrations/0009_passkey_accounts.sql` | `passkeys.account_id`, challenge account binding, link codes |
| `migrations/0010_passkey_link_code_account.sql` | per-account link-code cap index |
| `crashtest/synthetic-webauthn.ts` | Synthetic P-256 authenticator for real passkey routes in crashtest |
| `tests/passkey-smoke.ts` | Synthetic WebAuthn registration/assertion against real routes + SQLite (ES256 + RS256, UV/origin/RP/challenge/session, account links) |
| `functions/_shared/push-fanout.ts` | VAPID ES256 signing + RFC 8291 `aes128gcm` wake encryption + `sendFanOut` (budget, pruning, last_seen stamps) |
| `functions/_shared/sync.ts` | D1 helpers/validation shared by the routes |
| `functions/_shared/guards.ts` | Throttle policies + counter, circuit breaker, WAF, `withBreaker` |
| `srv/billing/` | Provider-neutral plan catalog, grants, event apply, descriptor, gateway |
| `migrations/0012_payments.sql` | `payments` + `payment_ledger` (D1 dialect; the package's `schema.sql` is Postgres) |
| `migrations/0013_payments_store_d1.sql` | Renames the money columns to the `@creadev.org/payments/store-d1` names |
| `migrations/0014_payment_ledger_append_only.sql` | `BEFORE UPDATE`/`BEFORE DELETE` triggers that make `payment_ledger` append-only in D1, mirroring payments `D1_DDL` 0.4.0 |
| `adapters/billing/` | Replaceable provider shape layer (`manual`, `none`, `stripe`) |
| `connectors/billing/stripe.ts` | Replaceable Stripe transport + webhook signature |
| `functions/_shared/secrets.ts` | Secret id/claim validation, R2/D1 payload store, entitlements, pro code, daily usage ledger, maintenance token |
| `functions/api/secrets/` | Create, key, claim, password, revoke, delete, status, quota, enroll, session, upgrade, link, sweep |
| `migrations/0006_secrets.sql` | `secrets` + `secret_entitlements` schema |
| `migrations/0007_secret_usage.sql` | Append-only daily create/byte ledger (`secret_usage`) |
| `schema.sql` | Flattened D1 schema for a fresh build |
| `migrations/` | Versioned schema history (`bun run db:migrate:*`) |
| `scripts/db-migrate.mjs` | Migration runner: applies pending files, records checksums |
| `scripts/check-docs.mjs` | Docs consistency gate: frontmatter, nav, internal links, one h1, the `site.url`/`basePath` contract, and every committed layout asset (pagefind's generated tree is skipped); wired as `lint:docs` |
| `scripts/db-maintain.mjs` | D1 maintenance: prune rate_limits, blob retention, live-test cleanup, stale devices, stale wake targets (`--subs-days`); `--check` self-verifies the SQL on in-memory SQLite |
| `tests/sync-smoke.ts` | End-to-end smoke test (bun + in-memory SQLite) |
| `tests/sync-vectors.ts` | Shared conformance runner: token, crypto, payload, relay, unknown-field vectors (`bun run sync:vectors`) |
| `tests/vectors/` | Language-neutral `gistory-vector@1` corpus shared with the Python dialect in `python/`; relay cases use a fake fetch and the Python runner uses a local HTTP stand-in |
| `tests/billing-smoke.ts` | Plan resolution, entitlement upgrades, Stripe webhook signature/normalization, adapter modes, billing routes |
| `tests/payments-smoke.ts` | `storeConformance` + the D1 `PaymentStore` + the facade on real SQLite (`bun run payments:smoke`) |
| `srv/billing/` | Provider-neutral plan catalog, plan grants, event application, entitlement resolution |
| `adapters/billing/` | Billing shape adapters: `manual`, `none`, `stripe` |
| `connectors/billing/stripe.ts` | Stripe HTTP transport + webhook signature verification |
| `functions/api/billing/` | Plans, status, checkout, portal, and signed webhook routes |
| `tests/secrets-smoke.ts` | Secrets end-to-end: GSEC1, image privacy wiring, claim/password/race, ledger, R2 orphan sweep, quotas, tiers, thread/message context (`bun run secrets:smoke`) |
| `bin/gistory-sync.mjs` | Terminal handoff: `secrets open <url>` with password, output dir, JSON, base-url; exit codes 0/2/3/4 |
| `test/secrets-cli.test.cjs` | Real CLI binary against a local relay; async spawn so the in-process server stays reachable |
| `test/agent-secret-contract.test.cjs` | Pins the `/s/<id>` agent contract: shell meta, stable reveal hook, docs grammar |
| `packs/public/sync-relay-shapes/` | Crashtest pack: 14 chain-relay attacks (takeover, races, oracles, floods, watermark pin, WAF probes); vocabulary injected from `moduleCtx`. Spec-linted by the exact `packstruct` pin (`packstruct lint packs --deep`, the family lane) |
| `packs/public/secrets-shapes/` | Crashtest pack: 11 one-time-secret attacks (visit-vs-reveal, replay/race, wrong/malformed key check, foreign status/revoke, unauth/oversize create, sweep auth); all REFUSED, no accepted bounds |
| `docs/one-time-secrets.md` | User guide: reveal-not-visit, GSEC1, free/Pro caps, thread context, CLI exit codes, relay metadata |
| `crashtest.config.js` | Crashtest run root — native env.d1 FakeD1 plan + both packs' vocabulary, incl. the accepted-risk bounds (a bound gone false is a CI finding) |
| `crashtest/` | Handlers bundle entry (`handlers-entry.ts` → `handlers.mjs`, built before every run). The hand-built `node:sqlite` D1 fixture was retired on crashtest v1.1.0 — FakeD1 v0.2/v0.3 covers every statement the relay runs; oracles read the same binding via a first-request capture |
| `labs/crashledger.json` | Committed crashtest baseline — CI fails on a new EXPLOITED or a regression; adopt new bounds by re-running |
| `scripts/ui-audit.mjs` | Headless UI audit: every route x 2 themes x 3 viewports (desktop, tablet, phone) |
| `scripts/ui-browsers.mjs` | Installs the headless browser on demand |
| `scripts/lib/*.mjs` | Shared launch/fixture/collector helpers for the harness |
| `tests/ui/*.mjs` | Browser tests (interaction flows, export/import round trip, snapshot metrics) |
| `.github/workflows/maintenance.yml` | Daily D1 maintenance (03:17 UTC): verify gate → apply; dispatch defaults to dry run |
| `python/` | Transport-only Python dialect (`gistory-sync` on PyPI): pairing tokens, PBKDF2/AES-GCM payloads, handshake/push/pull/status; shared vectors are the contract |
| `lib/publish/lane/jobs/pypi.native.adopter.yml` | Tree-owned PyPI job for the `pypi:native` publisher; builds `python/`, gates the tag against both versions, uploads wheel + sdist, proves the served hashes |
| `.github/workflows/publish.yml` | Tag-driven npm + PyPI publish and GitHub release for `gistory-sync` — Trusted Publishing (OIDC, no stored token); the ladder (publish → publish-pypi-native → release → verify): the gate refuses 0.x and any tag that lies about its version, `scripts/release-notes.cjs` extracts the release body from the changelog, and `scripts/verify-release.cjs` re-asserts the served npm tarball and the release object after the cut; the PyPI job proves its own served bytes |
| `.github/workflows/docs.yml` | Jekyll + freestruct + pagefind build of `docs/` → GitHub Pages at docs.creadev.org/gistory; fires on docs-touching pushes or manually; `npm run lint:docs` is the node-only consistency slice |
| `eslint.config.js` | Flat ESLint config — high-value rules only (unused vars, react-hooks, no-undef); `bun run lint` |
| `.puppeteerrc.cjs` | `skipDownload` so installs/builds never fetch Chromium |
| `wrangler.toml` | Local-dev-only Wrangler config (placeholder D1 id, **no** `pages_build_output_dir`); prod bindings live in the Pages dashboard |
| `tsconfig.json` | App build/typecheck config — covers `src/` only |
| `tsconfig.functions.json` | Strict typecheck for `functions/` (run by `bun run typecheck`) |
| `wrangler.deploy.example.toml` | Template for the gitignored private config holding the real D1 id |
| `README.md` | The **npm landing** for `gistory-sync` — pitch, install, quickstart, trust center, security one-breath, audit commands, docs links. Setup content lives in `DEPLOY.md` |
| `DEPLOY.md` | The full setup + operations runbook: local dev, first-deploy checklist, canonical env/secret/binding inventory, trust-surface verification, migrations + GitHub Actions path, maintenance tables, edge rate-limit rule + graceful fallback, security disclosure, troubleshooting, config-files table. Ships in the npm tarball via `files` |
| `HUMANS.md` | Human-only blockers: Cloudflare dashboard work, Stripe price creation, GitHub environment setup, npm bootstrap, tax/legal decisions, post-deploy verification. Ships in the npm tarball via `files` |
| `SECURITY.md` | Vulnerability-disclosure policy: private GitHub advisories, supported versions, scope, safe harbor, no bounty. Ships in the npm tarball via `files` |
| `LEGAL.md` | Plain-language licensing overview. `LICENSE` (MIT) is operative; the overview covers copyright, the project name, security caveats, and export compliance without adding restrictions |
| `public/.well-known/security.txt` | Machine-readable security contact (`Contact`, `Expires`, `Canonical`, `Policy`); Vite copies it to the served root |
| `docs/security.md` | Docs-site security/audit hub; links the public trust center, policy, and self-host path |
| `labs/README.md` | Labs index: which files are live canon, which are historical receipts, and which are generated |
| `CHANGELOG.md` | Keep-a-Changelog format; every release bumps `package.json` + appends a section in the SAME commit (the tag release reads the version from package.json, not the changelog) |
| `scripts/build-og.mjs` | Regenerates the OG cards (`npm run build:og`): `docs/og-image.png`, `public/og-image.png` (ssr.config ogImage), `horcrux/handoff/prestruct-og-image.png` (handoff for dhaupin/prestruct#31 — their og:image is an SVG, which the big crawlers refuse) |

## Guard keying (security pass 2026-12-14)

- **A device id is public, not a capability.** It rides every pull row, and a share-link secret id is public by design. Bare-id throttle buckets are therefore exhaustible by anyone who can read one. Read, handshake, secret-key, claim, enrollment, and chain-session routes use `scopedSubject(id, request)` so the edge IP is part of the bucket key.
- **Charge write budgets after write auth.** `/sync/push` and `/sync/attach` used to consume the per-device and per-chain request buckets before checking the write secret, so a stranger could spend a victim's bucket with a public device id and random chain ids. Both now do chain lookup, write auth, then the request buckets, then the byte budget.
- **D1 caps a statement at 100 bound parameters.** The status route binds the creator subject plus ids, so the id page is 99, and `fetchSecretStatus` chunks at 99. A 100-id page would have been a 500 on real D1 while passing in-memory SQLite.
- **Opaque bodies stream.** `readBytes` reads a request body in chunks, cancels at the cap, and returns null; `readJson` decodes the bounded bytes. `withBreaker` still rejects a declared oversized `Content-Length` before the handler runs.
- **Wake-target writes are write-auth'd.** `POST` and `DELETE /sync/subscribe` require the chain write secret, charged to the same per-chain `write-fail` budget as push/attach. A public chain id alone can no longer register an allowed push endpoint, receive silent wake metadata, or fill the 100-target cap. DELETE is scoped to the chain whose secret was presented, so one chain's secret cannot remove another chain's row for the same endpoint/device. Pairing tokens always carry a write secret; a device restored without one is cleared and must pair again, so `bg-sync.ts` never reaches the permission prompt with a token that could only read.

## Testing Notes

- **Typecheck: `bun run typecheck`.** Three passes, deliberately: `tsc -b` for `src/`, then `tsc -p tsconfig.functions.json` for the Pages Functions, then `tsc -p tsconfig.test.json` for the test suite. `functions/` is **not** in the root `include`. The app has always run `strict: false`, and under `strict: false` `strictNullChecks` is off, which means discriminated unions (`{ ok: true } | { ok: false }`) can no longer be narrowed on their discriminant. `guards.ts` narrows on exactly that, so compiling the server in the root config would demand `as` casts all over it and throw away the very checking this is for. The relay is the sync routes plus the one-time-secret, passkey, and health surfaces, where a type error is a 500 for every user, so it gets the stricter pass instead of the looser one. If you add a guard helper that returns a discriminated union, it will typecheck in `tsconfig.functions.json` and *fail* in the root config — that asymmetry is intended.
- **TypeScript 5.9's typed arrays.** `Uint8Array` is generic over its backing buffer, so a helper annotated `Uint8Array` widens to `Uint8Array<ArrayBufferLike>`; WebCrypto's `BufferSource` accepts only `ArrayBuffer`-backed views. Copy at the crypto boundary (`new Uint8Array(bytes)`) rather than casting, and keep the code compiling on both 5.6 and 5.9. TypeScript 7 is blocked until `typescript-eslint` peers on it (Dependabot ignores the major).
- `tests/` and `scripts/`: `tests/` is now covered by `tsconfig.test.json` (strict, `@types/bun` added as a devDependency for `bun:sqlite`). It must be strict for the same reason as `functions/`: the smoke test imports the Pages Functions, and under `strict: false` their discriminated-union guards would report errors the Functions pass does not. `scripts/*.mjs` is still unchecked — plain JS with `allowJs` off.
- **Lint: `bun run lint`.** ESLint sat in devDependencies with no config for ages — `eslint.config.js` is the wiring. The chain ends in `conform:memstruct` (`memstruct audit-merge tests/memstruct-cases`), so the vendored cases are validated against the reference on every lint, not just in the smoke test. High-value rules only (unused vars, react-hooks, no-undef); four `react-refresh` warnings (three in `view-state.tsx`, one in `chain-context.tsx`) are the intentional provider+hooks export pattern and do not gate. `no-undef` browser globals are granted to the harness files because their `page.evaluate` callbacks run in the page, not Node.
- **CI:** `.github/workflows/ci.yml` runs `npm ci`, the three-pass `bun run typecheck`, `npm test`, `bun run lint` (ESLint subset + English-only prose gate + docs consistency + `memstruct audit-merge` over `tests/memstruct-cases/`), `bun run sync:smoke`, `bun run sync:vectors`, `bun run secrets:smoke`, `bun run passkey:smoke`, `bun run billing:smoke`, `bun run payments:smoke`, `node --test test/secrets-cli.test.cjs`, `bun run db:migrate:check`, `bun run db:maintain:check`, `bun run crashtest:run` (the adversarial campaign — fails on a new EXPLOITED or a regression of a REFUSED row), `npm run lint:packs` (packstruct --deep manifest/entry/id-census over `packs/`), `npx --no-install coreforge build` (the app pipeline plus HEAD/SHIPPED audits), and `npm run check` (identity, docs URL, output, lock and release-lane contract) on pushes to `main`/`staging` and on PRs. It deliberately does **not** run the browser suites: they need a Chromium download and a dev server, which is slow and flaky in CI. Run `bun run test:ui` and `bun run ui:audit` locally before pushing a UI change — they are the only suite that exercises rendering. Note CI installs with `npm ci` because `package-lock.json` is the tracked lockfile; `bun.lock` is untracked, so do not switch CI to bun install without committing one in the same change.
- **coreforge cutover:** `site.config.js` declares the app as `web: { mode: 'external', root: '.', dist: 'dist', build: 'build', identityView: false, tokens: false }`. coreforge owns the identity, the rendered publish lane, and the output audits; Gistory keeps `src/`, `index.html`, `vite.config.ts`, `ssr.config.js`, `functions/`, `migrations/`, and the service-worker build. `docs.enabled: false` keeps the existing Jekyll/pagefind/freestruct docs rig app-owned; adopting the shell docs lane is a separate migration. `npm run sync`, `npm run check`, `npm run doctor`, and `npm run update` are the shell verbs. `coreforge` is pinned to the released `1.11.0` package (npm, 2026-12-27), which carries the T372/T373 external-app support and the T375 JSON-LD prose fix. `site.config.js` also carries the new `notFound` block; `coreforge update --adopt` records the 1.11.0 receipt. Regenerate the lane with `coreforge publish declare --publishes npm --tag-trigger` whenever the release declaration changes.
- **Migrations from CI:** `.github/workflows/migrate.yml` applies `scripts/db-migrate.mjs --remote` — via the Actions "Run workflow" button (works from the GitHub mobile app, dry run by default) or automatically on a push to `main` touching `migrations/`. Needs the secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`. It re-runs the whole verify suite in its own `verify` job first — a job cannot `needs:` a job in another workflow file — and runs behind a `production` environment where required reviewers can be added. That env is the intended safety valve for an irreversible, forward-only schema change.
- Sync conformance vectors: `bun run sync:vectors` (offline, no relay/D1; reads `tests/vectors/*.json` and fails on a missing family, duplicate id, unknown kind, or skipped case). The corpus is the language-neutral transport contract the Python dialect in `python/` must also pass. Relay cases drive the real `SyncAgent` through a fake `fetch`; the pull cases pin the watermark rule (never past an unreceived `serverSeq`, stop before a failed decrypt).
- Sync smoke test: `bun run sync:smoke` (real agent crypto + real merge + real Pages Functions on in-memory SQLite — no account needed). §8g/§9 also pin the sync teardown and agent-identity guards textually, because `App.tsx` has no unit test. §2g is the memstruct leg: it pins the synchronous SHA-256 against FIPS vectors, asserts `canonicalize`/`contentHash` parity with the installed package, runs the five vendored cases (`tests/memstruct-cases/`, MIT) **both ways**, and asserts the profile binds the shipped `mergeStores`. A drift in the mirror turns red there, not in a user's merge.
- Billing smoke: `bun run billing:smoke` (real SQLite, plan resolution, entitlement tokens, Stripe signature/normalization, gateway descriptor/gates; 59 checks).
- Payments smoke: `bun run payments:smoke` (real SQLite, `@creadev.org/payments` `storeConformance`, the D1 `PaymentStore`, the facade, and concurrent ledger appends; 20 checks).
- Passkey smoke test: `bun run passkey:smoke` (synthetic P-256 credentials, CBOR attestation, DER signatures, and the real passkey/enroll routes on SQLite).
- Secrets smoke test: `bun run secrets:smoke` (real GSEC1 crypto + real Pages Functions on in-memory SQLite). It covers create/reveal, image privacy wiring (canvas EXIF/GPS strip), standalone IndexedDB hydration, wrong-key no-burn, password change/version conflict, claim race, revoke/delete, expiry, the token-guarded sweep over D1 and R2 (including orphan objects and the 60s grace window), the append-only daily ledger (a delete does not refund), quota enforcement, free/pro limits, thread/message attachment wiring, and chain session auth.
- Secrets CLI test: `node --test test/secrets-cli.test.cjs` runs the real `bin/gistory-sync.mjs` against a local `node:http` relay. The server is in the test process, so the test must use async `spawn`; `spawnSync` blocks the event loop and the child never reaches the relay (the original 30s-timeout bug).
- Full stack locally: `bun run db:migrate:local` then `npx wrangler pages dev dist`
- Deploy: Cloudflare Pages Git integration; `/sync` binding is configured in the Pages dashboard (Settings -> Bindings -> D1 database -> `GISTRY_DB`), never in git
- Tail logs: `npx wrangler pages deployment tail`
- Frontend: vite builds to `dist/`; Pages serves it alongside `functions/`

### The browser harness

The UI scripts are dev-only tooling and are deliberately kept out of the build. `.puppeteerrc.cjs` sets `skipDownload: true`, so `npm install` — which the Cloudflare Pages build also runs — never pulls Chromium. Fetch a browser once per machine with `bun run ui:browsers` (it re-enables the download for its own child process via `PUPPETEER_SKIP_DOWNLOAD=false`).

- `bun run ui:audit` — walks every route in both themes on desktop, tablet, and mobile and reports console/page errors, horizontal overflow, off-viewport elements, WCAG-AA contrast failures, text under 12px, targets under 32px, controls with no accessible name, unlabeled inputs, clipped text, duplicate ids, and blank/crashed pages. Screenshots go to `.ui-audit/` (gitignored). Exits non-zero on findings so it can gate a change; `--soft` overrides.
- `bun run test:ui` — runs every `tests/ui/*.mjs` suite: interaction flows (create/edit/delete/search/rename), board-level rename/delete + confirmation dialogs + textbox guards (`usability.mjs`), live-fire drag ordering + synced collapse (`sortable.mjs`), the export→import round trip through real downloads, and snapshot control metrics.
- **Each suite gets its own browser context.** Pages sharing a context share localStorage, so a suite that drags rows or collapses a group would otherwise leak state into the next one. `openPage` in `scripts/lib/browser.mjs` creates a fresh context per page and disposes it with the page.
- Both resolve the preview origin automatically (an explicit URL wins, then `PREVIEW_URL`, then a probe of ports 5173–5180) and warn when more than one dev server is answering.

**Gotcha:** a stale dev server is the fastest way to get a misleading audit. If an edit does not show up, verify what the server actually serves before trusting the results:

```bash
curl -s http://localhost:5173/src/components/BurgerMenu.tsx | grep -c aria-label
```

If that disagrees with the file on disk, restart the managed preview; a plain `?t=<ts>` URL always re-transforms, so comparing the two isolates the cause.

### UI conventions the gates pin

- **The phone header is a budget.** At 640px and below the sync chip keeps its status icon and hides its text; the words stay in `aria-label`. The action gap tightens and the search is 88px. Adding another header control means re-running the active-sync case in `tests/ui/product.mjs`, not just the audit (the audit seeds no sync chain).
- **An off-screen drawer must be inert.** A CSS-transformed drawer stays in the tab order. `SiteNav` sets `inert` while closed, focuses its first link after the slide, and returns focus to the burger; the in-app sidebar closes on Escape unless an action menu or dialog is open. Escape inside an inline create/rename form calls `stopPropagation` so it cancels the field, not the drawer.
- **Every rename/edit control has a name and an Escape path.** `aria-label` is not optional because the form may be the only thing on screen; Escape restores the old value. The static audit never opens these forms, so the interaction suite owns them.
- **A visible label is not always an accessible name.** The project label became a real `<button>`; its 32px minimum height is what keeps it a valid touch target. A chip that hides its text on mobile must keep that text in `aria-label`.

## Public security page and health probe

`/security/` is the public trust surface: the stored-versus-never-stored tables, relay properties, the audit commands, and the fork path are static so they prerender and survive with JavaScript off. Its only live element is a browser-side `GET /api/health`.

`functions/api/health.ts` is deliberately outside the `/sync` guard table. It must answer while D1 is down, so it cannot depend on the throttle table; it runs one `sqlite_master` probe for the `chains` table, names only configuration presence (R2, Turnstile, VAPID), and never reads chain ids, device rows, prompts, or secret values. A missing or failing `GISTRY_DB`, or a database without the schema, answers `503` with the failing check named. The page distinguishes checking, healthy, degraded, and unreachable, and a static fork or Vite preview shows unreachable without breaking the audit content.

The trust surface is linked from the README, DEPLOY, docs index/security page, the app nav/footer, Settings sync setup, the one-time-secrets desk, and the share page. `SECURITY.md` and `public/.well-known/security.txt` carry the private-report path. The terms and privacy pages name the same stored/never-stored boundary and link `/security/`. Keep those crosslinks when changing the page.

`tests/sync-smoke.ts` section 17 pins the endpoint; `tests/ui/security-page.mjs` pins the healthy, degraded, and unreachable render states plus the private-report link; `scripts/ui-audit.mjs` includes `/security/` and the public pages (`/why/`, `/what/`, `/about/`, `/terms/`, `/privacy/`); `scripts/dist-probe.mjs` serves `/security/` and `/.well-known/security.txt`; `test/security-policy.test.cjs` pins the policy and required root links; and `test/seo-trailing-slash.test.cjs` requires `/security/` in the sitemap and every internal link. If you add a route to the public nav, update the nav count and labels in `tests/ui/mobile-nav.mjs`.

## Releasing gistory-sync

The package version is the release: `package.json` version + a `CHANGELOG.md` section (Keep a Changelog) ride in the SAME commit, then `npm version patch|minor|major && git push --follow-tags` fires both tag workflows. Rules worth keeping:

- **The manual bootstrap is one-time and already the model.** npm Trusted Publishing (OIDC) cannot create a brand-new package, so 0.9.0's first `npm publish` runs from a dev machine after the full gate; then the Trusted Publisher entry (repo dhaupin/gistory, workflow publish.yml) takes over. Never publish from `main`.
- **One workflow, three stages.** `publish.yml` is the whole ladder. `publish` gates on 0.x refusal + tag==version, then `npm ci` + `npm publish --provenance` (the `prepublishOnly` battery — typecheck + lint + `lint:pins` + `lint:packs` + `build:lib` + `sync:vectors` + `npm test`, which includes `release:verify` — rides automatically; a red battery cannot mint a tarball). `publish-pypi-native` builds `python/` and publishes the wheel and sdist after the same tag gate. `release` extracts the GH release body from the changelog's own `[version]` section (`scripts/release-notes.cjs`, refuses an empty section) and cuts the release from the tag (idempotent), then attaches every artifact both publishers uploaded so the GH release and the registries serve the same bytes. `verify` re-asserts the npm and GitHub truth AFTER the cut; the PyPI proof runs inside its own publish job, immediately after the upload lands.
- **PyPI is a declared second publisher, not a second workflow.** `site.config.js` declares `publishers: ['npm', 'pypi:native']`; the tree owns `lib/publish/lane/jobs/pypi.native.adopter.yml` because the Python project lives in `python/`, not at the root. `python/pyproject.toml` and `package.json` carry the same version, and the PyPI job refuses a tag that does not equal both. The PyPI project is `gistory-sync`; its Trusted Publisher is registered against `dhaupin/gistory`, workflow `publish.yml`, environment `pypi`. Re-render with `npx --no-install coreforge publish declare` after changing the release line.
- **House rule stays:** synced fields keep old payloads mergeable — optional-field additions must merge so devices on older package versions stay in one chain (see CHANGELOG preamble + `src/index.ts` header).
- **README is the package landing.** Consumer-facing docs live on the docs site; repo setup lives in `DEPLOY.md`; disclosure lives in `SECURITY.md`. Anything npm-consumer-visible (exports, engines, security one-breath, audit commands) belongs in README; anything contribution-visible (battery, runbooks, mechanics) belongs in `AGENTS.md`/`DEPLOY.md`. `DEPLOY.md`, `HUMANS.md`, and `SECURITY.md` ride the tarball so a self-hoster has them without cloning.

## Future Improvements

Seen from working on this:
1. **Vector clocks** - Replace timestamp-only conflict
2. **Incremental ops** - Instead of full state push
3. **CRDT** - For automatic conflict-free merges
4. **History** - Undo/redo from old states
5. **Offline queue** - Better offline handling