// Gistory App - Main Entry Point

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { loadData, saveThreads, saveMessages, saveProjects, generateId, importData,  loadSettings, saveSettings, loadVariables, saveVariables, sweepDrafts } from './lib/store'
import { sweepAttachmentBytes } from './lib/attachments'
import { varKey, tombstoneDeadScopes, type Variables } from './lib/variables'
import type { Thread, Project, Message, MessageAttachment, MessagesByThread } from './lib/models'
import { parseRoute, onRouteChange, initRouter, navigate } from './lib/router'
import {
  SyncAgent,
  newChainId,
  newWriteSecret,
  pairingTokenFromChain,
  chainIdFromToken,
  suggestDeviceName,
  type RemoteDevice,
} from './sync/agent'
import { emptyDeleted, mergePayload, normalizeDeleted, syncFingerprint, type DeletedRegistry, type SyncData, type SyncPayload, type SyncSettings } from './sync/merge'
import { replicateMissingAttachments, uploadAttachmentBytes, restoreBackupAttachments, type BackupAttachmentRow } from './lib/attachments'
import { describeDecryptFailures, errorMessage, isOutOfKeyPull } from './sync/errors'
import { SyncError } from './sync/agent'
import { ensureStorageReady, stGetString, stSetString } from './sync/idb'
import { SyncQos, pushAlreadySent, type PushMark } from './sync/qos'
import {
  loadSecretDeletes,
  loadSecretRegistry,
  onSecretRegistryChange,
  replaceSecretRegistry,
  secretRegistrySnapshot,
  type SecretDeletes,
  type SecretRecord,
} from './lib/secrets-registry'
import { revokeAttachedSecrets } from './lib/secrets-revoke'
import type { PromptMetadata, ThreadStatus } from './lib/models'
import { applyFullOrder,
  applyOrder,
  loadView,
  moveItem,
  moveWithinSubset,
  pruneView,
  saveView,
  viewKeyItem,
  type ViewState,
} from './sync/view-state'
import { ViewStateProvider, type ViewStateApi } from './ui/view-state'
import { ChainProvider } from './ui/chain-context'
import Layout from './components/Layout'
import BurgerMenu from './components/BurgerMenu'
import ThreadView from './components/ThreadView'
import HomeBoard from './components/HomeBoard'
import ProjectsBoard from './components/ProjectsBoard'
import ProjectDetail from './components/ProjectDetail'
import SettingsPage from './components/Settings'
import EmptyState from './components/EmptyState'
import Onboarding from './components/Onboarding'
import CommandPalette from './components/CommandPalette'
import VariablesManager from './components/VariablesManager'
import TrashPage from './components/TrashPage'
import SecretsPage from './components/SecretsPage'
import NoticeHost from './components/NoticeHost'
import { parseSort, toSortParam, type SortState } from './ui/sort'

// Production runs same-origin (Cloudflare Pages Functions at /sync).
// Local dev can point at `wrangler pages dev` via VITE_SYNC_URL.
// Exported from src/sync/identity.ts since rollout step 3 — the background-sync
// plumbing needs the same base, and duplicating the env read invites drift.
import { SYNC_BASE } from './sync/identity'
import { clearWakeNotice, revalidateWakeTarget, unsubscribeBackground } from './sync/bg-sync'

const DELETED_KEY = 'gistory_deleted'

/**
 * Turn a sync failure into something the user can act on.
 *
 * The server's own strings are accurate but written for a log. The write-auth
 * failures are the ones a user can genuinely fix: a device whose stored secret
 * no longer matches the chain must pair again with a current code.
 */

function initialRoute() {
  if (typeof window === 'undefined') return parseRoute('')
  if (window.location.hash.startsWith('#/')) return parseRoute(window.location.hash)
  if (/^\/secrets\/?$/.test(window.location.pathname)) {
    const params: Record<string, string> = {}
    new URLSearchParams(window.location.search).forEach((value, key) => { params[key] = value })
    return { path: '/secrets', params }
  }
  return parseRoute(window.location.hash)
}

function loadDeleted(): DeletedRegistry {
  // Prerender guard (prestruct runs AppLayout in Node): with no storage
  // stGetString yields null and the parse degrades to an empty registry.
  try {
    return normalizeDeleted(JSON.parse(stGetString(DELETED_KEY) || 'null'))
  } catch {
    return emptyDeleted()
  }
}

function saveDeleted(registry: DeletedRegistry) {
  try {
    stSetString(DELETED_KEY, JSON.stringify(registry))
  } catch {
    /* storage full / unavailable — sync still works in-memory */
  }
}

/**
 * The app shell. Under the prestruct prerender, AppLayout mounts this for the
 * hash-routed surfaces; the browser entry wraps it in BrowserRouter via
 * AppLayout (src/AppLayout.tsx) so path routes (/, /terms, /privacy) and the
 * app share one page. Keep BrowserRouter OUT of this file: prerendering loads
 * this module in Node, and a router bound to window.location there makes every
 * route prerender as '/' silently.
 */
