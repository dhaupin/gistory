// POST /api/passkey/login/options — mint a WebAuthn assertion challenge.
//
// A stored credential id narrows the browser prompt. With none, the browser may
// offer a discoverable passkey; the verify step still resolves the credential
// by the id the authenticator returns.

import { errorResponse, json, preflight, readJson } from '../../../_shared/sync'
import {
  POLICIES,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../../_shared/guards'
import {
  authenticationOptions,
  createPasskeyChallenge,
  isValidCredentialId,
  relyingParty,
} from '../../../_shared/passkeys'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const body = await readJson(context.request, 8_000)
    if (!body) return errorResponse('Invalid JSON body')
    const waf = inspectBody(body, { maxDataBytes: 0 })
    if (!waf.ok) return errorResponse(waf.reason, 400)

    const credentialId = body.credentialId
    if (credentialId !== undefined && !isValidCredentialId(credentialId)) {
      return errorResponse('Invalid credentialId')
    }

    const verdict = await guardRoute(db, {
      scope: 'passkey-options',
      subject: scopedSubject('passkey', context.request),
      policy: POLICIES.passkeyOptions,
      request: context.request,
    })
    if (!verdict.ok) return verdict.response

    const { rpId } = relyingParty(context.request, context.env)
    const challenge = await createPasskeyChallenge(
      db,
      'login',
      null,
      credentialId ?? null,
    )
    return json({
      challengeId: challenge.id,
      options: authenticationOptions(rpId, challenge.challenge, credentialId ?? null),
    })
  },
  { maxBodyBytes: 8_000 },
)
