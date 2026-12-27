// 📋 SyncAgent - Client-Side Encryption & Sync
// Gistory Sync Chain - Browser Side
// ================================
//
// Key model (Brave-style chain):
//   passphrase + chainId  --PBKDF2-->  AES-GCM master key
//
// The chainId is the *salt* and the chain identifier. It travels in the
// pairing token/QR, never the passphrase. Every device that has the same
// passphrase and the same chainId derives the SAME key, so blobs pushed by
// one device can be decrypted by the others. The server only ever sees
// ciphertext.

// --- Storage keys -----------------------------------------------------------
//
// Rollout step 1 of labs/prd-sync.md: identity and watermarks moved from
// localStorage to the IndexedDB-backed layer, because a future service worker
// (which cannot read localStorage) must be able to hydrate these before it
// touches the relay. For now reads stay gated behind ensureStorageReady(),
// which the page boot runs before the agent is ever constructed, and which
// agent.init() runs itself so tests and callers without the gate still work.
// In environments without IndexedDB (bun/smoke) the layer degrades to the
// same localStorage behavior this file always had — the fake storage the
// smoke test injects is what the agent still gets behind there.

import { ensureStorageReady, stGetString, stSetString } from './idb'

const DEVICE_ID_KEY = 'gistory_device_id'
const DEVICE_NAME_KEY = 'gistory_device_name'
const seqKey = (chainId: string) => `gistory_seq_${chainId}`

// --- Small helpers ----------------------------------------------------------

function generateUUID(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = crypto.getRandomValues(new Uint8Array(1))[0] % 16
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16)
  })
}

const enc = new TextEncoder()
const dec = new TextDecoder()

function buf2base64(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let binary = ''
  bytes.forEach(b => (binary += String.fromCharCode(b)))
  return btoa(binary)
}

function base642buf(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

// --- Crypto (client side only) ---------------------------------------------

export async function deriveKey(passphrase: string, salt: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  )

  return crypto.subtle.deriveKey(
    // Copy into an ArrayBuffer-backed view: TS 5.9 types TextEncoder's output
    // as Uint8Array<ArrayBufferLike>, which WebCrypto's BufferSource refuses.
    { name: 'PBKDF2', salt: new Uint8Array(enc.encode(salt)), iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function encryptPayload(data: unknown, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  // Same narrowing as the salt: the helper's return annotation widens to
  // Uint8Array<ArrayBufferLike> under TS 5.9, and WebCrypto wants ArrayBuffer.
  const plaintext = new Uint8Array(await encodeSyncPayload(data))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext,
  )
  return buf2base64(iv) + '.' + buf2base64(ciphertext)
}

export async function decryptPayload<T = unknown>(payload: string, key: CryptoKey): Promise<T> {
  const [iv64, data64] = payload.split('.')
  if (!iv64 || !data64) throw new Error('malformed ciphertext')
  // `base642buf`'s return annotation widens to Uint8Array<ArrayBufferLike>
  // under TS 5.9; copy into the ArrayBuffer-backed view WebCrypto accepts.
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(base642buf(iv64)) },
    key,
    new Uint8Array(base642buf(data64)),
  )
  return JSON.parse(await decodeSyncPayload(plaintext)) as T
}

// --- Compression inside the encrypted payload ---------------------------------

/**
 * The full-state snapshot is mostly prompt text, which deflates ~10×, so the
 * JSON is DEFLATEd BEFORE encryption whenever that actually makes it smaller.
 * This pushes the 5 MB relay payload cap (a hard 413 that quietly idles the
 * push scheduler) ~10× further out — few hundred MB of raw JSON instead of
 * a few dozen MB — at the cost of one streaming compress per push.
 *
 * No protocol change: the server already treats `data` as opaque ciphertext.
 * Format IS versioned though, with a single tag byte in front of the body
 * the sender and receiver agree on:
 *
 *   [0x01] raw JSON bytes      (uncompressed, the fallback everywhere)
 *   [0x02] deflate-raw bytes   of the same JSON
 *   <tag-less>                 the FIRST payloads ever pushed — no tag was
 *                              written, and JSON famously starts with `{`
 *                              (0x7b), which is neither tag, so they fall
 *                              through to the legacy branch and keep
 *                              decrypting forever.
 *
 * Compression wins are decided per payload (compressed iff strictly smaller,
 * and only when the platform has CompressionStream at all), so incompressible
 * snapshots pay nothing and a browser lacking streams keeps working exactly
 * as before. Deflate-raw (no zlib wrapper) because the wrapper's two bytes
 * and check value buy nothing inside an AEAD envelope.
 *
 * Security notes, both checked before shipping this:
 *   • No compression oracle: CRIME-style length leaks need attacker-chosen
 *     content sharing one compression context. Each payload deflates
 *     independently with no dictionary or state carried across pushes, and
 *     payload SIZE was already visible to the relay before this change —
 *     the observation surface is unchanged.
 *   • The tag byte is INSIDE the authenticated envelope, so flipping
 *     raw↔deflate on the wire fails the AEAD check rather than misreading.
 *   • A decompression bomb is bounded explicitly: DEFLATE can expand far
 *     beyond the relay's ciphertext cap, so decodeSyncPayload stops reading
 *     at MAX_DECODED_PLAINTEXT_BYTES (64 MB) and refuses the blob instead of
 *     allocating unbounded memory. A hostile writer with the chain secret
 *     could always fill that budget some other way; compression changes the
 *     cap's meaning, not its ceiling.
 */

