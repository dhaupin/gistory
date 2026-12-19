// GET /api/billing/status — the caller's current plan, source, and limits.

import { errorResponse, json, preflight } from '../../_shared/sync'
import { readEntitlement } from '../../_shared/secrets'
import { guardFlood, guardRoute, POLICIES, withBreaker } from '../../_shared/guards'
import { getPlanGrant, resolveTier } from '../../../srv/billing/store'
import { planLimitsForTier } from '../../../srv/billing/plans'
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

  const grant = await getPlanGrant(db, entitlement.subject)
  const tier = await resolveTier(db, entitlement.subject, entitlement.tier)
  const adapter = selectBillingAdapter(context.env)

  return json({
    subject: entitlement.subject,
    tier,
    plan: tier,
    grantedPlan: grant?.plan ?? null,
    source: grant?.source ?? 'default',
    status: grant?.status ?? 'active',
    currentPeriodEnd: grant?.currentPeriodEnd ?? null,
    limits: planLimitsForTier(tier),
    billing: {
      mode: adapter?.mode ?? 'none',
      adapter: adapter?.id ?? null,
    },
  })
})
