// Background-sync fan-out: wake the upstream devices when a blob lands.
//
// Rollout step 4 of labs/prd-sync.md. After a successful push, the relay
// sends ONE contentless ping to every OTHER subscribed device on the chain.
// The ping carries a padded, RFC 8291-encrypted hint ({chainId, count}) that
// names no message content; the receiving service worker does the same
// pull→decrypt→merge the page does. Push ACCELERATES sync here — the
// watermarks and the catch-up loop keep being the correctness net.
//
// Its blocks, each small so review can be byte-exact:
//
//   vapidAuthHeader  — ES256 JWS per RFC 8292, "vapid t=…, k=…" scheme
//   encryptWake      — RFC 8291 aes128gcm using the RFC's own HKDF expansion
//   sendFanOut       — parallel POSTs, 404/410 row pruning, budget guard
//
// Every failure path degrades to "no ping was sent": fan-out never delays a
// push response beyond its own (small) work and never errors the push.

import type { D1Database } from './sync'
import { POLICIES, consumeLimit } from './guards'

// --- Egress policy: which hosts a wake may ever target ------------------------
//
// A wake is the relay making an OUTBOUND HTTPS POST to a stored `endpoint`,
// and that endpoint arrives from `POST /sync/subscribe` — a write-auth'd route,
// but a write-secret holder must still not be able to point the relay's egress
// at an arbitrary host. Validating it as "an https URL" alone was an SSRF
// primitive (see dhaupin/gistory#55). The fix is an allow-list of the push
// services a REAL subscription is minted on (the hosts the PRD names),
// enforced at subscribe time AND re-checked before every wake, so a row
// written before the rule cannot fire either.
//
// The match is suffix-anchored on a dot boundary: `fcm.googleapis.com` and
// any `*.fcm.googleapis.com`, never `evilfcm.googleapis.com`.
export const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com', // Chrome / Chromium (Firebase Cloud Messaging)
  'push.services.mozilla.com', // Firefox (autopush)
  'updates.push.services.mozilla.com', // Firefox (autopush, newer shard)
  'push.apple.com', // Safari / WebKit
  'notify.windows.com', // Edge (Windows Notification Service)
]

/** True when `endpoint` is an https URL on an allowed push-service host. */
export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string') return false
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  return PUSH_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix))
}

// --- Web Push wire format (RFC 8292: VAPID) ----------------------------------

export interface VapidConfig {
  publicKey: string
  privateKey: string
  subject: string
}

/** Read the fan-out configuration from the Pages Functions environment. */
export function vapidFromEnv(env: unknown): VapidConfig | null {
  const vars = env as { VAPID_PUBLIC_KEY?: unknown; VAPID_PRIVATE_KEY?: unknown; VAPID_SUBJECT?: unknown } | undefined
  const publicKey = typeof vars?.VAPID_PUBLIC_KEY === 'string' ? vars.VAPID_PUBLIC_KEY : ''
  const privateKey = typeof vars?.VAPID_PRIVATE_KEY === 'string' ? vars.VAPID_PRIVATE_KEY : ''
  if (!publicKey || !privateKey) return null
  const subject = typeof vars?.VAPID_SUBJECT === 'string' && vars.VAPID_SUBJECT
    ? vars.VAPID_SUBJECT
    : 'mailto:gistory@example.invalid'
  // RFC 8292 §5.1: the `sub` claim MUST be a mailto: URI or an https: URL.
  // A malformed subject is not signed-with-a-warned-bytes question — push
  // services reject the whole Authorization header (401), so every wake
  // would fail forever with the config looking "on". Fail the reader
  // instead: fan-out stays off and GET /sync/subscribe answers
  // enabled:false, which sends the operator back to the variable.
  if (subject.length > 512 || !/^(mailto:[^\s]*|https:\/\/[^\s]*)$/.test(subject)) return null
  // Shape check now, not at wake time: a malformed key pair makes every wake
  // fail after the push has already returned. GET /sync/subscribe would still
  // answer enabled:true, which is the "subscribed but never woken" failure the
  // subject check above exists to prevent. A P-256 public point is 65 bytes
  // (0x04 || X || Y); the private scalar is 32.
  if (!validVapidMaterial(publicKey, privateKey)) return null
  return { publicKey, privateKey, subject }
}

