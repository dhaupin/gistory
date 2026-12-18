# PRD - Gistory Secrets (self-destructing shares)

**Status:** Phases 0–2 shipped 2026-12-14 — API, GSEC1 client, reveal page, creator desk, synced registry, QR, free/pro entitlement, payload sweep, thread/message attach, richer receipts, terminal CLI, crashtest pack, R2 orphan sweep, and the append-only daily usage ledger. Remaining: billing (Phase 3) and the parked native wrapper. **Date:** 2026-12-14 **Related:** `labs/prd-gistory.md` (product canon), `labs/prd-sync.md` (relay/wake), `labs/prd-tiers.md` (entitlements and paid limits), `AGENTS.md` (relay laws). **Trust surface:** the public `/security/` page, `docs/security.md`, and `SECURITY.md` state the stored/never-stored boundary and the private-report path.

## 1. One-line pitch

Share a text or image bundle through a one-time, end-to-end encrypted link that is destroyed when the recipient reveals it.

## 2. The problem

Sensitive values (API keys, passwords, tokens, private notes, screenshots) are routinely pasted into chat, email, issue trackers, and agent prompts. Those copies persist in histories, logs, and model context. Gistory already has an E2EE sync relay and a local-first library, but neither is designed for a one-time handoff:

- a synced message is durable and readable by every device in the chain;
- an attachment is durable library content, not an expiring handoff;
- a normal URL shortener or paste service sees plaintext or keeps it forever.

An agent handoff makes the gap sharper: the secret must not enter the chat history, but the agent still has to consume it.

## 3. Goals

1. Create a secret from a thread message or from a standalone composer.
2. Put text, one image, or multiple images in one secret.
3. Destroy the payload on the first reveal, not on the first visit.
4. Offer an optional password as a second factor, and let the creator change or remove it while the secret is active.
5. Offer finite expirations: 15 minutes, 1 hour, 6 hours, 24 hours, 3 days, and 7 days. The hosted creator desk deliberately does not offer unlimited, so a free-tier secret cannot occupy storage forever; the relay API still accepts `expires_at` null for self-hosted and CLI callers.
6. Use a clean `/s/<id>` URL; the decryption key lives in the URL fragment.
7. Work for users who never enable sync and only use one device.
8. Work for browsers, headless browsers, and a CLI/agent.
9. Give the creator a list of active, revealed, and destroyed secrets, with reveal time, IP, user agent, and country when available.
10. Attach a secret to a thread and/or a message, with two-way visibility between the thread surface and the global Secrets list, and let any device in the sync chain manage it.
11. Enforce server-side quotas so a free-tier deployment cannot be flooded.
12. Leave room for a free/pro entitlement model without blocking the first release.

## 4. Non-goals (v1)

- Guaranteed screenshot prevention. The web platform cannot promise this.
- Server-readable secrets. The relay stays blind.
- More than one successful reveal per secret.
- Arbitrary file types (PDF, zip, executables). Text and raster images only.
- Email, SMS, or chat delivery. The creator copies the link.
- Accounts, payments, and billing. Those belong to `prd-tiers.md`.
- Physical secure erasure from backups. Deletion is logical.
- Auto-updating a secret when its source message is edited. A secret is a snapshot.

## 5. Users and stories

**Agent handoff.** A developer creates a secret containing an API key, copies the link into an agent chat, and the agent runs the CLI. The CLI reveals and decrypts the key once. The key never appears in the chat transcript.

**Single-device user.** A user who never enables sync creates a secret on one device. An anonymous entitlement gives them a free quota without requiring a chain.

**From a thread.** A user opens a message with text and three screenshots, chooses "Share once", and gets a link. The thread shows an active secret; the global list shows the same secret and links back to the message.

**Password handoff.** A user adds a password, sends the link in one channel and the password in another. A wrong password does not burn the secret.

**Audit and revoke.** A user opens the Secrets list, sees that a link was revealed at a time and from an IP/user agent, and revokes another link that has not been opened.

**Expiry.** A user chooses 15 minutes for a key and 7 days for a screenshot. Every secret created in the hosted desk has a finite lifetime.

## 6. Product semantics

### 6.1 Reveal, not visit

Opening the URL must not consume the secret. The share page is a generic shell with a single "Reveal once" button. The payload is requested only when the user clicks Reveal.

Reason: link previews, email scanners, antivirus link checkers, browser prefetch, and chat unfurlers fetch URLs automatically. Burn-on-visit would destroy secrets before the recipient sees them.

The page copy is explicit:

> This is a one-time secret. It is destroyed when you reveal it, not when you
> open this page.

If a future "auto-reveal" mode is added, it is opt-in and carries the preview warning.

### 6.2 One-time claim

The first valid claim wins. The relay marks the secret claimed in one atomic D1 statement, then serves the ciphertext. Concurrent claims produce one winner; every other claim gets `410 Gone`.

A claim lease makes retries safe:

- the client sends a random `claimId` with the claim;
- the same `claimId` may re-read the payload for 60 seconds (a dropped response is not a lost secret);
- a different `claimId` gets `410` immediately;
- after 60 seconds the payload object becomes eligible for deletion by maintenance, and the claim receipt remains.

