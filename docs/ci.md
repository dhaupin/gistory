---
version: '1.0'
permalink: /ci
layout: default
title: CI Pipeline
nav_order: 11
---

# CI pipeline

Gistory's `.github/workflows/ci.yml` gates pushes to `main`/`staging` and every PR. This page is the operator prose for what the battery runs and what each failure means; the guard shapes live in `DEPLOY.md` and the workflow files themselves.

## The CI battery, in order

The `verify` job is one ordered run, so a cheap failure stops the expensive work that follows.

1. **Birth gate** - `node scripts/birth-gate.mjs`: every workflow parses with a real YAML parser, staging mounts stay independent of the host linter, and git-dir serde scripts disable background gc before writing.
2. **Transport lands gate** - `node scripts/verify-transport-lands.mjs`: every byte-carry shape the repo tracks decodes to the shape its manifest claims, and no uncommitted overwrite can drift it.
3. **Typecheck** - `bun run typecheck`, three deliberate passes: `tsc -b` for `src/` (looser: the app opts out of `strictNullChecks`, so discriminated unions narrow only outside it), then `tsconfig.functions.json` and `tsconfig.test.json` for the relay and the test suite (strict, because a type error there is a 500 for every user).
4. **Lint** - `bun run lint` = prestruct pin floor + ESLint (high-value rules only) + the English-only prose gate (`lint:language`) + the docs consistency gate (`lint:docs`: frontmatter, nav, links, one h1, committed layout assets) + the docs frontmatter module + version truth + the memstruct merge conformance cases.
5. **Ship lane test** - `node --test test/ship-from-download.test.cjs`: the phone publish runner assembles and refuses correctly, and the publish token never lands in a staged file, argv, or the log.
6. **Action pin guard** - `lint:pins` plus its battery: every `uses:` names a 40-hex commit SHA.
7. **Prestruct pin guard** - the family declaration floor plus its battery.
8. **Sync smoke** - `bun run sync:smoke`: real agent crypto + real merge + real Pages Functions on in-memory SQLite; no account needed.
9. **Secrets smoke** - `bun run secrets:smoke`: create/reveal, image privacy wiring, password change, claim races, revoke/delete, expiry, quotas, tiers, and both R2 and D1 payload paths.
10. **Secrets CLI test** - `node --test test/secrets-cli.test.cjs`: the real `gistory-sync secrets open` binary against a local relay, including the 0/2/3/4 exit-code contract.
11. **Passkey smoke** - `bun run passkey:smoke`: synthetic WebAuthn registration and assertion against the real routes and SQLite, including ES256/RS256, UV/origin/RP/challenge/session, and account links.
12. **Migration + maintenance self-checks** - `db:migrate:check` and `db:maintain:check` pin the SQL against a real SQLite fixture.
13. **Crashtest** - the adversarial pack (`crashtest:run`), committed `labs/crashledger.json` baseline: fails on a new EXPLOITED or an EXPLOITED vs REFUSED regression.
14. **Pack lint** - `lint:packs` (packstruct `--deep` over `packs/`).
15. **Production build** - `npx prestruct build`: vite build, brand injection, and prerender of the lander, why/what/about, security page, and legal pages to per-route HTML, plus `sitemap.xml` and `404.html`.
16. **Prerendered pages exist** - the build must leave `dist/index.html`, `dist/security/index.html`, `dist/terms/index.html`, `dist/privacy/index.html`, `dist/why/index.html`, `dist/what/index.html`, `dist/about/index.html`, `dist/sitemap.xml`, `dist/404.html`, `dist/.well-known/security.txt`, and the server-rendered marker.
17. **Baked-tree audit** - `npm run audit:html`: poststruct checks what the pipeline shipped, including the language rules and the docs source.
18. **Poststruct config guard** - `node --test test/poststruct-config.test.cjs`: dashes fail, docs source stays in scope, and the prose packs stay armed.
19. **Framework gate** - `node scripts/framework-gate.mjs`: the repo's own stones and the committed `labs/.eyes/` ledger, with named skips and no fake passes.

What the battery deliberately does **not** run: the `npm test` spine, `probe:dist`, and the browser suites (`test:ui`, `ui:audit`). The Node spine and `probe:dist` are local gates (the Node spine also runs in `prepublishOnly`); the browser suites need a Chromium download and a dev server - run them locally before pushing a UI change (see contributing).

## The docs lane (`.github/workflows/docs.yml`)

The docs workflow is a thin caller of the family lane in `dhaupin/freestruct`, pinned to a commit SHA. The lane runs a Ruby 3.4 Jekyll build, freestruct `1.5.0` in strict mode, and pagefind indexing LAST over the final injected output, then publishes to GitHub Pages. The repo's docs truth gates stay in `ci.yml` through `bun run lint`, because a reusable-workflow caller cannot add steps. Pull requests build only; the deploy job is gated to `main`. The lane fails closed: a broken internal link or a head-hygiene miss refuses the publish instead of shipping it.

The docs site carries its own [security and audits](/gistory/security) page so the trust model is reachable from search and the sidebar, not only from the app origin.

## The mounts' CI battery (family shape)

The staging mounts no longer ride this repo - poststruct, monoforge, and eyestruct each graduated to their own repo and CI (2026-10-27/11-02). The mounts spec (gistory#14) survives as the shape a mount's own `test.yml` composes:

1. `npm ci` (hermetic, exact-pinned devDeps)
2. `npm test` (node:test spine)
3. `npm run check` (lint gates + packs campaign + packstruct `--deep`)
4. `npx crashtest run` (baseline-gated adversarial lane)

The legs are independent - any of them can light up first - and both lanes are deterministic: fixed seed, fixed attack batches, committed baselines.
