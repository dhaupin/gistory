// One door for a billing gateway. The routes, a CLI, or another product's HTTP
// surface call this instead of reaching into the adapter and store separately.

import type { BillingTier, PlanOffer } from './plans'
import { describeBillingAdapter, type BillingDescriptor } from './contract'
import { BillingGateError } from './gates'
import {
  applyBillingEvents,
  findBillingCustomerLink,
  getPlanGrant,
  resolveTier,
  type BillingDb,
} from './store'
import type {
  BillingAdapter,
  BillingLink,
  NormalizedBillingEvent,
  PlanGrant,
} from './types'

export interface BillingSubjectStatus {
  subject: string
  tier: BillingTier
  grantedPlan: BillingTier | null
  source: PlanGrant['source'] | 'default'
  status: PlanGrant['status']
  currentPeriodEnd: number | null
  link: BillingLink | null
}

export interface BillingGateway {
  descriptor(): BillingDescriptor
  plans(): PlanOffer[]
  status(subject: string, fallback?: BillingTier): Promise<BillingSubjectStatus>
  checkout(input: {
    subject: string
    planId: string
    chainId?: string
    successUrl: string
    cancelUrl: string
  }): Promise<{ url: string }>
  portal(input: { subject: string; customerId: string; returnUrl: string }): Promise<{ url: string }>
  verifyWebhook(request: Request): Promise<NormalizedBillingEvent[]>
  apply(events: NormalizedBillingEvent[]): Promise<{ applied: number; duplicate: number }>
  webhook(request: Request): Promise<{ applied: number; duplicate: number }>
}

export function createBillingGateway(input: {
  db: BillingDb
  adapter: BillingAdapter
  env: unknown
}): BillingGateway {
  const { db, adapter, env } = input

  async function verify(request: Request): Promise<NormalizedBillingEvent[]> {
    if (!adapter.verifyWebhook) {
      throw new BillingGateError(
        'billing_unavailable',
        'This deployment does not accept provider webhooks.',
        501,
      )
    }
    return adapter.verifyWebhook(request, env)
  }

  return {
    descriptor: () => describeBillingAdapter(adapter, env),

    plans: () => adapter.plans(env),

    async status(subject, fallback = 'free') {
      const grant = await getPlanGrant(db, subject)
      const tier = await resolveTier(db, subject, fallback)
      const link = await findBillingCustomerLink(db, { provider: adapter.id, subject })
      return {
        subject,
        tier,
        grantedPlan: grant?.plan ?? null,
        source: grant?.source ?? 'default',
        status: grant?.status ?? 'active',
        currentPeriodEnd: grant?.currentPeriodEnd ?? null,
        link,
      }
    },

    async checkout(input) {
      if (!adapter.createCheckout) {
        throw new BillingGateError(
          'billing_unavailable',
          'This deployment does not offer hosted checkout.',
          501,
        )
      }
      const offer = adapter.plans(env).find(candidate => candidate.id === input.planId && candidate.plan !== 'free')
      if (!offer) throw new BillingGateError('unknown_plan', 'Unknown paid plan', 400)
      try {
        return await adapter.createCheckout(input, env)
      } catch (error) {
        if (error instanceof BillingGateError) throw error
        throw new BillingGateError(
          'billing_checkout_failed',
          error instanceof Error ? error.message : 'Could not start checkout',
          502,
        )
      }
    },

    async portal(input) {
      if (!adapter.createPortal) {
        throw new BillingGateError(
          'billing_unavailable',
          'This deployment does not offer a customer portal.',
          501,
        )
      }
      if (!input.customerId) {
        throw new BillingGateError(
          'billing_unlinked',
          'No billing customer is linked to this subject.',
          404,
        )
      }
      try {
        return await adapter.createPortal(input, env)
      } catch (error) {
        if (error instanceof BillingGateError) throw error
        throw new BillingGateError(
          'billing_portal_failed',
          error instanceof Error ? error.message : 'Could not open the billing portal',
          502,
        )
      }
    },

    verifyWebhook: verify,

    apply(events) {
      return applyBillingEvents(db, events)
    },

    async webhook(request) {
      return applyBillingEvents(db, await verify(request))
    },
  }
}
