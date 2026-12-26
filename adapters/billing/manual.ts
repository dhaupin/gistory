import { PLAN_OFFERS } from '../../srv/billing/plans'
import type { BillingAdapter } from '../../srv/billing/types'

/**
 * The self-host and admin adapter. Codes are grants, not a parallel billing
 * system: the route that accepts a code writes a `manual` plan grant.
 */
export const manualBillingAdapter: BillingAdapter = {
  id: 'manual',
  mode: 'manual',
  capabilities: ['manual'],
  events: [],
  plans: () => PLAN_OFFERS.filter(offer => !offer.founder),
}
