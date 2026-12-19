// GET /api/billing/status — the caller's current plan, source, and limits.

import { errorResponse, json, preflight } from '../../_shared/sync'
import { readEntitlement } from '../../_shared/secrets'
import { guardFlood, guardRoute, POLICIES, withBreaker } from '../../_shared/guards'
import { planLimitsForTier } from '../../../srv/billing/plans'
import { createBillingGateway } from '../../../srv/billing/service'
import { selectBillingAdapter } from '../../../adapters/billing'

export const onRequestOptions = async () => preflight()

export const onRequestGet = withBreaker(async (db, context) => {
  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'billing-status',
    subject: entitlement.subject,
    policy: POLICIES.billingStatus,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const adapter = selectBillingAdapter(context.env)
  if (!adapter) return errorResponse('Billing adapter is not configured', 503)
  const gateway = createBillingGateway({ db, adapter, env: context.env })
  const state = await gateway.status(entitlement.subject, entitlement.tier)
  const descriptor = gateway.descriptor()

  return json({
    subject: state.subject,
    tier: state.tier,
    plan: state.tier,
    grantedPlan: state.grantedPlan,
    source: state.source,
    status: state.status,
    currentPeriodEnd: state.currentPeriodEnd,
    limits: planLimitsForTier(state.tier),
    billing: {
      mode: descriptor.mode,
      adapter: descriptor.id,
      capabilities: descriptor.capabilities,
      events: descriptor.events,
      linked: Boolean(state.link?.externalCustomerId),
    },
  })
})
