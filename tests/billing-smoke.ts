/**
 * Billing smoke test — `bun run billing:smoke`
 *
 * Real SQLite, real plan resolution, real entitlement tokens, and the real
 * Stripe signature/normalization path. No network and no provider account.
 */

import { Database } from 'bun:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import {
  FREE_PLAN_LIMITS,
  PRO_PLAN_LIMITS,
  PLAN_OFFERS,
  planLimitsForTier,
} from '../srv/billing/plans'
import {
  applyBillingEvents,
  findBillingCustomerLink,
  findBillingLink,
  findBillingLinks,
  getPlanGrant,
  grantManualPlan,
  linkBillingSubject,
  linkBillingSubjects,
  readAttachmentUsage,
  resolveTier,
  upsertPlanGrant,
} from '../srv/billing/store'
import { describeBillingAdapter } from '../srv/billing/contract'
import { BillingGateError } from '../srv/billing/gates'
import { createBillingGateway } from '../srv/billing/service'
import type { NormalizedBillingEvent } from '../srv/billing/types'
import { issueEntitlement, readEntitlementToken } from '../functions/_shared/secrets'
import { hashWriteSecret } from '../functions/_shared/sync'
import { selectBillingAdapter, stripeBillingAdapter } from '../adapters/billing'
import { onRequestGet as billingPlansGet } from '../functions/api/billing/plans'
import { onRequestGet as billingStatusGet } from '../functions/api/billing/status'
import { onRequestPost as billingCheckoutPost } from '../functions/api/billing/checkout'
import { onRequestPost as billingPortalPost } from '../functions/api/billing/portal'
import { onRequestPost as billingWebhookPost } from '../functions/api/billing/webhook/[provider]'
import {
  normalizeStripeEvent,
  verifyAndNormalizeStripeWebhook,
} from '../connectors/billing/stripe'

let passed = 0
const failures: string[] = []
function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  \x1b[32m✓\x1b[0m ${name}`)
  } else {
    failures.push(detail ? `${name} — ${detail}` : name)
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`)
  }
}
function section(title: string) {
  console.log(`\n\x1b[1m${title}\x1b[0m`)
}

const sqlite = new Database(':memory:')
const migrationsDir = new URL('../migrations/', import.meta.url)
for (const file of readdirSync(migrationsDir).filter(name => name.endsWith('.sql')).sort()) {
  sqlite.exec(readFileSync(new URL(file, migrationsDir), 'utf8'))
}

const db = {
  prepare(query: string) {
    let bound: unknown[] = []
    const statement = {
      bind(...values: unknown[]) {
        bound = values
        return statement
      },
      async first<T>() {
        return (sqlite.query(query).get(...(bound as never[])) ?? null) as T | null
      },
      async all<T>() {
        return { results: sqlite.query(query).all(...(bound as never[])) as T[] }
      },
      async run() {
        const result = sqlite.query(query).run(...(bound as never[]))
        return { success: true, meta: { changes: Number(result.changes) } }
      },
    }
    return statement
  },
}

section('Plan catalog')
check('free and pro have distinct attachment caps',
  FREE_PLAN_LIMITS.attachments.bytes < PRO_PLAN_LIMITS.attachments.bytes
  && FREE_PLAN_LIMITS.attachments.rows < PRO_PLAN_LIMITS.attachments.rows)
check('the shared secret limits match the plan catalog',
  planLimitsForTier('free').secrets.activeSecrets === 25
  && planLimitsForTier('pro').secrets.activeSecrets === 500)
check('the offer catalog includes monthly, yearly, and lifetime pro',
  PLAN_OFFERS.some(offer => offer.plan === 'pro' && offer.interval === 'month')
  && PLAN_OFFERS.some(offer => offer.plan === 'pro' && offer.interval === 'year')
  && PLAN_OFFERS.some(offer => offer.plan === 'pro' && offer.interval === 'lifetime'))
