// GET /sync/pull?chain=&since=&deviceId=&limit= — return encrypted blobs
// written after `since` by other devices, plus the current chain head.

import {
  chainExists,
  errorResponse,
  isValidChainId,
  isValidDeviceId,
  json,
  preflight,
  serverSeq,
} from '../_shared/sync'
import { POLICIES, guardRoute, scopedSubject, withBreaker } from '../_shared/guards'

export const onRequestOptions = async () => preflight()

interface BlobRow {
  seq: number
  device_id: string
  data: string
  created_at: number
}

export const onRequestGet = withBreaker(async (db, context) => {
  const url = new URL(context.request.url)
  const chainId = (url.searchParams.get('chain') || '').trim()
  const deviceId = (url.searchParams.get('deviceId') || '').trim()

  const rawSince = Number(url.searchParams.get('since') || '0')
  const since = Number.isFinite(rawSince) && rawSince > 0 ? Math.floor(rawSince) : 0

  const rawLimit = Number(url.searchParams.get('limit') || '500')
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 1000)
    : 500

  if (!isValidChainId(chainId)) return errorResponse('Invalid chainId')
  if (!isValidDeviceId(deviceId)) return errorResponse('Invalid deviceId')

  // Throttled per device AND connecting IP. A device id is public in pull
  // rows, so a bare-id bucket would let a third party exhaust another device's
  // allowance; the IP is edge-set and not caller-chosen.
  const verdict = await guardRoute(db, {
    scope: 'pull',
    subject: scopedSubject(deviceId, context.request),
    policy: POLICIES.pull,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  if (!(await chainExists(db, chainId))) return errorResponse('Unknown sync chain', 404)

  // Read the head BEFORE the page and never return rows above it. A push that
  // lands between the two statements must be invisible to this response: the
  // client jumps its watermark to `serverSeq` on a short page, so a head read
  // afterwards would let it skip a blob it never received (data loss, not just
  // a delayed sync). The next pull sees anything above this head.
  const head = await serverSeq(db, chainId)
  const { results } = await db
    .prepare(
      `SELECT seq, device_id, data, created_at FROM blobs
       WHERE chain_id = ? AND seq > ? AND seq <= ? AND device_id <> ?
       ORDER BY seq ASC
       LIMIT ?`,
    )
    .bind(chainId, since, head, deviceId, limit)
    .all<BlobRow>()

  return json({
    blobs: (results || []).map(row => ({
      seq: Number(row.seq),
      deviceId: row.device_id,
      data: row.data,
      createdAt: Number(row.created_at) || 0,
    })),
    serverSeq: head,
  })
})
