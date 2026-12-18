// /sync/subscribe — wake targets for background sync (rollout step 3,
// labs/prd-sync.md). Stores where the relay should later send the SILENT
// pings; no fan-out happens in this step, so while the table fills, no
// device is ever woken and nothing changes for any user.
//
//   GET    /sync/subscribe                      → push wiring state (step 4
//                                                 will add the VAPID public
//                                                 key here)
//   POST   /sync/subscribe { chainId, deviceId, writeSecret, endpoint,
//                            keys{p256dh,auth} }  → upsert the wake target
//   DELETE /sync/subscribe { chainId, deviceId, writeSecret, endpoint }
//                                              → forget one wake target
//
// POST and DELETE require the chain's write secret. A wake target is a
// durable capability on a public chain id: without the secret, anyone who
// knows the id could register an allowed push-service endpoint, receive the
// silent wake metadata, and fill the 100-target cap. The secret is the same
// membership capability the handshake and push routes use. The app never
// creates a secretless token, and a caller without one can read but cannot
// enable background wake.
//
// What this route deliberately does NOT do:
//   • interpret `endpoint` beyond shape. It is an opaque URL minted by the
//     push service (FCM/autopush); the relay checks it is https, bounded, and
//     on an allowed push-service host — the host allow-list is what stops a
//     caller from aiming the relay's wake egress at an arbitrary host
//     (dhaupin/gistory#55).

import {
  errorResponse,
  chainExists,
  constantTimeEqualHex,
  getChainPushHash,
  hashWriteSecret,
  isValidChainId,
  isValidDeviceId,
  isValidWriteSecret,
  json,
  preflight,
  readJson,
  type D1Database,
} from '../_shared/sync'
import {
  POLICIES,
  chargeFailure,
  guardRoute,
  inspectBody,
  scopedSubject,
  throttledResponse,
  withBreaker,
} from '../_shared/guards'
import { vapidFromEnv, isAllowedPushEndpoint } from '../_shared/push-fanout'

const ENDPOINT_MAX_CHARS = 1024
/**
 * A chain cannot legitimately need more wake targets than fan-out will ever
 * address in one round (sendFanOut uses LIMIT 50). The cap leaves headroom
 * for a handful of browsers per device while bounding growth even when a
 * write-secret holder misbehaves.
 */
const MAX_WAKE_TARGETS_PER_CHAIN = 100
// Key material is bounded by the regex in isValidPushKey (16..256 chars); no
// separate constant is needed, keep the endpoint cap as the only literal.

/**
 * Push endpoints are https URLs handed out by a push service (FCM/autopush).
 * Beyond the https + length shape, the HOST must be an allowed push service
 * (`isAllowedPushEndpoint`) — a bare "https URL" check let a caller aim the
 * relay's wake egress at any host (the SSRF surface of dhaupin/gistory#55).
 */
function isValidEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  if (endpoint.length > ENDPOINT_MAX_CHARS || endpoint.length < 12) return false
  return isAllowedPushEndpoint(endpoint)
}

/** Both Web Push client keys arrive base64url and are bounded, never parsed. */
function isValidPushKey(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,256}$/.test(value)
}

/**
 * Refuse a wake-target write unless the caller presents the chain's write
 * secret. A missing or wrong secret is charged to the chain's write-fail
 * budget, exactly like push/attach, so omitting the field is not free.
 */
async function writeAuthRefusal(
  db: D1Database,
  chainId: string,
  secret: unknown,
): Promise<Response | null> {
  if (!(await chainExists(db, chainId))) {
    return errorResponse('Unknown sync chain — run handshake first', 409)
  }
  const storedHash = await getChainPushHash(db, chainId)
  if (!storedHash) return errorResponse('Chain write auth is missing', 500)
  if (!isValidWriteSecret(secret)) {
    const budget = await chargeFailure(db, 'write-fail', chainId, POLICIES.writeFailures)
    if (!budget.ok) {
      return throttledResponse(
        budget.retryAfterMs,
        'Too many rejected write attempts — slow down and try again shortly.',
      )
    }
    return errorResponse('Missing or malformed write secret', 401)
  }
  if (!constantTimeEqualHex(await hashWriteSecret(secret), storedHash)) {
    const budget = await chargeFailure(db, 'write-fail', chainId, POLICIES.writeFailures)
    if (!budget.ok) {
      return throttledResponse(
        budget.retryAfterMs,
        'Too many rejected write attempts — slow down and try again shortly.',
      )
    }
    return errorResponse('Wrong write secret — this device cannot write to the chain', 403)
  }
  return null
}

export const onRequestOptions = async () => preflight()

