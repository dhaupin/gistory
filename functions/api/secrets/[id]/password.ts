// POST /api/secrets/:id/password — re-wrap the file key under a new password.
//
// The caller proves it holds the file key with `keyCheck`; the old password is
// not required because the creator registry holds the key material. The server
// uses the version for optimistic concurrency.

import { constantTimeEqualHex, errorResponse, json, preflight, readJson } from '../../../_shared/sync'
import {
  isValidKeyCheck,
  isValidSecretId,
  isValidWrappedKey,
  readEntitlement,
} from '../../../_shared/secrets'
import {
  guardFlood,
  guardRoute,
  inspectBody,
  POLICIES,
  withBreaker,
} from '../../../_shared/guards'

export const onRequestOptions = async () => preflight()

interface PasswordRow {
  creator_subject: string
  status: string
  version: number
  key_check: string
  expires_at: number | null
}

export const onRequestPost = withBreaker(async (db, context) => {

  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const id = context.params?.id || ''
  if (!isValidSecretId(id)) return errorResponse('Invalid secret id')

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired secrets entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'secret-password',
    subject: entitlement.subject,
    policy: POLICIES.secretPassword,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const body = await readJson(context.request, 16_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const wrappedKey = typeof body.wrappedKey === 'string' ? body.wrappedKey.trim() : ''
  const keyCheck = typeof body.keyCheck === 'string' ? body.keyCheck.trim() : ''
  const passwordRequired = body.passwordRequired === 0 || body.passwordRequired === 1
    ? Number(body.passwordRequired)
    : -1
  const version = Number(body.version)
  if (!isValidWrappedKey(wrappedKey)) return errorResponse('Invalid wrapped key')
  if (!isValidKeyCheck(keyCheck)) return errorResponse('Invalid key check')
  if (passwordRequired !== 0 && passwordRequired !== 1) {
    return errorResponse('Invalid password flag')
  }
  if (!Number.isInteger(version) || version < 1) return errorResponse('Invalid version')

  const now = Date.now()
  const updated = await db
    .prepare(
      `UPDATE secrets
       SET wrapped_key = ?, password_required = ?, version = version + 1
       WHERE id = ? AND creator_subject = ? AND status = 'active'
         AND (expires_at IS NULL OR expires_at > ?)
         AND version = ? AND key_check = ?
       RETURNING version`,
    )
    .bind(wrappedKey, passwordRequired, id, entitlement.subject, now, version, keyCheck)
    .first<{ version: number }>()

  if (updated) return json({ id, version: Number(updated.version) })

  const row = await db
    .prepare(
      'SELECT creator_subject, status, version, key_check, expires_at FROM secrets WHERE id = ?',
    )
    .bind(id)
    .first<PasswordRow>()
  if (!row) return errorResponse('Unknown secret', 404)
  if (row.creator_subject !== entitlement.subject) {
    return errorResponse('This secret belongs to another subject', 403)
  }
  if (row.status !== 'active') return errorResponse('This secret is no longer active', 410)
  if (row.expires_at != null && Number(row.expires_at) <= now) {
    return errorResponse('This secret expired before it was opened', 410)
  }
  if (Number(row.version) !== version) {
    return errorResponse('Password changed on another device — refresh and try again', 409)
  }
  if (!constantTimeEqualHex(row.key_check, keyCheck)) return errorResponse('Wrong key check', 403)
  return errorResponse('Could not update the password', 409)
})
