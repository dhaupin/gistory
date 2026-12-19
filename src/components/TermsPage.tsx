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
          web application and its optional relay services (the "Service"). By using the
          Service you agree to them. If you do not agree, do not use the Service.
          Gistory's source is open under the MIT license; the hosted Service is operated
          by Creadev.org. The public <a href="/security/">security, audits, and status</a>{' '}
          page explains the trust model and its limits.
        </p>

        <h2>1. What Gistory is</h2>
        <p>
          Gistory is a browser-based tool for storing, organizing, and reusing text
          prompts. It runs in your browser, stores data in IndexedDB with a localStorage
          shadow, and can replicate that data - encrypted - across your own devices
          through the Service's relay infrastructure. It also creates one-time
          secrets: text and images encrypted in your browser and delivered through a
          link that burns on Reveal. The prompt library needs no email or profile
          account. The optional one-time-secret creator desk can enroll a passkey; the
          relay stores the credential's public key and credential metadata, never
          your biometrics or a private key.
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
            and ciphertext without the ability to decrypt either. The passphrase is
            kept in this browser so sync can resume after a reload; it is never sent.
            The separate write secret is also kept in this browser and is presented to
            the relay's write and membership checks; the relay stores only its SHA-256
            hash. You are responsible for your passphrase and for secret passwords:
            there is no reset, and losing them means losing access to the protected
            data.
          </li>
          <li>
            <strong>Retention is limited.</strong> The sync relay keeps only a rolling
            window of the newest snapshots per sync chain (currently five). Older
            snapshots are pruned automatically. Downloads from Settings → Snapshot →
            Export All Data are your durable backups for the prompt library; the
            Service explicitly nudges you when one is stale.
          </li>
          <li>
            <strong>One-time secrets are temporary.</strong> The relay deletes the
            payload after a reveal's short retry lease, on revoke, or after expiry. A revealed
            secret cannot be recovered. Secret metadata and claim receipts are
            retained for a limited period (currently 30 days after the payload is
            gone), and daily usage counters are pruned after 90 days.
          </li>
          <li>
            <strong>Deletion is permanent once it wins the merge.</strong> Deleting a
            prompt or thread on any synced device normally removes it everywhere and
            records a tombstone; a newer edit on another device can still revive the
            item. There is no trash-restore: the recently-deleted log is a record, not
            a recovery tool. Deleting a secret record in the creator desk hides it from
            your list and records a tombstone; it does not restore a revealed payload.
          </li>
        </ul>

        <h2>3. Open source, audits, and self-hosting</h2>
        <p>
          The app, relay, sync engine, service worker, and test battery are open source
          under the MIT license. You can inspect the code, run the documented audit
          battery, or deploy your own copy using the repository's deploy runbook. The
          public security page states what is verified by the project's own tests and
          what is not. <strong>No third-party security audit is claimed.</strong> The
          software is provided without a warranty, including without a warranty that a
          particular deployment is free of defects.
        </p>

        <h2>4. Acceptable use</h2>
        <ul>
          <li>Do not use the Service to store or distribute content that is unlawful where you live.</li>
          <li>Do not attempt to access, modify, or interfere with other users' data, sync chains, one-time secrets, or the relay infrastructure.</li>
          <li>Do not use the relay as a general-purpose message queue or file store. The one-time-secret feature is the supported way to send a temporary payload, and its caps are part of the Service.</li>
          <li>Automated abuse - flooding the relay, enumerating chain ids, guessing write secrets or one-time-secret keys - is prohibited and will be rate-limited or blocked.</li>
        </ul>

        <h2>5. Availability, tiers, and changes</h2>
        <p>
          The Service is provided as-is and may change, pause, or end at any time.
          Free and Pro storage and throughput limits are enforced by the relay; the
          client enforces text and image shape inside that byte budget. This release
          ships no hosted checkout by default; Pro access is issued as a code by the operator. A self-hosted operator may enable a Stripe adapter.
          One-time secret
          links can expire or be revoked, and a burned payload cannot be re-opened.
          Because your primary copy lives in your browser and your exports live with
          you, ending the Service does not end your access to your prompt library.
          Features may be added or removed; material changes to these terms will be
          reflected in the "last updated" date above.
        </p>

        <h2>6. Disclaimers and limitation of liability</h2>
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

        <h2>7. Termination</h2>
        <p>
          You can stop using the Service at any time; local data remains in your
          browser until you clear it, and exports remain yours. We may suspend or
          terminate access for violation of these terms, or for technical reasons
          such as sustained abuse of the relay.
        </p>

        <h2>8. Security research</h2>
        <p>
          Do not test against another person's data or run denial-of-service tests
          against the hosted Service. Report a suspected vulnerability privately using
          the project's <a href="https://github.com/dhaupin/gistory/blob/main/SECURITY.md" target="_blank" rel="noopener noreferrer">security policy</a>,
          not a public issue. Good-faith research is welcome; there is no bug bounty.
        </p>

        <h2>9. Contact</h2>
        <p>
          Questions about these terms can be raised as an issue on the project's{' '}
          <a href="https://github.com/dhaupin/gistory" target="_blank" rel="noopener noreferrer">source repository</a>.
          Security reports follow the private process in the security policy.
        </p>
      </article>

      <Footer />
    </div>
  )
}