const b64urlDecode = (s: string): Uint8Array => {
  const padded = s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)
  const bin = atob(padded)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const b64urlEncode = (bytes: Uint8Array): string => {
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Cheap shape validation; importKey still proves the point is on the curve. */
function validVapidMaterial(publicKey: string, privateKey: string): boolean {
  try {
    const pub = b64urlDecode(publicKey)
    const priv = b64urlDecode(privateKey)
    return pub.length === 65 && pub[0] === 4 && priv.length === 32
  } catch {
    return false
  }
}

function importVapidKeys(config: VapidConfig): Promise<{ privImported: CryptoKey; pubRaw: Uint8Array }> {
  const pubRaw = b64urlDecode(config.publicKey)
  const privRaw = b64urlDecode(config.privateKey)
  // The private scalar is `d`; x/y come from the public point (04 || X || Y).
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64urlEncode(pubRaw.slice(1, 33)),
    y: b64urlEncode(pubRaw.slice(33, 65)),
    d: b64urlEncode(privRaw),
  } as JsonWebKey
  return (async () => {
    const privImported = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    )
    return { privImported, pubRaw }
  })()
}

/**
 * Build the `vapid` Authorization header for one endpoint (RFC 8292 §4: the
 * Authorization header scheme). One header per wake: the audience claim is
 * the endpoint's ORIGIN, and a fresh ephemeral key is NOT required — the
 * receiver's push service only verifies the key against the audience
 * (browser pushes verify on receipt, not on signature).
 */
export async function vapidAuthHeader(
  endpoint: string,
  config: VapidConfig,
  now = Date.now(),
): Promise<string> {
  const url = new URL(endpoint)
  const exp = Math.floor(now / 1000) + 12 * 60 * 60
  // Encoding uses a JOSE JSON: JWT segments are base64url WITHOUT padding.
  const header = b64urlEncode(new TextEncoder().encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const payload = b64urlEncode(
    new TextEncoder().encode(JSON.stringify({ aud: url.origin, sub: config.subject, exp })),
  )
  const signingInput = `${header}.${payload}`

  const { privImported, pubRaw } = await importVapidKeys(config)
  // WebCrypto ECDSA returns JWS ES256's wire form already: raw r||s (64 bytes).
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privImported,
    new TextEncoder().encode(signingInput),
  )
  const sig = new Uint8Array(signature)
  return `vapid t=${signingInput}.${b64urlEncode(sig)}, k=${b64urlEncode(pubRaw)}`
}

// --- RFC 8291 aes128gcm message encryption -----------------------------------

/**
 * Encrypt one wake. Payload is a small JSON bundle; each wake gets a fresh
 * ephemeral ECDH keypair and salt (§2: "The ECDH key pair can be discarded
 * after encrypting the message").
 *
 * The HKDF expansion below is verbatim from RFC 8291 §3.4 — the RFC spells
 * WebPush's chained HMAC steps in full precisely so implementers can copy
 * it without guessing (notably: the CEK/nonce derive uses the SALT FROM THE
 * CONTENT CODING HEADER, not the auth secret, as the extraction salt).
 */