const TAG_RAW = 0x01
const TAG_DEFLATE = 0x02

/**
 * Ceiling on an INFLATED payload. The relay's 5 MB ciphertext cap does not
 * bound this: DEFLATE can expand thousands of times, so a chain member could
 * push a few hundred KB of ciphertext that inflates to gigabytes on every
 * device that pulls it. 64 MB sits above a large real library (the whole
 * point of compressing before the relay cap) and far below a memory bomb.
 */
export const MAX_DECODED_PLAINTEXT_BYTES = 64 * 1024 * 1024

class PayloadTooLargeError extends Error {}

async function streamThrough(
  bytes: Uint8Array,
  transform: 'CompressionStream' | 'DecompressionStream',
  maxOutputBytes?: number,
): Promise<Uint8Array | null> {
  const Ctor = (globalThis as { [k: string]: unknown })[transform] as
    | (new (format: string) => TransformStream)
    | undefined
  if (!Ctor) return null
  try {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new Ctor('deflate-raw'))
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (maxOutputBytes != null && total > maxOutputBytes) {
        await reader.cancel()
        throw new PayloadTooLargeError('decoded payload exceeds the safety cap')
      }
      chunks.push(value)
    }
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  } catch (err) {
    if (err instanceof PayloadTooLargeError) throw err
    return null
  }
}

/** Tagged bytes for encryption, or null-tag raw when compression is a loss. */
async function encodeSyncPayload(data: unknown): Promise<Uint8Array> {
  const body = enc.encode(JSON.stringify(data))
  const deflated = await streamThrough(body, 'CompressionStream')
  if (deflated && deflated.length < body.length) {
    const out = new Uint8Array(deflated.length + 1)
    out[0] = TAG_DEFLATE
    out.set(deflated, 1)
    return out
  }
  const out = new Uint8Array(body.length + 1)
  out[0] = TAG_RAW
  out.set(body, 1)
  return out
}

/** Inverse of {@link encodeSyncPayload}, accepting tag-less legacy blobs. */
async function decodeSyncPayload(plaintext: ArrayBuffer | Uint8Array): Promise<string> {
  // WebCrypto returns a plain ArrayBuffer; indexing one gives undefined, so
  // the tag read must wrap first or every blob "looks" legacy and the tag
  // byte rides into JSON.parse.
  const bytes = plaintext instanceof Uint8Array ? plaintext : new Uint8Array(plaintext)
  const tag = bytes[0]
  if (tag === TAG_RAW) return dec.decode(bytes.subarray(1))
  if (tag === TAG_DEFLATE) {
    const body = bytes.subarray(1)
    const inflated = await streamThrough(body, 'DecompressionStream', MAX_DECODED_PLAINTEXT_BYTES)
    if (!inflated) throw new Error('compressed payload but decompression is unavailable')
    return dec.decode(inflated)
  }
  // Legacy: no tag byte — the whole plaintext is the JSON, exactly as the
  // very first pushes wrote it. Note `{` is 0x7b, never 1/2, so a legacy
  // blob can never be mistaken for a tagged one.
  return dec.decode(plaintext)
}

// --- Chain / pairing helpers -------------------------------------------------

/** A fresh random chain id (also used as the PBKDF2 salt). */
export function newChainId(): string {
  return generateUUID()
}

