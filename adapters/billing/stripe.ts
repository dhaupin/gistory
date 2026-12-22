import { PLAN_OFFERS } from '../../srv/billing/plans'
import type { BillingAdapter } from '../../srv/billing/types'
import {
  createStripeCheckout,
  createStripePortal,
  verifyAndNormalizeStripeWebhook,
  type StripeEnv,
} from '../../connectors/billing/stripe'

function priceEnv(env: unknown, key: keyof StripeEnv): string {
  const value = (env as StripeEnv | undefined)?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

function plansFor(env: unknown) {
  const prices: Record<string, string> = {
    'pro-monthly': priceEnv(env, 'STRIPE_PRICE_PRO_MONTHLY'),
    'pro-yearly': priceEnv(env, 'STRIPE_PRICE_PRO_YEARLY'),
    'pro-lifetime': priceEnv(env, 'STRIPE_PRICE_PRO_LIFETIME'),
    'pro-founder': priceEnv(env, 'STRIPE_PRICE_PRO_FOUNDER'),
  }
  return PLAN_OFFERS
    .map(offer => ({ ...offer, priceId: prices[offer.id] || null }))
    // The founder price is a launch window, not a permanent offer. Hide the
    // card until its price is configured; the standard lifetime stays.
    .filter(offer => !offer.founder || Boolean(offer.priceId))
}

export const stripeBillingAdapter: BillingAdapter = {
  id: 'stripe',
  mode: 'stripe',
  capabilities: ['checkout', 'portal', 'webhook'],
  events: [
    'subscription.active',
    'subscription.updated',
    'subscription.canceled',
    'payment.failed',
    'license.granted',
  ],
  plans: plansFor,

  async createCheckout(input, env) {
    const offer = plansFor(env).find(candidate => candidate.id === input.planId)
    if (!offer || offer.plan === 'free') throw new Error('Unknown paid plan')
    if (!offer.priceId) throw new Error(`No Stripe price is configured for ${input.planId}`)
    return createStripeCheckout(env, {
      priceId: offer.priceId,
      subject: input.subject,
      chainId: input.chainId,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
      mode: offer.interval === 'lifetime' ? 'payment' : 'subscription',
    })
  },

  async createPortal(input, env) {
    return createStripePortal(env, {
      customerId: input.customerId,
      returnUrl: input.returnUrl,
    })
  },

  async verifyWebhook(request, env) {
    return verifyAndNormalizeStripeWebhook(request, env)
  },
}
