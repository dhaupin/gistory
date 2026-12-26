---
version: '1.0'
permalink: /contributing
layout: default
title: Contributing
nav_order: 9
---

# Contributing

Gistory is developed in the open at [dhaupin/gistory](https://github.com/dhaupin/gistory). Issues and pull requests are welcome - to keep reviews fast, run the repo's own battery before pushing.

## The verification battery

| Gate | Command | What it covers |
|------|---------|----------------|
| Typecheck | `bun run typecheck` | App (`src/`), strict relay (`functions/`), strict test code - three passes. |
| Lint | `bun run lint` | Prestruct pin floor, ESLint (unused vars, hooks, no-undef), the English-only prose gate, the docs consistency and frontmatter gates, version truth, and the memstruct merge cases. |
| Node battery | `npm test` | The `node:test` spine, including the release, action-pin, poststruct-config, and npm-parity guards. |
| Sync smoke | `bun run sync:smoke` | Real agent crypto + real relay handlers on in-memory SQLite - no account. |
| Secrets smoke | `bun run secrets:smoke` | Create/reveal, image privacy, passwords, claim races, revoke/delete, expiry, quotas, tiers, and both payload stores. |
| Passkey smoke | `bun run passkey:smoke` | Synthetic WebAuthn registration/assertion against the real routes and SQLite: ES256 + RS256, UV/origin/RP/challenge/session, account links. |
| Secrets CLI | `node --test test/secrets-cli.test.cjs` | The real terminal handoff binary and its 0/2/3/4 exit-code contract. |
| Database | `bun run db:migrate:check` / `bun run db:maintain:check` | Migrations and maintenance SQL self-verify on fixture databases. |
| UI test rig | `bun run test:ui` / `bun run ui:audit` | Headless browser flows + per-route audits (contrast, targets, overflow). |
| Crashtest | `bun run crashtest:run` | Red-team packs against the relay and one-time-secret routes (committed ledger is the gate). |
| Docs | `npm run lint:docs` | Every page's frontmatter + nav↔permalink + internal links + one h1 + committed layout assets. |
| Baked tree | `npm run audit:html` | Poststruct's audit of the prerendered pages and the docs source, after `npm run build`. |

CI runs the non-browser relay and build legs on pushes to `main`/`staging` and on pull requests: birth and transport checks, typecheck, the Node battery (`npm test`), the full lint chain, the ship-lane and pin batteries, sync, secrets, and passkey smoke, the secrets CLI, both database self-checks, crashtest, pack lint, the coreforge app build, poststruct audit plus its config guard, the coreforge contract check, and the framework gate. `probe:dist` and the browser suites stay local; `prepublishOnly` runs the Node battery before a publish. The browser suites need Chromium (`bun run ui:browsers` once per machine) and a running dev server (`bun run dev` in another terminal).

## Writing docs

Every page in `docs/` carries five frontmatter fields - `version`, `permalink`, `layout`, `title`, `nav_order` - and links by its permalink. The nav lives once in `docs/_data/nav.yml`; the layout reads it, and `scripts/check-docs.mjs` fails when a page and the nav disagree. Prose is English-only; `freestruct` post-processes the built site and fails the docs deploy on broken links.

## Release flow

Every release is a version tag - `npm version patch && git push --follow-tags` - which publishes `gistory-sync` via npm Trusted Publishing and opens the GitHub release with the tarball attached. Publishing from `main` directly is not supported by the workflow's design.

## Architecture reads

`AGENTS.md` in the repository documents the sync architecture deeply: the encryption layer, the sequence protocol, merge rules, the guards, and the whole sync specification with its design decisions and known trade-offs. Start there before proposing changes to the sync surface.

## Security reports

Do not open a public issue for a vulnerability. Follow [`SECURITY.md`](https://github.com/dhaupin/gistory/blob/main/SECURITY.md) and use GitHub's private vulnerability reporting. The public [security and audits page](/gistory/security) explains what the project claims, what it does not, and the commands that back each property.
