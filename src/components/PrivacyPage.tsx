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
          why.
        </p>

        <h2>The short version</h2>
        <ul>
          <li>No account. No email address. No name. Sync stores encrypted blobs; one-time secrets store an encrypted payload plus the metadata needed to deliver and audit a claim.</li>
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
            chain identifier. The Service has no key material and cannot decrypt any
            of it.
          </li>
          <li>
            <strong>A sync chain id</strong> - a random identifier that groups your
            devices together.
          </li>
          <li>
            <strong>Device registrations</strong> - for each paired device, a random
            device id, a name you choose (or a generated one), and a last-seen time.
          </li>
          <li>
            <strong>A write-secret digest</strong> - a SHA-256 hash used to authorize
            writes. The secret itself stays on your devices; the server cannot reverse
            the hash.
          </li>
          <li>
            <strong>Sequence numbers and timestamps</strong> needed to order sync
            operations.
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
            tier, and expiry for the creator session, plus an append-only daily
            ledger with byte counts. The ledger is pruned after 90 days.
          </li>
        </ul>

        <h2>What the Service never stores or sees</h2>
        <ul>
          <li>Your passphrase - it never leaves your device.</li>
          <li>Your decryption key - derived locally, transmitted nowhere.</li>
          <li>Plaintext content - every payload the relay holds is ciphertext.</li>
          <li>The URL key from a one-time secret link - it stays in the URL fragment and is never sent in an HTTP request.</li>
          <li>The unwrapped file key or the secret password - the relay holds only the wrapped key and a key check, never the unwrapped key or password.</li>
          <li>Email addresses, payment details, or identity documents - the Service does not ask for them.</li>
        </ul>

        <h2>Data stored in your browser</h2>
        <p>
          Without sync, your prompt library lives only in your browser's local
          storage: prompts, settings, sort preference, and draft text. The creator
          registry for one-time secrets is also local. For secrets you create, that
          registry includes the URL key and raw file key so the desk can manage and
          re-open them. If sync is enabled, the registry rides the encrypted sync
          payload. Clearing site data in your browser erases the local copy
          permanently.
        </p>

        <h2>Third parties</h2>
        <p>
          The Service runs on Cloudflare Pages, Cloudflare D1, and Cloudflare R2. If
          the deployment enables Turnstile, Cloudflare also processes the challenge
          token and request metadata to stop automated enrollment. Cloudflare may
          process standard request metadata (IP addresses, user agents) as part of
          serving and protecting the site, under its own privacy policy. One-time
          secret claim receipts intentionally store the claim IP, country, and user
          agent. Gistory adds no analytics scripts, no font CDNs, no third-party
          trackers, and no advertising of any kind.
        </p>

        <h2>Children</h2>
        <p>
          The Service is a general-purpose text tool and does not knowingly collect
          personal information from anyone, including children under 13. There is no
          account system through which personal information could be collected.
        </p>

        <h2>Your rights and choices</h2>
        <ul>
          <li><strong>Access and export:</strong> use Settings → Snapshot → Export All Data to download your prompt library as JSON (threads, projects, messages, variables, and arrangement). The one-time-secret creator registry is not part of that archive; it lives in the app and, when sync is enabled, in the encrypted chain payload.</li>
          <li><strong>Delete:</strong> clear site data in your browser, and stop syncing. On the relay, snapshots age out through normal retention (newest five per chain); device registrations for chains that stop checking in are pruned by the daily maintenance job. For a one-time secret, Revoke or delete it from the desk; the payload is deleted on Reveal, Revoke, or expiry. Revealed or expired metadata is pruned 30 days after the payload is gone, and daily usage rows after 90 days.</li>
          <li><strong>Rectify:</strong> edit any prompt on any device; the correction syncs everywhere.</li>
        </ul>

        <h2>Security</h2>
        <p>
          The design goal is that a full compromise of the relay database leaks
          ciphertext and operational metadata (chain and device ids, sizes,
          timestamps, claim IP/country/user agent), never plaintext. Transport is
          TLS. Writes require a per-chain secret that the server stores only as a
          hash, and one-time secret claims require the URL key check. Rate limiting,
          a circuit breaker, and structural request validation protect the
          infrastructure, but the fundamental protection is that the stored content
          is unreadable without a key that exists only on your devices.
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
