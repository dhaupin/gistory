---
version: '1.2.0'
permalink: /discussions/announcing-v1.2.0/
layout: default
title: Announcing gistory v1.2.0
description: Gistory v1.2.0 adds one-time secrets, passkey sharing, paid plans, and hardens the encrypted relay.
comments: false
nav_order: 25
---

# Announcing gistory v1.2.0

gistory is a local-first, offline-capable prompt manager with a device-sync lane. v1.2.0 is a minor cut on the 1.1 line. The prompt library, hash router, and sync wire format keep their shape; old payloads stay mergeable. This release adds one-time secrets, passkey sharing, paid plans, and the billing surfaces around them, and it hardens the relay that stores every encrypted snapshot.

```bash
npm i gistory-sync@1.2.0
```

## One-time secrets, with a desk and a CLI

A secret can now leave the library once. The share creates a link whose payload is decrypted in the browser, the first reveal consumes it, and the desk shows the live state instead of a promise. Free and Pro limits are enforced at the relay where the cost lands and in the client where the shape is known. The public contract is written for agents too: `index.html` declares that a one-time link needs JavaScript, the reveal page exposes `#gistory-secret-value`, and the docs say that reveal-once means there is no peek mode.

The registry syncs across devices, source deletes offer revocation, and the CLI remains the supported terminal path. `secrets:smoke` covers 184 cases, including replay, expiry, scope, and cross-chain bounds.

## Passkeys link accounts without an email identity

A passkey can enroll a secrets identity, link a second device, and migrate a legacy pairing token. The server stores a public key, a credential id, a sign count, a label, and an account id. Challenges are one-use and short-lived; sessions and link codes are stored hashed. The desk shows the identity and the migration path, and the security and privacy pages list what is stored. `passkey:smoke` covers 41 cases, including code reuse, concurrent consumption, and cross-account finish.

## Billing is provider-neutral, and the ledger is append-only

Billing is a gateway contract with typed gates and a capability DSL. `manual`, `none`, and `stripe` each declare what they can do, so an unconfigured provider answers a typed `billing_unavailable` instead of crashing a route. The catalog is one source for the public pricing page and the in-app desk: $6 per month, $48 per year, and $199 lifetime, with a $149 founder lifetime as a launch price rather than a second tier. Checkout can bind a plan to a sync chain only when the request carries that chain's write secret.

Stripe Checkout and Customer Portal requests are idempotent and time-bounded. The D1 ledger uses `@creadev.org/payments@0.3.1` `store-d1`, and migration `0014_payment_ledger_append_only.sql` adds SQLite triggers that refuse an update or a delete. `payments:smoke` passes 23 cases, including the two refusals and 20 concurrent appends.

## Relay hardening

The relay now treats the write secret as membership, not only a write password. A handshake registers a device and returns the roster only when the secret matches. Wake targets are deleted only inside their chain. Pull, push, handshake, attach, status, and wake operations have their own budgets, including per-chain byte budgets for full-state echoes and attachment pixels, and an edge-IP flood bucket that a client-supplied id cannot rotate around.

The adversarial pack runs 77 attacks: 74 are refused, 3 sit on declared bounds, and none are exploited. `sync:smoke` covers 571 cases, including the watermark loop, tombstone merge, attachment replication, and the source-delete secret scope.

## Operations are explicit

`DEPLOY.md` now carries the canonical inventory of Pages bindings, runtime variables, public build values, GitHub Actions secrets, and the one CLI-only fallback. `HUMANS.md` lists the work that needs a person: Cloudflare dashboard bindings, Stripe prices, GitHub environment setup, tax and refund policy, and post-deploy verification. Both ship in the npm tarball, so the links in the README and the deploy guide work on the registry.

## The gate

`typecheck` passes all three configs, `lint` is clean, and `build` renders 8 of 8 pages with 0 audit findings. `db:migrate:check` applies 16 migrations and `db:maintain:check` verifies the sweep SQL. The browser suite passes 602 checks across 23 suites; the UI audit walks 46 states in two themes at three viewports for 276 passes and 0 findings. `release:verify` passes the pack ladder, and the tag drives the same Trusted Publishing ladder as the 1.1 cuts.

## Links

- Repo and docs: https://github.com/dhaupin/gistory / https://docs.creadev.org/gistory
- npm: https://www.npmjs.com/package/gistory-sync
- Changelog: https://github.com/dhaupin/gistory/blob/main/CHANGELOG.md
- Issues: https://github.com/dhaupin/gistory/issues
