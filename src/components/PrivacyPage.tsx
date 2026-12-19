// PrivacyPage - "/privacy", prerendered for SEO.
//
// In the AppLayout graph, so it renders in Node during prerender: static
// content only, no browser APIs at render time.

import Footer from './Footer'
import SiteNav from './SiteNav'

export default function PrivacyPage() {
  return (
    <div className="legal-page">
      <SiteNav />

      <article className="legal-body" id="main-content" tabIndex={-1}>
        <h1>Privacy Policy</h1>
        <p className="legal-updated">Last updated: December 14, 2026</p>

        <p>
          Gistory is built so that the Service <strong>cannot</strong> read your
          prompt content, even though the Service operates the infrastructure that
          carries it. This policy explains exactly what is stored, what is not, and
          why. The public <a href="/security/">security, audits, and status</a> page
          carries the technical proof and its limits; this page is the privacy view of
          the same boundary.
        </p>

        <h2>The short version</h2>
        <ul>
          <li>No email account or profile for the prompt library. Sync stores encrypted blobs; one-time secrets store an encrypted payload plus the metadata needed to deliver and audit a claim. A one-time-secret creator may enroll a passkey, which stores a public key and credential metadata, never the private key.</li>
          <li>Your prompts and one-time secrets are encrypted on your device; the server stores unreadable ciphertext.</li>
          <li>Your passphrase never leaves your devices and cannot be recovered by anyone.</li>
          <li>One-time secret claim receipts record the time, IP address, country, and user agent of the Reveal. The creator sees that receipt; the relay cannot read the content.</li>
          <li>No analytics, no tracking pixels, no advertising, no cookies for profiling.</li>
        </ul>

        <h2>What the Service stores</h2>
        <p>When sync is enabled, the relay stores:</p>
        <ul>
          <li>
            <strong>Encrypted blobs.</strong> Your prompts and metadata, encrypted on
            your device with AES-GCM using a key derived from your passphrase and a
            chain identifier. The Service holds no content key and cannot decrypt any
            of it.
          </li>
          <li>
            <strong>A sync chain id</strong> - a random identifier that groups your
            devices together.
          </li>
          <li>
            <strong>Device registrations</strong> - for each paired device, a random
            device id, a name you choose (or a generated one), a last-seen time, and
            the last IP address the relay saw that device call from (shown in the
            member-only device list so you can spot an unfamiliar address).
          </li>
          <li>
            <strong>A write-secret digest</strong> - a SHA-256 hash used to authorize
            writes. The secret itself is sent with write requests and stays on your devices;
            the server cannot reverse the hash.
          </li>
          <li>
            <strong>Sequence numbers and timestamps</strong> needed to order sync
            operations.
          </li>
        </ul>

        <p>If you use a passkey for the one-time-secret desk, the relay stores:</p>
        <ul>
          <li>
            <strong>A WebAuthn public key</strong> and credential id, the signature
            counter, a label you choose, and an account id. The private key stays in
            your authenticator; no biometric data reaches the relay.
          </li>
          <li>
            <strong>A short-lived challenge and session record</strong> used to verify
            each registration or login. Challenges are one-use and expire; sessions and
            one-time link codes are short-lived and stored as a hash.
          </li>
        </ul>

        <p>When you create a one-time secret, the relay stores:</p>
        <ul>
          <li>
            <strong>Encrypted payload.</strong> The GSEC1 text-and-images container,
            encrypted on your device and stored in Cloudflare R2 when configured,
            otherwise in D1. The relay cannot decrypt it.
          </li>
          <li>
            <strong>Secret metadata.</strong> A random id, the file key wrapped under
            the URL key (and password, when one is set), a SHA-256 key check, a
            password flag, size, status, version, creator subject, and timestamps.
          </li>
          <li>
            <strong>Claim receipt.</strong> When a secret is revealed, the relay
            records the claim time, the claiming IP address, country, and user agent
            so the creator can see where and when it was opened.
          </li>
          <li>
            <strong>Entitlement and usage records.</strong> A hashed bearer token,
            tier, and expiry (30 days) for the creator entitlement, plus an
            append-only daily ledger with byte counts. The ledger is pruned after
            90 days.
          </li>
        </ul>

        <p>
          If the operator enables billing, the relay also stores the plan state
          for your subject and the payment provider's customer and subscription
          identifiers, so a renewal or cancellation can update your plan. Card
          numbers and billing addresses are collected by the hosted provider,
          not by Gistory. The default deployment uses operator-issued codes and
          stores only the plan state.
        </p>

        <h2>What the Service never stores or sees</h2>
        <ul>
          <li>Your passphrase - it never leaves your device.</li>
          <li>Your decryption key - derived locally, transmitted nowhere.</li>
          <li>Plaintext content - every payload the relay holds is ciphertext.</li>
          <li>The URL key from a one-time secret link - it stays in the URL fragment and is never sent in an HTTP request.</li>
          <li>The unwrapped file key or the secret password - the relay holds the ciphertext, the wrapped key, and a key check, never the unwrapped key or password.</li>
          <li>Email addresses, payment details, or identity documents - the Service does not ask for them.</li>
          <li>Your passkey private key, biometric data, or authenticator secret - these stay in your device or authenticator.</li>
        </ul>

        <h2>Data stored in your browser</h2>
        <p>
          Your prompt library lives on this device first. IndexedDB is the
          authoritative store and localStorage is a compatibility shadow for the same
          data; both hold prompts, settings, sort preference, draft text, and the local
          tombstone registry. The one-time-secret creator registry is also local; for
          secrets you create, it includes the URL key and raw file key so the desk can
          manage and re-open them. If sync is enabled, the registry rides the encrypted
          sync payload.
        </p>
        <p>
          Sync also stores the passphrase and the chain's write secret in this
          browser so a reload can resume without retyping them. The passphrase is used
          locally to derive the AES-GCM key and is never transmitted. The write secret
          is presented to the relay to authorize writes and membership checks; the relay
          stores its SHA-256 hash. Clearing site data erases the local copy permanently, and a
          passphrase that was never written down cannot be recovered.
        </p>

        <h2>Third parties</h2>
        <p>
          The Service runs on Cloudflare Pages, Cloudflare D1, and Cloudflare R2 when
          configured. If
          the deployment enables Turnstile, Cloudflare also processes the challenge
          token and request metadata to stop automated enrollment. Cloudflare may
          process standard request metadata (IP addresses, user agents) as part of
          serving and protecting the site, under its own privacy policy. One-time
          secret claim receipts intentionally store the claim IP, country, and user
          agent. Gistory adds no analytics scripts, no font CDNs, no third-party
          trackers, and no advertising of any kind. The public lander does load
          Prism CSS and JavaScript from jsDelivr to highlight its sample prompt;
          those requests carry standard CDN request metadata and no prompt,
          chain, account, or secret data. The app shell, sync, and one-time-secret
          surfaces do not load the CDN.
        </p>

        <h2>Children</h2>
        <p>
          The Service is a general-purpose text tool and does not knowingly collect
          personal information from anyone, including children under 13. The prompt
          library has no email or profile account. A one-time-secret passkey stores a
          public key and credential metadata, not a name, email, birth date, or
          biometric template.
        </p>

        <h2>Your rights and choices</h2>
        <ul>
          <li><strong>Access and export:</strong> use Settings → Snapshot → Export All Data to download your prompt library as JSON (threads, projects, messages, variables, and arrangement). The one-time-secret creator registry is not part of that archive; it lives in the app and, when sync is enabled, in the encrypted chain payload.</li>
          <li><strong>Delete:</strong> clear site data in your browser, and stop syncing. On the relay, snapshots age out through normal retention (newest five per chain); device registrations for chains that stop checking in are pruned by the daily maintenance job. For a one-time secret, Revoke or delete it from the desk; the payload is deleted immediately on Revoke and after a reveal's short retry lease or expiry. Revealed or expired metadata is pruned 30 days after the payload is gone, and daily usage rows after 90 days.</li>
          <li><strong>Rectify:</strong> edit any prompt on any device; the correction syncs everywhere.</li>
        </ul>

        <h2>Security</h2>
        <p>
          The design goal is that a full compromise of the relay database leaks
          ciphertext and operational metadata (chain and device ids, sizes,
          timestamps, device last-seen/last IP, claim IP/country/user agent), never
          plaintext. Transport is TLS. Writes require a per-chain secret that the
          server stores only as a hash, and one-time secret claims require the URL
          key check. Rate limiting,
          a circuit breaker, and structural request validation protect the
          infrastructure, but the fundamental protection is that the stored content
          is unreadable without a key that exists only on your devices.
        </p>
        <p>
          The source, relay, service worker, and test battery are open source under
          MIT. The project has not commissioned a third-party security audit; the
          public <a href="/security/">security page</a> says exactly what its own
          battery verifies and what it does not. To report a vulnerability, use the
          private process in the{' '}
          <a href="https://github.com/dhaupin/gistory/blob/main/SECURITY.md" target="_blank" rel="noopener noreferrer">security policy</a>,
          not a public issue.
        </p>

        <h2>Changes to this policy</h2>
        <p>
          If this policy changes materially, the "last updated" date above changes
          with it. Because the Service is decentralized by design - your data lives
          with you - policy changes cannot retroactively affect data the Service
          never had.
        </p>

        <h2>Contact</h2>
        <p>Questions about privacy can be raised as an issue on the project's source repository.</p>
      </article>

      <Footer />
    </div>
  )
}
