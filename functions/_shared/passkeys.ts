// Passkey (WebAuthn) primitives shared by the relay routes.
//
// The relay stores public keys, never private material. A registration proves
// possession of a fresh credential by shape and RP/origin binding; a login
// proves it by signature. Attestation statements are deliberately not trusted:
// Gistory is not an enterprise IdP and does not need to know which authenticator
// model made a key, only that the same private key signs later challenges.
//
// This module is generic on purpose. `passkeys` is an identity table, not a
// secrets table; future surfaces can add their own thin endpoint over the same
// registration/assertion checks.

import type { D1Database } from './sync'

export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000
export const PASSKEY_SESSION_TTL_MS = 5 * 60_000
export const PASSKEY_LINK_CODE_TTL_MS = 5 * 60_000
const MAX_ACTIVE_PASSKEY_SESSIONS = 10
const MAX_ACTIVE_PASSKEY_LINK_CODES = 5

export type PasskeyChallengeKind = 'register' | 'login'

export interface PasskeyRow {
  credential_id: string
  user_handle: string
  public_key: string
  algorithm: number
  sign_count: number
  label: string | null
  created_at: number
  last_used_at: number | null
  account_id: string | null
}

export interface PasskeyChallengeRow {
  id: string
  challenge: string
  kind: PasskeyChallengeKind
  user_handle: string | null
  credential_id: string | null
  account_id: string | null
  created_at: number
  expires_at: number
}

export interface VerifiedRegistration {
  credentialId: string
  userHandle: string
  publicKey: string
  algorithm: number
  signCount: number
}

export interface VerifiedAssertion {
  signCount: number
}

// --- base64url ---------------------------------------------------------------

export function base64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function fromBase64Url(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4)
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

export function isValidCredentialId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{16,2048}$/.test(value)
}

export function passkeySubject(accountId: string): string {
  return `passkey:${accountId}`
}

export function accountIdFromSubject(subject: string): string | null {
  if (!subject.startsWith('passkey:')) return null
  const accountId = subject.slice('passkey:'.length)
  return isValidCredentialId(accountId) ? accountId : null
}

export async function accountExists(db: D1Database, accountId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM passkeys WHERE account_id = ? LIMIT 1')
    .bind(accountId)
    .first<{ ok: number }>()
  return Boolean(row)
}

