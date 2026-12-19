// SecurityPage - "/security/", prerendered for SEO.
//
// In the AppLayout graph, so it renders in Node during prerender: the static
// claims and audit commands are always in the HTML. The one live element is a
// browser-side GET /api/health; it is deliberately optional so a static fork or
// local Vite preview still renders the page with an honest "not available"
// state instead of failing.

import { useEffect, useState } from 'react'
import Footer from './Footer'
import SiteNav from './SiteNav'

type HealthCheck = { id: string; label: string; ok: boolean; detail: string }
type Health = {
  ok: boolean
  service: string
  checkedAt: string
  checks: HealthCheck[]
  capabilities?: {
    sync: boolean
    oneTimeSecrets: boolean
    objectStorage: boolean
    turnstile: boolean
    backgroundWake: boolean
  }
}
type HealthPhase = 'checking' | 'ok' | 'degraded' | 'unreachable'

const STATE_LABEL: Record<HealthPhase, string> = {
  checking: 'Checking',
  ok: 'Healthy',
  degraded: 'Degraded',
  unreachable: 'Unavailable',
}

function isHealth(value: unknown): value is Health {
  return Boolean(
    value &&
      typeof value === 'object' &&
      Array.isArray((value as Health).checks) &&
      typeof (value as Health).ok === 'boolean',
  )
}

function HealthPanel() {
  const [phase, setPhase] = useState<HealthPhase>('checking')
  const [health, setHealth] = useState<Health | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 6000)

    fetch('/api/health', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const body: unknown = await response.json().catch(() => null)
        if (!isHealth(body)) throw new Error(`HTTP ${response.status}`)
        if (!response.ok && response.status !== 503) throw new Error(`HTTP ${response.status}`)
        return body
      })
      .then(body => {
        if (cancelled) return
        setHealth(body)
        setPhase(body.ok ? 'ok' : 'degraded')
      })
      .catch(err => {
        if (cancelled) return
        setPhase('unreachable')
        setError(
          err instanceof Error && err.name === 'AbortError'
            ? 'No response within 6 seconds.'
            : 'No relay health endpoint answered from this origin.',
        )
      })
      .finally(() => window.clearTimeout(timeout))

    return () => {
      cancelled = true
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [attempt])

  const checked = health?.checkedAt ? new Date(health.checkedAt).toLocaleString() : ''

  return (
    <section className="security-health" aria-labelledby="relay-status-heading">
      <div className="security-health-head">
        <h2 id="relay-status-heading">Live relay status</h2>
        <span className={`security-state ${phase}`} role="status" aria-live="polite">
          {STATE_LABEL[phase]}
        </span>
      </div>

      <p className="security-health-note">
        This probe runs in your browser against this origin's <code>/api/health</code>.
        It reads no prompts, chain ids, or account data. A static fork without the
        relay shows <strong>Unavailable</strong>; the audit commands below still work.
      </p>
      <noscript>
        <p className="security-health-note">
          JavaScript is off, so the live probe cannot run. The audit commands below
          are static and still valid.
        </p>
      </noscript>

      {health && (
        <ul className="security-health-list">
          {health.checks.map(check => (
            <li key={check.id}>
              <span className={`security-dot ${check.ok ? 'ok' : 'bad'}`} aria-hidden="true" />
              <span>
                <strong>{check.label}:</strong> {check.detail}
              </span>
            </li>
          ))}
        </ul>
      )}

      {health?.capabilities && (
        <ul className="security-health-list security-capabilities">
          <li><span className="security-cap-label">Sync storage</span><span>{health.capabilities.sync ? 'configured' : 'not configured'}</span></li>
          <li><span className="security-cap-label">One-time secrets</span><span>{health.capabilities.oneTimeSecrets ? 'configured' : 'not configured'}</span></li>
          <li><span className="security-cap-label">R2 object storage</span><span>{health.capabilities.objectStorage ? 'configured' : 'D1 fallback'}</span></li>
          <li><span className="security-cap-label">Turnstile</span><span>{health.capabilities.turnstile ? 'configured' : 'off'}</span></li>
          <li><span className="security-cap-label">Background wake</span><span>{health.capabilities.backgroundWake ? 'configured' : 'off'}</span></li>
        </ul>
      )}

      {phase === 'unreachable' && (
        <p className="security-health-error">
          {error} If this is a production deployment, check the Pages Functions
          binding and the <code>/api/health</code> route.
        </p>
      )}

      {checked && <p className="security-health-meta">Last checked: {checked}</p>}

      <button
        type="button"
        className="btn btn-secondary btn-small security-recheck"
        onClick={() => {
          setPhase('checking')
          setHealth(null)
          setError('')
          setAttempt(value => value + 1)
        }}
        disabled={phase === 'checking'}
      >
        {phase === 'checking' ? 'Checking…' : 'Check again'}
      </button>
    </section>
  )
}

