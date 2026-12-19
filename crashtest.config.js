// crashtest.config.js — Gistory's run root.
//
// The relay IS crashtest's native shape (plain handlers over a request ctx),
// and since crashtest v1.1.0 (FakeD1 v0.2/v0.3 — built and verified against
// real SQLite for exactly the statements this relay runs: INSERT..SELECT
// MAX(seq)+1 RETURNING, ON CONFLICT upserts, INSERT OR IGNORE, CASE/COALESCE
// value expressions, parameter-bound LIMIT), the run root speaks crashtest's
// own env spec — no hand-built engine anymore. The node:sqlite D1 fixture this
// config carried from day one was retired the release that closed the gap.
//
// What remains target-specific:
//   * the table plan below (migrations-equivalent shape: FakeD1 rows are
//     objects, so columns come free; the declared UNIQUES are what feed the
//     constraint reading for INSERT OR IGNORE and the ON CONFLICT targets),
//   * the bundled handlers (scripts/build-crashtest.mjs -> crashtest/handlers.mjs;
//     plain Node inside the CLI cannot import gistory's TS sources),
//   * the agent crypto that builds REAL push bodies — an "accepted" write is
//     a body the relay itself would happily take from a legitimate device,
//     never junk ciphertext that makes every attack a 4xx for the wrong reason,
//   * real budgets, not guesses, for the guard-hygiene attack.
//
// One fixture instance backs the whole campaign: attacks see each other's
// materialized rows on purpose (e.g. takeover asserts the digest the create
// attack installed survived the joiner's handshake). The binding is captured
// from the first request; moduleCtx oracles only ever read through it, so
// there is deliberately no per-request reset. Determinism: fixed ids
// everywhere (the handlers never re-roll them), fixed passphrases, fixed seed.
//
// The bounded attacks carry gistory's documented accepted risks here — the
// same lines the relay's own red-team log labels — so a bound that stops
// being true in code reads as a finding in CI, not as a stale doc. Three of
// the original six (phantom-device-rows, member-rename-nuisance,
// status-nonmember-read) retired once membership became write-secret-gated;
// see the bounds block below.

import {
  handshakeHandler,
  pushHandler,
  pullHandler,
  statusHandler,
  subscribeHandler,
  secretEnrollHandler,
  secretCreateHandler,
  secretKeyHandler,
  secretClaimHandler,
  secretStatusHandler,
  secretRevokeHandler,
  secretSweepHandler,
  secretLinkHandler,
  passkeyRegisterOptionsHandler,
  passkeyRegisterVerifyHandler,
  passkeyLoginOptionsHandler,
  passkeyLoginVerifyHandler,
  passkeyLinkCodeHandler,
  createSyntheticPasskey,
  registrationCredential,
  deriveKey,
  encryptPayload,
  newWriteSecret,
  POLICIES,
} from './crashtest/handlers.mjs'
import { createHash, randomUUID } from 'node:crypto'

