// Browser-side passkey plumbing.
//
// The server speaks WebAuthn's JSON shape (base64url strings); the browser
// wants ArrayBuffers. This module is the only place that converts between the
// two, so the secrets page never touches raw credential internals.

const CREDENTIAL_KEY = 'gistory_secrets_passkey_id'

function toBuffer(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

function fromBuffer(value: ArrayBuffer): string {
  const bytes = new Uint8Array(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function passkeySupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof window.PublicKeyCredential !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    !!navigator.credentials
  )
}

export function storedPasskeyCredentialId(): string | null {
  try {
    const value = localStorage.getItem(CREDENTIAL_KEY)
    return value && /^[A-Za-z0-9_-]{16,2048}$/.test(value) ? value : null
  } catch {
    return null
  }
}

export function storePasskeyCredentialId(credentialId: string): void {
  try {
    localStorage.setItem(CREDENTIAL_KEY, credentialId)
  } catch {
    /* storage full/private mode: the server still knows the credential */
  }
}

export function clearStoredPasskeyCredentialId(): void {
  try {
    localStorage.removeItem(CREDENTIAL_KEY)
  } catch {
    /* nothing to clear */
  }
}

function passkeyError(err: unknown): Error {
  const name = err && typeof err === 'object' && 'name' in err ? String(err.name) : ''
  const mapped =
    name === 'NotAllowedError'
      ? new Error('Passkey prompt was cancelled or timed out. Try again when you are ready.')
      : name === 'InvalidStateError'
        ? new Error('This passkey is already registered on this device.')
        : name === 'SecurityError'
          ? new Error('Passkeys need a secure (https) page and a matching domain.')
          : err instanceof Error
            ? err
            : new Error('Passkey setup failed')
  if (name) mapped.name = name
  return mapped
}

/** Run `navigator.credentials.create()` and return the server's JSON shape. */
export async function createPasskeyCredential(options: Record<string, unknown>): Promise<unknown> {
  if (!passkeySupported()) {
    throw new Error('This browser does not support passkeys. Use a current browser or sync with a chain.')
  }
  const source = options as {
    challenge: string
    user: { id: string } & Record<string, unknown>
    excludeCredentials?: Array<{ id: string } & Record<string, unknown>>
  }
  const publicKey = {
    ...source,
    challenge: toBuffer(source.challenge),
    user: { ...source.user, id: toBuffer(source.user.id) },
    excludeCredentials: (source.excludeCredentials ?? []).map(credential => ({
      ...credential,
      id: toBuffer(credential.id),
    })),
  } as unknown as PublicKeyCredentialCreationOptions

  let credential: Credential | null
  try {
    credential = await navigator.credentials.create({ publicKey })
  } catch (err) {
    throw passkeyError(err)
  }
  if (!credential || credential.type !== 'public-key') {
    throw new Error('No passkey was created')
  }
  const attestation = credential as PublicKeyCredential
  const response = attestation.response as AuthenticatorAttestationResponse
  return {
    id: attestation.id,
    rawId: fromBuffer(attestation.rawId),
    type: attestation.type,
    response: {
      clientDataJSON: fromBuffer(response.clientDataJSON),
      attestationObject: fromBuffer(response.attestationObject),
    },
  }
}

/** Run `navigator.credentials.get()` and return the server's JSON shape. */
export async function getPasskeyAssertion(options: Record<string, unknown>): Promise<unknown> {
  if (!passkeySupported()) {
    throw new Error('This browser does not support passkeys. Use a current browser or sync with a chain.')
  }
  const source = options as {
    challenge: string
    allowCredentials?: Array<{ id: string } & Record<string, unknown>>
  }
  const publicKey = {
    ...source,
    challenge: toBuffer(source.challenge),
    allowCredentials: (source.allowCredentials ?? []).map(credential => ({
      ...credential,
      id: toBuffer(credential.id),
    })),
  } as unknown as PublicKeyCredentialRequestOptions

  let credential: Credential | null
  try {
    credential = await navigator.credentials.get({ publicKey })
  } catch (err) {
    throw passkeyError(err)
  }
  if (!credential || credential.type !== 'public-key') {
    throw new Error('No passkey was selected')
  }
  const assertion = credential as PublicKeyCredential
  const response = assertion.response as AuthenticatorAssertionResponse
  return {
    id: assertion.id,
    rawId: fromBuffer(assertion.rawId),
    type: assertion.type,
    response: {
      clientDataJSON: fromBuffer(response.clientDataJSON),
      authenticatorData: fromBuffer(response.authenticatorData),
      signature: fromBuffer(response.signature),
      userHandle: response.userHandle ? fromBuffer(response.userHandle) : undefined,
    },
  }
}
