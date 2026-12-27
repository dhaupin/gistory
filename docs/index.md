---
version: '1.0'
permalink: /
layout: default
title: Home
nav_order: 1
---

# Gistory

Gistory is a personal prompt manager that runs in your browser with no email or profile account. Write a prompt once - with `{{ '{{' }}variable{{ '}}' }}` placeholders - then find it in a keystroke and copy it with the variables filled in, ready to paste into any AI tool. Optional sync keeps every device in your chain converged, and the whole thing is end-to-end encrypted: the sync relay stores ciphertext it cannot read.

Your prompt library lives on-device first (IndexedDB with a localStorage shadow), so the app works offline and your prompts are never locked in - a JSON export of the library is one click away in Settings → Snapshot.

**Canonical surfaces:** [app](https://gistory.creadev.org) · [docs](https://docs.creadev.org/gistory) · [npm](https://www.npmjs.com/package/gistory-sync) · [PyPI](https://pypi.org/project/gistory-sync/) · [source](https://github.com/dhaupin/gistory) · [workshop](https://creadev.org).

## Where to go next

- **[Getting started](/gistory/getting-started)** - write your first prompt, fill your first variable, pair a second device.
- **[Features](/gistory/features)** - tags and projects, forks, drag ordering, the command palette, timestamps, import/export.
- **[Sync & Security](/gistory/sync-and-security)** - how end-to-end encryption, merging, and the relay's guarantees work.
- **[Security & audits](/gistory/security)** - the stored/never-stored boundary, the live health probe, the audit commands, and the disclosure policy.
- **[One-time secrets](/gistory/one-time-secrets)** - share text and images as a link that burns on Reveal, with the URL key kept in the fragment.
- **[The gistory-sync npm package](/gistory/npm)** - the same sync engine the app runs, packaged for reuse.
- **[Deploy & self-host](/gistory/deploy)** - the local stack, the Pages checklist, and the optional services.
- **[FAQ](/gistory/faq)** - accounts, passphrase loss, offline behavior, data export.

## Key facts at a glance

| Question | Answer |
|----------|--------|
| Account required? | No email/profile account. Sync uses a passphrase + pairing code; the optional one-time-secret desk can enroll a passkey. |
| Platform | Any modern browser. Hash-routed app shell; `/secrets` and `/s/<id>` are path-routed. |
| Sync | E2EE chain devices (AES-GCM + a key derived from passphrase and chain id). |
| One-time secrets | Text + images in a `GSEC1` payload; URL key in the fragment, burned after a valid Reveal. |
| Server can read prompts? | No - it stores ciphertext it cannot decrypt. |
| Data export | Prompt-library JSON import/export in Settings → Snapshot, merges by id. |
| Open source | Yes - [dhaupin/gistory](https://github.com/dhaupin/gistory), MIT. |
| Security proof | Public [trust center](https://gistory.creadev.org/security/) plus `npm run sync:smoke`, `secrets:smoke`, `passkey:smoke`, `crashtest:run`, and `probe:dist`. No third-party audit claimed. |
| Self-host | Yes - [DEPLOY.md](https://github.com/dhaupin/gistory/blob/main/DEPLOY.md), one Pages project + D1. |
