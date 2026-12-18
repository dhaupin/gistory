// POST /sync/handshake — create the chain if needed, register this device,
// and return the current head so the client knows where to start pulling.
//
// The *creating* device also installs the chain's write secret. Later devices
// learn it from the pairing token instead. See _shared/sync.ts.

import {
  errorResponse,
  ensureChain,
  chainIsNew,
  constantTimeEqualHex,
  getChainPushHash,
  getChainVersion,
  hashWriteSecret,
  isValidChainId,
  isValidDeviceId,
  isValidWriteSecret,
  json,
  listDevices,
  preflight,
  readJson,
  clientIp,
  registerDevice,
  serverSeq,
} from '../_shared/sync'
import { POLICIES, breakerRecord, guardRoute, inspectBody, scopedSubject, withBreaker } from '../_shared/guards'

export const onRequestOptions = async () => preflight()

export const onRequestPost = withBreaker(async (db, context) => {
  const body = await readJson(context.request)
  if (!body) return errorResponse('Invalid JSON body')

  // A handshake carries no payload, so the WAF here is only about shape.
  const waf = inspectBody(body, { maxDataBytes: 0 })
  if (!waf.ok) return errorResponse(waf.reason, 400)

  const chainId = typeof body.chainId === 'string' ? body.chainId.trim() : ''
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : ''
  const deviceName =
    (typeof body.deviceName === 'string' ? body.deviceName.trim() : '').slice(0, 64) ||
    'Unnamed device'

  if (!isValidChainId(chainId)) return errorResponse('Invalid chainId')
  if (!isValidDeviceId(deviceId)) return errorResponse('Invalid deviceId')

  // The tightest throttle in the relay. Handshake answers "does this chain
  // exist?", so throttling it is what makes walking chain ids to enumerate
  // existing chains expensive rather than free.
  const verdict = await guardRoute(db, {
    scope: 'handshake',
    subject: scopedSubject(deviceId, context.request),
    policy: POLICIES.handshake,
    request: context.request,
  })
  if (!verdict.ok) return verdict.response

  // `isNew` is read BEFORE ensureChain: only the device that creates a chain
  // may install its write secret. Inferring it afterwards would let anyone who
  // knew the chainId take the chain over with their own secret.
  const isNew = await chainIsNew(db, chainId)
  const secret = body.writeSecret

  // Legacy chains — creatable without a write secret, claimable later — were
  // dropped on purpose: first-come-wins claiming was a real takeover window.
  // A chain can now only ever come into existence secured, so the check runs
  // BEFORE the row is created and a refused handshake leaves nothing behind.
  if (isNew) {
    if (!isValidWriteSecret(secret)) {
      return errorResponse('Creating a chain requires a write secret', 400)
    }

    // The secret hash rides the INSERT that creates the row, so the chain is
    // never observable in an unsecured half-created state. Two devices can race
    // to create the same id; the loser must not proceed with a secret the chain
    // never accepted (every later push would be a confusing 401), but a race
    // where both present the SAME secret is harmless and may proceed.
    const secretHash = await hashWriteSecret(secret)
    const created = await ensureChain(db, chainId, secretHash)
    if (!created && (await getChainPushHash(db, chainId)) !== secretHash) {
      return errorResponse('This chain was just created by another device — use its pairing code', 409)
    }
  }

  // Report the chain's ACTUAL write-auth state, after any secret this call
  // installed. An earlier version returned `!isNew`, which was backwards on
  // both ends: a brand-new chain that just had its secret set answered
  // `false`, and a legacy chain with no secret at all answered `true`. Nothing
  // in the client read the field, which is why it survived — but any future
  // reader would have been misinformed exactly when it matters (deciding
  // whether to pair with or claim this chain).
  const storedHash = await getChainPushHash(db, chainId)
  const secured = storedHash != null

  // Membership is the write secret, the same capability that gates writes.
  // The chain id is public by design (it is the PBKDF2 salt and rides the
  // pairing token), so keying the device ROSTER on it alone let anyone who
  // knew a chain id inject device rows, rename any device, and read the
  // member list — the crashtest `phantom-device-rows` / `member-rename-
  // nuisance` / `status-nonmember-read` bounds. A handshake that presents the
  // chain's correct secret registers (or refreshes) this device and is a
  // member; one that does not still answers 200 with head/version/writeAuth
  // so a direct API caller without a secret keeps reading, but it neither joins
  // the roster nor sees it. The app never creates such a device.
  const isMember =
    secured &&
    isValidWriteSecret(secret) &&
    constantTimeEqualHex(await hashWriteSecret(secret), storedHash!)

  if (isMember) {
    await registerDevice(db, chainId, deviceId, deviceName, clientIp(context.request))
  }
  breakerRecord('success')

  return json({
    chainId,
    serverSeq: await serverSeq(db, chainId),
    version: await getChainVersion(db, chainId),
    devices: isMember ? await listDevices(db, chainId) : [],
    writeAuth: secured,
  })
})