const monthlyOffer = PLAN_OFFERS.find(offer => offer.id === 'pro-monthly')
const yearlyOffer = PLAN_OFFERS.find(offer => offer.id === 'pro-yearly')
const lifetimeOffer = PLAN_OFFERS.find(offer => offer.id === 'pro-lifetime')
const founderOffer = PLAN_OFFERS.find(offer => offer.id === 'pro-founder')
check('the paid offers carry the approved USD list prices',
  monthlyOffer?.amount === 600 && monthlyOffer?.currency === 'USD'
  && yearlyOffer?.amount === 4800 && yearlyOffer?.currency === 'USD'
  && lifetimeOffer?.amount === 19900 && lifetimeOffer?.currency === 'USD')
check('the founder lifetime is the same Pro tier at the launch price',
  founderOffer?.plan === 'pro'
  && founderOffer?.interval === 'lifetime'
  && founderOffer?.amount === 14900
  && founderOffer?.currency === 'USD'
  && founderOffer?.founder === true)
check('the founder offer does not create a second tier',
  PLAN_OFFERS.every(offer => offer.plan === 'free' || offer.plan === 'pro'))

section('Plan resolution')
{
  const subject = 'chain:smoke-billing-0001'
  check('a subject with no grant falls back to the token tier',
    (await resolveTier(db, subject, 'free')) === 'free')
  await grantManualPlan(db, subject, 'pro', 1_000)
  check('a manual grant resolves pro', (await resolveTier(db, subject, 'free', 2_000)) === 'pro')

  await upsertPlanGrant(db, {
    subject,
    plan: 'pro',
    source: 'stripe',
    status: 'canceled',
    currentPeriodEnd: 10_000,
    updatedAt: 3_000,
  })
  check('a canceled plan keeps pro until the paid period ends',
    (await resolveTier(db, subject, 'free', 9_999)) === 'pro')
  check('a canceled plan drops to free after the period',
    (await resolveTier(db, subject, 'free', 10_001)) === 'free')

  await upsertPlanGrant(db, {
    subject,
    plan: 'pro',
    source: 'stripe',
    status: 'past_due',
    currentPeriodEnd: 20_000,
    updatedAt: 4_000,
  })
  check('past_due keeps a bounded grace window',
    (await resolveTier(db, subject, 'free', 20_000 + 6 * 24 * 60 * 60_000)) === 'pro')
  check('past_due grace ends',
    (await resolveTier(db, subject, 'free', 20_000 + 8 * 24 * 60 * 60_000)) === 'free')

  await upsertPlanGrant(db, {
    subject,
    plan: 'free',
    source: 'stripe',
    status: 'active',
    currentPeriodEnd: null,
    updatedAt: 3_500,
  })
  const stale = await getPlanGrant(db, subject)
  check('an older event cannot overwrite a newer plan', stale?.updatedAt === 4_000)
}

section('Entitlement tokens resolve current plan state')
{
  const subject = 'device:smoke-billing-token'
  const issued = await issueEntitlement(db, subject, 'free', 100_000)
  check('a fresh token starts free', issued.entitlement.tier === 'free')
  await grantManualPlan(db, subject, 'pro', 101_000)
  const resolved = await readEntitlementToken(db, issued.token, 102_000)
  check('an existing token sees the upgraded plan without reissue', resolved?.tier === 'pro')
  check('the resolved token carries pro limits', resolved?.limits.activeSecrets === 500)
}

