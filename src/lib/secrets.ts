// One-time secret client: GSEC1 container, wrapped file key, URL parsing, and
// the relay calls. This module is deliberately DOM-free so the browser, the
// service worker, tests, and a future CLI can share it.

import { SYNC_BASE } from '../sync/identity'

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
  totalBytes: 20 * 1024 * 1024, // below the relay's 24 MB request-body ceiling
  activeSecrets: 500,
  activeBytes: 5 * 1024 * 1024 * 1024,
  createsPerDay: 500,
  bytesPerDay: 1024 * 1024 * 1024,
}

export function limitsForTier(tier: SecretTier): SecretLimits {
  return tier === 'pro' ? PRO_SECRET_LIMITS : FREE_SECRET_LIMITS
}

export interface SecretImage {
  mime: string
  name?: string
  bytes: Uint8Array
}

export interface SecretPayload {
  text: string
  images: SecretImage[]
}

export interface SecretKeyInfo {
  wrappedKey: string
  passwordRequired: boolean
  version: number
  size: number
  expiresAt: number | null
  status: 'active'
}

export interface CreatedSecret {
  id: string
  url: string
  fileKey: Uint8Array
  keyCheck: string
  wrappedKey: string
  version: number
  size: number
  expiresAt: number | null
  tier: SecretTier
  limits: SecretLimits
}

export interface RevealedSecret {
  payload: SecretPayload
  claimId: string
}

export class SecretsError extends Error {
  code: string
  status: number
  /** Parsed JSON error body, when the relay supplied one. */
  body?: { error?: unknown; code?: unknown } | null
  constructor(code: string, message: string, status = 0) {
    super(message)
    this.name = 'SecretsError'
    this.code = code
    this.status = status
  }
}

// --- Encoding ----------------------------------------------------------------

const MAGIC = new Uint8Array([0x47, 0x53, 0x45, 0x43, 0x31]) // GSEC1
const VERSION = 1
const MAX_IMAGES = 64
const MAX_NAME_BYTES = 256
const MAX_MIME_BYTES = 128
const MAX_TEXT_BYTES = 8 * 1024 * 1024
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_CONTAINER_BYTES = 64 * 1024 * 1024
const ALLOWED_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
])

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4)
  return base64ToBytes(padded)
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length))
}

/** TS 5.9 widens typed-array buffers to ArrayBufferLike; WebCrypto wants ArrayBuffer. */
function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

export function newSecretId(): string {
  return bytesToBase64Url(randomBytes(16))
}

export function newClaimId(): string {
  return bytesToBase64Url(randomBytes(16))
}

export function newUrlKey(): string {
  return bytesToBase64Url(randomBytes(32))
}

export function newFileKey(): Uint8Array {
  return randomBytes(32)
}

/** Registry storage form for the raw file key. */
export function fileKeyToBase64Url(fileKey: Uint8Array): string {
  return bytesToBase64Url(fileKey)
}

export function fileKeyFromBase64Url(value: string): Uint8Array {
  const bytes = base64UrlToBytes(value)
  if (bytes.length !== 32) throw new SecretsError('bad_file_key', 'Invalid file key')
  return bytes
}