/**
 * The code shown in the pairing QR.
 *
 * Carries the chain id AND the write secret, so a new device can both read and
 * write. It never carries the passphrase — that is still typed in by hand, and
 * the server never sees it. Written as `GS1-<chainId>.<writeSecret>`; the dot
 * separates the two unambiguously because a base64url secret never contains one.
 */
export function pairingTokenFromChain(chainId: string, writeSecret: string): string {
  return `GS1-${chainId}.${writeSecret}`
}

export interface PairingToken {
  chainId: string
  writeSecret: string
}

/**
 * The only accepted pairing token is `GS1-<chainId>.<writeSecret>`.
 *
 * Older forms (`GS1-<chainId>`, `#join:<chainId>`, or a bare chain id) carried
 * no write secret. They are refused rather than silently producing a read-only
 * device: a chain is writable only by a device that can prove possession of
 * its secret, and there is no claim path to upgrade a token later.
 */
export function chainIdFromToken(token: string): PairingToken | null {
  const raw = (token || '').trim()
  const match = /^GS1-([A-Za-z0-9-]{8,64})\.([A-Za-z0-9_-]{43,128})$/i.exec(raw)
  return match ? { chainId: match[1], writeSecret: match[2] } : null
}

/** A human-friendly default device name, e.g. "Chrome · macOS". */
export function suggestDeviceName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  // iOS user agents contain "like Mac OS X", so the iOS check MUST come
  // before the Mac one or an iPhone reads as macOS.
  const platform =
    /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Mac/i.test(ua) ? 'macOS'
    : /Windows/i.test(ua) ? 'Windows'
    : /Android/i.test(ua) ? 'Android'
    : /Linux/i.test(ua) ? 'Linux'
    : 'Device'
  const browser =
    /Edg\//i.test(ua) ? 'Edge'
    : /OPR\//i.test(ua) ? 'Opera'
    : /Chrome\//i.test(ua) ? 'Chrome'
    : /Firefox\//i.test(ua) ? 'Firefox'
    : /Safari\//i.test(ua) ? 'Safari'
    : 'Browser'
  return `${browser} · ${platform}`
}

// --- Errors ------------------------------------------------------------------

/**
 * A sync failure that carries enough structure for the client to react.
 *
 * `status` is the HTTP status, or 0 when the request never got a response
 * (offline, DNS failure, CORS). `retryAfterMs` is what the server asked for via
 * `Retry-After`; the QoS layer prefers it over its own exponential curve.
 */
export class SyncError extends Error {
  readonly status: number
  readonly retryAfterMs?: number

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message)
    this.name = 'SyncError'
    this.status = status
    this.retryAfterMs = retryAfterMs
  }

  /** True when the server refused for load reasons, so retrying later is right. */
  get throttled(): boolean {
    return this.status === 429 || this.status === 503
  }
}

/**
 * Read the server's `Retry-After` hint, in ms.
 *
 * Accepts both forms the header may take: delta-seconds and an HTTP date. An
 * unparseable value yields undefined so the caller falls back to its own curve
 * rather than retrying immediately.
 */
export function retryAfterFrom(response: Response): number | undefined {
  const header = response.headers?.get?.('Retry-After')
  if (!header) return undefined

  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)

  const when = Date.parse(header)
  if (Number.isFinite(when)) return Math.max(when - Date.now(), 0)

  return undefined
}

// --- Types -------------------------------------------------------------------

export interface RemoteDevice {
  id: string
  name: string
  lastSeen: number
  /** Last address the relay saw this device call from ('' when never recorded). */
  lastIp?: string
}

export interface ChainStatus {
  chainId: string
  serverSeq: number
  version: number
  devices: RemoteDevice[]
}

/**
 * A short stable tag for a device id (the Settings Devices cell). Ids are
 * random and unreadable; this derives six opaque characters from the id, so
 * two devices that both say "Android" are tellable apart at a glance.
 * Pure — no crypto — because it is presentation, not security.
 */
export function deviceTag(id: string): string {
  let h = 5381
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) >>> 0
  return h.toString(36).padStart(6, '0').slice(0, 6)
}

export interface PullResult {
  blobs: unknown[]
  serverSeq: number
  failures: number
  /**
   * Per-sender counts of blobs that failed to decrypt (sender deviceId), so a
   * UI can say WHOSE changes are unreadable rather than just how many. A blob
   * with no usable deviceId is counted under 'unknown'.
   */
  decryptFailuresByDevice: Record<string, number>
  /** Per-sender counts of blobs that decrypted cleanly. */
  decryptOkByDevice: Record<string, number>
}