section('Provider events')
{
  const subject = 'chain:smoke-billing-events'
  const event: NormalizedBillingEvent = {
    type: 'subscription.active',
    provider: 'stripe',
    eventId: 'evt_smoke_1',
    subject,
    plan: 'pro',
    status: 'active',
    currentPeriodEnd: 500_000,
    externalCustomerId: 'cus_smoke',
    externalSubscriptionId: 'sub_smoke',
    createdAt: 200_000,
  }
  const first = await applyBillingEvents(db, [event])
  check('a provider event applies once', first.applied === 1 && first.duplicate === 0)
  const firstLink = await findBillingLink(db, { provider: 'stripe', subject })
  check('a provider event links the subject to its customer', firstLink?.externalCustomerId === 'cus_smoke')
  const second = await applyBillingEvents(db, [event])
  check('a redelivered provider event is a duplicate', second.applied === 0 && second.duplicate === 1)

  const bySubscription = await applyBillingEvents(db, [
    {
      type: 'subscription.updated',
      provider: 'stripe',
      eventId: 'evt_smoke_2',
      externalCustomerId: 'cus_smoke',
      externalSubscriptionId: 'sub_smoke',
      plan: 'pro',
      status: 'past_due',
      currentPeriodEnd: 600_000,
      createdAt: 300_000,
    },
  ])
  check('an event without a subject maps through the linked subscription', bySubscription.applied === 1)
  check('the linked event updates the plan status',
    (await getPlanGrant(db, subject))?.status === 'past_due')
  check('a later event keeps the same billing account',
    (await findBillingLink(db, { provider: 'stripe', subject }))?.accountId === firstLink?.accountId)
}

section('Account and chain plans')
{
  const account = 'passkey:smoke-billing-account'
  const chain = 'smoke-chain-billing-0001'
  const first = await applyBillingEvents(db, [
    {
      type: 'subscription.active',
      provider: 'stripe',
      eventId: 'evt_chain_1',
      subject: account,
      chainId: chain,
      plan: 'pro',
      status: 'active',
      currentPeriodEnd: 1_000_000,
      externalCustomerId: 'cus_chain_smoke',
      externalSubscriptionId: 'sub_chain_smoke',
      createdAt: 400_000,
    },
  ])
  check('one checkout grants both the account and its chain', first.applied === 1
    && (await resolveTier(db, account, 'free')) === 'pro'
    && (await resolveTier(db, `chain:${chain}`, 'free')) === 'pro')
  const links = await findBillingLinks(db, { provider: 'stripe', customerId: 'cus_chain_smoke' })
  check('the account and chain share one billing account', links.length === 2
    && links[0].accountId === links[1].accountId)
  const canceled = await applyBillingEvents(db, [
    {
      type: 'subscription.canceled',
      provider: 'stripe',
      eventId: 'evt_chain_2',
      externalCustomerId: 'cus_chain_smoke',
      externalSubscriptionId: 'sub_chain_smoke',
      plan: 'pro',
      status: 'canceled',
      currentPeriodEnd: 500_000,
      createdAt: 450_000,
    },
  ])
  check('a cancellation with no subject maps to every linked subject', canceled.applied === 1
    && (await getPlanGrant(db, account))?.status === 'canceled'
    && (await getPlanGrant(db, `chain:${chain}`))?.status === 'canceled')
  check('both subjects keep Pro through the paid period', (await resolveTier(db, account, 'free', 499_999)) === 'pro'
    && (await resolveTier(db, `chain:${chain}`, 'free', 499_999)) === 'pro')
  check('both subjects drop to Free after the paid period', (await resolveTier(db, account, 'free', 500_001)) === 'free'
    && (await resolveTier(db, `chain:${chain}`, 'free', 500_001)) === 'free')
}