export function encodeSecretContainer(payload: SecretPayload): Uint8Array {
  const text = encoder.encode(payload.text || '')
  if (text.length > MAX_TEXT_BYTES) throw new SecretsError('too_large', 'Text is too large')
  if (payload.images.length > MAX_IMAGES) {
    throw new SecretsError('too_many_images', 'Too many images')
  }

  const images = payload.images.map(image => {
    const mime = encoder.encode(image.mime)
    const name = encoder.encode(image.name || '')
    if (!ALLOWED_IMAGE_MIME.has(image.mime)) {
      throw new SecretsError('bad_image', 'Unsupported image type')
    }
    if (mime.length > MAX_MIME_BYTES || name.length > MAX_NAME_BYTES) {
      throw new SecretsError('bad_image', 'Image metadata is too long')
    }
    if (image.bytes.length > MAX_IMAGE_BYTES) {
      throw new SecretsError('too_large', 'Image is too large')
    }
    return { mime, name, bytes: image.bytes }
  })

  let size = MAGIC.length + 1 + 1 + 4 + text.length + 2
  for (const image of images) {
    size += 2 + image.mime.length + 2 + image.name.length + 4 + image.bytes.length
  }
  if (size > MAX_CONTAINER_BYTES) {
    throw new SecretsError('too_large', 'The secret is too large')
  }

  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  let offset = 0
  out.set(MAGIC, offset)
  offset += MAGIC.length
  out[offset++] = VERSION
  out[offset++] = 0 // flags, reserved
  view.setUint32(offset, text.length, false)
  offset += 4
  out.set(text, offset)
  offset += text.length
  view.setUint16(offset, images.length, false)
  offset += 2

  for (const image of images) {
    view.setUint16(offset, image.mime.length, false)
    offset += 2
    out.set(image.mime, offset)
    offset += image.mime.length
    view.setUint16(offset, image.name.length, false)
    offset += 2
    out.set(image.name, offset)
    offset += image.name.length
    view.setUint32(offset, image.bytes.length, false)
    offset += 4
    out.set(image.bytes, offset)
    offset += image.bytes.length
  }

  return out
}

