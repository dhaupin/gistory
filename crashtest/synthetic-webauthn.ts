// Synthetic WebAuthn credentials for the crashtest run root.
//
// The relay's passkey routes are real Pages Functions; only the authenticator
// is synthetic. This keeps the adversarial campaign in-process and lets it
// exercise registration, assertion, and account linking without a browser.

import { base64Url, fromBase64Url, rawEcdsaToDer } from '../functions/_shared/passkeys'

export interface SyntheticCredential {
  privateKey: CryptoKey
  credentialId: Uint8Array
  cose: Uint8Array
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
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bufferOf(bytes)))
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
  if (typeof value === 'number') return value < 0 ? cborHead(1, -1 - value) : cborHead(0, value)
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value)
    return concat(cborHead(3, bytes.length), bytes)
  }
  if (value instanceof Uint8Array) return concat(cborHead(2, value.length), value)
  if (value instanceof Map) {
    const parts: Uint8Array[] = [cborHead(5, value.size)]
    for (const [key, item] of value) parts.push(cbor(key), cbor(item))
    return concat(...parts)
  }
  if (Array.isArray(value)) return concat(cborHead(4, value.length), ...value.map(cbor))
  throw new Error('unsupported CBOR fixture value')
}

export async function createSyntheticPasskey(): Promise<SyntheticCredential> {
  const pair = (await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const jwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey
  if (!jwk.x || !jwk.y) throw new Error('no EC coordinates')
  return {
    privateKey: pair.privateKey,
    credentialId: crypto.getRandomValues(new Uint8Array(32)),
    cose: cbor(
      new Map<unknown, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, fromBase64Url(jwk.x)!],
        [-3, fromBase64Url(jwk.y)!],
      ]),
    ),
  }
}

function authData(credential: SyntheticCredential | null, signCount: number, flags?: number): Uint8Array {
  const head = new Uint8Array([
    flags ?? (credential ? 0x45 : 0x05),
    (signCount >>> 24) & 0xff,
    (signCount >>> 16) & 0xff,
    (signCount >>> 8) & 0xff,
    signCount & 0xff,
  ])
  if (!credential) return head
  return concat(
    head,
    new Uint8Array(16),
    new Uint8Array([credential.credentialId.length >> 8, credential.credentialId.length & 0xff]),
    credential.credentialId,
    credential.cose,
  )
}

export async function registrationCredential(
  credential: SyntheticCredential,
  challenge: string,
  origin: string,
  rpId: string,
  flags?: number,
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

export async function assertionCredential(
  credential: SyntheticCredential,
  challenge: string,
  signCount: number,
  origin: string,
  rpId: string,
  flags?: number,
): Promise<unknown> {
  const clientData = new TextEncoder().encode(
    JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }),
  )
  const authenticatorData = concat(
    await sha256(new TextEncoder().encode(rpId)),
    authData(null, signCount, flags),
  )
  const signed = concat(authenticatorData, await sha256(clientData))
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      credential.privateKey,
      bufferOf(signed),
    ),
  )
  const signature = rawEcdsaToDer(raw)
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
