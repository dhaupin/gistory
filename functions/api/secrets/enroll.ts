// POST /api/secrets/enroll — exchange a passkey session for a secrets
// entitlement.
//
// A passkey registration/login already proved possession of the credential's
// private key. This route never accepts a caller-chosen device id: the subject
// is derived from the passkey's account id, so knowing a device id cannot
// enroll or share someone else's secrets.

import { errorResponse, json, preflight, readJson } from '../../_shared/sync'
import { issueEntitlement, tierFromProCode } from '../../_shared/secrets'
import { grantManualPlan } from '../../../srv/billing/store'
import {
  POLICIES,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../_shared/guards'
import { consumePasskeySession, passkeySubject, readPasskey } from '../../_shared/passkeys'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const body = await readJson(context.request, 32_000)
    if (!body) return errorResponse('Invalid JSON body')
    const waf = inspectBody(body, { maxDataBytes: 0 })
    if (!waf.ok) return errorResponse(waf.reason, 400)

    const verdict = await guardRoute(db, {
      scope: 'secret-enroll',
      subject: scopedSubject('passkey', context.request),
      policy: POLICIES.secretEnroll,
      request: context.request,
    })
    if (!verdict.ok) return verdict.response

    // Validate the pro code before spending the one-use session: a typo must
    // not force another passkey prompt.
    const tier = tierFromProCode(body.proCode, context.env)
    if (!tier.ok) return errorResponse('Invalid pro code', 403)

    const credentialId = await consumePasskeySession(db, body.passkeyToken)
    if (!credentialId) return errorResponse('Passkey session expired or invalid', 401)
    const passkey = await readPasskey(db, credentialId)
    if (!passkey) return errorResponse('Unknown passkey', 401)

    const accountId = passkey.account_id || credentialId
    const subject = passkeySubject(accountId)
    if (tier.tier === 'pro') await grantManualPlan(db, subject, 'pro')
    const issued = await issueEntitlement(db, subject, tier.tier)
    return json({
      token: issued.token,
      subject: issued.entitlement.subject,
      tier: issued.entitlement.tier,
      expiresAt: issued.entitlement.expiresAt,
      limits: issued.entitlement.limits,
    })
  },
  { maxBodyBytes: 32_000 },
)
