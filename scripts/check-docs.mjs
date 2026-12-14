#!/usr/bin/env node
// check-docs.mjs — docs consistency gate for docs/ (pre-freestruct).
//
// Checks, all fail-fast with file+line style errors:
//   1. FRONTMATTER — the permalink/layout/title/nav_order key+type contract
//      now lives in poststruct.config.js (`poststruct audit --module
//      frontmatter`, wired as `lint:docs:frontmatter`); this script keeps the
//      `version` presence check (its spellings are not one YAML type) and the
//      permalink rules poststruct does not express: non-empty, unique,
//      absolute-pathed.
//   2. NAV        — _data/nav.yml lists each page's deployment URL exactly
//      once, every listed URL resolves to a page permalink, and every page
//      is listed (a page the nav forgets is a page nobody reaches).
//   3. LINKS      — every internal href "/gistory/..." inside a page matches
//      a real page permalink (freestruct --strict also checks broken links
//      post-build; this is the cheap pre-flight that runs everywhere).
//   4. ONE H1     — every page carries exactly one markdown h1 (`# ...`),
//      the per-page heading both crawlers and the h1-as-title convention
//      need; a second h1 splits the page's topical signal, a missing one
//      has Jekyll emit no h-level-1 at all.
//   5. URL CONTRACT — freestruct.config.yml must not bake the deploy path
//      into site.url. The engine appends basePath itself
//      (canonical = site.url + basePath + slug, engine/urls.js), so a url
//      that already ends in the deploy dir doubles it and 404s every
//      injected metadata URL (canonical, og:url, og:image, feed).
//
//   node scripts/check-docs.mjs   (wired as `npm run lint:docs`)
//   node scripts/check-docs.mjs --docs <dir>   (test override)

import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const docsArg = process.argv.indexOf('--docs')
const docsDir = docsArg !== -1 ? process.argv[docsArg + 1] : join(here, '..', 'docs')
const NAV_URL_PREFIX = '/gistory'
// The other four required keys are type-checked by poststruct. `version` is
// spelled both `'1.0'` and `1.0.0` in the tree, which poststruct's YAML subset
// reads as number vs string, so only its presence is checked here.
const REQUIRED_PRESENT = ['version']

const errors = []
const err = (file, line, msg) => errors.push(`${relative(process.cwd(), file)}:${line}: ${msg}`)

// ---- collect pages (Markdown files anywhere under docs/, excluding hidden) --
const pages = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.name.endsWith('.md')) pages.push(full)
  }
}
walk(docsDir)
if (pages.length === 0) {
  console.error('CHECK-DOCS: FAIL — no pages found under docs/')
  process.exit(1)
}

// ---- 1. frontmatter --------------------------------------------------------
const frontmatterOf = {}
for (const file of pages) {
  const src = readFileSync(file, 'utf8')
  if (!src.startsWith('---')) { err(file, 1, 'missing frontmatter block'); continue }
  const end = src.indexOf('---', 3)
  if (end === -1) { err(file, 1, 'unterminated frontmatter block'); continue }
  const head = src.slice(3, end)
  const lines = head.split('\n')
  const map = {}
  lines.forEach((line, i) => {
    const m = line.match(/^([a-z_]+):\s*(.*)$/i)
    if (m) map[m[1]] = { value: m[2].trim(), line: i + 2 }
  })
  for (const field of REQUIRED_PRESENT) {
    if (!map[field] || map[field].value === '') err(file, 1, `frontmatter field "${field}" missing`)
  }
  const permalink = map.permalink?.value
  if (permalink && !/^(\/|https?:)/.test(permalink)) {
    err(file, map.permalink?.line ?? 0, `permalink "${permalink}" must be an absolute path like /getting-started`)
  }
  frontmatterOf[file] = { ...map, _lineOf: (f) => map[f]?.line ?? 1, permalink, title: map.title?.value, _end: end + 4 }
}
const permalinks = new Map()
for (const [file, fm] of Object.entries(frontmatterOf)) {
  if (fm.permalink) {
    if (permalinks.has(fm.permalink)) err(file, fm._lineOf('permalink'), `duplicate permalink ${fm.permalink} (also in ${permalinks.get(fm.permalink)})`)
    permalinks.set(fm.permalink, file)
  }
}

// ---- 2. nav ↔ permalinks ---------------------------------------------------
const navFile = join(docsDir, '_data', 'nav.yml')
if (!existsSync(navFile)) {
  err(navFile, 1, 'missing — the layout reads it, so the docs have no nav')
} else {
  const navUrls = [...readFileSync(navFile, 'utf8').matchAll(/url:\s*(\S+)/g)].map(m => m[1])
  for (const url of navUrls) {
    if (permalinks.has(url)) continue
    if (!url.startsWith(NAV_URL_PREFIX)) {
      err(navFile, 1, `nav URL "${url}" does not start with ${NAV_URL_PREFIX}`)
      continue
    }
    // permalinks stored without the baseurl; nav carries deployment paths.
    const bare = url.replace(NAV_URL_PREFIX, '') || '/'
    const home = bare === '/' ? '/' : bare.replace(/\/$/, '')
    if (!permalinks.has(bare) && !permalinks.has(home)) {
      err(navFile, 1, `nav URL "${url}" has no page (permalink "${bare}" or "${home}" missing)`)
    }
  }
  const listed = new Set(navUrls.map(u => (u === NAV_URL_PREFIX + '/' ? '/' : u.replace(NAV_URL_PREFIX, '').replace(/\/$/, ''))))
  for (const [permalink, file] of permalinks) {
    // Release-draft pages under discussions/ are exempt from nav listing
    // (the prestruct docs pattern: they are copy sources for community
    // announcements, reachable by link; frontmatter + links still checked).
    if (file.includes('/discussions/')) continue
    if (permalink === '/' && listed.has('/')) continue
    if (!listed.has(permalink)) err(file, frontmatterOf[file]._lineOf('permalink'), `page not listed in _data/nav.yml`)
  }
}

