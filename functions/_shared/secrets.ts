// Shared helpers for the one-time-secret routes.
//
// The relay is blind: the URL key, the file key, and the password never reach
// this module. It stores the wrapped file key, a SHA-256 verifier, and opaque
// ciphertext. R2 holds the bytes when the binding exists; the D1 `payload`
// column is the local/self-host fallback.

import type { D1Database } from './sync'
import { CORS_HEADERS, json } from './sync'

// --- Tiers and limits --------------------------------------------------------

export type SecretTier = 'free' | 'pro'

export interface SecretLimits {
  textBytes: number
  images: number
  imageBytes: number
  totalBytes: number
  activeSecrets: number
  activeBytes: number
  createsPerDay: number
  bytesPerDay: number
}

export const FREE_SECRET_LIMITS: SecretLimits = {
  textBytes: 256 * 1024,
  images: 6,
  imageBytes: 4 * 1024 * 1024,
  totalBytes: 12 * 1024 * 1024,
  activeSecrets: 25,
  activeBytes: 100 * 1024 * 1024,
  createsPerDay: 25,
  bytesPerDay: 150 * 1024 * 1024,
}

export const PRO_SECRET_LIMITS: SecretLimits = {
  textBytes: 2 * 1024 * 1024,
  images: 24,
  imageBytes: 10 * 1024 * 1024,
  // The request-body ceiling is the real limit in this slice. Raise both
  // together when the upload path streams instead of buffering.
  totalBytes: 20 * 1024 * 1024,
  activeSecrets: 500,
  activeBytes: 5 * 1024 * 1024 * 1024,
  createsPerDay: 500,
  bytesPerDay: 1024 * 1024 * 1024,
}

export function limitsForTier(tier: SecretTier): SecretLimits {
  return tier === 'pro' ? PRO_SECRET_LIMITS : FREE_SECRET_LIMITS
}

// The Pro total cap is 20 MiB; the request body needs a little headroom for
// the metadata headers and the encryption envelope.
export const MAX_SECRET_BODY_BYTES = 24_000_000
// A plan's totalBytes counts the plaintext container; the wire body adds the
// AES-GCM IV/tag and the GSEC1 headers (up to 24 image names). Allow that
// envelope so a secret exactly at the plan cap is not refused after the client
// accepted it.
export const SECRET_ENVELOPE_OVERHEAD = 16 * 1024
export const SECRET_LEASE_MS = 60_000
export const ENTITLEMENT_TTL_MS = 30 * 24 * 60 * 60_000

/** Keep a subject's active tokens bounded; 30-day tokens otherwise accumulate. */
export const MAX_ACTIVE_ENTITLEMENTS = 20
/** The daily ledger only needs today; 90 days keeps a useful audit trail. */
export const SECRET_USAGE_RETENTION_MS = 90 * 24 * 60 * 60_000

// --- Validation --------------------------------------------------------------

export function isValidSecretId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(id)
}

export function isValidKeyCheck(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/** `iv.cipher`, base64 or base64url. The wrapped file key is small. */
export function isValidWrappedKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[A-Za-z0-9+/=_-]{12,4096}\.[A-Za-z0-9+/=_-]{12,4096}$/.test(value)
  )
}

export function isValidClaimId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value)
}

export function isValidSecretSubject(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (/^chain:[A-Za-z0-9-]{8,64}$/.test(value) ||
      /^device:[A-Za-z0-9_-]{4,128}$/.test(value) ||
      /^passkey:[A-Za-z0-9_-]{16,2048}$/.test(value))
  )
}

/**
 * Parse an expiry header. `0`, `null`, and an empty value mean unlimited.
 * A finite expiry must be at least a minute out and at most a year out.
 */