export async function readAccountUserHandle(
  db: D1Database,
  accountId: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT user_handle FROM passkeys
       WHERE account_id = ? ORDER BY created_at ASC LIMIT 1`,
    )
    .bind(accountId)
    .first<{ user_handle: string }>()
  return row?.user_handle ?? null
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', arrayBufferOf(bytes))
  return new Uint8Array(digest)
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await sha256(bytes)
  return Array.from(digest)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

function constantTimeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// --- CBOR (only the subset WebAuthn uses) ------------------------------------

type CborValue = number | string | boolean | null | Uint8Array | CborValue[] | Map<CborValue, CborValue>

class CborReader {
  private offset = 0

  constructor(private readonly bytes: Uint8Array) {}

  private readUint(length: number): number {
    if (this.offset + length > this.bytes.length) throw new Error('CBOR truncated')
    let value = 0
    for (let i = 0; i < length; i++) value = value * 256 + this.bytes[this.offset++]
    return value
  }

  private readLength(additional: number): number {
    if (additional < 24) return additional
    if (additional === 24) return this.readUint(1)
    if (additional === 25) return this.readUint(2)
    if (additional === 26) return this.readUint(4)
    if (additional === 27) return this.readUint(6) * 256 + this.readUint(2)
    throw new Error('Unsupported CBOR length')
  }

  private readBytes(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) throw new Error('CBOR truncated')
    const out = this.bytes.slice(this.offset, this.offset + length)
    this.offset += length
    return out
  }

  read(depth = 0): CborValue {
    if (depth > 16) throw new Error('CBOR nesting is too deep')
    const initial = this.readUint(1)
    const major = initial >> 5
    const additional = initial & 31

    if (major === 0) return this.readLength(additional)
    if (major === 1) return -1 - this.readLength(additional)
    if (major === 2) return this.readBytes(this.readLength(additional))
    if (major === 3) return new TextDecoder().decode(this.readBytes(this.readLength(additional)))
    if (major === 4) {
      const length = this.readLength(additional)
      const out: CborValue[] = []
      for (let i = 0; i < length; i++) out.push(this.read(depth + 1))
      return out
    }
    if (major === 5) {
      const length = this.readLength(additional)
      const out = new Map<CborValue, CborValue>()
      for (let i = 0; i < length; i++) {
        const key = this.read(depth + 1)
        out.set(key, this.read(depth + 1))
      }
      return out
    }
    if (major === 6) {
      this.readLength(additional) // tag; the value is what we need
      return this.read(depth + 1)
    }
    if (major === 7) {
      if (additional === 20) return false
      if (additional === 21) return true
      if (additional === 22) return null
      if (additional === 23) return null
      throw new Error('Unsupported CBOR simple value')
    }
    throw new Error('Unsupported CBOR major type')
  }
}

function decodeCborFirst(bytes: Uint8Array): CborValue {
  return new CborReader(bytes).read()
}

function asMap(value: CborValue): Map<CborValue, CborValue> | null {
  return value instanceof Map ? value : null
}

function asBytes(value: CborValue | undefined): Uint8Array | null {
  return value instanceof Uint8Array ? value : null
}

function asNumber(value: CborValue | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// --- Authenticator data / COSE -------------------------------------------------

interface ParsedAuthenticatorData {
  rpIdHash: Uint8Array
  flags: number
  signCount: number
  credentialId: Uint8Array | null
  coseKey: Map<CborValue, CborValue> | null
}

function parseAuthenticatorData(bytes: Uint8Array): ParsedAuthenticatorData | null {
  if (bytes.length < 37) return null
  const rpIdHash = bytes.slice(0, 32)
  const flags = bytes[32]
  const signCount =
    bytes[33] * 16_777_216 + bytes[34] * 65_536 + bytes[35] * 256 + bytes[36]
  let offset = 37
  let credentialId: Uint8Array | null = null
  let coseKey: Map<CborValue, CborValue> | null = null

  if (flags & 0x40) {
    if (offset + 18 > bytes.length) return null
    offset += 16 // AAGUID
    const idLength = bytes[offset] * 256 + bytes[offset + 1]
    offset += 2
    if (idLength < 16 || idLength > 1024 || offset + idLength > bytes.length) return null
    credentialId = bytes.slice(offset, offset + idLength)
    offset += idLength
    try {
      coseKey = asMap(decodeCborFirst(bytes.slice(offset)))
    } catch {
      return null
    }
    if (!coseKey) return null
  }

  return { rpIdHash, flags, signCount, credentialId, coseKey }
}

interface CoseKey {
  publicKey: string
  algorithm: number
}

function coseKeyToJwk(map: Map<CborValue, CborValue>): CoseKey | null {
  const kty = asNumber(map.get(1))
  const alg = asNumber(map.get(3))
  if (kty === 2 && alg === -7) {
    const crv = asNumber(map.get(-1))
    const x = asBytes(map.get(-2))
    const y = asBytes(map.get(-3))
    if (crv !== 1 || !x || !y || x.length !== 32 || y.length !== 32) return null
    return {
      publicKey: JSON.stringify({
        kty: 'EC',
        crv: 'P-256',
        x: base64Url(x),
        y: base64Url(y),
        ext: true,
      }),
      algorithm: -7,
    }
  }
  if (kty === 3 && alg === -257) {
    const n = asBytes(map.get(-1))
    const e = asBytes(map.get(-2))
    if (!n || !e || n.length < 128 || e.length < 1) return null
    return {
      publicKey: JSON.stringify({ kty: 'RSA', n: base64Url(n), e: base64Url(e), ext: true }),
      algorithm: -257,
    }
  }
  return null
}

export function rawEcdsaToDer(raw: Uint8Array): Uint8Array | null {
  if (raw.length !== 64) return null
  const r = raw.slice(0, 32)
  const s = raw.slice(32)
  const trim = (value: Uint8Array): Uint8Array => {
    let offset = 0
    while (offset < value.length - 1 && value[offset] === 0) offset++
    const body = value.slice(offset)
    if (body[0] & 0x80) {
      const padded = new Uint8Array(body.length + 1)
      padded[0] = 0
      padded.set(body, 1)
      return padded
    }
    return body
  }
  const rBody = trim(r)
  const sBody = trim(s)
  const body = new Uint8Array(6 + rBody.length + sBody.length)
  body[0] = 0x30
  body[1] = body.length - 2
  body[2] = 0x02
  body[3] = rBody.length
  body.set(rBody, 4)
  body[4 + rBody.length] = 0x02
  body[5 + rBody.length] = sBody.length
  body.set(sBody, 6 + rBody.length)
  return body
}

function derToRawEcdsa(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null
  let offset = 2
  if (der[1] & 0x80) {
    const lengthBytes = der[1] & 0x7f
    if (lengthBytes < 1 || lengthBytes > 2 || offset + lengthBytes > der.length) return null
    offset += lengthBytes
  }
  if (offset + 2 > der.length || der[offset] !== 0x02) return null
  const rLength = der[offset + 1]
  offset += 2
  if (offset + rLength > der.length) return null
  const r = der.slice(offset, offset + rLength)
  offset += rLength
  if (offset + 2 > der.length || der[offset] !== 0x02) return null
  const sLength = der[offset + 1]
  offset += 2
  if (offset + sLength > der.length) return null
  const s = der.slice(offset, offset + sLength)
  if (r.length > 33 || s.length > 33) return null
  const raw = new Uint8Array(64)
  raw.set(r.length === 33 ? r.slice(1) : r, 32 - (r.length === 33 ? 32 : r.length))
  raw.set(s.length === 33 ? s.slice(1) : s, 64 - (s.length === 33 ? 32 : s.length))
  return raw
}

async function verifySignature(
  publicKeyJson: string,
  algorithm: number,
  data: Uint8Array,
  signature: Uint8Array,
): Promise<boolean> {
  let jwk: JsonWebKey
  try {
    jwk = JSON.parse(publicKeyJson) as JsonWebKey
  } catch {
    return false
  }
  try {
    if (algorithm === -7) {
      const raw = derToRawEcdsa(signature)
      if (!raw) return false
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify'],
      )
      return await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        arrayBufferOf(raw),
        arrayBufferOf(data),
      )
    }
    if (algorithm === -257) {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      )
      return await crypto.subtle.verify(
        { name: 'RSASSA-PKCS1-v1_5' },
        key,
        arrayBufferOf(signature),
        arrayBufferOf(data),
      )
    }
  } catch {
    return false
  }
  return false
}

// --- RP / origin --------------------------------------------------------------

export interface RelyingParty {
  rpId: string
  origin: string
}

export function relyingParty(request: Request, env: unknown): RelyingParty {
  const url = new URL(request.url)
  const configured = env as { GISTRY_WEBAUTHN_RP_ID?: unknown; GISTRY_WEBAUTHN_ORIGIN?: unknown }
  const rpId =
    typeof configured.GISTRY_WEBAUTHN_RP_ID === 'string' && configured.GISTRY_WEBAUTHN_RP_ID.trim()
      ? configured.GISTRY_WEBAUTHN_RP_ID.trim().toLowerCase()
      : url.hostname
  const origin =
    typeof configured.GISTRY_WEBAUTHN_ORIGIN === 'string' && configured.GISTRY_WEBAUTHN_ORIGIN.trim()
      ? configured.GISTRY_WEBAUTHN_ORIGIN.trim().replace(/\/+$/, '')
      : url.origin
  return { rpId, origin }
}

export function registrationOptions(
  rpId: string,
  challenge: string,
  userHandle: string,
): Record<string, unknown> {
  return {
    challenge,
    rp: { name: 'Gistory', id: rpId },
    user: { id: userHandle, name: 'gistory', displayName: 'Gistory' },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ],
    timeout: 60_000,
    attestation: 'none',
    authenticatorSelection: {
      residentKey: 'preferred',
      userVerification: 'required',
    },
    excludeCredentials: [],
  }
}

export function authenticationOptions(
  rpId: string,
  challenge: string,
  credentialId: string | null,
): Record<string, unknown> {
  return {
    challenge,
    rpId,
    timeout: 60_000,
    userVerification: 'required',
    allowCredentials: credentialId
      ? [{ type: 'public-key', id: credentialId }]
      : [],
  }
}

// --- Challenges and sessions ---------------------------------------------------

export async function createPasskeyChallenge(
  db: D1Database,
  kind: PasskeyChallengeKind,
  userHandle: string | null,
  credentialId: string | null,
  accountId: string | null = null,
  now = Date.now(),
): Promise<PasskeyChallengeRow> {
  await db.prepare('DELETE FROM passkey_challenges WHERE expires_at <= ?').bind(now).run()
  const id = base64Url(randomBytes(16))
  const challenge = base64Url(randomBytes(32))
  const expiresAt = now + PASSKEY_CHALLENGE_TTL_MS
  await db
    .prepare(
      `INSERT INTO passkey_challenges
         (id, challenge, kind, user_handle, credential_id, account_id, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, challenge, kind, userHandle, credentialId, accountId, now, expiresAt)
    .run()
  return {
    id,
    challenge,
    kind,
    user_handle: userHandle,
    credential_id: credentialId,
    account_id: accountId,
    created_at: now,
    expires_at: expiresAt,
  }
}

