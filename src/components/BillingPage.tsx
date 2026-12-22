// Billing desk: current plan, provider offers, checkout, portal, and manual
// codes. The surface reads the provider-neutral /api/billing contract, so a
// different gateway only changes the descriptor the page receives.

import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  CreditCard,
  ExternalLink,
  KeyRound,
  Link2,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import {
  FREE_PLAN_LIMITS,
  PLAN_OFFERS,
  PRO_PLAN_LIMITS,
  formatPlanAmount,
  type BillingPlanLimits,
  type PlanOffer,
} from '../lib/billing-plans'
import {
  BillingError,
  fetchBillingPlans,
  fetchBillingStatus,
  openBillingPortal,
  startBillingCheckout,
  type BillingPlansResponse,
  type BillingStatusResponse,
} from '../lib/billing'
import { sessionChain, upgradeEntitlement, SecretsError } from '../lib/secrets'
import { loadSecretsToken, saveSecretsToken } from '../lib/secrets-session'
import { stGetString } from '../sync/idb'
import { navigate } from '../lib/router'

const FALLBACK_PLANS: BillingPlansResponse = {
  mode: 'manual',
  adapter: 'manual',
  capabilities: ['manual'],
  events: [],
  plans: PLAN_OFFERS.filter(offer => !offer.founder),
}

