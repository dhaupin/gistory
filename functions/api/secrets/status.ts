// POST /api/secrets/status — creator status for a bounded list of ids.

import { errorResponse, json, preflight, readJson } from '../../_shared/sync'
import { isValidSecretId, readEntitlement } from '../../_shared/secrets'
import {
  guardFlood,
  guardRoute,
  inspectBody,
  POLICIES,
  withBreaker,
} from '../../_shared/guards'

export const onRequestOptions = async () => preflight()

interface StatusRow {
  id: string
  status: string
  version: number
  size: number
  created_at: number
  expires_at: number | null
  password_required: number
  claimed_at: number | null
  claim_ip: string | null
  claim_ua: string | null
  claim_country: string | null
  views: number
}

export const onRequestPost = withBreaker(async (db, context) => {

  const flood = await guardFlood(db, context.request)
  if (!flood.ok) return flood.response

  const entitlement = await readEntitlement(db, context.request)
  if (!entitlement) return errorResponse('Missing or expired secrets entitlement', 401)

  const verdict = await guardRoute(db, {
    scope: 'secret-status',
    subject: entitlement.subject,
    policy: POLICIES.secretStatus,
    request: context.request,
    skipFlood: true,
  })
  if (!verdict.ok) return verdict.response

  const body = await readJson(context.request, 64_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const ids = Array.isArray(body.ids)
    // 99 ids plus the creator subject stay inside D1's 100-parameter cap.
    ? body.ids.filter((id: unknown) => isValidSecretId(id)).slice(0, 99)
    : []
  if (!ids.length) return json({ secrets: [] })

  const placeholders = ids.map(() => '?').join(', ')
  const { results } = await db
    .prepare(
      `SELECT id, status, version, size, created_at, expires_at, password_required,
              claimed_at, claim_ip, claim_ua, claim_country, views
       FROM secrets
       WHERE creator_subject = ? AND id IN (${placeholders})`,
    )
    .bind(entitlement.subject, ...ids)
    .all<StatusRow>()

  const now = Date.now()
  return json({
    secrets: (results || []).map(row => ({
      id: row.id,
      status:
        row.status === 'active' && row.expires_at != null && Number(row.expires_at) <= now
          ? 'expired'
          : row.status,
      version: Number(row.version) || 1,
      size: Number(row.size) || 0,
      createdAt: Number(row.created_at) || 0,
      expiresAt: row.expires_at == null ? null : Number(row.expires_at),
      passwordRequired: Number(row.password_required) === 1,
      claimedAt: row.claimed_at == null ? null : Number(row.claimed_at),
      claimIp: row.claim_ip || '',
      claimUa: row.claim_ua || '',
      claimCountry: row.claim_country || '',
      views: Number(row.views) || 0,
    })),
  })
})
