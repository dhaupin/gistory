---
version: '1.0'
permalink: /one-time-secrets
layout: default
title: One-time secrets
nav_order: 4
---

# One-time secrets

A one-time secret is a link that works once. You write text, attach images, and
send the link. The recipient opens it and presses **Reveal**; the payload
decrypts in their browser and the relay burns the stored bytes. A second open
gets a plain “already revealed” page.

The technical boundary is summarized on the public [security, audits, and status](https://gistory.creadev.org/security/) page and the docs [Security & audits](/gistory/security) hub. Report a vulnerability privately through [`SECURITY.md`](https://github.com/dhaupin/gistory/blob/main/SECURITY.md); do not open a public issue.

## No email account, no password to the relay

The creator desk identifies with a passkey, or with your sync chain's write
secret when sync is enabled. Registering a passkey asks your browser or platform
authenticator for a user gesture and user verification (biometric or device
PIN); the relay stores the credential's public key and the metadata needed to
verify it, never the private key. Later visits sign a fresh one-time challenge,
so a captured assertion cannot be replayed and a known device id cannot
enroll as you. A passkey session token is short-lived and single-use (five minutes). The desk
exchanges it for an opaque 30-day entitlement token; the relay stores only the
token's SHA-256 hash. Treat the entitlement like a password. A browser without
passkey support can
still use one-time secrets through a sync chain, whose write secret already
proves membership.

The passkey is an identity for the relay, not an encryption key for your
secrets. The payload keys still exist only in the link fragment and your
password. Passkeys require HTTPS (or localhost during development). An account
can hold several passkeys: add one from the desk, or create a one-time link code
and use it on another device. Losing one credential does not lose the account
while another remains. A legacy device token can be folded into the account with
the desk’s “Link to a passkey” action, and a sync chain is still the continuity
path when you need the same desk on several devices.

The URL key never reaches the server. The link looks like this:

```
https://gistory.example/s/<id>#k=<url-key>
```

Everything after `#` stays in the browser. The relay sees `<id>`, a file key
wrapped under the URL key, a SHA-256 verifier, and the operational metadata
described below. It never sees the URL key, the unwrapped file key, your
password, or the plaintext.

## Reveal, not visit

Opening the link downloads the wrapped key. That visit does **not** burn
anything. The payload is burned only when the recipient proves they hold the
key (or the password, when one is set) and the relay hands back the ciphertext.
This is deliberate: a link preview, a chat scanner, or a curious click cannot
destroy the secret before the intended person sees it.

If the network dies mid-reveal, the client retries with the same claim id. A
successful claim can be retried for a short lease, so a flaky connection does
not turn a received secret into a lost one. After the lease, the maintenance sweep deletes the stored bytes.

The reveal page shows the expiry time from the relay. If the secret expires
while the page is open, the form switches to a gone message instead of offering
a reveal that can only fail. After a reveal, the content hides when the window
loses focus, before printing, or after a minute without interaction; use
Show again to bring it back.

## What a secret can hold

The payload is a `GSEC1` container: UTF-8 text plus zero or more images. Image
bytes are re-encoded in the browser before encryption when they are not already
safe, so a phone photo is compressed and stripped before it leaves the device.
GIFs pass through so animation survives.

## Free and Pro

The relay enforces the cost-bearing limits: total payload bytes, active secret
count and storage, and daily creates and upload bytes. The text, image-count,
and per-image caps are client-side limits inside that byte budget; the relay
cannot inspect the encrypted container. The table is still the contract the app
applies, and it is honest about the cost of the service:

| | Free | Pro |
|---|---|---|
| Text | 256 KiB | 2 MiB |
| Images per secret | 6 | 24 |
| Bytes per image | 4 MiB | 10 MiB |
| Total payload | 12 MiB | 20 MiB |
| Active secrets | 25 | 500 |
| Active storage | 100 MiB | 5 GiB |
| Creates per day | 25 | 500 |
| Upload bytes per day | 150 MiB | 1 GiB |

“Active” means not yet revealed, revoked, or expired. A reveal frees the active
slot and the stored bytes. The **daily** counters do not refill when a secret is
revealed or deleted: otherwise a client could delete and recreate forever and
the daily budget would mean nothing. Those counters live in an append-only
ledger and are pruned after 90 days.

A Pro code is configured on the relay (`GISTRY_PRO_CODE`, comma-separated for
several codes). The default deployment is manual: the code path is the upgrade,
and the billing desk says so rather than pretending a checkout exists. A relay
operator can enable the Stripe adapter (`GISTRY_BILLING=stripe`) without
changing the client; the desk then offers hosted Checkout and the Customer
Portal. Pro is $6/month, $48/year, or $199 lifetime, with a limited founder
lifetime at $149. The [pricing page](https://gistory.creadev.org/pricing/) lists
the limits and prices, and the desk lives at
`/#/billing` in the app. Checkout can also bind the plan to a sync chain after
the relay verifies that device's chain write secret, so one subscription covers
the account subject and the chain's attachment quota.

The desk lives inside the app shell: open it from the sidebar's **Secrets** entry, or from `/secrets` directly. The recipient link `/s/<id>` stays a standalone page so its fragment key never enters the app router.

## From a thread or a message

Every thread has a **Secrets** link in its header and every message has a share
action. Both open the desk with the thread (and message) already attached. The
desk prefills the message text and any images that are stored on this device,
then records the secret in the creator's local registry with the thread name.
The list can be filtered by status and by thread, and a revealed secret shows
its claim time, IP, country, and user agent as a receipt. The desk refreshes
status while it is visible, so a claim or expiry on another device updates the
receipt without a manual refresh. The registry is synced with the chain, but it
is not part of the prompt-library JSON export. Deleting a message, a selected
set, or a thread offers **Revoke attached secrets**; the box is unchecked by
default, so an ordinary delete leaves the secret active and it can outlive its
source.

## From the terminal

The npm package ships a small CLI for the case where the recipient lives in a
terminal:

```bash
npx gistory-sync secrets open 'https://gistory.example/s/<id>#k=<url-key>'
```

Options:

- `--password[=<value>]` - password for the secret; prompts when omitted
- `--output-dir <dir>` - where image files are written (default: `.`)
- `--json` - machine-readable result envelope
- `--base-url <url>` - relay origin override
- `GISTORY_SECRET_PASSWORD` - password fallback

Exit codes are part of the contract:

| Code | Meaning |
|---|---|
| 0 | success |
| 2 | already revealed, expired, or revoked |
| 3 | wrong or missing password |
| 4 | network or server error |

The CLI decrypts in the same process that prints the text. It never sends the
fragment key to the relay.

## For agents

A one-time link cannot be consumed with `curl`: the page returns the app shell,
and the payload decrypts in the browser with the key from the URL fragment.
That is deliberate, not an error.

The shell declares the contract before an agent tries:

```html
<meta name="gistory-secret" content="aes-gcm;v1;one-time;needs-js" />
```

After a successful reveal, the text is available at a stable hook:

```js
document.querySelector('#gistory-secret-value')?.textContent
document.querySelector('[data-gistory-secret]')?.textContent
```

Reveal is destructive. Opening the page only probes availability; pressing
**Reveal once** consumes the link, and a second reveal returns the gone page.
There is no server-side JSON reveal and no peek mode: use the CLI when a
terminal is available, and use the DOM hook only when a browser session is
already required.

The URL grammar is:

```text
https://gistory.example/s/<id>#k=<base64url-url-key>
```

The fragment is never sent to the relay.

## What the relay stores

- `id`, `wrapped_key`, `key_check` (SHA-256), `password_required`, size, status,
  version, creator subject, timestamps, and the claim receipt (claim time, IP,
  country, user agent)
- the ciphertext, in R2 when `GISTRY_SECRETS` is bound, otherwise in D1 up to
  `D1_PAYLOAD_MAX_BYTES` (1,000,000 bytes)

It does not store the URL key, the unwrapped file key, the password, or the plaintext.

## Limits worth knowing

- The relay can see metadata: who created a secret, when it was revealed, the
  claiming IP/country/user agent, and the size. It cannot read the content.
- The relay can delete a payload early. It cannot recover a payload after the
  burn.
- A leaked link plus its fragment is a leaked secret until it is revealed,
  revoked, or expires. Set an expiry and a password for anything sensitive.
- The fragment is not sent in the `Referer` header by modern browsers, but a
  malicious browser extension or a screenshot can still expose it. This is a
  handoff tool, not a messenger.
