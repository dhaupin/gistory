import type { BillingTier, PlanDefinition, PlanOffer } from './plans'

export type PlanSource = 'default' | 'manual' | 'stripe' | 'license'
export type BillingAdapterMode = 'manual' | 'stripe' | 'none'
export type PlanStatus = 'active' | 'past_due' | 'canceled'

export interface PlanGrant {
  subject: string
  plan: BillingTier
  source: PlanSource
  status: PlanStatus
  currentPeriodEnd: number | null
  updatedAt: number
}

export interface BillingLink {
  accountId: string
  subject: string
  provider: string
  externalCustomerId: string | null
  externalSubscriptionId: string | null
  updatedAt: number
}

export type BillingEventType =
  | 'subscription.active'
  | 'subscription.updated'
  | 'subscription.canceled'
  | 'payment.failed'
  | 'license.granted'

export interface NormalizedBillingEvent {
  type: BillingEventType
  provider: string
  eventId: string
  subject?: string
  chainId?: string
  plan?: BillingTier
  status?: PlanStatus
  currentPeriodEnd?: number | null
  externalCustomerId?: string | null
  externalSubscriptionId?: string | null
  createdAt: number
}

export interface BillingAdapter {
  id: string
  mode: BillingAdapterMode
  /** Optional provider DSL: what the surface may offer without probing methods. */
  capabilities?: Array<'manual' | 'checkout' | 'portal' | 'webhook'>
  /** Optional provider DSL: normalized events this adapter can produce. */
  events?: BillingEventType[]
  plans(env: unknown): PlanOffer[]
  createCheckout?(
    input: {
      subject: string
      planId: string
      chainId?: string
      successUrl: string
      cancelUrl: string
    },
    env: unknown,
  ): Promise<{ url: string }>
  createPortal?(
    input: { subject: string; customerId: string; returnUrl: string },
    env: unknown,
  ): Promise<{ url: string }>
  verifyWebhook?(request: Request, env: unknown): Promise<NormalizedBillingEvent[]>
}

export interface PlanSummary {
  plan: BillingTier
  definition: PlanDefinition
}
