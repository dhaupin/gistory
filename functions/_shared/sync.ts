// Shared helpers for the /sync Pages Functions.
//
// The server is deliberately "blind": it stores opaque encrypted blobs and
// hands out monotonically increasing sequence numbers. It never sees plaintext
// and never needs the passphrase.
//
// Files/directories prefixed with "_" are ignored by the Pages router, so this
// module is not exposed as an endpoint.

// --- Minimal D1 surface (avoids requiring @cloudflare/workers-types) --------

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  run(): Promise<{ success: boolean; changes?: number; meta?: { changes?: number } }>
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement
  /**
   * D1's atomic statement batch. Optional because the in-memory test doubles
   * implement only `prepare`; a caller that needs atomicity must fall back
   * explicitly when it is absent.
   */
  batch?<T = unknown>(
    statements: D1PreparedStatement[],
  ): Promise<Array<{ success?: boolean; changes?: number; meta?: { changes?: number }; results?: T[] }>>
}

/** D1 reports affected rows under `meta.changes`; older fakes use top level. */
export function affectedRows(
  result: { changes?: number; meta?: { changes?: number } } | null | undefined,
): number {
  return Number(result?.meta?.changes ?? result?.changes ?? 0)
}

// --- HTTP helpers ------------------------------------------------------------

// The app and its API share one origin (Pages Functions beside the SPA), and the
// npm client is Node, so nothing here needs a cross-origin read. The wildcard
// that used to sit in this set let any page read a response it could provoke;
// `corsOrigin` is how a deployment that does want a browser client allows one.
export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  // `X-Gistry-Write-Secret` is the status route's roster capability: the
  // device id is public (it rides pull rows), so the secret is the only proof
  // a caller is a member. The secrets routes add the metadata headers and a
  // bearer entitlement. Allowed for cross-origin npm consumers.
  'Access-Control-Allow-Headers':
    'Content-Type, X-Gistry-Write-Secret, Authorization, X-Gistry-Secret-Id, X-Gistry-Key-Check, X-Gistry-Wrapped-Key, X-Gistry-Expires-At, X-Gistry-Password',
  // Responses carry chain ids, device names, and sequence numbers. They are
  // harmless to a caller who already knows the chain, but no intermediary has
  // any reason to cache them — and a cached device list would leak.
  'Cache-Control': 'no-store',
}

/**
 * The origin headers for one request, given a deployment's allowlist.
 *
 * `allowlist` is a comma-separated list of exact origins; `*` is the explicit
 * opt-in to the wildcard this module used to ship unconditionally. Nothing is
 * returned for an origin that is not listed, so a browser blocks the read.
 *
 * Pure on purpose: Pages Functions get their bindings from `context.env`, so
 * the caller passes the value rather than this module reaching for one.
 */
export function corsOrigin(
  origin: string | null | undefined,
  allowlist: string | undefined,
): Record<string, string> {
  if (!origin) return {}
  const allowed = (allowlist ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (allowed.includes('*')) return { 'Access-Control-Allow-Origin': '*' }
  if (!allowed.includes(origin)) return { Vary: 'Origin' }
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
}

export function json(
  data: unknown,
  status = 200,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS, ...extra },
  })
}

export function errorResponse(
  message: string,
  status = 400,
  extra: Record<string, string> = {},
): Response {
  return json({ error: message }, status, extra)
}

export function preflight(extra: Record<string, string> = {}): Response {
  return new Response(null, { status: 204, headers: { ...CORS_HEADERS, ...extra } })
}

// --- Validation --------------------------------------------------------------

// chainId doubles as the PBKDF2 salt, so keep it URL-safe and bounded.
export function isValidChainId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id)
}

export function isValidDeviceId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{4,128}$/.test(id)
}

/**
 * The caller's IP, as recorded by the edge (`CF-Connecting-IP`). The relay
 * stores the LAST one seen per device so the Devices tab can flag an
 * unfamiliar address. Sanitized to the characters IPs use — never parsed as
 * v4/v6 structure, because the honest use here is display, not tracing.
 * `X-Forwarded-For` is deliberately ignored: it is client-forged. An absent
 * header (tests, `wrangler dev`) yields '' and nothing is stored.
 */
export function clientIp(request: Request): string {
  const raw = request.headers.get('CF-Connecting-IP') || ''
  return /^[0-9a-fA-F:.]{3,45}$/.test(raw.trim()) ? raw.trim().slice(0, 45) : ''
}

// --- Write capability --------------------------------------------------------
//
// A chain is only writable by a device holding the random write secret that was
// generated when the chain was created. The server keeps SHA-256 of it and
// never the secret itself, and never anything derived from the passphrase, so
// the relay stays blind to key material.