export function parseExpiresAt(
  raw: string | null,
  now = Date.now(),
): { ok: true; value: number | null } | { ok: false } {
  if (raw == null || raw === '' || raw === '0' || raw === 'null') {
    return { ok: true, value: null }
  }
  const value = Number(raw)
  if (!Number.isFinite(value)) return { ok: false }
  const ms = Math.floor(value)
  if (ms < now + 60_000 || ms > now + 365 * 24 * 60 * 60_000) return { ok: false }
  return { ok: true, value: ms }
}

// --- Entitlements ------------------------------------------------------------

export interface Entitlement {
  subject: string
  tier: SecretTier
  limits: SecretLimits
  expiresAt: number
}

export function newOpaqueToken(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
}

export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function issueEntitlement(
  db: D1Database,
  subject: string,
  tier: SecretTier,
  now = Date.now(),
): Promise<{ token: string; entitlement: Entitlement }> {
  const token = newOpaqueToken()
  const tokenHash = await hashToken(token)
  const expiresAt = now + ENTITLEMENT_TTL_MS
  await db
    .prepare(
      'INSERT INTO secret_entitlements (token_hash, subject, tier, created_at, expires_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(tokenHash, subject, tier, now, expiresAt, now)
    .run()
  await db
    .prepare(
      `DELETE FROM secret_entitlements
       WHERE subject = ? AND expires_at <= ?`,
    )
    .bind(subject, now)
    .run()
  const rows = await db
    .prepare('SELECT token_hash, created_at FROM secret_entitlements WHERE subject = ?')
    .bind(subject)
    .all<{ token_hash: string; created_at: number }>()
  const ordered = (rows.results ?? [])
    .slice()
    .sort(
      (a, b) =>
        Number(b.created_at) - Number(a.created_at) ||
        (a.token_hash < b.token_hash ? 1 : a.token_hash > b.token_hash ? -1 : 0),
    )
  const keep = new Set(ordered.slice(0, MAX_ACTIVE_ENTITLEMENTS).map(row => row.token_hash))
  // A same-millisecond tie must never prune the token we just minted.
  if (!keep.has(tokenHash)) {
    const oldest = ordered.filter(row => keep.has(row.token_hash)).at(-1)
    if (oldest) keep.delete(oldest.token_hash)
    keep.add(tokenHash)
  }
  for (const row of rows.results ?? []) {
    if (keep.has(row.token_hash)) continue
    await db
      .prepare('DELETE FROM secret_entitlements WHERE token_hash = ?')
      .bind(row.token_hash)
      .run()
  }
  return {
    token,
    entitlement: { subject, tier, limits: limitsForTier(tier), expiresAt },
  }
}

export async function readEntitlementToken(
  db: D1Database,
  token: unknown,
  now = Date.now(),
): Promise<Entitlement | null> {
  if (typeof token !== 'string' || token.length < 20 || token.length > 256) return null

  const tokenHash = await hashToken(token)
  const row = await db
    .prepare('SELECT subject, tier, expires_at FROM secret_entitlements WHERE token_hash = ?')
    .bind(tokenHash)
    .first<{ subject: string; tier: string; expires_at: number }>()
  if (!row) return null

  if (Number(row.expires_at) <= now) {
    await db.prepare('DELETE FROM secret_entitlements WHERE token_hash = ?').bind(tokenHash).run()
    return null
  }

  await db
    .prepare('UPDATE secret_entitlements SET last_seen = ? WHERE token_hash = ?')
    .bind(now, tokenHash)
    .run()

  const tier: SecretTier = row.tier === 'pro' ? 'pro' : 'free'
  return {
    subject: row.subject,
    tier,
    limits: limitsForTier(tier),
    expiresAt: Number(row.expires_at),
  }
}

export async function readEntitlement(
  db: D1Database,
  request: Request,
  now = Date.now(),
): Promise<Entitlement | null> {
  const header = request.headers.get('authorization') || ''
  if (!header.startsWith('Bearer ')) return null
  return await readEntitlementToken(db, header.slice(7).trim(), now)
}

/** Constant-time string comparison for the optional pro code. */
export function constantTimeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Maintenance endpoints are disabled unless a token is configured. The daily
 * job calls them with that token; an unset token is a hard off switch, not an
 * open door.
 */
export function maintenanceTokenOk(request: Request, env: unknown): boolean {
  const configured = (env as { GISTRY_MAINTENANCE_TOKEN?: string } | undefined)
    ?.GISTRY_MAINTENANCE_TOKEN
  if (!configured) return false
  const header = request.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  return Boolean(token) && constantTimeEqualString(configured, token)
}

/**
 * A manual pro-code path until billing exists. `GISTRY_PRO_CODE` may be a
 * comma-separated list. No code means free; a wrong code is refused rather
 * than silently downgraded.
 */
export function tierFromProCode(
  code: unknown,
  env: unknown,
): { ok: true; tier: SecretTier } | { ok: false } {
  if (code == null || code === '') return { ok: true, tier: 'free' }
  if (typeof code !== 'string' || code.length > 256) return { ok: false }
  const configured = (env as { GISTRY_PRO_CODE?: string } | undefined)?.GISTRY_PRO_CODE || ''
  const candidates = configured.split(',').map(v => v.trim()).filter(Boolean)
  if (!candidates.length) return { ok: false }
  return candidates.some(candidate => constantTimeEqualString(candidate, code))
    ? { ok: true, tier: 'pro' }
    : { ok: false }
}

// --- Turnstile ---------------------------------------------------------------

/**
 * Verify a Turnstile token when the deployment configures a secret. With no
 * secret (local dev, self-host), enrollment is allowed; the per-IP guard is
 * still in front of it.
 */
export async function verifyTurnstile(
  env: unknown,
  token: unknown,
  ip: string | null,
): Promise<boolean> {
  const secret = (env as { GISTRY_TURNSTILE_SECRET?: string } | undefined)?.GISTRY_TURNSTILE_SECRET
  if (!secret) return true
  if (typeof token !== 'string' || !token) return false

  const form = new URLSearchParams({ secret, response: token })
  if (ip) form.set('remoteip', ip)
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
      // A stuck verification call must not hold the enrollment request open;
      // a timeout is a failed challenge, which the caller already handles.
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(5_000) : undefined,
    })
    const data = (await res.json()) as { success?: boolean }
    return data.success === true
  } catch {
    return false
  }
}

