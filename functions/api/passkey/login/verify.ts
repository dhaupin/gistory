// POST /api/passkey/login/verify — verify an assertion and mint a session.
//
// The assertion signature covers authenticatorData + SHA-256(clientDataJSON),
// including the one-time challenge and RP id. The stored credential id is the
// only identity: no caller-chosen device id participates.

import { errorResponse, json, preflight, readJson } from '../../../_shared/sync'
import {
  POLICIES,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../../_shared/guards'
import {
  base64Url,
  consumePasskeyChallenge,
  passkeySubject,
  fromBase64Url,
  issuePasskeySession,
  readPasskey,
  relyingParty,
  touchPasskey,
  verifyAssertion,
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

    const challenge = await consumePasskeyChallenge(db, body.challengeId, 'login')
    if (!challenge) return errorResponse('Passkey challenge expired or invalid', 400)

    const credential = body.credential as { rawId?: unknown } | undefined
    const rawId = fromBase64Url(credential?.rawId)
    if (!rawId) return errorResponse('Invalid passkey credential', 400)
    const credentialId = base64Url(rawId)
    const passkey = await readPasskey(db, credentialId)
    if (!passkey) {
      // The client re-registers only for a missing row. A distinct code keeps
      // a bad assertion (401) from being mistaken for "this browser forgot the
      // credential" and creating a second account.
      return json({ error: 'Unknown passkey', code: 'unknown_passkey' }, 401)
    }

    const { rpId, origin } = relyingParty(context.request, context.env)
    const verified = await verifyAssertion(challenge, rpId, origin, body.credential, passkey)
    if (!verified) return errorResponse('Passkey assertion could not be verified', 401)

    await touchPasskey(db, credentialId, verified.signCount)
    const accountId = passkey.account_id || credentialId
    const session = await issuePasskeySession(db, credentialId)
    return json({
      credentialId,
      subject: passkeySubject(accountId),
      sessionToken: session.token,
      expiresAt: session.expiresAt,
    })
  },
  { maxBodyBytes: 64_000 },
)
