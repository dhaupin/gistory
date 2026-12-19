// POST /api/secrets/session — a sync chain exchanges its write secret for a
// short-lived secrets entitlement. No new account is created.

import {
  chainExists,
  constantTimeEqualHex,
  errorResponse,
  getChainPushHash,
  hashWriteSecret,
  isValidChainId,
  isValidWriteSecret,
  json,
  preflight,
  readJson,
} from '../../_shared/sync'
import { issueEntitlement, tierFromProCode } from '../../_shared/secrets'
import { grantManualPlan } from '../../../srv/billing/store'
import {
  POLICIES,
  chargeFailure,
  guardRoute,
  inspectBody,
  scopedSubject,
  throttledResponse,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const body = await readJson(context.request, 32_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const chainId = typeof body.chainId === 'string' ? body.chainId.trim() : ''
  const writeSecret = typeof body.writeSecret === 'string' ? body.writeSecret.trim() : ''
  if (!isValidChainId(chainId)) return errorResponse('Invalid chainId')

  const verdict = await guardRoute(db, {
    scope: 'secret-session',
    subject: scopedSubject(`chain:${chainId}`, context.request),
    policy: POLICIES.secretSession,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  if (!(await chainExists(db, chainId))) return errorResponse('Unknown sync chain', 404)

  const storedHash = await getChainPushHash(db, chainId)
  if (!storedHash) return errorResponse('Chain write auth is missing', 500)
  if (!isValidWriteSecret(writeSecret)) {
    const budget = await chargeFailure(db, 'write-fail', chainId, POLICIES.writeFailures)
    if (!budget.ok) {
      return throttledResponse(
        budget.retryAfterMs,
        'Too many rejected write attempts — slow down and try again shortly.',
      )
    }
    return errorResponse('Missing or malformed write secret', 401)
  }
  if (!constantTimeEqualHex(await hashWriteSecret(writeSecret), storedHash)) {
    const budget = await chargeFailure(db, 'write-fail', chainId, POLICIES.writeFailures)
    if (!budget.ok) {
      return throttledResponse(
        budget.retryAfterMs,
        'Too many rejected write attempts — slow down and try again shortly.',
      )
    }
    return errorResponse('Wrong write secret', 403)
  }

  const tier = tierFromProCode(body.proCode, context.env)
  if (!tier.ok) return errorResponse('Invalid pro code', 403)

  const subject = `chain:${chainId}`
  if (tier.tier === 'pro') await grantManualPlan(db, subject, 'pro')
  const issued = await issueEntitlement(db, subject, tier.tier)
  return json({
    token: issued.token,
    subject: issued.entitlement.subject,
    tier: issued.entitlement.tier,
    expiresAt: issued.entitlement.expiresAt,
    limits: issued.entitlement.limits,
  })
})
