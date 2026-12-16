// POST /api/passkey/register/verify — finish a registration and mint a session.
//
// Attestation is intentionally not trusted; the credential's public key is
// stored and every later login must sign a fresh challenge with its private
// key. Turnstile is required here when the deployment configures it, so a
// script cannot create passkeys without a human gesture.

import { errorResponse, json, preflight, readJson } from '../../../_shared/sync'
import { readEntitlement, verifyTurnstile } from '../../../_shared/secrets'
import {
  POLICIES,
  clientIp,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../../_shared/guards'
import {
  accountExists,
  accountIdFromSubject,
  consumePasskeyChallenge,
  consumePasskeyLinkCode,
  issuePasskeySession,
  passkeySubject,
  relyingParty,
  storePasskey,
  verifyRegistration,
} from '../../../_shared/passkeys'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const body = await readJson(context.request, 64_000)
    if (!body) return errorResponse('Invalid JSON body')
    const waf = inspectBody(body, { maxDataBytes: 0 })
    if (!waf.ok) return errorResponse(waf.reason, 400)

    const verdict = await guardRoute(db, {
      scope: 'passkey-verify',
      subject: scopedSubject('passkey', context.request),
      policy: POLICIES.passkeyVerify,
      request: context.request,
    })
    if (!verdict.ok) return verdict.response

    const challenge = await consumePasskeyChallenge(db, body.challengeId, 'register')
    if (!challenge) return errorResponse('Passkey challenge expired or invalid', 400)

    // A challenge bound to an account was minted only by an authenticated
    // account or a one-time link code. Verify requires that same bearer or
    // consumes the code, so the challenge carries the human proof and does not
    // need a second Turnstile. A new account still does.
    if (challenge.account_id) {
      if (context.request.headers.get('authorization')) {
        const entitlement = await readEntitlement(db, context.request)
        const linked = entitlement ? accountIdFromSubject(entitlement.subject) : null
        if (linked !== challenge.account_id) {
          return errorResponse('Passkey account does not match the challenge', 401)
        }
      } else {
        const linked = await consumePasskeyLinkCode(db, body.linkCode)
        if (linked !== challenge.account_id) {
          return errorResponse('Link code expired or invalid', 401)
        }
      }
      if (!(await accountExists(db, challenge.account_id))) {
        return errorResponse('Passkey account not found', 401)
      }
    } else {
      const ip = clientIp(context.request)
      if (!(await verifyTurnstile(context.env, body.turnstileToken, ip))) {
        return errorResponse('Turnstile verification failed', 403)
      }
    }

    const { rpId, origin } = relyingParty(context.request, context.env)
    const registration = await verifyRegistration(challenge, rpId, origin, body.credential)
    if (!registration) return errorResponse('Passkey registration could not be verified', 400)

    const label =
      typeof body.label === 'string' && body.label.trim() && body.label.trim().length <= 64
        ? body.label.trim()
        : null
    if (!(await storePasskey(db, registration, label, challenge.account_id))) {
      return errorResponse('This passkey is already registered', 409)
    }

    const accountId = challenge.account_id ?? registration.credentialId
    const session = await issuePasskeySession(db, registration.credentialId)
    return json({
      credentialId: registration.credentialId,
      subject: passkeySubject(accountId),
      sessionToken: session.token,
      expiresAt: session.expiresAt,
    })
  },
  { maxBodyBytes: 64_000 },
)
