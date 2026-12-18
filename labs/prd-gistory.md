# PRD: gistory (the prompt keeper, and the prototype factory)

**Status:** v0.4 - current (2026-12-14) · Owner: dhaupin **Role:** the privacy-first prompt keeper app. gistory's **prototype-factory role retired 2026-11-02**: it proved the staging-tree plus ferry pattern, all three mounts graduated to their own repos, and **railyard** carries the factory from here (govstruct case study 16.6). **Package:** the app is `gistory.creadev.org` (private, not an npm package); the reusable engine ships as **`gistory-sync` @ 1.1.1** (node >=18), published on npm. **Core law:** the relay stays blind. No plaintext ever leaves a device. The prompt library has no email/profile account; one-time secrets may use a passkey identity (public key + account id only). **Family:** the five arms are **govstruct** (govern), **packstruct** (spec), **crashtest** (attack), **eyestruct** (watch), **poststruct** (audit). The forges are **monoforge** (the repo stamp) and **coreforge** (the site rig); **railyard** is the composer. gistory is a **product** governed by the suite; it was also the **prototype factory** (govstruct PRD 3.1) - it held the staging trees and ferried proven blocks to standalone repos, proving the pattern that **railyard** (the real factory) took over 2026-11-02. The interop law: no host imports a sibling to check a sibling; it invokes the sibling's public CLI.

---

## 1. One-line pitch

**Your prompts, on every device you own, in ciphertext the server cannot read, backed up by an offline-capable design that never assumes the network is there.** Gistory stores threads (a prompt conversation: a sequence of short reusable text messages) organized into projects, with metadata tuned for prompt reuse, and keeps all of it end-to-end encrypted while syncing across a user's devices with no email account, no server trust, and no plaintext ever leaving a device.

## 2. The two faces of this repo

gistory carries a product and its reusable engine.

| face | what it is | where |
|---|---|---|
| **product** | the prompt keeper app: React 19 + Vite 8 client, Cloudflare Pages Functions relay, D1 store | `src/`, `functions/`, `schema.sql`, `migrations/` |
| **engine** | the reusable sync library shipped to npm as `gistory-sync` | `src/sync/*` built by `build:lib` |

The **prototype-factory** face retired 2026-11-02 (govstruct PRD 3.1, case study 16.6): gistory built and proved the staging-tree + ferry pattern, all three mounts (eyestruct, poststruct, monoforge) graduated to their own repos, and **railyard** carries the factory from here. The mount registry, the ferry scripts, and the staging trees are gone from this repo.

## 3. Who it is for

- A person who runs prompt workflows (coding, writing, legal/medical/domain research) and reuses prompts over months.
- They want it **not on someone else's cloud**: no login, no plaintext backup.
- They use several devices (the target fleet: Android Chrome/Brave phones plus desktops) and expect edits to appear everywhere - including from a closed phone via background sync.

## 4. Product principles

1. **The relay is blind.** The server stores only ciphertext. It never receives, derives, or stores anything derived from the passphrase. Today: AES-GCM blobs, chain ids, device rows, sequence numbers, rate-limit buckets. Tomorrow: the same. Any feature that would require the server to understand user content is out of scope by definition.
2. **No email/profile account for the library.** Identity is a passphrase plus a chain; pairing is a QR or token. The optional one-time-secret desk can enroll a passkey, which is a public-key credential plus an account id, not an email account. Losing the passphrase loses the library (documented, deliberate).
3. **Offline-first.** Every device holds the full library locally (IndexedDB-backed), merges what it can pull, and converges by watermark. Nothing in the correctness story requires the relay or the network.
4. **Open source, single deployment.** Static React app plus Pages Functions plus D1 in one Cloudflare Pages project; no separate worker, no third-party sync service.
5. **Deletions are permanent and visible.** Tombstones, a synced trash log, and no restore path.

## 5. Feature inventory (what ships today)

