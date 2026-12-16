// GET /sync/status?chain= — chain health: head sequence, version, devices.

import {
  chainExists,
  constantTimeEqualHex,
  errorResponse,
  getChainPushHash,
  getChainVersion,
  hashWriteSecret,
  isValidChainId,
  isValidDeviceId,
  isValidWriteSecret,
  json,
  listDevices,
  preflight,
  serverSeq,
} from '../_shared/sync'
import { POLICIES, guardRoute, scopedSubject, withBreaker } from '../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestGet = withBreaker(async (db, context) => {
  const url = new URL(context.request.url)
  const chainId = (url.searchParams.get('chain') || '').trim()
  const deviceId = (url.searchParams.get('deviceId') || '').trim()

  if (!isValidChainId(chainId)) return errorResponse('Invalid chainId')
  // The agent sends its own device id. Validating it matters more here than on
  // the other routes: this is a read that reveals *who else is in the chain*,
  // so an unthrottled caller could walk chain ids and harvest device names.
  if (!isValidDeviceId(deviceId)) return errorResponse('Invalid deviceId')

  const verdict = await guardRoute(db, {
    scope: 'pull',
    subject: scopedSubject(deviceId, context.request),
    policy: POLICIES.pull,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  if (!(await chainExists(db, chainId))) return errorResponse('Unknown sync chain', 404)

  // The roster is a membership surface, so it is shown only to a caller
  // presenting the chain's WRITE SECRET. The old gate checked whether the
  // supplied deviceId had a row, but the device id is public: it rides every
  // pull row (which only needs the chain id), so an outsider could read a
  // member id from a pull and use it here to harvest every name and last IP.
  // Proof of the secret is the capability; the id is not.
  //
  // The header is canonical because a query-string secret would land in
  // access logs and referrers. `X-Gistry-Write-Secret` is in the CORS
  // allow-list for cross-origin package consumers. An older client that does
  // not send it still gets the head and version, just no roster.
  const secret = context.request.headers.get('X-Gistry-Write-Secret') || ''
  const storedHash = await getChainPushHash(db, chainId)
  const isMember =
    storedHash != null &&
    isValidWriteSecret(secret) &&
    constantTimeEqualHex(await hashWriteSecret(secret), storedHash)

  return json({
    chainId,
    serverSeq: await serverSeq(db, chainId),
    version: await getChainVersion(db, chainId),
    devices: isMember ? await listDevices(db, chainId) : [],
  })
})