const STORAGE_ROWS = [
  {
    surface: 'Prompt sync',
    stored: 'AES-GCM ciphertext blobs, chain id, device id and name, device last-seen and last IP, sequence numbers, timestamps, ciphertext sizes, and a SHA-256 write-secret digest.',
    never: 'Passphrase, derived key, prompt text, or any plaintext.',
  },
  {
    surface: 'One-time secret',
    stored: 'GSEC1 ciphertext, the file key wrapped under the URL key (and password when set), a SHA-256 key check, size/status/version, creator subject, and the claim receipt.',
    never: 'URL key, password, unwrapped file key, or plaintext.',
  },
  {
    surface: 'Passkey desk',
    stored: 'WebAuthn public key, credential id, sign count, a label you choose, account id, a short-lived one-use challenge value, and SHA-256 hashes of five-minute sessions, five-minute link codes, and 30-day entitlement tokens.',
    never: 'Private key, biometric data, email, or name.',
  },
  {
    surface: 'This browser',
    stored: 'Your library in IndexedDB, device identity, sync watermark, local secret registry, the passphrase needed to re-derive the sync key, and the chain write secret, so sync can resume after a reload.',
    never: 'The relay never stores the local library, passphrase, or derived key. Write requests carry the chain write secret, but the relay stores only its SHA-256 digest.',
  },
  {
    surface: 'Cloudflare edge',
    stored: 'TLS termination and standard request metadata (IP address, user agent, path) while serving Pages, D1, and optional R2.',
    never: 'Gistory adds no analytics, profiling cookies, advertising pixels, or font CDNs.',
  },
  {
    surface: 'jsDelivr (lander only)',
    stored: 'The public lander requests Prism CSS and JavaScript to highlight the sample prompt. jsDelivr receives the standard request metadata for those static assets.',
    never: 'No prompt, chain, secret, account, or analytics payload. The app shell, sync, and one-time-secret surfaces do not load the CDN.',
  },
]

const RELAY_ROWS = [
  {
    property: 'Blind storage',
    meaning: 'The relay treats the data field as opaque ciphertext. It assigns a sequence number and stores the blob; it has no decrypt path.',
    proof: 'functions/sync/push.ts, src/sync/agent.ts, and sync:smoke',
  },
  {
    property: 'Write auth, not an id alone',
    meaning: 'A chain id is public by design (it is the PBKDF2 salt). Writing and joining the device roster need the chain write secret; the server stores only its SHA-256 hash and compares constant-time.',
    proof: 'functions/_shared/sync.ts and the crashtest relay + secrets packs',
  },
  {
    property: 'Bounded by construction',
    meaning: 'Throttles, an in-isolate circuit breaker, structural request checks, per-chain byte budgets, and a per-IP flood bucket make the relay a poor target for storage-filling or secret guessing.',
    proof: 'functions/_shared/guards.ts, tests/sync-smoke.ts, crashtest',
  },
  {
    property: 'One-time means one successful reveal',
    meaning: 'Opening a link does not burn it. A valid reveal claims the payload, returns it once, and schedules the stored bytes for deletion after a short retry lease; that lease keeps a dropped connection retryable without making the link reusable.',
    proof: 'functions/api/secrets/[id]/claim.ts and secrets:smoke',
  },
  {
    property: 'Local-first, relay-optional',
    meaning: 'Every device holds the full library. Sync is best-effort on top; offline edits and throttled pushes stay local and retry, so the change is not lost.',
    proof: 'src/sync/agent.ts, src/sync/qos.ts, and sync:smoke',
  },
]

