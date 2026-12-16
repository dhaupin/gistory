// 🔀 Merge logic - pure, deterministic, tombstone-aware
// =====================================================
//
// Every device holds the full dataset. When a remote snapshot arrives we
// reconcile it item-by-item:
//
//   1. Later timestamp wins (updatedAt ?? createdAt).
//   2. Equal timestamps break on the lexicographically greater canonical-JSON
//      SHA-256 of the record (memstruct SPEC §4.2). The hash is a function of
//      the record alone, so every device picks the same winner without
//      knowing which device sent it — convergence holds for any number of
//      devices and any merge order.
//   3. Deletions are carried as tombstones (id -> deletedAt). A tombstone
//      hides an item unless the item was edited AFTER the deletion, in which
//      case the edit resurrects it.
//
// The functions here are pure so they can be unit tested without a browser.

import type { Message, MessagesByThread, Project, Thread } from '../lib/models'
import { normalizeVariables, type Variables } from '../lib/variables'
import { canonicalize, pickRecord } from './order'
import { emptyView, mergeView, type ViewState } from './view-state'
import {
  mergeSecretRegistrySnapshot,
  type SecretDeletes,
  type SecretRecord,
} from '../lib/secrets-registry'

export interface DeletedRegistry {
  threads: Record<string, number>
  projects: Record<string, number>
  messages: Record<string, number>
}

/**
 * Singleton preferences that ride the sync payload. Deliberately tiny: only
 * things every device should agree on (currently the IANA time zone used for
 * displayed timestamps). Absent timeZone means "use the device zone".
 */
export interface SyncSettings {
  timeZone?: string
  /** LWW clock for the singleton — bumped whenever a device changes anything. */
  updatedAt?: number
}

export interface SyncData {
  threads: Thread[]
  messages: MessagesByThread
  projects: Project[]
  deleted: DeletedRegistry
  /** Synced arrangement: drag order + collapsed flags. See ./view-state. */
  view: ViewState
  /** Synced preferences. Optional so payloads predating settings still merge. */
  settings?: SyncSettings
  /** Saved `{{variable}}` values. Optional so payloads predating them merge. */
  variables?: Variables
  /**
   * Creator-side one-time-secret registry. Optional so payloads predating
   * secrets still merge; keys are encrypted with the rest of the snapshot.
   */
  secrets?: SecretRecord[]
  /** Secret delete tombstones, keyed by id. */
  secretDeletes?: SecretDeletes
}

export interface SyncPayload {
  threads?: Thread[]
  messages?: MessagesByThread
  projects?: Project[]
  deleted?: Partial<DeletedRegistry>
  view?: Partial<ViewState>
  settings?: SyncSettings
  variables?: Variables
  secrets?: SecretRecord[]
  secretDeletes?: SecretDeletes
  senderDeviceId?: string
  sentAt?: number
}

export function emptyDeleted(): DeletedRegistry {
  return {
    threads: Object.create(null),
    projects: Object.create(null),
    messages: Object.create(null),
  }
}

function finiteTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const UNSAFE_KEY = new Set(['__proto__', 'constructor', 'prototype'])

function normalizeRegistry(input?: Record<string, number> | null): Record<string, number> {
  // Null prototype: an item id is caller-controlled, and a tombstone for an id
  // such as `toString` must not read Object.prototype's function as a clock.
  const out: Record<string, number> = Object.create(null)
  for (const [id, ts] of Object.entries(input || {})) {
    if (UNSAFE_KEY.has(id)) continue
    const value = finiteTime(ts)
    if (value != null) out[id] = value
  }
  return out
}

export function normalizeDeleted(input?: Partial<DeletedRegistry> | null): DeletedRegistry {
  return {
    threads: normalizeRegistry(input?.threads),
    projects: normalizeRegistry(input?.projects),
    messages: normalizeRegistry(input?.messages),
  }
}

/** Record tombstone timestamps (never moving a tombstone backwards). */
export function mergeRegistry(
  local: Record<string, number>,
  incoming?: Record<string, number> | null,
): Record<string, number> {
  const next = normalizeRegistry(local)
  if (!incoming) return next
  for (const [id, ts] of Object.entries(incoming)) {
    if (UNSAFE_KEY.has(id)) continue
    const value = finiteTime(ts)
    if (value == null) continue
    if (next[id] == null || value > next[id]) next[id] = value
  }
  return next
}

function itemTime(item: { updatedAt?: number; createdAt?: number }): number {
  return finiteTime(item.updatedAt) ?? finiteTime(item.createdAt) ?? 0
}

interface Syncable {
  id: string
  createdAt?: number
  updatedAt?: number
}