The reveal page shows "This secret is gone" as soon as the claim succeeds.

### 6.3 Expiry

Expiry options:

- 15 minutes
- 1 hour
- 6 hours
- 24 hours (default)
- 3 days
- 7 days

Every secret created in the hosted creator desk has a finite expiry. The relay
API still accepts `expires_at` null (unlimited) for self-hosted and CLI callers,
but the hosted UI does not expose it: an unlimited free-tier secret would occupy
storage until claimed or revoked, which undermines the honest storage caps.

Expiry and one-time reveal are independent: a secret can expire unopened, and a claimed secret is gone before its expiry.

### 6.4 Optional password

A password is an extra factor on top of the URL key, not a replacement for it.

- No password: the URL fragment key alone unlocks the secret.
- With password: the URL alone is not enough. The recipient enters the password on the reveal page or passes it to the CLI.
- The password input has an eye toggle so the creator can check what they typed.
- After the first save the password is hidden. The app shows "Password set" and a "Change password" action, never the current value.
- A wrong password does not consume the secret; the client fails to unwrap the key locally and the share is untouched.
- Password attempts are rate-limited per secret and IP.
- A password can be changed while the secret is active. The app holds the key material in its registry, so it can re-wrap the payload key without re-encrypting the images. The URL stays the same; recipients use the new password. This is what fixes a mistyped password.
- A password can also be removed, with a warning that the link alone will then unlock the secret.
- A claimed, expired, or revoked secret cannot be changed.
- Concurrent password changes use a server version; the loser gets `409` and refreshes.
- The password protects the link, not the creator's own device or chain. A member of the creator's sync chain can change it because the chain holds the registry key material. If the registry is lost and the password is forgotten, the secret is unrecoverable.

### 6.5 Screenshot deterrence (honest scope)

A website cannot reliably make an operating-system screenshot black. That is a native-app or browser-level protection (for example, an Android `FLAG_SECURE` window), not a web API. We will not claim otherwise.

We will implement best-effort deterrence:

- blur or cover the payload when the tab loses focus or becomes hidden;
- hide it for printing (`@media print`) and before print;
- disable text selection and the context menu on the revealed payload;
- show a subtle watermark with the secret id and reveal time;
- warn the recipient that the secret is one-time and should not be screenshotted.

These measures make casual capture harder. They do not stop a determined recipient with a camera, a screen recorder, or an OS screenshot tool. A native wrapper can add real protection later.

### 6.6 Thread attachment and two-way visibility

A secret can be:

- **rogue**: created standalone, not attached to a thread;
- **message-backed**: created from a thread message, with a snapshot of its text and selected images;
- **thread-attached**: a standalone secret attached to a thread without a source message.

The creator's registry records `threadId`, `messageId` (optional), and a label. The thread view shows an "Open secrets" section and per-message badges. The global Secrets list shows the thread/message context and links back. Clicking a secret in the thread opens the list filtered to that thread; clicking the context in the list navigates to the thread/message.

A secret is a snapshot. Editing the source message does not change it. Deleting the source message or thread does not silently revoke the secret: the confirmation dialog offers **Revoke attached secrets** as an explicit, unchecked-by-default choice. Checking it revokes every active secret in scope before the source is removed and updates the local registry to `revoked`; leaving it unchecked preserves the old behavior, so the secret stays active and can outlive its source. The same choice is offered for bulk message delete and for thread delete from the home board, sidebar, and thread header. A project delete does not offer it because projects hold no secrets. If a revoke fails, the source is still deleted and the dialog reports which secrets remain active. An expired desk session stops before deletion and clears the stored token; while a revoke is in flight the confirm cannot be dismissed or submitted twice.

## 7. Content model

### 7.1 Text

- UTF-8 plain text.
- Preserve whitespace and line breaks.
- Rendered as text, never as HTML or Markdown.
- Free-tier cap: 256 KiB per secret (provisional; see section 10).

### 7.2 Images

- Allowlist: PNG, JPEG, WebP, GIF.
- SVG is refused. It can carry scripts and is not a safe "image".
- Client re-encodes each image through a canvas before encryption. This strips EXIF/GPS metadata and normalizes orientation. GIFs pass through unchanged to preserve animation; GIF has no EXIF/GPS block.
- Free-tier provisional limits: up to 6 images, 4 MiB per image, 12 MiB total plaintext payload per secret.
- A secret may contain text, images, or both.

The server enforces the total ciphertext size. Image count and per-image size are client-side UX limits; bytes are the server-side cost boundary. A malicious client can put more images inside the same byte budget, but it cannot exceed the bytes it pays for.

### 7.3 Encrypted container

The client builds a binary `GSEC1` container, then encrypts the whole container with AES-GCM-256. The server stores only the ciphertext.

```
GSEC1                      5 bytes, magic
u32 BE header length       header size
header JSON (UTF-8)        { v, text?, images:[{name,mime,bytes,width?,height?,offset}] }
image bytes                concatenated, in header order
```

This avoids base64 inflation for multi-megabyte images. The ciphertext is an opaque binary object in R2. The server never parses the container.

## 8. Security model

### 8.1 Key hierarchy

Let:

- `S` = the random secret id (also the public path id);
- `U` = 32 random bytes generated by the creator, carried only in the URL fragment;
- `P` = the optional password.

