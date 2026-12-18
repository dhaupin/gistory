// IndexedDB-backed persistence for sync state.
//
// Rollout step 1 of labs/prd-sync.md. Nothing here changes what is stored —
// the same keys, the same JSON strings, the same loaders the app already had
// in localStorage — only WHERE the authoritative copy lives and who can read
// it. Motivation: a service worker cannot read localStorage, but CAN read
// IndexedDB, so every key a future background sync needs moves here now,
// while there is no background sync yet to break.
//
// Three layers, in order of what reads what:
//
//   1. In-memory map (`mem`) — every read after hydration, both page and
//      (later) service worker share this module's copy of the truth.
//   2. IndexedDB (`gistory` / `kv` store) — the authoritative home, written
//      first on every save.
//   3. localStorage — demoted to a last-known-good SHADOW: after each
//      SUCCESSFUL IndexedDB write the same JSON is mirrored there. If an
//      IndexedDB write fails, the shadow keeps the last value that actually
//      landed, which is what a reload will read. It is a rollback net for
//      the bake phase; rollout step 4 (push wiring) removes it.
//
// Migration is one-copy-on-first-hydration: if IndexedDB has no rows and
// localStorage still carries sync keys, they are copied INTO IndexedDB (and
// the shadow continues from there). localStorage keys are deliberately NOT
// deleted in this step — deleting them is safe only once the IndexedDB path
// has proven itself on the live chain's devices.
//
// Where `indexedDB` does not exist (bun/node — the smoke test, the prerender)
// the module degrades to exactly today's behavior: reads fall through to
// localStorage and writes go to both. The fake localStorage the smoke test
// injects keeps working untouched, and `agent.init()` remains callable
// without a browser or a boot gate.
//
// All names are deliberately boring: one module, no reactive wrapper — the
// app's React state remains the source of truth during a session; this is
// only where it persists between sessions.

const DB_NAME = 'gistory'
// v2: adds the `attachments` object store (message image bytes).
// v1 held only the `kv` store; the v1 -> v2 upgrade path is the same
// onupgradeneeded handler, so old databases upgrade in place on first open.
const DB_VERSION = 2
const STORE = 'kv'
const ATTACHMENT_STORE = 'attachments'

// --- The sync keys, and the exception list ----------------------------------

/**
 * Keys that move to IndexedDB. `gistory_seq_` is a prefix: a device keeps its
 * pull watermark of every chain it has ever joined, so the exact list is only
 * known at runtime.
 */
export const SYNC_KEYS = [
  'gistory_threads',
  'gistory_messages',
  'gistory_projects',
  'gistory_deleted',
  'gistory_view',
  'gistory_settings',
  // Saved {{variables}} (global + per-thread pools). Synced content, so the
  // service worker merging a chain on wake must be able to read it.
  'gistory_vars',
  'gistory_device_id',
  'gistory_device_name',
  'gistory_sync_key',
  'gistory_chain_id',
  'gistory_write_secret',
  // Creator-side secrets registry and tombstones. They ride the sync payload
  // and use the same stGetString/stSetString layer, so they must migrate with
  // the rest of the sync state. Without these entries an upgrade from the
  // localStorage era would show an empty desk and orphan every created link.
  'gistory_secrets_registry',
  'gistory_secrets_deleted',
  // Background-sync wake target (rollout step 3): the endpoint this device
  // subscribed with, so it can unsubscribe when sync is disabled.
  'gistory_push_endpoint',
  // Opt-in badge (step 6): the SW reads this one itself on a wake — it is
  // device-local UI state that uses the shared layer only because that is
  // where the worker can see it. The last/pending timestamps coalesce notices
  // so a busy chain cannot turn the badge into a notification stream.
  'gistory_notify_wake',
  'gistory_notify_last',
  'gistory_notify_pending',
] as const

/** True for a key the module owns. Used by the migration and by tests. */
export function isSyncKey(key: string): boolean {
  return (SYNC_KEYS as readonly string[]).includes(key) || key.startsWith('gistory_seq_')
}

/** Keys that deliberately stay in localStorage (device-local UI state). */
const RESIDENT_KEYS = [
  'gistory_dark',
  'gistory_sort',
  'gistory_onboarded',
  'gistory_backup_nudge_dismissed',
  'gistory_last_export',
]

// --- Module state ------------------------------------------------------------