| area | feature | where |
|---|---|---|
| Content | Threads to messages; edit/delete; per-thread draft autosave | `ThreadView.tsx`, `store.ts` |
| Content | Projects as folders; a thread can live in several projects | `ProjectsBoard.tsx`, `ProjectDetail.tsx` |
| Content | Thread statuses `draft / active / archived`; archived hidden from search, live in their own section | `models.ts`, `HomeBoard.tsx` |
| Reuse | One-tap copy per message | `ThreadView.tsx` |
| Organization | Pin threads/messages/projects (pinned float above) | `ui/sort.ts` |
| Organization | Drag reorder everywhere with fractional ranks | `ui/sortable.tsx`, `sync/view-state.ts` |
| Organization | Collapse threads/messages/groups; section collapse | `sync/view-state.ts` |
| Finding | Search plus sort controls shared across boards | `ui/sort.ts` |
| Navigation | `Cmd/Ctrl+K` command palette | `CommandPalette.tsx` |
| Navigation | Burger menu plus hash router | `BurgerMenu.tsx`, `lib/router.ts` |
| Metadata | Tags, category, rating, usageCount, modelHints, language, tokenEstimate, notes, domain, prompt lineage | `models.ts` |
| Safety | Trash = synced record of every tombstone, 90-day filter that explains when it hides every entry, **record not restore** | `TrashPage.tsx` |
| Backups | Export all / one thread / one project (JSON); export is single-flight; import merges by id, never duplicates, never resurrects a tombstone, and names unreadable, malformed, or unknown files | `lib/store.ts` |
| Onboarding | Import adapters for ChatGPT and Claude exports | `lib/import-adapters.ts` |
| Chrome | Dark/light theme, IANA time zone picker, relative-time rendering | `Settings.tsx`, `ui/relative-time.ts` |
| Sync | Full E2EE multi-device sync (section 6) | `src/sync/*`, `functions/sync/*` |
| Sync | Device list with friendly names plus last-seen, rename own device | `Settings > Devices` |
| Sync | Background wake via Web Push (silent by default); optional notification | `labs/prd-sync.md`, `sw/sw.ts` |
| Public | Lander page, Security/audits/status page, Privacy page, Terms page, About page, footer, docs security hub | `Lander.tsx`, `SecurityPage.tsx`, `PrivacyPage.tsx`, `TermsPage.tsx`, `AboutPage.tsx`, `docs/security.md` |
| Secrets | One-time text/image handoff, password, expiry, revoke, receipts, passkey desk, synced creator registry, CLI | `src/components/SecretsPage.tsx`, `SharePage.tsx`, `src/lib/secrets*.ts`, `bin/gistory-sync.mjs` |

### 5.1 Explicitly NOT in the product

- **Accounts / login / email / OAuth.** Nothing knows who you are.
- **Server-side plaintext** - search, analytics, scraping prompts. Everything searchable happens locally on decrypted data.
- **PWA install / manifest.** Ruled out by the owner (2026-10-22); Web Push works without it on the target fleet.
- **A delete-or-restore endpoint on the relay.** Real chains are never deleted server-side; the server cannot tell "on holiday" from "abandoned".
- **Anything that makes the server smarter than a blind, budgeted store.**
- No mobile app; the product is the same responsive web app everywhere.

## 6. The sync system (the product's spine)

Full mechanics live in `AGENTS.md` (Sync Architecture) and `labs/prd-sync.md`; the contract level:

- **Chains, not accounts.** One passphrase plus one chain id yields one E2EE chain. Key derivation: `passphrase + chainId -> PBKDF2(100k, SHA-256) -> AES-GCM 256`. The passphrase never leaves the device; the server sees only ciphertext.
- **Write auth.** A 32-byte random write secret per chain, minted at creation and carried in the pairing token; the server stores only SHA-256(secret) and compares constant-time. Every chain is secured at creation (no legacy hole; `claim` is retired, answers 404). Pairing tokens are `GS1-<chainId>.<writeSecret>`.
- **Protocol.** Full-state push (coalesced about 1.5 s after the last edit via `SyncQos`), server-assigned per-chain `seq`, pull filtered to other devices, merge, push merged state. Watermarks persist per chain and only advance on successfully consumed blobs; a failing decrypt pins the watermark before the bad blob so it retries instead of vanishing.
- **Merge.** Pure and unit-tested (`src/sync/merge.ts`): LWW on `updatedAt ?? createdAt`, deterministic tie-break on the record's canonical-JSON SHA-256 (memstruct §4.2), tombstones for deletes, per-key LWW for view/settings. The sender device id is not part of the tie-break.
- **Background sync (Web Push, opt-in per device).** After a push the relay sends a silent, VAPID-signed, RFC 8291-encrypted wake to the chain's other subscribed devices. The service worker shares the page's crypto/merge/ IndexedDB code; an open app page is nudged and the pull-merge handoff is redirected there (one writer per store, per moment). Correctness never depends on the ping.
- **Guards (server-side backstop).** Fixed-window D1 throttles per scope, an in-isolate circuit breaker, and a cheap WAF (structure, `__proto__` keys, field caps, payload caps enforced twice). Refused requests never advance their counter. Client QoS honors `Retry-After` and never drops a failed push.
- **Self-service storage hygiene.** `rate_limits` self-prunes, blobs keep the newest about 5 full-state snapshots per chain, test debris is swept whole, and stale devices are dropped. Real chains are never touched.

