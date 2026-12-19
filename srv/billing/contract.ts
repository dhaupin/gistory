// Provider-neutral gateway contract.
//
// This module is the part another product (Railyard, a fork, a future
// provider) can lift without carrying Gistory's routes, UI, or subject
// conventions. An adapter is data plus optional methods; the descriptor is the
// machine-readable answer a client uses to decide which actions to offer.

import type { PlanOffer } from './plans'
import type { BillingAdapter, BillingAdapterMode, BillingEventType } from './types'

export type BillingCapability = 'manual' | 'checkout' | 'portal' | 'webhook'

export interface BillingDescriptor {
  id: string
  mode: BillingAdapterMode
  capabilities: BillingCapability[]
  events: BillingEventType[]
  plans: PlanOffer[]
}

/** Derive the public descriptor from what the adapter can actually do. */
export function describeBillingAdapter(
  adapter: BillingAdapter,
  env: unknown,
): BillingDescriptor {
  const capabilities = new Set<BillingCapability>(adapter.capabilities ?? [])
  if (adapter.mode === 'manual') capabilities.add('manual')
  if (adapter.createCheckout) capabilities.add('checkout')
  if (adapter.createPortal) capabilities.add('portal')
  if (adapter.verifyWebhook) capabilities.add('webhook')
  return {
    id: adapter.id,
    mode: adapter.mode,
    capabilities: [...capabilities],
    events: adapter.events ?? [],
    plans: adapter.plans(env),
  }
}
