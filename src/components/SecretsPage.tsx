// One-time secrets desk: /secrets (app shell) and #/secrets (in-app).
//
// No account: a standalone browser enrolls with a passkey (Turnstile gates
// registration when configured); a sync chain exchanges its write secret for a
// short-lived entitlement. A passkey account can link more credentials, and a
// legacy device entitlement can be folded into that account. The creator
// registry is local-first and rides the chain's encrypted sync payload when
// sync is configured.

import { useEffect, useRef, useState } from 'react'
import { copyText } from '../lib/clipboard'
import { useDialogFocus } from '../ui/dialog-focus'
import ConfirmDialog from './ConfirmDialog'
import { QRCodeSVG } from 'qrcode.react'
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  KeyRound,
  Link as LinkIcon,
  Loader2,
  Lock,
  RefreshCw,
  Share2,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import { ensureStorageReady, getAttachmentBytes, stGetString } from '../sync/idb'
import { loadData } from '../lib/store'
import { startSecretsRegistrySync, type SecretsRegistrySyncStatus } from '../lib/secrets-sync'
import {
  FREE_SECRET_LIMITS,
  SecretsError,
  buildSecretUrl,
  changeSecretPassword,
  createSecret,
  deleteSecretRecord,
  enrollPasskey,
  fetchQuota,
  fetchSecretStatus,
  fileKeyFromBase64Url,
  fileKeyToBase64Url,
  linkLegacySecrets,
  parseSecretUrl,
  passkeyLinkCode,
  passkeyLoginOptions,
  passkeyLoginVerify,
  passkeyRegisterOptions,
  passkeyRegisterVerify,
  revokeSecret,
  sessionChain,
  upgradeEntitlement,
  type EntitlementResponse,
  type SecretLimits,
  type SecretPayload,
  type SecretTier,
} from '../lib/secrets'
import {
  clearStoredPasskeyCredentialId,
  createPasskeyCredential,
  getPasskeyAssertion,
  passkeySupported,
  storedPasskeyCredentialId,
  storePasskeyCredentialId,
} from '../lib/passkeys'
import { normalizeSecretImage } from '../lib/image-normalize'
import { loadSecretsToken, saveSecretsToken } from '../lib/secrets-session'
import { setNoIndexPage } from '../lib/page-meta'
import {
  loadSecretRegistry,
  markSecretRevoked,
  onSecretRegistryChange,
  removeSecretRecord,
  saveSecretRegistry,
  upsertSecretRecord,
  type SecretRecord,
} from '../lib/secrets-registry'

const TURNSTILE_SITE_KEY =
  (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) || ''

// Live-ish creator status. A recipient can claim at any time; 30s keeps the
// desk current without spending the status budget on every render. The
// request itself is idempotent and only reads metadata.
const STATUS_REFRESH_MS = 30_000
const STATUS_REFRESH_LARGE_MS = 120_000
const STATUS_REFRESH_LARGE_THRESHOLD = 500

function statusRefreshMs(recordCount: number): number {
  return recordCount >= STATUS_REFRESH_LARGE_THRESHOLD ? STATUS_REFRESH_LARGE_MS : STATUS_REFRESH_MS
}

type ShareContext = { threadId: string; messageId: string }
type StatusFilter = 'all' | 'active' | 'claimed' | 'expired' | 'revoked'

function shareContextFromLocation(): ShareContext {
  if (typeof window === 'undefined') return { threadId: '', messageId: '' }
  // The app routes the desk through `#/secrets?thread=...`; a direct visit to
  // `/secrets?thread=...` keeps the query in the real search string.
  const query = window.location.search || window.location.hash.split('?')[1] || ''
  const params = new URLSearchParams(query)
  return {
    threadId: params.get('thread') || '',
    messageId: params.get('message') || '',
  }
}

function contextLink(record: SecretRecord): string | null {
  if (!record.threadId) return null
  const suffix = record.messageId ? `?msg=${encodeURIComponent(record.messageId)}` : ''
  return `/#/${encodeURIComponent(record.threadId)}${suffix}`
}

declare global {
  interface Window {
    turnstile?: {
      render: (element: HTMLElement, options: Record<string, unknown>) => string
      reset: (widgetId?: string) => void
    }
  }
}

const DEFAULT_EXPIRY_MS = 24 * 60 * 60_000
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const EXPIRY_OPTIONS = [
  { label: '15 minutes', ms: 15 * 60_000 },
  { label: '1 hour', ms: 60 * 60_000 },
  { label: '6 hours', ms: 6 * 60 * 60_000 },
  { label: '24 hours', ms: DEFAULT_EXPIRY_MS },
  { label: '3 days', ms: 3 * 24 * 60 * 60_000 },
  { label: '7 days', ms: 7 * 24 * 60 * 60_000 },
] as const

function formatWhen(ts: number | null | undefined): string {
  if (!ts) return '-'
  const delta = ts - Date.now()
  if (delta <= 0) return 'expired'
  if (delta < 60 * 60_000) return `in ${Math.max(1, Math.round(delta / 60_000))}m`
  if (delta < 24 * 60 * 60_000) return `in ${Math.round(delta / (60 * 60_000))}h`
  return `in ${Math.round(delta / (24 * 60 * 60_000))}d`
}

function expiryLabel(record: SecretRecord): string {
  if (!record.expiresAt) return 'no expiry'
  if (record.status === 'expired') return 'expired'
  const when = formatWhen(record.expiresAt)
  return when === 'expired' ? 'expired' : `expires ${when}`
}

function statusClass(status: SecretRecord['status']): string {
  return `secret-status ${status}`
}

const STATUS_LABELS: Record<SecretRecord['status'], string> = {
  active: 'Active',
  claimed: 'Revealed',
  expired: 'Expired',
  revoked: 'Revoked',
}

function statusLabel(status: SecretRecord['status']): string {
  return STATUS_LABELS[status] || status
}