The payload is encrypted with a random file key, not directly with the URL key:

```
K_file = 32 random bytes
```

The file key is wrapped by a key derived from the URL key and the optional password:

No password:

```
K_wrap = HKDF-SHA256(ikm = U, salt = S, info = "gistory-secret-wrap-v1")
```

With password:

```
Pk     = PBKDF2-SHA256(password, salt = S, iterations = 600000, dkLen = 32)
K_wrap = HKDF-SHA256(ikm = U, salt = Pk, info = "gistory-secret-wrap-v1")
```

The server stores the wrapped file key and a verifier:

```
wrapped_key = AES-GCM(K_file, key = K_wrap, random IV)   // iv.cipher, base64
key_check   = SHA-256(K_file)
```

The payload is encrypted with `K_file`. The server never sees `U`, `P`, `K_file`, or `K_wrap`.

This wrapping step is what makes password changes cheap: the creator unwraps `K_file`, re-wraps it with the new password, and updates `wrapped_key`. The ciphertext in R2 does not change, and `key_check` stays the same.

Properties:

1. A truncated or corrupted URL cannot unwrap `K_file`; no claim is sent, so the secret is not burned.
2. A wrong password fails the local unwrap; the secret is untouched.
3. A database leak contains ciphertext, `wrapped_key`, and `key_check`, but not `U`. Without the URL fragment, none of it can be decrypted. If the URL also leaks, the password can be brute-forced offline; PBKDF2 and a strong password are the defense.
4. The creator's registry keeps `K_file` and `U` so the app can change the password and manage the share from any device in the chain. The password protects the link, not the creator's own copy.

The client fetches `wrapped_key` from a non-burning key endpoint, unwraps locally, and only then sends `key_check` with the claim. The key endpoint returns no payload.

### 8.2 URL and key placement

Clean path, fragment key:

```
https://gistory.creadev.org/s/<id>#k=<base64url(U)>
```

With a password, the client adds a hint:

```
https://gistory.creadev.org/s/<id>#k=<base64url(U)>&p=1
```

The fragment never reaches Cloudflare. The path id is random and not secret by itself. The `p=1` hint only tells the page to prompt for a password; a missing hint is not a security boundary.

The link is a bearer token. Anyone who has the full URL can claim the secret unless a password is also required. The creation UI says:

> Treat this link like the secret itself. Send it over a channel you trust.

### 8.3 Claim protocol

Step 1, fetch the wrapped key (no burn):

```
GET /api/secrets/<id>/key
-> { wrappedKey, passwordRequired, version, expiresAt, status }
```

The client derives `K_wrap` from `U` and the password (or no password), unwraps `K_file`, and computes `key_check`. A wrong password fails locally; the client shows an error and does not call the claim.

Step 2, claim:

```
POST /api/secrets/<id>/claim
Content-Type: application/json

{ "keyCheck": "<hex>", "claimId": "<random>" }
```

Responses:

- `200 application/octet-stream`: ciphertext; `Cache-Control: no-store`.
- `403`: wrong key or wrong password; the secret is untouched.
- `404`: unknown id.
- `410`: claimed, expired, or revoked.
- `429`: claim attempts are being rate-limited.

The key endpoint is a metadata read, not a reveal. It returns no payload and does not change status. It is rate-limited per IP. Link previews can fetch it, but without the URL fragment they cannot unwrap it. The claim is a POST on purpose; a `GET` would be fetched by preview bots and could be cached or replayed.

### 8.4 Threat table

| Threat | Mitigation |
|---|---|
| Relay or D1 compromise | Ciphertext only; key never sent; key check is a one-way verifier |
| Database plus URL leak | Password is the second factor; PBKDF2 slows offline guesses; rate limits the online path |
| Link preview or scanner | Generic page; no payload until Reveal; claim is POST-only |
| Two people claim at once | Atomic D1 claim; one winner; others 410 |
| Lost claim response | 60-second claim lease keyed by `claimId` |
| Truncated or wrong password | Local unwrap fails before any claim; secret remains |
| Enumeration | 128-bit random ids; 404/410; rate limits |
| Flood or storage abuse | Entitlements, per-IP flood bucket, per-subject quotas, TTL, R2 caps |
| Malicious shared content | Text rendered as text; image allowlist; no SVG/HTML; CSP |
| Recipient screenshots | Best-effort curtain and watermark; not a guarantee |
| Orphaned R2 object | Maintenance sweep compares D1 and R2; lease cleanup |
| Metadata leak | Thread/message/label stay client-side; the relay sees opaque ids, ciphertext, the wrapped key, and the operational/claim metadata listed in the security table |

### 8.5 Limits of deletion

"Destroyed" means the relay no longer serves the payload. It is not physical erasure:

- D1/R2 backups and point-in-time recovery may retain ciphertext for a retention window;
- without the URL key and password, retained ciphertext is useless;
- the creator's list keeps claim metadata (time, IP, user agent, country) for a bounded retention period so the audit trail survives the payload.

## 9. Relay and storage

### 9.1 Clean URL and share shell

The public page is `/s/<id>`. The app currently has no global SPA fallback, so the first implementation uses one of these, in order:

