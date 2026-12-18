// Settings Page - user preferences, sync chains, devices

import { useState, useEffect, useRef } from 'react'
import { Settings as SettingsIcon, Link, Smartphone, RefreshCw, Check, X, Copy, AlertTriangle, Loader2, Eye, EyeOff, Edit } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { Badge, Button } from '../ui'
import ConfirmDialog from './ConfirmDialog'
import {
  backgroundSyncSupported,
  clearWakeNotice,
  enableAndSubscribe,
  fetchSyncConfig,
  getStoredDeviceId,
  getStoredEndpoint,
  unsubscribeBackground,
} from '../sync/bg-sync'
import { stGetString, stSetString } from '../sync/idb'
import { copyText } from '../lib/clipboard'
import { deviceTag } from '../sync/agent'
import { exportAll, exportThread, exportProject, getLastExport, setLastExport, type ExportData } from '../lib/store'
import { convertImport } from '../lib/import-adapters'
import type { PromptMetadata } from '../lib/models'
import { TIME_ZONES } from '../ui/relative-time'
import { useDialogFocus } from '../ui/dialog-focus'

// Types
interface SettingsProps {
  // Sync state
  syncEnabled: boolean
  syncKey: string | null
  chainId: string | null
  devices: DeviceInfo[]
  myDeviceId: string | null
  /** Human-friendly name of this device, editable in the Devices tab. */
  myDeviceName: string
  lastSync: number | null
  syncStatus: 'idle' | 'syncing' | 'error'
  syncError: string | null
  darkMode: boolean
  /** IANA zone for displayed stamps; '' = this device's zone. */
  timeZone: string

  // Actions
  onToggleDark: () => void
  onSetTimeZone: (tz: string) => void
  onEnableSync: (passphrase: string) => Promise<void>
  onJoinSync: (passphrase: string, token: string) => Promise<void>
  onDisableSync: () => void
  onRenameDevice: (name: string) => void
  onGenerateToken: () => Promise<string>
  onRefresh: () => Promise<void>
  /** Merge an imported snapshot into app state (no reload needed). */
  onImportData: (data: ExportData) => void
}

interface DeviceInfo {
  id: string
  name: string
  lastSeen: number
  /** Last address the relay saw this device call from ('' when never recorded). */
  lastIp?: string
}

// Sections
const SETTINGS_TABS = [
  { key: 'general', label: 'General' },
  { key: 'sync', label: 'Sync' },
  { key: 'devices', label: 'Devices' },
  { key: 'data', label: 'Snapshot' },
] as const

type SettingsTab = (typeof SETTINGS_TABS)[number]['key']