export function decodeSecretContainer(bytes: Uint8Array): SecretPayload {
  if (bytes.length < MAGIC.length + 2 + 4 + 2) {
    throw new SecretsError('bad_container', 'The secret container is truncated')
  }
  for (let i = 0; i < MAGIC.length; i++) {
    if (bytes[i] !== MAGIC[i]) throw new SecretsError('bad_container', 'Unknown secret format')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = MAGIC.length
  if (bytes[offset++] !== VERSION) throw new SecretsError('bad_container', 'Unsupported secret version')
  offset++ // flags

  const textLength = view.getUint32(offset, false)
  offset += 4
  if (textLength > MAX_TEXT_BYTES || offset + textLength > bytes.length) {
    throw new SecretsError('bad_container', 'Invalid text length')
  }
  const text = decoder.decode(bytes.subarray(offset, offset + textLength))
  offset += textLength

  if (offset + 2 > bytes.length) throw new SecretsError('bad_container', 'Missing image count')
  const imageCount = view.getUint16(offset, false)
  offset += 2
  if (imageCount > MAX_IMAGES) throw new SecretsError('bad_container', 'Too many images')

  const images: SecretImage[] = []
  for (let i = 0; i < imageCount; i++) {
    if (offset + 2 > bytes.length) throw new SecretsError('bad_container', 'Truncated image')
    const mimeLength = view.getUint16(offset, false)
    offset += 2
    if (mimeLength > MAX_MIME_BYTES || offset + mimeLength > bytes.length) {
      throw new SecretsError('bad_container', 'Invalid image mime')
    }
    const mime = decoder.decode(bytes.subarray(offset, offset + mimeLength))
    if (!ALLOWED_IMAGE_MIME.has(mime)) {
      throw new SecretsError('bad_container', 'Unsupported image type')
    }
    offset += mimeLength

    if (offset + 2 > bytes.length) throw new SecretsError('bad_container', 'Truncated image name')
    const nameLength = view.getUint16(offset, false)
    offset += 2
    if (nameLength > MAX_NAME_BYTES || offset + nameLength > bytes.length) {
      throw new SecretsError('bad_container', 'Invalid image name')
    }
    const name = decoder.decode(bytes.subarray(offset, offset + nameLength))
    offset += nameLength

    if (offset + 4 > bytes.length) throw new SecretsError('bad_container', 'Truncated image bytes')
    const dataLength = view.getUint32(offset, false)
    offset += 4
    if (dataLength > MAX_IMAGE_BYTES || offset + dataLength > bytes.length) {
      throw new SecretsError('bad_container', 'Invalid image length')
    }
    const data = bytes.slice(offset, offset + dataLength)
    offset += dataLength
    images.push({ mime, name: name || undefined, bytes: data })
  }

  return { text, images }
}

// --- Crypto ------------------------------------------------------------------

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', arrayBufferOf(bytes))
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

export async function deriveWrapKey(
  urlKey: string,
  secretId: string,
  password?: string,
): Promise<CryptoKey> {
  const ikm = base64UrlToBytes(urlKey)
  if (ikm.length !== 32) throw new SecretsError('bad_url_key', 'Invalid URL key')
  const salt = encoder.encode(secretId)
  let hkdfSalt: Uint8Array = salt

  if (password) {
    const passwordKey = await crypto.subtle.importKey(
      'raw',
      arrayBufferOf(encoder.encode(password)),
      'PBKDF2',
      false,
      ['deriveBits'],
    )
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: arrayBufferOf(salt), iterations: 600_000, hash: 'SHA-256' },
      passwordKey,
      256,
    )
    hkdfSalt = new Uint8Array(bits)
  }

  const baseKey = await crypto.subtle.importKey('raw', arrayBufferOf(ikm), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: arrayBufferOf(hkdfSalt),
      info: arrayBufferOf(encoder.encode('gistory-secret-wrap-v1')),
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

export async function wrapFileKey(fileKey: Uint8Array, wrapKey: CryptoKey): Promise<string> {
  const iv = randomBytes(12)
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: arrayBufferOf(iv) },
    wrapKey,
    arrayBufferOf(fileKey),
  )
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`
}

export async function unwrapFileKey(wrapped: string, wrapKey: CryptoKey): Promise<Uint8Array> {
  const [ivPart, cipherPart] = wrapped.split('.')
  if (!ivPart || !cipherPart) throw new SecretsError('bad_wrapped_key', 'Malformed wrapped key')
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: arrayBufferOf(base64ToBytes(ivPart)) },
      wrapKey,
      arrayBufferOf(base64ToBytes(cipherPart)),
    )
    const bytes = new Uint8Array(plain)
    if (bytes.length !== 32) throw new Error('bad file key')
    return bytes
  } catch {
    throw new SecretsError('wrong_password', 'Wrong password or damaged secret key')
  }
}

async function fileKeyToCryptoKey(fileKey: Uint8Array, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', arrayBufferOf(fileKey), 'AES-GCM', false, [usage])
}

export async function sealSecret(payload: SecretPayload, fileKey: Uint8Array): Promise<Uint8Array> {
  const container = encodeSecretContainer(payload)
  const key = await fileKeyToCryptoKey(fileKey, 'encrypt')
  const iv = randomBytes(12)
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: arrayBufferOf(iv) },
      key,
      arrayBufferOf(container),
    ),
  )
  const out = new Uint8Array(iv.length + cipher.length)
  out.set(iv, 0)
  out.set(cipher, iv.length)
  return out
}

export async function openSecret(bytes: Uint8Array, fileKey: Uint8Array): Promise<SecretPayload> {
  if (bytes.length < 13) throw new SecretsError('bad_ciphertext', 'The secret ciphertext is truncated')
  const iv = bytes.subarray(0, 12)
  const cipher = bytes.subarray(12)
  const key = await fileKeyToCryptoKey(fileKey, 'decrypt')
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: arrayBufferOf(iv) },
      key,
      arrayBufferOf(cipher),
    )
    return decodeSecretContainer(new Uint8Array(plain))
  } catch (err) {
    if (err instanceof SecretsError) throw err
    throw new SecretsError('decrypt_failed', 'The secret could not be decrypted')
  }
}

export async function secretKeyCheck(fileKey: Uint8Array): Promise<string> {
  return sha256Hex(fileKey)
}

// --- URL ---------------------------------------------------------------------

export interface SecretUrlParts {
  id: string
  urlKey: string
  passwordRequired: boolean
}

export function parseSecretUrl(raw: string): SecretUrlParts {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new SecretsError('bad_url', 'That is not a valid secret link')
  }
  const match = url.pathname.match(/^\/s\/([^/]+)\/?$/)
  if (!match) throw new SecretsError('bad_url', 'That link is not a Gistory secret')
  const params = new URLSearchParams(url.hash.replace(/^#/, ''))
  const urlKey = params.get('k') || ''
  if (!/^[A-Za-z0-9_-]{43}$/.test(urlKey)) {
    throw new SecretsError('bad_url', 'The secret key is missing from the link')
  }
  let id: string
  try {
    id = decodeURIComponent(match[1])
  } catch {
    throw new SecretsError('bad_url', 'That secret link is malformed')
  }
  return {
    id,
    urlKey,
    passwordRequired: params.get('p') === '1',
  }
}

export function buildSecretUrl(
  origin: string,
  id: string,
  urlKey: string,
  passwordRequired: boolean,
): string {
  const base = origin.replace(/\/+$/, '')
  return `${base}/s/${encodeURIComponent(id)}#k=${urlKey}${passwordRequired ? '&p=1' : ''}`
}