1. a scoped `_redirects` rewrite: `/s/* /index.html 200`; the client detects `/s/` and renders a share-only tree without mounting the app;
2. if the scoped rewrite fights Cloudflare Pretty URLs, a Pages Function `functions/s/[id].ts` that serves the app shell through `env.ASSETS` and sets the share headers.

The share page:

- does not mount `AppRoot`, IndexedDB, or sync;
- does not register the service worker;
- renders text as text and images as blob URLs;
- sets `noindex`, `no-referrer`, and `no-store` headers for `/s/*`;
- strips the fragment from browser history after a successful claim;
- never puts the payload in the server-rendered HTML.

`public/_headers` gains a `/s/*` block:

```
/s/*
  Cache-Control: no-store
  Referrer-Policy: no-referrer
  X-Robots-Tag: noindex, nofollow
  X-Frame-Options: DENY
```

### 9.2 API surface

All routes live under `/api/secrets` so `/s` is purely the public page.

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/secrets/enroll` | Exchange a passkey session for a no-sync entitlement |
| POST | `/api/passkey/register/options` | WebAuthn registration challenge |
| POST | `/api/passkey/register/verify` | Verify registration, mint a five-minute session |
| POST | `/api/passkey/login/options` | WebAuthn assertion challenge |
| POST | `/api/passkey/login/verify` | Verify assertion, mint a five-minute session |
| POST | `/api/passkey/link/code` | Mint a one-time code for a passkey on another device |
| POST | `/api/secrets/link` | Fold a legacy `device:` subject into the authenticated account |
| POST | `/api/secrets/session` | Sync-chain entitlement from `chainId` + write secret |
| POST | `/api/secrets` | Create; binary ciphertext body |
| GET | `/api/secrets/:id/key` | Wrapped key metadata; no payload, no burn |
| POST | `/api/secrets/:id/claim` | One-time claim; returns ciphertext |
| POST | `/api/secrets/:id/password` | Change or remove the password; creator auth + version |
| POST | `/api/secrets/status` | Creator status for a list of ids |
| POST | `/api/secrets/:id/revoke` | Creator revoke; deletes payload |
| DELETE | `/api/secrets/:id` | Delete creator metadata record |
| GET | `/api/secrets/quota` | Limits and current usage |

Creation headers:

```
Authorization: Bearer <entitlement>
Content-Type: application/octet-stream
X-Gistry-Key-Check: <hex>
X-Gistry-Wrapped-Key: <iv.cipher base64>
X-Gistry-Expires-At: <epoch ms | 0 for unlimited>
X-Gistry-Password: 0 | 1
```

The server measures the actual ciphertext length; it never trusts a client-declared size. `withBreaker` checks `Content-Length` before the body is buffered, and the handler checks the real length after reading.

`GET /api/health` is the one public relay probe outside this surface. It reads no secret rows: it runs one `sqlite_master` schema check and reports D1 status plus configuration presence. The public `/security/` page links the one-time-secret stored/never-stored shape to that live probe.

The password endpoint body is:

```
{ "wrappedKey": "<iv.cipher>", "passwordRequired": 0 | 1, "keyCheck": "<hex>", "version": 3 }
```

The server verifies `keyCheck` against the stored verifier, updates `wrapped_key`, `password_required`, and `version`, and returns the new version. A stale `version` gets `409`. The URL key and the R2 payload do not change. Removing a password sets `passwordRequired` to 0 and wraps `K_file` with the URL-only key.

### 9.3 D1 schema

```sql
CREATE TABLE IF NOT EXISTS secrets (
  id                TEXT PRIMARY KEY,
  object_key        TEXT NOT NULL,
  size              INTEGER NOT NULL,
  key_check         TEXT NOT NULL,
  wrapped_key       TEXT NOT NULL,
  password_required INTEGER NOT NULL DEFAULT 0,
  creator_subject   TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'active',
  version           INTEGER NOT NULL DEFAULT 1,
  created_at        INTEGER NOT NULL,
  expires_at        INTEGER,
  claimed_at        INTEGER,
  claim_id          TEXT,
  claim_ip          TEXT,
  claim_ua          TEXT,
  claim_country     TEXT,
  views             INTEGER NOT NULL DEFAULT 0,
  revoke_hash       TEXT,
  payload_deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_secrets_creator_status
  ON secrets (creator_subject, status);

CREATE INDEX IF NOT EXISTS idx_secrets_expires
  ON secrets (expires_at);

CREATE INDEX IF NOT EXISTS idx_secrets_claimed
  ON secrets (claimed_at);
```

`expires_at NULL` means unlimited. `creator_subject` is `chain:<id>` or `passkey:<accountId>` (older `device:<id>` rows remain until expiry or are folded in with `/api/secrets/link`); thread ids, message ids, and labels never reach the server.

### 9.4 R2 payloads

The ciphertext lives in an R2 bucket (`GISTRY_SECRETS`) at `secrets/<id>`. D1 stores metadata and the object key.

Why R2 instead of a D1 row:

- multiple 4 MiB images would make a D1 row enormous;
- R2 handles multi-megabyte objects cleanly and cheaply;
- deletion of the object is independent of the metadata tombstone;
- the relay still sees only opaque bytes.

Today's message attachments live in D1's `attachments` table, not R2. Secrets introduce R2 as a new binding; moving existing attachments to R2 is a separate migration and is not part of this PRD.

Self-hosted deployments without R2 may use a D1 payload column for text-only secrets under a small cap, or disable image secrets. The Cloudflare deployment uses R2.

### 9.5 Atomic claim and lease

Claim sequence:

1. The client fetches `/api/secrets/:id/key`, unwraps `K_file` locally with the URL key and password, and computes `key_check`. A wrong password stops here; no claim is sent.
2. `UPDATE secrets SET status = 'claimed', claimed_at = ?, claim_id = ?, claim_ip = ?, claim_ua = ?, claim_country = ?, views = views + 1 WHERE id = ? AND key_check = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?) RETURNING object_key, size`
3. If no row:
   - same `claimId` and `claimed_at` within 60 seconds: re-read the object;
   - wrong key: `403`;
   - claimed/expired/revoked: `410`;
   - unknown: `404`.
4. Read the R2 object and return it with `Cache-Control: no-store`.
5. After 60 seconds, maintenance deletes the R2 object and stamps `payload_deleted_at`. The D1 row stays as a claimed tombstone.

The lease is what makes an agent retry safe. A strict `DELETE ... RETURNING` is simpler but loses the secret on a dropped response; it is not the chosen default.

### 9.6 Status, revoke, password change, and receipts

The creator authenticates with the same entitlement used at creation:

- `status` returns `id`, `status`, `version`, `expiresAt`, `claimedAt`, `claimIp`, `claimUa`, `claimCountry`, `views` for the requested ids;
- `revoke` deletes the R2 object, marks `revoked`, and refuses further claims;
- `password` re-wraps `K_file` under the new password or removes the password; it verifies `key_check`, requires the current `version`, and bumps the version;
- `delete` removes the metadata record (after revoke if still active).

A password change is authenticated by the creator entitlement plus `key_check`, which proves the client holds `K_file`. It does not require the old password, because the creator's registry holds the key material. Any device in the creator's sync chain can change it. This is deliberate: it is what lets a user fix a mistyped password. The password still protects the link from recipients and from anyone who only has the URL.

The reveal page discloses that the creator can see when it was opened and the IP/user agent. This is a deliberate privacy tradeoff; it is not hidden.

### 9.7 Cleanup

`scripts/db-maintain.mjs` gains rules:

- mark active rows past `expires_at` as `expired` and delete their R2 object;
- delete R2 objects for claimed rows older than the 60-second lease;
- delete metadata rows 30 days after claimed/expired/revoked;
- sweep R2 objects with no D1 row (orphans from a failed create/delete);
- reconcile per-subject usage counters if a counter ledger is used.

The maintenance `--check` fixture covers an expired secret, a claimed secret inside the lease, a claimed secret past the lease, an unlimited secret, and an orphaned R2 object.

## 10. Identity, auth, and quotas

### 10.1 Sync users

A sync chain already has a write secret. The client exchanges it at `/api/secrets/session` for a 30-day bearer entitlement token whose subject is `chain:<id>`. Creation, status, password change, and revoke use that token. No new account is required.

For sync users, the creator registry is part of `SyncData` (shipped 2026-12-14):

- the registry entry carries `id`, `U`, `K_file`, label, thread/message context, expiry, password state, revoke token, and cached status;
- the entry is encrypted under the chain key like every other synced field;
- entries merge by id with LWW on `updatedAt`; status is server-authoritative and cached locally, never merged as content. A storage event from another tab adopts the written registry into the app's in-memory view before the change listener reads it, so a desk tab's new share reaches the app tab without a reload. The desk's Revoke and Delete use the shared confirm dialog; a busy action cannot be dismissed or submitted twice, and failures render inline. Each status/quota/mutation response is scoped to the token that requested it, so a late 401 from a replaced session cannot expire the newer account; a token change during a status request queues a fresh pass, and a stopped standalone registry sync cannot install its pull timer after cleanup;
- any device in the chain can revoke, change the password, or copy the link;
- a password change uses the server `version` so concurrent changes resolve with one winner and a `409` on the loser;
- the server never sees `U`, `K_file`, the label, or the thread/message context.

This is the cross-device answer: user A and user B on the same chain both see the secret, both can manage it, and the sync keeps the registry accurate. A revoked or claimed status refreshes on the next status call; the payload is already gone.

### 10.2 No-sync users

A single-device user must be able to share without enabling sync. The client registers a passkey (`/api/passkey/register/options` then `/register/verify`), receives a five-minute single-use session, and exchanges it at `/api/secrets/enroll`. The entitlement token is stored in localStorage. The subject is `passkey:<accountId>`, so a caller-chosen device id cannot enroll as someone else. Registration is gated by Turnstile when configured, and both registration and assertion require user verification. An authenticated account can add another passkey with its entitlement bearer; `/api/passkey/link/code` mints a one-time code for a second device. A legacy `device:` token can be folded into the account with `/api/secrets/link`.

Consequences:

- the token is a bearer credential; clearing site data loses management access (the links still work until claimed or expired);
- a new account starts a new free-tier quota; link another credential from the desk or with a one-time code, and fold a legacy `device:` token in with `/api/secrets/link`;
- passkey options, verify, and enrollment are rate-limited per IP; registration is gated by Turnstile so an attacker cannot mint unlimited quota identities;
- per-IP flood limits still apply to every create and claim.

### 10.3 Entitlement interface

An entitlement is an opaque bearer token, not a signed document:

```ts
interface Entitlement {
  subject: string             // chain:<id> | passkey:<accountId>
  tier: 'free' | 'pro'
  limits: QuotaLimits
  expiresAt: number
}
```

The relay mints 32 random bytes, stores only `SHA-256(token)`, and returns the raw token plus the entitlement. The server derives `tier` and `limits` from its own policy table on every read; the client's copy is advisory only. Tokens live for 30 days and are refreshed through enroll or session. Billing may add a signed form later, but this slice does not use one.

### 10.4 Provisional free-tier limits

These are deliberately conservative. `prd-tiers.md` will settle the final numbers and the pro tier.

| Limit | Free (provisional) |
|---|---|
| Text per secret | 256 KiB |
| Images per secret | 6 |
| Bytes per image | 4 MiB |
| Total payload per secret | 12 MiB |
| Active secrets | 25 |
| Active payload bytes | 100 MiB |
| Creates per day | 25 |
| Created bytes per day | 150 MiB |
| TTL | 15m to 7d (hosted UI); API accepts null for self-hosted/CLI |
| Password | Yes |
| Claim attempts | 30/min per secret + IP |

Pro (placeholder, to be settled): 2 MiB text, 24 images, 10 MiB per image, 20 MiB per secret (the 24 MB request-body ceiling caps this slice), 500 active secrets, 5 GiB active bytes, 500 creates/day, 1 GiB/day, faster sync. The tier PRD owns the final matrix.

### 10.5 Enforcement points

Daily create/byte usage is charged to the append-only `secret_usage` ledger (`migrations/0007_secret_usage.sql`) at the same moment as the metadata INSERT. Deleting or revealing a secret frees its active slot and bytes but does not refund the day's create/byte counters; otherwise a client could delete and recreate forever. The ledger is pruned after 90 days by `sweep` and `db-maintain`.

Server:

- `flood` bucket by IP, checked first;
- passkey options/verify/enroll rate limits; Turnstile gates registration;
- create count and byte budgets per subject and per IP;
- active count and active bytes computed from D1 (`SUM(size)`, `COUNT(*)`);
- per-request body cap before buffering;
- claim and password-attempt budgets;
- R2 total storage cap per subject and globally.

Client:

- preflight size and count before upload;
- canvas re-encode and EXIF strip;
- show remaining quota and a named error when over;
- never rely on the UI alone; the server re-checks.

### 10.6 The quota gap (shared with `prd-tiers.md`)

Sync attachments still have per-request and daily byte budgets but no total storage or row cap, so a malicious client can accumulate them over time. One-time secrets now enforce active count/bytes plus the daily ledger; what remains is a shared entitlement contract across sync, attachments, and wake targets. The tiers PRD will define that unified system; the remaining pieces are:

- total active attachment bytes and row count per chain;
- per-message image count and per-image size (client-enforced today);
- sync frequency/QoS budgets;
- reconciliation and cleanup of any counter ledger.

## 11. CLI and agent handoff

### 11.1 What `curl` can and cannot do

The claim endpoint is a normal HTTP POST, so `curl` can call it and receive the ciphertext. It cannot decrypt it without the URL key and password. That is the point of E2EE.

- A plain `curl` agent gets opaque bytes. It cannot read the secret.
- A headless browser can open the page and click Reveal; the page decrypts.
- A coding agent can run the CLI, which does the same client-side work.

We will not add a server-side decrypt mode. That would break the blind-relay property and turn the relay into a plaintext secret store.

### 11.2 CLI shape

```
gistory-sync secrets open <url> [--password] [--output-dir <dir>] [--json]
```

- Parses `/s/<id>` and the `#k=...` fragment.
- Derives the key; prompts for the password with echo disabled, or reads `GISTORY_SECRET_PASSWORD`.
- Sends the key check and claim id; decrypts locally.
- Prints text to stdout; writes images to `--output-dir` (default: current directory).
- `--json` prints a machine-readable envelope (text, image metadata, status).
- Never logs the URL key, password, or plaintext.
- Exit codes: `0` success, `2` already claimed/expired/revoked, `3` wrong password, `4` network/server error.

