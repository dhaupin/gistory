// test/seo-trailing-slash.test.cjs - the public-page URL law.
//
// Cloudflare Pages serves dist/<route>/index.html at /<route>/ and 308s
// /<route> to it. A canonical or sitemap entry that names the slashless form
// therefore points at a redirect, and every internal link pays that round
// trip. The prerender route paths and the public links must use the served
// (trailing-slash) form; the home route stays "/".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = resolve(__dirname, '..');
const PUBLIC_PATHS = ['why', 'what', 'security', 'about', 'terms', 'privacy'];
const LINK_FILES = [
  'src/components/SiteNav.tsx',
  'src/components/Footer.tsx',
  'src/components/WhyPage.tsx',
  'src/components/WhatPage.tsx',
  'src/components/SecurityPage.tsx',
  'src/components/Lander.tsx',
  'src/components/AboutPage.tsx',
  'src/components/SecretsPage.tsx',
  'src/components/SharePage.tsx',
];

test('every prerendered public route uses the trailing-slash form', async () => {
  const cfg = await import(pathToFileURL(join(ROOT, 'ssr.config.js')).href);
  for (const route of cfg.default.routes) {
    if (route.path === '/') continue;
    assert.match(
      route.path,
      /\/$/,
      `route "${route.path}" must end with "/" so canonical/sitemap name the URL Pages serves`
    );
  }
});

test('public page links use the trailing-slash form', () => {
  for (const file of LINK_FILES) {
    const src = readFileSync(join(ROOT, file), 'utf8');
    for (const page of PUBLIC_PATHS) {
      assert.ok(
        !new RegExp(`href="/${page}"`).test(src),
        `${file}: href="/${page}" must be href="/${page}/" (Pages 308s the slashless form)`
      );
    }
  }
});
