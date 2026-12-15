// TermsPage - "/terms", prerendered for SEO.
//
// In the AppLayout graph, so it renders in Node during prerender: static
// content only, no browser APIs at render time.

import Footer from './Footer'
import SiteNav from './SiteNav'

export default function TermsPage() {
  return (
    <div className="legal-page">
      <SiteNav />

      <article className="legal-body" id="main-content" tabIndex={-1}>
        <h1>Terms of Service</h1>
        <p className="legal-updated">Last updated: December 14, 2026</p>

        <p>
          Welcome to Gistory. These terms govern your use of the Gistory prompt manager
          web application (the "Service"). By using the Service you agree to them. If
          you do not agree, do not use the Service.
        </p>

        <h2>1. What Gistory is</h2>
        <p>
          Gistory is a browser-based tool for storing, organizing, and reusing text
          prompts. It runs in your browser, can store data in your browser's local
          storage, and can replicate that data - encrypted - across your own devices
          through the Service's relay infrastructure. It also creates one-time
          secrets: text and images encrypted in your browser and delivered through a
          link that burns on Reveal.
        </p>

        <h2>2. Your data and your content</h2>
        <ul>
          <li>
            <strong>You own your content.</strong> Prompts, tags, projects,
            one-time secrets, and other data you create remain yours. Gistory claims
            no license to use, publish, or train on it.
          </li>
          <li>
            <strong>Encryption.</strong> When sync is enabled, your library is
            encrypted on your device before it reaches the Service. One-time secrets
            are encrypted with a random file key; the Service stores the wrapped key
            and ciphertext without the ability to decrypt either. You are responsible
            for your passphrase and for secret passwords: they never leave your
            devices, and there is no reset - losing them means losing access to the
            protected data.
          </li>
          <li>
            <strong>Retention is limited.</strong> The sync relay keeps only a rolling
            window of the newest snapshots per sync chain (currently five). Older
            snapshots are pruned automatically. Downloads from Settings → Snapshot are
            your durable backups for the prompt library; the Service explicitly nudges
            you when one is stale.
          </li>
          <li>
            <strong>One-time secrets are temporary.</strong> The relay deletes the
            payload when the secret is revealed, revoked, or expires. A revealed
            secret cannot be recovered. Secret metadata and claim receipts are
            retained for a limited period (currently 30 days after the payload is
            gone), and daily usage counters are pruned after 90 days.
          </li>
          <li>
            <strong>Deletion is permanent.</strong> Deleting a prompt or thread on any
            synced device removes it everywhere and records a tombstone. There is no
            trash-restore: the recently-deleted log is a record, not a recovery tool.
            Deleting a secret record in the creator desk hides it from your list and
            records a tombstone; it does not restore a revealed payload.
          </li>
        </ul>

        <h2>3. Acceptable use</h2>
        <ul>
          <li>Do not use the Service to store or distribute content that is unlawful where you live.</li>
          <li>Do not attempt to access, modify, or interfere with other users' data, sync chains, one-time secrets, or the relay infrastructure.</li>
          <li>Do not use the relay as a general-purpose message queue or file store. The one-time-secret feature is the supported way to send a temporary payload, and its caps are part of the Service.</li>
          <li>Automated abuse - flooding the relay, enumerating chain ids, guessing write secrets or one-time-secret keys - is prohibited and will be rate-limited or blocked.</li>
        </ul>

        <h2>4. Availability, tiers, and changes</h2>
        <p>
          The Service is provided as-is and may change, pause, or end at any time.
          Free and Pro limits are enforced by the relay. This release has no billing
          integration; Pro access is issued as a code by the operator. One-time secret
          links can expire or be revoked, and a burned payload cannot be re-opened.
          Because your primary copy lives in your browser and your exports live with
          you, ending the Service does not end your access to your prompt library.
          Features may be added or removed; material changes to these terms will be
          reflected in the "last updated" date above.
        </p>

        <h2>5. Disclaimers and limitation of liability</h2>
        <p>
          The Service is provided "as is" and "as available", without warranties of
          any kind, express or implied, including merchantability and fitness for a
          particular purpose. To the maximum extent permitted by law, Gistory's
          operators are not liable for any indirect, incidental, or consequential
          damages, nor for data loss beyond what the Service's documented retention
          behavior explains. A one-time secret is delivered at most once; if the
          recipient loses the link or the payload is burned, it cannot be recovered.
          You are responsible for keeping backups.
        </p>

        <h2>6. Termination</h2>
        <p>
          You can stop using the Service at any time; local data remains in your
          browser until you clear it, and exports remain yours. We may suspend or
          terminate access for violation of these terms, or for technical reasons
          such as sustained abuse of the relay.
        </p>

        <h2>7. Contact</h2>
        <p>
          Questions about these terms can be raised as an issue on the project's
          source repository.
        </p>
      </article>

      <Footer />
    </div>
  )
}
