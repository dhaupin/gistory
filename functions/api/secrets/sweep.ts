// POST /api/secrets/sweep — delete payload bytes after a claim lease or expiry.
//
// Pages Functions have no scheduled event, so the daily maintenance job (or a
// cron Worker) calls this with GISTRY_MAINTENANCE_TOKEN. Rows are retained as
// creator tombstones; only bytes are deleted.

import { errorResponse, json, preflight, type D1Database } from '../../_shared/sync'
import {
  SECRET_LEASE_MS,
  SECRET_USAGE_RETENTION_MS,
  deleteSecretPayload,
  maintenanceTokenOk,
  secretsBucket,
  type R2ListedObject,
  type SecretPayloadRow,
} from '../../_shared/secrets'
import { withBreaker } from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

const ORPHAN_GRACE_MS = 60_000

function uploadedMs(object: R2ListedObject): number {
  if (object.uploaded instanceof Date) return object.uploaded.getTime()
  if (typeof object.uploaded === 'string') return Date.parse(object.uploaded) || 0
  return 0
}

/**
 * R2 objects are written before their D1 row. A create that dies between the
 * two leaves bytes no row references; the metadata write is best-effort
 * cleaned inline, so this pass catches the crash/kill cases. The grace window
 * keeps an in-flight create from being swept out from under itself.
 */
async function sweepOrphans(
  db: D1Database,
  env: unknown,
  now: number,
): Promise<{ deleted: number; more: boolean }> {
  const bucket = secretsBucket(env)
  if (!bucket?.list) return { deleted: 0, more: false }

  let deleted = 0
  let cursor: string | undefined
  for (let page = 0; page < 200; page++) {
    const listed = await bucket.list({ prefix: 'secrets/', cursor, limit: 500 })
    for (const object of listed.objects || []) {
      const uploaded = uploadedMs(object)
      if (!uploaded || now - uploaded < ORPHAN_GRACE_MS) continue
      const row = await db.prepare('SELECT 1 FROM secrets WHERE object_key = ?').bind(object.key).first()
      if (row) continue
      await bucket.delete(object.key)
      deleted++
    }
    if (!listed.truncated) return { deleted, more: false }
    cursor = listed.cursor
    if (!cursor) return { deleted, more: false }
  }
  return { deleted, more: true }
}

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
    // Tombstone the row BEFORE deleting bytes. If the metadata update fails,
    // the row (and its bytes) stay intact for the next sweep; the old order
    // deleted first, so a failed update left an active row with no payload.
    await db
      .prepare(
        // Clear object_key with the payload: the row is a tombstone now, and
        // if the object delete below fails, no row references the object so
        // the orphan pass can reclaim it instead of treating it as live.
        `UPDATE secrets
         SET payload = NULL, payload_deleted_at = ?, object_key = '',
             status = CASE WHEN status = 'active' THEN 'expired' ELSE status END
         WHERE id = ?`,
      )
      .bind(now, row.id)
      .run()
    try {
      await deleteSecretPayload(context.env, row)
    } catch {
      /* tombstoned; the orphan pass reclaims an object left behind */
    }
  }

  await db.prepare('DELETE FROM secret_entitlements WHERE expires_at < ?').bind(now).run()
  await db
    .prepare('DELETE FROM secret_usage WHERE created_at < ?')
    .bind(now - SECRET_USAGE_RETENTION_MS)
    .run()

  const orphans = await sweepOrphans(db, context.env, now)
  return json({ ok: true, processed: (results || []).length, orphans: orphans.deleted, more: orphans.more })
})