function SettingsPage(props: SettingsProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('sync')

  const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const index = SETTINGS_TABS.findIndex((tab) => tab.key === activeTab)
    let next: number
    if (event.key === 'ArrowRight') next = (index + 1) % SETTINGS_TABS.length
    else if (event.key === 'ArrowLeft') next = (index - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = SETTINGS_TABS.length - 1
    else return
    event.preventDefault()
    const key = SETTINGS_TABS[next].key
    setActiveTab(key)
    document.getElementById(`settings-tab-${key}`)?.focus()
  }

  return (
    <div className="settings-page">
      <div className="settings-header">
        <SettingsIcon size={24} />
        <h2>Settings</h2>
      </div>

      <div className="settings-tabs" role="tablist" aria-label="Settings sections" onKeyDown={onTabKeyDown}>
        {SETTINGS_TABS.map((tab) => (
          <button
            key={tab.key}
            id={`settings-tab-${tab.key}`}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.key}
            aria-controls={activeTab === tab.key ? `settings-panel-${tab.key}` : undefined}
            tabIndex={activeTab === tab.key ? 0 : -1}
            className={`tab ${activeTab === tab.key ? 'active' : ''}`}
            onClick={() => setActiveTab(tab.key)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="settings-content">
        {activeTab === 'general' && (
          <div role="tabpanel" id="settings-panel-general" aria-labelledby="settings-tab-general" tabIndex={0}>
            <GeneralSettings
              darkMode={props.darkMode}
              onToggleDark={props.onToggleDark}
              timeZone={props.timeZone}
              onSetTimeZone={props.onSetTimeZone}
            />
          </div>
        )}
        {activeTab === 'sync' && (
          <div role="tabpanel" id="settings-panel-sync" aria-labelledby="settings-tab-sync" tabIndex={0}>
            <SyncSettings {...props} />
          </div>
        )}
        {activeTab === 'devices' && (
          <div role="tabpanel" id="settings-panel-devices" aria-labelledby="settings-tab-devices" tabIndex={0}>
            <DevicesSettings {...props} />
          </div>
        )}
        {activeTab === 'data' && (
          <div role="tabpanel" id="settings-panel-data" aria-labelledby="settings-tab-data" tabIndex={0}>
            <DataSettings onImport={props.onImportData} />
          </div>
        )}
      </div>
    </div>
  )
}

// Appearance lives in App (single source of truth) — this only renders the
// control, so the header toggle and this one can never disagree. The `dark`
// class is applied to <body> by App, which is what the theme variables key off.
function GeneralSettings({
  darkMode,
  onToggleDark,
  timeZone,
  onSetTimeZone,
}: {
  darkMode: boolean
  onToggleDark: () => void
  timeZone: string
  onSetTimeZone: (tz: string) => void
}) {
  return (
    <div className="settings-section">
      <h3>Appearance</h3>
      
      <div className="setting-row">
        <span id="dark-mode-label">Dark Mode</span>
        <button
          className={`toggle ${darkMode ? 'on' : ''}`}
          onClick={onToggleDark}
          role="switch"
          aria-checked={darkMode}
          aria-labelledby="dark-mode-label"
        >
          <span className="toggle-knob" />
        </button>
      </div>

      <div className="setting-row">
        <span id="time-zone-label">Time zone</span>
        <select
          className="sort-select"
          value={timeZone}
          onChange={e => onSetTimeZone(e.target.value)}
          aria-labelledby="time-zone-label"
        >
          <option value="">Device time zone</option>
          {TIME_ZONES.map(tz => (
            <option key={tz} value={tz}>{tz}</option>
          ))}
        </select>
      </div>
      <p className="setting-desc">
        Used for the created/edited times shown on threads and messages, so the
        same prompt reads the same wall-clock time on every device. Syncs with
        the rest of your data.
      </p>

      <h3>Trust</h3>
      <p className="setting-desc">
        Gistory is open source. Read the <a href="/security/">security model, live status, and audit commands,</a>{' '}
        the <a href="https://github.com/dhaupin/gistory/blob/main/SECURITY.md" target="_blank" rel="noopener noreferrer">security policy</a>,
        or the <a href="https://github.com/dhaupin/gistory" target="_blank" rel="noopener noreferrer">source</a>.
      </p>
    </div>
  )
}

function SyncSettings(props: SettingsProps) {
  const [mode, setMode] = useState<'create' | 'join'>('create')
  const [keyInput, setKeyInput] = useState('')
  const [tokenInput, setTokenInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showToken, setShowToken] = useState(false)
  const [pairingToken, setPairingToken] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [pairingBusy, setPairingBusy] = useState(false)
  const [copiedChain, setCopiedChain] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [confirmDisable, setConfirmDisable] = useState(false)
  const busyRef = useRef(false)
  const pairingBusyRef = useRef(false)
  const syncingRef = useRef(false)

  const run = async (fn: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setActionError(null)
    try {
      await fn()
      setKeyInput('')
      setTokenInput('')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const handleEnable = () => {
    const passphrase = keyInput.trim()
    if (!passphrase) return
    void run(async () => { await props.onEnableSync(passphrase) })
  }

  const handleJoin = () => {
    const passphrase = keyInput.trim()
    const token = tokenInput.trim()
    if (!passphrase || !token) return
    void run(async () => { await props.onJoinSync(passphrase, token) })
  }

  const handleGenerateToken = async () => {
    if (pairingBusyRef.current) return
    pairingBusyRef.current = true
    setPairingBusy(true)
    setActionError(null)
    try {
      const token = await props.onGenerateToken()
      setPairingToken(token)
      setShowToken(true)
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err))
    } finally {
      pairingBusyRef.current = false
      setPairingBusy(false)
    }
  }

  const handleSyncNow = async () => {
    if (syncingRef.current) return
    syncingRef.current = true
    setSyncing(true)
    try {
      await props.onRefresh()
    } finally {
      syncingRef.current = false
      setSyncing(false)
    }
  }

  const copyChainId = () => {
    if (!props.chainId) return
    void copyText(props.chainId).then(ok => {
      if (!ok) return
      setCopiedChain(true)
      setTimeout(() => setCopiedChain(false), 2000)
    })
  }

  return (
    <div className="settings-section">
      <h3>Sync Chain</h3>

      {actionError && (
        <p className="sync-error" role="alert"><AlertTriangle size={14} /> {actionError}</p>
      )}
      
      {!props.syncEnabled ? (
        <div className="sync-setup">
          <p className="setting-desc">
            Sync uses one passphrase plus a pairing code. The passphrase never leaves
            your devices. The relay stores ciphertext, not your passphrase or
            readable prompts. Read the{' '}
            <a href="/security/">security model and audit commands</a>.
          </p>

          <div
            className="sync-mode-tabs"
            role="group"
            aria-label="Sync setup mode"
            onKeyDown={(event) => {
              const next = event.key === 'ArrowRight' ? 'join' : event.key === 'ArrowLeft' ? 'create' : null
              if (!next) return
              event.preventDefault()
              setMode(next)
              document.getElementById(`sync-mode-${next}`)?.focus()
            }}
          >
            <button
              id="sync-mode-create"
              type="button"
              aria-pressed={mode === 'create'}
              className={`sync-mode ${mode === 'create' ? 'active' : ''}`}
              onClick={() => setMode('create')}
            >
              Create a chain
            </button>
            <button
              id="sync-mode-join"
              type="button"
              aria-pressed={mode === 'join'}
              className={`sync-mode ${mode === 'join' ? 'active' : ''}`}
              onClick={() => setMode('join')}
            >
              Join with a code
            </button>
          </div>

          {mode === 'join' && (
            <div className="input-group">
              <input
                className="input"
                type="text"
                placeholder="Pairing code (GS1-…)"
                aria-label="Pairing code"
                value={tokenInput}
                onChange={e => setTokenInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') handleJoin() }}
              />
            </div>
          )}

          <div className="input-group">
            <div className="password-field">
              <input
                className="input"
                type={showKey ? 'text' : 'password'}
                placeholder="Sync passphrase"
                aria-label="Sync passphrase"
                value={keyInput}
                onChange={e => setKeyInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key !== 'Enter') return
                  if (mode === 'create') handleEnable()
                  else handleJoin()
                }}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowKey(v => !v)}
                aria-label={showKey ? 'Hide passphrase' : 'Show passphrase'}
                title={showKey ? 'Hide passphrase' : 'Show passphrase'}
              >
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <Button
              onClick={mode === 'create' ? handleEnable : handleJoin}
              disabled={busy || !keyInput.trim() || (mode === 'join' && !tokenInput.trim())}
            >
              {busy && <Loader2 size={14} className="spin" />}
              {mode === 'create' ? 'Create Chain' : 'Join Chain'}
            </Button>
          </div>
          
          <div className="help-text">
            <Link size={14} />
            <span>
              {mode === 'create'
                ? 'Use a memorable phrase. You will need it on every device. Only create a chain on your first device; on every other device choose "Join with a code" so it connects to this one.'
                : 'Scan (or paste) the pairing code shown on a device already in the chain, then enter the same passphrase.'}
            </span>
          </div>
        </div>
      ) : (
        <div className="sync-active">
          <div className="sync-status">
            {props.syncStatus === 'syncing' ? (
              <Loader2 size={16} className="spin" />
            ) : props.syncStatus === 'error' ? (
              <AlertTriangle size={16} className="status-bad" />
            ) : (
              <Check size={16} className="status-good" />
            )}
            <span>
              {props.syncStatus === 'syncing' ? 'Syncing…'
                : props.syncStatus === 'error' ? 'Sync needs attention'
                : 'Sync enabled'}
            </span>
            {props.lastSync && (
              <span className="last-sync">
                Last: {new Date(props.lastSync).toLocaleString()}
              </span>
            )}
          </div>

          {props.syncError && (
            <p className="sync-error" role="alert"><AlertTriangle size={14} /> {props.syncError}</p>
          )}

          {props.chainId && (
            <div className="chain-row">
              <span className="chain-label">Chain</span>
              <code className="chain-id">{props.chainId}</code>
              <button className="btn-icon" onClick={copyChainId} title="Copy chain ID" aria-label="Copy chain ID">
                {copiedChain ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
          )}
          
          <div className="sync-actions">
            <Button onClick={handleSyncNow} disabled={syncing}>
              <RefreshCw size={14} className={syncing ? 'spin' : undefined} />
              Sync Now
            </Button>
            
            <Button onClick={handleGenerateToken} variant="secondary" disabled={pairingBusy}>
              <Smartphone size={14} />
              Pair Device
            </Button>
            
            <Button onClick={() => setConfirmDisable(true)} variant="danger">
              <X size={14} />
              Disable
            </Button>
          </div>

          {/* Background sync (rollout step 3): wake-target plumbing. The row
              is self-contained and does not render on devices without push
              capability; it resolves the device id itself (storage), so a
              mid-handshake device still shows its state honestly. */}
          {props.chainId && (
            <BackgroundSyncRow chainId={props.chainId} deviceId={props.myDeviceId || ''} />
          )}

          {confirmDisable && (
            <ConfirmDialog
              open
              title="Turn off sync?"
              message="This device will stop syncing and forget the chain. Your prompts stay on this device, and other devices keep syncing. You can re-enable with the same passphrase and pairing code."
              confirmLabel="Turn off sync"
              destructive
              // Device-local action: leaving the chain touches nothing on it.
              chainWide={false}
              onConfirm={() => { setConfirmDisable(false); props.onDisableSync() }}
              onCancel={() => setConfirmDisable(false)}
            />
          )}
          
          {/* Pairing Modal */}
          {showToken && pairingToken && (
            <PairingModal 
              token={pairingToken}
              onClose={() => setShowToken(false)}
            />
          )}
        </div>
      )}
    </div>
  )
}

/**
 * One row of the Background sync toggle (rollout step 3). Renders only where
 * the capability exists; asks the relay once whether push wiring is on. States
 * live in this self-contained component so SyncSettings stays readable.
 */
function BackgroundSyncRow(props: { chainId: string; deviceId: string }) {
  const deviceId = props.deviceId || getStoredDeviceId()
  const [supported] = useState(() => backgroundSyncSupported())
  // null = still asking the relay whether push wiring exists at all.
  const [configured, setConfigured] = useState<boolean | null>(null)
  const [endpoint, setEndpoint] = useState<string | null>(() => getStoredEndpoint())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The badge preference is plain device-local state the worker reads on a
  // wake; its checkbox only RENDERS when a permission exists (below), but the
  // state hook must run unconditionally — hooks come before early returns.
  const [badge, setBadge] = useState(() => stGetString('gistory_notify_wake') === '1')

  useEffect(() => {
    let cancelled = false
    void fetchSyncConfig().then((config) => {
      if (!cancelled) setConfigured(config ? config.enabled : false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (!supported) return null

  const on = endpoint != null
  // The badge is a notification in a context with no installed app to badge,
  // so it exists only where a granted permission can show one. The permission
  // was requested when the wake target was created; a later revocation from
  // the OS just makes the checkbox quietly pointless, so this row vanishes.
  const badgeAvailable = typeof Notification !== 'undefined' && Notification.permission === 'granted'

  const handleToggle = async () => {
    setBusy(true)
    setError(null)
    try {
      if (on) {
        if (props.chainId) await unsubscribeBackground(props.chainId, deviceId)
        setEndpoint(null)
      } else {
        if (!props.chainId) throw new Error('No sync chain is active')
        await enableAndSubscribe(props.chainId, deviceId)
        setEndpoint(getStoredEndpoint())
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-sync-row">
      <div className="bg-sync-text">
        <h3>Background sync</h3>
        <p className="setting-desc">
          Receive other devices' changes within seconds, even when no tab is visible.
          Uses web push. Chrome requires one quiet notice while no tab is visible;
          it is cleared when you open the app.
        </p>
      </div>
      <div className="bg-sync-controls">
        <button
          className={`toggle ${on ? 'on' : ''}`}
          onClick={() => void handleToggle()}
          disabled={busy || configured === false}
          aria-label={on ? 'Turn off background sync' : 'Turn on background sync'}
          aria-pressed={on}
          title={configured === false ? 'Background sync is not configured on this server yet' : undefined}
        >
          {busy ? <Loader2 size={14} className="spin" /> : <span className="toggle-knob" />}
        </button>
      </div>
      {configured === false && (
        <p className="help-text">
          <span>This Gistory server does not have background sync configured yet.</span>
        </p>
      )}
      {error && (
        <p className="sync-error" role="alert"><AlertTriangle size={14} /> {error}</p>
      )}
      {on && badgeAvailable && (
        <label className="bg-sync-badge">
          <input
            type="checkbox"
            checked={badge}
            onChange={(e) => {
              const on = e.target.checked
              setBadge(on)
              stSetString('gistory_notify_wake', on ? '1' : null)
              if (!on) {
                stSetString('gistory_notify_pending', null)
                stSetString('gistory_notify_last', null)
                void clearWakeNotice()
              }
            }}
          />
          <span>Show new-message counts in the quiet notice (at most one update every 10 minutes)</span>
        </label>
      )}
    </div>
  )
}

function PairingModal({ token, onClose }: { token: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const dialogRef = useDialogFocus<HTMLDivElement>(true)

  // The trigger that opened this dialog is still focused, so a keydown on the
  // overlay alone would miss Escape. Listen on the document while it is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const handleCopy = () => {
    void copyText(token).then(ok => {
      if (!ok) return
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }
  
  return (
    <div
      className="modal-overlay"
      onClick={onClose}
      onKeyDown={e => { if (e.key === 'Escape') onClose() }}
    >
      <div
        ref={dialogRef}
        className="modal"
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="pair-new-device-title"
      >
        <div className="modal-header">
          <h3 id="pair-new-device-title">Pair New Device</h3>
          <button className="close-btn" onClick={onClose} aria-label="Close pairing dialog">
            <X size={18} />
          </button>
        </div>
        
        <div className="modal-body">
          <p>
            On the other device open <strong>Settings → Sync → Join with a code</strong>,
            then enter this code and your sync passphrase.
          </p>
          
          {/* QR Code */}
          <div className="qr-display">
            <QRCodeSVG
              value={token}
              size={180}
              level="M"
              includeMargin
              title="QR code for the pairing code"
            />
          </div>
          
          <div className="token-display">
            <code>{token}</code>
            <button onClick={handleCopy} title="Copy" aria-label="Copy pairing code">
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </button>
          </div>
        </div>
        
        <div className="modal-footer">
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </div>
  )
}

function DevicesSettings(props: SettingsProps) {
  const [editing, setEditing] = useState(false)
  const [nameInput, setNameInput] = useState(props.myDeviceName)

  // Seed the editor from the current name at the moment editing starts. An
  // effect mirroring the prop would overwrite whatever the user is typing
  // whenever a rename lands from another device.
  const beginRename = () => {
    setNameInput(props.myDeviceName)
    setEditing(true)
  }

  const saveName = () => {
    const name = nameInput.trim()
    if (!name) return
    if (name !== props.myDeviceName) props.onRenameDevice(name)
    setEditing(false)
  }

  if (!props.devices.length) {
    return (
      <div className="settings-section">
        <h3>Devices</h3>
        <p className="empty-text">No devices in your sync chain yet.</p>
      </div>
    )
  }
  
  return (
    <div className="settings-section">
      <h3>Devices ({props.devices.length})</h3>

      <div className="setting-row">
        <span>This device's name</span>
        {editing ? (
          <div className="form-inline">
            <input
              className="input-name"
              value={nameInput}
              onChange={e => setNameInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') saveName()
                if (e.key === 'Escape') { setEditing(false); setNameInput(props.myDeviceName) }
              }}
              aria-label="This device's name"
              autoFocus
            />
            <button className="btn btn-primary btn-small" onClick={saveName}>Save</button>
            <button className="btn btn-secondary btn-small" onClick={() => { setEditing(false); setNameInput(props.myDeviceName) }}>Cancel</button>
          </div>
        ) : (
          <button
            className="btn btn-secondary btn-small"
            onClick={beginRename}
            aria-label="Rename this device"
          >
            <Edit size={14} /> {props.myDeviceName || 'Unnamed device'}
          </button>
        )}
      </div>
      
      <div className="devices-list">
        {props.devices.map(device => {
          const isCurrent = device.id === props.myDeviceId
          return (
            <div key={device.id} className="device-row">
              <div className="device-info">
                <span className="device-name">
                  {isCurrent && <span className="you-badge">You</span>}
                  {device.name || 'Unnamed device'}
                  {/* Stable short tag from the (unreadable) device id, so
                      two entries whose user-given names match are tellable
                      apart — compare it to the tag on the other device. */}
                  <code className="device-tag" title={device.id}>{deviceTag(device.id)}</code>
                </span>
                <span className="device-last-seen">
                  Last seen: {new Date(device.lastSeen).toLocaleString()}
                </span>
                {device.lastIp && (
                  <span className="device-last-ip">
                    Last address: {device.lastIp}
                  </span>
                )}
              </div>
              
              {isCurrent && <Badge variant="success">this device</Badge>}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function DataSettings({ onImport }: { onImport: (data: ExportData) => void }) {
  const [importStatus, setImportStatus] = useState<string>('')
  const [selectedThread, setSelectedThread] = useState<string>('')
  const [selectedProject, setSelectedProject] = useState<string>('')
  const [exporting, setExporting] = useState(false)
  const exportLockRef = useRef(false)
  // Backup nudging: sync retains only the newest 5 snapshots per chain, so a
  // downloaded backup is the real archive. The nudge is one-time dismissible;
  // the last-backup stamp stays visible in this tab regardless.
  const [lastExport, setLastExportState] = useState<number | null>(() => getLastExport())
  // Opt-in image bytes: off by default so routine backups keep their size.
  const [includeImagesInBackup, setIncludeImagesInBackup] = useState(false)
  const [nudgeDismissed, setNudgeDismissed] = useState(
    () => localStorage.getItem('gistory_backup_nudge_dismissed') === '1',
  )
  
  // Load data from store for dropdowns
  const [threads, setThreads] = useState<{id: string, name: string, metadata?: PromptMetadata}[]>([])
  const [projects, setProjects] = useState<{id: string, name: string}[]>([])
  
  const reloadLists = () => {
    // Load threads/projects for the export dropdowns
    import('../lib/store').then(store => {
      const data = store.loadData()
      setThreads(data.threads.map((t: {id: string, name: string, metadata?: PromptMetadata}) => ({id: t.id, name: t.name, metadata: t.metadata})))
      setProjects(data.projects.map((p: {id: string, name: string}) => ({id: p.id, name: p.name})))
      // A selection can outlive the item (deleted in another tab, then a
      // reload after import). Leaving it selected makes the export button
      // look live but produce nothing.
      setSelectedThread(prev => data.threads.some(t => t.id === prev) ? prev : '')
      setSelectedProject(prev => data.projects.some(p => p.id === prev) ? prev : '')
    })
  }

  useEffect(() => {
    reloadLists()
  }, [])
  
  const runExport = async (failMessage: string, fn: () => Promise<void> | void) => {
    if (exportLockRef.current) return
    exportLockRef.current = true
    setExporting(true)
    setImportStatus('')
    try {
      await fn()
    } catch (err) {
      const detail = err instanceof Error && err.message ? ` ${err.message}` : ''
      setImportStatus(`Error: ${failMessage}${detail}`)
    } finally {
      exportLockRef.current = false
      setExporting(false)
    }
  }

  const handleExportAll = () => runExport('Could not create the backup.', async () => {
    // Opt-in bytes: images ride inside the backup only when asked-for, so a
    // routine backup keeps its usual file size.
    const data = await exportAll({ withAttachments: includeImagesInBackup })
    downloadJson(data, 'gistory-export-full.json')
    setLastExport()
    setLastExportState(Date.now())
    setImportStatus(includeImagesInBackup
      ? `Backup includes image bytes (${Object.keys(data.attachments || {}).length} image(s).)`
      : 'Full backup downloaded.')
  })

  const BACKUP_STALE_MS = 14 * 24 * 60 * 60 * 1000
  // Capture the mount clock once: a render-time Date.now() is impure, and the
  // staleness boundary does not need to move while the settings tab is open.
  const [mountedAt] = useState(() => Date.now())
  const backupStale = !lastExport || mountedAt - lastExport > BACKUP_STALE_MS
  const showBackupNudge = threads.length > 0 && backupStale && !nudgeDismissed
  
  const handleExportThread = () => runExport('Could not export that thread.', () => {
    if (!selectedThread) return
    const data = exportThread(selectedThread)
    if (!data) {
      setImportStatus('Error: That thread is no longer available.')
      setSelectedThread('')
      return
    }
    downloadJson(data, `gistory-thread-${selectedThread}.json`)
    setImportStatus('Thread backup downloaded.')
  })
  
  const handleExportProject = () => runExport('Could not export that project.', () => {
    if (!selectedProject) return
    const data = exportProject(selectedProject)
    if (!data) {
      setImportStatus('Error: That project is no longer available.')
      setSelectedProject('')
      return
    }
    downloadJson(data, `gistory-project-${selectedProject}.json`)
    setImportStatus('Project backup downloaded.')
  })
  
  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    // Clear the picker now, not after the async read: choosing the same file
    // again is a no-op for the browser unless the input's value changes, so a
    // failed import could otherwise not be retried without picking another file.
    e.target.value = ''
    
    let text: string
    try {
      text = await file.text()
    } catch {
      setImportStatus('Error: Could not read the selected file.')
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      setImportStatus('Error: Invalid JSON file')
      return
    }

    // The same dialog accepts Gistory snapshots, ChatGPT data exports, and
    // Claude data exports — convertImport sniffs the shape.
    const converted = convertImport(parsed)
    if (!converted) {
      setImportStatus('Error: Unsupported file format. Expected a Gistory, ChatGPT, or Claude export')
      return
    }

    // Hand the snapshot to the app, which owns the state and the persistence
    // effects. Writing localStorage from here would leave the in-memory state
    // stale, forcing a full page reload to see the import.
    try {
      onImport(converted.data)
    } catch (err) {
      const detail = err instanceof Error && err.message ? ` ${err.message}` : ''
      setImportStatus(`Error: Could not apply the snapshot.${detail}`)
      return
    }

    const label =
      converted.format === 'chatgpt' ? 'ChatGPT export'
      : converted.format === 'claude' ? 'Claude export'
      : 'Gistory snapshot'
    setImportStatus(`Imported ${(converted.data.threads || []).length} thread(s), ${(converted.data.projects || []).length} project(s). ${label}`)
    // Keep the export dropdowns in step with what was just imported.
    setTimeout(reloadLists, 0)
  }

  const importFailed = importStatus.startsWith('Error:')

  return (
    <div className="data-settings">
      <h3>Export Data</h3>

      {showBackupNudge && (
        <div className="backup-notice" role="status">
          <AlertTriangle size={14} />
          <span>
            {lastExport
              ? 'Last full backup was over two weeks ago. '
              : 'No full backup yet. '}
            Sync keeps only the newest 5 snapshots per chain. Download a backup to be safe.
          </span>
          <button
            className="btn-icon"
            onClick={() => {
              localStorage.setItem('gistory_backup_nudge_dismissed', '1')
              setNudgeDismissed(true)
            }}
            aria-label="Dismiss backup reminder"
          >
            <X size={14} />
          </button>
        </div>
      )}
      <p className="meta-usage backup-stamp">
        Last full backup: {lastExport ? new Date(lastExport).toLocaleString() : 'never'}
      </p>
      
      <div className="export-section">
        <button className="btn btn-primary" onClick={() => void handleExportAll()} disabled={exporting}>
          {exporting && <Loader2 size={14} className="spin" />}
          Export All Data
        </button>
        <label className="export-toggle" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginLeft: 10 }}>
          <input
            type="checkbox"
            checked={includeImagesInBackup}
            onChange={e => setIncludeImagesInBackup(e.target.checked)}
          />
          Include images (bigger file)
        </label>
        
        <div className="export-options">
          <select 
            value={selectedThread} 
            onChange={e => setSelectedThread(e.target.value)}
            aria-label="Export a single thread"
          >
            <option value="">Select thread...</option>
            {threads.map(t => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
          <button 
            className="btn btn-secondary" 
            onClick={() => void handleExportThread()}
            disabled={exporting || !selectedThread}
          >
            Export Thread
          </button>
        </div>
        
        <div className="export-options">
          <select 
            value={selectedProject} 
            onChange={e => setSelectedProject(e.target.value)}
            aria-label="Export a single project"
          >
            <option value="">Select project...</option>
            {projects.map(p => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <button 
            className="btn btn-secondary" 
            onClick={() => void handleExportProject()}
            disabled={exporting || !selectedProject}
          >
            Export Project
          </button>
        </div>
      </div>
      
      <h3>Import Data</h3>
      <div className="import-section">
        <label className="file-input">
          <input 
            type="file" 
            accept=".json" 
            onChange={handleImport}
          />
          Choose JSON file
        </label>
        {importStatus && (
          <p
            className={`import-status${importFailed ? ' error' : ''}`}
            role={importFailed ? 'alert' : 'status'}
          >
            {importStatus}
          </p>
        )}
      </div>
    </div>
  )
}

function downloadJson(data: ExportData, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoking synchronously can cancel the download in Firefox/Safari; the
  // browser only needs the URL until it has claimed the blob.
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default SettingsPage
