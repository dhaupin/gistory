const npmUrl = 'https://www.npmjs.com/package/gistory-sync'

export default {
  name: 'Gistory',
  wordmark: { accent: 'Gist', rest: 'ory' },
  badge: 'open source',
  tagline: 'Every prompt you write, kept, found, and filled in.',
  description:
    'Gistory is a local-first, offline-capable prompt manager with encrypted multi-device sync and one-time secrets.',
  url: 'https://gistory.creadev.org',
  docsOnly: false,
  release: { publishers: ['npm'], refuseZero: false, tagTrigger: true },
  repo: 'https://github.com/dhaupin/gistory',
  npm: npmUrl,
  author: 'dhaupin',
  license: 'MIT',
  keywords:
    'prompt manager, AI prompt library, prompt templates, encrypted sync, one-time secrets, secure secret sharing, prompt organizer, ChatGPT prompts, Claude prompts, prompt variables',

  robots: { aeo: { aiBots: 'allow' } },
  maker: { label: 'Creadev.org', url: 'https://creadev.org' },
  org: { name: 'Creadev.org', url: 'https://creadev.org' },

  profile: 'landing',
  mount: { path: '/', mode: 'root' },

  // The app keeps its own Jekyll/pagefind docs rig. coreforge owns the identity,
  // release lane and output audits; the docs half stays app-owned.
  docs: {
    enabled: false,
    title: 'Gistory docs',
    url: 'https://docs.creadev.org/gistory',
    host: 'https://docs.creadev.org',
    baseurl: '/gistory',
  },

  layout: { kit: 'default' },
  theme: {
    pack: 'default',
    themeKey: 'site-theme',
    schemeKey: 'site-paint-scheme',
    defaultMode: 'light',
    defaultScheme: 'petrol',
  },

  web: {
    mode: 'external',
    root: '.',
    dist: 'dist',
    build: 'build',
    identityView: false,
    tokens: false,
  },

  build: { prebuild: [], postbuild: [], check: [], verify: [] },
  performance: { jsKb: 200, cssKb: 30 },

  nav: [],
  footerExtras: [],
  apps: [],
  routes: [],
}
