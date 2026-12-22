# PRD - Gistory Tiers and Quotas (draft docket)

**Status:** first slice shipped 2026-12-14 — hashed entitlement tokens, free/pro limit tables, quota endpoint, manual pro code, and an append-only daily usage ledger (a reveal/delete frees active storage but does not refund the day). A provider-neutral billing contract now sits behind `srv/billing` (`labs/prd-billing.md`): plan grants resolve current tier, manual/none/Stripe adapters share one event shape, and attachment storage uses the same plan. Pricing/billing UI and a real Stripe sandbox cut remain. **Date:** 2026-12-14 **Related:** `labs/prd-gistory.md`, `labs/prd-sync.md`, `labs/prd-secrets.md`.

## 1. Why this exists

Gistory is free, local-first, and self-hostable. The relay currently has per-request and daily byte budgets, but no complete quota system:

- there is no total active storage cap for sync attachments; secrets have free/pro caps now, but sync and attachments do not share that entitlement yet;
- there is no total row cap per chain or subject;
- per-message image count and image size are client-side limits;
- sync frequency is controlled by client QoS, not by an entitlement;
- a malicious actor can rotate identities and accumulate data over time.

Secrets (one-time shares) made the gap urgent because they add large, anonymous-adjacent uploads. The first secrets slice now enforces free/pro caps and a daily ledger; the remaining work is bringing sync attachments into the same entitlement contract and adding billing.

This is a separate scope from `prd-secrets.md`. The user's instruction is to finish the Secrets features first, then settle tiers.

## 2. Product shape (draft)

Two tiers:

- **Free** - the default. Usable for a real personal library, with honest caps and a clear path to more.
- **Pro** - a few dollars per month for higher storage, larger images, more active secrets, faster sync, and longer history.

The software stays open source. The relay is the paid surface, not the client. A self-hoster can run the same code with their own limits and no billing.

## 3. Principles

1. **Server-enforced, client-preflighted.** The UI warns before a request; the relay refuses after it. The UI is never the security boundary.
2. **Transparent.** Every limit is visible in Settings, with current usage and a named error when it is hit.
3. **Graceful.** Over-quota sync stays local and retries; over-quota shares fail before upload. No silent data loss.
4. **No dark patterns.** Free is not a hostage. Export always works. Deleting data frees quota immediately.
5. **One entitlement model.** Sync, attachments, secrets, and wake targets use the same subject/tier/limits contract.
6. **Self-host parity.** No hard dependency on a payment provider or Cloudflare-only feature for the free tier.

## 4. Scope

- Entitlement issuance and verification (signed token).
- Free/pro limits across:
  - sync payload bytes and push frequency;
  - attachment bytes, image count, per-image size, total active storage;
  - secrets text/images, active count, active bytes, creates/day;
  - wake/subscription counts;
  - metadata retention.
- Usage accounting and reconciliation.
- Settings surface: plan, usage bars, limits, upgrade path.
- Billing integration, receipts, cancellation, refunds, tax (TBD).
- Grandfathering and migration of existing data.
- Abuse controls: per-IP flood, Turnstile (proof-of-work only as a self-host fallback), anomaly limits.
- Self-host configuration for limits and optional billing.

## 5. Dependencies

`prd-secrets.md` needs:

- a signed `Entitlement` token with `sub`, `tier`, `limits`, `exp`, `sig`;
- an enroll path for no-sync users;
- a session path for sync chains;
- server-side active-storage and daily-byte checks;
- a quota endpoint for the UI.

The first Secrets release can hard-code the free limits and defer the paid token. The interface should be in place from the start so the tier work does not rewrite the routes.

## 6. Provisional limits (to settle)

These are placeholders for discussion, not commitments.

| Limit | Free | Pro (placeholder) |
|---|---|---|
| Text per secret | 256 KiB | 2 MiB |
| Images per secret | 6 | 24 |
| Bytes per image | 4 MiB | 10 MiB |
| Total per secret | 12 MiB | 20 MiB (24 MB request-body ceiling) |
| Active secrets | 25 | 500 |
| Active secret bytes | 100 MiB | 5 GiB |
| Secret creates/day | 25 | 500 |
| Secret bytes/day | 150 MiB | 1 GiB |
| Attachment bytes per chain | 250 MiB | 2 GiB |
| Attachment rows per chain | 2,000 | 25,000 |
| Images per message | 6 | 24 |
| Sync pushes/min | client QoS | higher/priority |
| Wake targets | 50 | 200 |

The final numbers should be derived from Cloudflare cost per GB and a target gross margin, not guessed. The table is here so the Secrets PRD can enforce something now and the tier PRD can replace it later.

## 7. Enforcement design (draft)

- **Subject:** `chain:<id>` for sync users, `passkey:<accountId>` for standalone users; the per-IP flood guard is the anti-abuse backstop.
- **Token:** random 32-byte opaque bearer; only its SHA-256 hash is stored. Short-lived (30 days), refreshed by session/enroll. The server's policy table is authoritative; token limits are advisory.
- **Counters:**
  - active count/bytes from the source tables (`SUM`, `COUNT`) so deletion frees quota immediately;
  - daily create/bytes in the append-only `secret_usage` ledger (`migrations/0007_secret_usage.sql`), charged at admission and pruned after 90 days, so deleting or revealing a secret cannot refill the day;
  - total row caps via `COUNT(*)`.
- **Reconciliation:** a maintenance pass recomputes counters from source tables and repairs drift.
- **Errors:** `403` for a tier restriction, `413` for size, `429` for rate, with `Retry-After` and a machine-readable reason.
- **UI:** Settings shows plan, usage, limits, and what happens at the cap.

## 8. Billing (priced 2026-12-22)

Settled: one Pro tier, monthly $6, yearly $48, lifetime $199, and a limited
founder lifetime at $149 for the same Pro limits. USD list prices; Stripe is
the first provider, with the price ID as the charge truth. Tokens/credits are
excluded because there is no metered inference cost. See
`labs/prd-billing.md` § "Pricing decision" for the rationale and risks.

Still open:

- taxes/VAT and invoice presentation (Stripe Tax; tax-inclusive vs exclusive);
- trial/refund/cancellation/grace policy;
- team/family plans;
- self-hosted paid support vs hosted subscription;
- data residency and privacy statements.

## 9. Open questions

1. Does Pro require an account, or can it be a signed license token?
2. What is the actual cost per GB/month on the chosen R2/D1 plan?
3. Which limits matter most to users: active storage, image size, sync speed, or retention?
4. Should free users be able to buy a one-time storage boost?
5. How do we grandfather existing oversized libraries?
6. What happens when a Pro subscription lapses: read-only, downgrade with over-quota state, or grace period?
7. Do we expose usage to the client as exact bytes or rounded buckets?
8. How do self-hosters configure limits without a billing provider?

## 10. Non-goals for the first tiers pass

- Per-seat team administration.
- Usage-based metered billing.
- Enterprise SSO.
- A marketing pricing page before the limits are real.

## 11. Next step

Build the pricing/billing UI on the provider-neutral routes, then run a Stripe sandbox end-to-end cut. The contract and plan-state slice is in `labs/prd-billing.md`; final limits and the cost model still need a decision.