let mem = new Map<string, string>()
let ready: Promise<void> | null = null
/**
 * `browser`  — IndexedDB works; kicks off the initial copy and everything
 *              after is authoritative-from-IDB, shadowed to localStorage.
 * `fallback` — no IndexedDB (node/bun/prerender/broken private mode): reads
 *              go to the mem map seeded from localStorage, writes go to both,
 *              seed-from-... i.e. behavior identical to what the app had.
 * `failed`   — IndexedDB exists but could not be opened: reads fall back to
 *              the same pattern as fallback, never blocking.
 */
let mode: 'browser' | 'fallback' | 'failed' = 'fallback'

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
      if (!db.objectStoreNames.contains(ATTACHMENT_STORE)) db.createObjectStore(ATTACHMENT_STORE)
    }
    request.onsuccess = () => {
      const db = request.result
      // A newer tab (a deploy that bumps DB_VERSION) cannot upgrade while this
      // handle is open. Close on request so it does not block the upgrade;
      // the next write reopens at the new version.
      db.onversionchange = () => {
        try {
          db.close()
        } catch {
          /* already closing */
        }
        if (cachedDb === db) cachedDb = null
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('IndexedDB blocked by another tab'))
  })
}

function idbReadAll(db: IDBDatabase): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const store = tx.objectStore(STORE)
    const rows = new Map<string, string>()
    const cursor = store.openCursor()
    cursor.onsuccess = () => {
      const at = cursor.result
      if (at) {
        // Only strings are ever written here; ignore anything else so a
        // hand-written row cannot poison a typed loader.
        if (typeof at.value === 'string') rows.set(String(at.key), at.value)
        cursor.result.continue()
      } else resolve(rows)
    }
    cursor.onerror = () => reject(cursor.error)
  })
}

function idbWrite(db: IDBDatabase, key: string, value: string | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    if (value === null) store.delete(key)
    else store.put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'))
  })
}

/**
 * Seed the in-memory map and, on the first ever run, copy the localStorage
 * sync keys into IndexedDB. Idempotent and memoized; every caller shares one
 * in-flight hydration so the boot gate and an early agent init cannot race.
 */
export function ensureStorageReady(): Promise<void> {
  if (ready) return ready

  ready = (async () => {
    // Prerender / smoke: no indexedDB at all. Seed the map from whatever
    // localStorage exists (the prerender guard means "none"; agent paths in
    // tests mean "the injected fake") and keep delegating to it.
    if (typeof indexedDB === 'undefined') {
      mode = 'fallback'
      if (typeof localStorage !== 'undefined') seedFromLocal()
      return
    }

    const db = await openDatabase().catch(() => null)
    if (db) mode = 'browser'
    if (!db) {
      // Could be private mode, a blocked tab, or a corrupt database. Degrade
      // to localStorage — the app has always worked this way.
      mode = 'failed'
      if (typeof localStorage !== 'undefined') seedFromLocal()
      return
    }

    const rows = await idbReadAll(db).catch(() => null)
    if (!rows) {
      mode = 'failed'
      if (typeof localStorage !== 'undefined') seedFromLocal()
      return
    }

    if (rows.size === 0) {
      // First run of this build: copy every sync key (including the per-chain
      // watermarks) from localStorage into IndexedDB. mem gets what we copy;
      // keys resident only to the UI stay where they are.
      if (typeof localStorage !== 'undefined') {
        for (const key of ownedStorageKeys()) {
          const value = localStorage.getItem(key)
          if (value == null) continue
          mem.set(key, value)
          await idbWrite(db, key, value).catch(() => undefined)
        }
      }
    } else {
      // Authoritative boot: whatever IndexedDB holds is the truth, even if a
      // localStorage shadow says otherwise.
      mem = rows
    }

    // Keep Chrome from evicting the store the sync loop depends on. Chrome
    // weighs engagement per origin, so a request must come from real use —
    // best effort, failure is ordinary and harmless.
    try {
      void navigator.storage?.persist?.()
    } catch {
      /* ignored */
    }

    // Close the handle we only needed for boot; each subsequent write opens
    // its own short-lived transaction.
    db.close()
  })().catch(() => {
    mode = 'failed'
  })

  return ready
}

function seedFromLocal() {
  if (typeof localStorage === 'undefined') return
  for (const key of ownedStorageKeys()) {
    const value = localStorage.getItem(key)
    if (value != null) mem.set(key, value)
  }
}

/** The owned keys as they exist right now: the known list plus any watermark. */
function ownedStorageKeys(): string[] {
  const keys: string[] = [...SYNC_KEYS]
  if (typeof localStorage !== 'undefined') {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith('gistory_seq_') && !keys.includes(key)) keys.push(key)
    }
  }
  return keys
}

