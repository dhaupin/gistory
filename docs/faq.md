---
version: '1.0'
permalink: /faq
layout: default
title: FAQ
nav_order: 8
---

# FAQ

The product home page ships these questions as FAQPage structured data; this page is the long-form reference.

## Accounts and data

<details open>
<summary>Does Gistory need an account?</summary>
No email or profile account. Gistory runs in your browser with no sign-up.
Optional sync uses a passphrase and a pairing code instead of an account. The
optional one-time-secret desk can enroll a passkey, which stores a public key and
credential metadata, never the private key.
</details>

<details>
<summary>Can the server read my prompts?</summary>
No. Prompts are encrypted on your device with AES-GCM before they are
uploaded, using a key derived from your passphrase and the chain id. The relay
stores ciphertext it cannot decrypt.
</details>

<details>
<summary>Does Gistory work offline?</summary>
Yes. Your library lives on your device first; edits made offline are kept
locally and uploaded when the connection returns. One-time secrets are the
exception: creating or revealing one needs the relay.
</details>

<details>
<summary>What happens if I lose my passphrase?</summary>
There is no reset. The passphrase never leaves your devices, so a lost
passphrase means the synced data cannot be decrypted by anyone. Keep a local
export from Settings → Snapshot as a backup.
</details>

## One-time secrets

<details>
<summary>How do one-time secrets work?</summary>
Write text and attach images, then create a link. The URL key stays in the URL
fragment, the payload is encrypted before upload, and the relay stores a wrapped
key, a SHA-256 key check, ciphertext, and the metadata listed on the security
page. A valid Reveal burns the payload after a short retry lease; opening the link does not.
</details>

<details>
<summary>Can the relay read a one-time secret?</summary>
No. The relay stores a wrapped file key, a SHA-256 key check, ciphertext, and
claim metadata. It never receives the URL key or the password, and it cannot
decrypt the content.
</details>

<details>
<summary>Can I reveal a one-time secret from the terminal?</summary>
Yes. The gistory-sync package ships <code>gistory-sync secrets open &lt;url&gt;</code>.
It prompts for a password when needed, writes images to a directory, and exits
with code 2 when the secret is already revealed, expired, or revoked.
</details>

<details>
<summary>What do one-time secrets cost?</summary>
Free includes 25 active secrets, 25 creates a day, 12 MiB per secret, and
150 MiB of uploads a day. Pro raises the caps and is $6/month, $48/year, or
$199 lifetime; a limited founder lifetime is $149 for the same Pro limits. The
[pricing page](https://gistory.creadev.org/pricing/) lists the same limits and
prices the relay enforces. When the relay enables a payment adapter
(`GISTRY_BILLING=stripe`), the billing desk opens hosted checkout; a self-hosted
relay can stay in manual mode and issue Pro access as a code.
</details>

## Using Gistory

<details>
<summary>How does variable template filling work?</summary>
Write a prompt with placeholders, then copy it. Gistory opens a small form
with one field per placeholder and puts the filled prompt on your clipboard.
</details>

<details>
<summary>Which devices can sync?</summary>
Any modern browser. One device creates the sync chain; every other device
joins with the pairing code and the same passphrase. Changes converge across
the whole chain.
</details>

<details>
<summary>Can I export my data?</summary>
Yes. Settings → Snapshot → Export All Data writes a JSON archive of the prompt
library, and the same screen imports a backup back in - merging by id rather than
duplicating. The
one-time-secret creator registry syncs with the chain and is not in that archive.
</details>

<details>
<summary>Is Gistory open source?</summary>
Yes - the app, relay, and sync engine are on
[GitHub](https://github.com/dhaupin/gistory), and the sync engine is also
published separately as the
[gistory-sync](https://www.npmjs.com/package/gistory-sync) package on npm and
the [gistory-sync](https://pypi.org/project/gistory-sync/) package on PyPI.
</details>

<details>
<summary>How can I verify the security claims?</summary>
Read the public [security, audits, and status](https://gistory.creadev.org/security/)
page. It states what the relay stores and never stores, links the live health
probe, and names the commands that exercise each claim. The repo runs typecheck,
lint, the Node battery, sync and secrets smoke tests, passkey tests, the
adversarial relay and one-time-secret packs, a production build, and a dist probe. No third-party security audit is
claimed.
</details>

<details>
<summary>Can I self-host Gistory?</summary>
Yes. The app, relay, and engine are open source under MIT, and
[DEPLOY.md](https://github.com/dhaupin/gistory/blob/main/DEPLOY.md) is the
complete runbook for one Cloudflare Pages project with D1 and optional R2, with
Turnstile and VAPID configured in the environment. A fork serves its own
security page, health probe, and audit path.
</details>