section('Stripe webhook normalization')
{
  const subscription = normalizeStripeEvent({
    id: 'evt_sub_1',
    type: 'customer.subscription.updated',
    created: 1_700_000_000,
    data: {
      object: {
        id: 'sub_123',
        object: 'subscription',
        customer: 'cus_123',
        status: 'active',
        current_period_end: 1_800_000_000,
        metadata: { subject: 'chain:stripe-subject', chain: 'stripe-chain-0001' },
        items: { data: [{ price: { id: 'price_123' } }] },
      },
    },
  })
  check('subscription.updated normalizes to a pro grant',
    subscription.length === 1
    && subscription[0].type === 'subscription.updated'
    && subscription[0].subject === 'chain:stripe-subject'
    && subscription[0].chainId === 'stripe-chain-0001'
    && subscription[0].currentPeriodEnd === 1_800_000_000_000)

  const expanded = normalizeStripeEvent({
    id: 'evt_sub_expanded',
    type: 'customer.subscription.updated',
    created: 1_700_000_000,
    data: {
      object: {
        id: 'sub_expanded',
        object: 'subscription',
        customer: { id: 'cus_expanded' },
        subscription: { id: 'sub_expanded' },
        status: 'active',
        metadata: { subject: 'chain:expanded-subject' },
      },
    },
  })
  check('expanded Stripe customer and subscription objects still yield ids',
    expanded.length === 1
    && expanded[0].externalCustomerId === 'cus_expanded'
    && expanded[0].externalSubscriptionId === 'sub_expanded')

  const lifetime = normalizeStripeEvent({
    id: 'evt_checkout_1',
    type: 'checkout.session.completed',
    created: 1_700_000_000,
    data: {
      object: {
        id: 'cs_123',
        object: 'checkout.session',
        mode: 'payment',
        payment_status: 'paid',
        customer: 'cus_123',
        client_reference_id: 'chain:stripe-lifetime',
      },
    },
  })
  check('a one-time checkout normalizes to a lifetime license',
    lifetime.length === 1 && lifetime[0].type === 'license.granted')

  const secret = 'whsec_smoke'
  const body = JSON.stringify({
    id: 'evt_signed_1',
    type: 'customer.subscription.deleted',
    created: 1_700_000_000,
    data: { object: { id: 'sub_123', object: 'subscription', customer: 'cus_123', status: 'canceled' } },
  })
  const timestamp = Math.floor(Date.now() / 1000)
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${body}`),
  )
  const signature = Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
  const request = new Request('https://local.test/api/billing/webhook/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
    body,
  })
  const verified = await verifyAndNormalizeStripeWebhook(request, { STRIPE_WEBHOOK_SECRET: secret })
  check('a correctly signed Stripe webhook is accepted',
    verified.length === 1 && verified[0].type === 'subscription.canceled')

  const badRequest = new Request('https://local.test/api/billing/webhook/stripe', {
    method: 'POST',
    headers: { 'stripe-signature': `t=${timestamp},v1=${'0'.repeat(64)}` },
    body,
  })
  let refused = false
  try {
    await verifyAndNormalizeStripeWebhook(badRequest, { STRIPE_WEBHOOK_SECRET: secret })
  } catch {
    refused = true
  }
  check('a forged Stripe webhook is refused', refused)
}

section('Adapters')
{
  const manual = selectBillingAdapter({ GISTRY_BILLING: 'manual' })
  check('manual is the default adapter', manual?.id === 'manual' && manual.mode === 'manual')
  const none = selectBillingAdapter({ GISTRY_BILLING: 'none' })
  check('none disables paid checkout', none?.id === 'none' && none.plans({}).every(plan => plan.plan === 'free'))
  const stripe = selectBillingAdapter({
    GISTRY_BILLING: 'stripe',
    STRIPE_PRICE_PRO_MONTHLY: 'price_monthly',
  })
  check('stripe exposes configured price ids',
    stripe?.plans({ STRIPE_PRICE_PRO_MONTHLY: 'price_monthly' })
      .find(plan => plan.id === 'pro-monthly')?.priceId === 'price_monthly')
  check('stripe hides the founder offer until its price is configured',
    stripe?.plans({ STRIPE_PRICE_PRO_MONTHLY: 'price_monthly' })
      .some(plan => plan.id === 'pro-founder') === false)
  check('stripe exposes the founder offer when its price is configured',
    stripe?.plans({
      STRIPE_PRICE_PRO_MONTHLY: 'price_monthly',
      STRIPE_PRICE_PRO_FOUNDER: 'price_founder',
    }).find(plan => plan.id === 'pro-founder')?.priceId === 'price_founder')
  check('manual mode does not invent a founder offer',
    manual?.plans({}).some(plan => plan.id === 'pro-founder') === false)
  check('an unknown adapter is refused', selectBillingAdapter({ GISTRY_BILLING: 'ghost' }) === null)
}

section('Gateway contract')
{
  const manual = selectBillingAdapter({ GISTRY_BILLING: 'manual' })!
  const manualDescriptor = describeBillingAdapter(manual, {})
  check('the manual descriptor advertises only manual grants',
    manualDescriptor.id === 'manual'
    && manualDescriptor.capabilities.length === 1
    && manualDescriptor.capabilities[0] === 'manual'
    && manualDescriptor.events.length === 0)

  const stripe = selectBillingAdapter({
    GISTRY_BILLING: 'stripe',
    STRIPE_PRICE_PRO_MONTHLY: 'price_monthly',
  })!
  const stripeDescriptor = describeBillingAdapter(stripe, {
    STRIPE_PRICE_PRO_MONTHLY: 'price_monthly',
  })
  check('the Stripe descriptor advertises checkout, portal, and webhook',
    stripeDescriptor.capabilities.includes('checkout')
    && stripeDescriptor.capabilities.includes('portal')
    && stripeDescriptor.capabilities.includes('webhook')
    && stripeDescriptor.events.includes('subscription.active'))
  check('the descriptor carries the catalog the gateway enforces',
    stripeDescriptor.plans.some(plan => plan.id === 'pro-monthly' && plan.priceId === 'price_monthly'))

  const gateway = createBillingGateway({ db, adapter: manual, env: {} })
  check('the gateway names its adapter', gateway.descriptor().id === 'manual')
  let unknownPlan: unknown = null
  try {
    await gateway.checkout({
      subject: 'device:gateway-contract',
      planId: 'pro-monthly',
      successUrl: 'https://local.test/ok',
      cancelUrl: 'https://local.test/cancel',
    })
  } catch (error) {
    unknownPlan = error
  }
  check('a capability refusal is a typed gate error',
    unknownPlan instanceof BillingGateError
    && unknownPlan.code === 'billing_unavailable'
    && unknownPlan.status === 501)
}

section('Attachment accounting')
{
  sqlite.exec(
    "INSERT INTO attachments (chain_id, att_id, device_id, data, size, created_at) VALUES ('chain-smoke-att', 'a1', 'd1', 'x', 7, 1)",
  )
  const usage = await readAttachmentUsage(db, 'chain-smoke-att')
  check('attachment usage reads rows and bytes', usage.rows === 1 && usage.bytes === 7)
}

section('Billing routes')
{
  const subject = 'device:billing-route-subject'
  const now = Date.now()
  const issued = await issueEntitlement(db, subject, 'free', now)
  await grantManualPlan(db, subject, 'pro', now + 1)
  const env = { GISTRY_DB: db, GISTRY_BILLING: 'manual' }
  const auth = { Authorization: `Bearer ${issued.token}` }

  const plans = await billingPlansGet({ env })
  check('plans route exposes the manual catalog', plans.status === 200)
  const plansBody = (await plans.json()) as { mode?: string; plans?: unknown[] }
  check('plans route names the adapter and offers', plansBody.mode === 'manual' && (plansBody.plans?.length ?? 0) >= 4)

  const status = await billingStatusGet({
    request: new Request('https://local.test/api/billing/status', { headers: auth }),
    env,
  })
  const statusBody = (await status.json()) as {
    tier?: string
    plan?: string
    limits?: { attachments?: { bytes?: number } }
    billing?: { mode?: string; capabilities?: string[]; linked?: boolean }
  }
  check('status route resolves the current plan', status.status === 200 && statusBody.tier === 'pro')
  check('status route includes shared attachment limits', Number(statusBody.limits?.attachments?.bytes) > 0)
  check('status route exposes the provider capability DSL',
    statusBody.billing?.mode === 'manual'
    && statusBody.billing?.capabilities?.includes('manual') === true)

  await linkBillingSubjects(db, {
    subjects: [subject],
    provider: 'manual',
    externalCustomerId: 'cus_manual_status',
  })
  const linkedStatus = await billingStatusGet({
    request: new Request('https://local.test/api/billing/status', { headers: auth }),
    env,
  })
  const linkedBody = (await linkedStatus.json()) as { billing?: { linked?: boolean } }
  check('status route reports a linked customer', linkedBody.billing?.linked === true)

  const account = await linkBillingSubject(db, {
    subject: 'passkey:account-sibling',
    provider: 'stripe',
    externalCustomerId: 'cus_sibling',
  })
  await linkBillingSubject(db, {
    subject: 'chain:account-sibling',
    provider: 'stripe',
    accountId: account.accountId,
  })
  const sibling = await findBillingCustomerLink(db, {
    provider: 'stripe',
    subject: 'chain:account-sibling',
  })
  check('a sibling subject on the same account finds the customer link',
    sibling?.externalCustomerId === 'cus_sibling')

  const expiredSubject = 'device:billing-route-expired'
  const expired = await issueEntitlement(db, expiredSubject, 'free', now)
  await upsertPlanGrant(db, {
    subject: expiredSubject,
    plan: 'pro',
    source: 'stripe',
    status: 'canceled',
    currentPeriodEnd: now - 1,
    updatedAt: now,
  })
  const expiredStatus = await billingStatusGet({
    request: new Request('https://local.test/api/billing/status', {
      headers: { Authorization: `Bearer ${expired.token}` },
    }),
    env,
  })
  const expiredBody = (await expiredStatus.json()) as {
    tier?: string
    plan?: string
    grantedPlan?: string
  }
  check(
    'status reports the effective plan, not the expired grant',
    expiredBody.tier === 'free' &&
      expiredBody.plan === 'free' &&
      expiredBody.grantedPlan === 'pro',
  )

  const checkout = await billingCheckoutPost({
    request: new Request('https://local.test/api/billing/checkout', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'pro-monthly' }),
    }),
    env,
  })
  check('manual checkout is an explicit refusal', checkout.status === 501)

  const chainId = 'billing-chain-route-01'
  const chainSecret = 'B'.repeat(43)
  await db
    .prepare('INSERT INTO chains (id, created_at, version, push_hash) VALUES (?, ?, 1, ?)')
    .bind(chainId, now, await hashWriteSecret(chainSecret))
    .run()
  const badChain = await billingCheckoutPost({
    request: new Request('https://local.test/api/billing/checkout', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'pro-monthly', chainId, writeSecret: 'C'.repeat(43) }),
    }),
    env,
  })
  check('checkout refuses a chain the caller cannot prove', badChain.status === 403)
  const goodChain = await billingCheckoutPost({
    request: new Request('https://local.test/api/billing/checkout', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ planId: 'pro-monthly', chainId, writeSecret: chainSecret }),
    }),
    env,
  })
  check('checkout accepts the chain write secret (manual then refuses hosted checkout)',
    goodChain.status === 501)

  const portal = await billingPortalPost({
    request: new Request('https://local.test/api/billing/portal', {
      method: 'POST',
      headers: auth,
    }),
    env,
  })
  check('manual portal is an explicit refusal', portal.status === 501)

  const webhookEnv = {
    GISTRY_DB: db,
    GISTRY_BILLING: 'stripe',
    STRIPE_WEBHOOK_SECRET: 'whsec_route',
  }
  const webhookSubject = 'chain:billing-route-webhook'
  const body = JSON.stringify({
    id: 'evt_route_1',
    type: 'customer.subscription.updated',
    created: 800_000,
    data: {
      object: {
        id: 'sub_route',
        object: 'subscription',
        customer: 'cus_route',
        status: 'active',
        current_period_end: 900_000,
        metadata: { subject: webhookSubject },
      },
    },
  })
  const timestamp = Math.floor(Date.now() / 1000)
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode('whsec_route'),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${body}`))
  const signature = Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
  const webhook = await billingWebhookPost({
    request: new Request('https://local.test/api/billing/webhook/stripe', {
      method: 'POST',
      headers: { 'stripe-signature': `t=${timestamp},v1=${signature}` },
      body,
    }),
    env: webhookEnv,
    params: { provider: 'stripe' },
  })
  const webhookBody = (await webhook.json()) as { applied?: number }
  check('signed webhook route applies one event', webhook.status === 200 && webhookBody.applied === 1)
  check('webhook route updates the subject plan', (await resolveTier(db, webhookSubject, 'free')) === 'pro')
}

