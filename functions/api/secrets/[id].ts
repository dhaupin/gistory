// DELETE /api/secrets/:id — remove the creator's metadata record and payload.

import { errorResponse, json, preflight } from '../../_shared/sync'
import {
  deleteSecretPayload,
  isValidSecretId,
  readEntitlement,
  type SecretPayloadRow,
} from '../../_shared/secrets'
import {
  guardFlood,
  guardRoute,
  POLICIES,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

interface DeleteRow extends SecretPayloadRow {
  creator_subject: string
}

export const onRequestDelete = withBreaker(async (db, context) => {

  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const id = context.params?.id || ''
  if (!isValidSecretId(id)) return errorResponse('Invalid secret id')

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired secrets entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'secret-revoke',
    subject: entitlement.subject,
    policy: POLICIES.secretRevoke,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const row = await db
    .prepare('SELECT object_key, payload, size, creator_subject FROM secrets WHERE id = ?')
    .bind(id)
    .first<DeleteRow>()
  if (!row) return errorResponse('Unknown secret', 404)
  if (row.creator_subject !== entitlement.subject) {
    return errorResponse('This secret belongs to another subject', 403)
  }

  // Remove the metadata row FIRST. If that fails, the payload is still there
  // and the delete can be retried; the reverse order left an ACTIVE row whose
  // bytes were already gone, so a claim answered 500 forever. A payload-delete
  // failure after the row is gone is an R2 orphan, which the sweep reclaims.
  await db
    .prepare('DELETE FROM secrets WHERE id = ? AND creator_subject = ?')
    .bind(id, entitlement.subject)
    .run()
  try {
    await deleteSecretPayload(context.env, row)
  } catch {
    /* metadata is gone; the orphan sweep reclaims the object */
  }
  return json({ ok: true })
})
