// Creator-side registry for one-time secrets.
//
// The registry is local-first and rides the sync payload as an LWW map. The
// key material (U and K_file) must stay on the creator's devices; the relay
// only ever sees ciphertext. Delete tombstones are kept separately so a
// delete on one device cannot be undone by a stale record on another.

import { stAdoptStorageValue, stGetString, stSetString } from '../sync/idb'
import { canonicalize, contentHash, pickRecord } from '../sync/order'

const KEY = 'gistory_secrets_registry'
const DELETED_KEY = 'gistory_secrets_deleted'
const CHANGE_EVENT = 'gistory-secrets-changed'
const MAX_RECORDS = 2000
const MAX_DELETES = 5000
const UNSAFE_KEY = new Set(['__proto__', 'constructor', 'prototype'])

export type SecretRecordStatus = 'active' | 'claimed' | 'expired' | 'revoked'
export type SecretDeletes = Record<string, number>

export interface SecretRecord {
  id: string
  urlKey: string
  /** Raw file key, base64url. Local-only; encrypted in the sync payload. */
  fileKey: string
  label: string
  createdAt: number
  expiresAt: number | null
  passwordRequired: boolean
  version: number
  size?: number
  status: SecretRecordStatus
  claimedAt?: number | null
  claimIp?: string
  claimUa?: string
  claimCountry?: string
  views?: number
  updatedAt: number
  threadId?: string
  messageId?: string
  /** Thread name snapshot for the list context; the thread itself may be gone. */
  threadName?: string
}

export interface SecretRegistrySnapshot {
  records: SecretRecord[]
  deleted: SecretDeletes
}

function isRecord(value: unknown): value is SecretRecord {
  const record = value as SecretRecord
  return (
    typeof record?.id === 'string' &&
    !UNSAFE_KEY.has(record.id) &&
    typeof record.urlKey === 'string' &&
    typeof record.fileKey === 'string' &&
    typeof record.label === 'string' &&
    Number.isFinite(record.createdAt) &&
    Number.isFinite(record.version) &&
    Number.isFinite(record.updatedAt) &&
    (record.expiresAt === undefined ||
      record.expiresAt === null ||
      Number.isFinite(record.expiresAt)) &&
    (record.size === undefined || Number.isFinite(record.size)) &&
    (record.passwordRequired === undefined || typeof record.passwordRequired === 'boolean') &&
    (record.threadId === undefined || typeof record.threadId === 'string') &&
    (record.messageId === undefined || typeof record.messageId === 'string') &&
    (record.threadName === undefined || typeof record.threadName === 'string') &&
    (record.status === 'active' ||
      record.status === 'claimed' ||
      record.status === 'expired' ||
      record.status === 'revoked')
  )
}

function normalizeDeletes(input: unknown): SecretDeletes {
  // Null prototype: a secret id is caller-controlled, and an id like
  // `toString` must not read Object.prototype's function as a tombstone.
  const out: SecretDeletes = Object.create(null)
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out
  for (const [id, ts] of Object.entries(input)) {
    if (UNSAFE_KEY.has(id)) continue
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue
    out[id] = ts
  }
  const kept = Object.entries(out)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_DELETES)
  return Object.assign(Object.create(null), Object.fromEntries(kept)) as SecretDeletes
}

function normalizeSnapshot(input: SecretRegistrySnapshot): SecretRegistrySnapshot {
  const deleted = normalizeDeletes(input.deleted)
  const records = (Array.isArray(input.records) ? input.records : [])
    .filter(isRecord)
    .filter(record => !deleted[record.id] || deleted[record.id] < record.updatedAt)
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_RECORDS)
  for (const record of records) {
    if (deleted[record.id] != null && deleted[record.id] < record.updatedAt) {
      delete deleted[record.id]
    }
  }
  return { records, deleted }
}

function sameSnapshot(a: SecretRegistrySnapshot, b: SecretRegistrySnapshot): boolean {
  return contentHash(a) === contentHash(b)
}

export function emptySecretRegistry(): SecretRegistrySnapshot {
  return { records: [], deleted: Object.create(null) }
}

export function loadSecretDeletes(): SecretDeletes {
  const raw = stGetString(DELETED_KEY)
  // Null-prototype even when empty: a record id like `propertyIsEnumerable`
  // must not read Object.prototype's function as a tombstone.
  if (!raw) return Object.create(null)
  try {
    return normalizeDeletes(JSON.parse(raw))
  } catch {
    return Object.create(null)
  }
}

export function saveSecretDeletes(deleted: SecretDeletes): void {
  stSetString(DELETED_KEY, JSON.stringify(normalizeDeletes(deleted)))
}

export function loadSecretRegistry(): SecretRecord[] {
  const raw = stGetString(KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const deleted = loadSecretDeletes()
    return parsed
      .filter(isRecord)
      .filter(record => !deleted[record.id] || deleted[record.id] < record.updatedAt)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, MAX_RECORDS)
  } catch {
    return []
  }
}

