// POST /api/passkey/register/options — mint a WebAuthn registration challenge.
//
// The challenge is single-use and expires in five minutes. Turnstile is checked
// on the verify step, where the user gesture has actually happened.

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
  createPasskeyChallenge,
  registrationOptions,
  relyingParty,
} from '../../../_shared/passkeys'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const body = await readJson(context.request, 8_000)
    if (!body) return errorResponse('Invalid JSON body')
    const waf = inspectBody(body, { maxDataBytes: 0 })
    if (!waf.ok) return errorResponse(waf.reason, 400)

    const verdict = await guardRoute(db, {
      scope: 'passkey-options',
      subject: scopedSubject('passkey', context.request),
      policy: POLICIES.passkeyOptions,
      request: context.request,
    })
    if (!verdict.ok) return verdict.response

    const { rpId } = relyingParty(context.request, context.env)
    const userHandle = base64Url(crypto.getRandomValues(new Uint8Array(32)))
    const challenge = await createPasskeyChallenge(db, 'register', userHandle, null)
    return json({
      challengeId: challenge.id,
      options: registrationOptions(rpId, challenge.challenge, userHandle),
    })
  },
  { maxBodyBytes: 8_000 },
)