// --- Quota ------------------------------------------------------------------

export interface SecretUsage {
  activeSecrets: number
  activeBytes: number
  createsToday: number
  bytesToday: number
}

export async function readUsage(
  db: D1Database,
  subject: string,
  now = Date.now(),
): Promise<SecretUsage> {
  const active = await db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(size), 0) AS b
       FROM secrets
       WHERE creator_subject = ? AND status = 'active'
         AND (expires_at IS NULL OR expires_at > ?)`,
    )
    .bind(subject, now)
    .first<{ c: number; b: number }>()

  const dayStart = now - (now % 86_400_000)
  const today = await db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(bytes), 0) AS b
       FROM secret_usage
       WHERE subject = ? AND created_at >= ?`,
    )
    .bind(subject, dayStart)
    .first<{ c: number; b: number }>()

  return {
    activeSecrets: Number(active?.c) || 0,
    activeBytes: Number(active?.b) || 0,
    createsToday: Number(today?.c) || 0,
    bytesToday: Number(today?.b) || 0,
  }
}

/** Charge an admitted create. Call only after the metadata row exists. */
export async function recordSecretUsage(
  db: D1Database,
  subject: string,
  bytes: number,
  now = Date.now(),
): Promise<void> {
  await db
    .prepare('INSERT INTO secret_usage (subject, bytes, created_at) VALUES (?, ?, ?)')
    .bind(subject, bytes, now)
    .run()
}

export function quotaError(
  code: string,
  message: string,
  usage: SecretUsage,
  limits: SecretLimits,
): Response {
  return json({ error: message, code, usage, limits }, 403)
}