/**
 * Keys the caller can enumerate for cleanup (draft rows, etc.), by prefix,
 * from BOTH stores the module can see: during browser mode the mem map holds
 * the hydrated truth, but keys written ONLY to localStorage (draft rows are
 * deliberately resident) are never in it — and in fallback mode localStorage
 * is the only store. The copy may include duplicates across the two sources
 * (a browser-shadowed key exists in both); callers delete via stSetString,
 * which heals both sides, so a duplicate is at worst a redundant no-op.
 */
export function stKeyList(prefix: string): string[] {
  const found = new Set<string>()
  for (const key of mem.keys()) if (key.startsWith(prefix)) found.add(key)
  if (typeof localStorage !== 'undefined') {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && key.startsWith(prefix)) found.add(key)
    }
  }
  return [...found]
}

// --- The synchronous API the app's loaders use -------------------------------

/**
 * Read a persisted value. Returns null like `localStorage.getItem` would.
 * MUST be called after `ensureStorageReady()` resolved (the boot gate does
 * this; agents re-check internally), otherwise it reads the pre-hydration
 * map — which, when nothing was read yet, is just whatever was already
 * loaded. Tests and the prerender are handled inside `ensureStorageReady`.
 */
export function stGetString(key: string): string | null {
  // Browser mode reads the hydrated mem map. Every other mode — including a
  // browser whose IndexedDB would not open — reads through to localStorage on
  // EVERY call rather than from a cached map. The smoke test swaps whole fake
  // storage objects per simulated device, which a real browser can never do
  // (one origin = one store); read-through keeps that choreography working.
  if (mode === 'browser') return mem.get(key) ?? null
  if (typeof localStorage === 'undefined') return null
  return localStorage.getItem(key)
}

/** Adopt a value another tab mirrored to localStorage. The writer mirrors only
 *  after a successful IndexedDB write, so the storage event's newValue is
 *  current; this updates the mem map without a second IndexedDB write. */
export function stAdoptStorageValue(key: string, value: string | null): void {
  if (mode !== 'browser') return
  if (value === null) mem.delete(key)
  else mem.set(key, value)
}

/**
 * Persist a value. Writes the mem map synchronously, then IndexedDB, then —
 * only after the IndexedDB write succeeded — mirrors to the localStorage
 * shadow. `null` deletes the key everywhere.
 */
export function stSetString(key: string, value: string | null): void {
  // No IndexedDB (fallback/failed/prerender tests): write straight through to
  // localStorage so the session and a page reload behave exactly as before
  // this module existed. No cross-call memory cache here — the caller's view
  // may be swapped wholesale between calls (that is how the smoke test
  // emulates separate devices), so localStorage stays the live truth.
  if (mode !== 'browser') {
    if (typeof localStorage !== 'undefined') {
      try {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
      } catch {
        /* storage full — data stays correct in memory */
      }
    }
    return
  }

  // Browser mode: the mem map is written first so a read later in this task
  // sees it even before the IndexedDB transaction commits.
  if (value === null) mem.delete(key)
  else mem.set(key, value)
  void writeThrough(key, value)
}

// One REUSED connection instead of an open+write+close round trip per write.
// The db is version-1-stable (the boot path owns upgrades), so there is no
// versionchange churn to lose connection state over; the only failure mode a
// stale handle has (it was closed underneath us) is handled by the one retry
// with a fresh open in writeThrough. One open per write burst saves the most
// common small churn (draft autosaves) from fetching the database every time.
let cachedDb: IDBDatabase | null = null
// Concurrent first writes must not race two opens: whichever connection
// finished last would commit its (older) value last, silently reverting the
// newer write. All callers await the same in-flight open instead.
let opening: Promise<IDBDatabase | null> | null = null

async function conn(): Promise<IDBDatabase | null> {
  if (cachedDb) return cachedDb
  if (!opening) {
    opening = openDatabase()
      .catch(() => null)
      .then((db) => {
        if (db) cachedDb = db
        return db
      })
      .finally(() => {
        opening = null
      })
  }
  return opening
}

function dropConn(): void {
  try {
    cachedDb?.close()
  } catch {
    /* already broken; the fresh open below replaces it */
  }
  cachedDb = null
}