export async function consumePasskeyChallenge(
  db: D1Database,
  id: unknown,
  kind: PasskeyChallengeKind,
  now = Date.now(),
): Promise<PasskeyChallengeRow | null> {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null
  // One statement, so two concurrent verifies cannot both read the same
  // challenge before either deletes it.
  return await db
    .prepare(
      `DELETE FROM passkey_challenges
       WHERE id = ? AND kind = ? AND expires_at > ?
       RETURNING id, challenge, kind, user_handle, credential_id, account_id, created_at, expires_at`,
    )
    .bind(id, kind, now)
    .first<PasskeyChallengeRow>()
}

export async function issuePasskeySession(
  db: D1Database,
  credentialId: string,
  now = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  await db.prepare('DELETE FROM passkey_sessions WHERE expires_at <= ?').bind(now).run()
  const token = base64Url(randomBytes(32))
  const tokenHash = await sha256Hex(new TextEncoder().encode(token))
  const expiresAt = now + PASSKEY_SESSION_TTL_MS
  await db
    .prepare(
      'INSERT INTO passkey_sessions (token_hash, credential_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    )
    .bind(tokenHash, credentialId, now, expiresAt)
    .run()

  const rows = await db
    .prepare('SELECT token_hash, created_at FROM passkey_sessions WHERE credential_id = ?')
    .bind(credentialId)
    .all<{ token_hash: string; created_at: number }>()
  const ordered = (rows.results ?? []).slice().sort(
    (a, b) =>
      Number(b.created_at) - Number(a.created_at) ||
      (a.token_hash < b.token_hash ? 1 : a.token_hash > b.token_hash ? -1 : 0),
  )
  const keep = new Set(ordered.slice(0, MAX_ACTIVE_PASSKEY_SESSIONS).map(row => row.token_hash))
  if (!keep.has(tokenHash)) {
    const oldest = ordered.filter(row => keep.has(row.token_hash)).at(-1)
    if (oldest) keep.delete(oldest.token_hash)
    keep.add(tokenHash)
  }
  for (const row of rows.results ?? []) {
    if (keep.has(row.token_hash)) continue
    await db.prepare('DELETE FROM passkey_sessions WHERE token_hash = ?').bind(row.token_hash).run()
  }
  return { token, expiresAt }
}

export async function consumePasskeySession(
  db: D1Database,
  token: unknown,
  now = Date.now(),
): Promise<string | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 256) return null
  const tokenHash = await sha256Hex(new TextEncoder().encode(token))
  const row = await db
    .prepare(
      `DELETE FROM passkey_sessions
       WHERE token_hash = ? AND expires_at > ?
       RETURNING credential_id`,
    )
    .bind(tokenHash, now)
    .first<{ credential_id: string }>()
  return row?.credential_id ?? null
}

