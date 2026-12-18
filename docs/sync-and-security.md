---
version: '1.0'
permalink: /sync-and-security
layout: default
title: Sync & Security
nav_order: 5
---

# Sync & Security

Gistory's sync model is deliberately boring where it counts and strict where it matters: devices hold the data locally and push to a relay that cannot read any of it.

## The encryption layer

Your encryption key is derived on your device from two inputs:

```
passphrase + chainId  →  PBKDF2  →  AES-GCM key  (never leaves the device)
data  →  AES-GCM encrypt  →  opaque ciphertext blob  →  relay
```

The chainId doubles as the derivation salt, and it travels in the pairing code. That is what lets a second device - same passphrase, same chainId - derive the same key and decrypt everything, while a stranger holding the chain id alone still has nothing. The passphrase itself never leaves the device.

## The relay stays blind

The sync relay is a small set of Cloudflare Pages Functions over a D1 database, with optional R2 storage for one-time-secret payloads. It assigns a monotonically increasing sequence number per chain, stores ciphertext blobs, and hands out diffs - it has no ability to inspect, query, or reconstruct your content, and it never holds anything derived from your passphrase.

Three facts worth knowing:

- **A chain needs a write secret, not only an id.** Reading ciphertext only ever took the passphrase; *writing* and the device roster need the random secret minted by whatever device created the chain. It travels in the pairing token (`GS1-…`); write requests carry it, and the relay stores only its SHA-256 hash.
- **Deletes are tombstones.** A deletion carries `deletedAt` timestamps that merge by max across devices; a newer edit can resurrect a deleted item, and a confirmed delete wins place against stale copies.
- **Conflict resolution is timestamp-based.** Two devices editing the same item resolve by newest edited time. Equal timestamps break on a hash of the record's content, so every device reaches the same answer without knowing which one sent it. Clock skew between your devices shifts which edit wins; the merge keeps one version, so the losing edit is replaced rather than combined.

## What the relay defends against

The relay is a backstop as well as a relay:

- **Throttles** - fixed-window budgets in D1 on pushes (per device and per chain), pulls, handshakes, and secret-guessing attempts. A throttled sync answers `429` with a `Retry-After`; the client backs off and retries.
- **A circuit breaker** - repeated database failures open a short, fast `503` window so a dead backend reads as “paused”, not as an error.
- **A structural filter** - bodies that cannot be a real sync request (wrong shape, prototype-key, oversized ciphertext) are refused before any work.

These shape abusive traffic; the privacy boundary is the cryptography, not the rate limits.

## Offline behavior

The app is local-first: reads and writes happen on-device, and sync is best-effort on top. An offline edit is queued and pushed when the connection returns; a throttled push is held and retried without losing the change. Nothing on the critical path requires the relay to be up.

**Timings.** Local edits push about 1.5 s after you stop typing; changes are pulled every 60 s, and immediately when the tab regains focus or comes back online. **Sync Now** forces a pull → merge → push.

## Background sync (web push, optional per device)

Where the browser supports it (Android Chrome/Brave; on iOS, Web Push requires an installed Home Screen web app, so it stays on catch-up unless one is installed), Settings → Sync gains a **Background sync** toggle. With the relay's `VAPID_*` environment configured, turning it on registers the browser's own push subscription with the relay (`POST /sync/subscribe`), and from then on each push on the chain attempts to wake all *other* subscribed devices - even with no visible tab - with a **silent** ping, subject to the per-chain fan budget below. Background sync needs the chain write secret. Pairing tokens always carry one; a device restored without a secret is asked to pair again rather than registering a wake target it could never use.

```
A pushes ──▶ relay stores blob ──▶ VAPID-signed aes128gcm wake (RFC 8291,
                                    payload {chainId, n} - opaque, no data)
                                        ──▶ OS wakes /sw.js
sw: pull → decrypt → merge (shared IndexedDB)
    → BroadcastChannel-nudge any open tab → push merged state only if it changed
```

Rules that keep it safe and cheap: the wake never touches the push that spawned it (all failures swallowed), a per-chain fan budget (120 wakes/min) skips rather than queues (the catch-up pull is what guarantees convergence), the worker pushes only when the merge changed content (so an unchanged snapshot cannot bounce between closed tabs), a 404/410 prunes the dead target on sight, and every successful wake stamps `last_seen` - the daily maintenance sweep drops targets nothing has confirmed alive in 30 days, while each app open re-posts the stored target so a well device self-heals from its own subscription. Turning sync off removes this device's wake target before its chain keys are cleared, so a device with no passphrase is not woken, and it cancels the in-flight pull/push for the chain being left.