function mergeList<T extends Syncable>(
  local: T[],
  incoming: T[],
  tombstones: Record<string, number>,
): T[] {
  const map = new Map<string, T>()

  for (const item of local) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue
    if (UNSAFE_KEY.has(item.id)) continue
    const deletedAt = tombstones[item.id]
    if (deletedAt != null && deletedAt >= itemTime(item)) continue
    map.set(item.id, item)
  }

  for (const item of incoming) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue
    if (UNSAFE_KEY.has(item.id)) continue
    const deletedAt = tombstones[item.id]
    if (deletedAt != null && deletedAt >= itemTime(item)) continue
    const existing = map.get(item.id)
    if (!existing) {
      map.set(item.id, item)
      continue
    }
    if (pickRecord(existing, item) === item) {
      map.set(item.id, item)
    }
  }

  return Array.from(map.values())
}

function mergeMessages(
  local: MessagesByThread,
  incoming: MessagesByThread,
  tombstones: Record<string, number>,
): MessagesByThread {
  const threadIds = new Set([...Object.keys(local), ...Object.keys(incoming)])
  // Null prototype: a decrypted payload is attacker-influenced, and assigning
  // a `__proto__` thread key on a plain object would rewrite its prototype.
  const result: MessagesByThread = Object.create(null)

  for (const threadId of threadIds) {
    if (UNSAFE_KEY.has(threadId)) continue
    const map = new Map<string, Message>()

    const localList = Array.isArray(local[threadId]) ? local[threadId] : []
    const incomingList = Array.isArray(incoming[threadId]) ? incoming[threadId] : []

    for (const msg of localList) {
      if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string') continue
      if (UNSAFE_KEY.has(msg.id)) continue
      const deletedAt = tombstones[msg.id]
      if (deletedAt != null && deletedAt >= itemTime(msg)) continue
      map.set(msg.id, msg)
    }

    for (const msg of incomingList) {
      if (!msg || typeof msg !== 'object' || typeof msg.id !== 'string') continue
      if (UNSAFE_KEY.has(msg.id)) continue
      const deletedAt = tombstones[msg.id]
      if (deletedAt != null && deletedAt >= itemTime(msg)) continue
      const existing = map.get(msg.id)
      if (!existing) {
        map.set(msg.id, msg)
        continue
      }
      // Compare the last edit time (falling back to createdAt for messages
      // created before edits carried an updatedAt), not just createdAt —
      // otherwise a content edit can be silently reverted.
      if (pickRecord(existing, msg) === msg) {
        map.set(msg.id, msg)
      }
    }

    result[threadId] = Array.from(map.values())
      // A malformed row without (or with a non-finite) createdAt must not make
      // the comparator NaN and silently destabilise the whole array sort.
      .sort((a, b) => (finiteTime(a.createdAt) ?? 0) - (finiteTime(b.createdAt) ?? 0))
  }

  return result
}

/**
 * Merge the saved-variables map, per key by LWW exactly like view-state:
 * an entry is replaced whole by the memstruct total order (clock, then content
 * hash). Deletion is carried INSIDE the entry as `deletedAt` (with `updatedAt`
 * bumped to the deletion time), so a newer edit resurrection works without any
 * separate registry.
 */
export function mergeVariables(
  local?: Variables | null,
  incoming?: Variables | null,
  _sender = '',
  _myDeviceId = '',
): Variables {
  const l = normalizeVariables(local)
  const i = incoming ? normalizeVariables(incoming) : undefined
  if (!i) return l
  const merged: Variables = { ...l }
  for (const [key, incomingEntry] of Object.entries(i)) {
    const localEntry = merged[key]
    if (!localEntry || pickRecord(localEntry, incomingEntry) === incomingEntry) {
      merged[key] = incomingEntry
    }
  }
  return merged
}

/**
 * Merge the singleton settings object. Same memstruct total order as items,
 * compared on `updatedAt`. A tie with only one side carrying a value prefers
 * that side, so a device that has set a preference wins over one that never
 * touched settings even if their clocks agree exactly.
 */
export function mergeSettings(
  local?: SyncSettings,
  incoming?: SyncSettings,
  _sender = '',
  _myDeviceId = '',
): SyncSettings {
  const l = local && typeof local === 'object' && !Array.isArray(local) ? local : {}
  const i = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {}
  const lt = l.updatedAt ?? 0
  const it = i.updatedAt ?? 0
  if (it > lt) return i
  if (it < lt) return l
  if (l.timeZone == null && i.timeZone != null) return i
  if (l.timeZone != null && i.timeZone == null) return l
  return pickRecord(l, i) === i ? i : l
}

