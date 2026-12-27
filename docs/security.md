---
version: '1.0'
permalink: /security
layout: default
title: Security & audits
nav_order: 6
---

# Security and audits

Gistory's trust claim is deliberately narrow: the relay stores ciphertext it cannot read, and the project says what that does **not** protect. The public [Security, audits, and status](https://gistory.creadev.org/security/) page is the live proof surface; this page is the docs-site summary and the self-host path.

## What is stored, what is never stored

| Surface | Stored by the relay | Never stored |
|---|---|---|
| Prompt sync | AES-GCM ciphertext, chain id, device id/name, device last-seen/last IP, sequence numbers, timestamps, write-secret SHA-256 | Passphrase, derived key, plaintext prompts |
| One-time secrets | Ciphertext, wrapped file key, SHA-256 key check, status, size, creator subject, timestamps, claim receipt | URL key, unwrapped file key, password, plaintext |
| Passkey desk | WebAuthn public key, credential id, sign count, label, account id, a short-lived one-use challenge value, short-lived session and link-code hashes, 30-day entitlement-token hashes | Private key, biometric data, email, name |
| Relay operations | Standard request metadata while serving Pages, D1, R2, and the edge | Analytics profiles, advertising identifiers, content |

The relay can see that a chain exists, how large its blobs are, when devices check in, and (for a one-time secret) the claim time, IP, country, and user agent. It cannot turn any of that into prompt content.

## Verify it yourself

The public page is not a badge wall. Every relay property names a test or source file. The same battery runs locally:

```bash
npm ci
npm run typecheck && npm run lint && npm test
npm run sync:smoke && npm run secrets:smoke && npm run passkey:smoke
npm run crashtest:run
npm run db:migrate:check && npm run db:maintain:check
npm run test:ui && npm run ui:audit
npm run lint:pins && npm run lint:packs
npm run build && npm run probe:dist
```

CI runs the relay, database, crashtest, production-build, and coreforge contract legs on pushes to `main`/`staging` and on pull requests, including the `npm test` spine. `probe:dist` and the browser suites (`test:ui`, `ui:audit`) stay local; `npm test` also runs in `prepublishOnly`, and the browser suites need Chromium. `probe:dist` serves the built tree and checks the prerendered pages, hydration, `/security/`, and `/.well-known/security.txt`.

The live probe is `GET /api/health`: one unauthenticated schema check against D1, configuration presence only, and a `503` with the failing check named when D1 or the schema is missing. It reads no prompts, chain ids, device rows, or secret values. A fork serves its own response from the same route, so the status card follows the deployment.

## Open source, not a third-party audit

The app, relay, sync engine, service worker, and test battery are open source under MIT at [dhaupin/gistory](https://github.com/dhaupin/gistory). The npm package is the engine half, not a hosted service. Canonical surfaces: [app](https://gistory.creadev.org) · [docs](https://docs.creadev.org/gistory) · [npm](https://www.npmjs.com/package/gistory-sync) · [PyPI](https://pypi.org/project/gistory-sync/) · [source](https://github.com/dhaupin/gistory) · [workshop](https://creadev.org).

There is **no third-party security audit** badge for Gistory. The repository's own battery is the evidence, and the trust page names its limits. If a claim and a test disagree, the test is the authority.

## Report a vulnerability

Do not open a public issue. Read [`SECURITY.md`](https://github.com/dhaupin/gistory/blob/main/SECURITY.md) and use GitHub's private vulnerability reporting. The machine-readable contact is [/.well-known/security.txt](https://gistory.creadev.org/.well-known/security.txt). Good-faith research is welcome; there is no bug bounty.

## Self-host

`DEPLOY.md` is the complete runbook: one Cloudflare Pages project, one D1 database, and optional R2, with Turnstile and VAPID configured in the environment. A fork should keep the `/security/` page, the `/api/health` probe, and `/.well-known/security.txt`, replacing the maintainer contact with its own. The [deploy guide](/gistory/deploy) is the short path; the repository runbook is the full one.