The CLI needs Node 18+. It uses the same `src/lib/secrets.ts` crypto and container code as the browser, so the two cannot drift.

### 11.3 Headless browsers

The share page must work in headless Chromium:

- a stable `data-testid="reveal"` button and accessible labels;
- no bot challenge on the reveal step (the password is the only challenge);
- no dependency on a sync chain, IndexedDB, or the service worker;
- the page should render the text/images after a click without extra prompts.

### 11.4 Password handling

- CLI prompts by default; `--password` without a value prompts.
- A password in argv is discouraged because it lands in shell history; the CLI warns if it detects one.
- The browser page never stores the password.

## 12. UX

### 12.1 Create

Entry points:

- **Quick share** in the app header or command palette: paste text, drop images, choose expiry and password, create.
- **Share once** on a message: prefilled with the message text and selected images.
- **Attach to thread** on the standalone composer: optional thread selector.

The password field has an eye toggle. After the first save the password is hidden; the result panel shows "Password set" and a "Change password" action, not the value.

The result panel shows:

- the link, with a copy button;
- a QR code;
- expiry and password status;
- a warning that the link is a bearer token;
- "Change password", "Revoke", and "Open in Secrets".

### 12.2 Share page

Minimal, public, no app shell:

- "A secret was shared with you."
- "This is a one-time secret. It is destroyed when you reveal it, not when you open this page."
- Expiry/time remaining, if any.
- "Reveal once" button.
- Password field when the URL carries `p=1`.
- On Reveal, the page fetches the wrapped key, unwraps locally, and only then claims. A wrong password stays local; the secret is not touched.
- After reveal: text, image grid, copy/download, and "This secret is gone."
- A note that the creator can see the reveal time and IP/user agent.
- A watermark and the privacy curtain described in 6.5.