// ---- 3. internal links -----------------------------------------------------
// Internal links are ROOT-ABSOLUTE ("/gistory/...") — the shape every page in
// this repo already uses. A page-relative link resolves against the SERVED
// page URL at render time, and this repo's index pages carry a no-slash
// permalink (permalink: /discussions), so the browser sees /gistory/discussions
// as a FILE and "./announcing-v0.9.0" resolves to /gistory/announcing-v0.9.0 —
// a 404 (the exact break this session fixed; the old regex only matched
// leading-slash targets, so it never saw the relative link). External links
// are the author's business; every other target must be a root-absolute
// /gistory link to a real page.
for (const file of pages) {
  const src = readFileSync(file, 'utf8')
  // Kramdown's exact escape sequence.
  const body = src.replace(/\{\{\s*'\{\{'\s*\}\}|{{ '\{\{'' }}'/g, '{{ ').replace(/\{\{\s*'\}\}'\s*\}\}|{{ '\}\}'' }}'/g, ' }}')
  const targets = [...body.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1])
  for (const raw of targets) {
    const target = raw.split('#')[0].split('?')[0]
    if (!target) continue
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue // external / scheme
    if (!target.startsWith('/')) { err(file, 1, `internal link "${target}" must be root-absolute (start with ${NAV_URL_PREFIX}/), not page-relative — a relative link resolves against the served URL and lands one level off on a no-slash permalink page`); continue }
    if (!target.startsWith(NAV_URL_PREFIX)) { err(file, 1, `internal link "${target}" should start with ${NAV_URL_PREFIX}`); continue }
    const bare = target.replace(NAV_URL_PREFIX, '') || '/'
    const home = bare === '/' ? '/' : bare.replace(/\/$/, '')
    if (!permalinks.has(bare) && !permalinks.has(home)) err(file, 1, `internal link "${target}" has no page`)
  }
}

// ---- 4. one h1 -------------------------------------------------------------
// The per-page h1 is the heading crawlers bind to <title> — exactly one per
// page: more splits the topical signal, none means no crawlable h1 at all.
for (const file of pages) {
  const src = readFileSync(file, 'utf8')
  const body = src.slice(src.indexOf('\n---', 3) + 1)
    // Fence strips first: copy-source blocks (the ~~~md announcement template)
    // legitimately carry headings that are content, not page structure.
    .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '')
  const h1s = [...body.matchAll(/^#\s+[^\n]+/gm)]
  if (h1s.length === 0) err(file, 1, 'page has no markdown h1 ("# …") — every doc page needs one')
  else if (h1s.length > 1) err(file, 1, `page has ${h1s.length} h1s (${h1s.map(h => JSON.stringify(h[0].slice(0, 40))).join(', ')}) — exactly one per page`)
}

// ---- 5. url contract (no basePath baked into site.url) --------------------
// freestruct computes canonical = site.url + basePath + slug (engine/urls.js).
// A site.url that already ends in the deploy dir therefore doubles it
// (/gistory/gistory/), 404ing every injected metadata URL. The canon shape
// (the other nine lanes) keeps site.url bare + basePath as the prefix.
{
  const cfgFile = join(docsDir, 'freestruct.config.yml')
  if (!existsSync(cfgFile)) {
    err(cfgFile, 1, 'missing — the docs lane needs freestruct.config.yml')
  } else {
    const cfg = readFileSync(cfgFile, 'utf8')
    const urlMatch = cfg.match(/^\s*url:\s*(\S+)\s*$/m)
    const bpMatch = cfg.match(/^\s*basePath:\s*(\S+)\s*$/m)
    const url = urlMatch ? urlMatch[1].replace(/["']/g, '') : null
    const bp = bpMatch ? bpMatch[1].replace(/["']/g, '') : null
    const lineOf = (m) => (m ? cfg.slice(0, m.index).split('\n').length : 1)
    if (bp && url && (url.replace(/\/+$/, '') === bp || url.replace(/\/+$/, '').endsWith(bp))) {
      err(cfgFile, lineOf(urlMatch), `site.url "${url}" already ends in basePath "${bp}" — freestruct appends basePath itself, so this doubles the prefix (canonical ${url}${bp === '/' ? '' : bp}/...). Keep site.url bare (the host) and let basePath carry the deploy dir.`)
    }
  }
}

if (errors.length) {
  console.error(`CHECK-DOCS: FAIL (${errors.length} error(s))`)
  for (const e of errors) console.error('  ' + e)
  process.exit(1)
}
console.log(`CHECK-DOCS: PASS (${pages.length} pages, frontmatter + nav + links + one h1)`)