function AppRoot() {  // NOTE: This component is ALSO mounted by AppLayout under react-router's
  // BrowserRouter (see src/AppLayout.tsx). The prestruct prerender renders
  // AppLayout with StaticRouter in Node; nothing in AppLayout's import graph
  // may import BrowserRouter. Keep that split intact.

  // Hydrate synchronously on the first render. Persisting from an effect that
  // fires after an empty first render is not safe: with StrictMode's
  // double-mount the "write the initial empty state" pass can land after
  // hydration and erase stored data. There is no empty first render here.
  const [bootstrap] = useState(() => loadData())
  const [threads, setThreads] = useState<Thread[]>(bootstrap.threads)
  const [messages, setMessages] = useState<MessagesByThread>(bootstrap.messages)
  const [projects, setProjects] = useState<Project[]>(bootstrap.projects)
  const [route, setRoute] = useState(initialRoute)
  // The route and the board selection are two sources for the same fact, so the
  // initial value is derived here and later route changes update it from the
  // router callback — never from an effect that would render twice per nav.
  const [currentThreadId, setCurrentThreadId] = useState(
    () => route.params.threadId || bootstrap.threads[0]?.id || '',
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [darkMode, setDarkMode] = useState(() => 
    typeof localStorage !== 'undefined' && localStorage.getItem('gistory_dark') === 'true'
  )
  const [sort, setSort] = useState<SortState>(() => 
    parseSort(typeof localStorage !== 'undefined' ? localStorage.getItem('gistory_sort') : null)
  )
  const [showBurger, setShowBurger] = useState(false)
  
  // Sync state
  // Sync identity rides the IndexedDB layer now (see src/sync/idb.ts): every
  // key below is one a future service worker must be able to read on its own.
  // In test/prerender environments the layer falls back to localStorage, so
  // these reads behave exactly as before the swap.
  // A sync config without a write secret is not a usable device anymore.
  // Treat it as absent at read time so the first render is already clean and
  // the restore effect never has to synchronously reset state.
  const hasStoredSecret = () => stGetString('gistory_write_secret') != null
  const [syncEnabled, setSyncEnabled] = useState(
    () => stGetString('gistory_sync_key') != null && hasStoredSecret(),
  )
  const [syncKey, setSyncKey] = useState<string | null>(() =>
    hasStoredSecret() ? stGetString('gistory_sync_key') : null,
  )
  const [chainId, setChainId] = useState<string | null>(() =>
    hasStoredSecret() ? stGetString('gistory_chain_id') : null,
  )
  const [devices, setDevices] = useState<RemoteDevice[]>([])
  const [lastSync, setLastSync] = useState<number | null>(null)
  const [syncStatus, setSyncStatus] = useState<'idle' | 'syncing' | 'error'>('idle')
  const [syncError, setSyncError] = useState<string | null>(null)
  const [syncReady, setSyncReady] = useState(false)
  const [deleted, setDeleted] = useState<DeletedRegistry>(loadDeleted)
  // Synced arrangement: manual drag order + collapsed flags. Part of the sync
  // payload, so it is saved, pushed, and merged like the rest of the data.
  const [view, setView] = useState<ViewState>(loadView)
  // Synced preferences (currently the stamp time zone). A singleton that rides
  // the payload and merges LWW, so changing it on one device updates all eight.
  const [settings, setSettings] = useState<SyncSettings>(loadSettings)
  // Saved {{variables}} (global + per-thread pools). Rides the sync payload
  // and merges per key by LWW, so a variable edit on one device can never
  // clobber a different variable edited concurrently on another.
  const [variables, setVariables] = useState<Variables>(loadVariables)
  // Creator-side one-time-secret registry. Local-first like the rest of the
  // app, but carried in the sync payload so every chain device can manage the
  // same shares (keys stay encrypted under the chain key).
  const [secrets, setSecrets] = useState<SecretRecord[]>(loadSecretRegistry)
  const [secretDeletes, setSecretDeletes] = useState<SecretDeletes>(loadSecretDeletes)
  const [deviceName, setDeviceName] = useState(() => stGetString('gistory_device_name') || '')
  // The agent owns the id, but render must not read a ref. Mirror it into state
  // whenever an agent is built (and clear it when sync is disabled).
  const [myDeviceId, setMyDeviceId] = useState<string | null>(null)
  // Cmd+K palette + the one-time first-run tour. Both are pure UI overlays;
  // the tour flag lives in localStorage so it shows exactly once per browser.
  const [showPalette, setShowPalette] = useState(false)
  /** Variables manager (burger menu + thread page entry). */
  const [showVariables, setShowVariables] = useState(false)
  const [showOnboarding, setShowOnboarding] = useState(
    () => typeof localStorage !== 'undefined' && !localStorage.getItem('gistory_onboarded'),
  )

  // Refs mirror state so async sync code always reads the freshest snapshot.
  const syncAgentRef = React.useRef<SyncAgent | null>(null)
  const threadsRef = React.useRef<Thread[]>(bootstrap.threads)
  const messagesRef = React.useRef<MessagesByThread>(bootstrap.messages)
  const projectsRef = React.useRef<Project[]>(bootstrap.projects)
  const deletedRef = React.useRef<DeletedRegistry>(deleted)
  const viewRef = React.useRef<ViewState>(view)
  const syncBusyRef = React.useRef(false)
  // Bumped whenever the chain is enabled or disabled. An in-flight pull from
  // the previous chain checks this before it merges or pushes, so disabling
  // sync cannot be followed by a late write to the chain just left.
  const syncEpochRef = React.useRef(0)
  // The push scheduler lives in a ref, not state: it owns a timer that must
  // survive re-renders, and a value in state would be rebuilt every render.
  const qosRef = React.useRef<SyncQos | null>(null)

  useEffect(() => { threadsRef.current = threads }, [threads])
  useEffect(() => { messagesRef.current = messages }, [messages])
  useEffect(() => { projectsRef.current = projects }, [projects])
  useEffect(() => { deletedRef.current = deleted }, [deleted])
  useEffect(() => { saveDeleted(deleted) }, [deleted])
  useEffect(() => { viewRef.current = view }, [view])
  useEffect(() => { saveView(view) }, [view])
  const devicesRef = React.useRef<RemoteDevice[]>(devices)
  useEffect(() => { devicesRef.current = devices }, [devices])
  const settingsRef = React.useRef<SyncSettings>(settings)
  useEffect(() => { settingsRef.current = settings }, [settings])
  useEffect(() => { saveSettings(settings) }, [settings])
  const variablesRef = React.useRef<Variables>(variables)
  const secretsRef = React.useRef<SecretRecord[]>(secrets)
  const secretDeletesRef = React.useRef<SecretDeletes>(secretDeletes)
  useEffect(() => { variablesRef.current = variables }, [variables])
  useEffect(() => { saveVariables(variables) }, [variables])
  useEffect(() => { secretsRef.current = secrets }, [secrets])
  useEffect(() => { secretDeletesRef.current = secretDeletes }, [secretDeletes])
  // The standalone /secrets desk writes the same local registry. A storage
  // event (other tab) or its local custom event re-seeds this state so the
  // next scheduled push carries the new share without waiting for a reload.
  useEffect(() => onSecretRegistryChange(() => {
    const next = secretRegistrySnapshot()
    secretsRef.current = next.records
    secretDeletesRef.current = next.deleted
    setSecrets(next.records)
    setSecretDeletes(next.deleted)
  }), [])

  // --- Sync helpers ---------------------------------------------------------

  const snapshot = useCallback((): SyncData => ({
    threads: threadsRef.current,
    messages: messagesRef.current,
    projects: projectsRef.current,
    deleted: deletedRef.current,
    view: viewRef.current,
    settings: settingsRef.current,
    variables: variablesRef.current,
    secrets: secretsRef.current,
    secretDeletes: secretDeletesRef.current,
  }), [])

  const applyMerged = useCallback((data: SyncData) => {
    // A thread deleted on another device leaves its arrangement entry behind
    // here, so drop entries for items that no longer survive the merge —
    // otherwise the synced view map grows forever. `section:*` keys are kept.
    const alive = new Set<string>([
      ...data.threads.map(t => t.id),
      ...data.projects.map(p => p.id),
      ...Object.values(data.messages).flat().map(m => m.id),
    ])
    const pruned = pruneView(data.view, alive)
    // Same growth pattern for drafts: a thread deleted remotely leaves its
    // device-local composer draft behind, because sweeps on THIS device only
    // fire on a local delete. Sweep against the merged (post-tombstone) list.
    sweepDrafts(data.threads)
    // And for attachment bytes: a remote delete of a message/thread that
    // carried images orphans the device-local pixels here too — same sweep
    // moment, same keep-set logic (sweepAttachmentBytes derives it itself).
    void sweepAttachmentBytes(data.messages)
    threadsRef.current = data.threads
    messagesRef.current = data.messages
    projectsRef.current = data.projects
    deletedRef.current = data.deleted
    viewRef.current = pruned
    // Settings merge LWW like items: another device's newer preference applies
    // here verbatim, our newer one is already in data.settings after the merge.
    settingsRef.current = data.settings ?? settingsRef.current
    // Variables merge per key inside the merge function, so what arrives is
    // the post-merge map, never a wholesale replacement of our newer saves.
    // A thread deleted on ANOTHER device leaves its variable pool behind
    // here, the same story as dead view-state entries: tombstone any pool
    // whose scope thread is no longer alive.
    const aliveScopes = new Set(data.threads.map(t => t.id))
    // Run on the MERGED map (data.variables), with our map as fallback when a
    // payload predates variables entirely.
    data.variables = variablesRef.current = tombstoneDeadScopes(
      data.variables ?? variablesRef.current, aliveScopes,
    )
    const registry = replaceSecretRegistry({
      records: data.secrets ?? secretsRef.current,
      deleted: data.secretDeletes ?? secretDeletesRef.current,
    })
    secretsRef.current = registry.records
    secretDeletesRef.current = registry.deleted
    setSecrets(registry.records)
    setSecretDeletes(registry.deleted)
    setThreads(data.threads)
    setMessages(data.messages)
    setProjects(data.projects)
    setDeleted(data.deleted)
    setVariables(variablesRef.current)
    setView(pruned)
    setSettings(settingsRef.current)
  }, [])

  // The content fingerprint of the state this page last pushed successfully,
  // together with the chain it landed on. Session-scoped on purpose (never
  // persisted): a reloaded page pushes its full state once — the old behavior,
  // and what re-seeds a chain after a restore — while an echo loop, which fires
  // WITHIN a session, is what gets stopped by the skip below. The chain id is
  // part of the mark so disabling sync and creating a new chain in the same
  // session still seeds that chain.
  const lastPushedRef = useRef<PushMark | null>(null)
  // The last failed push, if any. Kept separate from the pull error because a
  // periodic sync that pulls cleanly must not erase a write-auth failure with
  // `setSyncError(null)` after the push path already surfaced it.
  const pushErrorRef = useRef<unknown>(null)
  // The pull-side error currently displayed. A successful push must not clear
  // it (the push has nothing to say about blobs this device cannot decrypt).
  const pullErrorRef = useRef<string | null>(null)
  // Set when a pull could not decrypt ANY peer's blob. Writing from this
  // device would append a snapshot the rest of the chain cannot read and pin
  // their watermarks behind it, so pushes pause until it rejoins correctly.
  const outOfKeyRef = useRef(false)

  /**
   * Push the current snapshot. Throws on failure so the QoS scheduler can
   * decide whether to retry; callers that want a quiet failure use
   * `pushSnapshotQuiet`. No-ops (without erroring, so the scheduler sees a
   * success and clears itself) when the content is byte-identical to the last
   * successful push of this session — a no-change merge save re-delivers it
   * and the server 500-shaped no-ops forever; this keeps the loop from ever
   * leaving the page.
   */
  const pushSnapshot = useCallback(
    async (agent: SyncAgent) => {
      // A queued push belongs to the agent that queued it. After disable (or a
      // re-enable with a new agent) the old push must not append to the chain
      // this device just left.
      if (syncAgentRef.current !== agent) return
      if (outOfKeyRef.current) {
        const err = new Error(
          "This device cannot read the chain's changes. Sync is paused on this device so it cannot write a copy the other devices cannot decrypt. Fix the key mismatch above, or turn sync off here and re-join with the chain passphrase.",
        )
        pushErrorRef.current = err
        setSyncError(errorMessage(err))
        setSyncStatus('error')
        return
      }
      const data = snapshot()
      const fp = syncFingerprint(data)
      const chain = agent.getChainId()
      if (pushAlreadySent(lastPushedRef.current, chain, fp)) {
        pushErrorRef.current = null
        if (!pullErrorRef.current) setSyncError(null)
        setSyncStatus('idle')
        return
      }
      await agent.push(data)
      lastPushedRef.current = { chainId: chain, fingerprint: fp }
      pushErrorRef.current = null
      setLastSync(Date.now())
      if (!pullErrorRef.current) setSyncError(null)
      setSyncStatus('idle')
    },
    [snapshot],
  )

  const pushSnapshotQuiet = useCallback(
    async (agent: SyncAgent) => {
      try {
        await pushSnapshot(agent)
        // A stale run must not clear the new chain's backoff or surface its
        // error on the chain this device is on now.
        if (syncAgentRef.current !== agent) return
        // The push succeeded, so the server is reachable again: drop any
        // backoff we accumulated from earlier failures.
        qosRef.current?.reset()
      } catch (err) {
        if (syncAgentRef.current !== agent) return
        // Hand the server's `Retry-After` to the scheduler so its next retry
        // waits exactly as long as the server asked, instead of guessing.
        if (err instanceof SyncError) qosRef.current?.setRetryAfter(err.retryAfterMs)
        pushErrorRef.current = err
        setSyncError(errorMessage(err))
        setSyncStatus('error')
        throw err
      }
    },
    [pushSnapshot],
  )

  /**
   * Get the push scheduler, creating it on first use.
   *
   * Deliberately lazy rather than built during render. Creating it in the render
   * body made it a race: `handleEnableSync` calls `setSyncEnabled(true)` and then
   * `syncNow()` in the same task, so whether the scheduler existed by the time
   * `syncNow` reached it depended on whether React had re-rendered in between.
   * When it lost, `flush()` was a no-op and the *first* push after enabling sync
   * was silently dropped — the one carrying the user's existing library to a
   * brand new chain.
   *
   * Creating it on demand also keeps it out of render, which StrictMode
   * double-invokes and where an object allocated in the render body is easy to
   * leak.
   */
  const ensureQos = useCallback((): SyncQos => {
    if (!qosRef.current) {
      qosRef.current = new SyncQos({
        onPush: async () => {
          const agent = syncAgentRef.current
          if (!agent) return
          await pushSnapshotQuiet(agent)
        },
      })
    }
    return qosRef.current
  }, [pushSnapshotQuiet])

  // Pull remote changes, merge them, then push the merged snapshot.
  const syncNow = useCallback(async (opts: { push?: boolean } = {}) => {
    const agent = syncAgentRef.current
    if (!agent || syncBusyRef.current) return
    const epoch = syncEpochRef.current
    const stale = () => epoch !== syncEpochRef.current || syncAgentRef.current !== agent
    syncBusyRef.current = true
    setSyncStatus('syncing')
    try {
      const myDeviceId = agent.getDeviceId()
      const { blobs, failures, decryptFailuresByDevice, decryptOkByDevice } = await agent.pull()
      if (stale()) return
      outOfKeyRef.current = isOutOfKeyPull(failures, decryptOkByDevice, myDeviceId)

      if (blobs.length > 0) {
        let data = snapshot()
        for (const blob of blobs) {
          data = mergePayload(data, blob as SyncPayload, myDeviceId)
        }
        applyMerged(data)
        // Attachment replication: kick off a fetch pass for any referenced
        // attachment whose bytes this device lacks. Never
        // awaited (a replication pass must not stall the merge or the push
        // behind it); the honest-missing render fallback already covers a
        // pass that fails, and the next merge retries them.
        void replicateMissingAttachments(data.messages, agent)
          .then(stats => { if (stats.failed.length) console.warn('[attachments] replication pass had failures:', stats.failed) })
          .catch(err => console.warn('[attachments] replication pass failed:', err))
      }

      if (opts.push !== false && !stale()) {
        // Route the push through the scheduler rather than calling the agent
        // directly: this path can fire while a debounced push is in flight
        // (the periodic refresh, or a manual sync right after an edit), and two
        // concurrent pushes would ship two nearly identical snapshots.
        // `flush()` pushes the merged state immediately, ignoring the debounce.
        //
        // `ensureQos()` rather than `qosRef.current?.` — see its comment. An
        // optional chain here would silently skip the push whenever the
        // scheduler did not exist yet, which is exactly the first sync.
        ensureQos().flush()
      }

      const status = await agent.status()
      if (stale()) return
      // Prefer the list this very call returned; fall back to the last one we
      // saw (via a ref, so syncNow's identity and the polling interval that
      // depends on it stay stable). The name mapping is what turns a bare
      // failure count into "reload THAT device".
      const deviceList = status ? status.devices || [] : devicesRef.current
      if (status) setDevices(deviceList)

      setLastSync(Date.now())
      // An undecryptable blob no longer reads as a vague "wrong passphrase or
      // tampering": the pull attributes failures per sender, so the message can
      // name WHICH device writes an unreadable key — or say that THIS device is
      // the one out of key with the chain — and give the fix.
      const pullMessage = failures > 0
        ? describeDecryptFailures({
            failBy: decryptFailuresByDevice,
            okBy: decryptOkByDevice,
            myDeviceId,
            devices: deviceList,
            failures,
          })
        : null
      pullErrorRef.current = pullMessage
      if (pullMessage) {
        setSyncError(pullMessage)
        setSyncStatus('error')
      } else if (pushErrorRef.current) {
        // The pull succeeded, but the push path (scheduled or flushed during
        // this call) failed. Do not clear its message with the clean-pull
        // branch: a write-auth or payload-too-large error would vanish.
        setSyncError(errorMessage(pushErrorRef.current))
        setSyncStatus('error')
      } else {
        setSyncError(null)
        setSyncStatus('idle')
      }
    } catch (err) {
      if (stale()) return
      const message = errorMessage(err)
      pullErrorRef.current = message
      setSyncError(message)
      setSyncStatus('error')
    } finally {
      // Only the current epoch owns the busy flag: a stale run settling late
      // must not clear the flag for the chain that replaced it.
      if (epoch === syncEpochRef.current) syncBusyRef.current = false
    }
  }, [snapshot, applyMerged, ensureQos])

  const ensureAgent = useCallback(
    async (
      passphrase: string,
      chain: string,
      writeSecret: string,
    ): Promise<SyncAgent> => {
      const agent = new SyncAgent({
        baseUrl: SYNC_BASE,
        passphrase,
        deviceName: suggestDeviceName(),
        chainId: chain,
        writeSecret,
      })
      await agent.init()
      await agent.handshake()
      syncAgentRef.current = agent
      setDeviceName(agent.getDeviceName())
      setMyDeviceId(agent.getDeviceId())
      return agent
    },
    [],
  )

  const handleEnableSync = async (passphrase: string) => {
    syncEpochRef.current += 1
    syncBusyRef.current = false
    outOfKeyRef.current = false
    const chain = newChainId()
    stSetString('gistory_sync_key', passphrase)
    stSetString('gistory_chain_id', chain)
    // This device creates the chain, so it also mints the write secret that lets
    // it (and every device it later pairs) write to it.
    const writeSecret = newWriteSecret()
    stSetString('gistory_write_secret', writeSecret)
    setSyncKey(passphrase)
    setChainId(chain)

    await ensureAgent(passphrase, chain, writeSecret)
    setSyncEnabled(true)
    setSyncReady(true)
    // Seeds the chain with this device's local data and registers the device.
    await syncNow()
  }

  const handleJoinSync = async (passphrase: string, token: string) => {
    syncEpochRef.current += 1
    syncBusyRef.current = false
    outOfKeyRef.current = false
    const parsed = chainIdFromToken(token)
    if (!parsed) throw new Error('That pairing code is not valid')
    const chain = parsed.chainId

    stSetString('gistory_sync_key', passphrase)
    stSetString('gistory_chain_id', chain)
    stSetString('gistory_write_secret', parsed.writeSecret)
    setSyncKey(passphrase)
    setChainId(chain)

    await ensureAgent(passphrase, chain, parsed.writeSecret)
    setSyncEnabled(true)
    setSyncReady(true)
    // Pulls the chain's data first, merges, then pushes our local additions.
    await syncNow()
  }

  const handleDisableSync = async () => {
    // Cancel this chain's in-flight pull/push before the keys disappear. The
    // epoch check stops a late pull from merging or writing; stopping the
    // scheduler now (rather than waiting for the state effect) closes the
    // window where a debounced push could still fire.
    syncEpochRef.current += 1
    syncBusyRef.current = false
    qosRef.current?.stop()
    qosRef.current = null
    // The wake target belongs to the chain this device is leaving. Remove it
    // before the keys are cleared: `unsubscribeBackground` reads the write
    // secret synchronously, and a leftover target would keep waking a device
    // with no passphrase (Chrome then substitutes its generic notice).
    const leavingChain = chainId || stGetString('gistory_chain_id')
    const leavingDevice = myDeviceId || stGetString('gistory_device_id')
    if (leavingChain && leavingDevice) {
      void unsubscribeBackground(leavingChain, leavingDevice)
    }
    syncAgentRef.current = null
    setMyDeviceId(null)
    stSetString('gistory_sync_key', null)
    stSetString('gistory_chain_id', null)
    stSetString('gistory_write_secret', null)
    setSyncKey(null)
    setChainId(null)
    setSyncEnabled(false)
    setSyncReady(false)
    setDevices([])
    setLastSync(null)
    setSyncStatus('idle')
    setSyncError(null)
    pushErrorRef.current = null
    pullErrorRef.current = null
    outOfKeyRef.current = false
  }

  // Rename this device and let the chain learn it. The name is persisted
  // locally first so it survives even when the rename push can't go through.
  const handleRenameDevice = useCallback(async (name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    const agent = syncAgentRef.current
    setDeviceName(trimmed)
    if (!agent) return
    agent.setDeviceName(trimmed)
    try {
      await agent.handshake()
      await pushSnapshot(agent)
    } catch {
      /* Offline: the new name is stored locally and syncs on the next push. */
    }
  }, [pushSnapshot])

  const handleGenerateToken = async (): Promise<string> => {
    const chain = chainId || stGetString('gistory_chain_id')
    if (!chain) throw new Error('Enable sync first to pair a device')
    const secret = stGetString('gistory_write_secret')
    if (!secret) {
      throw new Error('This device cannot mint a pairing code. Turn sync off and on again to create a fresh chain.')
    }
    return pairingTokenFromChain(chain, secret)
  }

  // One-time storage hygiene on boot: a thread deleted while this tab was
  // closed past our last merge — or on a device we ran months ago — leaves its
  // `gistory_draft_<id>` scratch row behind, and nothing else can reach it
  // (drafts never sync). The post-merge sweep in applyMerged keeps it bounded
  // between reloads; this one bounds the rest.
  useEffect(() => {
    sweepDrafts(threadsRef.current)
    // Attachment bytes need the whole live message set as their keep-set; at
    // boot the merge sweep may not have run yet, so read what is stored.
    // (A malformed stored row is the loaded state's problem, never a crash.)
    try {
      const stored = stGetString('gistory_messages')
      const parsed: MessagesByThread | null = stored ? JSON.parse(stored) : null
      if (parsed && Object.keys(parsed).length) void sweepAttachmentBytes(parsed)
    } catch {
      /* boot sweep is best-effort; the post-merge sweep runs regardless */
    }
  }, [])

  // Restore the agent on load when sync was previously enabled.
  useEffect(() => {
    // A visible app tab satisfies Chrome's userVisibleOnly requirement, so the
    // worker's quiet background notice is no longer needed.
    void clearWakeNotice()
    const key = stGetString('gistory_sync_key')
    const chain = stGetString('gistory_chain_id')
    const writeSecret = stGetString('gistory_write_secret')
    if (!key || !chain) return
    if (!writeSecret) {
      // A pre-write-auth pairing left no secret. Tokens no longer carry a
      // read-only form, so the only safe restore is to require a re-pair.
      stSetString('gistory_sync_key', null)
      stSetString('gistory_chain_id', null)
      return
    }

    let cancelled = false
    ;(async () => {
      try {
        await ensureAgent(key, chain, writeSecret)
        if (cancelled) {
          syncAgentRef.current = null
          setMyDeviceId(null)
          return
        }
        setSyncReady(true)
        // Step 5: re-post this device's wake target (idempotent upsert) so a
        // relay maintenance sweep cannot silently strand a subscribed phone.
        // Fire-and-forget — it throws nothing, and the first sync must not
        // wait on a push-service round trip.
        void revalidateWakeTarget(chain)
        await syncNow()
      } catch (err) {
        if (!cancelled) {
          setSyncError(errorMessage(err))
          setSyncStatus('error')
        }
      }
    })()
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // One scheduler for the app's lifetime, created on demand by `ensureQos`
  // and stopped when sync is turned off, so a disabled chain stops generating
  // traffic entirely.

  // Debounced + coalesced push whenever local data changes.
  //
  // `schedule()` restarts the debounce on every change and collapses a burst
  // into one push; if a change lands while a push is in flight it remembers
  // only that a push is still owed, and pushes the newest state once that one
  // settles. On failure it retries with backoff rather than dropping the
  // change, which is the invariant that matters most here.
  useEffect(() => {
    if (!syncEnabled || !syncReady) return
    ensureQos().schedule()
  }, [threads, messages, projects, deleted, view, settings, variables, secrets, secretDeletes, syncEnabled, syncReady, ensureQos])

  // Stop the scheduler when sync is disabled so no timer outlives the setting.
  useEffect(() => {
    if (syncEnabled) return
    qosRef.current?.stop()
    qosRef.current = null
  }, [syncEnabled])

  // Periodic + focus-driven pull so other devices' edits show up.
  useEffect(() => {
    if (!syncEnabled || !syncReady) return
    const interval = window.setInterval(() => { void syncNow({ push: false }) }, 60000)
    const onWake = () => {
      if (document.visibilityState !== 'visible') return
      void clearWakeNotice()
      void syncNow({ push: false })
    }
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('online', onWake)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onWake)
      window.removeEventListener('online', onWake)
    }
  }, [syncEnabled, syncReady, syncNow])

  // Background-sync glue (rollout step 4 of labs/prd-sync.md): while this
  // device's tabs were CLOSED, the service worker may have pulled and merged
  // into the shared IndexedDB stores. The SW's BroadcastChannel ping is what
  // tells an open page to re-render NOW instead of waiting for the next 60s
  // tick. The channel carries no data from any chain — a count only.
  useEffect(() => {
    if (!syncEnabled || !syncReady) return
    if (typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel('gistory-sync')
    const onSync = () => { void syncNow({ push: false }) }
    channel.addEventListener('message', onSync)
    return () => {
      channel.removeEventListener('message', onSync)
      channel.close()
    }
  }, [syncEnabled, syncReady, syncNow])

  // Merge an imported export file into live state. The persistence effects
  // below write it out, so no page reload is needed to see the result.
  // When the backup carried image bytes (the opt-in export), restore them
  // through the device-local byte store first so the merged messages find
  // their pixels - capped and skipped rows, never trusted raw.
  const handleImportData = useCallback((data: Parameters<typeof importData>[0]) => {
    const merged = importData(data, deletedRef.current)
    const backupRows = (data as { attachments?: Record<string, unknown> }).attachments
    if (backupRows && typeof backupRows === 'object') {
      void restoreBackupAttachments(backupRows as Record<string, BackupAttachmentRow>)
        .then(n => { if (n) console.log(`[attachments] restored ${n} image row(s) from the backup`) })
        .catch(err => console.warn('[attachments] backup image restore failed:', err))
    }
    threadsRef.current = merged.threads
    messagesRef.current = merged.messages
    projectsRef.current = merged.projects
    viewRef.current = merged.view
    settingsRef.current = merged.settings
    variablesRef.current = merged.variables
    setThreads(merged.threads)
    setMessages(merged.messages)
    setProjects(merged.projects)
    setView(merged.view)
    setSettings(merged.settings)
    setVariables(merged.variables)
  }, [])

  /** Set the syncable stamp time zone. Bumping updatedAt is what makes the
   *  preference propagate: after a merge, the settings object with the newest
   *  clock wins on every device, same as any item. */
  const setTimeZone = useCallback((tz: string) => {
    setSettings(prev => ({ ...prev, timeZone: tz || undefined, updatedAt: Date.now() }))
  }, [])

  // --- Saved {{variables}} ---------------------------------------------------

  /** Save one variable into its pool (global or a thread id). Resurrects a
   *  deleted entry — a newer save beats the older tombstone, same as items. */
  const saveVariable = useCallback((scope: string, name: string, value: string) => {
    const key = varKey(scope, name)
    const entry = { name: name.trim(), value, updatedAt: Date.now() }
    setVariables(prev => {
      const next: Variables = { ...prev, [key]: entry }
      variablesRef.current = next
      return next
    })
  }, [])

  /** Delete a variable by key: tombstone inside the entry so the deletion
   *  syncs (an absent key carries no freshness information to merge on) and a
   *  newer edit on another device still resurrects it. */
  const deleteVariable = useCallback((key: string) => {
    setVariables(prev => {
      const existing = prev[key]
      if (!existing || existing.deletedAt != null) return prev
      const next: Variables = {
        ...prev,
        [key]: { ...existing, deletedAt: Date.now(), updatedAt: Date.now() },
      }
      variablesRef.current = next
      return next
    })
  }, [])

  // --- Arrangement (drag order + collapse) ----------------------------------

  const isCollapsed = useCallback((key: string) => !!viewRef.current[key]?.collapsed, [])

  const toggleCollapse = useCallback((key: string) => {
    setView(prev => {
      const next: ViewState = {
        ...prev,
        [key]: { ...prev[key], collapsed: !prev[key]?.collapsed, updatedAt: Date.now() },
      }
      viewRef.current = next
      return next
    })
  }, [])

  /**
   * `ids` is the order the user currently sees. The moved item takes the rank
   * between its new neighbours, so a drag normally rewrites exactly one entry
   * instead of renumbering the whole list — which keeps two devices reordering
   * different rows from overwriting each other.
   *
   * When a search filter is active the visible ids are only a subset, so the
   * move is spliced into the unfiltered order and the whole list is renumbered;
   * ranking the subset alone would collide with the hidden rows.
   */
  const reorder = useCallback((ids: string[], from: number, to: number, allIds?: string[]) => {
    if (from === to || from < 0 || to < 0 || to >= ids.length) return
    setView(prev => {
      const now = Date.now()
      const filtered = !!allIds && allIds.length !== ids.length
      const ordered = filtered
        ? moveWithinSubset(allIds as string[], ids, from, to)
        : moveItem(ids, from, to)
      const next = filtered
        ? applyFullOrder(prev, ordered, now)
        : applyOrder(prev, ordered, to, now)
      viewRef.current = next
      return next
    })
  }, [])

  /** Drop arrangement for items that no longer exist. */
  const forgetView = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    setView(prev => {
      const next: ViewState = { ...prev }
      let changed = false
      // Match the bare id *and* any namespaced key for it (`message:<id>`),
      // otherwise deleting a message leaves its collapsed/rank entry behind.
      for (const key of Object.keys(next)) {
        if (ids.includes(viewKeyItem(key) ?? '')) {
          delete next[key]
          changed = true
        }
      }
      if (!changed) return prev
      viewRef.current = next
      return next
    })
  }, [])

  const tombstone = useCallback((kind: keyof DeletedRegistry, ids: string[]) => {
    if (ids.length === 0) return
    const now = Date.now()
    setDeleted(prev => {
      const next: DeletedRegistry = { ...prev, [kind]: { ...prev[kind] } }
      for (const id of ids) next[kind][id] = now
      deletedRef.current = next
      return next
    })
  }, [])

  // Dark mode
  useEffect(() => {
    document.body.classList.toggle('dark', darkMode)
    localStorage.setItem('gistory_dark', String(darkMode))
  }, [darkMode])

  // The tour is for first runs. A browser that already has threads has already
  // onboarded, even if it predates the tour — bake the flag so the condition
  // stays honest, and gate the render on an empty board as well (effects run
  // after first paint, so state alone would flash the modal for them).
  useEffect(() => {
    if (bootstrap.threads.length > 0) localStorage.setItem('gistory_onboarded', '1')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The tour owns the first-run moment. Ctrl+K under it would let the palette
  // navigate away while the modal stays stranded underneath (both overlays
  // share one z-index and the palette sits later in the DOM, so it paints on
  // top).
  const tourOpen = showOnboarding && threads.length === 0

  // Cmd/Ctrl+K toggles the command palette from anywhere (never under the tour).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (!tourOpen) setShowPalette(v => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tourOpen])

  const finishOnboarding = useCallback(() => {
    localStorage.setItem('gistory_onboarded', '1')
    setShowOnboarding(false)
  }, [])

  // Router. The callback is an external event (hashchange), so writing the
  // selection here is not a render-time or effect-time cascade.
  useEffect(() => {
    const stopRouter = initRouter()
    const unsub = onRouteChange(r => {
      setRoute(r)
      if (r.params.threadId) setCurrentThreadId(r.params.threadId)
    })
    return () => {
      unsub()
      stopRouter()
    }
  }, [])

  // Persist. Safe to run unconditionally because state is hydrated from storage
  // before the first render, so this can never write a placeholder empty value.
  useEffect(() => {
    saveThreads(threads)
  }, [threads])
  useEffect(() => {
    saveMessages(messages)
  }, [messages])
  useEffect(() => {
    saveProjects(projects)
  }, [projects])
  useEffect(() => {
    localStorage.setItem('gistory_sort', toSortParam(sort))
  }, [sort])

  // Actions
  const createThread = useCallback((name: string, projectIds: string[] = []) => {
    const thread: Thread = { id: generateId('t'), name, projectIds, createdAt: Date.now() }
    setThreads(prev => [thread, ...prev])
    setMessages(prev => ({ ...prev, [thread.id]: [] }))
    setCurrentThreadId(thread.id)
    // Open the thread you just made. Setting the id alone did nothing visible:
    // the route is what decides between the board and a thread, so on a first
    // run (or from the board) you stayed on the list with an empty new row and
    // had to click into it yourself.
    navigate('/' + thread.id)
  }, [])

  const addThreadToProject = useCallback((threadId: string, projectId: string) => {
    setThreads(prev => prev.map(t => 
      t.id === threadId ? { ...t, projectIds: [...t.projectIds, projectId], updatedAt: Date.now() } : t
    ))
  }, [])

  const removeThreadFromProject = useCallback((threadId: string, projectId: string) => {
    setThreads(prev => prev.map(t => 
      t.id === threadId ? { ...t, projectIds: t.projectIds.filter(id => id !== projectId), updatedAt: Date.now() } : t
    ))
  }, [])

  const renameThread = useCallback((id: string, name: string) => {
    setThreads(prev => prev.map(t => t.id === id ? { ...t, name, updatedAt: Date.now() } : t))
  }, [])

  /**
   * Patch a thread's metadata (tags, status, rating). Metadata is content, so
   * this bumps updatedAt: the merged item with the newest metadata wins,
   * exactly like a rename. Copy counting deliberately does NOT go through
   * here (see bumpThreadUsage — a copy is not an edit).
   */
  const patchThreadMetadata = useCallback((id: string, patch: Partial<PromptMetadata>) => {
    setThreads(prev => prev.map(t =>
      t.id === id ? { ...t, metadata: { ...t.metadata, ...patch }, updatedAt: Date.now() } : t
    ))
  }, [])

  /** Replace a thread's tag list: trimmed, deduped case-insensitively. */
  const setThreadTags = useCallback((id: string, tags: string[]) => {
    const seen = new Set<string>()
    const clean = tags
      .map(t => t.trim())
      .filter(t => {
        if (!t) return false
        const k = t.toLowerCase()
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
    patchThreadMetadata(id, { tags: clean })
  }, [patchThreadMetadata])

  const setThreadStatus = useCallback((id: string, status: ThreadStatus) => {
    patchThreadMetadata(id, { status })
  }, [patchThreadMetadata])

  const setThreadRating = useCallback((id: string, rating: number | undefined) => {
    patchThreadMetadata(id, { rating })
  }, [patchThreadMetadata])

  /**
   * Copying a prompt counts as using it. Deliberately does NOT bump updatedAt:
   * a copy is not an edit, and bumping it would shuffle every "Recently
   * updated" list on every copy, and make two devices that copied the same
   * prompt fight the whole-item LWW merge over a counter that only needs to be
   * approximately right. Losing one device's increment to the merge is fine.
   */
  const bumpThreadUsage = useCallback((id: string) => {
    setThreads(prev => prev.map(t =>
      t.id === id
        ? { ...t, metadata: { ...t.metadata, usageCount: (t.metadata?.usageCount ?? 0) + 1 } }
        : t
    ))
  }, [])

  /**
   * Fork a thread: a full copy (thread + messages) marked as a child via
   * `metadata.parentId`, with `version` bumped. The fork gets fresh ids so it
   * syncs as its own item; its messages drop pins/collapse state — a fork is a
   * copy of the words, not of the arrangement.
   */
  const forkThread = useCallback((id: string) => {
    const source = threadsRef.current.find(t => t.id === id)
    if (!source) return
    const now = Date.now()
    const fork: Thread = {
      id: generateId('t'),
      name: `${source.name} (fork)`,
      projectIds: [...source.projectIds],
      createdAt: now,
      updatedAt: now,
      metadata: {
        ...source.metadata,
        parentId: source.id,
        version: (source.metadata?.version ?? 1) + 1,
      },
    }
    const copied: Message[] = (messagesRef.current[id] || []).map(m => ({
      id: generateId('m'),
      threadId: fork.id,
      content: m.content,
      createdAt: now,
    }))
    setThreads(prev => [fork, ...prev])
    setMessages(prev => ({ ...prev, [fork.id]: copied }))
    setCurrentThreadId(fork.id)
    // Open the fork you just made, like createThread does.
    navigate('/' + fork.id)
  }, [])

  // Toggling a pin bumps updatedAt so the flag wins the last-write-wins merge
  // (the merge replaces whole items and compares updatedAt ?? createdAt).
  // Same shape for threads, messages, and projects — only the collection and
  // the item type differ.
  const togglePinThread = useCallback((id: string) => {
    const now = Date.now()
    setThreads(prev => prev.map(t => {
      if (t.id !== id) return t
      const pinned = !t.pinned
      const next: Thread = { ...t, pinned, updatedAt: now }
      if (pinned) next.pinnedAt = now
      else delete next.pinnedAt
      return next
    }))
  }, [])

  const togglePinMessage = useCallback((msgId: string) => {
    const now = Date.now()
    setMessages(prev => {
      const next: MessagesByThread = {}
      for (const [threadId, list] of Object.entries(prev)) {
        next[threadId] = list.map(m => {
          if (m.id !== msgId) return m
          const pinned = !m.pinned
          const updated: Message = { ...m, pinned, updatedAt: now }
          if (pinned) updated.pinnedAt = now
          else delete updated.pinnedAt
          return updated
        })
      }
      return next
    })
  }, [])

  const togglePinProject = useCallback((id: string) => {
    const now = Date.now()
    setProjects(prev => prev.map(p => {
      if (p.id !== id) return p
      const pinned = !p.pinned
      const next: Project = { ...p, pinned, updatedAt: now }
      if (pinned) next.pinnedAt = now
      else delete next.pinnedAt
      return next
    }))
  }, [])

  /** Clear every pin in one go — threads and projects together. The control's
   *  count is an aggregate ("3 pinned"), so the action must clear the whole
   *  count or the label lies. Each item is bumped with a shared timestamp
   *  exactly like its individual toggle, so the same LWW merge clears the pin
   *  on every device. Pinning stays per-item afterwards. */
  const unpinAll = useCallback(() => {
    const now = Date.now()
    const clear = <T extends { pinned?: boolean; pinnedAt?: number }>(item: T): T => {
      if (!item.pinned) return item
      const next = { ...item, pinned: false, updatedAt: now }
      delete next.pinnedAt
      return next
    }
    setThreads(prev => prev.map(clear))
    setProjects(prev => prev.map(clear))
  }, [])

  const deleteThread = useCallback((id: string) => {
    const messageIds = (messagesRef.current[id] || []).map(m => m.id)
    tombstone('threads', [id])
    tombstone('messages', messageIds)
    forgetView([id, ...messageIds])
    // The thread's saved composer draft is device-local scratch with no other
    // owner — drop it with the thread instead of letting it persist forever.
    sweepDrafts(threadsRef.current.filter(t => t.id !== id))
    // The thread's image bytes are device-local too: everything its messages
    // referenced is orphaned the moment the tombstones land.
    const survivingMessages: MessagesByThread = { ...messagesRef.current, [id]: [] }
    void sweepAttachmentBytes(survivingMessages)
    // Same story for its saved {{variables}} pool: tombstone the entries so
    // the deletion syncs instead of leaving a "Deleted thread" pool forever.
    const aliveAfter = new Set(threadsRef.current.filter(t => t.id !== id).map(t => t.id))
    const nextVars = tombstoneDeadScopes(variablesRef.current, aliveAfter)
    variablesRef.current = nextVars
    setVariables(nextVars)
    setThreads(prev => prev.filter(t => t.id !== id))
    setMessages(prev => {
      const next = { ...prev }
      delete next[id]
      return next
    })
    // The route, not the selection, decides what the page shows. Deleting the
    // open thread used to leave the hash on the dead id while ThreadView
    // rendered the next selection, so a reload or a shared link went nowhere.
    const wasOpen = route.path === `/${id}`
    if (wasOpen || currentThreadId === id) {
      const next = threads.find(t => t.id !== id)
      setCurrentThreadId(next?.id || '')
      if (wasOpen) navigate(next ? `/${next.id}` : '/', {}, { replace: true })
    }
  }, [currentThreadId, threads, tombstone, forgetView, route.path])

  /** New message; attachments are BUILT METADATA (bytes already device-local
   *  via buildAttachment) — the metadata rides the sync payload, never bytes. */
  const addMessage = useCallback((threadId: string, content: string, attachments?: MessageAttachment[]) => {
    const msg: Message = {
      id: generateId('m'),
      threadId,
      content,
      createdAt: Date.now(),
      ...(attachments?.length ? { attachments } : {}),
    }
    setMessages(prev => ({
      ...prev,
      [threadId]: [...(prev[threadId] || []), msg]
    }))
    // Upload-side replication: each attachment's LOCAL bytes ride to the
    // relay once, at save (the metadata just joined the payload and will
    // sync on this device's next push). Fire-and-forget by contract - the
    // merge-side getter already renders its honest "missing" state when a
    // fetch never lands, so a failed upload is a warned gap, not a crash.
    if (attachments?.length && syncAgentRef.current) {
      const agent = syncAgentRef.current
      for (const att of attachments) {
        void uploadAttachmentBytes(agent, att.id)
          .then(ok => { if (!ok) console.warn(`[attachments] no local bytes to upload for ${att.id}`) })
          .catch(err => console.warn(`[attachments] upload failed for ${att.id}:`, err))
      }
    }
  }, [])

  const updateMessage = useCallback((msgId: string, content: string) => {
    setMessages(prev => ({
      ...prev,
      [currentThreadId]: prev[currentThreadId]?.map(m =>
        m.id === msgId ? { ...m, content, updatedAt: Date.now() } : m
      ) || []
    }))
  }, [currentThreadId])

  const deleteMessage = useCallback((msgId: string) => {
    tombstone('messages', [msgId])
    forgetView([msgId])
    setMessages(prev => {
      const next = {
        ...prev,
        [currentThreadId]: (prev[currentThreadId] || []).filter(m => m.id !== msgId),
      }
      messagesRef.current = next
      // The message's images are device-local; drop any whose last reference
      // just went away instead of waiting for the next merge or reload.
      void sweepAttachmentBytes(next)
      return next
    })
  }, [currentThreadId, tombstone, forgetView])

  /** Bulk delete: one tombstone call for all ids, then one filter across the
   *  whole messages map (the ids may belong to the open thread only, but the
   *  sweep is cheap and id-safe by construction). */
  const deleteMessages = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    tombstone('messages', ids)
    forgetView(ids)
    const gone = new Set(ids)
    setMessages(prev => {
      const next: MessagesByThread = {}
      for (const [threadId, msgs] of Object.entries(prev)) {
        next[threadId] = msgs.filter(m => !gone.has(m.id))
      }
      messagesRef.current = next
      void sweepAttachmentBytes(next)
      return next
    })
  }, [tombstone, forgetView])

  /** Bulk pin/unpin. Same per-item invariants as the single toggle: the pin
   *  state is part of the message, so bumping updatedAt is what makes the
   *  newest pin state win the merge on every device. */
  const setMessagesPinned = useCallback((ids: string[], pinned: boolean) => {
    if (ids.length === 0) return
    const now = Date.now()
    const want = new Set(ids)
    setMessages(prev => {
      const next: MessagesByThread = {}
      for (const [threadId, msgs] of Object.entries(prev)) {
        next[threadId] = msgs.map(m => {
          if (!want.has(m.id) || m.pinned === pinned) return m
          const upd: Message = { ...m, pinned, updatedAt: now }
          if (pinned) upd.pinnedAt = now
          else delete upd.pinnedAt
          return upd
        })
      }
      return next
    })
  }, [])

  const createProject = useCallback((name: string) => {
    const project: Project = { id: generateId('p'), name, createdAt: Date.now() }
    setProjects(prev => [...prev, project])
  }, [])

  const renameProject = useCallback((id: string, name: string) => {
    setProjects(prev => prev.map(p => p.id === id ? { ...p, name, updatedAt: Date.now() } : p))
  }, [])

  const deleteProject = useCallback((id: string) => {
    tombstone('projects', [id])
    forgetView([id])
    setProjects(prev => prev.filter(p => p.id !== id))
    setThreads(prev => prev.map(t => ({
      ...t,
      projectIds: t.projectIds.filter(pid => pid !== id),
      updatedAt: t.projectIds.includes(id) ? Date.now() : t.updatedAt
    })))
    // Deleting the project you are looking at must not leave "Project not
    // found" on screen; the grid is the surviving surface.
    if (route.path === `/project/${id}`) navigate('/projects', {}, { replace: true })
  }, [tombstone, forgetView, route.path])

  const openSecrets = useCallback((threadId: string, messageId?: string) => {
    navigate('/secrets', { thread: threadId, message: messageId || '' })
  }, [])

  const currentThread = threads.find(t => t.id === currentThreadId)
  // Archived threads keep their project membership but leave the working
  // boards; they live in the home board's Archived section until restored.
  const getThreadsInProject = (pid: string) =>
    threads.filter(t => t.projectIds.includes(pid) && t.metadata?.status !== 'archived')

  const renderPage = () => {
    const path = route.path
    
    if (path === '/projects') {
      return (
        <ProjectsBoard 
          projects={projects} 
          threads={threads}
          onProjectClick={id => navigate(`/project/${id}`)}
          onCreate={createProject}
          onTogglePin={togglePinProject}
        />
      )
    }
    
    if (path.startsWith('/project/')) {
      return (
        <ProjectDetail
          project={projects.find(p => p.id === route.params.id)}
          threads={getThreadsInProject(route.params.id)}
          messages={messages}
          sort={sort}
          onSortChange={setSort}
          onSelect={id => { setCurrentThreadId(id); navigate('/' + id) }}
          onDeleteProject={deleteProject}
          onRenameProject={renameProject}
          onCreateThread={createThread}
          onTogglePin={togglePinThread}
        />
      )
    }
    
    if (path === '/settings') {
      return (
        <SettingsPage
          syncEnabled={syncEnabled}
          syncKey={syncKey}
          chainId={chainId}
          devices={devices}
          myDeviceId={myDeviceId}
          myDeviceName={deviceName}
          onRenameDevice={handleRenameDevice}
          lastSync={lastSync}
          syncStatus={syncStatus}
          syncError={syncError}
          darkMode={darkMode}
          onToggleDark={() => setDarkMode(d => !d)}
          onEnableSync={handleEnableSync}
          onJoinSync={handleJoinSync}
          onDisableSync={handleDisableSync}
          onGenerateToken={handleGenerateToken}
          onRefresh={() => syncNow()}
          onImportData={handleImportData}
          timeZone={settings.timeZone || ''}
          onSetTimeZone={setTimeZone}
        />
      )
    }
    
    // Home page - threads list + projects
    if (path === '/') {
      return (
        <HomeBoard
          threads={threads}
          projects={projects}
          searchQuery={searchQuery}
          sort={sort}
          onSortChange={setSort}
          onSelectThread={id => { setCurrentThreadId(id); navigate('/' + id) }}
          onProjectClick={id => navigate(`/project/${id}`)}
          onCreateThread={createThread}
          onCreateProject={createProject}
          onRenameThread={renameThread}
          onDeleteThread={deleteThread}
          onRenameProject={renameProject}
          onDeleteProject={deleteProject}
          onTogglePin={togglePinThread}
          onTogglePinProject={togglePinProject}
          onUnpinAll={unpinAll}
          onFork={forkThread}
          onTagClick={tag => setSearchQuery(tag)}
          onSetStatus={setThreadStatus}
          secrets={secrets}
          onRevokeSecrets={revokeAttachedSecrets}
          timeZone={settings.timeZone}
        />
      )
    }
    
    // Recently-deleted log
    if (path === '/trash') {
      return <TrashPage deleted={deleted} onBack={() => navigate('/')} />
    }

    if (path === '/secrets') {
      return <SecretsPage embedded />
    }

    // Thread view page. Keyed off the route, not the selection: an unknown
    // hash must not resurrect the thread that happened to be open before it.
    if (route.params.threadId && currentThread) {
      return (
        <ThreadView
          key={currentThread.id}
          thread={currentThread}
          messages={messages[currentThreadId] || []}
          searchQuery={searchQuery}
          projects={projects}
          sort={sort}
          onSortChange={setSort}
          onAddMessage={(content, attachments) => addMessage(currentThreadId, content, attachments)}
          onUpdateMessage={updateMessage}
          onDeleteMessage={deleteMessage}
          onRenameThread={renameThread}
          onDeleteThread={deleteThread}
          onAddToProject={addThreadToProject}
          onRemoveFromProject={removeThreadFromProject}
          onTogglePin={togglePinThread}
          onTogglePinMessage={togglePinMessage}
          onSetTags={setThreadTags}
          onFork={forkThread}
          onUseThread={bumpThreadUsage}
          onSetStatus={setThreadStatus}
          onSetRating={setThreadRating}
          timeZone={settings.timeZone}
          variables={variables}
          onManageVariables={() => setShowVariables(true)}
          onDeleteMessages={deleteMessages}
          onSetMessagesPinned={setMessagesPinned}
          secrets={secrets}
          onRevokeSecrets={revokeAttachedSecrets}
          onOpenSecrets={openSecrets}
          highlightMessageId={route.params.msg}
        />
      )
    }
    
    // No threads at all - show welcome
    return (
      threads.length === 0 ? (
        <EmptyState onCreate={createThread} />
      ) : (
        <HomeBoard
          threads={threads}
          projects={projects}
          searchQuery={searchQuery}
          sort={sort}
          onSortChange={setSort}
          onSelectThread={setCurrentThreadId}
          onProjectClick={id => navigate(`/project/${id}`)}
          onCreateThread={createThread}
          onCreateProject={createProject}
          onRenameThread={renameThread}
          onDeleteThread={deleteThread}
          onRenameProject={renameProject}
          onDeleteProject={deleteProject}
          onTogglePin={togglePinThread}
          onTogglePinProject={togglePinProject}
          onUnpinAll={unpinAll}
          onFork={forkThread}
          onTagClick={tag => setSearchQuery(tag)}
          onSetStatus={setThreadStatus}
          secrets={secrets}
          onRevokeSecrets={revokeAttachedSecrets}
          timeZone={settings.timeZone}
        />
      )
    )
  }

  const showBurgerBtn = true

  const viewApi = useMemo<ViewStateApi>(
    () => ({ view, isCollapsed, toggleCollapse, reorder }),
    [view, isCollapsed, toggleCollapse, reorder],
  )

  return (
    <ChainProvider inChain={syncEnabled}>
    <ViewStateProvider value={viewApi}>
      <div className="app">
      {showBurger && <BurgerMenu 
        threads={threads} 
        projects={projects} 
        currentThreadId={currentThreadId} 
        sort={sort}
        onSortChange={setSort}
        onSelect={id => { setCurrentThreadId(id); navigate('/' + id); setShowBurger(false) }} 
        onClose={() => setShowBurger(false)} 
        createThread={createThread} 
        createProject={createProject} 
        onSettings={() => { navigate('/settings'); setShowBurger(false) }}
        onTrash={() => { navigate('/trash'); setShowBurger(false) }}
        onVariables={() => { setShowVariables(true); setShowBurger(false) }}
        onSecrets={() => { navigate('/secrets'); setShowBurger(false) }}
        onHome={() => { navigate('/'); setShowBurger(false) }}
        secrets={secrets}
        onRevokeSecrets={revokeAttachedSecrets}
        onRenameThread={renameThread}
        onDeleteThread={deleteThread}
        onAddToProject={addThreadToProject}
        onRemoveFromProject={removeThreadFromProject}
        onRenameProject={renameProject}
        onDeleteProject={deleteProject}
        onTogglePin={togglePinThread}
        onTogglePinProject={togglePinProject}
      />}
      <Layout
        title="Gistory"
        darkMode={darkMode}
        onToggleDark={() => setDarkMode(d => !d)}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onProjectsClick={() => navigate('/projects')}
        // The logo leaves the app for the lander home page — a real path
        // navigation. pushState cannot be used here: the app's hash branch
        // only re-evaluates on hashchange, so a client-side path change
        // would leave the app mounted at "/" with a stale board.
        onHomeClick={() => window.location.assign('/')}
        onMenuClick={showBurgerBtn ? () => setShowBurger(v => !v) : undefined}
        sync={{ enabled: syncEnabled, status: syncStatus, lastSync }}
        onSyncClick={() => navigate('/settings')}
      >
        {renderPage()}
      </Layout>
      <NoticeHost />
      {tourOpen && route.path !== '/secrets' && (
        <Onboarding
          hasThreads={threads.length > 0}
          onCreateFirst={name => { finishOnboarding(); createThread(name) }}
          onOpenSettings={() => { finishOnboarding(); navigate('/settings') }}
          onClose={finishOnboarding}
        />
      )}
      {showPalette && !tourOpen && (
        <CommandPalette
          open
          onClose={() => setShowPalette(false)}
          threads={threads}
          projects={projects}
          onSelectThread={id => { setCurrentThreadId(id); navigate('/' + id) }}
          onOpenProject={id => navigate(`/project/${id}`)}
          onCreateThread={createThread}
          onCreateProject={createProject}
          onOpenProjects={() => navigate('/projects')}
          onOpenSettings={() => navigate('/settings')}
          onOpenTrash={() => navigate('/trash')}
          onOpenSecrets={() => { navigate('/secrets'); setShowPalette(false) }}
        />
      )}
      {showVariables && (
        <VariablesManager
          open
          onClose={() => setShowVariables(false)}
          variables={variables}
          threads={threads}
          // Opened from a thread page pre-targets that thread's pool.
          defaultScope={currentThreadId || undefined}
          onSave={saveVariable}
          onDelete={deleteVariable}
        />
      )}
      </div>
    </ViewStateProvider>
    </ChainProvider>
  )
}

/**
 * Boot gate: hydrate the persistence layer BEFORE the app renders.
 *
 * Every `useState(() => …)` initializer inside `AppRoot` reads storage
 * synchronously, so IndexedDB hydration (which is async by nature) must have
 * finished first. Until then the app renders a quiet splash instead of an
 * empty-looking board — the alternative would race the first render against
 * IndexedDB and show an empty library for a frame on real devices.
 *
 * `ensureStorageReady` is memoized and idempotent, so StrictMode's double
 * invoke, plus the restore-path agent call inside AppRoot, all share one
 * hydration. In environments without IndexedDB (the smoke test, the
 * prerender) it resolves immediately after seeding from localStorage.
 */
export default function App() {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let cancelled = false
    void ensureStorageReady().then(() => {
      if (!cancelled) setReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (!ready) {
    return <div className="boot-hold" aria-busy="true" />
  }

  return <AppRoot />
}
