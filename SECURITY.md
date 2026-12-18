# Security policy

Gistory is open source under MIT. The app, relay, sync engine, service worker, and test battery are all in [dhaupin/gistory](https://github.com/dhaupin/gistory). This policy covers how to report a vulnerability and what the project does and does not claim.

There is **no third-party security audit** badge for Gistory. The public [Security, audits, and status](https://gistory.creadev.org/security/) page names the design properties, the limits, and the commands that exercise them. The repository's own battery is the evidence.

Canonical surfaces: [app](https://gistory.creadev.org) · [docs](https://docs.creadev.org/gistory) · [npm](https://www.npmjs.com/package/gistory-sync) · [source](https://github.com/dhaupin/gistory) · [workshop](https://creadev.org).

## Supported versions

| Surface | Supported |
|---|---|
| Hosted app | The current deployment from `main` |
| `gistory-sync` npm package | The latest 1.x release |
| Self-hosted fork | The commit you deployed; update to the latest `main` for fixes |

Security fixes land on `main` and, when the engine is affected, in the next `gistory-sync` patch or minor release.

## Reporting a vulnerability

**Do not open a public issue for a security vulnerability.**

Use GitHub's private vulnerability reporting:

<https://github.com/dhaupin/gistory/security/advisories/new>

If that form is unavailable, contact the maintainer through <https://github.com/dhaupin> and say you have a security report. Do not include exploit details in a public thread.

A useful report includes:

- the affected surface (app, relay route, one-time secrets, service worker, npm package, or build/release lane);
- the version or commit;
- reproduction steps or a proof of concept;
- the impact you believe it has;
- whether you want credit, and the name or handle to use.

## What to expect

This is a small open-source project, not a staffed security operation. Reports are acknowledged on a best-effort basis, usually within a few business days. The maintainer will confirm the issue, agree on a disclosure window, fix it on `main`, and credit the reporter if requested. There is **no bug bounty** and no promise of payment.

Please give the project a reasonable window to fix an issue before publishing details. If a fix is not possible quickly, the maintainer will say so and explain the mitigation.

## Scope

In scope:

- the encryption and key-derivation design (`passphrase + chainId → PBKDF2 → AES-GCM`);
- the sync relay, write-secret authorization, membership gating, and guard behavior;
- one-time-secret creation, reveal, password, revoke, expiry, and claim handling;
- passkey registration, login, linking, and entitlement handling;
- the service worker, background wake path, and IndexedDB/localStorage boundaries;
- cross-site scripting, request forgery, open redirects, and unsafe HTML rendering;
- supply-chain and release-lane issues in this repository.

Out of scope:

- a lost passphrase, a forgotten one-time-secret link, or a secret the recipient screenshots;
- a compromised device, browser extension, or unlocked screen;
- volumetric denial of service against the hosted origin (report it, but the answer may be infrastructure-level);
- vulnerabilities in Cloudflare, GitHub, npm, a browser, or another third party (report them to that provider);
- social engineering and physical access.

The relay is designed to be blind. A report that shows the relay reading plaintext, bypassing the write secret, or turning ciphertext into content is exactly the class this project cares about.

## Safe harbor

Good-faith research is welcome. Do not access, modify, or retain another person's data; do not run denial-of-service tests against the hosted service; and do not use a real secret or passphrase in a report. Use a local fork or a test deployment for destructive tests. The project will not pursue legal action for good-faith research that follows this policy.

## Trust center and audit commands

- Trust center: <https://gistory.creadev.org/security/>
- Docs: <https://docs.creadev.org/gistory/security>
- Machine-readable contact: <https://gistory.creadev.org/.well-known/security.txt>
- Audit battery: `npm ci`, then `npm run typecheck`, `npm run lint`, `npm test`, `npm run sync:smoke`, `npm run secrets:smoke`, `npm run passkey:smoke`, `npm run crashtest:run`, `npm run db:migrate:check`, `npm run db:maintain:check`, `npm run test:ui`, `npm run ui:audit`, `npm run lint:pins`, `npm run lint:packs`, `npm run build`, and `npm run probe:dist`. The browser suites need Chromium once per machine (`npm run ui:browsers`) and a running dev server (`npm run dev`).