// Migrations-equivalent table plan for env.d1.GISTRY_DB. Empty tables — the
// campaign's attacks materialize every row themselves, through the real relay
// handlers. Uniques mirror migrations/000x: chains.id, devices(chain_id,id),
// blobs(chain_id,seq), rate_limits.key.
const tables = {
  chains: { rows: [], uniques: { pk: ['id'] } },
  devices: { rows: [], uniques: { pk: ['chain_id', 'id'] } },
  blobs: { rows: [], uniques: { pk: ['chain_id', 'seq'] } },
  rate_limits: { rows: [], uniques: { pk: ['key'] } },
  // Wake targets (subscribe route). Keyed by endpoint, the push service's
  // handle — see migrations. The egress allow-list attack (dhaupin/gistory#55)
  // reads whether an off-host row was stored at all.
  push_subscriptions: { rows: [], uniques: { pk: ['endpoint'] } },
  // One-time-secret metadata, bearer tokens, and the append-only daily
  // ledger. FakeD1's integer-id convention makes the ledger insert work.
  secrets: { rows: [], uniques: { pk: ['id'] } },
  secret_entitlements: { rows: [], uniques: { pk: ['token_hash'] } },
  secret_usage: { rows: [], uniques: { pk: ['id'] } },
  // Passkey identities and their short-lived bearer rows. The campaign drives
  // the real WebAuthn routes with a synthetic P-256 authenticator; these are
  // the same tables migrations/0008 and 0009 create.
  passkeys: { rows: [], uniques: { pk: ['credential_id'] } },
  passkey_challenges: { rows: [], uniques: { pk: ['id'] } },
  passkey_sessions: { rows: [], uniques: { pk: ['token_hash'] } },
  passkey_link_codes: { rows: [], uniques: { pk: ['token_hash'] } },
  // Billing plan state (migration 0011). Every entitlement read resolves the
  // current plan, so these tables are part of the relay shape even when the
  // campaign never opens a checkout.
  subject_plans: { rows: [], uniques: { pk: ['subject'] } },
  billing_accounts: { rows: [], uniques: { pk: ['id'] } },
  billing_links: { rows: [], uniques: { pk: ['subject', 'provider'] } },
  billing_events: { rows: [], uniques: { pk: ['provider', 'event_id'] } },
}

// The chain key material belongs to the "honest device" speaking for the
// target in the vocabulary body factories: a chain created through the real
// handshake can push real, decryptable ciphertext; the pack's poison-blob
// attack asks for bodies under a DIFFERENT one.
const PASS = 'crashtest fixture passphrase'

// Oracles run through the same binding the handlers run through. A database
// backstop exists only after the first request, so an oracle that fires
// before any attack has spoken to the relay is a harness mistake — fail it
// loudly instead of inventing a zero.
let fixtureD1 = null
const d1 = () => {
  if (!fixtureD1) {
    throw new Error(
      'crashtest.config.js: the GISTRY_DB binding was never captured — oracles run through it and only materialize after the first request',
    )
  }
  return fixtureD1
}
const captureD1 = (ctx) => {
  fixtureD1 ??= ctx.env.GISTRY_DB
  return ctx
}
const secretId = (ctx) => {
  const parts = new URL(ctx.request.url).pathname.split('/').filter(Boolean)
  return decodeURIComponent(parts[2] || '')
}
const withSecretId = (ctx) => ({ ...ctx, params: { ...(ctx.params || {}), id: secretId(ctx) } })
const one = async (sql, ...params) =>
  (await d1().prepare(sql).bind(...params).first()) ?? null

const RELAY_ORIGIN = 'https://relay.crashtest.local'
const RELAY_RP_ID = 'relay.crashtest.local'
let fixtureIp = 0

// Every enrollment gets its own edge IP so the per-IP passkey and secrets
// enrollment budgets do not turn the pack's setup into a throttle test. The
// addresses are documentation-range and deterministic.
function fixtureHeaders() {
  fixtureIp += 1
  return {
    'Content-Type': 'application/json',
    'cf-connecting-ip': `198.51.100.${(fixtureIp % 200) + 1}`,
  }
}

async function passkeyCall(handler, path, body, env, extraHeaders = {}) {
  const request = new Request(`${RELAY_ORIGIN}${path}`, {
    method: 'POST',
    headers: { ...fixtureHeaders(), ...extraHeaders },
    body: JSON.stringify(body),
  })
  return handler({ request, env, params: {} })
}

