// Creator-side registry for one-time secrets. Local-only in this slice; the
// record shape is ready to ride the sync payload as an LWW map later.

import { stGetString, stSetString } from '../sync/idb'

const KEY = 'gistory_secrets_registry'
const MAX_RECORDS = 2000

export type SecretRecordStatus = 'active' | 'claimed' | 'expired' | 'revoked'

export interface SecretRecord {
  id: string
  urlKey: string
  /** Raw file key, base64url. Local-only for now. */
  fileKey: string
  label: string
  createdAt: number
  expiresAt: number | null
  passwordRequired: boolean
  version: number
  status: SecretRecordStatus
  claimedAt?: number | null
  claimIp?: string
  claimUa?: string
  claimCountry?: string
  views?: number
  updatedAt: number
  threadId?: string
  messageId?: string
}

function isRecord(value: unknown): value is SecretRecord {
  const record = value as SecretRecord
  return (
    typeof record?.id === 'string' &&
    typeof record.urlKey === 'string' &&
    typeof record.fileKey === 'string' &&
    typeof record.label === 'string' &&
    typeof record.createdAt === 'number' &&
    typeof record.version === 'number' &&
    typeof record.updatedAt === 'number' &&
    (record.status === 'active' ||
      record.status === 'claimed' ||
      record.status === 'expired' ||
      record.status === 'revoked')
  )
}

export function loadSecretRegistry(): SecretRecord[] {
  const raw = stGetString(KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isRecord).slice(0, MAX_RECORDS)
  } catch {
    return []
  }
}

export function saveSecretRegistry(records: SecretRecord[]): void {
  stSetString(KEY, JSON.stringify(records.slice(0, MAX_RECORDS)))
}

export function upsertSecretRecord(record: SecretRecord): SecretRecord[] {
  const records = loadSecretRegistry()
  const next = records.filter(r => r.id !== record.id)
  next.push(record)
  next.sort((a, b) => b.createdAt - a.createdAt)
  saveSecretRegistry(next)
  return next
}

export function removeSecretRecord(id: string): SecretRecord[] {
  const next = loadSecretRegistry().filter(r => r.id !== id)
  saveSecretRegistry(next)
  return next
}

/** LWW by updatedAt; equal timestamps keep the local copy. */
export function mergeSecretRegistries(
  local: SecretRecord[],
  incoming: SecretRecord[],
): SecretRecord[] {
  const map = new Map(local.map(record => [record.id, record]))
  for (const record of incoming) {
    const current = map.get(record.id)
    if (!current) {
      map.set(record.id, record)
      continue
    }
    if (record.updatedAt > current.updatedAt) map.set(record.id, record)
  }
  return [...map.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, MAX_RECORDS)
}
