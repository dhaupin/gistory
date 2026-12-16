# gistory-sync

[![npm](https://img.shields.io/npm/v/gistory-sync)](https://www.npmjs.com/package/gistory-sync) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) [![docs](https://img.shields.io/badge/docs-docs.creadev.org%2Fgistory-blue)](https://docs.creadev.org/gistory) [![app](https://img.shields.io/badge/app-gistory.creadev.org-blue)](https://gistory.creadev.org)

**Website:** [gistory.creadev.org](https://gistory.creadev.org) · **Docs:** [docs.creadev.org/gistory](https://docs.creadev.org/gistory) · **npm:** [gistory-sync](https://www.npmjs.com/package/gistory-sync) · **Source:** [GitHub](https://github.com/dhaupin/gistory) · **Workshop:** [Creadev.org](https://creadev.org)

The sync engine behind [Gistory](https://gistory.creadev.org) — a proven, privacy-first prompt keeper — packaged for reuse: **E2EE multi-device push/pull, pure merge rules, QoS scheduling, and a storage seam that runs anywhere**.

```ts
import {
  SyncAgent,          // key derivation, E2EE push/pull, pairing tokens
  mergePayload,       // pure LWW + tombstone merge for SyncData
  SyncQos,            // debounced, coalescing, back-off push scheduler
  ensureStorageReady, // IndexedDB storage, localStorage fallback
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
- **Storage seam** — IndexedDB with a localStorage fallback; reads `typeof indexedDB` / `typeof localStorage` at call time, so the same bundle runs in Node ≥ 18, any web worker, and the browser.
- **Shared models** — `Thread`, `Project`, `Message`, variables, deleted registries, and the settings/variables/view merge helpers.

**Not included:** the React app and the sync relay (Cloudflare Pages Functions
+ D1). They live in [the repo](https://github.com/dhaupin/gistory) and deploy from it — the package needs nothing they carry.

### The staging mounts have moved home

`eyestruct`, `poststruct`, and `monoforge` each graduated to their own standalone repos (`dhaupin/eyestruct`, `dhaupin/poststruct`, `dhaupin/monoforge`), and each now owns its tree and CI. gistory no longer hosts staging trees or ferries the family: this repo's CI runs against gistory itself. The forge role — birthing and staging family repos — moves to railyard; the family-wide factory is no longer planned here.

## Install

Published on npm as [`gistory-sync`](https://www.npmjs.com/package/gistory-sync):

```bash
npm i gistory-sync
```

Releases are tag-driven. `npm version patch && git push --follow-tags` publishes through npm Trusted Publishing, and the workflow attaches the same tarball to a GitHub release after its install-and-load battery passes.

## Quick start

```ts
import { SyncAgent } from 'gistory-sync'

const agent = new SyncAgent({ name: 'Headless backup node' })

// Join an existing chain (passphrase never leaves the device)
await agent.sync({ passphrase, pairingToken })

const { blobs } = await agent.pull()   // receive others' changes, decrypt, merge
await agent.push(myState)              // push full encrypted state
```

The pairing token carries the chain id **and** the chain's write secret — never the passphrase. The relay stores ciphertext it cannot read and sequences blobs it cannot interpret; correctness never depends on trusting it.

## One-time secrets

The package also carries the client half of Gistory's one-time secret handoff.
A link looks like `/s/<id>#k=<url-key>`: the URL key stays in the fragment, the
relay only ever sees a SHA-256 verifier, and the payload is burned on **Reveal**,
not on the first visit. A payload is a `GSEC1` container with text and images.

Reveal from a terminal:

```bash
npx gistory-sync secrets open 'https://gistory.example/s/<id>#k=<url-key>'
```

`--password` prompts (or takes a value), `--output-dir` chooses where images
land, `--json` prints a machine-readable envelope, and `--base-url` overrides
the relay origin. Exit codes: `0` success, `2` already revealed/expired/revoked,
`3` wrong or missing password, `4` unreachable relay.

The free tier is 25 active secrets, 25 creates/day, 12 MiB per payload; Pro
raises those to 500, 500, and 20 MiB. Caps are enforced by the relay, and the
[docs](https://docs.creadev.org/gistory/one-time-secrets) list every limit.

## Security in one breath

`passphrase + chainId → PBKDF2 → AES-GCM key`, derived on your device and never shipped. Writing to a chain additionally needs a write secret the server only ever sees as a SHA-256 hash. One-time-secret creators identify with a passkey or a sync chain's write secret; a passkey is stored as a public key only. Deletes ride as tombstones that merge by timestamp. The [docs](https://docs.creadev.org/gistory/sync-and-security) cover the model, the merge rules, and every trade-off the relay accepts.

## Docs

The full documentation lives at **[docs.creadev.org/gistory](https://docs.creadev.org/gistory)**:

- [Getting started](https://docs.creadev.org/gistory/getting-started) — first prompt, pairing a device
- [Features](https://docs.creadev.org/gistory/features)
- [One-time secrets](https://docs.creadev.org/gistory/one-time-secrets)
- [Sync & security](https://docs.creadev.org/gistory/sync-and-security)
- [The npm package](https://docs.creadev.org/gistory/npm)
- [Deploy & self-host](https://docs.creadev.org/gistory/deploy)
- [Contributing](https://docs.creadev.org/gistory/contributing)
- [CI pipeline](https://docs.creadev.org/gistory/ci)
- [Playbooks](https://docs.creadev.org/gistory/playbooks)
- [FAQ](https://docs.creadev.org/gistory/faq)
- **The workshop** → [Creadev.org](https://creadev.org) (Gistory is made by Creadev.org, the same home as the docs and app surfaces above)

## Development

The engine is developed inside the [gistory monorepo](https://github.com/dhaupin/gistory) — the React app, the relay, the red-team suite, and this package all share one tree and one verify battery (typecheck ×3 passes, lint, a real-crypto sync smoke test, a headless browser harness, and a crashtest pack against the relay). [`AGENTS.md`](https://github.com/dhaupin/gistory/blob/main/AGENTS.md) records the deep mechanics; `DEPLOY.md` is the full setup and operations runbook.

**Releases run on version tags** (npm Trusted Publishing, OIDC — no stored token): bump `version`, update [`CHANGELOG.md`](CHANGELOG.md), then `npm version patch|minor|major && git push --follow-tags`. The workflows gate on typecheck + lint + the lib build, publish, smoke the registry artifact, and attach the tarball to a GitHub release.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) — written in [Keep a Changelog](https://keepachangelog.com) format so release tooling can parse it.

## License

[MIT](LICENSE)
