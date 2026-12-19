// POST /api/secrets/upgrade — apply a pro code to an existing entitlement.
//
// This is the no-Turnstile path: the bearer token already proves the subject,
// so a code upgrade does not need a fresh single-use Turnstile token.

import { errorResponse, json, preflight, readJson } from '../../_shared/sync'
import {
  hashToken,
  limitsForTier,
  readEntitlement,
  tierFromProCode,
} from '../../_shared/secrets'
import { grantManualPlan } from '../../../srv/billing/store'
import {
  guardFlood,
  guardRoute,
  inspectBody,
  POLICIES,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {

  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Unauthorized', 401)

  const verdict = await guardRoute(db, {
    scope: 'secret-upgrade',
    subject: entitlement.subject,
    policy: POLICIES.secretEnroll,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const body = await readJson(context.request, 32_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const code = body.proCode
  const tier = tierFromProCode(code, context.env)
  if (!tier.ok || tier.tier !== 'pro') return errorResponse('Invalid pro code', 403)

  await grantManualPlan(db, entitlement.subject, 'pro')

  const header = context.request.headers.get('authorization') || ''
  const tokenHash = await hashToken(header.slice(7).trim())
  await db
    .prepare('UPDATE secret_entitlements SET tier = ?, last_seen = ? WHERE token_hash = ?')
    .bind('pro', Date.now(), tokenHash)
    .run()

  return json({
    tier: 'pro',
    limits: limitsForTier('pro'),
    subject: entitlement.subject,
    expiresAt: entitlement.expiresAt,
  })
})