// --- GET: wiring state -------------------------------------------------------
//
// Honest by construction: groups… `enabled` flips to true only when BOTH
// VAPID keys are configured in the relay environment, at which point the
// public key (which is public!) rides along for `pushManager.subscribe`. A
// relay without keys answers `enabled: false` and the Settings row says so.

export const onRequestGet = withBreaker(async (_db, context) => {
  const config = vapidFromEnv(context.env)
  return json({
    enabled: config != null,
    publicKey: config ? config.publicKey : null,
  })
})

// --- POST: store/update a wake target ----------------------------------------

export const onRequestPost = withBreaker(async (db, context) => {
  const body = await readJson(context.request)
  if (!body) return errorResponse('Invalid JSON body')

  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const chainId = typeof body.chainId === 'string' ? body.chainId.trim() : ''
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
  const writeSecret = body.writeSecret
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : ''

  const keys = body.keys && typeof body.keys === 'object' ? body.keys : body
  const p256dh = keys && typeof (keys as Record<string, unknown>).p256dh === 'string' ? (keys as Record<string, string>).p256dh : ''
  const auth = keys && typeof (keys as Record<string, unknown>).auth === 'string' ? (keys as Record<string, string>).auth : ''

  if (!isValidChainId(chainId)) return errorResponse('Invalid chainId')
  if (!isValidDeviceId(deviceId)) return errorResponse('Invalid deviceId')
  if (!isValidEndpoint(endpoint)) return errorResponse('Invalid push endpoint')
  if (!isValidPushKey(p256dh)) return errorResponse('Invalid p256dh key')
  if (!isValidPushKey(auth)) return errorResponse('Invalid auth key')

  const verdict = await guardRoute(db, {
    scope: 'handshake',
    subject: scopedSubject(deviceId, context.request),
    policy: POLICIES.handshake,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  const authRefusal = await writeAuthRefusal(db, chainId, writeSecret)
  if (authRefusal) return authRefusal

  const targetCount = await db
    .prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE chain_id = ?')
    .bind(chainId)
    .first<{ n: number }>()
  if (Number(targetCount?.n) >= MAX_WAKE_TARGETS_PER_CHAIN) {
    const existing = await db
      .prepare('SELECT chain_id FROM push_subscriptions WHERE endpoint = ?')
      .bind(endpoint)
      .first<{ chain_id: string }>()
    // Only a refresh of a row ALREADY on this chain is allowed at the cap.
    // Moving an endpoint in from another chain would grow the capped chain.
    if (!existing || existing.chain_id !== chainId) {
      return errorResponse('This chain has too many wake targets', 409)
    }
  }

  // One row per ENDPOINT (the push service's handle): re-subscribing the same
  // browser to a different chain MOVES the row — a device that migrates to a
  // fresh chain must not keep accumulating wake targets. The key pair and
  // last_seen are refreshed either way.
  await db
    .prepare(
      `INSERT INTO push_subscriptions (chain_id, device_id, endpoint, p256dh, auth, created_at, last_seen)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         chain_id = excluded.chain_id,
         device_id = excluded.device_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         last_seen = excluded.last_seen`,
    )
    .bind(chainId, deviceId, endpoint, p256dh, auth, Date.now(), Date.now())
    .run()

  return json({ ok: true, chainId, deviceId, endpoint })
})

// --- DELETE: forget a wake target --------------------------------------------

export const onRequestDelete = withBreaker(async (db, context) => {
  const body = await readJson(context.request)
  if (!body) return errorResponse('Invalid JSON body')

  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const chainId = typeof body.chainId === 'string' ? body.chainId.trim() : ''
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
  const writeSecret = body.writeSecret
  const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : ''

  if (!isValidChainId(chainId)) return errorResponse('Invalid chainId')
  if (!isValidDeviceId(deviceId)) return errorResponse('Invalid deviceId')
  if (!isValidEndpoint(endpoint)) return errorResponse('Invalid push endpoint')

  const verdict = await guardRoute(db, {
    scope: 'handshake',
    subject: scopedSubject(deviceId, context.request),
    policy: POLICIES.handshake,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  const authRefusal = await writeAuthRefusal(db, chainId, writeSecret)
  if (authRefusal) return authRefusal

  // The caller must own the row: deleting requires matching the chain whose
  // write secret was presented, the endpoint, and the device that created it.
  // The chain predicate matters because one browser can hold membership in two
  // chains; a secret for one must not remove the other chain's wake target.
  await db
    .prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND device_id = ? AND chain_id = ?')
    .bind(endpoint, deviceId, chainId)
    .run()

  return json({ ok: true })
})
