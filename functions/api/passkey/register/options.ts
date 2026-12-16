// POST /api/passkey/register/options — mint a WebAuthn registration challenge.
//
// The challenge is single-use and expires in five minutes. Turnstile is checked
// on the verify step, where the user gesture has actually happened.

import { errorResponse, json, preflight, readJson } from '../../../_shared/sync'
import { readEntitlement } from '../../../_shared/secrets'
import {
  POLICIES,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../../_shared/guards'
import {
  accountExists,
  accountIdFromSubject,
  base64Url,
  createPasskeyChallenge,
  readPasskeyLinkCode,
  readAccountUserHandle,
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

    // An authenticated account adds another credential to itself. A link code
    // is the same operation on a second device; options binds the account to
    // the challenge, and verify consumes the code as its proof.
    let accountId: string | null = null
    let userHandle: string
    if (context.request.headers.get('authorization')) {
      const entitlement = await readEntitlement(db, context.request)
      const linked = entitlement ? accountIdFromSubject(entitlement.subject) : null
      if (!linked || !(await accountExists(db, linked))) {
        return errorResponse('Passkey account not found', 401)
      }
      accountId = linked
      const handle = await readAccountUserHandle(db, linked)
      if (!handle) return errorResponse('Passkey account not found', 401)
      userHandle = handle
    } else if (body.linkCode !== undefined) {
      if (typeof body.linkCode !== 'string') return errorResponse('Invalid link code')
      const linked = await readPasskeyLinkCode(db, body.linkCode)
      if (!linked || !(await accountExists(db, linked))) {
        return errorResponse('Link code expired or invalid', 401)
      }
      accountId = linked
      const handle = await readAccountUserHandle(db, linked)
      if (!handle) return errorResponse('Passkey account not found', 401)
      userHandle = handle
    } else {
      userHandle = base64Url(crypto.getRandomValues(new Uint8Array(32)))
    }

    const { rpId } = relyingParty(context.request, context.env)
    const challenge = await createPasskeyChallenge(db, 'register', userHandle, null, accountId)
    return json({
      challengeId: challenge.id,
      options: registrationOptions(rpId, challenge.challenge, userHandle),
    })
  },
  { maxBodyBytes: 8_000 },
)
