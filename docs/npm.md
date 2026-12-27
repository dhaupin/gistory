---
version: '1.0'
permalink: /npm
layout: default
title: The gistory-sync npm package
nav_order: 7
---

# The gistory-sync npm package

[gistory-sync](https://www.npmjs.com/package/gistory-sync) publishes the sync engine as one ESM bundle with declarations - the exact code the app and its service worker run. The same transport is also published for Python as [gistory-sync on PyPI](https://pypi.org/project/gistory-sync/). It also ships the `gistory-sync` CLI and the DOM-free one-time-secrets client. Not included: the React UI and the relay (they are parts of the product, not of the package).

```ts
import { SyncAgent, mergePayload, SyncQos } from 'gistory-sync'
```

## What to know

The public [trust center](https://gistory.creadev.org/security/) and the [Security & audits](/gistory/security) docs page carry the stored/never-stored model and the audit commands. There is no third-party audit claim; the package is the same engine the app and service worker run.

- **Runtime**: modern browsers and any web worker; Node ≥ 18 also works. Storage reads `typeof indexedDB` / `typeof localStorage` at call time and degrades the same way it does inside the service worker. No React, no bundler required.
- **Refresh model**: every device holds the full decrypted data locally and pushes snapshots. The relay stores encrypted blobs, assigns sequence numbers, and keeps the routing metadata the security page lists; conflict resolution happens client-side.
- **House rule**: synced fields keep old payloads mergeable. Optional fields added later must merge so that devices running older package versions stay in the same chain - blobs travel between package versions.
- **Release flow**: version tags only - `npm version patch && git push --follow-tags` publishes via npm Trusted Publishing and attaches the tarball to a GitHub release whose install-and-load battery gates it.

## One-time secrets

The package exports the client half of the secret handoff, so a terminal or a
worker can create and reveal the same `GSEC1` container the app uses:

```ts
import { createSecret, revealSecret, buildSecretUrl } from 'gistory-sync'
```

The CLI is the shortest path for a recipient who lives in a shell:

```bash
npx gistory-sync secrets open 'https://gistory.example/s/<id>#k=<url-key>'
```

It prompts for a password when needed, writes images to `--output-dir`, and
supports `--json`, `--base-url`, and `--version`. Exit codes are part of the
contract: `0` success, `2` already revealed/expired/revoked, `3` wrong or missing
password, `4` network or server error. The [one-time secrets
guide](https://docs.creadev.org/gistory/one-time-secrets) covers the payload,
caps, and the exact relay metadata.

## Agent

The agent is one object per chain. Construct it with the user's passphrase and the chain's pairing data, initialize, then push and pull. The passphrase never leaves the device and neither does the derived key.

### `SyncConfig`

| Field | Type | Required | Meaning |
|-------|------|----------|--------|
| `passphrase` | `string` | yes | The user's passphrase. Never transmitted; it derives the AES-GCM key. |
| `chainId` | `string` | yes (from token) | Identifies the chain and salts key derivation - the same passphrase with the same `chainId` yields the same key on every device. |
| `writeSecret` | `string` | to write | Authorises writing and the status roster. The creating device mints it (`newWriteSecret()`); other devices learn it from the pairing token. The relay stores only its SHA-256. |
| `deviceName` | `string` | yes | The label other devices see for this device. A stored device name overrides it during `init()`. |
| `baseUrl` | `string` | optional | Relay root URL. Defaults to same-origin (production means the app and relay share an origin). |
| `watermarkKey` | `string` | optional | Storage key for this agent's pull watermark. Defaults to the chain's shared `gistory_seq_<chainId>`; a surface that pulls but discards part of the payload must pass its own key. |

### `new SyncAgent(config)`

| Member | Returns | Meaning |
|--------|---------|--------|
| `init()` | `Promise<void>` | Derives the decryption key and restores this device's persisted identity (device id and sequence watermark) from storage. Call it before anything else. |
| `handshake()` | `Promise<ChainStatus>` | Registers with the relay when the `writeSecret` matches; creating a chain requires one. A secretless call is a read-only join: it returns head/version but adds no device row and sees no roster. |
| `setDeviceName(name)` | `void` | Sets this device's label locally; the next `handshake()` publishes it to the chain's other members. |
| `push(data)` | `Promise<number>` | Encrypts the full state and pushes it. Resolves with the server-assigned sequence number. A push whose merge is a no-op locally is still a fresh server blob - the app's push path skips a snapshot whose content matches its last push; the relay does not deduplicate. |
| `pull()` | `Promise<PullResult>` | Downloads blobs newer than the local watermark (never returning blobs this device pushed itself), decrypts them, and returns them for the caller to merge with `mergePayload`. It advances the stored watermark itself; a failed decrypt parks the watermark before that blob so a later pull retries it. |
| `putAttachment(attId, bytes)` | `Promise<boolean>` | Uploads one attachment's encrypted bytes through the payload-external channel. Resolves `true` on success; a spent daily per-chain byte budget throws a throttled `SyncError` rather than returning `false`. |
| `getAttachment(attId, size)` | `Promise<ArrayBuffer>` | Downloads and decrypts one attachment. Throws if the fetched ciphertext length disagrees with the expected size. |
| `status()` | `Promise<ChainStatus \| null>` | Current head, version, and (with the correct write secret) device list. `null` when no device id is ready or the status call fails, including a chain that does not exist yet. |
| `getDeviceId()` / `getChainId()` / `getDeviceName()` / `getLastSeq()` | getters | Useful for UI and tests. |

### `PullResult`

| Field | Meaning |
|-------|--------|
| `blobs` | The decrypted payload objects, oldest first. Merge each with `mergePayload`; `pull()` does not merge them. |
| `serverSeq` | The relay's latest sequence number at the end of the pull. `pull()` already advances the stored watermark (stopping before an undecryptable blob); this value is informational. |
| `failures` | Count of payloads that could not be decrypted. |
| `decryptFailuresByDevice` | Per-sender failure counts, so the UI can name whose changes are unreadable. |
| `decryptOkByDevice` | Per-sender counts of payloads that decrypted cleanly. |

### `ChainStatus`

| Field | Meaning |
|-------|--------|
| `chainId` | The chain. |
| `serverSeq` | Highest server sequence. |
| `version` | Schema version counter of the chain (payloads carry theirs; a mismatch reads as a merge with an older client). |
| `devices` | Member label, device id, and last-seen timestamp (plus last IP when recorded); empty unless the caller presents the correct write secret. |

### Token helpers

Pairing rides a single string - `GS1-<chainId>.<writeSecret>` - carried by the QR code a creating device shows. The dot is unambiguous because base64url never contains one.

| Helper | Meaning |
|--------|--------|
| `newChainId()` | Fresh random chain id. |
| `newWriteSecret()` | Fresh random 32-byte write secret in base64url. |
| `pairingTokenFromChain(chainId, writeSecret)` | Builds the pairing token. The secret is required; there is no read-only token form. |
| `chainIdFromToken(token)` | Parses `GS1-<chainId>.<writeSecret>`; returns `null` for any other shape, including the old secretless forms. |
| `suggestDeviceName()` | A human-friendly default like “Anne's laptop”. |

### Passkey secrets enrollment

The relay's one-time-secrets creator is a WebAuthn passkey. These helpers speak the JSON shape the relay expects; the browser credential calls themselves live in the app, not the package.

| Export | Purpose |
|--------|---------|
| `passkeyRegisterOptions({ linkToken?, linkCode? })` | Start a registration challenge. `linkToken` adds a credential to an authenticated account; `linkCode` joins one from another device. |
| `passkeyRegisterVerify({ challengeId, credential, turnstileToken?, label?, linkToken?, linkCode? })` | Finish registration and receive a five-minute single-use session token. |
| `passkeyLoginOptions({ credentialId? })` | Start an assertion challenge, optionally narrowed to one credential. |
| `passkeyLoginVerify({ challengeId, credential })` | Verify the assertion and receive a five-minute single-use session token. |
| `enrollPasskey({ passkeyToken, proCode? })` | Exchange a session token for an entitlement; the exchange consumes it. |
| `passkeyLinkCode(token)` | Mint a five-minute, single-use code for adding a passkey on another device. |
| `linkLegacySecrets(token, legacyToken)` | Fold a legacy `device:` entitlement into the authenticated account. |

`enrollDevice` was removed with the device-id enrollment path. A passkey subject is `passkey:<accountId>`; linked credentials share it, while a new account starts a new free-tier quota. A legacy `device:` token can be folded into an account with `linkLegacySecrets`.

### `SyncError`

Every non-2xx from the relay (or a network failure) throws `SyncError`, a plain `Error` with three extras: `status` (the HTTP code), `retryAfterMs` (from the relay's `Retry-After` header, in ms; the scheduler caps the wait at its own maximum when it applies the hint), and a `throttled` getter - `true` for 429/503, the cases where retrying later is exactly right because the data is safe locally and the scheduler is holding it.

## Merge

`mergePayload(local, remote)` folds one incoming payload into local state. The app, service worker, and import path all merge with this same function after a pull:

- Threads, projects, and messages replace whole items when the remote side is newer - `updatedAt ?? createdAt` compared on each item, falling back to the greater canonical-JSON SHA-256 of the record on equal timestamps (memstruct §4.2). The tie-break is a function of the record alone, so it does not depend on the sender or the merge direction. The old third `myDeviceId` argument is still accepted for source compatibility and ignored.
- Deletions are tombstones (`id → deletedAt`) merged by max timestamp; a newer edit resurrects a deleted item, and a message whose thread is gone is dropped rather than floated as an orphan.
- Settings and variables merge per key with the same LWW rules, so an optional field added in a newer package version merges into an older client's copy instead of fighting it.

Exported helpers worth knowing: `emptyDeleted`, `normalizeDeleted`, `mergeRegistry`, `mergeSettings`, `mergeVariables`.

## Variables

The `Variables` module powers prompt templates: `VarEntry` records hold a value plus metadata, keys are `varKey(scope, name)` pairs, and helpers cover `normalizeVariables` (coerces junk to the schema), `liveVariables` (scope a thread's own vars on top of `GLOBAL_SCOPE`), `lookupVariable` (resolution order), and `tombstoneDeadScopes` (clean pools whose owning thread no longer exists).

## QoS - `SyncQos`

A scheduler that sits between “the user typed” and “we pushed”, so a burst of edits produces one push of the newest state instead of a queue of stale ones:

- Constructor: `new SyncQos(options)` with `{ onPush, debounceMs?, retryBaseMs?, retryMaxMs? }` plus injected clock/timer hooks for tests. Keep the instance in a ref or module scope - it owns a timer that must survive re-renders (it is deliberately not a React hook).
- Call `schedule()` whenever local state changes; it debounces (1.5 s by default) and coalesces, and if a push is already in flight it sets a pending flag instead of queueing a second call.
- `flush()` pushes now when idle and is also what a periodic refresh should go through, so an in-flight push is never fighting a scheduled one; if a push is already in flight it marks the newest state pending, and that push runs when the current one settles.
- `setRetryAfter(ms)` feeds a server `Retry-After` into the curve; `reset()` clears the failure counter and backoff hint when sync is re-enabled or the device comes back online; `stop()` tears the scheduler down; `getState()` exposes `QosState` for surfacing status in a UI.
- Retryable failures back off exponentially (`backoffDelay` - `min(base × 2^(attempt-1), max)` plus jitter) and keep `pending` set, so the retry always carries the newest data. A terminal 4xx (write auth, payload too large) stops the automatic loop because the same bytes cannot succeed; the change stays in local state and the next edit schedules a fresh push.

Top-level constants: `PUSH_DEBOUNCE_MS`, `RETRY_BASE_MS`, `RETRY_MAX_MS`, plus `isTerminalPushFailure` and the `QosState`/`QosStatus` types for surfacing status in a UI.

## View state

The arrangement layer behind dragging rows, pinning, and collapsing: a `ViewState` map of per-item `rank`/`collapsed` entries merged with the same memstruct total order as content (clock, then content hash), with fractional ranks so two devices reordering different rows do not fight. Relevant exports: `applyOrder`, `applyFullOrder` (the filtered-view variant), `moveItem`, `moveWithinSubset`, `sequentialRanks`, `rankBetween`, `needsRebalance`, `viewKeyItem` (the key-namespacing helper everything touching the map must use), `pruneView`, `mergeView`, `normalizeView`, and the `ItemView`/`ViewState` types.

## Storage (`idb`)

The storage seam every payload rides: `ensureStorageReady`, `getAttachmentBytes` / `putAttachmentBytes` / `deleteAttachmentBytes`, `allAttachmentIds`, `stGetString` / `stSetString` / `stKeyList` for plain key values, `SYNC_KEYS` and `isSyncKey` for namespacing, `storageMode()` (reports `idb` vs `localstorage`), and `resetStorageSync` for tests. IndexedDB with a localStorage shadow (and a fallback where IndexedDB is unavailable) means the same code runs in a browser, web worker, or service worker.

## Attachments

Message images ride `putAttachment`/`getAttachment` on the agent and their metadata (ids, byte counts) rides the normal payload merge:

- `IMAGE_MIME_ALLOWLIST` and `isAllowedImageMime` bound what may be stored.
- `buildAttachment` and `newAttachmentId` create the record; `collectAttachmentIds` extracts referenced ids from any payload; `attachmentUrl` turns one into an object URL for the UI.
- `sweepAttachmentBytes` drops locally cached bytes whose owning message is gone.

## Models

`lib/models` exports the shared shapes - `Thread`, `Project`, `Message` (each with `MessageAttachment` inside it when an image is present) and `MessagesByThread` - and the two constants that bound attachments: `MAX_ATTACHMENTS_PER_MESSAGE` (6) and `MAX_ATTACHMENT_BYTES` (4 MB). These are the shapes `SyncData`, `SyncPayload`, and `SyncSettings` (all exported from the merge module) are built from.

## Errors

`describeDecryptFailures` turns a pull's per-sender failure maps, the chain's device list, and the total failure count into one actionable explanation of which sender's payloads could not be read. `errorMessage` maps any sync error to prose; a `SyncError.throttled` error reads as “your changes are saved locally and will upload shortly”, because that is true - the scheduler holds them.

## Security in one line

The user's passphrase stays in the device. The chain id is the public derivation salt and travels with the chain, so the server sees it along with ciphertext, sequence numbers, device names, and upload sizes - nothing readable, ever. The relay is blind by construction: it never holds an unwrapped key, and every sync blob it stores is decrypted nowhere except the client deriving the key from `passphrase + chainId`.
