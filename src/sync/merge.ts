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
import { pickRecord } from './order'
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
  return { threads: {}, projects: {}, messages: {} }
}

export function normalizeDeleted(input?: Partial<DeletedRegistry> | null): DeletedRegistry {
  return {
    threads: { ...(input?.threads || {}) },
    projects: { ...(input?.projects || {}) },
    messages: { ...(input?.messages || {}) },
  }
}

/** Record tombstone timestamps (never moving a tombstone backwards). */
export function mergeRegistry(
  local: Record<string, number>,
  incoming?: Record<string, number> | null,
): Record<string, number> {
  const next = { ...local }
  if (!incoming) return next
  for (const [id, ts] of Object.entries(incoming)) {
    if (typeof ts !== 'number') continue
    if (next[id] == null || ts > next[id]) next[id] = ts
  }
  return next
}

function itemTime(item: { updatedAt?: number; createdAt?: number }): number {
  return item.updatedAt ?? item.createdAt ?? 0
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
    const deletedAt = tombstones[item.id]
    if (deletedAt != null && deletedAt >= itemTime(item)) continue
    map.set(item.id, item)
  }

  for (const item of incoming) {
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
  const result: MessagesByThread = {}

  for (const threadId of threadIds) {
    const map = new Map<string, Message>()

    for (const msg of local[threadId] || []) {
      const deletedAt = tombstones[msg.id]
      if (deletedAt != null && deletedAt >= itemTime(msg)) continue
      map.set(msg.id, msg)
    }

    for (const msg of incoming[threadId] || []) {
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
      // `?? 0`: a malformed row without createdAt must not make the comparator
      // NaN and silently destabilise the whole array sort.
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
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
  const l = local || {}
  const i = incoming || {}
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
  const deleted: DeletedRegistry = {
    threads: mergeRegistry(local.deleted.threads, remote.deleted?.threads),
    projects: mergeRegistry(local.deleted.projects, remote.deleted?.projects),
    messages: mergeRegistry(local.deleted.messages, remote.deleted?.messages),
  }

  const threads = mergeList(local.threads, remote.threads || [], deleted.threads)
  const messages = mergeMessages(local.messages, remote.messages || {}, deleted.messages)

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
    view: mergeView(local.view ?? emptyView(), remote.view),
    settings: mergeSettings(local.settings, remote.settings),
    variables: mergeVariables(local.variables, remote.variables),
    ...(() => {
      const registry = mergeSecretRegistrySnapshot(
        { records: local.secrets ?? [], deleted: local.secretDeletes ?? {} },
        { records: remote.secrets ?? [], deleted: remote.secretDeletes ?? {} },
      )
      return { secrets: registry.records, secretDeletes: registry.deleted }
    })(),
    threads,
    projects: mergeList(local.projects, remote.projects || [], deleted.projects),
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
  const canonical = JSON.stringify([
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
