// Source-delete revoke: when a message or thread is deleted, the creator can
// revoke the one-time secrets attached to it instead of leaving them active.
// Selection is pure; the network calls reuse the desk's revoke route.

import { revokeSecret, SecretsError } from './secrets'
import { loadSecretsToken, saveSecretsToken } from './secrets-session'
import {
  secretRegistrySnapshot,
  upsertSecretRecord,
  type SecretRecord,
} from './secrets-registry'

export interface SecretScope {
  threadId?: string
  messageId?: string
  messageIds?: string[]
}

export interface RevokeSecretsResult {
  revoked: number
  failed: number
  errors: string[]
}

export function activeSecretsForScope(
  records: SecretRecord[],
  scope: SecretScope,
): SecretRecord[] {
  const messageIds = scope.messageIds ? new Set(scope.messageIds) : null
  return records.filter(record => {
    if (record.status !== 'active') return false
    if (scope.threadId && record.threadId !== scope.threadId) return false
    if (scope.messageId && record.messageId !== scope.messageId) return false
    if (messageIds && (!record.messageId || !messageIds.has(record.messageId))) return false
    return true
  })
}

function markRevoked(record: SecretRecord): void {
  // Re-read by id: a sync merge may have deleted this record or changed it
  // while the relay request was in flight. Resurrecting a tombstone here would
  // undo a delete the user made on another device.
  const latest = secretRegistrySnapshot().records.find(item => item.id === record.id)
  if (!latest || latest.status !== 'active') return
  upsertSecretRecord({
    ...latest,
    status: 'revoked',
    version: latest.version + 1,
    updatedAt: Date.now(),
  })
}

export async function revokeAttachedSecrets(scope: SecretScope): Promise<RevokeSecretsResult> {
  const records = activeSecretsForScope(secretRegistrySnapshot().records, scope)
  const result: RevokeSecretsResult = { revoked: 0, failed: 0, errors: [] }
  if (records.length === 0) return result

  const token = loadSecretsToken()
  if (!token) {
    throw new Error('Connect the secrets desk before revoking attached secrets.')
  }

  for (const record of records) {
    try {
      await revokeSecret(token, record.id)
      markRevoked(record)
      result.revoked++
    } catch (err) {
      if (err instanceof SecretsError && err.status === 401) {
        saveSecretsToken(null)
        throw new Error('Your secrets session expired. Reconnect in the secrets desk and try again.', { cause: err })
      }
      // A record the relay no longer has is already gone; mark it so the
      // registry stops offering it as active.
      if (err instanceof SecretsError && (err.status === 404 || err.status === 410)) {
        markRevoked(record)
        result.revoked++
        continue
      }
      result.failed++
      result.errors.push(
        `${record.label || record.id}: ${err instanceof Error ? err.message : 'could not revoke'}`,
      )
    }
  }
  return result
}
