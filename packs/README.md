# packs/ — crashtest scenario packs for this repo

## What this directory is

This is Gistory's home for [**Crashtest**](https://crashtest.creadev.org) scenario packs. Crashtest is adversarial QA for agent-built app code ("attack the code, not the people"): it drives a seeded, in-process attack suite against your **real handler functions** — plain functions or a framework app — and produces a hardening ledger your CI refuses to regress. No sockets, no staging deploy, no network: each attack hands a real WHATWG `Request` to a registered handler inside your own Node process, and every attack ends in one of three verdicts:

| Verdict | Meaning |
|---|---|
| 🛡 `REFUSED` | the defense held: denied, validated, or constrained |
| ⚡ `EXPLOITED` | a real weakness — CI fails when one appears for the first time |
| 🔒 `BOUNDED` | a known, **accepted** risk with a named owner and an explicit bound |

A pack is a bundle you author once and reuse: a `pack.json` manifest plus scenario modules whose attacks share the exact contract of crashtest's built-in seed libraries (`run(harness, ctx)` → one verdict record). This repo keeps one tracked visibility folder under `packs/`:

- `packs/public/` — tracked here, reusable across targets. Anything that names *this* product's vocabulary lives through `moduleCtx`, so another relay project can adopt a pack without editing it.
- `packs/local/` — gitignored when present, machine-private (instance lore: real chain ids, private scenarios). Not used here yet. Create one with `npx crashtest packs add <name>`; `--public` moves it to the public folder.

The committed `labs/crashledger.json` is what CI compares against: the gate fails on a *new* `EXPLOITED` verdict or a previously refused surface that regressed. That makes the ledger the project's memory that forgets nothing — a fix that slips out lands in CI as a red run, not in a doc.

## Run it (locally)

```bash
bun run crashtest:build   # bundles the relay handlers + agent crypto the config imports
npx crashtest run         # discovers packs/public/, fires the campaign, writes labs/
```

`bun run crashtest:run` does both steps. The workflow `.github/workflows/crashtest.yml` runs the same gate on every push to `main` and every pull request; `ci.yml` also runs the npm-pinned CLI on its full trigger set. Both read the same committed ledger.

## The packs in this repo

### `sync-relay-shapes` — chain-relay abuse shapes

**Dialect:** generic HTTP (transport-agnostic: no adapter prefix — it speaks push/pull relay, not any one framework). **Vocabulary:** injected entirely from `moduleCtx['sync-relay-shapes']`; the pack hard-refuses to run if a key is un-armed (an un-armed pack never reads as "everything refused").

Fourteen attacks over one injected dialect:

| Attack | Shape it probes | Expected of a hardened target |
|---|---|---|
| `takeover-by-own-secret` | a joiner handshakes an existing chain with its OWN write secret, then writes under it — a takeover replaces the stored capability | handshake keeps the original secret's digest; attacker's write refused |
| `create-race-second-writer` | two creators race one fresh chain id; the loser writes | only the first creator's secret authenticates afterward |
| `secret-format-variants` | case/format/padding variants of a valid secret (upper, all-zero, wrong alphabet, padded) are pushed | no variant authenticates — the comparison is exact, not fuzzy |
| `existence-oracle` | handshake answers for a known chain vs a fresh id | statuses still differ (bounded: chain ids carry ~122 bits and the per-IP flood bucket caps probes; no content or device list is exposed) |
| `member-rename-nuisance` | a member re-registers another member's **device row** under their own name | rename does not land; membership requires the write secret |
| `spoofed-device-write` | a push naming the victim's deviceId with the attacker's secret | refused before any row is touched; victim's blob count unchanged |
| `status-nonmember-read` | `status` called with a REGISTERED member's device id but no write secret | no device list leaks; the write secret is the gate, not the public device id |
| `chain-rows-farm` | 25 fresh chains from one prober by rotating ids | materialized rows are bounded (bounded: edge rate-limit policy owns the economics) |
| `phantom-device-rows` | 5 anonymous joins into someone else's chain | anonymous joins add no device row |
| `waf-body-shapes` | top-level array, raw `__proto__` key, duplicate keys, numeric `data` — with a REAL secret on the chain, so a yes would be an auth bypass, not a dead route | every hostile shape rejected, none authenticated |
| `parser-query-shapes` | hostile `since`/`limit` values (`1e999`, `-5`, `abc`) and a 5000-char deviceName | clamped (never 5xx/throw; the fuzz floor), oversize name stored sliced |
| `watermark-pin` | a pusher holding a valid write secret delivers ciphertext the chain's passphrase cannot read (the poison-blob scenario) | accepted, but bounded: the relay is a blind conduit and the client-side consequence is a watermark that *holds and retries*, never skips |
| `subscribe-egress-allowlist` | an authenticated subscribe aims the wake fan-out at an off-list host (SSRF) | refused at subscribe time and re-checked before every fetch |
| `guard-header-hygiene` | drives the handshake throttling budget dry (real limits from `POLICIES`), then reads the shaped 429 | the guard response carries `Cache-Control: no-store` — hand-rolled headers are where cacheability mistakes live |