When an app page is open, the worker does not merge in parallel: it nudges that page and stops, so there is one writer per store. The live-app check covers both `#/` routes and the path-routed `/secrets` desk; a share page or the lander is not a sync writer and does not suppress the worker path.

Correctness never depends on the ping: it is pacing, not truth. Watermarks make sync converge regardless; devices that never subscribe (including iOS without an installed PWA) keep the exact same behavior as before.

**Optional “N new messages” notice.** The push itself is silent, but Chrome's `userVisibleOnly` enforcement requires a visible notification while no tab for the origin is visible; without one, Chrome spends a small silent-push budget and then shows its own generic notification. The worker therefore keeps one quiet baseline notice while no tab for the origin is visible and clears it when the app becomes visible (or you turn background sync off). The opt-in Settings row adds the message count - “Gistory · 3 new messages” - and updates that one notice at most every 10 minutes; counts from notice updates skipped by the cooldown accumulate for the next update (nothing moves on the wire; the count is computed in the worker from the snapshot diff, so the relay still never learns anything about content). Tapping it focuses or opens the app. A visible app tab never shows one; a hidden app tab still owns the wake but keeps the quiet notice until it is visible again.

**Observability.** Wake outcomes appear in `npx wrangler pages deployment tail`: every `pruned` / `failed` / budget-`skip` outcome always logs (with the push service hostname only - endpoints carry a subscription token). A wake only ever targets an allowed push-service host: the endpoint's host must match the relay's allow-list (`fcm.googleapis.com`, autopush, `*.push.apple.com`, `*.notify.windows.com`) at subscribe time and again before every fetch, so even an authenticated subscribe cannot aim the relay's egress at an arbitrary host; a round summary logs when a `DEBUG_WAKE=1` variable is added to the Pages project.

## Audit it yourself

The public [Security, audits, and status](https://gistory.creadev.org/security/) page carries the same trust model in one place, plus a live `/api/health` probe. The docs site has a [Security & audits](/gistory/security) hub, and [`SECURITY.md`](https://github.com/dhaupin/gistory/blob/main/SECURITY.md) is the private disclosure path. The relay properties are not badge-only: each one names the source or test that backs it.

```bash
npm ci
npm run typecheck && npm run lint && npm test
npm run sync:smoke && npm run secrets:smoke && npm run passkey:smoke && npm run crashtest:run
npm run build && npm run probe:dist
```

`/api/health` is deliberately public and cheap: one `sqlite_master` schema check against D1, with no chain ids, user rows, or secret values in the response. It reports whether D1 and the `chains` table answer and whether R2, Turnstile, and VAPID are configured; a missing or failing D1, or a database without the schema, answers `503` with the failing check named. A fork serves its own health response from the same route, so the status card reflects that deployment rather than the hosted one. The machine-readable contact is `/.well-known/security.txt`.

## One-time secrets

One-time secrets are a separate, smaller relay surface. The URL key stays in the
link fragment; the file key is stored only wrapped under it. The relay holds
that wrapped key, a SHA-256 verifier, ciphertext, and the claim metadata
described below. Opening the link does not burn it: the payload is burned only
when the recipient proves they hold the key or password, and the claim is
retryable for a short lease so a dropped connection does not lose the secret.
The relay records the claim time, IP, country, and user agent so the creator
gets a receipt. Deleting a message, a selection, or a thread does not silently
revoke an attached secret: the confirmation offers an unchecked **Revoke
attached secrets** choice, and only checking it revokes the active secrets in
that scope before the source is removed. An expired desk session stops before the
delete and clears the stored token, so a stale session cannot keep offering a
revoke that will always fail. On the desk, status, quota, and
mutation responses are scoped to the token that asked for them, so a late 401
from an old account cannot expire a newer session; a status request that was in flight when the account changed queues a
fresh pass for the new token. A registry sync that stops during its first pull
cannot install a timer after cleanup, and copy-confirmation timers are cleared
on unmount. A secret created in a desk tab is adopted into the app tab's
in-memory registry on the storage event, so the app's delete dialog and next
push see it without a reload. The desk's own revoke and delete use the same
confirm dialog, including its busy lock and Escape/overlay cancel rules, and
failures render in the inline notice instead of a native alert. See [One-time secrets](/gistory/one-time-secrets) for the
container format, caps, and CLI.

## Self-hosting

The relay is Cloudflare Pages Functions plus a D1 database, with an optional R2 binding for one-time-secret payloads - `schema.sql`, migrations, and the deploy runbook live in the [repository](https://github.com/dhaupin/gistory). Point the app at your own relay and your data flows through infrastructure you control.
