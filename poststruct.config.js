// poststruct.config.js — audit the BAKED tree and the docs source prose.
//
// prestruct owns SEO before the build; poststruct owns the artifact that
// actually ships. `language.textDirs` extends the prose module to the Jekyll
// source under docs/, so the docs site is held to the same dash and voice
// rules as the baked pages. The prose and negative-echo packs are armed from
// the installed poststruct tarball (packs are loaded by path; nothing is
// downloaded).
export default {
  dir: 'dist',

  language: {
    textDirs: ['docs'],
  },

  checks: {
    // The family default is fail; state it here because this repo once
    // silenced it for a house voice that used em dashes.
    'language/dash-class': 'fail',
    // `#/` is the app's hash route, not an in-page fragment. The links module
    // correctly flags a missing anchor; every landing nav link is a route.
    'links/anchor-missing': 'off',
    // Markdown inline code is replaced with a single space by the prose
    // extractor, so a table cell like `| bun run typecheck |` reads as
    // " - ,". The rule is a real typo check on rendered prose, but the
    // source tree's code spans make it fire on valid Markdown.
    'language/space-before-punct': 'off',
    // docs/ deliberately names source files and npm commands in prose
    // (`scripts/check-docs.mjs`, `npm run lint:docs`); the rule is meant for
    // shipped marketing copy, not the docs runbook.
    'language/code-residue': 'off',
  },

  packs: [
    'node_modules/poststruct/packs/public/prose',
    'node_modules/poststruct/packs/public/voice-negative-echo',
  ],

  // The tree is clean: og:image companions, description lengths, and skip
  // links are fixed. Any new warning fails the audit.
  maxWarnings: 0,

  frontmatter: {
    rules: [
      {
        files: 'docs/**/*.md',
        // `version` stays a presence check in check-docs.mjs: the docs
        // legitimately spell it both `'1.0'` and `1.0.0`, and poststruct's
        // small YAML reader types a quoted numeric as number, so one type
        // cannot describe the whole tree. The other four are stable.
        required: {
          permalink: 'string',
          layout: 'string',
          title: 'string',
          nav_order: 'number',
        },
      },
    ],
  },
}