export async function issuePasskeyLinkCode(
  db: D1Database,
  accountId: string,
  now = Date.now(),
): Promise<{ code: string; expiresAt: number }> {
  await db.prepare('DELETE FROM passkey_link_codes WHERE expires_at <= ?').bind(now).run()
  const code = base64Url(randomBytes(24))
  const tokenHash = await sha256Hex(new TextEncoder().encode(code))
  const expiresAt = now + PASSKEY_LINK_CODE_TTL_MS
  await db
    .prepare(
      'INSERT INTO passkey_link_codes (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    )
    .bind(tokenHash, accountId, now, expiresAt)
    .run()

  const rows = await db
    .prepare('SELECT token_hash, created_at FROM passkey_link_codes WHERE account_id = ?')
    .bind(accountId)
    .all<{ token_hash: string; created_at: number }>()
  const ordered = (rows.results ?? []).slice().sort(
    (a, b) =>
      Number(b.created_at) - Number(a.created_at) ||
      (a.token_hash < b.token_hash ? 1 : a.token_hash > b.token_hash ? -1 : 0),
  )
  const keep = new Set(ordered.slice(0, MAX_ACTIVE_PASSKEY_LINK_CODES).map(row => row.token_hash))
  if (!keep.has(tokenHash)) {
    const oldest = ordered.filter(row => keep.has(row.token_hash)).at(-1)
    if (oldest) keep.delete(oldest.token_hash)
    keep.add(tokenHash)
  }
  for (const row of rows.results ?? []) {
    if (keep.has(row.token_hash)) continue
    await db.prepare('DELETE FROM passkey_link_codes WHERE token_hash = ?').bind(row.token_hash).run()
  }
  return { code, expiresAt }
}

export async function readPasskeyLinkCode(
  db: D1Database,
  code: unknown,
  now = Date.now(),
): Promise<string | null> {
  if (typeof code !== 'string' || code.length < 20 || code.length > 256) return null
  const tokenHash = await sha256Hex(new TextEncoder().encode(code))
  const row = await db
    .prepare(
      `SELECT account_id FROM passkey_link_codes
       WHERE token_hash = ? AND expires_at > ?`,
    )
    .bind(tokenHash, now)
    .first<{ account_id: string }>()
  return row?.account_id ?? null
}

export async function consumePasskeyLinkCode(
  db: D1Database,
  code: unknown,
  now = Date.now(),
): Promise<string | null> {
  if (typeof code !== 'string' || code.length < 20 || code.length > 256) return null
  const tokenHash = await sha256Hex(new TextEncoder().encode(code))
  const row = await db
    .prepare(
      `DELETE FROM passkey_link_codes
       WHERE token_hash = ? AND expires_at > ?
       RETURNING account_id`,
    )
    .bind(tokenHash, now)
    .first<{ account_id: string }>()
  return row?.account_id ?? null
}

export async function readPasskey(
  db: D1Database,
  credentialId: string,
): Promise<PasskeyRow | null> {
  return await db
    .prepare(
      `SELECT credential_id, user_handle, public_key, algorithm, sign_count, label, created_at, last_used_at, account_id
       FROM passkeys WHERE credential_id = ?`,
    )
    .bind(credentialId)
    .first<PasskeyRow>()
}

// --- Verification --------------------------------------------------------------

interface CredentialLike {
  id?: unknown
  rawId?: unknown
  response?: {
    clientDataJSON?: unknown
    attestationObject?: unknown
    authenticatorData?: unknown
    signature?: unknown
  }
}

function parseClientData(
  value: unknown,
  expectedType: string,
  challenge: string,
  origin: string,
): { bytes: Uint8Array } | null {
  const bytes = fromBase64Url(value)
  if (!bytes) return null
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown }
  try {
    data = JSON.parse(new TextDecoder().decode(bytes)) as typeof data
  } catch {
    return null
  }
  if (data.type !== expectedType) return null
  if (typeof data.challenge !== 'string' || !constantTimeEqualString(data.challenge, challenge)) return null
  if (typeof data.origin !== 'string' || data.origin !== origin) return null
  if (data.crossOrigin === true) return null
  return { bytes }
}