// --- API ---------------------------------------------------------------------

let apiBaseOverride = ''

/** CLI/self-host seam: point the same client code at a concrete origin. */
export function setSecretsApiBase(base: string): void {
  apiBaseOverride = base.trim().replace(/\/+$/, '')
}

function apiBase(): string {
  return `${(apiBaseOverride || SYNC_BASE).replace(/\/+$/, '')}/api/secrets`
}

async function readError(response: Response): Promise<SecretsError> {
  let body: { error?: unknown; code?: unknown } | null = null
  try {
    const parsed = (await response.json()) as unknown
    if (parsed && typeof parsed === 'object') {
      body = parsed as { error?: unknown; code?: unknown }
    }
  } catch {
    /* non-JSON error */
  }
  const message = typeof body?.error === 'string' ? body.error : `Request failed (${response.status})`
  const code = typeof body?.code === 'string' ? body.code : 'request_failed'
  const error = new SecretsError(code, message, response.status)
  error.body = body
  return error
}

const API_TIMEOUT_MS = 60_000

/**
 * A secrets request that never settles would hold the desk's in-flight status
 * gate forever and silence every later refresh. 60s is far above a normal
 * request and below a stuck connection; payload transfers use twice that.
 */
function timedRequest(init?: RequestInit, timeoutMs = API_TIMEOUT_MS): {
  signal: AbortSignal
  clear: () => void
} {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: init?.signal ?? controller.signal,
    clear: () => clearTimeout(timer),
  }
}

function timedFailure(err: unknown): never {
  if (err && typeof err === 'object' && (err as { name?: string }).name === 'AbortError') {
    throw new SecretsError('timeout', 'The secrets relay did not respond. Try again.')
  }
  throw err
}

async function apiJsonAt<T>(
  url: string,
  init: RequestInit,
  timeoutMs = API_TIMEOUT_MS,
): Promise<T> {
  const timed = timedRequest(init, timeoutMs)
  try {
    const response = await fetch(url, { ...init, signal: timed.signal })
    if (!response.ok) throw await readError(response)
    return (await response.json()) as T
  } catch (err) {
    timedFailure(err)
  } finally {
    timed.clear()
  }
}

function apiJson<T>(path: string, init: RequestInit, timeoutMs = API_TIMEOUT_MS): Promise<T> {
  return apiJsonAt(`${apiBase()}${path}`, init, timeoutMs)
}

function passkeyApi<T>(path: string, init: RequestInit): Promise<T> {
  const origin = (apiBaseOverride || SYNC_BASE).replace(/\/+$/, '')
  return apiJsonAt(`${origin}/api/passkey${path}`, init)
}

export interface EntitlementResponse {
  token: string
  subject: string
  tier: SecretTier
  expiresAt: number
  limits: SecretLimits
}

export interface PasskeyOptionsResponse {
  challengeId: string
  options: Record<string, unknown>
}

export interface PasskeySessionResponse {
  credentialId: string
  subject: string
  sessionToken: string
  expiresAt: number
}

export async function passkeyRegisterOptions(
  input: { linkToken?: string; linkCode?: string } = {},
): Promise<PasskeyOptionsResponse> {
  return passkeyApi('/register/options', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(input.linkToken ? { Authorization: `Bearer ${input.linkToken}` } : {}),
    },
    body: JSON.stringify(input.linkCode ? { linkCode: input.linkCode } : {}),
  })
}