export function saveSecretRegistry(records: SecretRecord[]): void {
  stSetString(KEY, JSON.stringify(records.slice(0, MAX_RECORDS)))
}

export function secretRegistrySnapshot(): SecretRegistrySnapshot {
  return normalizeSnapshot({
    records: loadSecretRegistry(),
    deleted: loadSecretDeletes(),
  })
}

/** Stable fingerprint for push de-duplication; never sent to the relay. */
export function secretRegistryFingerprint(
  snapshot: SecretRegistrySnapshot = secretRegistrySnapshot(),
): string {
  return contentHash(normalizeSnapshot(snapshot))
}

function emitChange(): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new Event(CHANGE_EVENT))
}

/**
 * Replace the local registry after a sync merge. Emits only when content
 * changed, so a merge that is a no-op cannot wake a push loop.
 */
export function replaceSecretRegistry(
  snapshot: SecretRegistrySnapshot,
  emit = true,
): SecretRegistrySnapshot {
  const next = normalizeSnapshot(snapshot)
  const current = secretRegistrySnapshot()
  if (sameSnapshot(current, next)) return current
  saveSecretRegistry(next.records)
  saveSecretDeletes(next.deleted)
  if (emit) emitChange()
  return next
}

export function upsertSecretRecord(record: SecretRecord): SecretRecord[] {
  const current = secretRegistrySnapshot()
  const deleted = { ...current.deleted }
  delete deleted[record.id]
  const next = normalizeSnapshot({
    records: [...current.records.filter(r => r.id !== record.id), record],
    deleted,
  })
  replaceSecretRegistry(next)
  return next.records
}

export function removeSecretRecord(id: string): SecretRecord[] {
  const current = secretRegistrySnapshot()
  const record = current.records.find(item => item.id === id)
  const deleted = {
    ...current.deleted,
    [id]: Math.max(current.deleted[id] ?? 0, Date.now(), (record?.updatedAt ?? 0) + 1),
  }
  const next = normalizeSnapshot({
    records: current.records.filter(record => record.id !== id),
    deleted,
  })
  replaceSecretRegistry(next)
  return next.records
}

/** Mark an active record revoked after the relay confirmed it. Re-reads by id
 *  so a sync merge during the request cannot be overwritten or resurrected. */
export function markSecretRevoked(id: string): SecretRecord[] {
  const current = secretRegistrySnapshot()
  const latest = current.records.find(record => record.id === id)
  if (!latest || latest.status !== 'active') return current.records
  return upsertSecretRecord({
    ...latest,
    status: 'revoked',
    version: latest.version + 1,
    updatedAt: Date.now(),
  })
}

/** LWW by updatedAt with the memstruct deterministic tie-break. */
export function mergeSecretRegistries(
  local: SecretRecord[],
  incoming: SecretRecord[],
): SecretRecord[] {
  return mergeSecretRegistrySnapshot(
    { records: local, deleted: {} },
    { records: incoming, deleted: {} },
  ).records
}

/**
 * Merge two registry snapshots: records are LWW by `updatedAt` (with the
 * shared deterministic tie-break), tombstones merge by max timestamp, and a
 * tombstone hides a record unless the record was edited later.
 */
export function mergeSecretRegistrySnapshot(
  local: SecretRegistrySnapshot,
  incoming: SecretRegistrySnapshot,
): SecretRegistrySnapshot {
  const left = normalizeSnapshot(local)
  const right = normalizeSnapshot(incoming)
  const deleted = normalizeDeletes(left.deleted)
  for (const [id, ts] of Object.entries(right.deleted)) {
    deleted[id] = Math.max(deleted[id] ?? 0, ts)
  }

  const byId = new Map(left.records.map(record => [record.id, record]))
  for (const record of right.records) {
    const current = byId.get(record.id)
    byId.set(record.id, current ? pickRecord(current, record) : record)
  }

  const records = [...byId.values()]
    .filter(record => !deleted[record.id] || deleted[record.id] < record.updatedAt)
    .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_RECORDS)
  for (const record of records) {
    if (deleted[record.id] != null && deleted[record.id] < record.updatedAt) {
      delete deleted[record.id]
    }
  }
  return { records, deleted: normalizeDeletes(deleted) }
}

/** Listen for local registry writes and the localStorage shadow in other tabs. */
export function onSecretRegistryChange(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onLocal = () => listener()
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY && event.key !== DELETED_KEY) return
    // Browser mode reads the hydrated mem map, not localStorage. Without this
    // adopt step the listener fires but re-reads stale state, so a secret
    // created in the desk tab never reaches the app tab until a reload.
    stAdoptStorageValue(event.key, event.newValue)
    listener()
  }
  window.addEventListener(CHANGE_EVENT, onLocal)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGE_EVENT, onLocal)
    window.removeEventListener('storage', onStorage)
  }
}

/** Canonical JSON is exported for tests and future debug receipts. */
export function canonicalSecretRegistry(snapshot: SecretRegistrySnapshot): string {
  return canonicalize(normalizeSnapshot(snapshot))
}