function credentialRawId(credential: CredentialLike): Uint8Array | null {
  const rawId = fromBase64Url(credential.rawId)
  if (!rawId) return null
  if (typeof credential.id !== 'string' || credential.id !== base64Url(rawId)) return null
  return rawId
}

export async function verifyRegistration(
  challenge: PasskeyChallengeRow,
  rpId: string,
  origin: string,
  credential: unknown,
): Promise<VerifiedRegistration | null> {
  if (!challenge.user_handle) return null
  const input = credential as CredentialLike
  if (!input || typeof input !== 'object' || !input.response) return null
  const rawId = credentialRawId(input)
  if (!rawId) return null
  const clientData = parseClientData(
    input.response.clientDataJSON,
    'webauthn.create',
    challenge.challenge,
    origin,
  )
  if (!clientData) return null
  const attestationBytes = fromBase64Url(input.response.attestationObject)
  if (!attestationBytes) return null
  let attestation: Map<CborValue, CborValue> | null
  try {
    attestation = asMap(decodeCborFirst(attestationBytes))
  } catch {
    return null
  }
  if (!attestation) return null
  const authDataBytes = asBytes(attestation.get('authData'))
  if (!authDataBytes) return null
  const parsed = parseAuthenticatorData(authDataBytes)
  if (!parsed || !parsed.credentialId || !parsed.coseKey) return null
  if (!(parsed.flags & 0x01) || !(parsed.flags & 0x04) || !(parsed.flags & 0x40)) return null
  if (!constantTimeEqualBytes(parsed.rpIdHash, await sha256(new TextEncoder().encode(rpId)))) {
    return null
  }
  if (!constantTimeEqualBytes(parsed.credentialId, rawId)) return null
  const cose = coseKeyToJwk(parsed.coseKey)
  if (!cose) return null
  return {
    credentialId: base64Url(rawId),
    userHandle: challenge.user_handle,
    publicKey: cose.publicKey,
    algorithm: cose.algorithm,
    signCount: parsed.signCount,
  }
}

