/**
 * ssr.config.js - prestruct prerender configuration for Gistory.
 *
 * Environment-specific on purpose (see prestruct's docs): change siteUrl here
 * when the production origin changes. The build pipeline is `prestruct build`
 * (npm engine: vite build → inject-brand → prerender, failing on route errors).
 *
 * FAQ_ITEMS is the single source for the FAQ both the lander renders as an
 * accordion and buildJsonLd emits as FAQPage schema.org markup - the JSON-LD
 * can never drift from the visible content, which is the guideline both are
 * judged by. Plain JS on purpose: the engine loads this file in Node without
 * a TS transform, so it must not import from src/.
 */
export const FAQ_ITEMS = [
  {
    q: 'Does Gistory need an account?',
    a: 'No email or profile account. Gistory runs in your browser with no sign-up. Optional sync uses a passphrase and a pairing code instead of an account; the optional one-time-secret desk can enroll a passkey, which stores a public key and credential metadata, never the private key.',
  },
  {
    q: 'Can the server read my prompts?',
    a: 'No. Prompts are encrypted on your device with AES-GCM before they are uploaded, using a key derived from your passphrase and the chain id. The relay stores ciphertext it cannot decrypt.',
  },
  {
    q: 'Does Gistory work offline?',
    a: 'Yes. Your library lives on your device first; edits made offline are kept locally and uploaded when the connection returns. One-time secrets are the exception: creating or revealing one needs the relay.',
  },
  {
    q: 'What happens if I lose my passphrase?',
    a: 'There is no reset. The passphrase never leaves your devices, so a lost passphrase means the synced data cannot be decrypted by anyone. Keep a local export from Settings → Snapshot as a backup.',
  },
  {
    q: 'How do one-time secrets work?',
    a: 'Write text and attach images, then create a link. The URL key stays in the URL fragment, the payload is encrypted before upload, and the relay stores a wrapped key, a SHA-256 key check, ciphertext, and the metadata listed on the security page. A valid Reveal burns the payload; opening the link does not.',
  },
  {
    q: 'Can the relay read a one-time secret?',
    a: 'No. The relay stores a wrapped file key, a SHA-256 key check, ciphertext, and claim metadata. It never receives the URL key or the password, and it cannot decrypt the content.',
  },
  {
    q: 'Can I reveal a one-time secret from the terminal?',
    a: 'Yes. The gistory-sync package ships gistory-sync secrets open <url>. It prompts for a password when needed, writes images to a directory, and exits with code 2 when the secret is already revealed, expired, or revoked.',
  },
  {
    q: 'What do one-time secrets cost?',
    a: 'Free includes 25 active secrets, 25 creates a day, 12 MiB per secret, and 150 MiB of uploads a day. Pro raises the caps and is $6/month, $48/year, or $199 lifetime; a limited founder lifetime is $149 for the same Pro limits. The pricing page lists the same limits and prices the relay enforces. When the relay enables a payment adapter (GISTRY_BILLING=stripe), the billing desk opens hosted checkout; a self-hosted relay can stay in manual mode and issue Pro access as a code.',
  },
  {
    q: 'How does variable template filling work?',
    a: 'Write a prompt with placeholders, then copy it. Gistory opens a small form with one field per placeholder and puts the filled prompt on your clipboard.',
  },
  {
    q: 'Which devices can sync?',
    a: 'Any modern browser. One device creates the sync chain; every other device joins with the pairing code and the same passphrase. Changes converge across the whole chain.',
  },
  {
    q: 'Can I export my data?',
    a: 'Yes. Settings → Snapshot → Export All Data writes a JSON archive of the prompt library, and the same screen imports a backup back in - merging by id rather than duplicating. The one-time-secret creator registry syncs with the chain and is not in that archive.',
  },
  {
    q: 'Is Gistory open source?',
    a: 'Yes - the full app, relay, and sync engine are on GitHub. The sync engine is also published separately as the gistory-sync package on npm.',
  },
  {
    q: 'How can I verify the security claims?',
    a: 'Read the public security, audits, and status page at gistory.creadev.org/security. It states what the relay stores and never stores, links the live health probe, and names the commands that exercise each claim. The repo runs typecheck, lint, the Node battery, sync and secrets smoke tests, passkey tests, the adversarial relay and one-time-secret packs, a production build, and a dist probe. No third-party security audit is claimed.',
  },
  {
    q: 'Can I self-host Gistory?',
    a: 'Yes. The app, relay, and engine are open source under MIT, and DEPLOY.md is the complete runbook for one Cloudflare Pages project with D1 and optional R2, with Turnstile and VAPID configured in the environment. A fork serves its own security page, health probe, and audit path.',
  },
]