## 7. Data model (client-owned, server-ciphertext)

Defined in `src/lib/models.ts`. All authoring timestamps live on the client; ids are client-generated. The merge compares `updatedAt ?? createdAt` - a field that forgets to bump `updatedAt` on edit silently loses merges.

Three satellite stores ride inside the same sync payload: `SyncData.view` (arrangement: per-item fractional `rank` and `collapsed`, keyed namespaced by the owning surface), `SyncData.settings` (user prefs, merged by LWW), and the tombstone registry (`id -> deletedAt` per kind). Deletion is a newer fact, not the item's absence; a newer edit resurrects, an older edit does not.

## 8. Security and privacy model

**Protected:** the content of every prompt/message/project (ciphertext end-to-end), and the passphrase (never transmitted, never derivable from anything stored server-side).

**Deliberately visible** (by design, no content): chain ids, device names and ids, timestamped opaque blobs, per-device activity cadence, that a chain exists at all. Anyone holding a pairing code can read a chain's ciphertext (useless without the passphrase) and write to it with the secret in the token - treat tokens like passwords.

**Membership is the write secret.** The chain id is public, so the device roster is gated on the write secret: `handshake` registers a device and returns the member list only when the presented secret matches, and `/sync/status` reveals the roster only to a caller presenting the write secret (a registered device id alone is not proof). Knowing a chain id is not enough to inject a device row, rename a member, or harvest names; a secretless handshake is a read-only join (200, no row, no roster).

**The one guaranteed loss:** a forgotten passphrase means the data is gone. There is no recovery, no reset, no server-side escrow. This is marketed as a feature and documented in the README.

**Public proof surface.** `/security/` states the stored-versus-never-stored shape, the relay properties, the audit commands, and the limits of the claim. Its live card calls the unauthenticated `/api/health` probe (one `sqlite_master` schema check, configuration presence only); a fork serves its own probe, so the card follows the deployment. `SECURITY.md` and `/.well-known/security.txt` carry the private-report path, and the terms/privacy pages link the same boundary. The same page is the fork self-host checklist, not a badge wall. No third-party audit is claimed.

## 9. Architecture map

```
Frontend (React 19 + Vite 8, hash router, hand-rolled CSS themes)
  src/App.tsx            app state, sync lifecycle, merge wiring
  src/components/*       boards, thread view, settings, trash, palette, public pages
  src/lib/store.ts       loaders/savers (IndexedDB authoritative + localStorage shadow), export/import, drafts
  src/lib/models.ts      Thread/Message/Project/PromptMetadata
  src/ui/*               sortable, sort options, relative time, view-state API
  src/sync/*             agent (crypto+sync), merge, qos, errors, bg-sync, view-state, idb
  src/sw/sw.ts           service worker SOURCE -> dist/sw.js (esbuild)
Relay (Cloudflare Pages Functions -> D1)
  functions/sync/{handshake,push,pull,status,subscribe,attach}.ts  the sync routes
  functions/api/health.ts                                  public trust probe
  functions/api/secrets/*                                  one-time-secret routes
  functions/api/passkey/*                                  WebAuthn routes
  functions/_shared/{sync,guards,push-fanout,secrets,passkeys}.ts  shared plumbing
  schema.sql (fresh build) + migrations/ (append-only history)
Ops
  scripts/db-migrate.mjs, db-maintain.mjs, ui-audit.mjs, vapid-keygen.mjs
  .github/workflows/  CI, crashtest, docs, migrate, maintenance, publish, and the ops lanes
```

Nothing else runs the product. Pages Functions are same-origin beside `dist/` (`VITE_SYNC_URL` exists only for running the bare Vite dev server against a deployed relay).

## 10. The factory role (retired 2026-11-02)

gistory was the family's **prototype factory**: it proved the staging-tree plus ferry pattern (the `mounts/` registry mirroring vant's `/models` rigging, the deterministic snapshot tars, the sha-gated ferries). That role retired 2026-11-02 - all three mounts graduated to their own repos and each owns its tree and CI now, and **railyard** carries the factory (govstruct 16.6). The registry, the ferry scripts (`make-staging-tars.sh`, `verify-staging-tars.sh`), and the staging trees are gone from this repo; `labs/tar-move-plan.md` stays as the historical move-day record.