section('Stripe transport')
{
  const originalFetch = globalThis.fetch
  let seen = ''
  const idempotencyKeys: string[] = []
  let sawSignal = false
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seen = String(init?.body || '')
    const key = new Headers(init?.headers).get('Idempotency-Key')
    if (key) idempotencyKeys.push(key)
    sawSignal = init?.signal instanceof AbortSignal
    return new Response(JSON.stringify({ url: 'https://checkout.test/session' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
  const env = {
    STRIPE_SECRET_KEY: 'sk_test_smoke',
    STRIPE_PRICE_PRO_MONTHLY: 'price_monthly',
  }
  const checkout = await stripeBillingAdapter.createCheckout!(
    {
      planId: 'pro-monthly',
      subject: 'chain:stripe-transport',
      chainId: 'stripe-transport-chain',
      successUrl: 'https://app.test/billing/?ok=1',
      cancelUrl: 'https://app.test/pricing/',
    },
    env,
  )
  const form = new URLSearchParams(seen)
  check('Stripe checkout returns the hosted URL', checkout.url === 'https://checkout.test/session')
  check('Stripe checkout sends the configured price and subject',
    form.get('line_items[0][price]') === 'price_monthly'
    && form.get('client_reference_id') === 'chain:stripe-transport'
    && form.get('metadata[subject]') === 'chain:stripe-transport'
    && form.get('metadata[chain]') === 'stripe-transport-chain')
  check('Stripe checkout is a subscription by default', form.get('mode') === 'subscription')
  check('Stripe checkout sends an idempotency key and an abort signal',
    idempotencyKeys.length >= 1 && idempotencyKeys[0].length >= 32 && sawSignal)
  const founderCheckout = await stripeBillingAdapter.createCheckout!(
    {
      planId: 'pro-founder',
      subject: 'chain:stripe-founder',
      successUrl: 'https://app.test/billing/?ok=1',
      cancelUrl: 'https://app.test/pricing/',
    },
    { ...env, STRIPE_PRICE_PRO_FOUNDER: 'price_founder' },
  )
  const founderForm = new URLSearchParams(seen)
  check('the founder lifetime is a one-time payment at the founder price',
    founderCheckout.url === 'https://checkout.test/session'
    && founderForm.get('line_items[0][price]') === 'price_founder'
    && founderForm.get('mode') === 'payment')
  const portal = await stripeBillingAdapter.createPortal!(
    { subject: 'chain:stripe-transport', customerId: 'cus_smoke', returnUrl: 'https://app.test/billing/' },
    env,
  )
  check('Stripe portal uses the linked customer', portal.url === 'https://checkout.test/session'
    && new URLSearchParams(seen).get('customer') === 'cus_smoke')
  check('Stripe portal sends its own idempotency key',
    idempotencyKeys.length === 3 && idempotencyKeys[2] !== idempotencyKeys[0])
  globalThis.fetch = originalFetch
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  for (const failure of failures) console.log(`  \x1b[31m✗\x1b[0m ${failure}`)
  process.exit(1)
}