### 12.3 Secrets list

Tabs: Active, Revealed, Expired, Revoked, All.

Columns:

- label / content type;
- thread and message context;
- created;
- expires;
- password state (set / none);
- status;
- revealed at;
- IP;
- user agent;
- country;
- actions: copy link, change password, revoke, delete record.

The list is the creator's audit surface. It is not a public directory.

### 12.4 Thread integration

- A thread header shows "Open secrets (N)".
- A message with a secret shows a small badge.
- Clicking either opens the Secrets list filtered to that thread/message.
- The list's context link navigates back to the thread/message.

### 12.5 Error copy

- Wrong password: "That password did not work. The secret has not been used."
- Already claimed: "This secret has already been revealed."
- Expired: "This secret expired before it was opened."
- Revoked: "The sender revoked this secret."
- Quota: "You have reached your free limit. Delete an old secret or upgrade."
- Too large: "This secret is larger than your plan allows."

## 13. Testing

### 13.1 Unit

- key derivation with and without a password;
- wrapped-key round trip and re-wrap under a new password;
- URL parse/build, including malformed fragments;
- `GSEC1` container round trip;
- EXIF strip and image re-encode;
- quota arithmetic and entitlement verification;
- version conflict on concurrent password changes;
- no key or password in the create/claim request body.

