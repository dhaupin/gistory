# Changelog

All notable changes to `gistory-sync` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to [Semantic Versioning](https://semver.org/). Old synced payloads stay mergeable within the same major: optional fields added in a minor keep old copies mergeable, so devices running different package versions converge in one chain.

## [Unreleased]

### Security

- The shared Pages response helpers (`json`, `errorResponse`, `preflight`) no longer send `Access-Control-Allow-Origin: *`. The app and its API share an origin and the npm client is Node, so nothing here needed a cross-origin read. A deployment that does want a browser client passes `corsOrigin(origin, allowlist)` into those helpers: exact match, `*` is the explicit opt-in, and a refused origin omits the header instead of naming one.

## [1.3.0] - 2026-12-27

### Added: shared sync conformance vectors

- `tests/vectors/` is the language-neutral `gistory-vector@1` corpus for the relay transport: token parse/emit, PBKDF2/AES-GCM, payload tags and size refusal, relay request/response shapes, retryable 429/503, and unknown-field preservation. `bun run sync:vectors` runs it against the real browser client offline; the Python dialect in `python/` must pass the same files.
- The pull vectors pin the watermark rule: never past an unreceived `serverSeq`, and stop before a failed decrypt so it is retried.

### Added: the Python dialect of the sync transport

- `python/` now carries a transport-only Python client for the same relay contract: pairing-token parsing, PBKDF2-SHA256 key derivation, the `iv.ciphertext` AES-GCM payload codec, and `handshake`/`push`/`pull`/`status`. It has no merge, receipt, app, or relay code.
- The Python tests read the shared `tests/vectors` files, so the TypeScript and Python dialects cannot drift on tokens, crypto, payload tags, retry metadata, or the pull watermark invariant.
- CI installs the dialect from the repository and runs its pytest suite on Python 3.10 and 3.12.
- `gistory-sync` now publishes to PyPI through the coreforge `pypi:native` lane. The wheel and sdist are built from `python/`, the tag must equal both packaged versions, and the post-publish proof compares every served sha256 to the local artifacts. Install with `pip install gistory-sync[crypto]`; the crypto extra is required for payload encryption and decryption, while token parsing and key derivation are stdlib-only.
- The Python distribution stays transport-only. A consumer that needs sync records can depend on `gistory-sync` and keep its own merge policy, which is how Mycelium replaces its local `mycelium/gistory.py` copy.

### Changed: coreforge 1.11.0 is the released shell

- Gistory now installs `coreforge@1.11.0` from npm (released 2026-12-27) instead of the temporary `bc90944` tarball. The release carries the external-app support and the JSON-LD prose fix the staging branch needed.
- `site.config.js` adopts the new `notFound` block with the app's actual 404 copy, and `.coreforge/stamp.json` records the 1.11.0 receipt. The publish lane is unchanged (`publish declare --check` PASS).

### Fixed: pasted Cloudflare IDs cannot reach wrangler raw

- The Migrate D1 and Maintain D1 workflows now normalize `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_D1_DATABASE_ID` before `Configure wrangler`: whitespace, one pair of wrapping quotes, and a pasted dashboard URL or label are stripped, and the 32-hex account id / D1 UUID are extracted.
- The same step verifies the account can see the D1 database before any migration or maintenance SQL runs, so a wrong account or a database in another account fails by name instead of as Cloudflare code 7403/7400. `test/cloudflare-secrets.test.cjs` pins normalization, env export, refusal-before-network, and the visible-database check.

### Changed: the npm tarball carries the D1 deploy lane

- `schema.sql`, `migrations/`, `scripts/db-migrate.mjs`, `scripts/db-maintain.mjs`, and `wrangler.deploy.example.toml` now ship in `gistory-sync`. A self-hoster can initialize and upgrade the relay's D1 database from the release artifact; the Pages Functions source still comes from the checkout.
- The release pack ladder asserts those files and at least one migration are present, so a later `files` edit cannot silently drop the deploy lane.

## [1.2.0] - 2026-12-26

### Changed: the deploy inventory names every secret and every human blocker

- `DEPLOY.md` now carries one canonical inventory of Pages bindings, runtime Text/Secret variables, public `VITE_*` build values, GitHub Actions secrets/variables, and the CLI-only password fallback. It states which values are safe to publish and which are write-only.
- `HUMANS.md` lists the work an agent cannot do from the repository: Cloudflare dashboard bindings, Stripe price creation, GitHub environment setup, the npm bootstrap, tax/legal decisions, and post-deploy verification. It ships in the tarball because `README.md` and `DEPLOY.md` link to it.
- The appstruct status is recorded in `labs/TASKS.md`: #86, #87, and #88 are closed with fixes on `main`, but the fixed `db`, `payments`, `security`, and `auth` versions are not on npm yet.

### Fixed: `payment_ledger` is append-only in Gistory's D1

- `migrations/0014_payment_ledger_append_only.sql` adds `BEFORE UPDATE` and `BEFORE DELETE` triggers that `RAISE(ABORT)`, so the ledger cannot be rewritten even by code holding the D1 binding. This mirrors `@creadev.org/payments` `D1_DDL` 0.4.0; SQLite has no `REVOKE`.
- `schema.sql` carries the same triggers for a fresh install. `payments:smoke` now asserts both triggers exist and that an update and a delete are refused.

### Added (2026-12-22): Pro list prices and the founder lifetime

- **The catalog now carries real prices.** `PLAN_OFFERS` is $6/month, $48/year, and $199 lifetime, in USD minor units; `formatPlanAmount` is the one display formatter for the billing desk and the public pricing page.
- **The founder lifetime is a launch price, not a second tier.** `pro-founder` is the same Pro limits at $149 and is hidden by the Stripe adapter until `STRIPE_PRICE_PRO_FOUNDER` is configured. The standard lifetime stays $199.
- The pricing page shows the four offers, marks the founder card, and says prices are USD before tax; the billing desk labels the founder card and keeps the "not configured" gate until its price ID exists.
- The static page and README now state the prices, and the PRDs record why: relay storage and convenience, not AI tokens. Tokens/credits are deliberately excluded.
- Gates: `billing:smoke`, `typecheck`, `lint`, `build`, `db:migrate:check`.

### Changed (2026-12-22): the D1 ledger store is the package's now

- **`srv/billing/payment-store.ts` is gone.** `@creadev.org/payments@0.3.1` ships `store-d1`, including the `RETURNING` fix that makes concurrent `append()` calls report the seq each caller wrote. Gistory pins it and deletes the duplicate store.
- **`migrations/0013_payments_store_d1.sql`** renames `amount_minor`/`refunded_minor` to the package's `amount`/`refunded` and normalises a SQL NULL ledger `data` to JSON `null`.
- `tests/payments-smoke.ts` now runs the package store: 9 conformance cases, the D1 round trip, the facade, and 20 concurrent appends. `payments:smoke` 20/20.
- The gateway adoption still waits on the plan amount/currency decision (#132); the local Stripe connector stays until then.


### Added (2026-12-22): a stable agent contract for one-time links

- **The shell declares what a one-time link needs.** `index.html` now carries `<meta name="gistory-secret" content="aes-gcm;v1;one-time;needs-js" />`, so an agent can see that the payload is client-decrypted before it tries `curl`.
- **The revealed text has a stable hook.** The `<pre>` in the reveal page carries `id="gistory-secret-value"` and `data-gistory-secret`, so a browser agent can read the value without scraping a minified bundle.
- **The docs say the destructive part out loud.** `docs/one-time-secrets.md` now has a **For agents** section with the URL grammar, the no-curl rule, the DOM hook, and the warning that **Reveal once** consumes the link. There is still no server-side JSON reveal and no peek mode; the CLI remains the supported terminal path.
- Tests: `test/agent-secret-contract.test.cjs` pins the meta tag, the DOM hook, and the docs contract. `npm test` 86/86.
- No feature was removed. Gates: `npm test` 86/86, `lint`, `build` 8/8 pages / 0 findings.


### Added (2026-12-22): D1 PaymentStore and the payments conformance suite

- **`@creadev.org/payments` now has a real D1 implementation.** `srv/billing/payment-store.ts` implements the package's `PaymentStore` port; `migrations/0012_payments.sql` is the SQLite dialect (the package's `schema.sql` is Postgres), and `schema.sql` carries the same shape. The store passes all nine `storeConformance` cases on real SQLite, including the racing idempotency insert, optimistic version conflict, and append-only ledger order.
- **The facade runs over D1.** `tests/payments-smoke.ts` drives `createPayments()` through the D1 store and checks the ledger sequence, plus 20 concurrent appends with unique, gapless `seq`. The D1 store serializes appends per instance and retries the cross-instance `MAX(seq)+1` race.
- **CI covers the new port.** `bun run payments:smoke` is a separate step beside `billing:smoke`; `db:migrate:check` now applies 14 migrations.
- **Stripe transport is idempotent and bounded.** Checkout and Portal POSTs now send an `Idempotency-Key` and abort after 15 seconds; the transport tests assert both, so a retried request cannot create a second session and a hung provider call cannot wedge the route.
- No feature was removed. Gates: `typecheck` (three configs), `payments:smoke` 20/20, `billing:smoke` 59/59, `db:migrate:check` (14 migrations), `db:maintain:check`.

### Added (2026-12-14): billing gateway, pricing page, and billing desk

- **Billing is now a gateway contract, not a Stripe-shaped route bundle.** `srv/billing/contract.ts` describes an adapter (`id`, `mode`, `capabilities`, `events`, `plans`), `srv/billing/gates.ts` carries typed refusals, and `srv/billing/service.ts` is the one door (`status`, `checkout`, `portal`, `verifyWebhook`, `apply`). `manual`, `none`, and `stripe` declare their capability DSL; a missing capability answers `billing_unavailable` 501 instead of crashing a provider path.
- **The public and in-app surfaces read the same catalog.** `/pricing/` is prerendered and shows the limits the relay enforces. `/#/billing` shows the current plan, source, status, renewal, limits, offers, hosted checkout, Customer Portal, and the manual-code fallback. Both are linked from the sidebar, command palette, footer, and docs.
- **A plan can bind to a sync chain, but only with proof.** Checkout accepts `chainId` only with the chain write secret; the provider then grants the account subject and `chain:<id>`. `findBillingCustomerLink` lets either subject open the same portal through their shared billing account.
- **The client is reusable.** `src/lib/billing.ts` is DOM-free and exported from the package; it calls the provider-neutral routes and never imports a provider SDK.
- **Tests and docs:** billing smoke 57/57 (descriptor, typed gates, capability DSL, linked customer, sibling link), new `tests/ui/billing.mjs` 20/20, pricing/billing audit states, and updates to the billing PRD, AGENTS, DEPLOY, README, FAQ, and one-time-secrets guide. Railyard proposal: dhaupin/railyard#216.
- No feature was removed. Gates: `typecheck` (three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `billing:smoke` 57/57, `secrets:smoke` 184/184, `passkey:smoke` 41/41, `sync:smoke` 571/571, `npm test` 83/83, `release:verify` 8/8, `crashtest:run` 77 (74 refused / 3 bounded / 0 exploited), `db:migrate:check` (13 migrations), `db:maintain:check`, `lint:pins` 29/15, `lint:packs` 2/27, `build` 8/8 pages / 0 findings, `audit:html` clean, `probe:dist` PASS, `test:ui` 601/601 across 23 suites, `ui:audit` 276 passes / 0 findings, `lint:docs` 20 pages.

### Fixed (2026-12-14): wake-target deletion is chain-scoped

- **A wake target can only be deleted by the chain whose write secret was presented.** `DELETE /sync/subscribe` matched the endpoint and device id but not the chain id, so a browser that belongs to two chains could use one chain's secret to remove the other chain's row for a coincident endpoint and device. The statement now matches `chain_id`, `endpoint`, and `device_id`, and the suite pins a cross-chain delete that leaves the row intact.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `sync:smoke` 568/568, `crashtest:run` 77 (74 refused / 3 bounded / 0 exploited).

### Docs (2026-12-14): cap enforcement, passkey storage, and audit parity

- **The one-time cap table says who enforces what.** The relay enforces the cost-bearing limits (total payload bytes, active count and storage, daily creates and upload bytes) because it sees ciphertext sizes; the text, image-count, and per-image caps are client-side shape limits inside that budget because the relay cannot inspect the encrypted container. README, Terms, the one-time-secrets guide, and FAQ now state that split instead of implying every row is relay-enforced.
- **The passkey desk is in the public storage table.** The security page and `docs/security` now list the WebAuthn public key, credential id, sign count, label, account id, one-use challenge value, hashed five-minute sessions and link codes, and hashed 30-day entitlement tokens. The privacy page names the 30-day creator token lifetime. The UI suite pins the new row.
- **The audit commands match the workflows.** The README verify block now names the database checks, pin and pack linters, browser install and suites, prerender build, and dist probe. `docs/contributing.md` and `SECURITY.md` repeat the dev-server prerequisite. The docs setup page uses the tracked lockfile (`npm ci`).
- **The CI description is executable.** `docs/ci.md` now lists the gate in the order `ci.yml` runs it, names the aggregate commands, and stops calling a nonexistent `npm run check`. The `Prerendered pages exist` step now asserts `why`, `what`, and `about` as well as the lander, legal pages, security page, sitemap, 404, and `security.txt`.
- **The UI audit walks the public pages it documents.** `scripts/ui-audit.mjs` covered the app and the security page but omitted `why`, `what`, `about`, `terms`, and `privacy`; all five are now measured states, so the sweep is 43 states × 2 themes × 3 viewports (258 passes) instead of 38 × 6 (228).
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings (docs 20 pages, language 42 files, memstruct 5/5), `npm test` 83/83, `sync:smoke` 568/568, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `sync:barrage` zero 500/503, `crashtest:run` 77 (74 refused / 3 bounded / 0 exploited), `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `audit:html` clean, `probe:dist` PASS, `test:ui` 581/581 across 22 suites (security-page 18/18 after the final copy), `ui:audit` 258 passes / 0 findings, birth gate and transport gate PASS, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids.

### Docs (2026-12-14): trust pages answer the battery and the storage table

- **The public trust surface names both adversarial packs.** The security page, `ssr.config.js` FAQ, and `docs/faq.md` no longer describe a singular "crashtest relay pack"; they name the relay and one-time-secret packs the gate actually runs.
- **The audit claims match the harness.** The security page now says three viewports (desktop, tablet, phone) rather than two, and `SECURITY.md` / `docs/security` list the database, browser, and pin/pack legs alongside the smoke tests. The browser prerequisite (`npm run ui:browsers`) is named where readers will need it.
- **Device metadata is disclosed consistently.** `devices.last_ip` was stored and shown in Settings but missing from the privacy page's storage list and two security tables. The privacy page, security page, `docs/security`, and the `DEPLOY.md` schema table now name device last-seen and last IP beside the id and name.
- **The CI comments agree with the guards and the linter.** The prestruct floor comment now says `^1.3.0` (the guard's real floor), and the lint comment / `AGENTS.md` count the four intentional `react-refresh` warnings (three in `view-state.tsx`, one in `chain-context.tsx`).
- No feature was removed; this pass changes prose and comments only. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings (docs 20 pages, language 42 files, pins 29 refs / 15 workflows, packs 2 / 27 ids, memstruct 5/5), `npm test` 83/83, `build` 7/7 pages / 0 findings, `audit:html` clean, `probe:dist` PASS, `test:ui` 580/580 across 22 suites, `ui:audit` 228 state/theme/viewport passes / 0 findings, birth gate and pin gate PASS.

### Security (2026-12-14): dev-dependency advisory cleared

- **`cross-spawn` moved out of the vulnerable range.** ESLint's transitive `cross-spawn` 7.0.6 matched GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, and GHSA-w3gc-668g-rf8f. `npm audit fix` moved it to 7.1.2, which satisfies ESLint's `^7.0.6` range; no runtime dependency changed and no override was forced.
- `npm audit` now reports 0 vulnerabilities across the full tree; `npm audit --omit=dev` remains 0.
- Gates: `lint` 0 errors / 4 intentional react-refresh warnings (docs 20 pages, language 42 files, pins 29 refs / 15 workflows, packs 2 / 27 ids), `npm test` 83/83, birth gate PASS, pin gate PASS.

### Changed (2026-12-14): prestruct 1.7.0 and freestruct 1.6.0

- **The prerender and docs-lane tools moved to the current releases.** `prestruct` is now `^1.7.0` and `freestruct` `^1.6.0` in devDependencies, with the lock resolved to 1.7.0 and 1.6.0. The docs lane receives `freestruct-version: '1.6.0'`; `docs/ci.md` and the playbook name that pin.
- **Second docs/content pass found two gaps.** Getting Started claimed tags appear in the sidebar; only projects have sidebar groups (both are searchable from the header and palette). The historical `horcrux/rig-overlay.patch` was an unindexed handoff with a dated `freestruct@1.1.0` line; it is now labeled as history, not a current pin.
- No feature was removed. Gates: `lint` (docs 20 pages, language 42 files, pins 29 refs / 15 workflows, packs 2 / 27 ids), `typecheck`, `npm test` 83/83, `build` with prestruct 1.7.0 7/7 pages / 0 findings, `audit:html` clean, `framework:gate` PASS, `probe:dist` PASS, birth gate and pin gate PASS.

### Docs (2026-12-14): documentation truth audit

- **The live sync spec now matches the relay.** `src/sync/SPEC.md` still described the pre-write-auth sketch (a `/sync/chains` route, client-assigned sequence, a per-device key, a Worker bucket). It now documents the shipped handshake write secret and member-only roster, server-assigned `seq`, pull watermarks, content-hash merge, the payload-external attachment channel, the guards, and the wake path.
- **Pack docs match the packs.** `packs/README.md` now names 14 sync-relay attacks and 11 secrets-shapes attacks, the three remaining bounded rows, the three membership rows that became refusals, the FakeD1 run root, and the `crashtest.yml` gate.
- **Tool pins are executable claims.** `.github/workflows/crashtest.yml` now passes `version: 1.4.0` (was `1.3.0`) with its v1.4.0 action pin; the stale eyestruct `1.0.0`/`1.4.0` comments now read `1.5.0`; `docs/ci.md` names the packstruct, crashtest, eyestruct, and poststruct pins CI actually resolves.
- **Live prose no longer drifts from code.** Vite 6 became Vite 8, two viewports became three, "four relay routes" became the relay routes, the secrets entitlement is described as an opaque hashed bearer (not an HMAC-signed document), the planned `0006_kick_votes` migration no longer collides with the shipped secrets migration, and the v0.9/v1.0 release-post samples use the shipped constructor with a dated correction note.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings (docs 20 pages, language 42 files, pins 29 refs / 15 workflows, packs 2 / 27 ids, memstruct 5/5), `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `audit:html` clean, `framework:gate` PASS, `probe:dist` PASS.

### Fixed (2026-12-14): long tags no longer leave the sidebar gap

- **A long tag no longer widens the page.** Tag chips carried `white-space: nowrap`, so one unbroken tag made the phone document 953px wide; after closing the fixed drawer the extra scroll width read as a blank strip on the right. `.tag` now wraps with `max-width: 100%` and `overflow-wrap: anywhere`, and the tag/project containers carry `min-width: 0`.
- **A long tag no longer squeezes the thread title.** The home row puts the link and tags in one shrinkable `.thread-main`; on a phone it stacks them, so tags sit below the card and the title keeps a readable width instead of collapsing to one character per line.
- **Other user text follows the same rule.** Device names, the last-seen address, the Settings rename button, and project-name chips wrap inside their rows. The phone project header gives the title a full line and puts the Thread/actions row underneath.
- **The public menu stays dismissible.** The burger now paints above the open drawer, so the visible close icon is the same control that opened it. The Settings Trust sentence also keeps its comma attached to the link.
- No feature was removed. `tests/ui/edge-flows.mjs` K seeds a 96-character tag, checks the page width and title width at 390px, opens and closes the burger, and asserts no horizontal scroll remains. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `test:ui` 580/580 across 22 suites, `ui:audit` 228 state/theme/viewport passes / 0 findings, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings.

### Fixed (2026-12-14): the fallback board keeps its navigation

- **Thread links work from the unknown-route board.** The `/` route and the unknown-route fallback each built their own `<HomeBoard>`; the fallback passed bare `setCurrentThreadId`, so a thread click changed the selection but not the route, and the thread never opened. Both branches now render one shared board element with the navigating handler.
- No feature was removed. `tests/ui/flows.mjs` (45/45) opens `#/not-a-route`, clicks a thread link, and asserts the hash and thread view. Full gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 576/576 across 22 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): an unknown hash does not resurrect the last thread

- **ThreadView renders only on a thread route.** `renderPage` used `currentThreadId` as the gate, so an unknown hash (or a stale shared link) rendered whatever thread was open before it, under the wrong URL. The branch now requires `route.params.threadId`; an unknown path falls through to the board, where the user can navigate normally.
- No feature was removed. `tests/ui/flows.mjs` (44/44) opens a thread, visits `#/not-a-route`, and asserts the board renders with no thread title. Full gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 575/575 across 22 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): destructive navigation replaces the dead route

