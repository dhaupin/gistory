// POST /api/passkey/link/code — mint a one-time code for adding a passkey on
// another device.
//
// The code is a short-lived bearer for exactly one registration challenge, not
// an account session: options binds it to a registration challenge, and
// /api/passkey/register/verify consumes it while adding one credential. The relay stores
// its SHA-256, never the code.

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
  issuePasskeyLinkCode,
} from '../../../_shared/passkeys'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const body = await readJson(context.request, 8_000)
    if (!body) return errorResponse('Invalid JSON body')
    const waf = inspectBody(body, { maxDataBytes: 0 })
    if (!waf.ok) return errorResponse(waf.reason, 400)

    const verdict = await guardRoute(db, {
      scope: 'passkey-link',
      subject: scopedSubject('passkey-link', context.request),
      policy: POLICIES.passkeyLink,
      request: context.request,
    })
    if (!verdict.ok) return verdict.response

    const entitlement = await readEntitlement(db, context.request)
    const accountId = entitlement ? accountIdFromSubject(entitlement.subject) : null
    if (!accountId || !(await accountExists(db, accountId))) {
      return errorResponse('Passkey account not found', 401)
    }

    const issued = await issuePasskeyLinkCode(db, accountId)
    return json({ code: issued.code, expiresAt: issued.expiresAt })
  },
  { maxBodyBytes: 8_000 },
)
