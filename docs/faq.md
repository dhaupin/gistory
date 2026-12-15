---
version: '1.0'
permalink: /faq
layout: default
title: FAQ
nav_order: 7
---

# FAQ

The same answers ship as FAQPage structured data on the product home page — one answer per question, everywhere.

## Accounts and data

<details open>
<summary>Does Gistory need an account?</summary>
No. Gistory runs in your browser with no sign-up. Optional sync uses a
passphrase and a pairing code instead of an account.
</details>

<details>
<summary>Can the server read my prompts?</summary>
No. Prompts are encrypted on your device with AES-GCM before they are
uploaded, using a key derived from your passphrase. The relay stores
ciphertext it cannot decrypt.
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
export from Settings as a backup.
</details>

## One-time secrets

<details>
<summary>How do one-time secrets work?</summary>
Write text and attach images, then create a link. The URL key stays in the URL
fragment, the payload is encrypted before upload, and the relay stores only a
wrapped key and ciphertext. A valid Reveal burns the payload; opening the link
does not.
</details>

<details>
<summary>Can the relay read a one-time secret?</summary>
No. The relay stores a wrapped file key, a SHA-256 key check, and ciphertext.
It never receives the URL key or the password, and it cannot decrypt the
content.
</details>

<details>
<summary>Can I reveal a one-time secret from the terminal?</summary>
Yes. The gistory-sync package ships <code>gistory-sync secrets open &lt;url&gt;</code>.
It prompts for a password when needed, writes images to a directory, and exits
with code 2 when the secret is already revealed, expired, or revoked.
</details>

<details>
<summary>What do one-time secrets cost?</summary>
Free includes 25 active secrets, 25 creates a day, and 12 MiB per secret. Pro
raises the caps. This release has no billing integration; a relay operator
issues Pro access as a code.
</details>

## Using Gistory

<details>
<summary>How does {{ '{{' }}variable{{ '}}' }} template filling work?</summary>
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
Yes. A JSON export of the prompt library lives in Settings, and the same
screen imports a backup back in — merging by id rather than duplicating. The
one-time-secret creator registry syncs with the chain and is not in that archive.
</details>

<details>
<summary>Is Gistory open source?</summary>
Yes — the app, relay, and sync engine are on
[GitHub](https://github.com/dhaupin/gistory), and the sync engine is also
published separately as the
[gistory-sync](https://www.npmjs.com/package/gistory-sync) package on npm.
</details>
