# gistory-sync

[![npm](https://img.shields.io/npm/v/gistory-sync)](https://www.npmjs.com/package/gistory-sync) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![security](https://img.shields.io/badge/security-trust%20center-blue)](https://gistory.creadev.org/security/) [![docs](https://img.shields.io/badge/docs-docs.creadev.org%2Fgistory-blue)](https://docs.creadev.org/gistory) [![app](https://img.shields.io/badge/app-gistory.creadev.org-blue)](https://gistory.creadev.org)

**Website:** [gistory.creadev.org](https://gistory.creadev.org) · **Docs:** [docs.creadev.org/gistory](https://docs.creadev.org/gistory) · **npm:** [gistory-sync](https://www.npmjs.com/package/gistory-sync) · **PyPI:** [gistory-sync](https://pypi.org/project/gistory-sync/) · **Creadev.org:** [creadev.org](https://creadev.org) · **Source:** [GitHub](https://github.com/dhaupin/gistory) · **Trust:** [Security, audits & status](https://gistory.creadev.org/security/)

The sync engine behind [Gistory](https://gistory.creadev.org) — an open-source, privacy-first prompt keeper — packaged for reuse: **E2EE multi-device push/pull, pure merge rules, QoS scheduling, and a storage seam that runs anywhere**.

```ts
import {
  SyncAgent,          // key derivation, E2EE push/pull, pairing tokens
  mergePayload,       // pure LWW + tombstone merge for SyncData
  SyncQos,            // debounced, coalescing, back-off push scheduler
  ensureStorageReady, // IndexedDB storage, localStorage shadow
  pruneView,          // synced arrangement: ranks + collapsed states
  emptyVariables,     // global + per-thread {{variable}} pools
  syncProfile,        // packstruct `sync` profile: { merge(local, remote) }
} from 'gistory-sync'
```

## What this is

This package is the **sync engine only** — the exact code the app and its service worker run, shipped as one ESM bundle with TypeScript declarations:

- **`SyncAgent`** — derives your AES-GCM key from `passphrase + chainId` (PBKDF2), encrypts full state, pushes/pulls opaque blobs against a relay, and mints/parses `GS1-…` pairing tokens.
- **`mergePayload`** — pure last-write-wins merge (timestamps, then a canonical-content hash tie-breaker), tombstones for safe deletes, and view-state for synced drag-order/collapse.
- **`syncProfile`** — the [packstruct `sync` profile](https://github.com/dhaupin/packstruct/blob/main/profiles/sync.md) entry: `{ merge(local, remote) }` reconciles two [memstruct](https://github.com/dhaupin/memstruct) stores with the same total order `mergePayload` uses. The merge contract is memstruct §4 (convergence, determinism, tombstones, monotonicity), graded by memstruct's `audit-merge` cases in `tests/sync-smoke.ts`.
- **`SyncQos`** — the client scheduler: debounced pushes, mid-push coalescing, exponential backoff that honors the server's `Retry-After`, never drops a failed push.
- **Storage seam** — IndexedDB with a localStorage shadow (and a fallback where IndexedDB is unavailable); reads `typeof indexedDB` / `typeof localStorage` at call time, so the same bundle runs in Node ≥ 18, any web worker, and the browser.
- **Shared models** — `Thread`, `Project`, `Message`, variables, deleted registries, and the settings/variables/view merge helpers.

**Not included:** the React app and the sync relay (Cloudflare Pages Functions
+ D1). They live in [the repo](https://github.com/dhaupin/gistory) and deploy from it; the package does not include them.

## Trust center

- **[Security, audits, and status](https://gistory.creadev.org/security/)** — what the relay stores and never stores, the write-secret membership rule, the one-time-secret burn, the audit battery, and the limits of the claim.
- **[Live relay health](https://gistory.creadev.org/api/health)** — one unauthenticated probe that reads no prompts, chain ids, or secret values.
- **[Security & audits docs](https://docs.creadev.org/gistory/security)** — the same model in the documentation site, with the self-host path.
- **[Security policy](SECURITY.md)** — private vulnerability reporting, scope, and safe harbor. The machine-readable contact is `/.well-known/security.txt`.
- **[Deploy and self-host](DEPLOY.md)** — the complete runbook for your own Pages project, D1 database, and optional R2 storage plus Turnstile and VAPID configuration. Human-only dashboard and account blockers are in **[HUMANS.md](HUMANS.md)**.

There is no third-party security audit badge here. The repository's own battery is the evidence, and each relay property on the trust page names the command or source that exercises it.

### The staging mounts have moved home

`eyestruct`, `poststruct`, and `monoforge` each graduated to their own standalone repos (`dhaupin/eyestruct`, `dhaupin/poststruct`, `dhaupin/monoforge`), and each now owns its tree and CI. gistory no longer hosts staging trees or ferries the family: this repo's CI runs against gistory itself. The forge role — birthing and staging family repos — moves to railyard; the family-wide factory is no longer planned here.

## Install

Published on npm as [`gistory-sync`](https://www.npmjs.com/package/gistory-sync):

```bash
npm i gistory-sync
```

Releases are tag-driven. `npm version patch && git push --follow-tags` publishes through npm Trusted Publishing, and the workflow attaches the same tarball to a GitHub release after its install-and-load battery passes. The same tag also publishes the Python wheel and sdist to PyPI.

The repo also ships a **Python dialect** under [`python/`](python/). It is the same transport contract — pairing tokens, PBKDF2/AES-GCM, push/pull/status — with no merge or app code. The browser, TypeScript, and Python implementations read the same conformance vectors in [`tests/vectors`](tests/vectors). Install from PyPI:

```bash
pip install 'gistory-sync[crypto]'
```

From a checkout while developing:

```bash
pip install './python[crypto]'
python -m pytest -q python/tests
```

`cryptography` is optional because AES-GCM is not in the Python stdlib; the `crypto` extra is required for payload encryption, while key derivation is stdlib-only.

Mycelium uses this package as its forager transport. Its `mycelium forage
symbiont` mode lets a user lend a bounded sliver of idle cycles to a pinned,
public foray on a separate compute chain. Gistory stays the blind transport:
it verifies no receipt and schedules no work. The integration boundary is
recorded in [the ecosystem docs](https://docs.creadev.org/gistory/ecosystem).

## Quick start

```ts
import { SyncAgent } from 'gistory-sync'

const agent = new SyncAgent({
  passphrase,              // never leaves the device
  chainId,                 // also the PBKDF2 salt, from the pairing token
  writeSecret,             // from the pairing token; required to write
  deviceName: 'Headless backup node',
})

await agent.init()
await agent.handshake()
const { blobs } = await agent.pull()   // receive others' changes
await agent.push(myState)              // push full encrypted state
```

The pairing token carries the chain id **and** the chain's write secret — never the passphrase. The relay stores ciphertext it cannot read and sequences blobs it cannot interpret; correctness never depends on trusting it.

## One-time secrets

The package also carries the client half of Gistory's one-time secret handoff.
A link looks like `/s/<id>#k=<url-key>`: the URL key stays in the fragment, the
relay stores a wrapped file key, ciphertext, and a SHA-256 verifier, and the payload is burned on **Reveal**
(after a short retry lease), not on the first visit. A payload is a `GSEC1` container with text and images.

Reveal from a terminal:

```bash
npx gistory-sync secrets open 'https://gistory.example/s/<id>#k=<url-key>'
```

`--password` prompts (or takes a value), `--output-dir` chooses where images
land, `--json` prints a machine-readable envelope, and `--base-url` overrides
the relay origin. Exit codes: `0` success, `2` already revealed/expired/revoked,
`3` wrong or missing password, `4` unreachable relay.

The free tier is 25 active secrets, 25 creates/day, 12 MiB per payload; Pro
raises those to 500, 500, and 20 MiB. Pro is $6/month, $48/year, or $199
one-time; a limited founder lifetime is $149 for the same Pro limits. The relay
enforces the storage and throughput limits (payload bytes, active count and
storage, daily creates and bytes); the client enforces text and image shape
inside that budget. The
[docs](https://docs.creadev.org/gistory/one-time-secrets) list every limit,
and the [pricing page](https://gistory.creadev.org/pricing/) shows the same
catalog the relay enforces.

## Security in one breath

`passphrase + chainId → PBKDF2 → AES-GCM key`, derived on your device and never shipped. Writing to a chain additionally needs a write secret; each write request carries it, and the server stores only its SHA-256 hash. One-time-secret creators identify with a passkey or a sync chain's write secret; a passkey is stored as a public key plus credential metadata, never the private key. Items replace whole by `updatedAt ?? createdAt`, falling back to a canonical-content hash on equal timestamps; deletes ride as tombstones that merge by max timestamp, and a newer edit resurrects a deleted item. The [docs](https://docs.creadev.org/gistory/sync-and-security) cover the model, the merge rules, and the main trade-offs the relay accepts.

The public [trust center](https://gistory.creadev.org/security/) carries the stored-versus-never-stored tables, the relay properties, the live health probe, and the audit commands. It also names what the design does **not** protect: metadata visibility, a compromised device or extension, screenshots, and the absence of passphrase recovery. No third-party audit is claimed.

### Verify it yourself

```bash
npm ci
npm run typecheck && npm run lint && npm test
npm run sync:vectors && npm run sync:smoke && npm run secrets:smoke && npm run passkey:smoke
python -m pytest -q python/tests
npm run crashtest:run
npm run db:migrate:check && npm run db:maintain:check
npm run lint:pins && npm run lint:packs
npm run test:ui && npm run ui:audit   # start npm run dev; Chromium once: npm run ui:browsers
npm run build && npm run probe:dist
```

CI runs the relay, database, crashtest, production-build, and coreforge contract legs on pushes to `main`/`staging` and on pull requests, including the `npm test` spine. `probe:dist` and the browser suites (`test:ui`, `ui:audit`) stay local; `npm test` also runs in `prepublishOnly`, and the browser suites need Chromium. A fork can run the same battery against its own deployment; `/api/health` follows the deployment, not this hosted origin.

## Open source and audits

The app, relay, sync engine, service worker, and test battery are open source under MIT at [dhaupin/gistory](https://github.com/dhaupin/gistory). The package is the engine half, not a hosted service: you can inspect the code, run the battery, or deploy the whole product yourself.

The evidence is intentionally ordinary: `sync:vectors` runs the language-neutral token/crypto/payload/relay corpus offline; `sync:smoke` runs real crypto, merge, and Pages Functions on in-memory SQLite; `secrets:smoke` covers create/reveal, passwords, claim races, revoke/delete, expiry, quotas, and both payload stores; `crashtest:run` runs the adversarial relay and one-time-secret packs against a committed baseline; `ui:audit` checks every route in both themes and all three viewports (desktop, tablet, phone). See the [trust center](https://gistory.creadev.org/security/) for the full map.

## Self-host

`DEPLOY.md` is the complete setup and operations runbook. The short shape: one Cloudflare Pages project serves `dist/` and the `functions/` routes, one D1 database holds ciphertext and metadata; optional R2 storage, with Turnstile and VAPID configured in the environment, enables larger one-time-secret payloads, passkey registration gating, and background wake. The public trust page is part of the product, so a fork serves its own status card and its own audit path.

## Docs

The full documentation lives at **[docs.creadev.org/gistory](https://docs.creadev.org/gistory)**:

- [Getting started](https://docs.creadev.org/gistory/getting-started) — first prompt, pairing a device
- [Features](https://docs.creadev.org/gistory/features)
- [One-time secrets](https://docs.creadev.org/gistory/one-time-secrets)
- [Sync & security](https://docs.creadev.org/gistory/sync-and-security)
- [Security & audits](https://docs.creadev.org/gistory/security)
- [The npm package](https://docs.creadev.org/gistory/npm)
- [The Python dialect](https://docs.creadev.org/gistory/python)
- [Deploy & self-host](https://docs.creadev.org/gistory/deploy)
- [Contributing](https://docs.creadev.org/gistory/contributing)
- [CI pipeline](https://docs.creadev.org/gistory/ci)
- [Playbooks](https://docs.creadev.org/gistory/playbooks)
- [FAQ](https://docs.creadev.org/gistory/faq)
- **The workshop** → [Creadev.org](https://creadev.org) (Gistory is made by Creadev.org, the same home as the docs and app surfaces above)

## Development

The engine is developed inside the [gistory monorepo](https://github.com/dhaupin/gistory) — the React app, the relay, the red-team suite, and this package all share one tree and one verify battery (typecheck ×3 passes, lint, real-crypto sync, secrets, and passkey smoke tests, a headless browser harness, and the crashtest packs against the relay). [`AGENTS.md`](AGENTS.md) records the deep mechanics; [`DEPLOY.md`](DEPLOY.md) is the full setup and operations runbook; [`HUMANS.md`](HUMANS.md) lists human-only blockers; [`SECURITY.md`](SECURITY.md) is the disclosure policy. `DEPLOY.md`, `HUMANS.md`, and `SECURITY.md` ship in the npm tarball so a self-hoster has the runbook, the checklist, and the report path without cloning. The tarball also carries `schema.sql`, `migrations/`, the D1 migrate/maintain runners, and `wrangler.deploy.example.toml`.

**Releases run on version tags** (npm Trusted Publishing, OIDC — no stored token): bump `version`, update [`CHANGELOG.md`](CHANGELOG.md), then `npm version patch|minor|major && git push --follow-tags`. The workflows gate on typecheck + lint + the lib build, publish, smoke the registry artifact, and attach the tarball to a GitHub release.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) — written in [Keep a Changelog](https://keepachangelog.com) format so release tooling can parse it.

## License

[MIT](LICENSE) · [Legal and licensing overview](https://github.com/dhaupin/gistory/blob/main/LEGAL.md)