export async function verifyAssertion(
  challenge: PasskeyChallengeRow,
  rpId: string,
  origin: string,
  credential: unknown,
  passkey: PasskeyRow,
): Promise<VerifiedAssertion | null> {
  const input = credential as CredentialLike
  if (!input || typeof input !== 'object' || !input.response) return null
  const rawId = credentialRawId(input)
  if (!rawId) return null
  if (!constantTimeEqualString(base64Url(rawId), passkey.credential_id)) return null
  if (challenge.credential_id && !constantTimeEqualString(challenge.credential_id, passkey.credential_id)) {
    return null
  }
  const clientData = parseClientData(
    input.response.clientDataJSON,
    'webauthn.get',
    challenge.challenge,
    origin,
  )
  if (!clientData) return null
  const authDataBytes = fromBase64Url(input.response.authenticatorData)
  const signature = fromBase64Url(input.response.signature)
  if (!authDataBytes || !signature) return null
  const parsed = parseAuthenticatorData(authDataBytes)
  if (!parsed || !(parsed.flags & 0x01) || !(parsed.flags & 0x04)) return null
  if (!constantTimeEqualBytes(parsed.rpIdHash, await sha256(new TextEncoder().encode(rpId)))) {
    return null
  }
  if (Number(passkey.sign_count) > 0 && parsed.signCount > 0 && parsed.signCount <= Number(passkey.sign_count)) {
    return null
  }
  const signed = new Uint8Array(authDataBytes.length + 32)
  signed.set(authDataBytes)
  signed.set(await sha256(clientData.bytes), authDataBytes.length)
  if (!(await verifySignature(passkey.public_key, Number(passkey.algorithm), signed, signature))) {
    return null
  }
  return { signCount: parsed.signCount }
}

export async function storePasskey(
  db: D1Database,
  registration: VerifiedRegistration,
  label: string | null,
  accountId: string | null = null,
  now = Date.now(),
): Promise<boolean> {
  // RETURNING is the reliable "did this insert happen" signal. D1 exposes
  // affected rows under meta.changes, and treating an absent top-level
  // `changes` as success would let a second registration reuse an existing
  // credential id and mint a session for the row it did not write.
  const inserted = await db
    .prepare(
      `INSERT OR IGNORE INTO passkeys
         (credential_id, user_handle, public_key, algorithm, sign_count, label, created_at, last_used_at, account_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)
       RETURNING credential_id`,
    )
    .bind(
      registration.credentialId,
      registration.userHandle,
      registration.publicKey,
      registration.algorithm,
      registration.signCount,
      label,
      now,
      accountId ?? registration.credentialId,
    )
    .first<{ credential_id: string }>()
  return Boolean(inserted)
}

export async function touchPasskey(
  db: D1Database,
  credentialId: string,
  signCount: number,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare('UPDATE passkeys SET sign_count = ?, last_used_at = ? WHERE credential_id = ?')
    .bind(signCount, now, credentialId)
    .run()
}