async function writeThrough(key: string, value: string | null) {
  let ok = false
  let db = await conn()
  if (db) {
    try {
      await idbWrite(db, key, value)
      ok = true
    } catch {
      // A closed-underneath handle fails its transaction; rebuild once.
      dropConn()
      db = await conn()
      try {
        if (db) {
          await idbWrite(db, key, value)
          ok = true
        }
      } catch {
        /* nothing more to try; the shadow below is the read path then */
      }
    }
  }
  if (ok) {
    // Mirror to localStorage only on SUCCESS, so the shadow is always the
    // last state a reload could actually restore from.
    try {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    } catch {
      /* shadow write failing costs nothing; IndexedDB has the data */
    }
  } else {
    // IndexedDB unavailable now: keep the shadow updated anyway, since a
    // reload will read through it next time the database refuses to open.
    try {
      if (typeof localStorage !== 'undefined') {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
      }
    } catch {
      /* nothing persisted; mem still holds the session */
    }
  }
}

// --- The attachment byte store (device-local, never synced) ----------------

// Message image bytes live here: a second object store holding Blobs (or
// ArrayBuffers under test fakes) keyed by attachment id. DELIBERATELY not
// part of the stGetString world: bytes never ride the sync payload, never
// get a localStorage shadow (localStorage cannot hold blobs sanely), and
// never hydrate into the mem map. They are read on demand when a message
// renders its images, and swept whenever the referencing messages no longer
// exist (sweepAttachments in ./lib/attachments.ts mirrors the sweepDrafts
// pattern).

function idbPutAttachment(db: IDBDatabase, key: string, bytes: Blob | ArrayBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ATTACHMENT_STORE, 'readwrite')
    tx.objectStore(ATTACHMENT_STORE).put(bytes, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('attachment transaction aborted'))
  })
}

function idbGetAttachment(db: IDBDatabase, key: string): Promise<Blob | ArrayBuffer | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ATTACHMENT_STORE, 'readonly')
    const request = tx.objectStore(ATTACHMENT_STORE).get(key)
    tx.oncomplete = () => resolve(request.result ?? null)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('attachment transaction aborted'))
  })
}

function idbDeleteAttachment(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ATTACHMENT_STORE, 'readwrite')
    tx.objectStore(ATTACHMENT_STORE).delete(key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('attachment transaction aborted'))
  })
}

function idbAllAttachmentKeys(db: IDBDatabase): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(ATTACHMENT_STORE, 'readonly')
    const request = tx.objectStore(ATTACHMENT_STORE).getAllKeys()
    tx.oncomplete = () => resolve((request.result as IDBValidKey[]).map(String))
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error || new Error('attachment transaction aborted'))
  })
}

/** Store image bytes for one attachment id. False when no IndexedDB
 *  (fallback smoke/envs): callers treat that as "attachment not stored" and
 *  the message keeps its metadata with the pixels simply unavailable. */
export async function putAttachmentBytes(id: string, bytes: Blob | ArrayBuffer): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false
  const db = await conn()
  if (!db) return false
  try {
    await idbPutAttachment(db, id, bytes)
    return true
  } catch {
    dropConn()
    const retry = await conn()
    if (!retry) return false
    try {
      await idbPutAttachment(retry, id, bytes)
      return true
    } catch {
      return false
    }
  }
}

/** Read image bytes back, or null when missing/unavailable. */
export async function getAttachmentBytes(id: string): Promise<Blob | ArrayBuffer | null> {
  if (typeof indexedDB === 'undefined') return null
  const db = await conn()
  if (!db) return null
  try {
    return await idbGetAttachment(db, id)
  } catch {
    dropConn()
    const retry = await conn()
    if (!retry) return null
    try {
      return await idbGetAttachment(retry, id)
    } catch {
      return null
    }
  }
}

/** Drop one attachment's bytes. Idempotent. */
export async function deleteAttachmentBytes(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return
  const db = await conn()
  if (!db) return
  try {
    await idbDeleteAttachment(db, id)
  } catch {
    dropConn()
    const retry = await conn()
    if (retry) await idbDeleteAttachment(retry, id).catch(() => undefined)
  }
}

/** Every attachment id currently holding bytes (the sweep's universe). */
export async function allAttachmentIds(): Promise<string[]> {
  if (typeof indexedDB === 'undefined') return []
  const db = await conn()
  if (!db) return []
  try {
    return await idbAllAttachmentKeys(db)
  } catch {
    dropConn()
    const retry = await conn()
    if (!retry) return []
    try {
      return await idbAllAttachmentKeys(retry)
    } catch {
      return []
    }
  }
}

/** Test/browser-debug seam: what mode is the storage layer operating in. */
export function storageMode(): 'browser' | 'fallback' | 'failed' {
  return mode
}

/** Test seam: forget the memoized hydration so a suite can start over. */
export function resetStorageSync(): void {
  ready = null
  mem = new Map()
  mode = 'fallback'
}

export { RESIDENT_KEYS }
