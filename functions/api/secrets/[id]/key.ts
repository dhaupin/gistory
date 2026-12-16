// GET /api/secrets/:id/key — wrapped-key metadata. No payload, no burn.

import { errorResponse, json, preflight } from '../../../_shared/sync'
import { isValidSecretId } from '../../../_shared/secrets'
import { POLICIES, guardRoute, scopedSubject, withBreaker } from '../../../_shared/guards'

export const onRequestOptions = async () => preflight()

interface KeyRow {
  wrapped_key: string
  password_required: number
  version: number
  size: number
  status: string
  expires_at: number | null
}

export const onRequestGet = withBreaker(async (db, context) => {
  const id = context.params?.id || ''
  if (!isValidSecretId(id)) return errorResponse('Invalid secret id')

  const verdict = await guardRoute(db, {
    scope: 'secret-key',
    // The id is public in the share link, so bind the bucket to the edge IP.
    subject: scopedSubject(id, context.request),
    policy: POLICIES.secretKey,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  const row = await db
    .prepare(
      'SELECT wrapped_key, password_required, version, size, status, expires_at FROM secrets WHERE id = ?',
    )
    .bind(id)
    .first<KeyRow>()
  if (!row) return errorResponse('Unknown secret', 404)

  const now = Date.now()
  if (row.status !== 'active') return errorResponse('This secret is no longer available', 410)
  if (row.expires_at != null && Number(row.expires_at) <= now) {
    return errorResponse('This secret expired before it was opened', 410)
  }

  return json({
    wrappedKey: row.wrapped_key,
    passwordRequired: Number(row.password_required) === 1,
    version: Number(row.version) || 1,
    size: Number(row.size) || 0,
    expiresAt: row.expires_at == null ? null : Number(row.expires_at),
    status: 'active',
  })
})