export async function checkCreateQuota(
  db: D1Database,
  subject: string,
  limits: SecretLimits,
  size: number,
  now = Date.now(),
): Promise<Response | null> {
  const usage = await readUsage(db, subject, now)
  if (usage.activeSecrets + 1 > limits.activeSecrets) {
    return quotaError(
      'active_secrets',
      'You have reached the active-secret limit for your plan. Reveal or delete one first.',
      usage,
      limits,
    )
  }
  if (usage.activeBytes + size > limits.activeBytes) {
    return quotaError(
      'active_bytes',
      'You have reached the active-storage limit for your plan. Delete an old secret or upgrade.',
      usage,
      limits,
    )
  }
  if (usage.createsToday + 1 > limits.createsPerDay) {
    return quotaError(
      'creates_per_day',
      'You have reached the daily secret limit for your plan.',
      usage,
      limits,
    )
  }
  if (usage.bytesToday + size > limits.bytesPerDay) {
    return quotaError(
      'bytes_per_day',
      'You have reached the daily upload budget for your plan.',
      usage,
      limits,
    )
  }
  return null
}

// --- Payload storage (R2 preferred, D1 fallback) ----------------------------

export interface R2ObjectLike {
  arrayBuffer(): Promise<ArrayBuffer>
}

export interface R2ListedObject {
  key: string
  uploaded?: Date | string
}

export interface R2ListPage {
  objects: R2ListedObject[]
  truncated?: boolean
  cursor?: string
}

export interface R2BucketLike {
  put(key: string, value: ArrayBuffer): Promise<unknown>
  get(key: string): Promise<R2ObjectLike | null>
  delete(key: string): Promise<void>
  /** Present on real R2 bindings; the D1-only fallback has no bucket at all. */
  list?(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<R2ListPage>
}

/** D1 rows are capped well below the R2 path; base64 inflates the stored value. */
export const D1_PAYLOAD_MAX_BYTES = 1_000_000

export function secretsBucket(env: unknown): R2BucketLike | null {
  const bucket = (env as { GISTRY_SECRETS?: R2BucketLike } | undefined)?.GISTRY_SECRETS
  return bucket ?? null
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function newSecretId(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)))
}

export interface StoredPayload {
  objectKey: string
  /** base64 ciphertext when R2 is unavailable; null when R2 holds it. */
  payload: string | null
}

export async function putSecretPayload(
  env: unknown,
  id: string,
  bytes: Uint8Array,
): Promise<StoredPayload> {
  // The random suffix keeps two creates that collide on a client-chosen id
  // from overwriting each other's object before the D1 uniqueness check runs.
  const objectKey = `secrets/${id}-${newOpaqueToken()}`
  const bucket = secretsBucket(env)
  if (bucket) {
    const copy = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer
    await bucket.put(objectKey, copy)
    return { objectKey, payload: null }
  }
  return { objectKey, payload: bytesToBase64(bytes) }
}

export interface SecretPayloadRow {
  object_key: string
  payload: string | null
  size: number
}

export async function getSecretPayload(
  env: unknown,
  row: SecretPayloadRow,
): Promise<Uint8Array | null> {
  if (row.payload != null && row.payload !== '') return base64ToBytes(String(row.payload))
  const bucket = secretsBucket(env)
  if (!bucket) return null
  const object = await bucket.get(row.object_key)
  if (!object) return null
  return new Uint8Array(await object.arrayBuffer())
}

export async function deleteSecretPayload(env: unknown, row: SecretPayloadRow): Promise<void> {
  const bucket = secretsBucket(env)
  if (bucket) await bucket.delete(row.object_key)
}

export function binaryResponse(bytes: Uint8Array): Response {
  const body = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(bytes.byteLength),
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
    },
  })
}

export function clientCountry(request: Request): string {
  const raw = (request.headers.get('cf-ipcountry') || '').trim().toUpperCase()
  return /^[A-Z]{2}$/.test(raw) ? raw : ''
}