const AUDITS = [
  ['npm run typecheck', 'Three deliberate passes: app, strict Pages Functions, strict tests.'],
  ['npm run lint', 'ESLint, English-only prose, docs consistency, version truth, and memstruct conformance.'],
  ['npm test', 'The node:test spine for merge, registry, and release behavior.'],
  ['npm run sync:smoke', 'Real agent crypto, merge, and Pages Functions against in-memory SQLite.'],
  ['npm run secrets:smoke', 'Create/reveal, image privacy, passwords, claim races, revoke/delete, expiry, quotas, and both payload paths.'],
  ['npm run billing:smoke', 'Plan resolution, current-plan entitlement upgrades, Stripe signature/normalization, adapter modes, and the billing routes on real SQLite.'],
  ['npm run passkey:smoke', 'Synthetic WebAuthn registration and assertion, ES256 and RS256, origin/RP/challenge/session checks, and account links.'],
  ['npm run crashtest:run', 'The adversarial relay and one-time-secret packs against a committed baseline; fails on a new exploit or a regression from refused to exploited.'],
  ['npm run db:migrate:check && npm run db:maintain:check', 'Migration and retention SQL against a real SQLite fixture.'],
  ['npm run test:ui && npm run ui:audit', 'Real browser flows in both themes and all three viewports (desktop, tablet, phone), including accessibility and overflow.'],
  ['npm run build && npm run probe:dist', 'Prerender, sitemap, SEO audit, and the served artifact probe.'],
  ['npm run lint:pins && npm run lint:packs', 'SHA-pinned actions plus the pack manifest and id census over the adversarial suite.'],
]

