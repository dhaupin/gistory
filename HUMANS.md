# HUMANS.md

Things an agent cannot finish from the repository. Each item is a dashboard
action, an account-level decision, or a verification that needs a human. Durable
mechanics live in [`DEPLOY.md`](DEPLOY.md); this file is the short list of
blockers.

Do not put secret values, database ids, or account-specific identifiers in this
file. Mark the box when the action is done, and add a date or a link to the
receipt if the step needs an audit trail.

## Before the first production deploy

- [ ] Create the Cloudflare D1 database and bind it as `GISTRY_DB` for both
      production and preview.
- [ ] Create the R2 bucket and bind it as `GISTRY_SECRETS` if one-time-secret
      payloads should exceed the D1 fallback.
- [ ] Connect the Git repository to a Cloudflare Pages project, with the build
      command and `dist` output directory from `DEPLOY.md`.
- [ ] Add the custom domain and let Cloudflare issue the certificate.
- [ ] Generate the VAPID pair offline and add the public, private, and subject
      values to Pages. The private key is a secret.
- [ ] Create the Turnstile widget and set both the server secret and the public
      build-time site key, or deliberately leave both unset.
- [ ] Set `GISTRY_MAINTENANCE_TOKEN` in Pages and in GitHub Actions. They must
      be the same value.
- [ ] Set the `GISTRY_SITE_URL` repository variable used by maintenance.
- [ ] Create the GitHub `production` environment and decide whether it needs
      required reviewers or a wait timer.
- [ ] Add the Cloudflare API token, account id, and D1 database id as
      environment secrets, then run the migration workflow once.
- [ ] Verify `/api/health`, `/security/`, and `/.well-known/security.txt` on the
      deployed origin.

## Billing, only if paid plans are enabled

- [ ] Create the Stripe products and prices that match the catalog in
      `src/lib/billing-plans.ts`. The catalog is the source; this file
      deliberately does not duplicate prices.
- [ ] Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the
      `STRIPE_PRICE_PRO_*` values in Pages.
- [ ] Register the webhook endpoint `/api/billing/webhook/stripe` and subscribe
      it to the events the adapter normalizes.
- [ ] Decide the tax posture: Stripe Tax, registrations, and whether displayed
      prices are tax-inclusive.
- [ ] Decide the refund, cancellation, grace, and failed-payment policy, and
      configure the Customer Portal to match.
- [ ] Run a test-mode checkout bound to a real chain, then confirm the webhook
      grants Pro and the billing desk shows the renewal.
- [ ] Close the founder launch window by removing or rotating the founder price
      ID when the offer ends.

## Release and package

- [x] Published coreforge 1.11.0 to npm (2026-12-27). Gistory now pins
      `coreforge@1.11.0`, carries the `notFound` config block, and records the
      1.11.0 receipt in `.coreforge/stamp.json`.
- [ ] Bootstrap the npm package once from a maintainer machine. Trusted
      Publishing cannot create a brand-new package.
- [ ] Add the npm Trusted Publisher entry for this repository and the release
      workflow.
- [ ] Add the PyPI Trusted Publisher (pending publisher) for project
      `gistory-sync`: owner `dhaupin`, repository `gistory`, workflow
      `publish.yml`, environment `pypi`. PyPI must know the project before the
      first OIDC upload; the lane builds the wheel and sdist from `python/`.
      Create the GitHub `pypi` environment too (no required reviewers is fine).
- [ ] Cut the first tag, then verify the served tarball, provenance, and GitHub
      release asset, plus the PyPI wheel and sdist hashes.
- [ ] Rotate a leaked credential immediately. VAPID rotation also requires
      users to toggle background sync off and on once.

## Decisions only a maintainer can make

- [ ] The domain, contact address, and security-reporting identity in
      `SECURITY.md` and `public/.well-known/security.txt`.
- [ ] Terms, privacy policy, tax jurisdiction, and refund language.
- [ ] Whether this deployment offers paid plans at all, or stays free/manual.
- [ ] Incident response ownership and the private escalation channel.
- [ ] Any partnership, sponsorship, or commercial support arrangement.

## Verification after a deploy

- [ ] Pair two devices, sync a change, and confirm both converge.
- [ ] Create and reveal a one-time secret; confirm the second reveal fails.
- [ ] Open the billing desk and confirm the provider mode and plan state.
- [ ] Check the deployment log for secret values, chain ids, or prompts.
- [ ] Confirm the maintenance workflow runs and the sweep is not skipped.