/**
 * Merge one decrypted remote payload into the local dataset.
 *
 * The third argument is accepted for source compatibility and ignored: the
 * tie-break is a function of the record, not of the sender (memstruct §4.2).
 */
export function mergePayload(
  local: SyncData,
  remote: SyncPayload,
  _myDeviceId?: string,
): SyncData {
  // A decrypted blob can be any JSON value; a non-object must merge as an
  // empty payload rather than throw and stall every later pull.
  const payload: SyncPayload = remote && typeof remote === 'object' ? remote : {}
  // The LOCAL side is normally a snapshot this app built, but a restored or
  // hand-edited store can be partial. Default each collection rather than
  // letting one missing field throw and stall the whole pull.
  const localThreads = Array.isArray(local.threads) ? local.threads : []
  const localProjects = Array.isArray(local.projects) ? local.projects : []
  const localMessages =
    local.messages && typeof local.messages === 'object' && !Array.isArray(local.messages)
      ? local.messages
      : {}
  const incomingThreads = Array.isArray(payload.threads) ? payload.threads : []
  const incomingProjects = Array.isArray(payload.projects) ? payload.projects : []
  const incomingMessages =
    payload.messages && typeof payload.messages === 'object' && !Array.isArray(payload.messages)
      ? payload.messages
      : {}
  const deleted: DeletedRegistry = {
    threads: mergeRegistry(local.deleted?.threads, payload.deleted?.threads),
    projects: mergeRegistry(local.deleted?.projects, payload.deleted?.projects),
    messages: mergeRegistry(local.deleted?.messages, payload.deleted?.messages),
  }

  const threads = mergeList(localThreads, incomingThreads, deleted.threads)
  const messages = mergeMessages(localMessages, incomingMessages, deleted.messages)

  // Drop message arrays whose thread no longer exists. A device that deleted a
  // thread pushes a tombstone, but every *other* device still carries that
  // thread's messages in its full-state payload — so without this, each sync
  // re-imports messages for a deleted thread and they accumulate forever,
  // growing every later push.
  const aliveThreads = new Set(threads.map(thread => thread.id))
  for (const threadId of Object.keys(messages)) {
    if (!aliveThreads.has(threadId)) delete messages[threadId]
  }

  return {
    deleted,
    view: mergeView(local.view ?? emptyView(), payload.view),
    settings: mergeSettings(local.settings, payload.settings),
    variables: mergeVariables(local.variables, payload.variables),
    ...(() => {
      const registry = mergeSecretRegistrySnapshot(
        { records: local.secrets ?? [], deleted: local.secretDeletes ?? {} },
        { records: payload.secrets ?? [], deleted: payload.secretDeletes ?? {} },
      )
      return { secrets: registry.records, secretDeletes: registry.deleted }
    })(),
    threads,
    projects: mergeList(localProjects, incomingProjects, deleted.projects),
    messages,
  }
}

// --- Convergence fingerprint -----------------------------------------------

/**
 * A content fingerprint of a snapshot, deliberately independent of what an
 * agent stamps into its push envelope (`sentAt`, `senderDeviceId`).
 *
 * FNV-1a run twice with different seeds (an effective 64-bit digest) over a
 * serialization with explicit key order, so equal content fingerprints equal
 * no matter how the object was constructed. It answers exactly one question:
 * "did this merge change what the chain cares about, or is the payload
 * different only because the envelope is fresh?"
 *
 * Why it exists: a wake that delivered blobs used to push the merged snapshot
 * back unconditionally, and since every push carries a new `sentAt`, two
 * closed-tab devices would wake each other forever — ~600 full-state pushes
 * each in one night, the exact shape that filled this project's D1 database
 * to its ceiling (2026-10-25 incident). The fingerprint is what makes "the
 * merge changed nothing" knowable without decrypting anyone else's payloads.
 */
export function syncFingerprint(data: SyncData): string {
  const canonical = canonicalize([
    data.threads ?? [],
    data.messages ?? {},
    data.projects ?? [],
    data.deleted ?? null,
    data.view ?? null,
    data.settings ?? null,
    data.variables ?? null,
    data.secrets ?? null,
    data.secretDeletes ?? null,
  ])
  const fnv = (seed: number): string => {
    let hash = seed | 0
    for (let i = 0; i < canonical.length; i++) {
      hash ^= canonical.charCodeAt(i)
      hash = Math.imul(hash, 0x01000193) >>> 0
    }
    return hash.toString(16).padStart(8, '0')
  }
  return fnv(0x811c9dc5) + fnv(0x2f5a3b17)
}