export async function passkeyRegisterVerify(input: {
  challengeId: string
  credential: unknown
  turnstileToken?: string
  label?: string
  linkToken?: string
  linkCode?: string
}): Promise<PasskeySessionResponse> {
  return passkeyApi('/register/verify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(input.linkToken ? { Authorization: `Bearer ${input.linkToken}` } : {}),
    },
    body: JSON.stringify(input),
  })
}

export async function passkeyLoginOptions(input: { credentialId?: string } = {}): Promise<PasskeyOptionsResponse> {
  return passkeyApi('/login/options', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function passkeyLoginVerify(input: {
  challengeId: string
  credential: unknown
}): Promise<PasskeySessionResponse> {
  return passkeyApi('/login/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function enrollPasskey(input: {
  passkeyToken: string
  proCode?: string
}): Promise<EntitlementResponse> {
  return apiJson('/enroll', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function passkeyLinkCode(
  token: string,
): Promise<{ code: string; expiresAt: number }> {
  return passkeyApi('/link/code', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  })
}

export async function linkLegacySecrets(
  token: string,
  legacyToken: string,
): Promise<{ ok: true; subject: string; moved: { secrets: number; usage: number; tokens: number } }> {
  return apiJson('/link', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ legacyToken }),
  })
}

export async function sessionChain(input: {
  chainId: string
  writeSecret: string
  proCode?: string
}): Promise<EntitlementResponse> {
  return apiJson('/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
}

export async function upgradeEntitlement(
  token: string,
  proCode: string,
): Promise<{ tier: SecretTier; limits: SecretLimits; subject: string; expiresAt: number }> {
  return apiJson('/upgrade', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ proCode }),
  })
}

export async function createSecret(input: {
  token: string
  urlKey?: string
  password?: string
  payload: SecretPayload
  expiresAt?: number | null
  origin?: string
}): Promise<CreatedSecret> {
  const id = newSecretId()
  const urlKey = input.urlKey || newUrlKey()
  const fileKey = newFileKey()
  const wrapKey = await deriveWrapKey(urlKey, id, input.password)
  const wrappedKey = await wrapFileKey(fileKey, wrapKey)
  const keyCheck = await secretKeyCheck(fileKey)
  const ciphertext = await sealSecret(input.payload, fileKey)

  const headers: Record<string, string> = {
    Authorization: `Bearer ${input.token}`,
    'Content-Type': 'application/octet-stream',
    'X-Gistry-Secret-Id': id,
    'X-Gistry-Key-Check': keyCheck,
    'X-Gistry-Wrapped-Key': wrappedKey,
    'X-Gistry-Expires-At': input.expiresAt == null ? '0' : String(input.expiresAt),
    'X-Gistry-Password': input.password ? '1' : '0',
  }

  type CreateResponse = {
    id: string
    version: number
    size?: number
    expiresAt: number | null
    tier: SecretTier
    limits: SecretLimits
  }
  const post = async (): Promise<CreateResponse> => {
    const timed = timedRequest(undefined, API_TIMEOUT_MS * 2)
    try {
      const response = await fetch(`${apiBase()}`, {
        method: 'POST',
        headers,
        signal: timed.signal,
        body: ciphertext.buffer.slice(
          ciphertext.byteOffset,
          ciphertext.byteOffset + ciphertext.byteLength,
        ) as ArrayBuffer,
      })
      if (!response.ok) throw await readError(response)
      return (await response.json()) as CreateResponse
    } catch (err) {
      timedFailure(err)
    } finally {
      timed.clear()
    }
  }
  let created: CreateResponse
  try {
    created = await post()
  } catch (err) {
    // A lost response may still have created the row. Retry once with the same
    // client id; the relay replays the metadata when the creator and key match.
    const retryable =
      (err instanceof SecretsError && (err.status === 0 || err.status >= 500)) ||
      err instanceof TypeError
    if (!retryable) throw err
    created = await post()
  }

  const origin =
    input.origin ||
    (typeof window !== 'undefined' ? window.location.origin : 'https://gistory.creadev.org')
  return {
    id,
    url: buildSecretUrl(origin, id, urlKey, Boolean(input.password)),
    fileKey,
    keyCheck,
    wrappedKey,
    version: Number(created.version) || 1,
    size: Number(created.size) || ciphertext.byteLength,
    expiresAt: created.expiresAt,
    tier: created.tier,
    limits: created.limits,
  }
}