function formatAgo(ts: number | null | undefined): string {
  if (!ts) return ''
  const delta = Math.max(0, Date.now() - ts)
  if (delta < 60_000) return 'just now'
  if (delta < 60 * 60_000) return `${Math.max(1, Math.round(delta / 60_000))}m ago`
  if (delta < 24 * 60 * 60_000) return `${Math.round(delta / (60 * 60_000))}h ago`
  return `${Math.round(delta / (24 * 60 * 60_000))}d ago`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`
}

function labelFor(text: string, imageCount: number): string {
  const firstLine = text.trim().split('\n')[0].slice(0, 72)
  if (firstLine) return firstLine
  return imageCount === 1 ? 'Image secret' : `${imageCount} image secret`
}

function TurnstileGate({ onToken }: { onToken: (token: string) => void }) {
  const holder = useRef<HTMLDivElement>(null)
  const rendered = useRef(false)

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) {
      onToken('')
      return
    }
    let cancelled = false
    const render = () => {
      if (cancelled || rendered.current || !holder.current || !window.turnstile) return
      rendered.current = true
      window.turnstile.render(holder.current, {
        sitekey: TURNSTILE_SITE_KEY,
        callback: (token: string) => onToken(token),
        'expired-callback': () => onToken(''),
      })
    }

    if (window.turnstile) {
      render()
    } else {
      const existing = document.querySelector<HTMLScriptElement>('script[data-gistory-turnstile]')
      if (existing) existing.addEventListener('load', render)
      else {
        const script = document.createElement('script')
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
        script.async = true
        script.defer = true
        script.dataset.gistoryTurnstile = '1'
        script.addEventListener('load', render)
        document.head.appendChild(script)
      }
    }
    return () => {
      cancelled = true
    }
  }, [onToken])

  if (!TURNSTILE_SITE_KEY) return null
  return (
    <div className="secrets-turnstile">
      <div ref={holder} />
    </div>
  )
}

async function loginWithPasskey(
  credentialId: string | undefined,
  proCode: string,
): Promise<EntitlementResponse> {
  const options = await passkeyLoginOptions(credentialId ? { credentialId } : {})
  const credential = await getPasskeyAssertion(options.options)
  const session = await passkeyLoginVerify({
    challengeId: options.challengeId,
    credential,
  })
  storePasskeyCredentialId(session.credentialId)
  return await enrollPasskey({
    passkeyToken: session.sessionToken,
    proCode: proCode || undefined,
  })
}

async function enrollWithPasskey(
  turnstileToken: string,
  proCode: string,
  linkCode = '',
): Promise<EntitlementResponse> {
  if (!passkeySupported()) {
    throw new Error('This browser does not support passkeys. Use a current browser or sync with a chain.')
  }

  // A link code names the account to join, so it must not be short-circuited
  // by a credential already stored for some other account.
  const stored = linkCode ? null : storedPasskeyCredentialId()
  if (stored) {
    try {
      return await loginWithPasskey(stored, proCode)
    } catch (err) {
      // The server no longer knows this credential (reset DB, cleared row).
      // Fall through to a fresh registration; a cancelled prompt or a bad
      // assertion does not. `unknown_passkey` is the relay's explicit marker.
      if (
        !(err instanceof SecretsError) ||
        (err.code !== 'unknown_passkey' && err.status !== 404)
      ) {
        throw err
      }
      clearStoredPasskeyCredentialId()
    }
  }

  try {
    const options = await passkeyRegisterOptions(linkCode ? { linkCode } : {})
    const credential = await createPasskeyCredential(options.options)
    const session = await passkeyRegisterVerify({
      challengeId: options.challengeId,
      credential,
      turnstileToken: linkCode ? undefined : turnstileToken || undefined,
      linkCode: linkCode || undefined,
    })
    storePasskeyCredentialId(session.credentialId)
    return await enrollPasskey({
      passkeyToken: session.sessionToken,
      proCode: proCode || undefined,
    })
  } catch (err) {
    // The credential exists on the authenticator but this browser lost the
    // stored id. A discoverable assertion can recover it without a device id.
    if (
      !linkCode &&
      ((err instanceof SecretsError && err.status === 409) ||
        (err instanceof Error && err.name === 'InvalidStateError'))
    ) {
      return await loginWithPasskey(undefined, proCode)
    }
    throw err
  }
}

export default function SecretsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [token, setToken] = useState(loadSecretsToken)
  const [tier, setTier] = useState<SecretTier>('free')
  const [limits, setLimits] = useState<SecretLimits>(FREE_SECRET_LIMITS)
  const [usage, setUsage] = useState<Record<string, number>>({})
  const [proCode, setProCode] = useState('')
  const [turnstileToken, setTurnstileToken] = useState('')
  const [linkCodeInput, setLinkCodeInput] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState<string | null>(null)
  const [subject, setSubject] = useState('')
  const [accountBusy, setAccountBusy] = useState(false)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [issuedLinkCode, setIssuedLinkCode] = useState<{ code: string; expiresAt: number } | null>(null)

  const [records, setRecords] = useState<SecretRecord[]>(() => loadSecretRegistry())
  const [shareContext] = useState<ShareContext>(shareContextFromLocation)
  const [contextName, setContextName] = useState('')
  const [filterThreadId, setFilterThreadId] = useState(shareContext.threadId)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [text, setText] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [expiry, setExpiry] = useState<(typeof EXPIRY_OPTIONS)[number]['ms']>(DEFAULT_EXPIRY_MS)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [createdUrl, setCreatedUrl] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [registrySync, setRegistrySync] = useState<SecretsRegistrySyncStatus>('off')
  const [passwordEdit, setPasswordEdit] = useState<SecretRecord | null>(null)
  const [deskAction, setDeskAction] = useState<{ kind: 'revoke' | 'delete'; record: SecretRecord } | null>(null)
  const [deskActionBusy, setDeskActionBusy] = useState(false)
  const [newPassword, setNewPassword] = useState('')
  const [showNewPassword, setShowNewPassword] = useState(false)
  const [passwordSaving, setPasswordSaving] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const passwordInputRef = useRef<HTMLInputElement>(null)
  const [deskNotice, setDeskNotice] = useState<string | null>(null)
  const [deskNoticeBad, setDeskNoticeBad] = useState(false)
  const [statusNotice, setStatusNotice] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [statusCheckedAt, setStatusCheckedAt] = useState<number | null>(null)
  const autoConnected = useRef(Boolean(token))
  const connectingRef = useRef(false)
  const creatingRef = useRef(false)
  const passwordSavingRef = useRef(false)
  const refreshBusyRef = useRef(false)
  const pendingStatusRefreshRef = useRef(false)
  const refreshStatusesRef = useRef<(silent?: boolean) => Promise<void>>(async () => {})
  const recordsRef = useRef(records)
  const tokenRef = useRef(token)
  const mountedRef = useRef(true)
  const fileInputRef = useRef<HTMLInputElement>(null)

  function notifyDesk(text: string | null, bad = false) {
    setDeskNotice(text)
    setDeskNoticeBad(bad)
  }

  // Update the ref with the state in the same turn: an in-flight status
  // response must see a just-created or just-deleted record, not the previous
  // render's list.
  function commitRecords(next: SecretRecord[]) {
    recordsRef.current = next
    setRecords(next)
  }

  function commitToken(next: string) {
    tokenRef.current = next
    setToken(next)
  }

  async function connect(code = '', turnstile = turnstileToken, linkCode = linkCodeInput) {
    if (connectingRef.current) return
    connectingRef.current = true
    setConnecting(true)
    setConnectError(null)
    try {
      await ensureStorageReady()
      if (!mountedRef.current) return
      const chainId = stGetString('gistory_chain_id')
      const writeSecret = stGetString('gistory_write_secret')
      const issued =
        chainId && writeSecret
          ? await sessionChain({ chainId, writeSecret, proCode: code || undefined })
          : await enrollWithPasskey(turnstile, code, linkCode.trim())
      if (!mountedRef.current) return
      saveSecretsToken(issued.token)
      commitToken(issued.token)
      setSubject(issued.subject)
      setTier(issued.tier)
      setLimits(issued.limits)
      setConnectError(null)
      setAccountError(null)
      setDeskNotice(null)
      setIssuedLinkCode(null)
      setLinkCodeInput('')
      setTurnstileToken('')
    } catch (err) {
      if (!mountedRef.current) return
      setConnectError(err instanceof Error ? err.message : 'Could not connect to the secrets relay')
    } finally {
      connectingRef.current = false
      setConnecting(false)
    }
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  useEffect(() => setNoIndexPage('One-time secrets · Gistory'), [])

  useEffect(() => {
    let cancelled = false
    void ensureStorageReady().then(() => {
      if (!cancelled) commitRecords(loadSecretRegistry())
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => onSecretRegistryChange(() => commitRecords(loadSecretRegistry())), [])

  // A thread/message "Share once" lands here with ?thread=&message=. Load the
  // snapshot locally: text plus the device-local image bytes, never the URL.
  useEffect(() => {
    if (!shareContext.threadId) return
    let alive = true
    void (async () => {
      await ensureStorageReady()
      const data = loadData()
      const thread = data.threads.find(item => item.id === shareContext.threadId)
      const message = shareContext.messageId
        ? (data.messages[shareContext.threadId] || []).find(item => item.id === shareContext.messageId)
        : undefined
      if (!alive) return
      if (thread) setContextName(thread.name)
      if (!message) return
      setText(prev => prev || message.content)
      const loaded: File[] = []
      for (const attachment of message.attachments || []) {
        const bytes = await getAttachmentBytes(attachment.id)
        if (bytes) loaded.push(new File([bytes], attachment.name, { type: attachment.mime }))
      }
      if (alive && loaded.length) setFiles(prev => (prev.length ? prev : loaded))
    })()
    return () => {
      alive = false
    }
  }, [shareContext])

  useEffect(() => startSecretsRegistrySync(setRegistrySync), [])

  useEffect(() => {
    if (autoConnected.current) return
    // A chain session is a plain request and can start on mount. A passkey
    // prompt needs the user's gesture, so the standalone desk waits for the
    // Connect button instead of opening an authenticator prompt unprompted.
    const chainReady = !!(stGetString('gistory_chain_id') && stGetString('gistory_write_secret'))
    if (!chainReady) return
    autoConnected.current = true
    // The enrollment is an external request; its setState calls land after the
    // effect body has returned.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void connect()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-time chain enrollment only
  }, [])

  function expireSession() {
    saveSecretsToken(null)
    commitToken('')
    setSubject('')
    setIssuedLinkCode(null)
    setLinkCodeInput('')
    setTurnstileToken('')
    setAccountError(null)
    setDeskNotice(null)
    setPasswordEdit(null)
    setNewPassword('')
    setConnectError('Your secrets session expired. Connect again.')
  }

  async function refreshQuota(current: string) {
    try {
      const quota = await fetchQuota(current)
      // A connect can change the account while this request is in flight.
      // Applying the old account's quota would relabel the new session.
      if (!mountedRef.current || current !== tokenRef.current) return
      setSubject(quota.subject)
      setTier(quota.tier)
      setLimits(quota.limits)
      setUsage(quota.usage)
    } catch (err) {
      if (!mountedRef.current || current !== tokenRef.current) return
      if (err instanceof SecretsError && err.status === 401) expireSession()
      /* otherwise quota is informational; the next refresh catches up */
    }
  }

  async function addPasskey() {
    if (!token || accountBusy) return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const options = await passkeyRegisterOptions({ linkToken: token })
      const credential = await createPasskeyCredential(options.options)
      const session = await passkeyRegisterVerify({
        challengeId: options.challengeId,
        credential,
        linkToken: token,
      })
      storePasskeyCredentialId(session.credentialId)
      notifyDesk('Passkey added to this account. It can sign in on this device.')
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not add a passkey')
    } finally {
      setAccountBusy(false)
    }
  }

  async function createLinkCode() {
    if (!token || accountBusy) return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const issued = await passkeyLinkCode(token)
      setIssuedLinkCode(issued)
      notifyDesk('Link code ready. It works once and expires in five minutes.')
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not create a link code')
    } finally {
      setAccountBusy(false)
    }
  }

  async function linkLegacySubject() {
    if (!token || accountBusy) return
    setAccountBusy(true)
    setAccountError(null)
    try {
      const issued = await enrollWithPasskey(turnstileToken, proCode, linkCodeInput.trim())
      const linked = await linkLegacySecrets(issued.token, token)
      saveSecretsToken(issued.token)
      commitToken(issued.token)
      setSubject(linked.subject)
      setTier(issued.tier)
      setLimits(issued.limits)
      setIssuedLinkCode(null)
      setLinkCodeInput('')
      setTurnstileToken('')
      notifyDesk(
        linked.moved.tokens === 0
          ? 'This device is already linked to the passkey account.'
          : `Moved ${linked.moved.secrets} secret${linked.moved.secrets === 1 ? '' : 's'} and this device's usage into the passkey account.`,
      )
      void refreshQuota(issued.token)
    } catch (err) {
      setAccountError(err instanceof Error ? err.message : 'Could not link this device')
    } finally {
      setAccountBusy(false)
    }
  }

  async function refreshStatuses(silent = false) {
    const current = recordsRef.current
    // Read the live ref, not the render's `token`: a stale request's finally
    // may retry this function after the account has changed.
    const requestToken = tokenRef.current
    if (!mountedRef.current || !requestToken || current.length === 0 || refreshBusyRef.current) return
    pendingStatusRefreshRef.current = false
    refreshBusyRef.current = true
    if (!silent) setRefreshing(true)
    try {
      const remote = await fetchSecretStatus(
        requestToken,
        current.map(record => record.id),
      )
      // A 401 from the account this request started with must not expire a
      // newer session, and its rows must not overwrite the new account's desk.
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      const byId = new Map(remote.map(row => [String(row.id), row]))
      let changed = false
      const transitions: string[] = []
      // Re-read after the await: a delete, create, password edit, or merge can
      // land while the status request is in flight. Mapping the captured list
      // would resurrect a deleted record or discard a newer one.
      const next = recordsRef.current.map(record => {
        const row = byId.get(record.id)
        if (!row) return record
        const status = String(row.status) as SecretRecord['status']
        const updated: SecretRecord = {
          ...record,
          status,
          version: Number(row.version) || record.version,
          size: row.size == null ? record.size : Number(row.size),
          expiresAt: row.expiresAt == null ? record.expiresAt : Number(row.expiresAt),
          passwordRequired:
            typeof row.passwordRequired === 'boolean' ? row.passwordRequired : record.passwordRequired,
          claimedAt: row.claimedAt == null ? record.claimedAt : Number(row.claimedAt),
          claimIp: String(row.claimIp || record.claimIp || ''),
          claimUa: String(row.claimUa || record.claimUa || ''),
          claimCountry: String(row.claimCountry || record.claimCountry || ''),
          views: Number(row.views) || 0,
          updatedAt: Date.now(),
        }
        if (updated.status !== record.status) {
          transitions.push(`${record.label || 'A secret'} is now ${statusLabel(updated.status)}`)
        }
        if (
          updated.status !== record.status ||
          updated.version !== record.version ||
          updated.size !== record.size ||
          updated.expiresAt !== record.expiresAt ||
          updated.passwordRequired !== record.passwordRequired ||
          updated.claimedAt !== record.claimedAt ||
          updated.claimIp !== record.claimIp ||
          updated.claimUa !== record.claimUa ||
          updated.claimCountry !== record.claimCountry ||
          updated.views !== record.views
        ) {
          changed = true
        }
        return updated
      })
      if (changed) {
        saveSecretRegistry(next)
        commitRecords(next)
      }
      if (transitions.length === 1) setStatusNotice(transitions[0])
      else if (transitions.length > 1) {
        setStatusNotice(
          `${transitions.length} secrets changed status: ${transitions.slice(0, 3).join('; ')}${transitions.length > 3 ? '; …' : ''}`,
        )
      }
      setStatusCheckedAt(Date.now())
      setStatusError(null)
      await refreshQuota(requestToken)
    } catch (err) {
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      if (err instanceof SecretsError && err.status === 401) expireSession()
      else setStatusError('Could not check secret status. Showing the last known state.')
    } finally {
      refreshBusyRef.current = false
      if (!silent) setRefreshing(false)
      // A token change while this request was in flight made the new token's
      // effect skip on the busy gate. Run that pass now that the gate is free.
      if (pendingStatusRefreshRef.current && mountedRef.current && tokenRef.current) {
        pendingStatusRefreshRef.current = false
        void refreshStatusesRef.current(true)
      }
    }
  }

  useEffect(() => {
    refreshStatusesRef.current = refreshStatuses
    recordsRef.current = records
  })

  useEffect(() => {
    const onOnline = () => {
      void refreshStatusesRef.current(true)
    }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])

  // Hydration finishes after mount; the token effect above ran while the
  // registry was still empty, so this is what gives the first live status
  // pass once records are actually loaded.
  useEffect(() => {
    if (token && records.length > 0) void refreshStatusesRef.current(true)
  }, [token, records.length])

  useEffect(() => {
    if (!token || records.length === 0) return
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') void refreshStatusesRef.current(true)
    }
    const interval = window.setInterval(refreshIfVisible, statusRefreshMs(records.length))
    document.addEventListener('visibilitychange', refreshIfVisible)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshIfVisible)
    }
  }, [token, records.length])

  useEffect(() => {
    if (!token) return
    if (refreshBusyRef.current) {
      pendingStatusRefreshRef.current = true
      return
    }
    void refreshStatuses()
    void refreshQuota(token)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // The password editor is a modal with autofocus inside it; Escape must close
  // it even though the overlay itself is not the focused element.
  useEffect(() => {
    if (!passwordEdit) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !passwordSaving) setPasswordEdit(null)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [passwordEdit, passwordSaving])

  async function handleCreate() {
    if (!token || creatingRef.current) {
      if (!token) setCreateError('Connect to the secrets relay first.')
      return
    }
    const requestToken = token
    creatingRef.current = true
    setCreating(true)
    setCreateError(null)
    setCreatedUrl(null)
    setDeskNotice(null)
    setPasswordEdit(null)
    setNewPassword('')
    try {
      const textBytes = new TextEncoder().encode(text).length
      if (textBytes > limits.textBytes) {
        throw new SecretsError('too_large', 'Text is larger than your plan allows')
      }
      if (files.length > limits.images) {
        throw new SecretsError('too_many_images', `Your plan allows ${limits.images} images`)
      }
      let total = textBytes
      const images: SecretPayload['images'] = []
      for (const file of files) {
        if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
          throw new SecretsError('bad_image', 'Use PNG, JPEG, WebP, or GIF images (SVG is not safe)')
        }
        if (file.size > limits.imageBytes) {
          throw new SecretsError('too_large', `${file.name} is larger than your plan allows`)
        }
        const normalized = await normalizeSecretImage(file)
        if (normalized.bytes.byteLength > limits.imageBytes) {
          throw new SecretsError('too_large', `${file.name} is larger than your plan allows`)
        }
        total += normalized.bytes.byteLength
        if (total > limits.totalBytes) {
          throw new SecretsError('too_large', 'This secret is larger than your plan allows')
        }
        images.push(normalized)
      }
      const payload: SecretPayload = { text, images }

      const created = await createSecret({
        token: requestToken,
        payload,
        password: password || undefined,
        expiresAt: Date.now() + expiry,
        origin: window.location.origin,
      })
      const parts = parseSecretUrl(created.url)
      const record: SecretRecord = {
        id: created.id,
        urlKey: parts.urlKey,
        fileKey: fileKeyToBase64Url(created.fileKey),
        label: labelFor(text, images.length),
        createdAt: Date.now(),
        expiresAt: created.expiresAt,
        passwordRequired: Boolean(password),
        version: created.version,
        size: created.size,
        status: 'active',
        views: 0,
        updatedAt: Date.now(),
        threadId: shareContext.threadId || undefined,
        messageId: shareContext.messageId || undefined,
        threadName: contextName || undefined,
      }
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      commitRecords(upsertSecretRecord(record))
      setCreatedUrl(created.url)
      setText('')
      setFiles([])
      if (fileInputRef.current) fileInputRef.current.value = ''
      setPassword('')
      setShowPassword(false)
      setExpiry(DEFAULT_EXPIRY_MS)
      await refreshQuota(requestToken)
    } catch (err) {
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      if (err instanceof SecretsError && err.status === 401) {
        expireSession()
        return
      }
      setCreateError(err instanceof Error ? err.message : 'Could not create the secret')
    } finally {
      creatingRef.current = false
      setCreating(false)
    }
  }

  async function copyLink(record: SecretRecord) {
    const url = buildSecretUrl(window.location.origin, record.id, record.urlKey, record.passwordRequired)
    const copied = await copyText(url)
    if (!mountedRef.current) return
    if (!copied) {
      notifyDesk('Could not copy the link. Clipboard access is blocked in this browser.', true)
      return
    }
    setDeskNotice(null)
    setCopiedId(record.id)
    if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      if (mountedRef.current) setCopiedId(null)
    }, 1600)
  }

  function openPasswordEditor(record: SecretRecord) {
    setDeskNotice(null)
    if (createdInactive) setCreatedUrl(null)
    setPasswordEdit(record)
    setNewPassword('')
    setShowNewPassword(false)
    setPasswordError(null)
  }

  async function handleSavePassword() {
    const edit = passwordEdit
      ? records.find(record => record.id === passwordEdit.id && record.status === 'active') ?? null
      : null
    if (!edit || passwordSavingRef.current) return
    const requestToken = token
    passwordSavingRef.current = true
    setPasswordSaving(true)
    setPasswordError(null)
    try {
      const version = await changeSecretPassword({
        token: requestToken,
        id: edit.id,
        urlKey: edit.urlKey,
        fileKey: fileKeyFromBase64Url(edit.fileKey),
        password: newPassword || undefined,
        version: edit.version,
      })
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      const updated: SecretRecord = {
        ...edit,
        version,
        passwordRequired: Boolean(newPassword),
        updatedAt: Date.now(),
      }
      commitRecords(upsertSecretRecord(updated))
      if (createdUrl && createdUrl.includes(updated.id)) {
        setCreatedUrl(
          buildSecretUrl(
            window.location.origin,
            updated.id,
            updated.urlKey,
            updated.passwordRequired,
          ),
        )
      }
      setPasswordEdit(null)
      setNewPassword('')
    } catch (err) {
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      if (err instanceof SecretsError && err.status === 401) {
        expireSession()
        return
      }
      if (err instanceof SecretsError && (err.status === 410 || err.status === 404)) {
        setPasswordEdit(null)
        setNewPassword('')
        notifyDesk('That secret is no longer available, so its password cannot be changed.', true)
        return
      }
      if (err instanceof SecretsError && err.status === 409) {
        setPasswordError('This secret changed on another device. Refreshing the list.')
        await refreshStatuses()
        if (!mountedRef.current || requestToken !== tokenRef.current) return
        const fresh = loadSecretRegistry().find(record => record.id === edit.id)
        if (fresh) setPasswordEdit(fresh)
      } else {
        setPasswordError(err instanceof Error ? err.message : 'Could not change the password')
      }
    } finally {
      passwordSavingRef.current = false
      setPasswordSaving(false)
    }
  }

  function askRevoke(record: SecretRecord) {
    setDeskNotice(null)
    setPasswordEdit(null)
    setDeskAction({ kind: 'revoke', record })
  }

  function askDelete(record: SecretRecord) {
    setDeskNotice(null)
    setPasswordEdit(null)
    setDeskAction({ kind: 'delete', record })
  }

  async function handleRevoke(record: SecretRecord) {
    const requestToken = token
    try {
      await revokeSecret(requestToken, record.id)
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      commitRecords(markSecretRevoked(record.id))
      if (createdUrl?.includes(record.id)) setCreatedUrl(null)
      await refreshQuota(requestToken)
    } catch (err) {
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      if (err instanceof SecretsError && err.status === 401) {
        expireSession()
        return
      }
      notifyDesk(err instanceof Error ? err.message : 'Could not revoke the secret', true)
    }
  }

  async function handleDelete(record: SecretRecord) {
    const requestToken = token
    try {
      await deleteSecretRecord(requestToken, record.id)
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      commitRecords(removeSecretRecord(record.id))
      if (createdUrl?.includes(record.id)) setCreatedUrl(null)
      await refreshQuota(requestToken)
    } catch (err) {
      if (!mountedRef.current || requestToken !== tokenRef.current) return
      if (err instanceof SecretsError && err.status === 401) {
        expireSession()
        return
      }
      notifyDesk(err instanceof Error ? err.message : 'Could not delete the record', true)
    }
  }

  async function confirmDeskAction() {
    const action = deskAction
    if (!action || deskActionBusy) return
    setDeskActionBusy(true)
    try {
      if (action.kind === 'revoke') await handleRevoke(action.record)
      else await handleDelete(action.record)
    } finally {
      setDeskActionBusy(false)
      setDeskAction(null)
    }
  }

  async function refreshPlan() {
    const requestToken = tokenRef.current
    if (!requestToken) return
    if (refreshBusyRef.current) {
      pendingStatusRefreshRef.current = true
      await refreshQuota(requestToken)
      return
    }
    setRefreshing(true)
    try {
      // With records, refreshStatuses refreshes quota after it maps statuses.
      if (recordsRef.current.length === 0) await refreshQuota(requestToken)
      await refreshStatuses()
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }

  async function applyProCode() {
    const code = proCode.trim()
    if (!code) return
    if (token) {
      const requestToken = token
      try {
        const upgraded = await upgradeEntitlement(requestToken, code)
        if (!mountedRef.current || requestToken !== tokenRef.current) return
        setTier(upgraded.tier)
        setLimits(upgraded.limits)
        setConnectError(null)
        await refreshQuota(requestToken)
      } catch (err) {
        if (!mountedRef.current || requestToken !== tokenRef.current) return
        if (err instanceof SecretsError && err.status === 401) {
          expireSession()
          return
        }
        setConnectError(err instanceof Error ? err.message : 'Could not apply the pro code')
      }
      return
    }
    await connect(code)
  }

  const statusCounts: Record<StatusFilter, number> = {
    all: records.length,
    active: records.filter(record => record.status === 'active').length,
    claimed: records.filter(record => record.status === 'claimed').length,
    expired: records.filter(record => record.status === 'expired').length,
    revoked: records.filter(record => record.status === 'revoked').length,
  }
  const filteredRecords = records.filter(record => {
    if (filterThreadId && record.threadId !== filterThreadId) return false
    if (statusFilter !== 'all' && record.status !== statusFilter) return false
    return true
  })
  const createdRecord = createdUrl ? records.find(record => createdUrl.includes(record.id)) : null
  const createdInactive = Boolean(createdUrl && (!createdRecord || createdRecord.status !== 'active'))
  const passwordEditRecord = passwordEdit
    ? records.find(record => record.id === passwordEdit.id && record.status === 'active') ?? null
    : null
  // Tie the trap to the modal that actually rendered, not to the request: an
  // inactive record leaves passwordEdit set while showing no dialog.
  const passwordDialogRef = useDialogFocus<HTMLDivElement>(Boolean(passwordEditRecord), { initialFocusRef: passwordInputRef })
  const statusTabs: { key: StatusFilter; label: string }[] = [
    { key: 'active', label: 'Active' },
    { key: 'claimed', label: 'Revealed' },
    { key: 'expired', label: 'Expired' },
    { key: 'revoked', label: 'Revoked' },
    { key: 'all', label: 'All' },
  ]

  return (
    <div className={embedded ? 'secrets-page embedded' : 'secrets-page'}>
      {!embedded && (
        <header className="secrets-header">
          <a className="share-brand" href="/" aria-label="Gistory home">
            Gistory
          </a>
          <a className="btn btn-secondary" href="/#/">
            Open the app
          </a>
        </header>
      )}

      <section className="secrets-hero">
        <h1>One-time secrets</h1>
        <p>
          Share text or images through a link that works once. The relay stores ciphertext; the URL
          key stays in the link fragment and never reaches the server.
        </p>
      </section>

      {!token && (
        <section className="secrets-card">
          <h2>Connect</h2>
          <p className="secrets-muted">
            No email or profile account. A sync chain uses its write secret; a standalone browser
            connects with a passkey, so the relay stores the public key and credential
            metadata, never the private key. Read the{' '}
            <a href="/security/">security model and audits</a>.
          </p>
          <label className="secrets-field">
            <span>
              Link code <span className="secrets-muted">(optional, from another device)</span>
            </span>
            <input
              value={linkCodeInput}
              onChange={event => setLinkCodeInput(event.target.value)}
              placeholder="Paste a one-time link code"
              autoComplete="one-time-code"
            />
          </label>
          <TurnstileGate onToken={setTurnstileToken} />
          {connecting && (
            <p className="secrets-inline">
              <Loader2 size={16} className="spin" aria-hidden="true" /> Connecting…
            </p>
          )}
          {connectError && (
            <p className="secrets-inline bad" role="alert">
              <AlertTriangle size={16} aria-hidden="true" /> {connectError}
            </p>
          )}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void connect('', turnstileToken, linkCodeInput)}
            disabled={
              connecting ||
              (Boolean(TURNSTILE_SITE_KEY) &&
                !turnstileToken &&
                !linkCodeInput.trim() &&
                !storedPasskeyCredentialId())
            }
          >
            Connect
          </button>
        </section>
      )}

      {token && (
        <>
          {subject.startsWith('device:') && (
            <section className="secrets-card">
              <h2>Use a passkey</h2>
              <p className="secrets-muted">
                This browser has a legacy device session. Link it to a passkey to keep these
                secrets and this device&apos;s quota when the old token expires. Enter a link code
                to join an existing account, or leave it empty to create a new one.
              </p>
              <label className="secrets-field">
                <span>
                  Link code <span className="secrets-muted">(optional, from another device)</span>
                </span>
                <input
                  value={linkCodeInput}
                  onChange={event => setLinkCodeInput(event.target.value)}
                  placeholder="Paste a one-time link code"
                  autoComplete="one-time-code"
                />
              </label>
              <TurnstileGate onToken={setTurnstileToken} />
              {accountError && (
                <p className="secrets-inline bad" role="alert">
                  <AlertTriangle size={16} aria-hidden="true" /> {accountError}
                </p>
              )}
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void linkLegacySubject()}
                disabled={
                  accountBusy ||
                  !passkeySupported() ||
                  (Boolean(TURNSTILE_SITE_KEY) &&
                    !turnstileToken &&
                    !storedPasskeyCredentialId() &&
                    !linkCodeInput.trim())
                }
              >
                {accountBusy ? (
                  <>
                    <Loader2 size={16} className="spin" aria-hidden="true" /> Linking…
                  </>
                ) : (
                  <>
                    <KeyRound size={16} aria-hidden="true" /> Link to a passkey
                  </>
                )}
              </button>
            </section>
          )}

          {subject.startsWith('passkey:') && (
            <section className="secrets-card">
              <h2>Passkeys</h2>
              <p className="secrets-muted">
                Add another passkey to this account, or create a one-time code to add one on
                another device.
              </p>
              {accountError && (
                <p className="secrets-inline bad" role="alert">
                  <AlertTriangle size={16} aria-hidden="true" /> {accountError}
                </p>
              )}
              <div className="secrets-created-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => void addPasskey()}
                  disabled={accountBusy || !passkeySupported()}
                >
                  <KeyRound size={14} aria-hidden="true" /> Add a passkey
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => void createLinkCode()}
                  disabled={accountBusy}
                >
                  <LinkIcon size={14} aria-hidden="true" /> Create link code
                </button>
              </div>
              {issuedLinkCode && (
                <div className="secrets-created">
                  <p>
                    <ShieldCheck size={16} aria-hidden="true" /> Link code (one use, five minutes):
                  </p>
                  <div className="secrets-link-row">
                    <input readOnly value={issuedLinkCode.code} aria-label="One-time passkey link code" />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        void copyText(issuedLinkCode.code).then(ok => {
                          if (!ok) notifyDesk('Could not copy the link code. Clipboard access is blocked in this browser.', true)
                        })
                      }}
                    >
                      <Copy size={16} aria-hidden="true" /> Copy
                    </button>
                  </div>
                  <p className="secrets-muted">
                    Expires {new Date(issuedLinkCode.expiresAt).toLocaleTimeString()}.
                  </p>
                </div>
              )}
            </section>
          )}

          <section className="secrets-card">
            <div className="secrets-card-head">
              <h2>Create a secret</h2>
              <span className={`secret-tier ${tier}`}>{tier}</span>
            </div>
            <p className="secrets-muted">
              {usage.activeSecrets ?? 0} of {limits.activeSecrets} active ·{' '}
              {formatBytes(usage.activeBytes ?? 0)} of {formatBytes(limits.activeBytes)} stored ·{' '}
              {limits.images} images max · {Math.round(limits.totalBytes / (1024 * 1024))} MiB per
              secret
            </p>

            <label className="secrets-field">
              <span>Text</span>
              <textarea
                value={text}
                onChange={event => setText(event.target.value)}
                placeholder="Paste the secret text here"
                rows={5}
              />
            </label>

            <label className="secrets-field">
              <span>
                Images <span className="secrets-muted">(optional)</span>
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                onChange={event => setFiles(Array.from(event.target.files || []))}
              />
            </label>
            {files.length > 0 && (
              <p className="secrets-muted">
                <ImageIcon size={14} aria-hidden="true" /> {files.map(file => file.name).join(', ')}
              </p>
            )}

            <label className="secrets-field">
              <span>
                Password <span className="secrets-muted">(optional)</span>
              </span>
              <div className="secrets-password-row">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  autoComplete="new-password"
                  onChange={event => setPassword(event.target.value)}
                  placeholder="Add a password"
                />
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setShowPassword(value => !value)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
            </label>

            <label className="secrets-field">
              <span>Expires</span>
              <select value={expiry} onChange={event => setExpiry(Number(event.target.value))}>
                {EXPIRY_OPTIONS.map(option => (
                  <option key={option.label} value={option.ms}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            {createError && (
              <p className="secrets-inline bad" role="alert">
                <AlertTriangle size={16} aria-hidden="true" /> {createError}
              </p>
            )}

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleCreate()}
              disabled={creating || (!text.trim() && files.length === 0)}
            >
              {creating ? (
                <>
                  <Loader2 size={16} className="spin" aria-hidden="true" /> Creating…
                </>
              ) : (
                <>
                  <Lock size={16} aria-hidden="true" /> Create one-time link
                </>
              )}
            </button>

            {createdUrl && createdRecord?.status === 'active' && (
              <div className="secrets-created">
                <p>
                  <ShieldCheck size={16} aria-hidden="true" /> Created. Copy the link now - the key is
                  not stored on the relay.
                </p>
                <div className="secrets-link-row">
                  <input readOnly value={createdUrl} aria-label="New secret link" />
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      void copyText(createdUrl).then(ok => {
                        if (!ok) notifyDesk('Could not copy the link. Clipboard access is blocked in this browser.', true)
                      })
                    }}
                  >
                    <Copy size={16} aria-hidden="true" /> Copy
                  </button>
                </div>
                <div className="secrets-qr">
                  <QRCodeSVG
                    value={createdUrl}
                    size={144}
                    bgColor="#ffffff"
                    fgColor="#111111"
                    level="M"
                    marginSize={2}
                    title="QR code for the one-time secret link"
                  />
                  <span className="secrets-muted">
                    Scan to open. The URL key stays in the fragment and never reaches the relay.
                  </span>
                </div>
                {shareContext.threadId && (
                  <p className="secrets-muted">
                    <Share2 size={13} aria-hidden="true" /> Attached to{' '}
                    {contextName || 'the selected thread'}
                    {shareContext.messageId ? ' · message snapshot' : ''}
                  </p>
                )}
                {createdRecord && createdRecord.status === 'active' && (
                  <div className="secrets-created-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => openPasswordEditor(createdRecord)}
                    >
                      <KeyRound size={14} aria-hidden="true" /> Change password
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-small danger"
                      onClick={() => void handleRevoke(createdRecord)}
                    >
                      <X size={14} aria-hidden="true" /> Revoke
                    </button>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="secrets-card">
            <div className="secrets-card-head">
              <h2>Plan</h2>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void refreshPlan()}
                disabled={refreshing}
              >
                <RefreshCw size={15} className={refreshing ? 'spin' : ''} aria-hidden="true" /> Refresh
              </button>
            </div>
            <p className="secrets-muted">
              {tier === 'pro'
                ? 'Pro limits are active.'
                : 'Free limits are active. Apply a pro code if you have one.'}
            </p>
            {tier !== 'pro' && (
              <div className="secrets-link-row">
                <input
                  value={proCode}
                  onChange={event => setProCode(event.target.value)}
                  placeholder="Pro code"
                  aria-label="Pro code"
                />
                <button type="button" className="btn btn-secondary" onClick={() => void applyProCode()}>
                  Apply
                </button>
              </div>
            )}
            {connectError && (
              <p className="secrets-inline bad" role="alert">
                <AlertTriangle size={16} aria-hidden="true" /> {connectError}
              </p>
            )}
          </section>

          <section className="secrets-card">
            <div className="secrets-card-head">
              <h2>Your secrets</h2>
              <span className="secrets-muted">{records.length} total</span>
            </div>
            <p className="secrets-muted" aria-live="polite">
              {registrySync === 'synced'
                ? 'Creator registry is shared with your sync chain.'
                : registrySync === 'syncing'
                  ? 'Syncing the creator registry…'
                  : registrySync === 'error'
                      ? 'Creator registry sync is unavailable; changes are saved on this device.'
                      : 'Local registry. Enable sync to manage the same secrets from every device.'}
            </p>
            {deskNotice && (
              <p
                className={`secrets-inline${deskNoticeBad ? ' bad' : ' ok'}`}
                role={deskNoticeBad ? 'alert' : 'status'}
              >
                {deskNoticeBad ? (
                  <AlertTriangle size={16} aria-hidden="true" />
                ) : (
                  <ShieldCheck size={16} aria-hidden="true" />
                )}{' '}
                {deskNotice}
              </p>
            )}
            {statusNotice && (
              <p className="secrets-inline" role="status">
                <ShieldCheck size={16} aria-hidden="true" /> {statusNotice}
              </p>
            )}
            {statusError && (
              <p className="secrets-inline bad" role="status">
                <AlertTriangle size={16} aria-hidden="true" /> {statusError}
                {statusCheckedAt ? ` Last checked ${formatAgo(statusCheckedAt)}.` : ''}
              </p>
            )}
            {createdInactive && (
              <p className="secrets-inline bad" role="alert">
                <AlertTriangle size={16} aria-hidden="true" /> That link is no longer active, so its
                copy and QR panel was cleared.
              </p>
            )}
            {passwordEdit && !passwordEditRecord && (
              <p className="secrets-inline bad" role="alert">
                <AlertTriangle size={16} aria-hidden="true" /> That secret is no longer active, so its
                password cannot be changed.
              </p>
            )}
            {filterThreadId && (
              <div className="secrets-context">
                <span>
                  <Share2 size={14} aria-hidden="true" /> Showing secrets attached to{' '}
                  {contextName || 'this thread'}
                </span>
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => setFilterThreadId('')}
                >
                  Show all
                </button>
              </div>
            )}
            <div className="secrets-tabs" role="tablist" aria-label="Filter secrets by status">
              {statusTabs.map(tab => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.key}
                  className={`secrets-tab${statusFilter === tab.key ? ' active' : ''}`}
                  onClick={() => setStatusFilter(tab.key)}
                >
                  {tab.label} <span>{statusCounts[tab.key]}</span>
                </button>
              ))}
            </div>
            {filteredRecords.length === 0 && (
              <p className="secrets-muted">
                {records.length === 0
                  ? 'No secrets yet.'
                  : 'No secrets match this filter.'}
              </p>
            )}
            <div className="secrets-list">
              {filteredRecords.map(record => (
                <article key={record.id} className="secret-row">
                  <div className="secret-row-main">
                    <div className="secret-row-title">
                      <span className={statusClass(record.status)}>{statusLabel(record.status)}</span>
                      <strong>{record.label}</strong>
                    </div>
                    <div className="secret-row-meta">
                      <span>
                        <Clock size={13} aria-hidden="true" /> created{' '}
                        {new Date(record.createdAt).toLocaleString()}
                      </span>
                      <span>{expiryLabel(record)}</span>
                      {record.passwordRequired && (
                        <span>
                          <KeyRound size={13} aria-hidden="true" /> password
                        </span>
                      )}
                      {record.size != null && <span>{formatBytes(record.size)} · v{record.version}</span>}
                      <span>{record.views ?? (record.claimedAt ? 1 : 0)} views</span>
                      {record.threadId && (
                        <a className="secret-context-link" href={contextLink(record) || undefined}>
                          <Share2 size={12} aria-hidden="true" /> {record.threadName || 'Open thread'}
                        </a>
                      )}
                    </div>
                    {record.claimedAt && (
                      <div className="secret-row-meta claim">
                        <span>
                          revealed {new Date(record.claimedAt).toLocaleString()}
                          {record.claimIp ? ` from ${record.claimIp}` : ''}
                          {record.claimCountry ? ` (${record.claimCountry})` : ''}
                        </span>
                        {record.claimUa && <span className="secret-ua">{record.claimUa}</span>}
                      </div>
                    )}
                  </div>
                  <div className="secret-row-actions">
                    {record.status === 'active' && (
                      <>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => void copyLink(record)}
                          title="Copy link"
                        >
                          {copiedId === record.id ? <Check size={15} aria-hidden="true" /> : <LinkIcon size={15} aria-hidden="true" />}
                          {copiedId === record.id ? 'Copied' : 'Link'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => openPasswordEditor(record)}
                        >
                          <KeyRound size={15} aria-hidden="true" /> Password
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => askRevoke(record)}
                        >
                          <X size={15} aria-hidden="true" /> Revoke
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary danger"
                      onClick={() => askDelete(record)}
                    >
                      <Trash2 size={15} aria-hidden="true" /> Delete
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        </>
      )}

      {deskAction && (
        <ConfirmDialog
          open
          title={deskAction.kind === 'revoke' ? 'Revoke secret?' : 'Delete secret?'}
          message={deskAction.kind === 'revoke'
            ? `Revoke "${deskAction.record.label || 'this secret'}"? The payload is deleted and the link stops working.`
            : `Delete "${deskAction.record.label || 'this secret'}" and its record? This cannot be undone.`}
          confirmLabel={deskAction.kind === 'revoke' ? 'Revoke' : 'Delete'}
          destructive
          busy={deskActionBusy}
          onConfirm={confirmDeskAction}
          onCancel={() => { if (!deskActionBusy) setDeskAction(null) }}
        />
      )}

      {passwordEditRecord && (
        <div className="secrets-modal-overlay" role="presentation">
          <div
            ref={passwordDialogRef}
            className="secrets-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="secret-password-title"
          >
            <h2 id="secret-password-title">Change password</h2>
            <p className="secrets-muted">
              Leave the field blank to remove the password. The payload is not re-encrypted; only the
              wrapped file key changes.
            </p>
            <label className="secrets-field">
              <span>New password</span>
              <div className="secrets-password-row">
                <input
                  ref={passwordInputRef}
                  type={showNewPassword ? 'text' : 'password'}
                  value={newPassword}
                  autoComplete="new-password"
                  onChange={event => setNewPassword(event.target.value)}
                  placeholder="Blank removes the password"
                  autoFocus
                />
                <button
                  type="button"
                  className="btn-icon"
                  onClick={() => setShowNewPassword(value => !value)}
                  aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                >
                  {showNewPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                </button>
              </div>
            </label>
            {passwordError && (
              <p className="secrets-inline bad" role="alert">
                <AlertTriangle size={16} aria-hidden="true" /> {passwordError}
              </p>
            )}
            <div className="secrets-modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setPasswordEdit(null)}
                disabled={passwordSaving}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleSavePassword()}
                disabled={passwordSaving}
              >
                {passwordSaving ? (
                  <>
                    <Loader2 size={16} className="spin" aria-hidden="true" /> Saving…
                  </>
                ) : (
                  'Save password'
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {!embedded && (
        <footer className="share-footer">
          <a href="/privacy/">Privacy</a>
          <span aria-hidden="true">·</span>
          <a href="/security/">Security</a>
          <span aria-hidden="true">·</span>
          <a href="/terms/">Terms</a>
          <span aria-hidden="true">·</span>
          <a href="/">Gistory</a>
        </footer>
      )}
    </div>
  )
}
