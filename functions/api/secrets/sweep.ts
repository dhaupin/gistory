// POST /api/secrets/sweep — delete payload bytes after a claim lease or expiry.
//
// Pages Functions have no scheduled event, so the daily maintenance job (or a
// cron Worker) calls this with GISTRY_MAINTENANCE_TOKEN. Rows are retained as
// creator tombstones; only bytes are deleted.

import { errorResponse, json, preflight } from '../../_shared/sync'
import {
  SECRET_LEASE_MS,
  deleteSecretPayload,
  maintenanceTokenOk,
  type SecretPayloadRow,
} from '../../_shared/secrets'
import { withBreaker } from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  if (!maintenanceTokenOk(context.request, context.env)) {
    return errorResponse('Not found', 404)
  }

  const now = Date.now()
  const leaseCutoff = now - SECRET_LEASE_MS
  const { results } = await db
    .prepare(
      `SELECT id, object_key, payload, size
       FROM secrets
       WHERE payload_deleted_at IS NULL
         AND (
           (status = 'claimed' AND claimed_at IS NOT NULL AND claimed_at < ?)
           OR (status = 'active' AND expires_at IS NOT NULL AND expires_at < ?)
           OR status = 'revoked'
         )
       LIMIT 100`,
    )
    .bind(leaseCutoff, now)
    .all<SecretPayloadRow & { id: string }>()

  for (const row of results || []) {
    await deleteSecretPayload(context.env, row)
    await db
      .prepare(
        `UPDATE secrets
         SET payload = NULL, payload_deleted_at = ?,
             status = CASE WHEN status = 'active' THEN 'expired' ELSE status END
         WHERE id = ?`,
      )
      .bind(now, row.id)
      .run()
  }

  await db.prepare('DELETE FROM secret_entitlements WHERE expires_at < ?').bind(now).run()

  return json({ ok: true, processed: (results || []).length })
})
