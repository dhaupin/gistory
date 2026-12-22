// Public one-time-secret page: /s/<id>#k=<url-key>
//
// The key lives in the fragment and is never sent to the server. The page is
// deliberately outside the app shell so a recipient needs no account and no
// local library.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Copy, Download, Eye, EyeOff, Loader2, Lock } from 'lucide-react'
import {
  SecretsError,
  fetchSecretKey,
  newClaimId,
  parseSecretUrl,
  revealSecret,
  type SecretImage,
  type SecretPayload,
} from '../lib/secrets'
import { setNoIndexPage } from '../lib/page-meta'
import { copyText as copyToClipboard } from '../lib/clipboard'

const IDLE_LOCK_MS = 60_000
const PROBE_SLOW_MS = 5_000
// Browsers clamp longer setTimeout delays to 1ms; long self-hosted TTLs need
// chunked rechecks instead of one oversized timer.
const MAX_TIMER_MS = 2_147_483_647

function messageFor(error: SecretsError): string {
  if (error.code === 'wrong_password') return 'Wrong password. Try again.'
  if (error.code === 'password_required') return 'This secret needs a password.'
  if (error.status === 410) return 'This secret was already revealed, expired, or revoked.'
  if (error.status === 404) return 'This secret does not exist.'
  if (error.status === 403) return 'The link key or password is wrong.'
  if (error.status === 429) return 'Too many attempts. Wait a moment and try again.'
  if (error.status >= 500) return 'The relay could not return this secret. Try again shortly.'
  return error.message || 'Could not reveal this secret.'
}

function imageExtension(image: SecretImage): string {
  if (image.mime === 'image/jpeg') return 'jpg'
  if (image.mime === 'image/webp') return 'webp'
  if (image.mime === 'image/gif') return 'gif'
  if (image.mime === 'image/avif') return 'avif'
  return 'png'
}

function imageObjectUrls(images: SecretImage[]): string[] {
  if (typeof URL === 'undefined') return []
  return images.map(image => {
    try {
      const part = image.bytes.buffer.slice(
        image.bytes.byteOffset,
        image.bytes.byteOffset + image.bytes.byteLength,
      ) as ArrayBuffer
      return URL.createObjectURL(new Blob([part], { type: image.mime }))
    } catch {
      // A refused object URL must not turn a successful reveal into an error:
      // the secret is already claimed and cannot be fetched again.
      return ''
    }
  })
}