export async function fetchSecretKey(
  id: string,
  timeoutMs = API_TIMEOUT_MS,
): Promise<SecretKeyInfo> {
  return apiJson(`/${encodeURIComponent(id)}/key`, { method: 'GET' }, timeoutMs)
}

export async function revealSecret(input: {
  id: string
  urlKey: string
  password?: string
  /** Reuse one id across retries so a lost response can still be re-fetched. */
  claimId?: string
}): Promise<RevealedSecret> {
  const info = await fetchSecretKey(input.id)
  if (info.passwordRequired && !input.password) {
    throw new SecretsError('password_required', 'This secret needs a password', 401)
  }
  // A stale `p=1` hint can outlive a removed password; the server metadata wins.
  const wrapKey = await deriveWrapKey(
    input.urlKey,
    input.id,
    info.passwordRequired ? input.password : undefined,
  )
  let fileKey: Uint8Array
  try {
    fileKey = await unwrapFileKey(info.wrappedKey, wrapKey)
  } catch {
    throw new SecretsError(
      info.passwordRequired ? 'wrong_password' : 'wrong_key',
      'The link key or password is wrong',
      403,
    )
  }
  const keyCheck = await secretKeyCheck(fileKey)
  const claimId = input.claimId || newClaimId()

  const timed = timedRequest(undefined, API_TIMEOUT_MS * 2)
  let ciphertext: Uint8Array
  try {
    const response = await fetch(`${apiBase()}/${encodeURIComponent(input.id)}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: timed.signal,
      body: JSON.stringify({ keyCheck, claimId }),
    })
    if (!response.ok) throw await readError(response)
    ciphertext = new Uint8Array(await response.arrayBuffer())
  } catch (err) {
    timedFailure(err)
  } finally {
    timed.clear()
  }
  if (info.size > 0 && ciphertext.byteLength !== info.size) {
    throw new SecretsError('size_mismatch', 'The relay returned a different payload size')
  }
  return { payload: await openSecret(ciphertext, fileKey), claimId }
}

export async function changeSecretPassword(input: {
  token: string
  id: string
  urlKey: string
  fileKey: Uint8Array
  password?: string
  version: number
}): Promise<number> {
  const wrapKey = await deriveWrapKey(input.urlKey, input.id, input.password)
  const wrappedKey = await wrapFileKey(input.fileKey, wrapKey)
  const keyCheck = await secretKeyCheck(input.fileKey)
  const result = await apiJson<{ version: number }>(`/${encodeURIComponent(input.id)}/password`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      wrappedKey,
      keyCheck,
      passwordRequired: input.password ? 1 : 0,
      version: input.version,
    }),
  })
  return Number(result.version)
}

export async function fetchSecretStatus(
  token: string,
  ids: string[],
): Promise<Array<Record<string, unknown>>> {
  const secrets: Array<Record<string, unknown>> = []
  // D1 allows 100 bound parameters per statement and the creator subject is
  // one of them; leave room for it so a 100-id page cannot become a 500.
  for (let offset = 0; offset < ids.length; offset += 99) {
    const result = await apiJson<{ secrets: Array<Record<string, unknown>> }>('/status', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ids: ids.slice(offset, offset + 99) }),
    })
    secrets.push(...result.secrets)
  }
  return secrets
}

export async function fetchQuota(token: string): Promise<{
  tier: SecretTier
  limits: SecretLimits
  usage: Record<string, number>
  subject: string
  expiresAt: number
}> {
  return apiJson('/quota', {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  })
}

export async function revokeSecret(token: string, id: string): Promise<void> {
  await apiJson(`/${encodeURIComponent(id)}/revoke`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
  })
}

export async function deleteSecretRecord(token: string, id: string): Promise<void> {
  const timed = timedRequest()
  try {
    const response = await fetch(`${apiBase()}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
      signal: timed.signal,
    })
    if (!response.ok) throw await readError(response)
  } catch (err) {
    timedFailure(err)
  } finally {
    timed.clear()
  }
}

