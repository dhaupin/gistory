// poststruct.config.js — audit the BAKED tree, after prestruct and the build.
//
// prestruct owns SEO before the build; poststruct owns the artifact that
// actually ships. This config is deliberately narrow: it turns off two rules
// that describe another house voice, pins the warning budget so a new warning
// is a CI finding, and moves the docs frontmatter contract into poststruct's
// frontmatter module (the rest of scripts/check-docs.mjs — nav, internal
// links, the single-h1 and url contract — still needs the source tree).
export default {
  dir: 'dist',

  checks: {
    // Gistory's house voice uses em dashes. The family default bans them, but
    // that is a taste rule, not an artifact defect; the rest of the language
    // module (markup leaks, cliches, lorem ipsum) stays armed.
    'language/dash-class': 'off',
    // `#/` is the app's hash route, not an in-page fragment. The links module
    // correctly flags a missing anchor; every landing nav link is a route.
    'links/anchor-missing': 'off',
  },

  // Current honest backlog: og:image dims (6), description length (4), and
  // skip links (6). A new warning over this number fails the audit.
  maxWarnings: 16,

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