/** base64url, 43 chars for 32 bytes. URL-safe so it survives a QR / copy-paste. */
export function isValidWriteSecret(secret: unknown): secret is string {
  return typeof secret === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(secret)
}

/** SHA-256 of the write secret, hex encoded. */
export async function hashWriteSecret(secret: string): Promise<string> {
  const bytes = new TextEncoder().encode(secret)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * Compare two hex digests without leaking their contents through timing.
 *
 * A naive `a === b` returns as soon as it finds a difference, which leaks how
 * many leading characters were correct. Hashes are compared in full either way.
 */
export function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * Parse a JSON request body, bounded.
 *
 * The bound matters. `request.json()` buffers and parses the *entire* body
 * before any of our validation runs, so `MAX_PAYLOAD_BYTES` alone — which only
 * inspects the `data` field afterwards — does nothing to stop a caller making
 * the relay allocate and parse a very large body. Two checks, because either
 * one alone is incomplete:
 *
 *   1. The declared `Content-Length`, checked BEFORE reading. This rejects an
 *      oversized body without buffering it at all, which is the case that
 *      matters for the cheap attack.
 *   2. The real length after reading, which covers a chunked request that
 *      declares no length (or lies about it).
 *
 * The platform's own request-size cap is the outer bound on the second case —
 * this is the layer that keeps us from parsing something we will only reject.
 */
/**
 * Read a raw request body without buffering past `maxBytes`.
 *
 * `readJson` can only check the real length after `request.text()` has already
 * buffered the whole body. The secrets create route needs the same protection
 * for opaque ciphertext, so it reads the stream itself and cancels as soon as
 * the running total crosses the cap.
 */
export async function readBytes(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) return null

  let reader: ReadableStreamDefaultReader<Uint8Array>
  try {
    if (!request.body) return new Uint8Array(0)
    reader = request.body.getReader()
  } catch {
    return null
  }

  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } catch {
    return null
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

export async function readJson(
  request: Request,
  maxBytes = MAX_BODY_BYTES,
): Promise<any | null> {
  const bytes = await readBytes(request, maxBytes)
  if (!bytes) return null
  let text: string
  try {
    text = new TextDecoder().decode(bytes)
  } catch {
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// --- Storage operations ------------------------------------------------------

export const MAX_PAYLOAD_BYTES = 5_000_000

/**
 * Attachment-byte ceiling for /sync/attach, and its strict ciphertext grammar.
 *
 * A 4MB image ends up as base64 (~5.3MB) INSIDE the encrypted envelope, so the
 * wire string can run ~7MB — hence 8MB here, a ceiling for the largest honest
 * upload, not a tight budget. The grammar is stricter than push's: an
 * attachment payload is exactly `iv.cipher` base64 (the agent's
 * encryptPayload shape), which lets a malformed request refuse on shape before
 * it ever reaches a guard bucket.
 */
export const MAX_ATTACHMENT_BLOB_BYTES = 8_000_000

/** Attachment ids are app-generated (`att_` + base36 pieces): URL-safe, bounded. */
export function isValidAttId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(id)
}

/** The ciphertext shape every attachment body must have: `iv.cipher` base64. */
export function isValidCiphertextShape(data: unknown): data is string {
  return (
    typeof data === 'string' &&
    /^[A-Za-z0-9+/=_-]+\.[A-Za-z0-9+/=_-]+$/.test(data)
  )
}

/**
 * Ceiling on the whole request body, independent of the encrypted-payload cap.
 *
 * Generous on purpose: the largest legitimate body is a max-size push, which is
 * `MAX_PAYLOAD_BYTES` plus a little JSON envelope. This is a backstop against a
 * caller sending something wildly oversized, not a tight budget.
 */
export const MAX_BODY_BYTES = 6_000_000

/**
 * Create the chain row if it does not exist. The write-secret hash rides the
 * same INSERT, so a newly created chain is secured in one statement: a
 * transient failure cannot leave a row that exists without a secret and can
 * never be claimed afterwards.
 *
 * Returns true only when this call created the row.
 */
export async function ensureChain(
  db: D1Database,
  chainId: string,
  pushHash: string,
): Promise<boolean> {
  const row = await db
    .prepare(
      'INSERT OR IGNORE INTO chains (id, created_at, version, push_hash) VALUES (?, ?, 1, ?)',
    )
    .bind(chainId, Date.now(), pushHash)
    .run()
  return affectedRows(row) > 0
}

/** The stored write-secret hash for a chain, or null when it is not secured yet. */
export async function getChainPushHash(db: D1Database, chainId: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT push_hash FROM chains WHERE id = ?')
    .bind(chainId)
    .first<{ push_hash: string | null }>()
  const value = row?.push_hash
  return value == null || value === '' ? null : String(value)
}

/** True when this chain was created by this very call (so we may set its secret). */
export async function chainIsNew(db: D1Database, chainId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT push_hash FROM chains WHERE id = ?')
    .bind(chainId)
    .first<{ push_hash: string | null }>()
  return row == null
}

export async function chainExists(db: D1Database, chainId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM chains WHERE id = ?')
    .bind(chainId)
    .first<{ id: string }>()
  return row != null
}

export async function getChainVersion(db: D1Database, chainId: string): Promise<number> {
  const row = await db
    .prepare('SELECT version FROM chains WHERE id = ?')
    .bind(chainId)
    .first<{ version: number }>()
  return row ? Number(row.version) : 1
}

export async function registerDevice(
  db: D1Database,
  chainId: string,
  deviceId: string,
  deviceName: string,
  ip = '',
): Promise<void> {
  // Keyed by (chain_id, id), not bare id: one row per (chain, device) pair.
  // A device joining a second chain gets a second row — re-keying by bare id
  // would MOVE the row out of the first chain and drop it from that chain's
  // device list. Re-registering the same pair just refreshes name/last_seen
  // and (when the edge recorded one) the address it is calling from.
  await db
    .prepare(
      `INSERT INTO devices (chain_id, id, name, last_seen, last_ip)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(chain_id, id) DO UPDATE SET
         name = excluded.name,
         last_seen = excluded.last_seen,
         -- Only touch the address when this call saw one; a registration
         -- without a header (tests) must not erase a real device's history.
         last_ip = CASE WHEN excluded.last_ip != ''
                        THEN excluded.last_ip ELSE devices.last_ip END`,
    )
    .bind(chainId, deviceId, deviceName, Date.now(), ip)
    .run()
}

/**
 * True when `deviceId` has a registered row in this chain.
 *
 * Membership is the roster-read capability: a device is a member once it has
 * registered WITH the chain's write secret (see handshake), so this is the
 * gate `/sync/status` uses to decide whether to reveal the device list. A
 * caller that never registered (or registered without the secret, which no
 * longer creates a row) is not a member and sees no names.
 */
export async function deviceIsMember(
  db: D1Database,
  chainId: string,
  deviceId: string,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM devices WHERE chain_id = ? AND id = ? LIMIT 1')
    .bind(chainId, deviceId)
    .first<{ ok: number }>()
  return row != null
}

export async function touchDevice(
  db: D1Database,
  chainId: string,
  deviceId: string,
  ip = '',
): Promise<void> {
  await db
    .prepare(
      `UPDATE devices SET last_seen = ?,
       last_ip = CASE WHEN ? != '' THEN ? ELSE last_ip END
       WHERE id = ? AND chain_id = ?`,
    )
    .bind(Date.now(), ip, ip, deviceId, chainId)
    .run()
}

export async function serverSeq(db: D1Database, chainId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM blobs WHERE chain_id = ?')
    .bind(chainId)
    .first<{ seq: number }>()
  return row ? Number(row.seq) || 0 : 0
}

export interface DeviceRow {
  id: string
  name: string
  last_seen: number
  last_ip: string | null
}

export interface DeviceInfo {
  id: string
  name: string
  lastSeen: number
  /** Last address the relay saw this device call from ('' when never recorded). */
  lastIp?: string
}

export async function listDevices(db: D1Database, chainId: string): Promise<DeviceInfo[]> {
  const { results } = await db
    .prepare(
      'SELECT id, name, last_seen, last_ip FROM devices WHERE chain_id = ? ORDER BY last_seen DESC LIMIT 50',
    )
    .bind(chainId)
    .all<DeviceRow>()
  return (results || []).map(row => ({
    id: row.id,
    name: row.name,
    lastSeen: Number(row.last_seen) || 0,
    lastIp: row.last_ip || undefined,
  }))
}

/**
 * Append an encrypted blob with the next sequence number for the chain.
 * MAX(seq)+1 is computed inside the INSERT so it is a single atomic statement;
 * D1 serializes writes, and we retry once in a blue moon on a PK collision.
 */
export async function appendBlob(
  db: D1Database,
  chainId: string,
  deviceId: string,
  data: string,
): Promise<number> {
  let lastError: unknown = null

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const row = await db
        .prepare(
          `INSERT INTO blobs (chain_id, seq, device_id, data, created_at)
           SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?
           FROM blobs WHERE chain_id = ?
           RETURNING seq`,
        )
        .bind(chainId, deviceId, data, Date.now(), chainId)
        .first<{ seq: number }>()
      if (row) return Number(row.seq)
    } catch (err) {
      lastError = err
    }
  }

  throw lastError ?? new Error('Could not allocate a sequence number')
}