export default {
  siteUrl: 'https://gistory.creadev.org',
  siteName: 'Gistory',
  breadcrumb: true,
  author: 'dhaupin',
  tagline: 'Every prompt you write, kept, found, and filled in.',
  keywords: 'prompt manager, AI prompt library, prompt templates, encrypted sync, one-time secrets, secure secret sharing, prompt organizer, ChatGPT prompts, Claude prompts, prompt variables',

  // Rendered by scripts/build-og.mjs; lives in public/ so vite copies it to
  // dist root. Routes inherit unless they override with their own (per-route
  // meta.ogImage).
  ogImage: {
    url: 'https://gistory.creadev.org/og-image.png',
    width: 1200,
    height: 630,
    type: 'image/png',
    alt: 'Gistory - every prompt you write, kept, found, and filled in.',
  },

  appLayoutPath: '/src/AppLayout.tsx',

  routes: [
    {
      path: '/',
      priority: '1.0',
      changefreq: 'monthly',
      meta: {
        title: 'Gistory - every prompt you write, kept, found, and filled in',
        description:
          'Gistory is a prompt manager and AI prompt library with variable templates, tags, projects, forked variants, one-time secrets, and encrypted multi-device sync.',
      },
    },
    {
      path: '/why/',
      priority: '0.5',
      changefreq: 'monthly',
      meta: {
        title: 'Why Gistory | Prompts are reusable assets',
        description:
          'Good prompts are written once and lost in chat histories and notes. Gistory keeps them searchable, with variable templates and end-to-end encrypted sync.',
      },
    },
    {
      path: '/what/',
      priority: '0.5',
      changefreq: 'monthly',
      meta: {
        title: 'What Gistory is | A personal prompt manager',
        description:
          'Gistory is a browser-based prompt library with variable templates, tags, projects, one-time secrets, and end-to-end encrypted multi-device sync.',
      },
    },
    {
      path: '/security/',
      priority: '0.5',
      changefreq: 'monthly',
      meta: {
        title: 'Security, audits, and status | Gistory',
        description:
          'What Gistory stores, what the relay can and cannot see, how one-time secrets burn, and the commands that verify the encryption, relay, and UI claims in a fork.',
      },
    },
    {
      path: '/pricing/',
      priority: '0.6',
      changefreq: 'monthly',
      meta: {
        title: 'Pricing | Gistory',
        description:
          'Gistory is free for prompts and encrypted sync. Pro raises one-time-secret and chain attachment caps; the configured gateway shows the price at checkout.',
      },
    },
    {
      path: '/about/',
      priority: '0.3',
      changefreq: 'yearly',
      meta: {
        title: 'About Gistory | Built by Creadev.org',
        description:
          'Who builds Gistory, the struct family it belongs to, and the MIT license and provenance terms. Built in the open by Creadev.org and AI agents.',
      },
    },
    {
      path: '/terms/',
      priority: '0.3',
      changefreq: 'yearly',
      meta: {
        title: 'Terms of Service | Gistory',
        description:
          'The terms governing use of Gistory: ownership of your content, encryption and retention behavior, one-time secrets, acceptable use, availability, and liability.',
      },
    },
    {
      path: '/privacy/',
      priority: '0.3',
      changefreq: 'yearly',
      meta: {
        title: 'Privacy Policy | Gistory',
        description:
          'What Gistory stores (encrypted sync blobs, one-time-secret payloads, claim receipts) and what it never sees: passphrases, URL keys, passwords, or plaintext.',
      },
    },
  ],

  buildJsonLd() {
    return [
      {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: 'Gistory',
        url: this.siteUrl,
        applicationCategory: 'ProductivityApplication',
        operatingSystem: 'Any (web browser)',
        description:
          'A personal prompt manager with variable template filling, tags and projects, drag ordering, usage tracking, forked prompt variants, one-time secrets, and end-to-end encrypted multi-device sync.',
        featureList: FAQ_ITEMS.map((item) => item.q),
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        author: { '@type': 'Person', name: 'Creadev.org', url: 'https://creadev.org' },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: FAQ_ITEMS.map((item) => ({
          '@type': 'Question',
          name: item.q,
          acceptedAnswer: { '@type': 'Answer', text: item.a },
        })),
      },
      // Site ownership: Gistory is authored by Creadev.org - shipped as the
      // founder Person on the Organization block, matching the owner
      // relationship the project is documented under.
      {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: 'Gistory',
        url: this.siteUrl,
        founder: { '@type': 'Person', name: 'Creadev.org', url: 'https://creadev.org' },
      },
      // The maintainer, appended last: same person the repo commits come from.
      {
        '@context': 'https://schema.org',
        '@type': 'Person',
        name: 'dhaupin',
        url: 'https://github.com/dhaupin',
        jobTitle: 'Gistory maintainer',
      },
    ]
  },

  notFound: {
    heading: 'Page not found',
    body: "That page doesn't exist - the link may be mistyped, or the page moved. Everything in Gistory starts at the home page; the app itself lives under hash routes.",
    primaryCta: { label: 'Back to Gistory', href: '/' },
  },
}
