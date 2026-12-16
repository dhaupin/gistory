// Standalone registry sync for the /secrets desk.
//
// The desk renders outside App, so it cannot borrow App's SyncAgent. It only
// needs the creator registry, and a partial sync payload is safe: mergePayload
// keeps local threads/messages when a remote payload omits them. Pushes are
// de-duplicated by the registry fingerprint so a pull that changed nothing
// never starts an echo loop.

import { SYNC_BASE } from '../sync/identity'
import { ensureStorageReady, stGetString } from '../sync/idb'
import { SyncAgent, suggestDeviceName } from '../sync/agent'
import {
  emptySecretRegistry,
  mergeSecretRegistrySnapshot,
  onSecretRegistryChange,
  replaceSecretRegistry,
  secretRegistryFingerprint,
  secretRegistrySnapshot,
  type SecretDeletes,
  type SecretRecord,
  type SecretRegistrySnapshot,
} from './secrets-registry'

export type SecretsRegistrySyncStatus = 'off' | 'read-only' | 'syncing' | 'synced' | 'error'

const PULL_INTERVAL_MS = 60_000
const PUSH_DEBOUNCE_MS = 1_500

interface RegistryPayload {
  secrets?: SecretRecord[]
  secretDeletes?: SecretDeletes
}

export function startSecretsRegistrySync(
  onStatus: (status: SecretsRegistrySyncStatus) => void,
): () => void {
  let stopped = false
  let agent: SyncAgent | null = null
  let connecting: Promise<SyncAgent | null> | null = null
  let busy = false
  let pushing = false
  let pendingPush = false
  let readOnly = false
  let pushTimer: number | null = null
  let pullTimer: number | null = null
  let lastPushed = ''

  const status = (next: SecretsRegistrySyncStatus) => {
    if (!stopped) onStatus(next)
  }

  async function ensureAgent(): Promise<SyncAgent | null> {
    if (agent) return agent
    if (connecting) return connecting
    connecting = (async () => {
      await ensureStorageReady()
      if (stopped) return null
      const passphrase = stGetString('gistory_sync_key')
      const chainId = stGetString('gistory_chain_id')
      if (!passphrase || !chainId) {
        status('off')
        return null
      }
      const writeSecret = stGetString('gistory_write_secret') || undefined
      const next = new SyncAgent({
        baseUrl: SYNC_BASE,
        passphrase,
        deviceName: stGetString('gistory_device_name') || suggestDeviceName(),
        chainId,
        writeSecret,
        // This surface merges only the secrets registry. Sharing the app's
        // watermark would advance it past content blobs this desk discarded,
        // so a later app boot would never pull them. Its own key starts from
        // the app's watermark (the local stores already reflect it) and then
        // advances independently.
        watermarkKey: `gistory_secrets_seq_${chainId}`,
      })
      try {
        await next.init()
        await next.handshake()
        if (stopped) return null
        agent = next
        readOnly = !writeSecret
        if (readOnly) status('read-only')
        return next
      } catch {
        status('error')
        return null
      } finally {
        connecting = null
      }
    })()
    return connecting
  }

  async function pushRegistry(snapshot = secretRegistrySnapshot()): Promise<void> {
    if (pushing) {
      pendingPush = true
      return
    }
    pushing = true
    try {
      const fingerprint = secretRegistryFingerprint(snapshot)
      if (fingerprint === lastPushed) return
      const current = await ensureAgent()
      if (!current) return
      if (!stGetString('gistory_write_secret')) {
        status('read-only')
        return
      }
      // Claim the fingerprint before the request so a local-change event that
      // lands during the push does not send the same snapshot twice. A failed
      // push clears it, and the next pull/event retries.
      lastPushed = fingerprint
      try {
        await current.push({
          secrets: snapshot.records,
          secretDeletes: snapshot.deleted,
        })
        status(readOnly ? 'read-only' : 'synced')
      } catch {
        lastPushed = ''
        status('error')
      }
    } finally {
      pushing = false
      if (pendingPush) {
        pendingPush = false
        schedulePush()
      }
    }
  }

  async function pullRegistry(): Promise<void> {
    if (busy || stopped) return
    busy = true
    status('syncing')
    try {
      const current = await ensureAgent()
      if (!current) return
      const { blobs } = await current.pull()
      if (stopped) return

      let remote = emptySecretRegistry()
      let sawRegistry = false
      for (const blob of blobs) {
        const payload = blob as RegistryPayload
        if (!payload || (!Array.isArray(payload.secrets) && !payload.secretDeletes)) continue
        sawRegistry = true
        remote = mergeSecretRegistrySnapshot(remote, {
          records: Array.isArray(payload.secrets) ? payload.secrets : [],
          deleted: payload.secretDeletes ?? {},
        })
      }
      if (!sawRegistry) {
        const local = secretRegistrySnapshot()
        if (local.records.length > 0 || Object.keys(local.deleted).length > 0) {
          await pushRegistry(local)
        } else {
          lastPushed = secretRegistryFingerprint(local)
          status(readOnly ? 'read-only' : 'synced')
        }
        return
      }

      const local = secretRegistrySnapshot()
      const merged = mergeSecretRegistrySnapshot(local, remote)
      if (secretRegistryFingerprint(merged) !== secretRegistryFingerprint(local)) {
        replaceSecretRegistry(merged)
      }
      if (secretRegistryFingerprint(merged) !== secretRegistryFingerprint(remote)) {
        // This device contributed a newer record or tombstone; send the merged
        // registry so the chain converges. The reverse case (remote wins) is
        // already persisted by replaceSecretRegistry above.
        await pushRegistry(merged)
      } else {
        lastPushed = secretRegistryFingerprint(merged)
        status(readOnly ? 'read-only' : 'synced')
      }
    } catch {
      status('error')
    } finally {
      busy = false
    }
  }

  function schedulePush(): void {
    if (stopped) return
    if (pushTimer != null) window.clearTimeout(pushTimer)
    pushTimer = window.setTimeout(() => {
      pushTimer = null
      void pushRegistry()
    }, PUSH_DEBOUNCE_MS)
  }

  const stopListener = onSecretRegistryChange(schedulePush)
  const onVisible = () => {
    if (document.visibilityState === 'visible') void pullRegistry()
  }
  const onOnline = () => void pullRegistry()
  document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('online', onOnline)

  void (async () => {
    await ensureStorageReady()
    if (stopped) return
    const passphrase = stGetString('gistory_sync_key')
    const chainId = stGetString('gistory_chain_id')
    if (!passphrase || !chainId) {
      status('off')
      return
    }
    await pullRegistry()
    pullTimer = window.setInterval(() => void pullRegistry(), PULL_INTERVAL_MS)
  })().catch(() => status('error'))

  return () => {
    stopped = true
    stopListener()
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', onOnline)
    if (pushTimer != null) window.clearTimeout(pushTimer)
    if (pullTimer != null) window.clearInterval(pullTimer)
  }
}

/** A read-only probe used by tests and the desk's status copy. */
export function secretsSyncConfigured(): boolean {
  return Boolean(stGetString('gistory_sync_key') && stGetString('gistory_chain_id'))
}

export type { SecretRegistrySnapshot }
