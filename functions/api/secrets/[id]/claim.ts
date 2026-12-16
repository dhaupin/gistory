// POST /api/secrets/:id/claim — burn the secret and return its ciphertext.
//
// The claim is a single UPDATE ... RETURNING so two racing clients cannot both
// win. A retry with the same claimId inside the lease is idempotent.

import {
  constantTimeEqualHex,
  errorResponse,
  preflight,
  readJson,
} from '../../../_shared/sync'
import {
  SECRET_LEASE_MS,
  binaryResponse,
  clientCountry,
  getSecretPayload,
  isValidClaimId,
  isValidKeyCheck,
  isValidSecretId,
} from '../../../_shared/secrets'
import {
  POLICIES,
  clientIp,
  guardRoute,
  inspectBody,
  scopedSubject,
  withBreaker,
} from '../../../_shared/guards'

export const onRequestOptions = async () => preflight()

interface ClaimRow {
  object_key: string
  payload: string | null
  size: number
  claimed_at: number
}

interface RetryRow extends ClaimRow {
  status: string
  claim_id: string | null
  key_check: string
  expires_at: number | null
}

function cleanUa(request: Request): string {
  const raw = request.headers.get('user-agent') || ''
  let clean = ''
  for (const char of raw) {
    const code = char.charCodeAt(0)
    if (code >= 32 && code !== 127) clean += char
  }
  return clean.slice(0, 512)
}

/**
 * Answer from an already-claimed / revoked / expired row, including the
 * idempotent same-claim retry. Shared by the normal path and the rare
 * lost-race path so both say exactly the same thing.
 */
async function responseForExisting(
  env: unknown,
  row: RetryRow,
  keyCheck: string,
  claimId: string,
  now: number,
): Promise<Response> {
  if (!constantTimeEqualHex(row.key_check, keyCheck)) {
    return errorResponse('Wrong key or password — the secret has not been used', 403)
  }

  if (
    row.status === 'claimed' &&
    row.claim_id === claimId &&
    row.claimed_at != null &&
    now - Number(row.claimed_at) <= SECRET_LEASE_MS
  ) {
    const bytes = await getSecretPayload(env, row)
    if (!bytes) return errorResponse('Secret payload is unavailable', 500)
    return binaryResponse(bytes)
  }

  if (row.status === 'claimed') return errorResponse('This secret has already been revealed', 410)
  if (row.status === 'revoked') return errorResponse('The sender revoked this secret', 410)
  if (row.status === 'expired') return errorResponse('This secret expired', 410)
  if (row.expires_at != null && Number(row.expires_at) <= now) {
    return errorResponse('This secret expired before it was opened', 410)
  }

  return errorResponse('The secret is not available', 409)
}

export const onRequestPost = withBreaker(async (db, context) => {
  const id = context.params?.id || ''
  if (!isValidSecretId(id)) return errorResponse('Invalid secret id')

  const verdict = await guardRoute(db, {
    scope: 'secret-claim',
    // The id is public in the share link, so bind the bucket to the edge IP.
    subject: scopedSubject(id, context.request),
    policy: POLICIES.secretClaim,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  const body = await readJson(context.request, 16_000)
  if (!body) return errorResponse('Invalid JSON body')
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const keyCheck = typeof body.keyCheck === 'string' ? body.keyCheck.trim() : ''
  const claimId = typeof body.claimId === 'string' ? body.claimId.trim() : ''
  if (!isValidKeyCheck(keyCheck)) return errorResponse('Invalid key check')
  if (!isValidClaimId(claimId)) return errorResponse('Invalid claim id')

  const now = Date.now()

  // Read the candidate BEFORE claiming so a payload read failure leaves the
  // secret ACTIVE. The old order marked it claimed and then fetched; a
  // transient R2 failure returned 500 after the burn, and once the 60s lease
  // passed every retry answered 410 even though the bytes were never served.
  const candidate = await db
    .prepare(
      `SELECT object_key, payload, size, claimed_at, status, claim_id, key_check, expires_at
       FROM secrets WHERE id = ?`,
    )
    .bind(id)
    .first<RetryRow>()
  if (!candidate) return errorResponse('Unknown secret', 404)

  if (candidate.status !== 'active') {
    return responseForExisting(context.env, candidate, keyCheck, claimId, now)
  }
  if (!constantTimeEqualHex(candidate.key_check, keyCheck)) {
    return errorResponse('Wrong key or password — the secret has not been used', 403)
  }
  if (candidate.expires_at != null && Number(candidate.expires_at) <= now) {
    return responseForExisting(context.env, candidate, keyCheck, claimId, now)
  }

  const bytes = await getSecretPayload(context.env, candidate)
  if (!bytes) return errorResponse('Secret payload is unavailable', 500)

  const claimed = await db
    .prepare(
      `UPDATE secrets
       SET status = 'claimed', claimed_at = ?, claim_id = ?, claim_ip = ?,
           claim_ua = ?, claim_country = ?, views = views + 1
       WHERE id = ? AND key_check = ? AND status = 'active'
         AND (expires_at IS NULL OR expires_at > ?)
       RETURNING object_key, payload, size, claimed_at`,
    )
    .bind(
      now,
      claimId,
      clientIp(context.request) || '',
      cleanUa(context.request),
      clientCountry(context.request),
      id,
      keyCheck,
      now,
    )
    .first<ClaimRow>()

  if (!claimed) {
    // Lost a race to another claimant (or it was revoked/expired after the
    // read). Re-read and answer from the winner's state; never serve bytes
    // this caller did not win.
    const row = await db
      .prepare(
        `SELECT object_key, payload, size, claimed_at, status, claim_id, key_check, expires_at
         FROM secrets WHERE id = ?`,
      )
      .bind(id)
      .first<RetryRow>()
    if (!row) return errorResponse('Unknown secret', 404)
    return responseForExisting(context.env, row, keyCheck, claimId, now)
  }

  return binaryResponse(bytes)
})