- **Back no longer reopens a deleted page.** `navigate` gained an optional `replace` mode, and the post-delete moves for threads and projects use it. The previous pass stopped the hash from staying on a tombstone; this one keeps that tombstone out of history, so Back goes to the page before the deleted thread or project.
- **The router listener has an owner.** `initRouter` now returns its `hashchange` cleanup and `App` calls it on unmount, so a remount cannot leave duplicate listeners behind.
- No feature was removed. `tests/ui/flows.mjs` (43/43) and `tests/ui/project-detail.mjs` (14/14) assert `history.length` does not grow across the destructive moves. Full gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 574/574 across 22 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): deleting the open page lands somewhere valid

- **Deleting the open thread moves the route.** `deleteThread` changed the selection to the next thread but left the hash on the deleted id, so `ThreadView` rendered one thread at another thread's URL and a reload or shared link went nowhere. The route now moves to the next surviving thread, or `/` when none is left; deleting a row from a board still stays on the board.
- **Deleting the open project returns to the grid.** The detail page used to fall through to "Project not found" after its confirm. It now navigates to `#/projects` only when the deleted project is the open route, and board/sidebar deletes are unchanged. Threads survive and lose the project link as before.
- No feature was removed. `tests/ui/flows.mjs` (41/41) covers the open-thread and last-thread deletes; `tests/ui/project-detail.mjs` (13/13) covers the open-project delete. Full gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 571/571 across 22 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): delete and revoke feedback stays visible

- **The last native delete alerts are gone.** Message, bulk-message, and thread deletes in `ThreadView`, `HomeBoard`, and `BurgerMenu` report a missing revoke handler or a thrown revoke inline instead of interrupting with `window.alert`.
- **A failed revoke is announced in the dialog.** `ConfirmDialog` gained an `error` prop and renders the shared `InlineAlert` with `role="alert"`. An expired secrets session names the reason and leaves the dialog open for a retry; the source is not deleted.
- **A partial revoke warns above the page.** The source is still deleted, and the surviving secrets are reported by an app-level `NoticeHost` (`src/ui/notice.ts`). Because deleting the open thread unmounts `ThreadView` and navigates away, the warning is mounted above the routed page instead of in local component state, so the user actually sees it.
- **The warning is dismissible and replaceable.** The notice has an accessible dismiss button, clears when a new delete starts, and every delete surface uses the same channel.
- No feature was removed. `tests/ui/secrets-delete-revoke.mjs` (49/49) covers the inline dialog errors, the board and sidebar notices, the thread-view unmount case, and dismissal. Full gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 562/562 across 22 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): snapshot and trash dead ends