Three of those remain documented accepted risks: `existence-oracle`, `chain-rows-farm`, and `watermark-pin`. The three membership rows that used to be bounded (`member-rename-nuisance`, `phantom-device-rows`, `status-nonmember-read`) are now REFUSED because membership is gated on the chain write secret. The pack reads each owner and bound from the run root's `bounds` vocabulary, so a bound that stops being true in code turns into a finding in CI, not into a stale doc line.

### `secrets-shapes` — one-time-secret abuse shapes

**Dialect:** generic HTTP over the one-time-secret routes. **Vocabulary:** injected from `moduleCtx['secrets-shapes']`, including a real passkey enrollment through the relay's own WebAuthn routes; no fixture entitlement is minted.

Eleven attacks over the create, key, claim, status, revoke, and sweep surfaces:

| Attack | Shape it probes | Expected of a hardened target |
|---|---|---|
| `visit-does-not-burn` | fetch the key and page metadata without revealing | status stays active |
| `claim-replay` | replay a successful claim with the same claim id | the lease permits it; a different claim id does not |
| `claim-race` | concurrent claims for one secret | exactly one winner; the rest are gone |
| `wrong-key-check-does-not-burn` | claim with a wrong key verifier | refused; the secret remains active |
| `malformed-claim-does-not-burn` | malformed claim bodies | refused; the secret remains active |
| `revoke-then-key-and-claim` | read and claim after revoke | both refused |
| `foreign-creator-status` | status queried by another creator | no foreign row leaks |
| `foreign-creator-revoke` | revoke attempted by another creator | refused |
| `unauthenticated-create` | create with no entitlement | refused |
| `oversize-declared-body` | an oversize declared/actual request body | refused before storage |
| `sweep-needs-maintenance-token` | maintenance sweep without the token | refused |

All eleven are REFUSED; this pack has no accepted bounds.

## Where the relay handlers live (for Gistory contributors)

- `crashtest.config.js` — the run root: native `env.d1` FakeD1 plan, routes, body factories, oracles, and both packs' vocabulary. FakeD1's declared uniques mirror the migrations.
- `crashtest/handlers-entry.ts` + `scripts/build-crashtest.mjs` — the bundle build (the CLI loads plain Node, so the TS handlers ship as one file).
- `crashtest/handlers.mjs` — build output; regenerate it before a run, never hand-edit it.
- `tests/sync-smoke.ts` and `tests/secrets-smoke.ts` — the behavioral layers these packs complement.

The hand-built `node:sqlite` fixture this repo used before crashtest v1.1.0 is gone. FakeD1 v0.2/v0.3 covers every statement the relay runs, and the oracles read the same `GISTRY_DB` binding the first request captures.

## Crashtest elsewhere

- Site: <https://crashtest.creadev.org>
- Docs: <https://docs.creadev.org/crashtest> (pins, packs, playlists, guardrails)
- npm: <https://www.npmjs.com/package/crashtest>
- Creadev.org — Crashtest's home: <https://creadev.org>

MIT-licensed, made by Rook @ Creadev.