export interface SyncConfig {
  /** Base URL of the sync API. Empty string means same-origin (production). */
  baseUrl?: string
  /** The user's passphrase. NEVER leaves the device. */
  passphrase: string
  /** Label shown to other devices in this chain. */
  deviceName: string
  /** Chain id — also the PBKDF2 salt. */
  chainId: string
  /**
   * Storage key for THIS agent's pull watermark. Defaults to the chain's
   * shared `gistory_seq_<chainId>`. A side-channel surface that pulls the
   * chain but merges only part of it (the secrets desk) MUST pass its own key:
   * advancing the shared watermark past a blob whose content it discarded
   * would make the app skip that content forever after a reload.
   */
  watermarkKey?: string
  /**
   * Random secret that authorises *writing* to this chain. Generated by the
   * device that creates the chain and carried to others in the pairing token.
   * Deliberately separate from the passphrase: the server stores only its
   * SHA-256, so it never holds anything derived from the user's passphrase.
   */
  writeSecret?: string
}

/** A fresh random write secret: 32 bytes, base64url (43 chars). */
export function newWriteSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return buf2base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const PULL_LIMIT = 500

export interface WatermarkPage {
  since: number
  serverSeq: number
  /** Returned sequence numbers, oldest first. */
  seqs: number[]
  /** Sequence numbers whose ciphertext failed to decrypt. */
  failedSeqs?: number[]
  limit: number
}

export interface WatermarkStep {
  since: number
  done: boolean
  failed: boolean
}

/**
 * Advance the pull bookmark by one page.
 *
 * A short page means no matching row remains through the head the relay read,
 * so the caller may jump to `serverSeq`. A full page advances only to its last
 * returned `seq`. A decrypt failure stops before that blob so a later pull
 * retries it. No step may move past a head the caller has not received.
 */
export function nextWatermark(page: WatermarkPage): WatermarkStep {
  const failed = new Set(page.failedSeqs || [])
  let next = page.since
  for (const seq of page.seqs) {
    if (failed.has(seq)) {
      return { since: Math.max(page.since, seq - 1), done: false, failed: true }
    }
    next = Math.max(next, seq)
  }
  if (page.seqs.length === 0 || page.seqs.length < page.limit) {
    return { since: Math.max(next, page.serverSeq), done: true, failed: false }
  }
  return { since: next, done: next >= page.serverSeq, failed: false }
}

// --- SyncAgent ---------------------------------------------------------------

export class SyncAgent {
  private config: SyncConfig
  private baseUrl: string
  private deviceId = ''
  private key: CryptoKey | null = null
  private lastSeq = 0

  constructor(config: SyncConfig) {
    this.config = config
    this.baseUrl = (config.baseUrl ?? '').replace(/\/+$/, '')
  }

  // Initialize/restore identity and derive the chain key.
  async init(): Promise<void> {
    // Hydrate the persistence layer (idempotent; in tests this is the same
    // pass that seeds the mem map from the injected fake localStorage).
    await ensureStorageReady()
    const storedId = stGetString(DEVICE_ID_KEY)
    const deviceId = storedId || generateUUID()
    if (!storedId) stSetString(DEVICE_ID_KEY, deviceId)
    this.deviceId = deviceId

    // The device name lives in the SAME persistence layer as the id (idb),
    // and it MUST be read that way: agent.init() also runs inside the service
    // worker (the wake path constructs its own agent), where raw `localStorage`
    // does not exist — a bare read here was a silent ReferenceError that killed
    // every wake on real devices while every test (which injects a fake
    // localStorage) stayed green.
    const storedName = stGetString(DEVICE_NAME_KEY)
    if (storedName) this.config.deviceName = storedName

    // Salt = chainId, so every device in the chain derives the same key.
    this.key = await deriveKey(this.config.passphrase, this.config.chainId)

    // A dedicated watermark starts from the shared one when it has no value
    // of its own: the local stores already reflect everything the main app
    // pulled, so replaying the chain's whole history to find a few registry
    // blobs would be pure cost. An existing dedicated key is authoritative.
    const ownKey = this.watermarkKey()
    let since = Number(stGetString(ownKey) || 0)
    if (!Number.isFinite(since) || since <= 0) {
      if (ownKey !== seqKey(this.config.chainId)) {
        const shared = Number(stGetString(seqKey(this.config.chainId)) || 0)
        if (Number.isFinite(shared) && shared > 0) since = shared
      }
    }
    this.lastSeq = Number.isFinite(since) && since > 0 ? since : 0
  }

