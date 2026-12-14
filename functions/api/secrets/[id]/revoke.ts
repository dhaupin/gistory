// POST /api/secrets/:id/revoke — creator revoke; delete the payload now.

import { errorResponse, json, preflight } from '../../../_shared/sync'
import {
  deleteSecretPayload,
  isValidSecretId,
  readEntitlement,
  type SecretPayloadRow,
} from '../../../_shared/secrets'
import { POLICIES, guardRoute, withBreaker } from '../../../_shared/guards'

export const onRequestOptions = async () => preflight()

interface RevokeRow extends SecretPayloadRow {
  creator_subject: string
  status: string
}

export const onRequestPost = withBreaker(async (db, context) => {
  const id = context.params?.id || ''
  if (!isValidSecretId(id)) return errorResponse('Invalid secret id')

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired secrets entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'secret-revoke',
    subject: entitlement.subject,
    policy: POLICIES.secretRevoke,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  const row = await db
    .prepare('SELECT object_key, payload, size, creator_subject, status FROM secrets WHERE id = ?')
    .bind(id)
    .first<RevokeRow>()
  if (!row) return errorResponse('Unknown secret', 404)
  if (row.creator_subject !== entitlement.subject) {
    return errorResponse('This secret belongs to another subject', 403)
  }
  if (row.status === 'revoked') return json({ id, status: 'revoked' })

  await deleteSecretPayload(context.env, row)
  await db
    .prepare(
      `UPDATE secrets
       SET status = 'revoked', payload = NULL, payload_deleted_at = ?, version = version + 1
       WHERE id = ? AND creator_subject = ?`,
    )
    .bind(Date.now(), id, entitlement.subject)
    .run()

  return json({ id, status: 'revoked' })
})