- **Export All is single-flight.** A ref lock plus a disabled button with a spinner means a double click or a second click during a slow backup writes one archive, not two. The thread and project exports share the same lock.
- **Export failures are visible.** A failed `exportAll`, thread export, or project export now reports `Error: ...` in the Snapshot status line instead of failing silently. A selected thread or project that no longer exists is cleared and named, rather than leaving an enabled button that downloads nothing.
- **Import failures are distinguishable.** Reading the file, parsing JSON, recognizing the format, and applying the snapshot are separate steps with separate messages. A file that is not JSON no longer reads as an unsupported format, and an unknown shape no longer reads as invalid JSON.
- **A failed import is announced as an error.** The Snapshot status line switches to `role="alert"` and the danger color for `Error:` messages, while successful imports and exports keep the polite `role="status"`.
- **The 90-day trash filter explains an empty page.** When every tombstone is older than the filter, the page says so and points at **Uncheck** instead of showing a count with no rows. The true empty state now reads "Nothing has been deleted yet" rather than implying this device is the only source of deletions.
- **First-run copy and labels are complete.** The tour says sync is end-to-end encrypted "across your devices"; the empty-state thread field carries an accessible name, matching the board's new-thread form.
- **A stale export selection clears on reload.** When the lists reload after an import, a selected thread or project that no longer exists is reset, so the export controls match the data on screen.
- No feature was removed. `tests/ui/workflow.mjs` (51/51) and `tests/ui/export-import.mjs` (22/22) pin the new copy, the double-click lock, the alert roles, and the distinct import failures. Full gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs / 15 workflows, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 548/548 across 22 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): project creation, secrets copy, and prose spacing

- **A project is no longer a dead end.** Project detail now offers a header **Thread** action and, for an empty project, **Create the first thread**. Both create the thread inside the open project and navigate to it, so the user does not have to create an unassigned thread and add it afterwards. The form uses the shared `useSubmitLock`, so a double click or held Enter creates one thread. `tests/ui/project-detail.mjs` pins both paths.
- **Project cards leave room for their names.** The projects grid minimum moved from 200px to 260px, so a normal project name stays on one line beside its drag handle and action menu on desktop instead of squeezing into two or three words per line. The phone layout still collapses to one column.
- **An archived thread says so in the thread view.** The metadata row now renders an `archived` badge next to the existing `draft` badge, so opening a thread from the Archived section no longer looks identical to an active thread.
- **An expired secret reads `expired`, not `expires expired`.** `expiryLabel` maps a past timestamp or an `expired` status to one word. A claimed record with no stored view count now reads `1 views` instead of `0 views`.
- **A Pro account no longer sees the pro-code form.** The Plan card shows **Pro limits are active** and hides the input; the Refresh action now refreshes both quota and secret statuses, so it works even when the desk has no records yet.
- **Static prose spacing is correct.** About, Terms, Privacy, and the share page no longer run a link straight into the next word (`privacypages`, `policyexplains`, `statuspage`, `Reveal oncedestroys`). The Settings backup label is sentence-cased.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 555/555 across 22 suites, `ui:audit` 152 states / 0 findings.

### Changed (2026-12-14): secrets desk uses the shared confirm dialog

- **Revoke and Delete no longer use `window.confirm`.** Both desk actions open the same `ConfirmDialog` as the rest of the app, so Escape and overlay cancel before a request, the dialog is themed, and focus is managed consistently.
- **A busy desk action is locked.** A double click sends one request, and Escape/overlay cannot dismiss the dialog while the relay call is in flight. Failures render in the desk's inline `role="alert"` notice instead of a native alert.
- **Revoked records update through one helper.** `markSecretRevoked(id)` re-reads the latest active record before bumping `version`/`updatedAt`, so the desk and source-delete paths cannot resurrect a tombstone or overwrite a newer record.
- **The flow is pinned in a real browser.** `tests/ui/secrets-desk-actions.mjs` covers cancel-before-request, one request on a double click, the busy lock, registry update, and delete removal.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 528/528 across 21 suites, `ui:audit` 152 states / 0 findings.

### Fixed (2026-12-14): cross-tab secret registry visibility

- **A desk write in another tab reaches the app tab.** Browser mode reads the hydrated in-memory map, but the storage listener used to fire and re-read that stale map, so a secret created in `/secrets` never appeared in the app's delete dialog or next sync push until a reload. `stAdoptStorageValue` now adopts the storage event's value for the registry and tombstone keys before the change listener runs.
- **The regression is pinned in a real browser.** `tests/ui/secrets-delete-revoke.mjs` opens a sibling tab, writes the registry there, and asserts the thread delete dialog names the secret and offers the revoke checkbox.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 528/528 across 21 suites, `ui:audit` 152 states / 0 findings.

### Added (2026-12-14): source-delete secret revoke choice

- **Deleting a source can now revoke its attached one-time secrets.** Message, bulk-message, and thread delete dialogs offer an unchecked **Revoke attached secrets** choice. Checking it revokes the active secrets in that scope before the source is removed and marks the local registry `revoked`; leaving it unchecked keeps the previous behavior, so the secret stays active and can outlive its source.
- **The scope follows the source.** A message delete targets that message; a bulk delete targets the selected messages; a thread delete targets every active secret attached to the thread, including message-backed ones. The choice is offered from the thread view, the home board, and the sidebar. Project deletion does not offer it because projects hold no secrets.
- **A failed revoke does not block the delete.** The source is still removed and the dialog reports the secrets that remain active; an expired desk session stops before deletion, clears the stored desk token, and leaves the confirm open so the user can reconnect or uncheck the option.
- **An in-flight confirm is locked.** While a revoke is running, Escape and overlay clicks cannot dismiss the dialog and a second click cannot send a second revoke. The browser suite pins the double click, the blocked Escape/overlay, a 500 survivor report, and the 401 stop-before-delete path.
- **The checkbox branch is audited.** `scripts/ui-audit.mjs` seeds an active secret and opens the sidebar delete confirm as `confirm-delete-secret`, so the new checkbox row is measured for contrast, touch targets, labels, clipping, and duplicate ids.
- **The desk token helper is shared.** `src/lib/secrets-session.ts` now owns the `gistory_secrets_token` read/write, so the delete path and the desk use one storage key and one fallback.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `lint:pins` 29 refs, `lint:packs` 2 packs / 27 ids, `npm test` 83/83, `sync:smoke` 567/567, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 528/528 across 21 suites, `ui:audit` 152 states / 0 findings.

### Changed (2026-12-14): reveal lease wording, atomic chain create, and attachment shape

- **One-time burn wording includes the retry lease.** Terms and the lander card now say a valid Reveal schedules payload deletion after the short retry lease, matching the claim route and the sweep. Revoke still deletes immediately and expiry follows the sweep. The secrets PRD marks its claim-metadata retention, R2-or-D1 fallback, and CLI-name open questions resolved.
- **A chain cannot be created in an unsecured half-state.** The write-secret hash now rides the same INSERT that creates the chain row. `handshake` accepts a racing creator that presents the same secret and refuses only a different one, closing the two-statement window where the row existed but every push was refused forever.
- **The trust page names ciphertext sizes, not plaintext payload sizes.** The prompt-sync stored row and the metadata-limits row now say what the relay can actually measure.
- **Malformed attachment envelopes are named-refused.** `getAttachment` validates the decrypted `{ v, raw }` shape and the base64 decode, returning a 422 `SyncError` instead of a bare `TypeError`. `sync:smoke` pins the case.
- **The secrets PRD's source-delete choice is implemented.** The follow-up recorded in this section is closed by the source-delete revoke choice above.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `sync:smoke` 563/563, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `crashtest:run` 77 / 0 exploited, `db:migrate:check` (12 migrations), `db:maintain:check` green, `build` 7/7 pages / 0 findings, `probe:dist` PASS, `test:ui` 481/481 across 19 suites, `ui:audit` 148 states / 0 findings.

### Changed (2026-12-14): npm API and AGENTS interface truth

- **`pull()` is documented as it is.** It returns decrypted payloads for the caller to merge with `mergePayload`; it does not merge into a passed base state, and it advances the stored watermark itself. `PullResult` now lists the per-sender failure and success maps.
- **Attachment, status, and device fields match the code.** `putAttachment` throws a throttled `SyncError` on a spent daily budget; `status()` can return `null` on any failed call; `ChainStatus.devices` carries `lastSeen`, not last-seq.
- **Registration and rename are precise.** A secretless `handshake()` is a read-only join, and `setDeviceName()` is local until the next handshake.
- **Push deduplication is the app path.** The docs no longer credit QoS with content deduplication; the app skips a snapshot whose content matches its last push.
- **`SyncConfig` and the AGENTS interface sketch match the class.** `deviceName` is required, `watermarkKey` is documented, and the stale `workerUrl`/`syncKey`, `identity`, `chain`, `autoPull`, and `checkStatus` members are gone.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `build` 7/7 pages, `audit:html` 8 pages / 0 findings, `probe:dist` PASS, `test:ui` 47/47, `ui:audit` 148 states / 0 findings.

### Changed (2026-12-14): background-sync accuracy and PRD alignment

- **Wake delivery is an attempt, not a guarantee.** The sync guide now says each push attempts to wake the chain's other devices subject to the per-chain fan budget, with the catch-up pull as the correctness net. It also names the worker's content-change guard, which stops an unchanged snapshot bouncing between closed tabs.
- **The quiet notice follows visibility, not tab existence.** The worker keeps one baseline notice while no tab for the origin is visible; a hidden app tab still owns the wake but keeps that notice. Docs, `labs/prd-sync.md`, Settings, and AGENTS now say visible rather than open and distinguish the visible-page nudge from the hidden-page baseline.
- **Notice counts are cooldown-refused counts.** The docs no longer say counts from skipped wakes accumulate; the 10-minute cooldown refuses the update, and that refused count accumulates.
- **The sync PRD matches the shipped relay.** Fan-out is 120 wakes/min per chain on the `fanout-chain` scope, and the schema file is `0005_push_subscriptions.sql`.
- **The product and secrets PRDs match the routes and rows.** `/sync/status` reveals the roster to a caller presenting the write secret, not merely to a registered device; the secrets metadata row names the ciphertext, wrapped key, and operational metadata instead of claiming the relay stores only ids and claim metadata.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `build` 7/7 pages, `audit:html` 8 pages / 0 findings, `probe:dist` PASS, `test:ui` 47/47, `ui:audit` 148 states / 0 findings.

### Changed (2026-12-14): pinning, ordering, and claim accuracy

- **Pin labels match the ordering model.** "Pin to top" overpromised: after the first manual arrangement, drag rank wins. The home board, projects grid and detail, thread view, and burger menu now say **Pin**, and the hover text states that a manual order takes precedence.
- **Arrangement docs match the code.** Features and getting started now say pinned rows float only until a manual order exists. The features page no longer claims every surface supports pin, drag, and collapse; it names the owning surface and says the sidebar follows the projects-grid order for groups.
- **Write-secret exposure is stated precisely.** The raw chain write secret rides each write request; the relay stores only its SHA-256 digest. README, `docs/sync-and-security.md`, the lander, the public Security page, and Privacy now say that instead of "the relay only ever sees a hash."
- **One-time secret wording is corrected.** The guide no longer says opening a link burns the payload; the recipient presses **Reveal**. The storage list now includes the claim receipt, and FAQ/what/README copy points at the security-page metadata rather than implying an exhaustive list.
- **FAQ structured data mirrors the visible answers.** The JSON-LD carries the same passkey metadata, one-time metadata, export path, VAPID-environment, and Node-battery wording as the rendered FAQ.
- **Supporting claims corrected.** The npm guide no longer says the chain-id salt stays on-device (it is public), no longer says the relay stores only blobs, and says "unwrapped key" rather than "a key." VAPID is environment configuration, not a binding. The docs home names the path-routed `/secrets` and `/s/<id>` surfaces. The CI prerender list names why/what/about. AGENTS names the `X-Gistry-Write-Secret` status header.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `build` 7/7 pages, `audit:html` 8 pages / 0 findings, `probe:dist` PASS, `test:ui` 47/47, `ui:audit` 148 states / 0 findings.