  // Register this device with the chain and learn the current server head.
  async handshake(): Promise<ChainStatus> {
    this.assertReady()
    const status = await this.request<ChainStatus>('/sync/handshake', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId: this.config.chainId,
        deviceId: this.deviceId,
        deviceName: this.config.deviceName,
        // Only honoured when this handshake creates the chain; later devices get
        // the secret from the pairing token.
        writeSecret: this.config.writeSecret,
      }),
    })
    // NOTE: we deliberately do not advance the pull watermark here — any blobs
    // already on the server still need to be pulled by the caller.
    this.persistDeviceName()
    return status
  }

  // Update the label other devices see for this device.
  setDeviceName(name: string) {
    const trimmed = (name || '').trim()
    if (!trimmed) return
    this.config.deviceName = trimmed
    this.persistDeviceName()
  }

  private persistDeviceName() {
    stSetString(DEVICE_NAME_KEY, this.config.deviceName)
  }

  // Encrypt the full snapshot and store it. Returns the server-assigned seq.
  async push(data: object): Promise<number> {
    this.assertReady()
    const payload = await encryptPayload(
      { ...data, senderDeviceId: this.deviceId, sentAt: Date.now() },
      this.key!,
    )

    const result = await this.request<{ seq: number; serverSeq: number }>('/sync/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId: this.config.chainId,
        deviceId: this.deviceId,
        data: payload,
        writeSecret: this.config.writeSecret,
      }),
    })

    // A push must NOT advance the pull watermark: another device may have
    // written blobs below our new seq that we haven't seen yet.
    return result.seq
  }

  // Download and decrypt changes from other devices since our last bookmark.
  async pull(): Promise<PullResult> {
    this.assertReady()
    const out: unknown[] = []
    let since = this.lastSeq
    let serverSeq = this.lastSeq
    let failures = 0
    // Null prototype: a device id is caller-chosen and could be `__proto__`.
    const decryptFailuresByDevice: Record<string, number> = Object.create(null)
    const decryptOkByDevice: Record<string, number> = Object.create(null)

    for (let i = 0; i < 20; i++) {
      const res = await this.request<{
        blobs: { seq: number; deviceId: string; data: string }[]
        serverSeq: number
      }>(
        `/sync/pull?chain=${encodeURIComponent(this.config.chainId)}` +
          `&since=${since}&deviceId=${encodeURIComponent(this.deviceId)}` +
          `&limit=${PULL_LIMIT}`,
      )

      const blobs = res.blobs || []
      serverSeq = typeof res.serverSeq === 'number' ? res.serverSeq : since
      const failedSeqs: number[] = []

      for (const blob of blobs) {
        // Sender attribution survives even a failed decrypt: the response row
        // carries the authoring device id, and naming it in the UI is the
        // difference between "49 changes failed" and "reload THAT device".
        const sender = blob.deviceId || 'unknown'
        try {
          out.push(await decryptPayload(blob.data, this.key!))
          decryptOkByDevice[sender] = (decryptOkByDevice[sender] ?? 0) + 1
        } catch {
          failures++
          failedSeqs.push(blob.seq)
          decryptFailuresByDevice[sender] = (decryptFailuresByDevice[sender] ?? 0) + 1
        }
      }

      const step = nextWatermark({
        since,
        serverSeq,
        seqs: blobs.map(blob => blob.seq),
        failedSeqs,
        limit: PULL_LIMIT,
      })
      since = step.since
      if (step.failed || step.done) break
    }

    this.lastSeq = Math.max(this.lastSeq, since)
    this.persistSeq()
    return { blobs: out, serverSeq, failures, decryptFailuresByDevice, decryptOkByDevice }
  }

  // --- Attachment byte channel (payload-external, /sync/attach) ---
  //
  // Bytes NEVER ride the sync payload - full-state replay is exactly the cost
  // class that filled the chain budget twice - so attachments get their own
  // write-auth'd, byte-budgeted channel. The ciphertext grammar is the same
  // iv.cipher envelope as push; the relay stays blind to pixels.

  /**
   * PUT the encrypted bytes for an attachment. Idempotent on the server
   * (same id replaces), so a retried upload after a dropped connection is a
   * plain re-PUT, not an error.
   */
  async putAttachment(attId: string, bytes: ArrayBuffer | Blob): Promise<boolean> {
    this.assertReady()
    const raw = bytes instanceof Blob ? await bytes.arrayBuffer() : bytes
    const data = await encryptPayload({ v: 1, raw: buf2base64(raw) }, this.key!)
    await this.request('/sync/attach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId: this.config.chainId,
        deviceId: this.deviceId,
        attId,
        data,
        writeSecret: this.config.writeSecret,
      }),
    })
    return true
  }

  /**
   * GET + decrypt the bytes for an attachment. The synced `bytes` size claim
   * doubles as the integrity gate: ciphertext that decrypts to a different
   * length than the metadata EVERY device merged is refused rather than
   * stored (AES-GCM fails obvious tampering; the size check catches a
   * decrypt of the wrong envelope - a stale/rogue id reuse) .
   */
  async getAttachment(attId: string, size: number): Promise<ArrayBuffer> {
    this.assertReady()
    const res = await this.request<{ data: string; size: number }>(
      `/sync/attach?chain=${encodeURIComponent(this.config.chainId)}` +
        `&deviceId=${encodeURIComponent(this.deviceId)}` +
        `&id=${encodeURIComponent(attId)}`,
    )
    let envelope: { raw: string }
    try {
      envelope = await decryptPayload<{ v: number; raw: string }>(res.data, this.key!)
    } catch {
      throw new SyncError('Attachment bytes could not be decrypted', 422)
    }
    if (!envelope || typeof envelope.raw !== 'string') {
      throw new SyncError('Attachment bytes have an unexpected shape', 422)
    }
    let decoded: Uint8Array
    try {
      decoded = base642buf(envelope.raw)
    } catch {
      throw new SyncError('Attachment bytes have an unexpected shape', 422)
    }
    if (size > 0 && decoded.byteLength !== size) {
      throw new SyncError('Attachment bytes do not match the synced metadata', 422)
    }
    return decoded.buffer.slice(decoded.byteOffset, decoded.byteOffset + decoded.byteLength) as ArrayBuffer
  }

  // Chain health: head sequence + known devices.
  async status(): Promise<ChainStatus | null> {
    if (!this.deviceId) return null
    try {
      // The roster is gated on the chain's write secret, not the device id
      // (which is public in every pull row). Header, never a query parameter:
      // a URL secret ends up in logs and referrers.
      return await this.request<ChainStatus>(
        `/sync/status?chain=${encodeURIComponent(this.config.chainId)}` +
          `&deviceId=${encodeURIComponent(this.deviceId)}`,
        this.config.writeSecret
          ? { headers: { 'X-Gistry-Write-Secret': this.config.writeSecret } }
          : undefined,
      )
    } catch {
      return null
    }
  }

  getDeviceId(): string {
    return this.deviceId
  }

  getChainId(): string {
    return this.config.chainId
  }

  getDeviceName(): string {
    return this.config.deviceName
  }

  getLastSeq(): number {
    return this.lastSeq
  }

  // --- internals ------------------------------------------------------------

  private watermarkKey(): string {
    return this.config.watermarkKey || seqKey(this.config.chainId)
  }

  private persistSeq() {
    stSetString(this.watermarkKey(), String(this.lastSeq))
  }

  private assertReady() {
    if (!this.key || !this.deviceId) {
      throw new Error('Sync agent is not initialized')
    }
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response
    let text: string
    // A fetch that never settles would hold the QoS scheduler's in-flight
    // flag forever and silence every later push. 60s is far above a normal
    // request (including an 8MB attachment PUT) and below a stuck connection.
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60_000)
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        signal: init?.signal ?? controller.signal,
      })
      text = await response.text()
    } catch {
      throw new SyncError('Cannot reach the sync server. Are you offline?', 0)
    } finally {
      clearTimeout(timer)
    }
    // The response body is untrusted JSON of a shape this method does not
    // know; the generic parameter above is the typed view callers get.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let body: any = null
    if (text) {
      try {
        body = JSON.parse(text)
      } catch {
        body = null
      }
    }

    if (!response.ok) {
      const message =
        (body && (body.error || body.message)) ||
        `Sync request failed (${response.status})`
      // The status and the server's wait are carried on the error, not folded
      // into the message, so the QoS layer can back off correctly without
      // pattern-matching English prose. See SyncError and src/sync/qos.ts.
      throw new SyncError(message, response.status, retryAfterFrom(response))
    }
    if (body === null) throw new SyncError('Sync server returned an invalid response', response.status)
    return body as T
  }
}
