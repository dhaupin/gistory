/**
 * Passkey smoke test — `bun run passkey:smoke`
 *
 * Real SQLite, real Pages Functions, and synthetic WebAuthn credentials made
 * with WebCrypto. The synthetic authenticator follows the same registration
 * and assertion shapes a browser produces: CBOR attestationObject, authData,
 * clientDataJSON, and a DER-encoded ES256 signature.
 */

import { Database } from 'bun:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { onRequestPost as registerOptionsPost } from '../functions/api/passkey/register/options'
import { onRequestPost as registerVerifyPost } from '../functions/api/passkey/register/verify'
import { onRequestPost as loginOptionsPost } from '../functions/api/passkey/login/options'
import { onRequestPost as loginVerifyPost } from '../functions/api/passkey/login/verify'
import { onRequestPost as enrollPost } from '../functions/api/secrets/enroll'
import { onRequestPost as linkCodePost } from '../functions/api/passkey/link/code'
import { base64Url, fromBase64Url, rawEcdsaToDer } from '../functions/_shared/passkeys'
import { hashToken } from '../functions/_shared/secrets'

let passed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++
    console.log(`  \x1b[32m✓\x1b[0m ${name}`)
  } else {
    failures.push(detail ? `${name} — ${detail}` : name)
    console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function section(title: string) {
  console.log(`\n\x1b[1m${title}\x1b[0m`)
}

const sqlite = new Database(':memory:')
const migrationsDir = new URL('../migrations/', import.meta.url)
for (const file of readdirSync(migrationsDir).filter(file => file.endsWith('.sql')).sort()) {
  sqlite.exec(readFileSync(new URL(file, migrationsDir), 'utf8'))
}

const db = {
  prepare(query: string) {
    let bound: unknown[] = []
    const stmt = {
      bind(...values: unknown[]) {
        bound = values
        return stmt
      },
      async first<T>() {
        return (sqlite.query(query).get(...(bound as any[])) ?? null) as T | null
      },
      async all<T>() {
        return { results: sqlite.query(query).all(...(bound as any[])) as T[] }
      },
      async run() {
        const result = sqlite.query(query).run(...(bound as any[]))
        return { success: true, meta: { changes: Number(result.changes) } }
      },
    }
    return stmt
  },
}

const env: Record<string, unknown> = { GISTRY_DB: db }
const ORIGIN = 'https://local.test'
const RP_ID = 'local.test'

async function call(handler: any, path: string, body: unknown): Promise<Response> {
  return handler({
    request: new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
    params: {},
  })
}

async function callAuth(
  handler: any,
  path: string,
  body: unknown,
  token: string,
): Promise<Response> {
  return handler({
    request: new Request(`${ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    env,
    params: {},
  })
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(length)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', bufferOf(bytes))
  return new Uint8Array(digest)
}

function cborHead(major: number, value: number): Uint8Array {
  if (value < 24) return new Uint8Array([(major << 5) | value])
  if (value < 256) return new Uint8Array([(major << 5) | 24, value])
  if (value < 65536) return new Uint8Array([(major << 5) | 25, value >> 8, value & 0xff])
  return new Uint8Array([
    (major << 5) | 26,
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ])
}

function cbor(value: unknown): Uint8Array {
  if (typeof value === 'number') {
    return value < 0 ? cborHead(1, -1 - value) : cborHead(0, value)
  }
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value)
    return concat(cborHead(3, bytes.length), bytes)
  }
  if (value instanceof Uint8Array) {
    return concat(cborHead(2, value.length), value)
  }
  if (value instanceof Map) {
    const parts: Uint8Array[] = [cborHead(5, value.size)]
    for (const [key, item] of value) parts.push(cbor(key), cbor(item))
    return concat(...parts)
  }
  if (Array.isArray(value)) {
    return concat(cborHead(4, value.length), ...value.map(cbor))
  }
  throw new Error('unsupported CBOR fixture value')
}

interface SyntheticCredential {
  privateKey: CryptoKey
  credentialId: Uint8Array
  cose: Uint8Array
  algorithm: 'ECDSA' | 'RSASSA-PKCS1-v1_5'
}

async function makeCredential(): Promise<SyntheticCredential> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey
  if (!jwk.x || !jwk.y) throw new Error('no EC coordinates')
  const credentialId = crypto.getRandomValues(new Uint8Array(32))
  const cose = cbor(
    new Map<unknown, unknown>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, fromBase64Url(jwk.x)!],
      [-3, fromBase64Url(jwk.y)!],
    ]),
  )
  return { privateKey: pair.privateKey, credentialId, cose, algorithm: 'ECDSA' }
}

async function makeRsaCredential(): Promise<SyntheticCredential> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey
  if (!jwk.n || !jwk.e) throw new Error('no RSA parameters')
  const credentialId = crypto.getRandomValues(new Uint8Array(32))
  const cose = cbor(
    new Map<unknown, unknown>([
      [1, 3],
      [3, -257],
      [-1, fromBase64Url(jwk.n)!],
      [-2, fromBase64Url(jwk.e)!],
    ]),
  )
  return { privateKey: pair.privateKey, credentialId, cose, algorithm: 'RSASSA-PKCS1-v1_5' }
}

function authData(credential: SyntheticCredential | null, signCount: number, flagsOverride?: number): Uint8Array {
  const flags = flagsOverride ?? (credential ? 0x45 : 0x05)
  const head = concat(
    new Uint8Array([flags, (signCount >>> 24) & 0xff, (signCount >>> 16) & 0xff, (signCount >>> 8) & 0xff, signCount & 0xff]),
  )
  if (!credential) return head
  const idLength = new Uint8Array([credential.credentialId.length >> 8, credential.credentialId.length & 0xff])
  return concat(
    head,
    new Uint8Array(16), // AAGUID
    idLength,
    credential.credentialId,
    credential.cose,
  )
}

async function registrationCredential(
  credential: SyntheticCredential,
  challenge: string,
  origin = ORIGIN,
  flags?: number,
  rpId = RP_ID,
): Promise<unknown> {
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.create', challenge, origin, crossOrigin: false }),
  )
  const rpIdHash = await sha256(new TextEncoder().encode(rpId))
  const attestation = cbor(
    new Map<unknown, unknown>([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', concat(rpIdHash, authData(credential, 0, flags))],
    ]),
  )
  return {
    id: base64Url(credential.credentialId),
    rawId: base64Url(credential.credentialId),
    type: 'public-key',
    response: {
      clientDataJSON: base64Url(clientData),
      attestationObject: base64Url(attestation),
    },
  }
}

async function assertionCredential(
  credential: SyntheticCredential,
  challenge: string,
  signCount: number,
  origin = ORIGIN,
  flags?: number,
): Promise<unknown> {
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }),
  )
  const rpIdHash = await sha256(new TextEncoder().encode(RP_ID))
  const authenticatorData = concat(rpIdHash, authData(null, signCount, flags))
  const signed = concat(authenticatorData, await sha256(clientData))
  const rawSignature = new Uint8Array(
    await crypto.subtle.sign(
      credential.algorithm === 'ECDSA'
        ? { name: 'ECDSA', hash: 'SHA-256' }
        : { name: 'RSASSA-PKCS1-v1_5' },
      credential.privateKey,
      bufferOf(signed),
    ),
  )
  const signature = credential.algorithm === 'ECDSA' ? rawEcdsaToDer(rawSignature) : rawSignature
  if (!signature) throw new Error('could not encode signature')
  return {
    id: base64Url(credential.credentialId),
    rawId: base64Url(credential.credentialId),
    type: 'public-key',
    response: {
      clientDataJSON: base64Url(clientData),
      authenticatorData: base64Url(authenticatorData),
      signature: base64Url(signature),
    },
  }
}

function optionChallenge(body: any): string {
  return body.options.challenge as string
}

async function enrollWithToken(token: string): Promise<Response> {
  return call(enrollPost, '/api/secrets/enroll', { passkeyToken: token })
}

// --- registration -------------------------------------------------------------

section('Registration')
const alice = await makeCredential()
const registerOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const aliceChallenge = optionChallenge(registerOptions)
const aliceRegistration = await registrationCredential(alice, aliceChallenge)
const registerResponse = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: registerOptions.challengeId,
  credential: aliceRegistration,
})
const registered = await registerResponse.json()
check('a valid registration returns a passkey session', registerResponse.status === 200 && typeof registered.sessionToken === 'string', String(registerResponse.status))
check('the session subject is derived from the credential', registered.subject === `passkey:${base64Url(alice.credentialId)}`)

const exchanged = await enrollWithToken(registered.sessionToken)
const entitlement = await exchanged.json()
check('a passkey session exchanges for an entitlement', exchanged.status === 200 && entitlement.subject === registered.subject, String(exchanged.status))
const replay = await enrollWithToken(registered.sessionToken)
check('a passkey session is single-use', replay.status === 401, String(replay.status))

const duplicateOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const duplicate = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: duplicateOptions.challengeId,
  credential: await registrationCredential(alice, optionChallenge(duplicateOptions)),
})
check('registering the same credential twice is refused', duplicate.status === 409, String(duplicate.status))

const impostor = await makeCredential()
impostor.credentialId = alice.credentialId
const impostorOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const impostorResponse = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: impostorOptions.challengeId,
  credential: await registrationCredential(impostor, optionChallenge(impostorOptions)),
})
check(
  'a different key cannot reuse an existing credential id',
  impostorResponse.status === 409,
  String(impostorResponse.status),
)

const badOriginOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const badOrigin = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: badOriginOptions.challengeId,
  credential: await registrationCredential(alice, optionChallenge(badOriginOptions), 'https://evil.test'),
})
check('a registration from another origin is refused', badOrigin.status === 400, String(badOrigin.status))

const noUvOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const noUv = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: noUvOptions.challengeId,
  credential: await registrationCredential(alice, optionChallenge(noUvOptions), ORIGIN, 0x41),
})
check('a registration without user verification is refused', noUv.status === 400, String(noUv.status))

const wrongRpOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const wrongRp = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: wrongRpOptions.challengeId,
  credential: await registrationCredential(alice, optionChallenge(wrongRpOptions), ORIGIN, undefined, 'evil.test'),
})
check('a registration for another RP id is refused', wrongRp.status === 400, String(wrongRp.status))

const rsa = await makeRsaCredential()
const rsaOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {})).json()
const rsaResponse = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: rsaOptions.challengeId,
  credential: await registrationCredential(rsa, optionChallenge(rsaOptions)),
})
check('an RS256 passkey can register', rsaResponse.status === 200, String(rsaResponse.status))
const rsaLoginOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(rsa.credentialId),
})).json()
const rsaLogin = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: rsaLoginOptions.challengeId,
  credential: await assertionCredential(rsa, optionChallenge(rsaLoginOptions), 1),
})
check('an RS256 assertion is verified', rsaLogin.status === 200, String(rsaLogin.status))

// --- login --------------------------------------------------------------------

section('Login')
const loginOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const loginResponse = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: loginOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(loginOptions), 1),
})
const loggedIn = await loginResponse.json()
check('a valid assertion returns a passkey session', loginResponse.status === 200 && typeof loggedIn.sessionToken === 'string', String(loginResponse.status))
const loginExchange = await enrollWithToken(loggedIn.sessionToken)
check('a login session exchanges for an entitlement', loginExchange.status === 200, String(loginExchange.status))

const replayedOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const replayed = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: replayedOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(replayedOptions), 1),
})
check('a replayed sign count is refused', replayed.status === 401, String(replayed.status))

const badSignatureOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const bob = await makeCredential()
const forged = { ...alice, privateKey: bob.privateKey }
const badSignature = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: badSignatureOptions.challengeId,
  credential: await assertionCredential(forged, optionChallenge(badSignatureOptions), 2),
})
check('an assertion signed by another key is refused', badSignature.status === 401, String(badSignature.status))

const replayOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const replayCredential = await assertionCredential(alice, optionChallenge(replayOptions), 2)
const firstUse = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: replayOptions.challengeId,
  credential: replayCredential,
})
const secondUse = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: replayOptions.challengeId,
  credential: replayCredential,
})
check('a login challenge is single-use', firstUse.status === 200 && secondUse.status === 400, `${firstUse.status}/${secondUse.status}`)

const concurrentOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const concurrentCredential = await assertionCredential(alice, optionChallenge(concurrentOptions), 3)
const concurrentResults = await Promise.all([
  call(loginVerifyPost, '/api/passkey/login/verify', {
    challengeId: concurrentOptions.challengeId,
    credential: concurrentCredential,
  }),
  call(loginVerifyPost, '/api/passkey/login/verify', {
    challengeId: concurrentOptions.challengeId,
    credential: concurrentCredential,
  }),
])
const concurrentStatuses = concurrentResults.map(result => result.status).sort()
check('concurrent verifies consume a challenge once', concurrentStatuses[0] === 200 && concurrentStatuses[1] === 400, concurrentStatuses.join('/'))

const noUvLoginOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const noUvLogin = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: noUvLoginOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(noUvLoginOptions), 3, ORIGIN, 0x01),
})
check('an assertion without user verification is refused', noUvLogin.status === 401, String(noUvLogin.status))

const wrongOriginLoginOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const wrongOriginLogin = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: wrongOriginLoginOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(wrongOriginLoginOptions), 3, 'https://evil.test'),
})
check('an assertion from another origin is refused', wrongOriginLogin.status === 401, String(wrongOriginLogin.status))

const boundOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const wrongCredential = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: boundOptions.challengeId,
  credential: await assertionCredential(bob, optionChallenge(boundOptions), 1),
})
check('a challenge bound to one credential refuses another', wrongCredential.status === 401, String(wrongCredential.status))

const unknownOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {})).json()
const unknown = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: unknownOptions.challengeId,
  credential: await assertionCredential(bob, optionChallenge(unknownOptions), 1),
})
const unknownBody = await unknown.json()
check(
  'an unknown credential is refused with a distinct code',
  unknown.status === 401 && unknownBody.code === 'unknown_passkey',
  `${unknown.status} ${unknownBody.code}`,
)

// --- exchange -----------------------------------------------------------------

section('Exchange and legacy refusal')
const missing = await call(enrollPost, '/api/secrets/enroll', { deviceId: 'victim-device' })
check('the old device-id enrollment body is refused', missing.status === 401, String(missing.status))
const garbage = await call(enrollPost, '/api/secrets/enroll', { passkeyToken: 'not-a-session' })
check('a garbage passkey session is refused', garbage.status === 401, String(garbage.status))

// An expired challenge is consumed and refused, not replayed.
const expiredOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
sqlite.query('UPDATE passkey_challenges SET expires_at = 1 WHERE id = ?').run(expiredOptions.challengeId)
const expired = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: expiredOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(expiredOptions), 2),
})
check('an expired challenge is refused', expired.status === 400, String(expired.status))

const sessionOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const sessionLogin = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: sessionOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(sessionOptions), 4),
})
const sessionBody = await sessionLogin.json()
sqlite.query('UPDATE passkey_sessions SET expires_at = 1 WHERE credential_id = ?').run(base64Url(alice.credentialId))
const expiredSession = await enrollWithToken(sessionBody.sessionToken)
check('an expired passkey session is refused', expiredSession.status === 401, String(expiredSession.status))

const concurrentSessionOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(alice.credentialId),
})).json()
const concurrentSessionLogin = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: concurrentSessionOptions.challengeId,
  credential: await assertionCredential(alice, optionChallenge(concurrentSessionOptions), 5),
})
const concurrentSessionBody = await concurrentSessionLogin.json()
const concurrentExchanges = await Promise.all([
  enrollWithToken(concurrentSessionBody.sessionToken),
  enrollWithToken(concurrentSessionBody.sessionToken),
])
const concurrentExchangeStatuses = concurrentExchanges.map(result => result.status).sort()
check('concurrent exchanges consume a session once', concurrentExchangeStatuses[0] === 200 && concurrentExchangeStatuses[1] === 401, concurrentExchangeStatuses.join('/'))

// --- account linking ---------------------------------------------------------

section('Account linking')
const aliceToken = entitlement.token
const second = await makeCredential()
const linkOptionsResponse = await callAuth(
  registerOptionsPost,
  '/api/passkey/register/options',
  {},
  aliceToken,
)
const linkOptions = await linkOptionsResponse.json()
check('an authenticated account can start linking another passkey', linkOptionsResponse.status === 200, String(linkOptionsResponse.status))
const linkVerifyResponse = await callAuth(
  registerVerifyPost,
  '/api/passkey/register/verify',
  {
    challengeId: linkOptions.challengeId,
    credential: await registrationCredential(second, optionChallenge(linkOptions)),
  },
  aliceToken,
)
const linked = await linkVerifyResponse.json()
check('a linked passkey keeps the account subject', linkVerifyResponse.status === 200 && linked.subject === entitlement.subject, `${linkVerifyResponse.status} ${linked.subject}`)
const linkedExchange = await enrollWithToken(linked.sessionToken)
const linkedEntitlement = await linkedExchange.json()
check('a linked passkey exchanges to the same account', linkedExchange.status === 200 && linkedEntitlement.subject === entitlement.subject, String(linkedExchange.status))

const linkedLoginOptions = await (await call(loginOptionsPost, '/api/passkey/login/options', {
  credentialId: base64Url(second.credentialId),
})).json()
const linkedLogin = await call(loginVerifyPost, '/api/passkey/login/verify', {
  challengeId: linkedLoginOptions.challengeId,
  credential: await assertionCredential(second, optionChallenge(linkedLoginOptions), 1),
})
const linkedLoginBody = await linkedLogin.json()
check('login with a linked passkey resolves to the same account', linkedLogin.status === 200 && linkedLoginBody.subject === entitlement.subject, `${linkedLogin.status} ${linkedLoginBody.subject}`)

// A challenge minted for an account cannot be finished without either the
// account bearer or the one-time code that created it.
const noProof = await makeCredential()
const noProofOptions = await (await callAuth(
  registerOptionsPost,
  '/api/passkey/register/options',
  {},
  aliceToken,
)).json()
const noProofVerify = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: noProofOptions.challengeId,
  credential: await registrationCredential(noProof, optionChallenge(noProofOptions)),
})
check('an account-bound challenge needs the account or link code', noProofVerify.status === 401, String(noProofVerify.status))

const unauthCode = await call(linkCodePost, '/api/passkey/link/code', {})
check('link-code minting needs an account bearer', unauthCode.status === 401, String(unauthCode.status))
const invalidTokenCode = await callAuth(linkCodePost, '/api/passkey/link/code', {}, 'not-a-real-token')
check('link-code minting refuses an invalid bearer', invalidTokenCode.status === 401, String(invalidTokenCode.status))
const codeResponse = await callAuth(linkCodePost, '/api/passkey/link/code', {}, aliceToken)
const codeBody = await codeResponse.json()
check('an authenticated account can mint a one-time link code', codeResponse.status === 200 && typeof codeBody.code === 'string', String(codeResponse.status))
const codeOptions = await (await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: codeBody.code,
})).json()
const third = await makeCredential()
const codeVerify = await call(registerVerifyPost, '/api/passkey/register/verify', {
  challengeId: codeOptions.challengeId,
  credential: await registrationCredential(third, optionChallenge(codeOptions)),
  linkCode: codeBody.code,
})
const codeLinked = await codeVerify.json()
check('a one-time link code adds a passkey to the same account', codeVerify.status === 200 && codeLinked.subject === entitlement.subject, `${codeVerify.status} ${codeLinked.subject}`)
const reusedCodeOptions = await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: codeBody.code,
})
check('a link code cannot be reused', reusedCodeOptions.status === 401, String(reusedCodeOptions.status))
const invalidCodeOptions = await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: 'not-a-real-link-code-value',
})
check('an invalid link code is refused', invalidCodeOptions.status === 401, String(invalidCodeOptions.status))

const expiredCodeResponse = await callAuth(linkCodePost, '/api/passkey/link/code', {}, aliceToken)
const expiredCodeBody = await expiredCodeResponse.json()
sqlite.query('UPDATE passkey_link_codes SET expires_at = 1 WHERE account_id = ?').run(entitlement.subject.slice('passkey:'.length))
const expiredCodeOptions = await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: expiredCodeBody.code,
})
check('an expired link code is refused', expiredCodeOptions.status === 401, String(expiredCodeOptions.status))

const codeRaceResponse = await callAuth(linkCodePost, '/api/passkey/link/code', {}, aliceToken)
const codeRaceBody = await codeRaceResponse.json()
const raceOptionsA = await (await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: codeRaceBody.code,
})).json()
const raceOptionsB = await (await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: codeRaceBody.code,
})).json()
const raceCredentialA = await makeCredential()
const raceCredentialB = await makeCredential()
const raceResults = await Promise.all([
  call(registerVerifyPost, '/api/passkey/register/verify', {
    challengeId: raceOptionsA.challengeId,
    credential: await registrationCredential(raceCredentialA, optionChallenge(raceOptionsA)),
    linkCode: codeRaceBody.code,
  }),
  call(registerVerifyPost, '/api/passkey/register/verify', {
    challengeId: raceOptionsB.challengeId,
    credential: await registrationCredential(raceCredentialB, optionChallenge(raceOptionsB)),
    linkCode: codeRaceBody.code,
  }),
])
const raceStatuses = raceResults.map(result => result.status).sort()
check('concurrent link-code verifies consume the code once', raceStatuses[0] === 200 && raceStatuses[1] === 401, raceStatuses.join('/'))

sqlite.query('DELETE FROM rate_limits').run()
const cappedCodes: string[] = []
for (let i = 0; i < 6; i++) {
  const response = await callAuth(linkCodePost, '/api/passkey/link/code', {}, aliceToken)
  const code = (await response.json()).code
  cappedCodes.push(code)
  // Give each code a distinct age so "newest five" is testable even when the
  // six mints share a millisecond.
  sqlite.query('UPDATE passkey_link_codes SET created_at = ? WHERE token_hash = ?').run(i + 1, await hashToken(code))
}
const oldestCodeOptions = await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: cappedCodes[0],
})
const newestCodeOptions = await call(registerOptionsPost, '/api/passkey/register/options', {
  linkCode: cappedCodes[5],
})
check('only the newest five link codes stay active', oldestCodeOptions.status === 401 && newestCodeOptions.status === 200, `${oldestCodeOptions.status}/${newestCodeOptions.status}`)

const rsaEntitlement = await (await enrollWithToken((await rsaResponse.json()).sessionToken)).json()
const mismatchOptions = await (await callAuth(
  registerOptionsPost,
  '/api/passkey/register/options',
  {},
  aliceToken,
)).json()
const mismatchCredential = await makeCredential()
const mismatch = await callAuth(
  registerVerifyPost,
  '/api/passkey/register/verify',
  {
    challengeId: mismatchOptions.challengeId,
    credential: await registrationCredential(mismatchCredential, optionChallenge(mismatchOptions)),
  },
  rsaEntitlement.token,
)
check('another account cannot finish a linked challenge', mismatch.status === 401, String(mismatch.status))

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