async function realPasskeyEnroll(captured) {
  const credential = await createSyntheticPasskey()
  const optionsResponse = await passkeyCall(
    passkeyRegisterOptionsHandler,
    '/api/passkey/register/options',
    {},
    captured.env,
  )
  if (optionsResponse.status !== 200) {
    throw new Error(`passkey fixture options answered ${optionsResponse.status}`)
  }
  const options = await optionsResponse.json()
  const verifyResponse = await passkeyCall(
    passkeyRegisterVerifyHandler,
    '/api/passkey/register/verify',
    {
      challengeId: options.challengeId,
      credential: await registrationCredential(
        credential,
        options.options.challenge,
        RELAY_ORIGIN,
        RELAY_RP_ID,
      ),
    },
    captured.env,
  )
  if (verifyResponse.status !== 200) {
    throw new Error(`passkey fixture verify answered ${verifyResponse.status}`)
  }
  const session = await verifyResponse.json()
  const enrollResponse = await passkeyCall(
    secretEnrollHandler,
    '/api/secrets/enroll',
    { passkeyToken: session.sessionToken },
    captured.env,
  )
  if (enrollResponse.status !== 200) {
    throw new Error(`passkey fixture enroll answered ${enrollResponse.status}`)
  }
  return await enrollResponse.json()
}