const INTERVAL_LABEL: Record<PlanOffer['interval'], string> = {
  month: 'Monthly',
  year: 'Yearly',
  lifetime: 'One time',
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`
}

function formatDate(ts: number | null): string {
  if (!ts) return ''
  return new Date(ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

function shortChain(chainId: string): string {
  if (chainId.length <= 14) return chainId
  return `${chainId.slice(0, 8)}…${chainId.slice(-4)}`
}

function priceLabel(offer: PlanOffer, mode: BillingPlansResponse['mode']): string {
  if (offer.plan === 'free') return 'Free'
  const amount = formatPlanAmount(offer)
  if (amount) {
    return offer.interval === 'lifetime' ? amount : `${amount} / ${offer.interval === 'month' ? 'month' : 'year'}`
  }
  return mode === 'stripe' ? 'Price at checkout' : 'Operator-issued'
}

function limitRows(limits: BillingPlanLimits): Array<[string, string]> {
  return [
    ['Active one-time secrets', limits.secrets.activeSecrets.toLocaleString()],
    ['Creates per day', limits.secrets.createsPerDay.toLocaleString()],
    ['Each secret', formatBytes(limits.secrets.totalBytes)],
    ['Uploads per day', formatBytes(limits.secrets.bytesPerDay)],
    ['Attachment storage', formatBytes(limits.attachments.bytes)],
    ['Attachment rows', limits.attachments.rows.toLocaleString()],
  ]
}

function statusLabel(status: BillingStatusResponse | null): string {
  if (!status) return 'Not connected'
  if (status.tier === 'pro') {
    if (status.status === 'past_due') return 'Pro · past due'
    if (status.status === 'canceled') return 'Pro · ending'
    return 'Pro'
  }
  if (status.grantedPlan === 'pro') return 'Free · Pro grant ended'
  return 'Free'
}

export default function BillingPage({ checkoutState = '' }: { checkoutState?: string }) {
  const [token, setToken] = useState(loadSecretsToken)
  const [plans, setPlans] = useState<BillingPlansResponse>(FALLBACK_PLANS)
  const [status, setStatus] = useState<BillingStatusResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(() => {
    if (checkoutState === 'success') {
      return 'Checkout completed. The provider webhook updates the plan; refresh in a moment.'
    }
    if (checkoutState === 'cancelled') return 'Checkout was cancelled. Nothing was charged.'
    return null
  })
  const [code, setCode] = useState('')
  const [bindChain, setBindChain] = useState(true)
  const [chainId] = useState(() => stGetString('gistory_chain_id') || '')
  const booted = useRef(false)
  const bootToken = useRef(token)

  useEffect(() => {
    if (booted.current) return
    booted.current = true
    let cancelled = false

    async function boot() {
      try {
        const descriptor = await fetchBillingPlans()
        if (!cancelled) setPlans(descriptor)
      } catch {
        // The static catalog still renders when the relay is absent, so a
        // public/offline surface is never blank.
      }

      let activeToken = bootToken.current
      if (!activeToken) {
        const storedChain = stGetString('gistory_chain_id') || ''
        const writeSecret = stGetString('gistory_write_secret') || ''
        if (storedChain && writeSecret) {
          try {
            const issued = await sessionChain({ chainId: storedChain, writeSecret })
            if (cancelled) return
            saveSecretsToken(issued.token)
            setToken(issued.token)
            activeToken = issued.token
          } catch (err) {
            if (!cancelled) {
              setError(err instanceof Error ? err.message : 'Could not connect this sync chain')
            }
          }
        }
      }

      if (activeToken) {
        try {
          const current = await fetchBillingStatus(activeToken)
          if (!cancelled) setStatus(current)
        } catch (err) {
          if (cancelled) return
          if (err instanceof BillingError && err.status === 401) {
            saveSecretsToken(null)
            setToken('')
          } else {
            setError(err instanceof Error ? err.message : 'Could not read the current plan')
          }
        }
      }
      if (!cancelled) setLoading(false)
    }

    void boot()
    return () => {
      cancelled = true
      // React StrictMode runs setup -> cleanup -> setup in development. Let
      // the second setup start its own request; without this reset the first
      // run cancels and the guarded second run never replaces it, leaving the
      // page on "Reading the current plan…" forever.
      booted.current = false
    }
  }, [])

  async function refreshStatus() {
    const activeToken = token
    if (!activeToken) return
    setBusy('refresh')
    setError(null)
    try {
      const current = await fetchBillingStatus(activeToken)
      setStatus(current)
      setNotice('Plan status refreshed.')
    } catch (err) {
      if (err instanceof BillingError && err.status === 401) {
        saveSecretsToken(null)
        setToken('')
        setStatus(null)
        setError('Your billing session expired. Connect again.')
      } else {
        setError(err instanceof Error ? err.message : 'Could not refresh the current plan')
      }
    } finally {
      setBusy('')
    }
  }

  async function choosePlan(offer: PlanOffer) {
    const activeToken = token
    if (!activeToken) {
      setError('Connect a passkey account or sync chain before choosing a plan.')
      return
    }
    if (offer.plan === 'free') return
    setBusy(offer.id)
    setError(null)
    setNotice(null)
    try {
      const writeSecret = bindChain && chainId ? stGetString('gistory_write_secret') || '' : ''
      if (bindChain && chainId && !writeSecret) {
        setError('This device does not have the chain write secret. Pair again or clear the chain binding.')
        setBusy('')
        return
      }
      const checkout = await startBillingCheckout(activeToken, {
        planId: offer.id,
        chainId: bindChain && chainId ? chainId : undefined,
        writeSecret: writeSecret || undefined,
      })
      window.location.assign(checkout.url)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start checkout')
      setBusy('')
    }
  }

  async function openPortal() {
    const activeToken = token
    if (!activeToken) return
    setBusy('portal')
    setError(null)
    try {
      const portal = await openBillingPortal(activeToken)
      window.location.assign(portal.url)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the billing portal')
      setBusy('')
    }
  }

  async function applyCode() {
    const activeToken = token
    const trimmed = code.trim()
    if (!activeToken) {
      setError('Connect a passkey account or sync chain before applying a code.')
      return
    }
    if (!trimmed) return
    setBusy('code')
    setError(null)
    setNotice(null)
    try {
      const upgraded = await upgradeEntitlement(activeToken, trimmed)
      setCode('')
      setNotice(`Plan updated to ${upgraded.tier === 'pro' ? 'Pro' : 'Free'}.`)
      const current = await fetchBillingStatus(activeToken)
      setStatus(current)
    } catch (err) {
      if (err instanceof SecretsError && err.status === 401) {
        saveSecretsToken(null)
        setToken('')
        setStatus(null)
        setError('Your billing session expired. Connect again.')
      } else {
        setError(err instanceof Error ? err.message : 'Could not apply the code')
      }
    } finally {
      setBusy('')
    }
  }

  const connected = Boolean(token && status)
  const activeCapabilities = status?.billing.capabilities ?? plans.capabilities
  const activeMode = status?.billing.mode ?? plans.mode
  const canCheckout = activeCapabilities.includes('checkout')
  const canPortal = activeCapabilities.includes('portal') && Boolean(status?.billing.linked)
  const canManual = activeCapabilities.includes('manual')
  const paidOffers = plans.plans.filter(offer => offer.plan === 'pro')
  const currentTier = status?.tier ?? 'free'
  const freeLimits = FREE_PLAN_LIMITS
  const proLimits = PRO_PLAN_LIMITS

  return (
    <div className="billing-page">
      <div className="billing-hero">
        <div>
          <h2 className="billing-title">Billing</h2>
          <p>
            One plan covers the one-time-secret desk and the chain&apos;s attachment
            storage. Checkout is hosted by the configured gateway; card data never
            touches Gistory.
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => void refreshStatus()} disabled={!connected || busy === 'refresh'}>
          {busy === 'refresh' ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
          Refresh
        </button>
      </div>

      {notice && <div className="billing-notice"><Check size={16} /> {notice}</div>}
      {error && <div className="billing-error" role="alert"><AlertTriangle size={16} /> {error}</div>}

      {loading ? (
        <div className="billing-card billing-loading"><Loader2 size={18} className="spin" /> Reading the current plan…</div>
      ) : !token ? (
        <div className="billing-card">
          <div className="billing-card-head">
            <h2>Connect to manage billing</h2>
            <span className="secret-tier">Not connected</span>
          </div>
          <p className="billing-muted">
            A passkey account or a sync chain owns the plan. Sync-chain devices can
            connect with the chain write secret; a standalone desk uses a passkey.
          </p>
          <div className="billing-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate('/secrets')}>
              Open the secrets desk
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => navigate('/settings')}>
              Set up sync
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="billing-card billing-status-card">
            <div className="billing-card-head">
              <h2>Your plan</h2>
              <span className={`secret-tier ${currentTier === 'pro' ? 'pro' : ''}`}>{statusLabel(status)}</span>
            </div>
            <div className="billing-status-grid">
              <div><span>Subject</span><strong className="billing-mono">{status?.subject || '-'}</strong></div>
              <div><span>Source</span><strong>{status?.source || 'default'}</strong></div>
              <div><span>Status</span><strong>{status?.status || 'active'}</strong></div>
              {status?.currentPeriodEnd && (
                <div><span>{status.status === 'canceled' ? 'Access ends' : 'Renews'}</span><strong>{formatDate(status.currentPeriodEnd)}</strong></div>
              )}
            </div>
            {status?.grantedPlan === 'pro' && status.tier === 'free' && (
              <p className="billing-muted">The Pro grant ended; the account is on Free until a new plan starts.</p>
            )}
            <div className="billing-actions">
              {canPortal && (
                <button type="button" className="btn btn-secondary" onClick={() => void openPortal()} disabled={busy === 'portal'}>
                  {busy === 'portal' ? <Loader2 size={16} className="spin" /> : <ExternalLink size={16} />}
                  Manage payment
                </button>
              )}
              <span className="billing-muted billing-inline-note">
                <ShieldCheck size={14} /> The gateway stores payment details; Gistory stores only plan state.
              </span>
            </div>
          </div>

          <div className="billing-plans">
            <section className="billing-card billing-plan">
              <div className="billing-plan-head">
                <div>
                  <h2>Free</h2>
                  <p className="billing-muted">Local-first, with the same encryption.</p>
                </div>
                <span className="billing-price">Free</span>
              </div>
              <ul className="billing-limits">
                {limitRows(freeLimits).map(([label, value]) => <li key={label}><span>{label}</span><strong>{value}</strong></li>)}
              </ul>
              <button type="button" className="btn btn-secondary" disabled>
                {currentTier === 'free' ? 'Current plan' : 'Included'}
              </button>
            </section>

            {paidOffers.map(offer => (
              <section className={`billing-card billing-plan ${offer.interval === 'lifetime' ? 'lifetime' : ''} ${offer.founder ? 'founder' : ''}`} key={offer.id}>
                <div className="billing-plan-head">
                  <div>
                    <h2>
                      Pro{' '}
                      <span className="billing-interval">
                        {offer.founder ? 'Founder' : INTERVAL_LABEL[offer.interval]}
                      </span>
                    </h2>
                    <p className="billing-muted">
                      {offer.founder
                        ? 'Limited launch price, same Pro caps.'
                        : 'Higher caps for the desk and the chain.'}
                    </p>
                  </div>
                  <span className="billing-price">{priceLabel(offer, activeMode)}</span>
                </div>
                <ul className="billing-limits">
                  {limitRows(proLimits).map(([label, value]) => <li key={label}><span>{label}</span><strong>{value}</strong></li>)}
                </ul>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={currentTier === 'pro' || busy === offer.id || !canCheckout || !offer.priceId}
                  onClick={() => void choosePlan(offer)}
                >
                  {busy === offer.id ? <Loader2 size={16} className="spin" /> : <CreditCard size={16} />}
                  {currentTier === 'pro'
                    ? 'Current plan'
                    : !canCheckout
                      ? 'Checkout not enabled'
                      : !offer.priceId
                        ? 'Not configured'
                        : 'Choose plan'}
                </button>
              </section>
            ))}
          </div>

          {chainId && canCheckout && (
            <div className="billing-card billing-chain">
              <label className="billing-check">
                <input type="checkbox" checked={bindChain} onChange={event => setBindChain(event.target.checked)} />
                <span>
                  <Link2 size={16} /> Also attach this plan to the sync chain
                  <code>{shortChain(chainId)}</code>
                </span>
              </label>
              <p className="billing-muted">
                The checkout proves this device holds the chain write secret. One
                subscription then covers both the account subject and the chain&apos;s
                attachment quota.
              </p>
            </div>
          )}

          {canManual && (
            <div className="billing-card billing-code">
              <div className="billing-card-head">
                <h2><KeyRound size={18} /> Apply a Pro code</h2>
                <span className="secret-tier">Manual</span>
              </div>
              <p className="billing-muted">
                {activeMode === 'manual'
                  ? 'This deployment issues Pro access by code. A code is a plan grant, not a second billing system.'
                  : 'A manual Pro code can also grant access. The code is a plan grant; it does not create a second billing system.'}
              </p>
              <div className="billing-code-row">
                <input
                  type="text"
                  value={code}
                  onChange={event => setCode(event.target.value)}
                  placeholder="Pro code"
                  autoComplete="off"
                  aria-label="Pro code"
                  onKeyDown={event => { if (event.key === 'Enter') void applyCode() }}
                />
                <button type="button" className="btn btn-primary" onClick={() => void applyCode()} disabled={!code.trim() || busy === 'code'}>
                  {busy === 'code' ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
                  Apply
                </button>
              </div>
            </div>
          )}

          {activeMode === 'none' && (
            <div className="billing-card">
              <p className="billing-muted">Billing is off on this deployment. The Free plan is the only plan.</p>
            </div>
          )}
        </>
      )}
    </div>
  )
}
