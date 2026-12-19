import { PLAN_OFFERS } from '../../srv/billing/plans'
import type { BillingAdapter } from '../../srv/billing/types'

/** Billing is deliberately off: the app stays free and no checkout is offered. */
export const noBillingAdapter: BillingAdapter = {
  id: 'none',
  mode: 'none',
  capabilities: [],
  events: [],
  plans: () => PLAN_OFFERS.filter(offer => offer.plan === 'free'),
}