export default function SharePage() {
  const parts = useMemo(() => {
    if (typeof window === 'undefined') return null
    try {
      return parseSecretUrl(window.location.href)
    } catch {
      return null
    }
  }, [])

  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  // The `p=1` hint can be stale; it prompts early, but the server metadata
  // still decides whether a password is actually required.
  const [needsPassword, setNeedsPassword] = useState(() => Boolean(parts?.passwordRequired))
  // Probe the key endpoint before showing the form. It does not burn the
  // secret, and it is the only way to tell a live password prompt from one
  // whose secret was already revealed, expired, or revoked. Without it the
  // stale `p=1` hint showed a password box for a secret that was already gone.
  const [availability, setAvailability] = useState<'checking' | 'available'>(() =>
    parts ? 'checking' : 'available',
  )
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const [gone, setGone] = useState(false)
  const [status, setStatus] = useState<'idle' | 'loading' | 'revealed' | 'error'>('idle')
  const [payload, setPayload] = useState<SecretPayload | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [curtain, setCurtain] = useState(false)
  const [copied, setCopied] = useState(false)
  const [revealedAt, setRevealedAt] = useState<number | null>(null)
  const revealing = useRef(false)
  const revealedRef = useRef(false)
  const mountedRef = useRef(true)
  const copiedTimerRef = useRef<number | null>(null)
  const claimId = useRef(newClaimId())

  // Object URLs are built once, at reveal, and revoked on unmount. Creating
  // them during render lets StrictMode's simulated cleanup revoke URLs that
  // the remounted tree still renders.
  const [imageUrls, setImageUrls] = useState<string[]>([])
  const imageUrlsRef = useRef<string[]>([])
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current)
      imageUrlsRef.current.forEach(url => URL.revokeObjectURL(url))
    }
  }, [])

  useEffect(() => setNoIndexPage('One-time secret · Gistory'), [])

  useEffect(() => {
    if (!parts) return
    let cancelled = false
    // A slow relay must not hold the form hostage. Reveal re-checks the key
    // and the server enforces the claim, so showing the form early is safe.
    const slow = window.setTimeout(() => {
      if (!cancelled) setAvailability('available')
    }, PROBE_SLOW_MS)
    void fetchSecretKey(parts.id, 15_000)
      .then(info => {
        if (cancelled || revealedRef.current || revealing.current) return
        setNeedsPassword(info.passwordRequired)
        setExpiresAt(info.expiresAt)
        setAvailability('available')
      })
      .catch(err => {
        if (cancelled || revealedRef.current || revealing.current) return
        const secretError = err instanceof SecretsError ? err : new SecretsError('unknown', String(err))
        // A real relay refusal carries a JSON body. A dev server or a proxy
        // with no /api route answers 404 with HTML; that is not proof the
        // secret is gone, so let the reveal attempt speak for itself.
        const serverSaysGone =
          secretError.status === 410 ||
          (secretError.status === 404 && secretError.body != null)
        if (serverSaysGone) {
          setGone(true)
          setStatus('error')
          setError(messageFor(secretError))
        } else {
          setAvailability('available')
          if (secretError.status === 429) setError(messageFor(secretError))
        }
      })
      .finally(() => window.clearTimeout(slow))
    return () => {
      cancelled = true
      window.clearTimeout(slow)
    }
  }, [parts])

  useEffect(() => {
    if (!parts || gone || status === 'revealed' || expiresAt == null) return
    let timer = 0
    const check = () => {
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) {
        setGone(true)
        setStatus('error')
        setError('This secret expired before it was opened.')
        return
      }
      timer = window.setTimeout(check, Math.min(remaining, MAX_TIMER_MS))
    }
    check()
    return () => window.clearTimeout(timer)
  }, [expiresAt, gone, parts, status])

  useEffect(() => {
    if (status !== 'revealed' || curtain) return
    let timer = 0
    const arm = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => setCurtain(true), IDLE_LOCK_MS)
    }
    arm()
    window.addEventListener('pointerdown', arm)
    window.addEventListener('keydown', arm)
    window.addEventListener('touchstart', arm)
    return () => {
      if (timer) window.clearTimeout(timer)
      window.removeEventListener('pointerdown', arm)
      window.removeEventListener('keydown', arm)
      window.removeEventListener('touchstart', arm)
    }
  }, [status, curtain])

  useEffect(() => {
    const hide = () => setCurtain(true)
    const show = () => setCurtain(false)
    const visibility = () => setCurtain(document.visibilityState === 'hidden')
    window.addEventListener('blur', hide)
    window.addEventListener('focus', show)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('beforeprint', hide)
    window.addEventListener('afterprint', show)
    return () => {
      window.removeEventListener('blur', hide)
      window.removeEventListener('focus', show)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('beforeprint', hide)
      window.removeEventListener('afterprint', show)
    }
  }, [])

  async function handleReveal() {
    if (!parts || revealing.current) return
    revealing.current = true
    setStatus('loading')
    setError(null)
    try {
      const revealed = await revealSecret({
        id: parts.id,
        urlKey: parts.urlKey,
        password: password || undefined,
        claimId: claimId.current,
      })
      if (!mountedRef.current) return
      const urls = imageObjectUrls(revealed.payload.images)
      imageUrlsRef.current.forEach(url => URL.revokeObjectURL(url))
      imageUrlsRef.current = urls
      setImageUrls(urls)
      setPayload(revealed.payload)
      setRevealedAt(Date.now())
      revealedRef.current = true
      setStatus('revealed')
      setNeedsPassword(false)
      // The URL key is no longer useful: the claim consumed the link (the
      // relay keeps the bytes only for the retry lease).
      // Best effort: a sandboxed frame can refuse replaceState, and that must
      // not turn a successful reveal into an error that hides the content.
      try {
        window.history.replaceState({}, '', window.location.pathname)
      } catch {
        /* keep the fragment; the payload is already in memory */
      }
    } catch (err) {
      if (!mountedRef.current) return
      const secretError = err instanceof SecretsError ? err : new SecretsError('unknown', String(err))
      if (secretError.code === 'password_required' || secretError.code === 'wrong_password') {
        setNeedsPassword(true)
        setStatus('idle')
        setError(messageFor(secretError))
        return
      }
      if (secretError.status === 410 || (secretError.status === 404 && secretError.body != null)) {
        setGone(true)
      }
      setStatus('error')
      setError(messageFor(secretError))
    } finally {
      revealing.current = false
    }
  }

  async function handleCopy() {
    if (!payload?.text) return
    const copied = await copyToClipboard(payload.text)
    if (!mountedRef.current) return
    if (!copied) {
      setError('Could not copy. Clipboard access is blocked in this browser.')
      return
    }
    setError(null)
    setCopied(true)
    if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      copiedTimerRef.current = null
      if (mountedRef.current) setCopied(false)
    }, 1600)
  }

  function downloadImage(image: SecretImage, index: number) {
    const url = imageUrls[index]
    if (!url) return
    const link = document.createElement('a')
    link.href = url
    const fallback = `gistory-secret-${index + 1}.${imageExtension(image)}`
    link.download = (image.name || fallback).replace(/[\\/:*?"<>|]/g, '_')
    document.body.appendChild(link)
    link.click()
    link.remove()
  }

  return (
    <main className="share-page">
      <header className="share-header">
        <a className="share-brand" href="/" aria-label="Gistory home">
          Gistory
        </a>
        <span className="share-header-note">One-time secret</span>
      </header>

      <section className="share-card" aria-live="polite">
        {!parts && (
          <div className="share-error-block">
            <AlertTriangle size={28} aria-hidden="true" />
            <h1>This link is incomplete</h1>
            <p>
              A Gistory secret link carries its key after the <code>#</code>. Ask the sender to copy
              the whole link.
            </p>
          </div>
        )}

        {parts && availability === 'checking' && status !== 'error' && (
          <div className="share-intro">
            <Loader2 size={28} className="spin" aria-hidden="true" />
            <h1>Checking this secret…</h1>
            <p>Confirming it is still available. This does not use it up.</p>
          </div>
        )}

        {parts && availability === 'available' && status !== 'revealed' && status !== 'error' && (
          <>
            <div className="share-intro">
              <Lock size={28} aria-hidden="true" />
              <h1>A secret was shared with you</h1>
              <p>
                Opening this page does not use it up. Pressing <strong>Reveal once</strong>{' '}
                destroys it on the relay, so copy what you need after it appears.
              </p>
            </div>

            {expiresAt && (
              <p className="share-expiry">
                This secret expires {new Date(expiresAt).toLocaleString()}.
              </p>
            )}

            {needsPassword && (
              <label className="share-password">
                <span>Password</span>
                <div className="share-password-row">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    autoComplete="off"
                    onChange={event => setPassword(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter') void handleReveal()
                    }}
                    aria-label="Secret password"
                  />
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => setShowPassword(value => !value)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                  </button>
                </div>
              </label>
            )}

            {error && (
              <div className="share-inline-error" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="button"
              className="btn btn-primary share-reveal"
              onClick={() => void handleReveal()}
              disabled={status === 'loading'}
            >
              {status === 'loading' ? (
                <>
                  <Loader2 size={16} className="spin" aria-hidden="true" /> Revealing…
                </>
              ) : (
                'Reveal once'
              )}
            </button>
            <p className="share-warning">
              Do not close this tab until you have copied what you need.
            </p>
          </>
        )}

        {status === 'error' && error && (
          <div className="share-error-block">
            <AlertTriangle size={28} aria-hidden="true" />
            <h1>{gone ? 'This secret is no longer available' : 'Not available'}</h1>
            <p>{error}</p>
            <div className="share-error-actions">
              {parts && !gone && (
                <button type="button" className="btn btn-primary" onClick={() => void handleReveal()}>
                  Try again
                </button>
              )}
              <a className="btn btn-secondary" href="/">
                Open Gistory
              </a>
            </div>
          </div>
        )}

        {status === 'revealed' && payload && (
          <div
            className="share-content"
            onContextMenu={event => event.preventDefault()}
          >
            <div className="share-destroyed">
              <Check size={16} aria-hidden="true" />
              <span>Revealed. This secret is now destroyed on the relay.</span>
            </div>
            <p className="share-watermark">
              Secret {parts?.id.slice(0, 8)} · revealed{' '}
              {revealedAt ? new Date(revealedAt).toLocaleString() : 'now'}
            </p>
            {error && (
              <div className="share-inline-error" role="alert">
                <AlertTriangle size={16} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {payload.text && (
              <div className="share-text-wrap">
                <pre
                  className="share-text"
                  id="gistory-secret-value"
                  data-gistory-secret=""
                >{payload.text}</pre>
                <button type="button" className="btn btn-secondary" onClick={() => void handleCopy()}>
                  {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                  {copied ? 'Copied' : 'Copy text'}
                </button>
              </div>
            )}

            {payload.images.length > 0 && (
              <div className="share-images">
                {payload.images.map((image, index) => (
                  <figure key={`${image.name || 'image'}-${index}`} className="share-image">
                    {imageUrls[index]
                      ? <img src={imageUrls[index]} alt={image.name || `Secret image ${index + 1}`} />
                      : <span className="share-image-unavailable">This image could not be displayed here.</span>}
                    <figcaption>
                      <span>{image.name || `Image ${index + 1}`}</span>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => downloadImage(image, index)}
                      >
                        <Download size={14} aria-hidden="true" /> Save
                      </button>
                    </figcaption>
                  </figure>
                ))}
              </div>
            )}

            <p className="share-print-note">
              This secret is hidden in print. Copy it in the app if you need a paper record.
            </p>
          </div>
        )}
      </section>

      {curtain && status === 'revealed' && (
        <div className="share-curtain" role="status">
          <Lock size={22} aria-hidden="true" />
          <p>Content hidden while this window is not focused.</p>
          <button type="button" className="btn btn-secondary" onClick={() => setCurtain(false)}>
            Show again
          </button>
        </div>
      )}

      <footer className="share-footer">
        <a href="/privacy/">Privacy</a>
        <span aria-hidden="true">·</span>
        <a href="/security/">Security</a>
        <span aria-hidden="true">·</span>
        <a href="/terms/">Terms</a>
        <span aria-hidden="true">·</span>
        <a href="/">Gistory</a>
      </footer>
    </main>
  )
}
