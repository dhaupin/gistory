// POST /api/secrets — create a one-time secret.
//
// The body is the opaque encrypted GSEC1 container. Metadata rides headers so
// the ciphertext is never parsed as JSON. The server stores the wrapped file
// key and a key-check verifier, but never the URL key, the file key, or the
// password.

import { errorResponse, json, preflight } from '../../_shared/sync'
import {
  D1_PAYLOAD_MAX_BYTES,
  MAX_SECRET_BODY_BYTES,
  SECRET_ENVELOPE_OVERHEAD,
  checkCreateQuota,
  deleteSecretPayload,
  isValidKeyCheck,
  isValidWrappedKey,
  newSecretId,
  parseExpiresAt,
  putSecretPayload,
  readEntitlement,
  recordSecretUsage,
  secretsBucket,
} from '../../_shared/secrets'
import {
  guardFlood,
  guardRoute,
  POLICIES,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(
  async (db, context) => {
    const flood = await guardFlood(db, context.request)
    if (!flood.ok) return flood.response

    const entitlement = await readEntitlement(db, context.request)
    if (!entitlement) return errorResponse('Missing or expired secrets entitlement', 401)

    const verdict = await guardRoute(db, {
      scope: 'secret-create',
      subject: entitlement.subject,
      policy: POLICIES.secretCreate,
      request: context.request,
      skipFlood: true,
    })
    if (!verdict.ok) return verdict.response

    const keyCheck = (context.request.headers.get('x-gistry-key-check') || '').trim()
    const wrappedKey = (context.request.headers.get('x-gistry-wrapped-key') || '').trim()
    const passwordFlag = (context.request.headers.get('x-gistry-password') || '0').trim()
    if (!isValidKeyCheck(keyCheck)) return errorResponse('Invalid key check')
    if (!isValidWrappedKey(wrappedKey)) return errorResponse('Invalid wrapped key')
    if (passwordFlag !== '0' && passwordFlag !== '1') return errorResponse('Invalid password flag')

    const expires = parseExpiresAt(context.request.headers.get('x-gistry-expires-at'))
    if (!expires.ok) return errorResponse('Invalid expiry')

    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await context.request.arrayBuffer())
    } catch {
      return errorResponse('Could not read the encrypted payload')
    }
    if (bytes.byteLength === 0) return errorResponse('Missing encrypted payload')
    if (bytes.byteLength > MAX_SECRET_BODY_BYTES) {
      return errorResponse('Encrypted payload is too large', 413)
    }
    if (bytes.byteLength > entitlement.limits.totalBytes + SECRET_ENVELOPE_OVERHEAD) {
      return errorResponse('This secret is larger than your plan allows', 413)
    }
    if (!secretsBucket(context.env) && bytes.byteLength > D1_PAYLOAD_MAX_BYTES) {
      return errorResponse(
        'This deployment stores secrets in D1; configure GISTRY_SECRETS (R2) for payloads over 1 MB',
        413,
      )
    }

    const requestedId = (context.request.headers.get('x-gistry-secret-id') || '').trim()
    if (requestedId && !/^[A-Za-z0-9_-]{16,64}$/.test(requestedId)) {
      return errorResponse('Invalid secret id')
    }
    const id = requestedId || newSecretId()
    const existing = await db
      .prepare(
        `SELECT creator_subject, size, expires_at, version, key_check, wrapped_key,
                password_required, status
         FROM secrets WHERE id = ?`,
      )
      .bind(id)
      .first()
    if (existing) {
      // A lost create response is retried with the same client id. Replay the
      // metadata only when the same creator proves the same file key; a
      // different subject, key, or non-active row must never be adopted.
      if (
        existing.creator_subject === entitlement.subject &&
        existing.key_check === keyCheck &&
        existing.wrapped_key === wrappedKey &&
        Number(existing.password_required) === (passwordFlag === '1' ? 1 : 0) &&
        Number(existing.size) === bytes.byteLength &&
        (existing.expires_at == null ? null : Number(existing.expires_at)) === expires.value &&
        existing.status === 'active' &&
        (existing.expires_at == null || Number(existing.expires_at) > Date.now())
      ) {
        return json(
          {
            id,
            size: Number(existing.size) || bytes.byteLength,
            expiresAt: existing.expires_at == null ? null : Number(existing.expires_at),
            version: Number(existing.version) || 1,
            tier: entitlement.tier,
            limits: entitlement.limits,
          },
          200,
        )
      }
      return errorResponse('Secret id already exists', 409)
    }
    const quota = await checkCreateQuota(
      db,
      entitlement.subject,
      entitlement.limits,
      bytes.byteLength,
    )
    if (quota) return quota
    const stored = await putSecretPayload(context.env, id, bytes)
    const createdAt = Date.now()

    let metadataInserted = false
    try {
      await db
        .prepare(
          `INSERT INTO secrets
             (id, object_key, payload, size, key_check, wrapped_key, password_required,
              creator_subject, status, version, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?)`,
        )
        .bind(
          id,
          stored.objectKey,
          stored.payload,
          bytes.byteLength,
          keyCheck,
          wrappedKey,
          passwordFlag === '1' ? 1 : 0,
          entitlement.subject,
          createdAt,
          expires.value,
        )
        .run()
      metadataInserted = true
      await recordSecretUsage(db, entitlement.subject, bytes.byteLength, createdAt)
    } catch (err) {
      // The metadata row and its ledger charge are one admission: do not keep
      // a row whose create never spent the daily budget.
      if (metadataInserted) {
        try {
          await db.prepare('DELETE FROM secrets WHERE id = ?').bind(id).run()
        } catch {
          /* Best effort; the sweep can still remove the payload. */
        }
      }
      try {
        await deleteSecretPayload(context.env, {
          object_key: stored.objectKey,
          payload: stored.payload,
          size: bytes.byteLength,
        })
      } catch {
        /* Best effort; the R2 orphan sweep removes any remaining object. */
      }
      throw err
    }

    return json(
      {
        id,
        size: bytes.byteLength,
        expiresAt: expires.value,
        version: 1,
        tier: entitlement.tier,
        limits: entitlement.limits,
      },
      201,
    )
  },
  { maxBodyBytes: MAX_SECRET_BODY_BYTES },
)