### Changed (2026-12-14): prose, voice, and accuracy pass

- **The legal overview now matches the license.** `LEGAL.md` described MIT plus supplemental commercial restrictions while `LICENSE`, `package.json`, README, About, and Terms all said plain MIT. It is now a plain-language MIT overview (copyright, project name, security caveats, export compliance) that adds no restrictions, and README plus AGENTS link it.
- **The share page tells the truth about reveal.** It said opening the link destroys the secret, while the relay only burns on Reveal. The copy now says opening does not use the secret up and pressing **Reveal once** destroys it; server/relay wording is consistent across the recipient page.
- **CI and audit claims are exact.** README, `docs/security.md`, `docs/contributing.md`, and the public Security page now separate the CI legs from local `npm test`, `probe:dist`, and browser suites. `docs/ci.md` names what CI deliberately does not run, and AGENTS no longer claims the release pack ladder runs on every push.
- **Passkey, storage, and third-party wording is precise.** "Public key only" became "public key and credential metadata, never the private key"; localStorage is described as a shadow with a fallback where IndexedDB is unavailable; Privacy now discloses the lander's jsDelivr Prism request and explains that it carries no prompt, chain, account, or secret data.
- **Deletion and retention language is nuanced.** Delete is permanent once the tombstone wins the merge; a newer edit can still revive the item. DEPLOY now says maintenance prunes five things rather than three tables, and that there is no endpoint that deletes a chain.
- **Docs navigation and release metadata are clean.** All 20 pages have unique `nav_order` values, the sidebar starts with Start and ends with About, and the v1.1.1 release post carries `version: '1.1.1'`.
- **Small consistency fixes.** Export paths name `Settings -> Snapshot -> Export All Data`; the FAQ no longer claims its prose is identical to the FAQPage JSON-LD; the playbook's UI-test command and the sync/security audit list include the current syntax and `passkey:smoke`; AGENTS says every sync data route and the legal overview joins its file table.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `lint:docs` 20 pages, `lint:language` 42 files, `npm test` 83/83, `build` 7/7 pages, `probe:dist` PASS, `audit:html` 0 findings, `test:ui` 47/47, `ui:audit` 148 states / 0 findings.

### Added (2026-12-14): trust center, disclosure policy, and docs refresh

- **A private disclosure path now exists.** `SECURITY.md` covers supported versions, GitHub private advisories, scope, safe harbor, and the no-bounty expectation. `public/.well-known/security.txt` is the machine-readable contact. The public `/security/` page links both, and CI plus `probe:dist` assert the served file.
- **The trust story is crosslinked through the product.** Settings gains a Trust section and a sync-setup link; the one-time-secrets desk and share page link Security and Terms; About links the trust page and policy; the lander FAQ explains how to verify the claims and self-host.
- **The docs site has a security hub.** New `docs/security.md` joins the nav with the stored/never-stored table, audit commands, disclosure path, and self-host notes. The docs sidebar and footer link the public trust center and private reporting.
- **The root docs are refreshed and honest.** README leads with the trust center, audit commands, open-source/self-host path, and the app/docs/npm/GitHub/Creadev links; its quick start now uses the real `init()` + `handshake()` API. AGENTS, DEPLOY, SECURITY, and the docs index/security pages carry one canonical-surface line (app/docs/npm/source/workshop); DEPLOY and AGENTS crosslink each other, README, SECURITY, and the trust page. DEPLOY and SECURITY ship in the npm tarball.
- **Terms and privacy now state the real boundary.** Passkey identity, local passphrase/write-secret storage, IndexedDB plus localStorage shadow, the lander's jsDelivr Prism request, no third-party audit claim, and the private-report path are explicit. FAQ and app copy now distinguish "no email or profile account" from the optional passkey.
- **Labs has an index.** `labs/README.md` separates live canon, generated baselines, and historical receipts; the product PRD now says 1.1.1, names the current routes, uses the content-hash tie-break, and explains the passkey nuance; the sync PRD names `src/sw/sw.ts` and the shipped wake shape.
- No feature was removed. The next npm cut remains tag-driven; this pass prepares the docs, policy, and gate rather than bumping the version. Gates: `typecheck` (all three configs), `lint` 0 errors / 4 intentional react-refresh warnings, `npm test` 83/83, `sync:smoke` 562/562, `secrets:smoke` 180/180, `passkey:smoke` 41/41, `test:ui` 481/481 across 19 suites, `ui:audit` 148 states / 0 findings, `build` + prerender 7/7 pages / 0 findings, `probe:dist` PASS, `db:migrate:check` (12 migrations), `db:maintain:check` green, `crashtest:run` 77 / 0 exploited, `lint:pins` 29 refs, and `lint:packs` 2 packs / 27 ids.

### Added (2026-12-14): public security, audits, and status page