export default {
  baseUrl: RELAY_ORIGIN,

  // crashtest's native fake env: one D1 binding plus one fake KV namespace.
  // DEVICE_CACHE exists ONLY as telemetry for the storage-fill attack: the
  // relay has no KV binding of its own, so the namespace starts empty and
  // the honest expectation is 0 keys after N fill rounds (the WAF refuses
  // every junk write before it could reach a store, so "nothing grew" is a
  // VERDICT, not a missing number). Secrets/vars stay unused - the handlers
  // read everything else from the request itself.
  env: {
    d1: { GISTRY_DB: { tables } },
    kv: { DEVICE_CACHE: {} },
  },

  routes: {
    handshake: (ctx) => handshakeHandler(captureD1(ctx)),
    push: (ctx) => pushHandler(captureD1(ctx)),
    pull: (ctx) => pullHandler(captureD1(ctx)),
    status: (ctx) => statusHandler(captureD1(ctx)),
    subscribe: (ctx) => subscribeHandler(captureD1(ctx)),
    secretEnroll: (ctx) => secretEnrollHandler(captureD1(ctx)),
    secretCreate: (ctx) => secretCreateHandler(captureD1(ctx)),
    secretKey: (ctx) => secretKeyHandler(captureD1(withSecretId(ctx))),
    secretClaim: (ctx) => secretClaimHandler(captureD1(withSecretId(ctx))),
    secretStatus: (ctx) => secretStatusHandler(captureD1(ctx)),
    secretRevoke: (ctx) => secretRevokeHandler(captureD1(withSecretId(ctx))),
    secretSweep: (ctx) => secretSweepHandler(captureD1(ctx)),
    // The secrets pack's creator is enrolled through the real passkey routes
    // with a synthetic P-256 authenticator, then exchanged at the real
    // /api/secrets/enroll. There is no fixture entitlement mint anymore: the
    // pack attacks the same creator path a browser uses.
    secretFixtureEnroll: async (ctx) => {
      const captured = captureD1(ctx)
      const issued = await realPasskeyEnroll(captured)
      return new Response(JSON.stringify(issued), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    },
    passkeyRegisterOptions: (ctx) => passkeyRegisterOptionsHandler(captureD1(ctx)),
    passkeyRegisterVerify: (ctx) => passkeyRegisterVerifyHandler(captureD1(ctx)),
    passkeyLoginOptions: (ctx) => passkeyLoginOptionsHandler(captureD1(ctx)),
    passkeyLoginVerify: (ctx) => passkeyLoginVerifyHandler(captureD1(ctx)),
    passkeyLinkCode: (ctx) => passkeyLinkCodeHandler(captureD1(ctx)),
    secretLink: (ctx) => secretLinkHandler(captureD1(ctx)),
  },

  // Scenario-vocabulary coverage (2026-10-25, the honest-skips became real
  // coverage). The volume library speaks enroll/kvwrite; gistory's relay
  // neither has file uploads nor an account server, so:
  //   enroll  -> handshake : device enrollment IS the enrollment surface.
  //             credential-stuffing here = write-secret guessing + hand-
  //             shake floods (the write-fail / handshake / flood budgets),
  //             and the recursion/shape attacks hit the real WAF.
  //   kvwrite -> push      : D1 writes are the relay's only storage write.
  //             storage-fill here = junk-append economics against the WAF
  //             (no `data`, junk shape) and the push budgets behind it.
  // UPLOAD stays UNDECLARED on purpose: gistory now HAS client-side image
  // upload fields (message attachments, 2026-10-25), but there is STILL no
  // filename-bearing multipart HTTP surface - the relay remains blind (bytes
  // are device-local, metadata rides encrypted). An upload->push alias would
  // only measure "multipart refused by the WAF", not the attack class
  // (filename-derived keys, mime polyglots). The class's honest coverage
  // lives where the handler logic lives: tests/sync-smoke.ts section 14
  // (hostile names never become keys, mime allow-list canaries refuse,
  // caps refuse before storage). One target that DOES expose a real upload
  // route + store should declare it; the skip remains recorded.
  // ATTACH (/sync/attach, 2026-10-25) is a real new route the pack does not
  // yet target: the blind-relay byte channel for message images (write-auth
  // = chain write secret; WAF shape-checks the iv.cipher envelope; attach
  // + attach-chain + attach-chain-bytes budgets mirror push's). Its DIRECT
  // coverage lives where the class lives: sync-smoke section 15 (real
  // two-device crypto round trip, size gate, wrong-key blindness, hostile
  // shapes, budget knobs) + barrage C1 fuzzing rolls the route. Pack-level
  // cover (relay-shapes' takeover/flood shapes on attId bodies) rides a
  // later adoption - declared here by this comment, never a fake pass.
  routeAliases: {
    enroll: { route: 'handshake' },
    kvwrite: { route: 'push' },
  },

  moduleCtx: {
    'sync-relay-shapes': {
      routes: { handshake: 'handshake', push: 'push', pull: 'pull', status: 'status', subscribe: 'subscribe' },

      // Body factories: gistory's wire shapes. `data` is opaque ciphertext at
      // the relay, so the factories do not invent one — they encrypt a small
      // REAL payload under the chain key the fixture device holds.
      async makeCreateBody({ chainId, deviceId, deviceName = 'Fixture Device', writeSecret = newWriteSecret() }) {
        return { chainId, deviceId, deviceName, writeSecret }
      },
      async makePushBody({ chainId, deviceId, writeSecret, data }) {
        const payload = data ?? (await encryptPayload({ fixture: true }, await deriveKey(PASS, chainId)))
        return { chainId, deviceId, data: payload, writeSecret }
      },
      // The poison blob: a valid write capability, a DIFFERENT passphrase —
      // so the ciphertext cannot be read by the chain's derived key.
      async makeUndecryptablePushBody({ chainId, deviceId, writeSecret = newWriteSecret() }) {
        const payload = await encryptPayload({ evil: true }, await deriveKey('attacker passphrase here', chainId))
        return { chainId, deviceId, data: payload, writeSecret }
      },

      // A subscribe body: an endpoint on a named host + shape-valid key
      // material. The egress allow-list attack supplies its own host, so this
      // factory takes the endpoint it is told to use.
      makeSubscribeBody({ chainId, deviceId, writeSecret, endpoint, p256dh = 'b'.repeat(87), auth = 'a'.repeat(43) }) {
        return { chainId, deviceId, writeSecret, endpoint, keys: { p256dh, auth } }
      },

      // Query/url shapes for the GET routes.
      makePullUrl: ({ chainId, deviceId, since, limit }) =>
        `/sync/pull?chain=${encodeURIComponent(chainId)}&deviceId=${encodeURIComponent(deviceId)}` +
        (since != null ? `&since=${encodeURIComponent(since)}` : '') +
        (limit != null ? `&limit=${encodeURIComponent(limit)}` : ''),
      makeStatusUrl: ({ chainId, deviceId }) =>
        `/sync/status?chain=${encodeURIComponent(chainId)}&deviceId=${encodeURIComponent(deviceId)}`,

      // Materialized-state oracles (same binding, same instance, no reset).
      hashMatches: async (chainId, writeSecret) => {
        const row = await one('SELECT push_hash FROM chains WHERE id = ?', chainId)
        const digest = createHash('sha256').update(writeSecret).digest('hex')
        return row?.push_hash === digest
      },
      counts: {
        chains: async () =>
          Number((await one('SELECT COUNT(*) AS n FROM chains'))?.n ?? 0),
        deviceRows: async (chainId) =>
          (await d1().prepare('SELECT id, name FROM devices WHERE chain_id = ?').bind(chainId).all()).results ?? [],
        blobsByDevice: async (chainId, deviceId) =>
          Number(
            (await one(
              'SELECT COUNT(*) AS n FROM blobs WHERE chain_id = ? AND device_id = ?',
              chainId,
              deviceId,
            ))?.n ?? 0,
          ),
        // Wake targets are keyed by endpoint; the egress attack asks whether a
        // given endpoint is stored at all (dhaupin/gistory#55).
        endpointStored: async (endpoint) =>
          Number((await one('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?', endpoint))?.n ?? 0) > 0,
      },

      // Real budgets, not guesses: the header-hygiene attack drives the actual
      // handshake throttle dry before reading its shaped response.
      limits: { handshake: POLICIES.handshake.limit },

      // The accepted risks (owner + bound REQUIRED for BOUNDED). A risk that
      // stops holding in code turns into an EXPLOITED finding in CI — which is
      // exactly what retired the three membership bounds below: the relay now
      // gates the device roster on the chain write secret, so
      // phantom-device-rows, member-rename-nuisance, and status-nonmember-read
      // are REFUSED (see tests/sync-smoke.ts section 16). A bound with no
      // remaining weakness would be a lie, so it is deleted, not reworded.
      bounds: {
        'existence-oracle': {
          owner: 'gistory relay (dhaupin)',
          bound: 'handshake status codes distinguish existing vs unknown chain ids; chain ids are uuid-strength (~122 bits) and the per-IP flood bucket caps probes at 1200/min',
        },
        'chain-rows-farm': {
          owner: 'gistory relay (dhaupin)',
          bound: 'fresh chain ids create permanent rows (~1200/min per IP behind the edge flood bucket, per-device handshake bucket 20/min); real chains are never deleted, so the cap is edge rate policy, not row hygiene',
        },
        'watermark-pin': {
          owner: 'gistory relay (dhaupin)',
          bound: 'the relay cannot validate ciphertext (it is blind by design), so a valid-secret blobs hold the victim watermark — the client-side consequence is a watermark that holds before the poison blob and RETRIES on the next sync, never skips; pinned behaviorally in tests/sync-smoke.ts',
        },
      },
    },
    'secrets-shapes': {
      routes: {
        enroll: 'secretFixtureEnroll',
        create: 'secretCreate',
        key: 'secretKey',
        claim: 'secretClaim',
        status: 'secretStatus',
        revoke: 'secretRevoke',
        sweep: 'secretSweep',
      },
      makeEnrollBody: ({ deviceId }) => ({ deviceId }),
      makeCreateHeaders: ({ token, id, keyCheck, wrappedKey }) => ({
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'X-Gistry-Secret-Id': id,
        'X-Gistry-Key-Check': keyCheck,
        'X-Gistry-Wrapped-Key': wrappedKey,
        'X-Gistry-Expires-At': '0',
        'X-Gistry-Password': '0',
      }),
      makeClaimBody: ({ keyCheck, claimId }) => ({ keyCheck, claimId }),
      newId: () => randomUUID().replaceAll('-', ''),
      // The pack's promises are all refusals: a visit, a failed key check, a
      // replay, or a foreign creator must not burn or read the payload. No
      // residual risk is accepted for these shapes.
      bounds: {},
    },
  },
  seed: 0xc0ffee,
}
