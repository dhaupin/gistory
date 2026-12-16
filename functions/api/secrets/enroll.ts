// POST /api/secrets/enroll — a no-sync device asks for a secrets entitlement.
//
// Turnstile is the production gate. With no Turnstile secret configured (local
// dev, self-host), enrollment is allowed and the per-IP flood guard still runs.

import { errorResponse, json, preflight } from '../../_shared/sync'
import {
  issueEntitlement,
  tierFromProCode,
  verifyTurnstile,
} from '../../_shared/secrets'
import {
  POLICIES,
  clientIp,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../_shared/guards'
import { readJson, isValidDeviceId } from '../../_shared/sync'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const body = await readJson(context.request, 32_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
  if (!isValidDeviceId(deviceId)) return errorResponse('Invalid deviceId')

  const verdict = await guardRoute(db, {
    scope: 'secret-enroll',
    subject: scopedSubject(`device:${deviceId}`, context.request),
    policy: POLICIES.secretEnroll,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  const ip = clientIp(context.request)
  if (!(await verifyTurnstile(context.env, body.turnstileToken, ip))) {
    return errorResponse('Turnstile verification failed', 403)
  }

  const tier = tierFromProCode(body.proCode, context.env)
  if (!tier.ok) return errorResponse('Invalid pro code', 403)

  const issued = await issueEntitlement(db, `device:${deviceId}`, tier.tier)
  return json({
    token: issued.token,
    subject: issued.entitlement.subject,
    tier: issued.entitlement.tier,
    expiresAt: issued.entitlement.expiresAt,
    limits: issued.entitlement.limits,
  })
})