export async function encryptWake(
  payload: object,
  p256dhB64url: string,
  authB64url: string,
): Promise<Uint8Array> {
  // Copy into ArrayBuffer-backed views: TS 5.9 types b64urlDecode's return as
  // Uint8Array<ArrayBufferLike>, which WebCrypto's BufferSource refuses.
  const uaPublic = new Uint8Array(b64urlDecode(p256dhB64url))
  const authSecret = new Uint8Array(b64urlDecode(authB64url))

  // 1. Salt (16) + ephemeral sender keys. Public point: 04 || X || Y (65).
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const eph = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const ephPublic = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey))

  // 2. ECDH shared secret.
  const uaImported = await crypto.subtle.importKey(
    'raw',
    uaPublic,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  )
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: uaImported }, eph.privateKey, 256),
  )

  // 3. HKDF per §3.4 (verbatim chain). key_info = "WebPush: info" 0x00 ua || as.
  const keyInfo = new Uint8Array([
    ...new TextEncoder().encode('WebPush: info'),
    0x00,
    ...uaPublic,
    ...ephPublic,
  ])
  // HKDF's input keying material is the ECDH secret; the auth secret is the
  // extraction salt. (Exchange and the IETF test vectors will not match.)
  const ikmKey = await crypto.subtle.importKey('raw', ecdhSecret, 'HKDF', false, ['deriveBits'])
  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: authSecret, info: keyInfo },
      ikmKey,
      256,
    ),
  )

  // 4. RFC 8188 HKDF now: salt = the HEADER salt (not auth!).
  const prkKey = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  const cek = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: new Uint8Array([...new TextEncoder().encode('Content-Encoding: aes128gcm'), 0x00]),
      },
      prkKey,
      128,
    ),
  )
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: new Uint8Array([...new TextEncoder().encode('Content-Encoding: nonce'), 0x00]),
      },
      prkKey,
      96,
    ),
  )

  // 5. Record: plaintext || padding-delimiter 0x02 || zero padding (RFC 8188).
  const plain = new TextEncoder().encode(JSON.stringify(payload))
  const plaintext = new Uint8Array(plain.length + 1)
  plaintext.set(plain, 0)
  plaintext.set(new Uint8Array([0x02]), plain.length)

  // 6. aes128gcm binary header: salt(16) | rs(4, big-endian) | idlen(1) | keyid.
  const rs = 1352 // plaintext + delimiter + tag all fit; single record only
  const header = new Uint8Array(16 + 4 + 1 + ephPublic.length)
  header.set(salt, 0)
  const dv = new DataView(header.buffer)
  dv.setUint32(16, rs)
  dv.setUint8(20, ephPublic.length)
  header.set(ephPublic, 21)

  // 7. AES-128-GCM encrypt; the tag is appended by the cipher.
  const encKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, encKey, plaintext),
  )
  const body = new Uint8Array(header.length + ciphertext.length)
  body.set(header, 0)
  body.set(ciphertext, header.length)
  return body
}

// --- Paraphernalia: one row's wake --------------------------------------------

interface SubscriptionRow {
  chain_id: string
  device_id: string
  endpoint: string
  p256dh: string
  auth: string
}