### 13.2 Integration

- create -> visit (no burn) -> reveal -> second claim 410;
- concurrent claims: one 200, one 410;
- same `claimId` retry inside the lease returns the payload;
- wrong password: local unwrap fails, then correct password succeeds;
- password change while active: URL unchanged, old link + new password works, mistyped password is fixed;
- password removal: link alone then works;
- concurrent password changes: one 200, one 409;
- finite expiry in the hosted UI, with the API's unlimited path retained for self-hosted/CLI;
- revoke;
- status metadata after claim;
- passkey enrollment and quota;
- multi-image and text+image secrets;
- sync registry across two chain devices: both see, change password, revoke;
- R2 delete and orphan sweep;
- maintenance `--check`.

### 13.3 Browser

- reveal page in a fresh context;
- no payload request before the button click;
- password prompt and wrong-password retry;
- image grid and download;
- history fragment stripped after claim;
- `no-store`/`no-referrer` headers;
- blur on visibility change;
- mobile viewport and accessibility audit.

### 13.4 CLI

- text to stdout;
- multiple images to `--output-dir`;
- password prompt and env var;
- wrong password, already claimed, expired, network failure;
- exit codes;
- Node 18 and current Node.

### 13.5 Crashtest

`packs/public/secrets-shapes` covers the shipped surface:

- visit versus reveal;
- claim replay and claim races;
- wrong-key and malformed-claim no-burn paths;
- revoke followed by key and claim;
- foreign-creator status and revoke;
- unauthenticated and oversize creates;
- sweep without the maintenance token.

The secrets pack also exercises WAF shapes, parser bounds, and guard header hygiene (`no-store`). The committed `labs/crashledger.json` is the gate.

### 13.6 Privacy and docs

- Privacy policy: ephemeral shares, E2EE, claim metadata, retention.
- Terms: prohibited content and abuse.
- README/AGENTS: the new routes, R2 binding, entitlement env vars.

## 14. Rollout

**Phase 0 - foundation** (shipped)
- R2 binding and D1 migration.
- `/s/*` shell and headers.
- entitlement, passkey enrollment, and quota endpoints.
- `src/lib/secrets.ts` crypto/container.
- CLI skeleton.

**Phase 1 - text MVP** (shipped)
- standalone text secret;
- reveal page;
- claim lease;
- local registry and list;
- passkey enrollment;
- basic tests.

**Phase 2 - images, password, threads** (shipped)
- multiple images and EXIF strip;
- password create with eye toggle, hidden-after-save state, change/removal, and version conflicts;
- synced creator registry across chain devices (keys, context, cached status);
- create from message and attach to thread;
- two-way visibility;
- reveal metadata and status;
- screenshot deterrence;
- CLI images/password/change notes;
- crashtest pack.

**Phase 3 - tiers and polish** (free/pro entitlements and receipts shipped; billing remains)
- free/pro entitlements and billing (`prd-tiers.md`);
- view receipts (shipped).
- Native wrapper is parked; see `prd-native.md` only if the app/site takes off.

