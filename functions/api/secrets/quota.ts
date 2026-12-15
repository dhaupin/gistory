// GET /api/secrets/quota — the caller's plan and current usage.

import { errorResponse, json, preflight } from '../../_shared/sync'
import { readEntitlement, readUsage } from '../../_shared/secrets'
import {
  guardFlood,
  guardRoute,
  POLICIES,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestGet = withBreaker(async (db, context) => {

  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired secrets entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'secret-status',
    subject: entitlement.subject,
    policy: POLICIES.secretStatus,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  return json({
    subject: entitlement.subject,
    tier: entitlement.tier,
    limits: entitlement.limits,
    expiresAt: entitlement.expiresAt,
    usage: await readUsage(db, entitlement.subject),
  })
})