export default function SecurityPage() {
  return (
    <div className="legal-page">
      <SiteNav />

      <article className="legal-body" id="main-content" tabIndex={-1}>
        <h1>Security, audits, and status</h1>
        <p className="legal-updated">
          What Gistory can see, what it cannot, and how to check both
        </p>

        <p>
          Gistory is local-first and end-to-end encrypted. The useful security
          question is not whether we promise to behave; it is what the relay is
          capable of storing and what a compromise would expose. This page names
          both, and gives you the commands that check the claims in a fork.
        </p>

        <HealthPanel />

        <h2>The short claim</h2>
        <ul>
          <li><strong>Prompts are encrypted before upload.</strong> AES-GCM with a key derived on-device from your passphrase and chain id; the passphrase and key never leave your devices.</li>
          <li><strong>The relay is blind by shape, not by policy.</strong> It receives ciphertext and routing metadata. It has no endpoint that decrypts, searches, or reconstructs content.</li>
          <li><strong>One-time secrets stay one-time.</strong> The URL key rides in the fragment, the file key is stored wrapped, and a valid Reveal burns the payload after a short retry lease.</li>
          <li><strong>Trust does not rest on a badge.</strong> The app, relay, and engine are open source; a fork can run the same audit battery against its own deployment.</li>
        </ul>

        <h2>What is stored, and what is not</h2>
        <p>
          The honest threat model assumes the relay database, Cloudflare, and D1
          could be compromised. The design goal is that plaintext is not in that
          blast radius.
        </p>
        <div className="security-table-wrap">
          <table className="security-table" aria-label="Stored data and what is never stored">
            <thead>
              <tr>
                <th scope="col">Surface</th>
                <th scope="col">Stored</th>
                <th scope="col">Never stored</th>
              </tr>
            </thead>
            <tbody>
              {STORAGE_ROWS.map(row => (
                <tr key={row.surface}>
                  <td data-label="Surface"><strong>{row.surface}</strong></td>
                  <td data-label="Stored">{row.stored}</td>
                  <td data-label="Never stored">{row.never}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>Relay properties</h2>
        <p>
          These are the properties the code is shaped around. The proof column
          names the source and the suite that exercises it.
        </p>
        <div className="security-table-wrap">
          <table className="security-table" aria-label="Relay security properties and their proofs">
            <thead>
              <tr>
                <th scope="col">Property</th>
                <th scope="col">What it means</th>
                <th scope="col">Where to check</th>
              </tr>
            </thead>
            <tbody>
              {RELAY_ROWS.map(row => (
                <tr key={row.property}>
                  <td data-label="Property"><strong>{row.property}</strong></td>
                  <td data-label="What it means">{row.meaning}</td>
                  <td data-label="Where to check"><code>{row.proof}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>The audit battery</h2>
        <p>
          Run these from a fresh clone. CI runs the relay, database, crashtest, and
          production-build legs on pushes to `main`/`staging` and on pull requests; `npm test`,
          `probe:dist`, and the browser suites are local gates (the Node spine
          also runs before publish). No command below calls a private service.
        </p>
        <div className="security-table-wrap">
          <table className="security-table" aria-label="Audit commands and what they prove">
            <thead>
              <tr>
                <th scope="col">Command</th>
                <th scope="col">What it proves</th>
              </tr>
            </thead>
            <tbody>
              {AUDITS.map(([command, proof]) => (
                <tr key={command}>
                  <td data-label="Command"><code>{command}</code></td>
                  <td data-label="What it proves">{proof}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2>Run the same checks on your fork</h2>
        <ol>
          <li><code>git clone https://github.com/dhaupin/gistory.git</code> and <code>npm ci</code>.</li>
          <li><code>npm run typecheck && npm run lint && npm test</code>.</li>
          <li><code>npm run sync:smoke && npm run secrets:smoke && npm run billing:smoke && npm run passkey:smoke && npm run crashtest:run</code>.</li>
          <li><code>npm run build && npm run probe:dist</code>.</li>
          <li>Deploy the fork, open <code>/api/health</code>, then reload this page. The status card reads your relay, not ours.</li>
        </ol>
        <p>
          The full deployment and self-host path is in{' '}
          <a href="https://github.com/dhaupin/gistory/blob/main/DEPLOY.md" target="_blank" rel="noopener noreferrer">DEPLOY.md</a>.
          The docs also cover the{' '}
          <a href="https://docs.creadev.org/gistory/sync-and-security" target="_blank" rel="noopener noreferrer">sync and security model</a>{' '}
          and the{' '}
          <a href="https://docs.creadev.org/gistory/ci" target="_blank" rel="noopener noreferrer">CI battery</a>.
        </p>

        <h2>Report a vulnerability</h2>
        <p>
          Do not open a public issue for a security problem. Read{' '}
          <a href="https://github.com/dhaupin/gistory/blob/main/SECURITY.md" target="_blank" rel="noopener noreferrer">SECURITY.md</a>{' '}
          and report privately through{' '}
          <a href="https://github.com/dhaupin/gistory/security/advisories/new" target="_blank" rel="noopener noreferrer">GitHub Security Advisories</a>.
          The machine-readable contact is <a href="/.well-known/security.txt">/.well-known/security.txt</a>.
          Good-faith research is welcome; the policy names the scope, the safe-harbor
          terms, and the fact that there is no bug bounty.
        </p>

        <h2>What this page does not claim</h2>
        <ul>
          <li>This is not a third-party security audit. It is a description of the shipped design and the repository's own battery.</li>
          <li>The browser app is code served by this origin. A malicious operator could serve different JavaScript; the mitigations are open source, a documented build, and self-hosting.</li>
          <li>Metadata is visible: chain and device ids, device last-seen/last IP, timestamps, ciphertext sizes, and one-time-secret claim IP, country, and user agent.</li>
          <li>A compromised device, browser extension, or unlocked screen sees plaintext. Encryption protects data at rest and in transit, not a compromised endpoint.</li>
          <li>There is no passphrase reset. A lost passphrase means the synced data cannot be decrypted by anyone, including us.</li>
        </ul>

        <p>
          The legal surface facts live on the <a href="/privacy/">privacy</a> and{' '}
          <a href="/terms/">terms</a> pages. The source is on{' '}
          <a href="https://github.com/dhaupin/gistory" target="_blank" rel="noopener noreferrer">GitHub</a>.
        </p>
      </article>

      <Footer />
    </div>
  )
}
