# PRD - Billing, adapters, and the family gateway seam

**Status:** contract + UI slices implemented 2026-12-14 - provider-neutral plan
state, a typed gateway (`describeBillingAdapter`, `createBillingGateway`),
current-plan entitlement resolution, manual/none/Stripe adapters, billing
status/plans/checkout/portal/webhook routes, attachment plan caps, the public
`/pricing/` page, and the in-app `/#/billing` desk. **Date:** 2026-12-14
**Related:** `labs/prd-tiers.md`, `labs/prd-secrets.md`, `labs/prd-sync.md`.

## 1. Why this exists

Codes were the right prototype, but they are not a billing system. A paid tier
needs a provider subscription to be the source of truth, a way to upgrade an
existing device without waiting for a new token, and a shape a fork can replace
without forking the product.

Gistory is the prototype for the family here. Railyard has said it wants a
common payment-gateway manager; this contract is deliberately small enough for
Railyard to absorb later. The goal is not "Gistory has Stripe." The goal is
"Gistory has one provider-neutral billing door, and Stripe is one adapter
behind it."

## 2. The law

Three layers, two seams:

```
srv/billing/              provider-neutral core
  plans, subjects, plan grants, event application, entitlement resolution
        │
        ├── adapters/billing/   shape conversion (manual, none, stripe)
        └── connectors/billing/ transport (Stripe HTTP + webhook signature)
```

- **Core never imports a provider.** It knows plan IDs, subjects, statuses, and
  normalized events.
- **An adapter never owns product policy.** It maps provider objects to the
  core's event shape.
- **A connector never owns plans or subjects.** It speaks the provider's wire.
- **One door per surface.** The Pages routes call the adapter registry; the
  client calls the routes. There is no second Stripe path.

## 3. Fork modes

```text
GISTRY_BILLING=manual   # codes, admin grants, self-host (default)
GISTRY_BILLING=none     # no paid tier; pricing/checkout disabled
GISTRY_BILLING=stripe   # hosted Stripe Checkout + Customer Portal
GISTRY_BILLING=custom   # a fork registers its own adapter
```

`manual` is permanent, not a migration leftover. A self-hoster can run the
same code with no payment provider. A fork can implement another adapter
without changing `srv/billing`.

## 4. Data model

The bearer token identifies a subject and session. It is not the source of
truth for the tier.

```text
billing_accounts(id, created_at)
billing_links(account_id, subject, provider,
              external_customer_id, external_subscription_id, updated_at)
subject_plans(subject, plan, source, status, current_period_end, updated_at)
billing_events(provider, event_id, payload_hash, received_at)
```

