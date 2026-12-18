// The secrets desk entitlement token is the only session state the app keeps
// across reloads. It is deliberately separate from the registry: a token can
// expire without touching the creator's local records.

const TOKEN_KEY = 'gistory_secrets_token'

export function loadSecretsToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function saveSecretsToken(value: string | null): void {
  try {
    if (value) localStorage.setItem(TOKEN_KEY, value)
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* storage full/private mode: the in-memory token still works */
  }
}