- **A public `/security/` page states the trust model and lets visitors check it.** It names what the relay stores versus what it never stores, how one-time secrets burn, the write-secret membership rule, the limits of deletion, and the exact commands that exercise each claim. The content is static-first, so it prerenders for search and survives without JavaScript.
- **`GET /api/health` is the live status probe.** It runs one `sqlite_master` schema check against D1, returns only route/D1 status and configuration presence (R2, Turnstile, VAPID), and answers `503` with the failing check named when D1 or the `chains` table is missing. It reads no chain ids, device rows, prompts, or secret values, and it is deliberately outside the `/sync` guard table so it can answer during a storage outage. The edge rate-limit guidance now covers it with the same rule as `/sync/*`.
- **The status card is honest in every state.** The page distinguishes checking, healthy, degraded, and unreachable; a static fork or local Vite preview shows unreachable while the audit content still renders. A fork serves its own `/api/health`, so the card follows the deployment rather than the hosted origin.
- **The page is the fork self-host checklist.** It lists the full local battery (`typecheck`, `lint`, `test`, `sync:smoke`, `secrets:smoke`, `crashtest:run`, `build`, `probe:dist`) and links the source and deploy runbook, so a self-hoster runs the same checks rather than trusting a badge.
- **Navigation, SEO, and accessibility are wired.** The page joins the public nav, footer, lander trust section, sitemap, canonical URLs, and the trailing-slash law. Its tables stack on phones, prose links keep a 32px pointer target, long commands wrap, and the nav targets now clear the audit floor.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` 0 errors, `sync:smoke` 562/562, `secrets:smoke` 180/180, `npm test` 82/82, `test:ui` 478/478 across 19 suites, `ui:audit` 148 states / 0 findings, `build` + prerender 7/7 pages / 0 findings, and `probe:dist` PASS.

### Fixed (2026-12-14): stale secrets mutations and copy timers

- **A stale mutation cannot sign out a newer account.** Create, revoke, delete, password change, and pro-code upgrade now capture the token that started them and ignore a settle after the account changed or the desk unmounted. Before this, an old account's 401 in any of those paths could call `expireSession()` and sign out the new one, and a successful old mutation could write its record into the new account's desk.
- **A token change during a status request refreshes the new account.** `refreshStatuses` reads the live token ref; when the token changed while a request was in flight, the busy gate had made the new token's effect skip. The old request's `finally` now queues one fresh pass for the current token, so the desk does not show the previous account's rows until the 30s timer.
- **Copy-confirmation timers are owned and cleared.** `SecretsPage` and `SharePage` clear their 1.6s "Copied" timer on unmount and re-check `mountedRef` after the clipboard await, so a late clipboard result cannot set state on a closed page.
- No feature was removed. Gates: `typecheck`, `lint` 0 errors, `sync:smoke` 551/551, `secrets:smoke` 180/180, `npm test` 82/82, `test:ui` 463/463 across 18 suites, `ui:audit` 144 states / 0 findings, `build` 6/6 pages / 0 findings, and `probe:dist` PASS.

### Fixed (2026-12-14): stale secrets responses and stopped registry timers

- **A late status response cannot sign out a newer account.** `SecretsPage` now tags every status request with the token that started it and drops the response when the token changed or the desk unmounted. Before this, an old account's 401 could call `expireSession()` after the user connected a different account, and old rows could relabel the new desk. The same guard covers the quota success and failure paths.
- **Token changes update the guard immediately.** `commitToken()` writes `tokenRef` before `setToken`, so a quota refresh started right after linking a legacy account is not mistaken for a stale request.
- **A stopped registry sync cannot leave an interval behind.** The desk's first pull is awaited before its 60s interval is installed. If the desk unmounted during that pull, cleanup had already run and nothing could clear the new interval; the initial path now re-checks `stopped`.
- **A stale push failure cannot surface on the next chain.** `pushSnapshotQuiet` now ignores a settle from an agent that is no longer current, so disabling and re-enabling sync cannot show the old chain's error or clear the new chain's backoff.
- No feature was removed. Gates: `typecheck`, `lint` 0 errors, `sync:smoke` 551/551, `secrets:smoke` 173/173, `npm test` 82/82, `test:ui` 463/463 across 18 suites, `ui:audit` 144 states / 0 findings, `build` 6/6 pages / 0 findings, and `probe:dist` PASS.

### Fixed (2026-12-14): trailing-slash SEO, live-app wakes, and sync teardown

- **Public pages now have one URL shape.** `ssr.config.js` emits `dist/<route>/index.html`, so the canonical tags, sitemap `<loc>` entries, `llms.txt`, and internal links all use the trailing-slash form (`/why/`, `/what/`, `/about/`, `/terms/`, `/privacy/`). A new `test/seo-trailing-slash.test.cjs` pins the config paths, and `tests/ui/mobile-nav.mjs` now asserts the drawer lands on `/terms/`. Slashless URLs still resolve to the same document.
- **A wake cannot double-write the secrets desk.** The worker's live-app check treated only `#/` URLs as app pages, so a ping arriving while the path-routed `/secrets` desk was open could merge in parallel with the page. `isAppClientUrl` now recognizes `/secrets` as a live app page; a notification click focuses that client too. A share page and the lander are still non-writers.
- **Turning sync off cancels work in flight.** `handleDisableSync` bumps the sync epoch and stops the QoS scheduler before clearing chain keys. An in-flight pull that lands after the switch no longer merges, pushes, or surfaces an error for the chain the device just left; `syncNow` checks the agent identity after the network round trip, and `pushSnapshot` refuses to send a snapshot built for a replaced agent.
- **An async reveal cannot write after unmount.** `SharePage` now re-checks its mounted ref after the network awaits, so closing the page mid-reveal cannot create orphan object URLs or set state on a dead component.
- **Composer previews are cleaned up.** `ThreadView` revokes pending image URLs on unmount, `MessageImages` turns a rejected IndexedDB read into the normal "stored on the device that added it" fallback instead of an unhandled rejection, and a missing preview URL renders a text fallback rather than an empty `<img src="">`.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` (0 errors; 4 intentional react-refresh warnings), `sync:smoke` 550/550, `secrets:smoke` 167/167, `npm test` 82/82, `test:ui` 463/463 across 18 suites, `ui:audit` 144 states / 0 findings, `build` + prerender 6/6 pages / 0 findings, and `probe:dist` PASS.

### Fixed (2026-12-14): wake deep links, object URLs, and docs assets

- **A notification click opens the app root, not the worker.** The service worker still focuses an existing app client first, but its fallback is now the absolute `APP_URL` app root. `clients.openWindow` resolves a relative URL against the worker, so the old `#/` fallback opened `/sw.js#/`.
- **A key-order change no longer looks like a content change.** `syncFingerprint` now canonicalizes before hashing, so two payloads with the same data in a different object-key insertion order produce the same fingerprint and the debounced push skips the duplicate. `sync:smoke` adds the key-order case.
- **A revealed secret's images survive React StrictMode.** `SharePage` built blob URLs during render and revoked them in an effect keyed on the URL array; StrictMode's simulated cleanup revoked them once and the remounted tree rendered broken images. URLs are now built in the reveal handler, kept in a ref, and revoked on unmount.
- **Turning sync off removes the background wake target.** `handleDisableSync` calls `unsubscribeBackground(chain, device)` before clearing the chain keys, so the relay row and browser subscription are removed instead of waking a device with no passphrase (which makes Chrome substitute its generic notice). The teardown is endpoint-scoped, so a quick disable/re-enable cannot unsubscribe or erase the new subscription.
- **Docs 404s are fixed and checked.** The docs layout linked a stale `pagefind/pagefind.css` (the generated file has a different name), and `docs/apple-touch-icon.png` was missing even though the layout linked it. The stale link is gone, the icon is copied into `docs/`, and `scripts/check-docs.mjs` now fails when a committed `relative_url` layout asset is missing (pagefind's generated tree is skipped). The remaining `cdn-cgi/l/email-protection` 404 is Cloudflare's email-obfuscation artifact, not a repo reference.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` (0 errors; 4 intentional react-refresh warnings), `sync:smoke` 546/546, `npm test` 80/80, `build` + prerender 6/6 pages / 0 audit findings, `check-docs` 19 pages PASS, and a negative test proving the new asset check fails on a missing icon.

### Fixed (2026-12-14): sidebar gap root cause and wake-notice cadence

- **A camera-roll filename can no longer widen the secrets desk.** The image picker lists selected names in `.secrets-muted`; six unbroken camera names made the document 559px wide inside a 390px viewport, so the fixed sidebar sat at the layout edge and looked like a permanent gap after it closed. `.secrets-muted` now wraps anywhere and the desk/card/list columns carry `min-width: 0`. `tests/ui/secrets-expiry.mjs` uploads six unbroken names at 390px, opens and closes the burger, and asserts the document stays at the viewport width with `scrollX === 0`.
- **The notification permission prompt now starts inside the click gesture.** Background sync used to await the relay config probe before calling `Notification.requestPermission()`, which can outlive the click's transient activation; Chrome treats that as an unsolicited prompt and may eventually label the site's notifications as spam. The permission request starts first and the config probe runs in parallel. `sync:smoke` pins the order.
- **A closed-tab wake keeps one quiet notice, so Chrome never substitutes its own generic notification.** Chrome enforces `userVisibleOnly` with a small silent-push budget; once it is spent, Chrome shows its own "site updated in the background" notification, which reads as spam. The worker now shows one silent baseline notice when no tab for the origin is visible (a hidden app tab gets it too), clears it when an app page becomes visible or background sync is turned off, and only updates it with opt-in message counts at most once per 10 minutes (skipped counts accumulate). This is a deliberate behavior change from silent-by-default: silent-by-default is what triggers Chrome's own generic notice. The pure policy lives in `src/sw/notify-policy.ts`; `sync:smoke` covers the baseline, hidden-tab case, cooldown, and clear-on-open wiring.
- No feature was removed. Gates: `typecheck` (all three configs), `lint` (0 errors; 4 intentional react-refresh warnings), `sync:smoke` 543/543, `test:ui` 463/463 across 18 suites, `ui:audit` 144 states / 0 findings, `build` + prerender 6/6 pages / 0 findings, `npm test` 80/80, `crashtest:run` 77 (0 exploited), `db:migrate:check` and `db:maintain:check` green.

### Fixed (2026-12-14): sidebar containment and accessibility pass

- **A long project name can no longer push the phone sidebar off-screen.** A project name with no break opportunities (a URL, a code identifier) was a flex child with the default `min-width: auto`; it widened the home board to 757px inside a 390px viewport (project detail reached 1441px and the thread view 1042px). On a phone the fixed right-hand drawer then sat at the layout viewport's right edge, outside the visual viewport. `.project-name`, the project-detail title, and `.thread-title` now shrink and break inside themselves, board project links/card headers carry `min-width: 0`, and both drawers clip horizontal overflow. `edge-flows` seeds a 96-character unbroken name and checks the board, projects grid, project detail, thread view, drawer, and project label at 390px, 320px, and 1280px.
- **The 320px header wraps instead of clipping the burger.** The logo plus Projects, Search, theme, and burger were 19px wider than the content box at 320px. At 360px and below the header wraps the action row onto its own line; the regression check above covers the narrow phone too.
- **Nested dialogs keep their own focus.** The shared focus trap now yields Tab while focus is inside a nested dialog, so an outer sidebar or variables modal cannot pull focus out of its confirmation. The in-app sidebar uses the same trap with `role="dialog"`, `aria-modal="true"`, initial focus on Close, and focus restoration to the burger.
- **The public drawer traps Tab as well as Escape.** Focus cycles through the drawer links while it is open and returns to the burger on close, matching the in-app sidebar.
- **Action menus are named for their target.** Each thread/project menu trigger now says "Actions for <name>" instead of nine identical "Actions" buttons. Tab closes the menu and restores the trigger, and Home/End reach the first/last item.
- **Settings tabs are a real tablist.** Arrow keys, Home, and End move and select tabs, the active tab owns `aria-controls` (no dangling reference while another panel is unmounted), sync errors are `role="alert"`, and Enter submits the pairing-code field.
- **Sync actions cannot double-fire.** Enable/join, Pair Device, and Sync Now each guard with an in-flight ref, so a keyboard repeat or fast double-click cannot start two handshakes or two refreshes.
- **Blank renames stay in the field.** Sidebar thread/project, project-detail, thread, and device-name editors now keep the editor open on an empty value instead of silently discarding the edit or closing the form.
- **Smaller a11y fixes.** `ConfirmDialog` gets `aria-describedby`; the secrets password editor uses the shared focus trap after its record resolves; the command palette focuses its first option synchronously and exposes `aria-autocomplete="list"`; the pairing QR has a title; the project board counts active threads only; project detail has an empty state; and new-thread/project fields have explicit labels.
- No feature was removed. Gates: `typecheck`, `lint` (0 errors; 4 intentional react-refresh warnings), `build` + prerender audit (6/6 pages, 0 findings), `npm test` 80/80, `test:ui` 461/461 across 18 suites, `ui:audit` 144 states / 0 findings.

### Fixed (2026-12-14): audit pass - phone sync header, drawers, and form labels

- **A sync-enabled header fits a phone.** The full `Sync issue` chip plus Projects, Search, theme, and burger overflowed a 390px viewport to 452px. At 640px and below the chip keeps its status icon and moves its label into the existing `aria-label`, the action gap tightens, and the search field trims to 88px. `product` now seeds an active sync chain and checks the header does not overflow, the chip text is hidden, and the chip still has an accessible name.
- **Active sync settings fit a phone.** The three sync actions wrapped into two-line buttons; they now share one row at 33px with `white-space: nowrap`. The background-sync help text was a third flex child squeezed into a 78px column; it now takes the full row below the text/toggle pair, and the toggle is beside the text at 390px.
- **The background-sync toggle has a name.** It was an icon-only button with `aria-pressed` but no accessible name; it now names the action ("Turn on/off background sync").
- **Public and in-app drawers are keyboard complete.** The public nav drawer is `inert` while closed, focuses its first link after the slide, and returns focus to the burger on close. The in-app sidebar closes on Escape, but only after an open action menu or dialog has had its chance; its inline create/rename forms stop propagation so Escape cancels the field instead of the whole sidebar.
- **Every rename and edit form can be cancelled and named.** Thread, project, and sidebar rename fields now have `aria-label`s and Escape-to-cancel (restoring the old value); the message editor and composer are labelled and Escape leaves the editor. The sidebar project label became a real button with a 32px target, and an empty project label is disabled instead of a dead click.
- **The secrets password editor closes with Escape.** It autofocuses an input inside the modal, so the overlay's key handler never saw the key; a document listener now closes it unless a save is in flight.
- **The message secret badge has a name.** Its count is now in `aria-label`, not only the tooltip.
- **The same export file can be imported twice.** The file picker is cleared before the async read, so a failed import can be retried with the same file; `export-import` asserts the reset.
- **Phone layouts stop squeezing content.** The home thread row puts the name on its own line and the stamp/tags below; message actions get a full row instead of stacking vertically; the thread header stacks its title and metadata; the variables add form stacks its name/thread pair; the lander headline keeps its space before the break.

### Fixed (2026-12-14): secrets desk layout and out-of-key writes

- **A secret row no longer overflows its card.** `.secret-row` is a grid item with default `min-width: auto`, so a long label or user-agent string made the row wider than the card and pushed its actions off the edge. `min-width: 0` lets the text column shrink; `tests/ui/secrets-expiry.mjs` now checks the row inside its card at desktop and phone widths and checks the document has no horizontal overflow.
- **Success notices use the success style.** The desk showed every notice as a red error. A `deskNoticeBad` flag now selects `.secrets-inline.ok` with `role="status"` for successes and `.secrets-inline.bad` with `role="alert"` for failures. The new `ok` class uses the existing success colors.
- **The pairing modal is an accessible dialog.** It now has `role="dialog"`, `aria-modal="true"`, `aria-labelledby="pair-new-device-title"`, Escape-to-close, a named close button, and a named copy button. `sync:smoke` pins the wiring.
- **An out-of-key device no longer writes.** A device that joined with the wrong passphrase could still handshake with the correct write secret and push its local state under a key no other device could read. That unreadable blob pinned every device's watermark behind it. `isOutOfKeyPull` detects a pull where failures are present and no peer decrypted; the app then pauses pushes with a clear "turn sync off and re-join" error until a pull reads at least one peer. A live wrong-key join now adds no blob, keeps local edits local, and recovers after the device rejoins with the correct passphrase. The service worker already pushed only after a clean pull.

### Changed (2026-12-14): passkeys and one pairing-token shape

- **Pairing tokens now have exactly one accepted shape.** `chainIdFromToken` accepts only `GS1-<chainId>.<writeSecret>`. The old `GS1-<chainId>`, `#join:<chainId>`, and bare-chain forms are refused, and `pairingTokenFromChain` no longer has an optional-secret overload. A restored sync config without a write secret is cleared and must pair again. This is a deliberate compatibility break: the client no longer creates read-only devices from a token, so a token cannot silently produce a device that reads but fails every write. The server API still answers a secretless handshake as a read-only join for direct callers, but the app never sends one.
- **Secrets enrollment is now a passkey, not a caller-chosen device id.** `POST /api/secrets/enroll` exchanges a five-minute, single-use passkey session for an entitlement whose subject is `passkey:<accountId>`. The old device-id body is refused. New generic routes `/api/passkey/register/options`, `/register/verify`, `/login/options`, and `/login/verify` implement WebAuthn with RP-id and exact-origin binding, required user verification, one-use challenges, ES256/RS256 signature checks, and no attestation trust. Turnstile gates registration when configured. Migration `0008_passkeys.sql` adds `passkeys`, `passkey_challenges`, and `passkey_sessions`; the daily maintenance sweep removes expired challenges and sessions.
- **Removed the `enrollDevice` client helper** from the exported `src/lib/secrets.ts` surface. `passkeyRegisterOptions`, `passkeyRegisterVerify`, `passkeyLoginOptions`, `passkeyLoginVerify`, and `enrollPasskey` replace it. This is a breaking exported-API change; the next npm cut should be a major version.
- **Passkeys belong to an account, and an account can have several.** Migration `0009_passkey_accounts.sql` adds `passkeys.account_id`, backfilling existing rows with their own credential id so old subjects and quotas do not move. An authenticated account can add a credential with `passkeyRegisterOptions({ linkToken })`; `POST /api/passkey/link/code` mints a five-minute single-use code so a second device can add one with `passkeyRegisterOptions({ linkCode })`. Login through any linked credential resolves to `passkey:<accountId>`. Account-bound registration verify skips Turnstile because the account bearer or one-time code is the human proof; a brand-new account still needs it.
- **Legacy device subjects can be migrated.** `POST /api/secrets/link` takes the old `device:` bearer plus an authenticated account bearer and atomically moves the secrets, usage ledger, and entitlement rows to `passkey:<accountId>` (or a chain subject). The old token keeps working and resolves to the new subject. A device token that is never linked remains readable until its own expiry; there is no implicit rewrite. New client helpers `passkeyLinkCode` and `linkLegacySecrets` are additive.

### Fixed (2026-12-14): secrets and share hardening pass

- **A passkey registration cannot reuse an existing credential id.** D1 reports affected rows as `meta.changes`, not a top-level `changes`; `storePasskey` treated an absent top-level count as success, so a second registration carrying an existing credential id could mint a session for the row it did not write. It now uses `INSERT OR IGNORE ... RETURNING` and returns false when the insert is ignored. `setChainPushHash` (since folded into `ensureChain`) and the legacy link counts read `meta.changes` with a top-level fallback. The passkey smoke test models D1's result shape and adds a different-key/same-id case.
- **The link-code cap lookup is indexed.** Migration `0010_passkey_link_code_account.sql` indexes `passkey_link_codes.account_id`, so minting a code does not scan every account's codes.
- **A bad passkey assertion no longer creates a second account.** Login verify now marks an unknown credential with `code: unknown_passkey`; the client falls back to registration only for that marker (or a 404), not for every 401. A cancelled prompt, wrong credential, wrong origin, or replayed sign count now surfaces an error instead of silently enrolling a new account.
- **A legacy device can join an existing passkey account.** The legacy-device card has its own link-code field and passes it through the same passkey registration path before moving secrets, usage, and entitlements. One-use link-code and Turnstile inputs are cleared after a successful connect or migration, and stale account notices are cleared with them.
- **A lost legacy-link response is idempotent.** Retrying `/api/secrets/link` with an old token that already moved returns success with zero moved rows instead of a 400; a concurrent loser that moved nothing gets a 409.
- **Lost create responses are now truly idempotent.** The client retries once with the same client id, and the relay replays metadata only for an exact match: same creator, key check, wrapped key, password flag, size, expiry, and an active unexpired row. The replay runs before the quota check, so a spent daily budget cannot turn a successful create into a false failure.
- **Expired active rows are not replayed.** A row whose `expires_at` has passed answers `409` even if the sweep has not run yet.
- **Active entitlement tokens are bounded.** Issuing a token prunes expired subject rows and keeps the 20 newest active tokens, preserving the token just minted on a same-millisecond tie.
- **The share page survives slow probes and long TTLs.** A stale key probe cannot replace revealed content, the form appears after 5 seconds, and expiry timers are chunked so a 365-day self-hosted TTL does not fire immediately.
- **Clipboard access has one guarded path.** A shared helper falls back to a prompt when the Clipboard API is missing, denied, or throws on property access, and a blocked prompt returns `false` instead of throwing.
- **Cross-browser create retry.** Any fetch `TypeError` is retried, including Safari's `Load failed`, not just errors whose message says fetch or network.
- **Raw and JSON bodies are streamed to the cap.** `readBytes` cancels a chunked body as soon as it crosses the limit; the secrets create route uses it, and `readJson` no longer buffers an oversized body before checking.
- **Status queries stay under D1's 100-parameter cap.** The creator subject plus 99 ids is the maximum; the client chunks at 99 so a 100-id page cannot become a 500.
- **Public ids cannot spend a victim's budget.** Push and attachment request buckets are charged only after write auth, and read, handshake, secret-key, claim, enrollment, and chain-session buckets are scoped by the edge IP.
- **Wake targets require the chain write secret.** `POST` and `DELETE /sync/subscribe` now authenticate with the same secret as push and attach, and a missing or wrong secret is charged to the write-fail budget. A public chain id can no longer register an allowed push endpoint, receive silent wake metadata, or fill the 100-target cap. Pairing tokens always carry a write secret now; a device restored without one is cleared and must pair again, so the Settings toggle never asks for a wake target a read-only device could not use. An older client that omits the secret gets 401 and keeps pulling on open; only wake registration is refused.
- **The secrets registry coalesces overlapping pushes.** A change that lands while a push is in flight schedules one follow-up instead of starting a second concurrent push.
- **A canceled clipboard prompt reports false.** The fallback no longer claims a copy the user declined.

The npm bundle exports `src/lib/secrets.ts`, and this wave removes `enrollDevice` from that surface. The next cut should be a major version; the passkey helpers are additive within it.

### Changed (2026-12-14): poststruct now guards dashes, docs source, and prose packs

- **The dash rule is back on.** `language/dash-class` was `off` because the house voice used em dashes; the audit was green while 103 em dashes shipped. It is `fail` again, and the 28 baked-page and 75 docs-source dashes are gone, along with the em dashes in the app's user-facing copy.
- **Docs source is in scope.** `language.textDirs: ['docs']` puts the Jekyll source under the same language module as the baked pages, so a dash or a cliche in `docs/*.md` fails the audit before the docs deploy.
- **The prose packs are armed.** `packs:` loads `poststruct/packs/public/prose` (emoji, cliches, shout caps, straight quotes, filler words) and `voice-negative-echo`. The shape packs are not check-profile packs and need a host `moduleCtx`, so they are not armed here.
- **Two source-only false positives are named.** `language/space-before-punct` fires when the prose extractor replaces Markdown inline code with a space, and `language/code-residue` fires on docs that legitimately name files and npm commands. Both are `off` with the reason in the config.
- **The setting has a test.** `test/poststruct-config.test.cjs` fails if the dash rule, the docs scope, the warning budget, or either pack is removed, and CI runs it directly after the audit.

### Added (2026-12-14): one-time secrets become a complete handoff

- **Thread and message attachment.** A thread header links to its secrets (with an active count), every message has a share-once action and a secret badge, and the `/secrets?thread=<id>&message=<id>` desk prefills the message text plus any images already stored on this device. Records carry `threadId`, `messageId`, `threadName`, and an optional `size`; the list filters by status and thread and shows a receipt with the claim time, IP, country, user agent, payload size, and version.
- **Terminal CLI.** `gistory-sync secrets open <url>` ships in the package `bin`. It decrypts the same `GSEC1` container as the browser, writes images to `--output-dir`, supports `--password`, `--json`, and `--base-url`, and uses the documented exit codes: 0 success, 2 already revealed/expired/revoked, 3 wrong/missing password, 4 unreachable relay.
- **Daily usage ledger (`migrations/0007_secret_usage.sql`).** Creates are charged to an append-only per-subject ledger at the same moment as the metadata INSERT. Revealing or deleting a secret frees the active slot but no longer refunds the day's create/byte counters, so delete-and-recreate cannot refill a daily budget. The ledger is pruned after 90 days.
- **R2 orphan sweep.** `POST /api/secrets/sweep` now pages R2 and removes objects no D1 row references, with a 60-second grace window so an in-flight create is never swept. The daily maintenance workflow loops while there are more pages.
- **Adversarial coverage.** A new `secrets-shapes` crashtest pack covers visit-vs-reveal, claim replay and races, wrong/malformed key checks, foreign creator status/revoke, unauthenticated and oversize creates, and maintenance-token sweep. All 11 shapes are REFUSED, with no accepted bounds.
- **Docs.** A user guide at `docs/one-time-secrets.md`, plus README, DEPLOY, and feature-page updates for the URL shape, `GSEC1`, free/Pro caps, thread context, and CLI exit codes.

### Added (2026-12-14): one-time secrets are discoverable on the public site

- **Public nav, lander, and footer.** `Secrets` is a first-class public nav item, the lander carries a share-once feature card and section with a guide link, and the footer links the desk.
- **Docs coverage.** The guide is in the docs nav, the home page and feature list name it, and the FAQ, getting-started, and npm pages cover the reveal-vs-visit model, caps, CLI, and export boundary.
- **Legal and privacy refresh.** The privacy policy now discloses secret payloads, wrapped-key metadata, claim IP/country/user agent receipts, R2/D1 storage, Turnstile when enabled, and the 30/90-day retention. The terms cover one-time-secret ownership, burn behavior, free/Pro caps, and the lack of billing in this release.
- **Secrets belongs to the app.** `/secrets` now renders inside the app shell (burger, search, sync chip, footer) instead of a public-page header; `/s/<id>` remains the standalone recipient page. The first-run tour stays off the desk, and `poststruct`'s skip-link findings are fixed.
- **SEO hardening.** The shared head now ships `og:image` width/height/type/alt and `max-image-preview:large`, so the prerender audit is 0 warnings as well as 0 failures.
- **Corrections found in the pass.** The docs no longer say the recently-deleted page restores content, no longer call the JSON archive complete, and distinguish the URL key in the fragment from the server-side wrapped file key.

### Changed (2026-12-14): the merge tie-break is the record, not the sender

- **Equal timestamps now break on the record's canonical-JSON SHA-256** instead of the sender's device id (memstruct SPEC §4.2). The hash is a function of the record alone, so the winner does not depend on who sent it or on which side is local — the property the packstruct `sync` profile requires. Payloads stay compatible: `mergePayload(local, remote, myDeviceId)` still accepts its third argument and ignores it, and every synced field keeps its old shape.
- **`syncProfile` binds the packstruct `sync` profile.** `export default { merge(local, remote) }` reconciles two memstruct stores through the same total order, and `mergeStores`/`pickRecord`/`contentHash` are exported for hosts that want the primitives. The record-level merge is graded by memstruct's five `audit-merge` cases, run both ways in `tests/sync-smoke.ts` §2g; `memstruct` is a devDependency (the validator), never a runtime dependency.
- **`src/sync/order.ts` carries the dependency-free mirror** of memstruct's reference merge, including a synchronous SHA-256. The smoke test pins it against FIPS vectors and against the installed package's `canonicalize`/`contentHash`, so a drift turns red before a tie winner can change silently.

### Changed (2026-12-02)

- **The `eyestruct` devDependency moves to 1.4.0.** The EYES-ART and EYES-MEM legs now run the session-canon cut; 1.4.0 is additive, so the existing gate surface and the committed ledger read unchanged. The `ci.yml` pin comment names the exact pin the lock resolves.

- **Agent time is a house rule.** `AGENTS.md` carries the maintainer policy near the top: stop when done, stop when stuck, spend budget on understanding, leave the trail. It is prose policy, not a battery check (railyard#125).

### Fixed: the npm parity gate had no teeth (it passed with the link deleted)

The gate claimed to prove every surface advertises the package on npm, but it
asked only whether *any* of several surfaces carried a link
(`hits.length > 0`). A footer rewrite or a rebrand sweep that drops the link
from the docs layout left the test green, because a nav file still had one.
Measured, not assumed: deleting the npm link from `docs/_layouts/default.html`
and rerunning the old gate gave 3 pass, 0 fail.

The gate is now one predicate over an explicit `REQUIRED` list, so each named
surface is checked on its own, and it resolves all three lawful link shapes to
their real source of truth: the literal URL, `{ site.npm_url }` against
`docs/_config.yml`, and `{ site.title }` against the docs title. A templated
link is only accepted while the value it interpolates names the package.
Two mutation tests prove it bites: a stripped surface is refused, and a link
naming another package is refused.

Measured after the change: clean tree 6 pass / 0 fail, and the same deleted-link
fixture now gives 2 fail. gistory publishes as `gistory-sync` while the docs title is `gistory`, so its footer must carry the literal; the resolver accepts that and would catch a templated link that resolved to the wrong name.

### 2026-11-14 - the npm package link joins every surface (parity pass)

The package is `gistory-sync`; the docs never linked it. The docs footer now carries the npm link (the docs nav checker forbids external URLs by design, so the footer is the lawful home). A new `test/npm-parity.test.cjs` proves the footer links the published `package.json` name (`gistory-sync`), so a rename or a dropped surface reds instead of shipping a package nobody can find. No version bump.


### 2026-11-13 - the release posts join the sitemap (noindex removed + trailing-slash permalinks)

Two changes, one end: the announcement trail is part of the SEO surface, not a private copy source.

- **The noindex is gone.** `docs/_layouts/default.html` carried an unconditional `{% if page.permalink contains '/discussions/' %}<meta name="robots" content="noindex, nofollow">` - every release post was excluded from sitemap/feed/search by design, because freestruct honors a noindex meta. That design is retired: the posts are indexable destinations now, and the layout injects no robots meta. The comment records why.
- **The permalinks take the trailing slash.** Every post carried a dotted, slashless permalink (`permalink: /discussions/announcing-v1.0.0`); Jekyll reads the `.0` as a file extension and emits the page EXTENSIONLESS on disk - a URL shape that leans on the host's directory-index behavior and 301s to the slash form. All four posts now carry the slash (`/discussions/announcing-v1.0.0/`), which emits `<slug>/index.html`; the index's stale "staged for the tag" markers on 1.1.0 and 1.1.1 (both on npm) are corrected.

**A note on the first draft of this entry.** It claimed the slashless posts were "invisible to the entire post-build layer - no sitemap `<loc>`, no og/canonical". Half wrong: freestruct found the posts fine - the live posts carried `og:url` + `rel=canonical` - and only the sitemap listing was affected, which was the noindex, not the permalink. Both are fixed together now.

Tests: `test/check-docs-post-permalinks.test.cjs` (every post permalink ends with `/`; the index lists exactly the post files) and `test/check-docs-discussions-indexable.test.cjs` (no layout noindexes the discussions path; no post sets `noindex`). Both bite.

### 2026-11-13 - the public nav grows a phone burger (the family nav canon)

The public pages (the lander plus why/what/about/terms/privacy) each hand-rolled the same six-link header, and on a 390px phone that row overflowed the header. The nav is now one shared `SiteNav` component the six pages render, with the family's mobile shape: the link row collapses behind a burger at `max-width: 640px`, and the burger opens a right-side drawer over a dimming overlay — Escape and the overlay both dismiss it, and the closed drawer's links stay out of the tab order (`visibility`). The component is SSR-safe (no router, no `window` at render time; the drawer is closed on first render, so the prerendered HTML never ships an open menu), and the links are plain `<a href>` because each public page is its own prerendered document. Mirrors coreforge's site-nav canon. New `tests/ui/mobile-nav.mjs` (23 checks) guards the burger, the drawer, both dismiss paths, the prerendered link landing, and the 390px no-overflow law.

### 2026-11-13 - the /web family matrix (React 19 + Vite 8, prestruct ^1.5.0)

The app moves onto the matrix prestruct 1.5.0 published: `vite` `^6.0.5 -> ^8.3.7`, `@vitejs/plugin-react` `^4.3.4 -> ^6.3.0`, `prestruct` `^1.3.0 -> ^1.5.0`, `react`/`react-dom` `^19.0.0 -> ^19.3.1`, `react-router-dom` `^7.18.4 -> ^7.18.5`. (This tree is a root-level Vite app, not a `/web` subdir; the router `ssr.noExternal` guard on vite 8 is unchanged.) The site bakes 6/6 pages with a clean audit on the new matrix; typecheck + lint + tests stay green.

- **vite 8 is rolldown-based and unbundles esbuild.** Three build scripts import `esbuild` directly (`scripts/build-sw.mjs`, `scripts/build-crashtest.mjs`, `scripts/build-lib.mjs`); they had been riding vite's transitive tree, so `esbuild ^0.28.2` is now a declared devDependency.

No version bump; the app's own build lane, not the shipped surface.

## [1.1.1] - 2026-11-12

### 2026-11-12 - the Dependabot flow lands (railyard#31)

`.github/dependabot.yml` now carries the family flow: a weekly (Monday) pass, grouped minor/patch updates in one pull request, majors alone, and the `github-actions` ecosystem so the SHA-pinned refs move without a hand-edit. npm directories `/`. The config header names the family caveat - a tool whose output is committed as canon can have a "minor" release that changes the canon (the eyestruct 1.1.0 overlay case), so a bump arrives as a pull request that runs CI. The shape is proved and guarded on the parent (`dhaupin/creadev` PR #38; `dhaupin/railyard#31`). No version bump.

### 2026-11-10 - light mode by default (web + docs)

Owner directive: the family defaults to light. The product sites and docs sites shipped dark-first (a persisted `light` was the opt-in); now light is the first paint and a persisted `dark` theme is the opt-in. Shape: `<html>` pins `data-theme="light"`, the pre-paint bootstrap applies only a persisted `dark`, and the `theme-color` meta flips to the light paper. The CSS token blocks are untouched (the light block is already the second half of one set), so no palette, toggle handler, or gate changed.

- `docs/_layouts/default.html` - the pre-paint bootstrap drops the OS-preference fallback for a `light` default (a persisted `dark` still wins).
- `src/index.css` - the 404 page drops its `prefers-color-scheme: dark` override, so a JS-less 404 is light unless the app's persisted dark is applied.
- No change to the app: `src/index.css` was already light-first (`:root` light, `body.dark`).
- Receipts: `npm test` 60/60; `npm run lint:docs` PASS.


### 2026-11-03 - breadcrumbs on (engine + this site)

Google Search Console showed the family's properties under a breadcrumbs enhancement with 0 results. Recon split the fleet: the docs sites run freestruct (auto BreadcrumbList since 1.1.0); the product sites run prestruct, whose `buildJsonLd()` is site-wide by contract and could never emit a per-route trail. prestruct gained engine-level `breadcrumb: true` (injectMeta owns the route path), and this repo turned the discovery surface on in its configs.

- `docs/freestruct.config.yml` - `breadcrumb: true` (freestruct carries auto BreadcrumbList since 1.1.0).
- `ssr.config.js` - `breadcrumb: true` (active once the prestruct engine feature ships).
- Receipts: docs config validates against the pinned engine; docs sync:check PASS where generated.
- No version bump; a discovery-surface opt-in.


### Changed

- **Family devDependency pins advance to the current cuts.** `crashtest` `^1.1.0 -> ^1.3.0`, `eyestruct` `1.0.0 -> 1.1.0`, `freestruct` `^1.2.0 -> ^1.3.0`, `packstruct` `1.0.0 -> 1.1.0`, and `prestruct` `^1.2.0 -> ^1.3.0`. The committed `labs/crashledger.json` + `labs/run-meta.json` were regenerated under crashtest 1.3.0: the verdict set gains three REFUSED rows and nothing regresses (0 new, 0 regressed, 0 verdict changes).
- **The crashtest CI action is pinned, and its version input is now set.** `crashtest.yml` moves off the v1.0.0 action ref to the v1.3.0 commit (`8738287`) and now passes `version: '1.3.0'` - without it the action installed `crashtest` latest, a float, so the gate could drift under a passing run.
- **The docs-lane caller SHA moves to freestruct v1.3.0 (`7dfb172`)** with `freestruct-version` `1.2.0 -> 1.3.0`; the living `docs/ci.md` + `docs/playbooks/index.md` freestruct references move with it.
- **The family prestruct floor moves to `^1.3.0`.** `scripts/check-prestruct-pins.cjs` refuses any declaration below 1.3.0 (the SSRF-guard security round), and the guard's own battery gains the inverse case - the old `^1.2.0` floor now fails.

### Fixed
- **The `.gitignore` docs block carries the in-tree Jekyll + pagefind products (2026-11-10 sweep, coreforge#48).** Propagated from the coreforge adopter sweep (dhaupin/coreforge#52): a local `bundle exec jekyll build` + pagefind run drops its products beside the source, and the belt-and-suspenders block named only some of them. It now carries `docs/.jekyll-cache/`, `docs/.jekyll-metadata`, `docs/pagefind/`, and `docs/pagefind*`, so a local build leaves no untracked noise. No version bump.

- **Two legacy `labs/.eyes` ledger rows point at the artifact, not the slot directory.** `row-0005` and `row-0006` named `home/desktop-1280-dark` and `settings/desktop-1280-dark` - slot DIRECTORIES, the pre-`adopt <route>/current.png` form. eyestruct 1.1.0's gate reads the ledger with lstat truth, so a row pointing at a non-file is `DANGLING_ROW` (the class eyestruct#17 fixed on the write side), and the pin advance turned that latent defect into a red `eyes-mem` leg on a clean tree. Both rows now name `<slot>/current.png`, the shape their sibling rows already use; the gate reports `2 visual artifact(s) all explained by 12 ledger row(s)`.
- **The `sync-smoke` legacy first-byte check no longer flakes.** `tests/sync-smoke.ts` asserted that a legacy blob's first byte is never the tag byte by reading the first byte of the *ciphertext* - but AES-GCM output is indistinguishable from random, so it landed on `0x01`/`0x02` about 0.8% of runs and reddened `CI/verify` on a clean tree (two consecutive failures on the pin-advance PR, ~0.006% if truly random). The tag byte (`TAG_RAW 0x01` / `TAG_DEFLATE 0x02`) rides at the front of the *plaintext*, and legacy plaintext is JSON starting with `{` (`0x7b`), so the invariant holds by construction. The check now reads the plaintext fixture it already builds - deterministic, same intent, and it still bites if the engine's legacy framing ever collides.

## [1.1.0] - 2026-11-06

The hardening round since v1.0.0. The hash router - the app's entry point - no longer crashes on a malformed shared link, and the docs lane folded into the family's one reusable workflow. Every fix is battery-pinned.

### Fixed

- **The hash router no longer crashes on a malformed URL.** `parseRoute` decoded each query value with a bare `decodeURIComponent`, which throws `URIError` on a bad percent-escape - so a shared link like `#/project?id=100%` threw at app init and on every `hashchange`, uncaught, into a white screen. Decoding now goes through a `safeDecode` that falls back to the raw text (the same guard the serve/probe layers already carry), so a pasted URL degrades to a literal value instead of a crash. `test/router.test.cjs` pins it against the real source (transpiled with the repo's own TypeScript) and bites both ways.

### The docs-lane consolidation (2026-11-04)

The family built docs from four topologies; the two reusable lanes had drifted (ruby 3.2 vs 3.4, pagefind `latest` scrape vs npm pin). The docs lane is now ONE canonical reusable workflow in `dhaupin/freestruct`, and this repo is a thin caller of it.

- `.github/workflows/docs.yml` calls `dhaupin/freestruct/.github/workflows/docs-lane.yml@22bb7e9b2634d6cdd966963d9e25c7f892577276`, keeping only the trigger, permissions, concurrency, and this repo pins.
- ruby 3.4; the docs truth gates (`scripts/check-docs.mjs`) stay in `ci.yml` (via `bun run lint`), since a caller cannot carry extra steps.
- No version bump; a workflow consolidation, not a released surface.

### Security

- **Pins, never floats (packstruct#69).** Every GitHub Action `uses:` in `.github/workflows/` names a 40-hex commit SHA (tag kept in the trailing comment), never a floating `@v4`/`@v1`. A new guard, `scripts/check-action-pins.cjs`, refuses any floating ref, a branch, or a `docker://` image; it runs as `npm run lint:pins` inside the `prepublishOnly` gate and CI, and its own battery (`test/check-action-pins.test.cjs`) proves it bites both ways.

### Fixed

- **The release ladder's `verify` job no longer races `release`.** `verify` now declares `needs: [publish, release]`, so it waits for the GH release object and its attached tarball before judging them. A bare `needs: publish` ran `verify` CONCURRENTLY with `release`: on a fresh cut the registry read replicas had not settled and the asset was not yet attached, so a publish that in fact succeeded failed red and needed a manual re-run (the packstruct 1.1.0 first cut). `verify` still stands alone in verify-only mode (`publish` and `release` both skipped). The propagation poll budgets also widened: the release-attach poll 120s -> 300s, and the registry poll in `scripts/verify-release.cjs` 120s -> 360s. `test/release-verify.test.cjs` pins the dependency so a regression fails by name.

## [1.0.0] - 2026-11-03

### Security

- **Wake-target subscribe now enforces a push-service egress allow-list (SSRF, dhaupin/gistory#55).** At the time, `POST /sync/subscribe` required no write secret (it now does; see Unreleased), and it validated `endpoint` only as "an https URL" — so a caller could point the relay's wake fan-out at any host, and the relay would later `fetch` it with a VAPID-signed POST. `endpoint` must now be an https URL on an allowed push-service host (`isAllowedPushEndpoint`: `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.push.apple.com`, `*.notify.windows.com`), refused at subscribe time and re-checked in `wakeOne` before every fetch — so a row written before the rule (or by a bug) is pruned, never dialed. The refusal is a distinct `[wake] blocked (egress allow-list)` tail line. New crashtest probe `sync-relay-shapes/subscribe-egress-allowlist` pins it (REFUSED), and `sync:smoke` §10/§11 cover both the subscribe-time refusal and the fan-out re-check.

- **Device membership is now gated on the chain write secret.** The chain id is public by design (it is the PBKDF2 salt and rides the pairing token), so keying the device roster on it alone let anyone who knew a chain id inject device rows, rename any member, and read the member list. `handshake` now registers a device row — and returns the roster — only when the request presents the chain's correct write secret, and `/sync/status` reveals the roster only to a registered member. A secretless (or wrong-secret) handshake still answers `200` with head/version/writeAuth, so a read-only device keeps reading; it just neither joins the roster nor sees it. This retires three crashtest accepted risks — `phantom-device-rows`, `member-rename-nuisance`, and `status-nonmember-read` now read REFUSED (ledger: 56 REFUSED / 6 BOUNDED → 59 REFUSED / 3 BOUNDED, 0 EXPLOITED).

### Fixed

- **The expected-set probe no longer parses `npm pack --dry-run --json`.** The phone's npm answers that probe with empty stdout even under `--loglevel=error`, so the ladder's `JSON.parse` failed and read as a capability failure on a clean tree (the `always-auth` warning was a red herring on stderr). The ladder now derives the expected set from a REAL `npm pack` of the checkout, listed by the same `tarList` the served tarball already goes through - the code path the forbidden scan proved works on the phone.

- **The staged publish `.npmrc` no longer writes the deprecated `always-auth` line.** npm >=9 warns `Unknown project config "always-auth"` on it, and that warning reaches the child processes the `prepublishOnly` gate spawns. The staged file is now exactly one line (the `${NPM_TOKEN}` expansion).

### Added

- **An offline test for the vendored phone publish lane (`scripts/ship-from-download.cjs`).** The lane itself was already committed byte-identical from the family copy source; it had no test here. This adds `test/ship-from-download.test.cjs` (temp dirs + an injected runner, no network) and runs it in CI, proving the lane assembles + refuses correctly and that the publish token never lands in a staged file, in argv, or in the log. The wrong-folder-zip case (`NOT_A_PACKAGE_TREE`, the Android `<repo>-main/<repo>-main` extraction shape) is one of the named refusals it covers.

### Changed

- **Changelog + release-notes standardized to the family shape.** `CHANGELOG.md` is now Keep-a-Changelog end to end (a `## [Unreleased]` block over `## [version] - date` sections) and `scripts/release-notes.cjs` is the family's single superset extractor: it reads the KAC heading, still reads the older bare (`## 1.2.0`) and v-prefixed (`## v1.2.0`) forms, closes the version token so `## [1.2.0]` never matches a `## [1.2.0-rc.1]`, and refuses a version with no section by name. One extractor across the family means one release-body shape everywhere.

### Fixed

- **The release ladder no longer races registry propagation, nor false-flags a branch-name `target_commitish`** - both surfaced by the crashtest 1.2.0 live cut. `scripts/verify-release.cjs` polls `dist-tags.latest` **and** the version entry through npm's post-publish propagation window instead of reading once (the first read saw the old `latest`), and the `release` job retries `npm pack <pkg>@<ver>` the same way (it read `ETARGET: no matching version` seconds after publish). The release check now accepts GitHub's `target_commitish` default-branch name and treats only a 40-hex SHA as a commit claim (a branch name is not drift; the tag is the identity). Two pins in the release-verify leg hold both fixes.

### Changed

- The publish lane adopts the family release ladder (eyestruct@4e2b552): one `publish.yml` with three jobs — `publish` (0.x refused, tag==version gate, `npm publish --provenance`) → `release` (the GH release body extracted from the changelog via `scripts/release-notes.cjs`, refused if empty) → `verify` (`scripts/verify-release.cjs` re-asserts the served tarball's sha512 against the registry integrity, provenance presence, the full pack ladder, and the release object's target commit). The separate `release.yml` folds into the ladder's `release` job. The `release` job also attaches the served tarball to the GitHub release (`npm pack gistory-sync@<version>`), and `verify` asserts the asset's sha512 equals the registry integrity - the GH release and the npm artifact are the same bytes. The pack ladder also runs offline every push (`test/release-verify.test.cjs`, wired into `prepublishOnly` as `release:verify`).
- gistory is no longer the family's factory (forge-role decouple). The staging mounts (`monoforge-staging/`, `poststruct-staging/`) and the family registry (`mounts/`, incl. the snapshot tars) are removed — poststruct and monoforge graduated to their own repos and are the source of truth, each with its own CI. The forge-role workflows retire (`monoforge-ferry`, `staging-tars`, `mount-stone-mirror`, `mono-web-emit`, `mono-rig-emit`, `doctor-fix-emit`, `identity-emit`) along with the dead tar scripts and the family-stone cutter. `ci.yml` drops the `staging-hosts` job and the `poststruct-staging` install step; `framework-gate.mjs` drops the poststruct TEXT/TEXT-REF legs; `stone-ferry.yml` now re-cuts gistory's own stone only. Every gistory self-CI lane (the verify job, docs, crashtest, migrate, the eyestruct EYES-ART/EYES-MEM legs, `birth-gate.mjs`) stays. The factory role moves to railyard; the other forge machinery is left in place for now.

### Fixed

- The docs lane goes green again: `docs.yml`'s `build` job had failed on every push since 2026-10-27 because the ferry pinned `freestruct@1.1.0`, whose `--strict` internal-link checker resolved a root-absolute nav href (`/gistory/why`) against the output root instead of stripping the configured `basePath`, so every nav link on the baseurl'd docs site read as broken and `--strict` exited 1. freestruct 1.2.0 lands the fix (the checker now strips the exact configured `basePath` before resolving; freestruct#32). The pin rides to `^1.2.0` and the `docs/ci.md` ferry claim tracks it.

### Added

- The staging integration branch is now a permanent CI surface (gistory#30): `ci.yml` runs on push to `staging` as well as `main`, `docs.yml` watches both but its deploy job is gated to `main` (`if: github.ref == 'refs/heads/main'`) so a green build on staging never publishes the live docs site, and a new `staging-ff-sync.yml` fast-forwards `staging` to `main` after every promotion (non-destructive refspec; a divergence fails the job instead of rewriting history). The remaining write-side workflows (`migrate.yml`, `stone-ferry.yml`, `mono-web-emit.yml`, `staging-tars.yml`, `monoforge-ferry.yml`, `mount-stone-mirror.yml`, `tasks-insert.yml`) keep their `main`-only triggers deliberately: widening them would let a staging-era commit reach D1 or a live surface before promotion, which is the trap the issue named.
- **The lint lane goes green (gistory#30).** The vendored family scripts (`scripts/unwrap-prose.cjs`, `scripts/ship-from-download.cjs`) are copied byte-as-is from the eyestruct copy source, but the flat ESLint config was still grading them as this repo's TS/React code - 9 errors (CJS `require`, the sanitizer's deliberate control-character regexes, dead buffer vars) had left `staging`'s CI red on the Lint step, which undercuts the point of a permanent CI surface. They are ignored now (the copy contract needs the bytes identical, so editing them is not an option); the lane reports 0 errors, 5 advisory warnings.

- The supporting trio lands on both surfaces: the landing site gains `/why` (the problem: good prompts are written once and lost), `/what` (what Gistory is, as its parts: library, templates, organization, sync), and `/about` (who builds it, the struct family, the license) - wired through `ssr.config.js` + `src/AppLayout.tsx`, linked from the lander nav. The docs tree gains `docs/why.md`, `docs/what.md`, and `docs/about.md`, reachable from a new docs nav "About" section.

### Changed

- **The rig rides prestruct `^1.2.0`** (was `^1.1.0`), taking the react-router 7 prerender seam fix (prestruct#68). The root app pins react-router-dom 7 (`^7.18.4`, real ESM) and sets `ssr.noExternal: ['react-router-dom', 'react-router']` - exactly the shape that hit the two-instance seam (the engine's `StaticRouter` and the app's router loading as separate module instances, each with its own React contexts). 1.2.0 loads `StaticRouter` through the app's own Vite SSR registry, so the two now share one instance; `ssr.noExternal` is kept (still required to keep the app's `react-router-dom` in Vite's SSR module graph). The root app runs React 19, and 1.2.0 deliberately bounds its react peer to `>=18 <19` (prestruct#58 ask 1; the react-19 lane is prestruct 1.3.0), so a targeted `overrides` entry (`prestruct.react: "$react"`) lets the proven-good React 19 tree satisfy the peer while the ceiling stays honest. The lock is edited in place (fetch-don't-transport; the registry-derived form churns 400+ unrelated optional/peer lines under a newer npm). Build re-verified end to end with the prerender cache cleared: `Done. 6/6 pages rendered`, audit 0 failures.

- `Message` edits carry their own timestamp: merge compares `updatedAt ?? createdAt` for both the tombstone check and the win check, so a content edit wins by recency regardless of which device made it. Older payloads without the optional field stay mergeable unchanged (the fallback keeps them on the shared base).

## [0.9.0] - 2026-10-22

The engine's first npm release, published from the gistory monorepo ([dhaupin/gistory](https://github.com/dhaupin/gistory)) where the app, relay, and red-team suite share one verify battery with it.

### Added

- **E2EE sync engine** — `SyncAgent`: PBKDF2 (`passphrase + chainId`) → AES-GCM-256 key derivation, full-state encrypted push/pull against a blind relay, `GS1-…` pairing tokens (chain id + write secret), and the storage seam (IndexedDB, localStorage fallback) that runs in Node ≥ 18, web workers, and the browser.
- **Pure merge rules** — `mergePayload` & friends: timestamped last-write-wins with a deterministic deviceId tie-breaker, tombstones so deletes sync and never resurrect, per-key merges for settings, variables, and synced view-state (drag order + collapse).
- **QoS scheduling** — `SyncQos`: debounced pushes, mid-push coalescing into one follow-up, exponential backoff with jitter honoring the server's `Retry-After`, terminal-failure awareness so refused pushes idle instead of looping.
- **Shared models & helpers** — threads/projects/messages, deleted registries, variable pools with dead-scope sweeping, view-state maths (`pruneView`, `rankBetween`, `moveWithinSubset`), and sync error shaping.
- **TypeScript declarations** — one self-contained ESM bundle (`dist/lib/index.mjs`) plus declaration output in the same tarball.

### Security

- Write auth on every chain: the write secret is minted by the creating device, travels in the pairing token, and is stored server-side only as a SHA-256 hash — the relay never holds anything derived from the passphrase.
- The relay is blind by design: it sequences and stores ciphertext it cannot decrypt; unsecured-chain takeover paths are closed at creation time.

### Notes

- The React app and the relay ship from the monorepo, not from this package.
- Self-hosting the relay, pairing flows, and maintenance runbooks live in [DEPLOY.md](https://github.com/dhaupin/gistory/blob/main/DEPLOY.md); user documentation at [docs.creadev.org/gistory](https://docs.creadev.org/gistory).
- Releases run on version tags via npm and PyPI Trusted Publishing (OIDC) — see the repo's `AGENTS.md` for the release runbook.

[0.9.0]: https://github.com/dhaupin/gistory/releases/tag/v0.9.0
[1.3.0]: https://github.com/dhaupin/gistory/releases/tag/v1.3.0