`subject_plans` is authoritative. `readEntitlement()` resolves the current plan
on every call, so a Stripe upgrade applies to an existing device immediately.
`billing_links` maps a subject to a provider customer/subscription. A checkout
may also carry a chain ID (after the route verifies the chain's write secret);
the chain ID is only a storage-scope hint in metadata, never an identity. `billing_events`
is the replay fence.

A canceled plan keeps its paid tier until `current_period_end`; `past_due` has
a seven-day grace window. Deleting data still frees storage immediately.

## 5. Adapter contract

```ts
interface BillingAdapter {
  id: string
  mode: 'manual' | 'stripe' | 'none'
  capabilities?: ('manual' | 'checkout' | 'portal' | 'webhook')[]
  events?: BillingEventType[]
  plans(env): PlanOffer[]
  createCheckout?(input, env): Promise<{ url: string }>
  createPortal?(input, env): Promise<{ url: string }>
  verifyWebhook?(request, env): Promise<NormalizedBillingEvent[]>
}
```

The adapter's optional `capabilities` and `events` are its provider DSL.
`describeBillingAdapter()` derives missing capabilities from the methods, so
an adapter can be minimal or explicit. `GET /api/billing/plans` returns the
descriptor; the client renders actions from it instead of hard-coding a
provider. `createBillingGateway()` is the one door the routes call; a missing
capability is a `BillingGateError` with a stable code and HTTP status.

Normalized events: `subscription.active`, `subscription.updated`,
`subscription.canceled`, `payment.failed`, `license.granted`. They carry the
provider event id, subject when known, plan, status, period end, and external
IDs. The core deduplicates by `(provider, event_id)` and applies the newest
grant by `updated_at`.

## 6. Stripe first

- Hosted **Checkout** for subscriptions and one-time lifetime licenses.
- Hosted **Customer Portal** for payment method, cancellation, invoices, and
  receipts.
- Webhooks: `checkout.session.completed`,
  `customer.subscription.created/updated/deleted`,
  `invoice.payment_failed`.
- Signature verification uses the raw body and Stripe's `t=...,v1=...` HMAC
  with a five-minute tolerance.
- Checkout carries an opaque subject in `client_reference_id` and metadata; the
  webhook links the customer/subscription to that subject. When the client also
  supplies a `chainId` and that chain's write secret, the route verifies the
  secret and the subscription grants both the account subject and
  `chain:<id>`, so attachment storage and secrets share one plan.
- No card data reaches Gistory. The relay stores no payment details.

Required environment: `GISTRY_BILLING=stripe`, `STRIPE_SECRET_KEY`,
`STRIPE_WEBHOOK_SECRET`, and the configured `STRIPE_PRICE_PRO_*` IDs. Missing
price IDs are a named refusal, not a checkout with an empty line item.

## 7. UI surfaces

- `/pricing/` - provider-neutral catalog, no provider SDK, limits from the
  shared plan catalog.
- `/#/billing` - current plan, source/status/renewal, limits, offers, portal,
  and the manual-code fallback.
- Checkout button -> `POST /api/billing/checkout` -> hosted URL.
- `GISTRY_BILLING=none` hides checkout and explains self-host/free mode.
- `manual` keeps the code path as a plan grant, not a token-only mutation.
- A sync-chain device can connect the desk with its chain write secret; a
  checkout can bind the plan to that chain only after the relay verifies the
  secret.

Coreforge 1.9 owns the shell/theme for these pages. The API and plan state do
not wait for it.

## 8. Coreforge / Railyard handoff

This is the shape to lift:

- `srv/billing/` is the core, with no provider imports.
- `adapters/billing/` is the provider shape layer.
- `connectors/billing/` is the transport layer.
- The adapter registry is the only provider selector.
- The plan catalog is data, not markup.
- The normalized event contract is the integration point Railyard can own.

If Railyard standardizes gateway management, Gistory should be able to replace
`adapters/billing` and `connectors/billing` while keeping `srv/billing`, the
database, and the routes. That is the acceptance test for this design.

## 9. Phases

1. **Contract slice (done).** Plan catalog, plan state, entitlement
   resolution, manual/none adapters, Stripe connector/adapter, billing routes,
   attachment caps, tests, migration.
2. **UI slice (done).** Pricing page, billing page, plan/usage display,
   checkout and portal buttons, manual-code fallback, chain binding.
3. **Provider slice.** Stripe sandbox end-to-end: checkout, webhook, portal,
   cancellation, past-due grace, lifetime license.
4. **Family slice.** Extract the adapter contract for Railyard/Coreforge, add a
   second adapter (or a fake provider) to prove the seam, and document the
   migration path for other sites.

## 10. Open decisions

- Subscription ownership: the contract now links a chain and its passkey
  account into one billing account, so a checkout can grant both subjects. The
  desk presents the subject that owns the current token; a linked sibling can
  open the same portal.
- Final prices and the cost model behind the limits.
- Tax/VAT and invoice ownership.
- Refund, cancellation, and lapse policy (read-only vs downgrade).
- Whether a lifetime license is a Stripe one-time Checkout or a signed license
  token for self-hosters.

## 11. Non-goals

- Card forms inside Gistory.
- Provider-specific columns in product tables.
- Metered billing in this slice.
- A second provider-specific UI path. The pricing page and desk consume the
  descriptor and catalog; they never import a provider SDK.

## 12. Appstruct handoff (2026-12-22)

Appstruct's `@creadev.org/payments` 0.1.2 is a **payment-attempt ledger**, not
a billing gateway. It owns integer `Money`, the payment state machine, the
`PaymentStore` port + conformance suite, and a charge/refund `Provider` port.
It does not own plans, subscriptions, entitlements, checkout, portal, or
webhooks yet.

The boundary stays:

```text
srv/billing/                  Gistory product policy
  plans, subjects, entitlements, checkout, portal, webhooks
        │
        └── payment ledger seam
              @creadev.org/payments
              money + Payment state + PaymentStore
                    │
                    └── @creadev.org/payments/store-d1 (conformance-tested)
```

`subject_plans` stays authoritative for entitlement. The payments ledger is for
money movement: receipts, refunds, reconciliation, and one-time lifetime
purchases. Subscriptions stay in `srv/billing` until a subscription port exists;
they are recurring entitlements, not a single payment attempt.

### Phases

1. **Lifetime purchases.** Generate a Gistory purchase id, pass it to Stripe as
   `client_reference_id`/metadata and `Idempotency-Key`, create a `Payment`,
   settle it on `checkout.session.completed` with `mode=payment`, and grant the
   license. Refunds move the payment to `partially_refunded`/`refunded`.
2. **D1 store — shipped 2026-12-22.** The store now comes from
   `@creadev.org/payments/store-d1@0.3.1`; `migrations/0012_payments.sql` is
   the SQLite DDL and `0013_payments_store_d1.sql` aligns its column names with
   the package. `tests/payments-smoke.ts` runs all nine `storeConformance`
   cases on real SQLite, plus the facade and 20 concurrent ledger appends.
3. **Settlement upstream — shipped in appstruct 0.3.0.** `applyEvent`, the
   gateway port, and the Stripe provider exist. Gistory still keeps its own
   gateway until the plan amount/currency decision lands (issue #132).
4. **Stripe transport hardening.** Use `@creadev.org/qos` for timeout/retry and
   a circuit breaker in `connectors/billing/stripe.ts`, but only after adding
   the Stripe `Idempotency-Key`. `SyncQos` stays: its never-concurrent,
   never-drop, `Retry-After` invariants are Gistory-specific.

### Pricing decision (2026-12-22)

One Pro tier, three permanent offers, one limited launch offer. The amounts are
list prices in USD, in minor units, in `src/lib/billing-plans.ts`; the Stripe
price ID remains the charge truth.

| Offer | Amount | Cadence | Notes |
|---|---:|---|---|
| Free | $0 | - | current free caps |
| Pro monthly | $6 | month | low-commitment entry |
| Pro yearly | $48 | year | $4/month effective; the hero offer |
| Pro lifetime | $199 | lifetime | ~4.1x yearly; sustainable tail |
| Pro founder lifetime | $149 | lifetime | limited launch, same Pro caps |

Why these numbers: Gistory sells relay storage and convenience, not AI
inference. The nearest structural comparables are Obsidian Sync ($4/mo annual),
Bear Pro ($3.99/mo, $39.99/yr), and TextExpander Pro ($6/user/mo annual), not
Raycast Pro ($10/mo with AI credits) or Notion ($10/seat/mo). Tokens/credits
are deliberately excluded: there is no metered inference cost to pass through,
and prepaid balances add refund, expiry, and support complexity without a
product reason.

The founder price is the same Pro entitlement, not a second tier. It is a
Stripe price ID (`STRIPE_PRICE_PRO_FOUNDER`); without that env the billing desk
hides the card. The static pricing page shows the list price as a launch offer.
Lifetime economics depend on attachment storage: the 2 GiB attachment cap is
D1 today, roughly $1.50/month if a lifetime user fills it. That is why the
standard lifetime is $199 and the founder price is time-boxed; moving
attachments to R2 would make both safer.

### Appstruct issues

- `#58` - gateway layer: checkout, portal, webhook, settlement.
- `#59` - D1/SQLite store that passes `storeConformance`.
- `#60` - refund can be local-only; retried refund can double-apply.
- `#61` - `qosFetch` idempotency-key hook for unsafe retries.
- `#62` - `security` RateLimiter needs a shared store port.
- `#63` - `security` edge defaults: X-Forwarded-For, CSP, X-XSS-Protection.
- `#64` - `db` D1/edge story.
- `#65` - `encrypt` large-payload base64 spread.
- `#27` carries Gistory's consumer inventory.

### Not adopted

`security`, `db`, and `encrypt` are not wholesale replacements. Gistory's D1
guards are stronger than an in-memory limiter; D1 has no interactive
transactions; and Gistory's chain key derives from passphrase + chainId rather
than a per-envelope random salt. `cache`, `event`, `lock`, `auth`, and `storage`
are process-local and do not fit the edge/IndexedDB model.

