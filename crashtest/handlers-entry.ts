// Entry for the crashtest handlers bundle (built to crashtest/handlers.mjs
// by scripts/build-crashtest.mjs — see that file for why the build exists).
//
// Exports exactly the surface crashtest.config.js needs: the four relay
// route handlers (Pages Functions shape: { request, env } => Response) and
// the agent crypto used to build target-native push bodies for the pack's
// vocabulary. Everything else — the React app, the storage seam, QoS — is
// intentionally NOT here: the run root attacks the relay, not the client.
//
// `functions/sync/*` are Pages Files: they export onRequestPost/
// onRequestGet alongside `onRequestOptions`. The option handlers are not
// exported here on purpose — CORS preflight is an app-level concern the
// in-process harness never exercises.

export { onRequestPost as handshakeHandler } from '../functions/sync/handshake'
export { onRequestPost as pushHandler } from '../functions/sync/push'
export { onRequestGet as pullHandler } from '../functions/sync/pull'
export { onRequestGet as statusHandler } from '../functions/sync/status'

// The wake-target route. POST is the subscribe surface (the SSRF egress rule
// lives here, dhaupin/gistory#55); GET is the wiring-state read. DELETE is not
// exported — the pack probes subscribe/refuse, not unsubscribe.
export { onRequestPost as subscribeHandler } from '../functions/sync/subscribe'
export { onRequestGet as subscribeGetHandler } from '../functions/sync/subscribe'

// One-time-secret routes for packs/public/secrets-shapes. The route wrappers in
// crashtest.config.js inject the :id path parameter from the request URL.
export { onRequestPost as secretEnrollHandler } from '../functions/api/secrets/enroll'
export { onRequestPost as secretCreateHandler } from '../functions/api/secrets/index'
export { onRequestGet as secretKeyHandler } from '../functions/api/secrets/[id]/key'
export { onRequestPost as secretClaimHandler } from '../functions/api/secrets/[id]/claim'
export { onRequestPost as secretStatusHandler } from '../functions/api/secrets/status'
export { onRequestPost as secretRevokeHandler } from '../functions/api/secrets/[id]/revoke'
export { onRequestPost as secretSweepHandler } from '../functions/api/secrets/sweep'
export { onRequestPost as secretLinkHandler } from '../functions/api/secrets/link'

// Passkey routes and the synthetic authenticator used by the crashtest run
// root. The relay code is real; only the browser's private key is generated
// in-process.
export { onRequestPost as passkeyRegisterOptionsHandler } from '../functions/api/passkey/register/options'
export { onRequestPost as passkeyRegisterVerifyHandler } from '../functions/api/passkey/register/verify'
export { onRequestPost as passkeyLoginOptionsHandler } from '../functions/api/passkey/login/options'
export { onRequestPost as passkeyLoginVerifyHandler } from '../functions/api/passkey/login/verify'
export { onRequestPost as passkeyLinkCodeHandler } from '../functions/api/passkey/link/code'
export {
  createSyntheticPasskey,
  registrationCredential,
  assertionCredential,
} from './synthetic-webauthn'

// Agent crypto, for building REAL bodies into the relay's push shape.
// Real bodies matter: junk ciphertext would make every attack indistinguishable
// from an ordinary malformed-write, and the pack's point is abusing *valid-looking*
// traffic.
export { deriveKey, encryptPayload, newWriteSecret } from '../src/sync/agent'

// The guard policies, so the pack can spend a real budget to its edge (the
// header-hygiene attack drives the handshake throttle dry before reading the
// shaped response) instead of guessing at a limit.
export { POLICIES } from '../functions/_shared/guards'

// The secrets pack's creator is enrolled through the real passkey routes with
// a synthetic authenticator (`crashtest/synthetic-webauthn.ts`), then exchanged
// at the real /api/secrets/enroll. There is no fixture entitlement mint; the
// run-root route keeps the historical `secretFixtureEnroll` name so the pack
// vocabulary does not change.