## 11. Verification (what every change trips through)

| command | what it proves |
|---|---|
| `bun run typecheck` | 3 passes: app, strict Functions, strict tests |
| `bun run sync:smoke` | real crypto plus real merge plus real sync route handlers on in-memory SQLite |
| `bun run secrets:smoke` / `passkey:smoke` | one-time-secret create/reveal/password/claim/expiry/quota paths; synthetic WebAuthn registration/assertion |
| `bun run db:migrate:check` | full migration history builds and verifies on a fresh DB |
| `bun run lint` | ESLint plus language plus docs plus version-truth gates |
| `bun run build` | tsc, vite, brand inject, prerender, sw.js bundle (order matters) |
| `bun run ui:audit` / `test:ui` | headless Chromium: every route x 2 themes x 3 viewports (desktop, tablet, phone), plus interaction flows |
| `bun run crashtest:run` | the in-repo crashtest packs against the real relay handlers in-process |

CI runs birth/transport, typecheck, lint, the pin and ship-lane batteries, sync/secrets/passkey smoke, the secrets CLI, both DB self-checks, crashtest, pack lint, the production prerender build, poststruct audit plus its config guard, and the framework gate. The browser suites are local-only by design. `migrate.yml` applies schema migration with a re-run verify gate plus environment protection; `maintenance.yml` runs the daily D1 prune.

## 12. Non-negotiables for contributors

1. **Any pinnable/editable model must bump `updatedAt`** on every mutation, or the merge silently reverts it on other devices.
2. **View-state keys are surface-namespaced.** Compare with `viewKeyItem(key)`, never the raw key.
3. **Every arrangeable surface needs a drag handle** (pointer plus keyboard); reordering under an active filter switches to full-order splicing.
4. **The push path must never sit behind an optional chain** - `SyncQos` is created on demand before any `syncNow()` can fire, or the first push after enabling sync is dropped.
5. **Edit `src/sw/sw.ts`, never its bundles**; the wake path shares the page's crypto/merge modules, and divergent copies corrupt chains.
6. **Storage passes through `src/sync/idb.ts`.** localStorage is a shadow; the SW reads neither.
7. **Migrations are append-only**; `schema.sql` only builds fresh databases.
8. **The relay stays blind.** Any new feature must not give the server a reason to parse, interpret, or derive anything from chain data.

## 13. Release truth and the family crossing

- **Two npm names, one product.** The app is private; the engine is `gistory-sync`. The published `gistory` npm package is an unrelated GitHub history tool - never ours.
- **Engine publish state:** `gistory-sync` @ 1.1.1 is published on npm, built from the monorepo (`build:lib`). The next cut is tag-driven through Trusted Publishing (`publish.yml`), with the `prepublishOnly` gate (typecheck + lint + pins + packs + `build:lib` + `npm test`) and the post-publish verify ladder.
- **Governed by the suite:** gistory's `packs/` runs under packstruct; its crashtest packs attack the real relay handlers in-process; poststruct audits the baked output; govstruct's manifest carries gistory as a governed product, and the prototype-factory role is **delegated to railyard** (govstruct 16.6: the real factory takes over).

## 14. Non-goals

- **No email/profile account for the prompt library, no server-side plaintext, no content intelligence.**
- **No delete-or-restore endpoint on the relay.**
- **No PWA install** on the target fleet.
- **No mobile app**; the web app is the product everywhere.
- **No third-party sync service**; the relay is ours and blind.

## 15. Glossary

- **Chain** - one user's sync universe: a chain id (also the PBKDF2 salt), its devices, and its encrypted blob history.
- **Device** - one browser instance; `deviceId` is used for authorship filtering, throttles, status validation, and wake targets. It is **not** a merge tie-break; that is the record's content hash, and it is not proof of membership.
- **Watermark** - the highest `seq` a device has fully consumed.
- **Tombstone** - an `id -> deletedAt` record that makes deletes permanent.
- **Write secret** - per-chain random write key (server stores its SHA-256).
- **Pairing token** - `GS1-<chainId>.<writeSecret>`; QR plus copyable.
- **Wake** - the silent Web Push ping the relay fans out after a push.
- **Snapshot** - one full-state blob; each chain keeps the newest about 5.