/** Send and react: 2xx keeps the row, 404/410 removes a dead target. */
async function wakeOne(
  row: SubscriptionRow,
  count: number,
  config: VapidConfig,
): Promise<'sent' | 'pruned' | 'failed' | 'blocked'> {
  // Egress re-check (dhaupin/gistory#55): a row stored before the allow-list
  // (or written by a bug) must not make the relay POST to an arbitrary host.
  // Distinct from a 410 'pruned' so the tail says WHY the target died, and
  // pruned like one so a disallowed row cannot retry forever.
  if (!isAllowedPushEndpoint(row.endpoint)) return 'blocked'
  // A wedged push-service connection must not hold the wake round (and the
  // isolate's open fetch) open for minutes: every wake is bounded at 30s and
  // an aborted send is just 'failed' — the row is left for its next wake.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const auth = await vapidAuthHeader(row.endpoint, config)
    const body = await encryptWake({ chainId: row.chain_id, n: count }, row.p256dh, row.auth)
    const signal = new AbortController()
    timer = setTimeout(() => signal.abort(), 30_000)
    const res = await fetch(row.endpoint, {
      method: 'POST',
      headers: {
        TTL: '60',
        // 'normal' delivery wakes even closed browsers; silent by design.
        Urgency: 'normal',
        Authorization: auth,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
      },
      body: new Uint8Array(body),
      signal: signal.signal,
    })
    if (res.status === 404 || res.status === 410) return 'pruned'
    return res.ok ? 'sent' : 'failed'
  } catch {
    return 'failed'
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Wake the other subscribed devices on a chain. Called AFTER a push has
 * stored its blob — never instead of, never blocking anything user-visible.
 * Paper rules:
 *   • the sender's own target is excluded (it knows already);
 *   • the per-chain `fanout` budget bounds wakes; over-budget is skipped
 *     quietly, because the catch-up pull is what guarantees convergence;
 *   • no VAPID env → fan-out off entirely (the GET answer stays honest).
 * Every failure stays here: the caller's push cannot be worse for this.
 */
export async function sendFanOut(
  db: D1Database,
  chainId: string,
  senderDeviceId: string,
  count: number,
  env: unknown,
): Promise<void> {
  try {
    const config = vapidFromEnv(env)
    if (!config) return

    const budget = await consumeLimit(db, 'fanout-chain', chainId, POLICIES.fanout)
    if (!budget.ok) {
      // Tail observability (`npx wrangler pages deployment tail`): a skip is
      // the one adversarial case a silent design could never reveal — wakes
      // "working" while nothing is actually delivered until catch-up.
      console.log(`[wake] skip: chain over its fan budget (chain=${chainId})`)
      return
    }

    const { results } = await db
      .prepare(
        `SELECT chain_id, device_id, endpoint, p256dh, auth FROM push_subscriptions
         WHERE chain_id = ? AND device_id <> ? LIMIT 50`,
      )
      .bind(chainId, senderDeviceId)
      .all<SubscriptionRow>()
    if (!results || results.length === 0) return

    const outcomes = await Promise.all(results.map((row) => wakeOne(row, count, config)))

    // Prune dead targets: 404/410 from the push service means the endpoint is
    // gone (site data purged, worker replaced). Failed rows stay for now — the
    // maintenance sweep drops targets that stay silent forever.
    const pruned = results.filter((_, i) => outcomes[i] === 'pruned')
    // An egress-blocked row is pruned too (a row on a non-push host can never
    // be a real wake target), but logged distinctly so the refusal is visible.
    const blocked = results.filter((_, i) => outcomes[i] === 'blocked')
    for (const row of [...pruned, ...blocked]) {
      try {
        await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(row.endpoint).run()
      } catch {
        /* pruned next wake; nothing depends on it */
      }
    }

    // A 2xx wake is the one true liveness signal for a row: it proves the push
    // service accepted the target AND the row was charged to a working fan
    // budget, so stamp it — this is exactly what the maintenance sweep ages
    // rows against. Failed rows are deliberately NOT touched: their staleness
    // is the signal the sweep acts on, and they already cost nothing to retry.
    // One statement for all survivors (the IN list is bounded by LIMIT 50).
    const survived = results.filter((_, i) => outcomes[i] === 'sent')
    if (survived.length > 0) {
      try {
        await db
          .prepare(
            `UPDATE push_subscriptions SET last_seen = ?
             WHERE endpoint IN (${survived.map(() => '?').join(', ')})`,
          )
          .bind(Date.now(), ...survived.map((row) => row.endpoint))
          .run()
      } catch {
        /* a missed stamp only shortens the row's life; nothing breaks */
      }
    }

    // Tail observability: the unusual wake outcomes always log, so an
    // "emails never arrive" report has somewhere real to look. The usual all-
    // `sent` round is quiet unless DEBUG_WAKE=1 is set on the Pages project
    // (add it as a plain variable). Endpoints are logged as HOSTNAME ONLY —
    // the path carries the per-browser subscription token, and a log line is
    // a much better home for a leak than a stake.
    const maskEndpoint = (url: string): string => {
      try {
        return new URL(url).hostname
      } catch {
        return 'invalid-endpoint'
      }
    }
    for (const row of pruned) {
      console.log(`[wake] pruned (push service says gone): ${maskEndpoint(row.endpoint)} chain=${chainId}`)
    }
    for (const row of blocked) {
      console.log(`[wake] blocked (egress allow-list): ${maskEndpoint(row.endpoint)} chain=${chainId}`)
    }
    const failedRows = results.filter((_, i) => outcomes[i] === 'failed')
    for (const row of failedRows) {
      console.log(`[wake] failed (non-2xx / abort / network): ${maskEndpoint(row.endpoint)} chain=${chainId}`)
    }
    if ((env as { DEBUG_WAKE?: unknown })?.DEBUG_WAKE === '1') {
      const sent = outcomes.filter((o) => o === 'sent').length
      console.log(
        `[wake] round: sent=${sent} pruned=${pruned.length} blocked=${blocked.length} failed=${failedRows.length} chain=${chainId} sender=${senderDeviceId}`,
      )
    }
  } catch {
    // Fan-out failing can never break the push that triggered it.
  }
}