No phase ships a release tag by itself; the version cut follows the normal release ladder.

## 15. Acceptance criteria

1. Opening a share URL does not consume it; clicking Reveal consumes it.
2. A second claim gets `410`; a retry with the same `claimId` inside the lease succeeds.
3. A wrong password fails the local unwrap, sends no claim, and does not consume the secret.
4. A text secret and a text+multiple-images secret both reveal correctly.
5. A user with no sync chain can register a passkey, enroll, and create a secret.
6. A secret created from a message appears in the thread and in the Secrets list, and both link to each other.
7. The list shows active, revealed, expired, and revoked states, with reveal time, IP, user agent, and country when available.
8. Hosted expiry options include 15m, 1h, 6h, 24h, 3d, and 7d; the API still accepts null for self-hosted/CLI.
9. The clean `/s/<id>` URL works in a browser, headless Chromium, and the CLI.
10. A plain `curl` receives ciphertext, not plaintext; the CLI decrypts.
11. Free-tier quotas are enforced server-side; an over-quota create is refused with a named error.
12. The relay never logs or stores plaintext, URL keys, or passwords.
13. Claimed/expired payloads are removed from R2; metadata retention is bounded and documented.
14. Screenshot deterrence is present and described honestly as best-effort.
15. A password can be changed while the secret is active; the URL does not change, the new password works, and a mistyped password can be fixed.
16. A password can be removed with a warning; the link alone then works.
17. Two devices on the same sync chain both see the secret, and either can change the password or revoke it; the other device refreshes the status.

## 16. Open questions

1. Final free/pro limits and pricing (`prd-tiers.md`).
2. Claim metadata retention: resolved — 30 days by maintenance, and the creator can delete a record immediately from the desk.
3. Does deleting a source message/thread auto-revoke, prompt, or leave the secret independent? Resolved: the default leaves it independent, and the delete dialog offers an explicit **Revoke attached secrets** choice (unchecked by default). Implemented for message, bulk-message, and thread deletion.
4. Is "unlimited" TTL available on free, or pro-only? Resolved for the hosted desk: neither. The UI offers finite TTLs only; the relay API retains null for self-hosted/CLI.
5. Image compression target and max dimensions; is 4 MiB per image enough for the intended screenshots/photos? Resolved for the shipped client: max side 4096, JPEG/WebP quality 0.92, PNG re-encoded, GIF passed through unchanged, then the plan per-image cap applies.
6. R2 in all deployments, or a D1 fallback for text-only self-hosting? Resolved: R2 when bound, inline base64 in D1 otherwise.
7. CLI command name and whether it ships in `gistory-sync` or a separate package. Resolved: `gistory-sync secrets` ships in the package.
8. Native wrapper: parked (`prd-native.md`); revisit only if the app/site takes off.

## 17. Glossary

- **Secret / share**: one one-time payload with a URL.
- **Reveal**: the explicit user action that claims and decrypts the payload.
- **Claim lease**: the 60-second window in which the same `claimId` can retry.
- **URL key (`U`)**: the random fragment secret; never sent to the relay.
- **File key (`K_file`)**: the random key that encrypts the payload.
- **Wrapped key**: `K_file` encrypted under `K_wrap`; stored by the relay and re-wrapped on a password change.
- **Key check**: `SHA-256(K_file)`, a verifier that proves possession without revealing the key.
- **Version**: the server's optimistic-concurrency counter for password changes.
- **Entitlement**: a signed token carrying subject, tier, limits, and expiry.
- **Subject**: `chain:<id>` or `passkey:<accountId>`, the quota owner. Linked credentials share the account id.
- **Registry**: the creator-side list of secrets, context, keys, and cached status; synced across a chain.
- **GSEC1**: the binary plaintext container that is encrypted before upload.

## 18. Native wrapper (parked)

Parked by the maintainer on 2026-12-14. It is not part of the Secrets or tiers build; revisit only if the app/site takes off. The web app cannot block operating-system screenshots. A native wrapper can add real protection on Android and desktop, partial protection on iOS, and can extend the privacy curtain to thread views and secret reveals. That is a separate product track; see `labs/prd-native.md` for the feasibility record.

In short:

- **Android**: `FLAG_SECURE` blocks screenshots and screen recording and blanks the recents preview. It can be toggled per screen.
- **iOS**: no public API blocks screenshots. `isCaptured` detects recording/mirroring, and `userDidTakeScreenshotNotification` fires after the fact. The secure-text-field workaround is fragile and not guaranteed.
- **Desktop**: Electron `setContentProtection` and Tauri content protection exclude many capture tools; cameras still work; Linux support is limited.
- **Web**: none.

Wrapper options are Capacitor for mobile, Tauri or Electron for desktop. The web app remains the source of truth; native push and background sync are the main adaptations. A secure-screen spike is days; a production app with signing, store review, push, and offline behavior is weeks plus ongoing maintenance.

The wrapper calls a native `privacyScreen(true/false)` bridge from thread views, the secret reveal page, and any surface the user marks private. The web build keeps the best-effort curtain. The wrapper never weakens E2EE.
