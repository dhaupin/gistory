# Deploying Gistory

Everything the product needs lives in this repo: the static app (Vite → `dist/`), the `/sync` API (repo-root `functions/` Pages Functions over one D1 database), the one-time-secrets and passkey routes, the sync engine npm package, and the maintenance workflows. This file is the complete setup and operations runbook — the README is the [npm landing](https://www.npmjs.com/package/gistory-sync) for the sync engine, so all of it lives here now.

**Start here:** [README](README.md) (npm landing) · [npm package](https://www.npmjs.com/package/gistory-sync) · [AGENTS](AGENTS.md) (deep mechanics) · [HUMANS](HUMANS.md) (human-only blockers) · [Security, audits & status](https://gistory.creadev.org/security/) (public trust center) · [Security policy](SECURITY.md) (private reports) · [Docs](https://docs.creadev.org/gistory) · [Source](https://github.com/dhaupin/gistory) · [Creadev.org](https://creadev.org). `DEPLOY.md`, `HUMANS.md`, and `SECURITY.md` ship in the npm tarball, so a self-hoster gets the runbook, the human-only checklist, and the disclosure policy without cloning. The tarball also carries `schema.sql`, `migrations/`, `scripts/db-migrate.mjs`, `scripts/db-maintain.mjs`, and `wrangler.deploy.example.toml`; the Pages Functions source still comes from the checkout.

## Local development

```bash
git clone https://github.com/dhaupin/gistory.git
cd gistory
npm ci            # reproducible; uses the tracked package-lock.json
bun run db:migrate:local
bun run build     # dist/ must exist before Pages serves it
npx wrangler pages dev dist
```

`bun run dev` alone runs the Vite frontend without the `/sync` API; point it at a deployed API instead with `VITE_SYNC_URL`.

### coreforge cutover

`site.config.js` is the identity source. The app is declared as an external
root-level web surface:

```js
web: {
  mode: 'external',
  root: '.',
  dist: 'dist',
  build: 'build',
  identityView: false,
  tokens: false,
}
```

The app keeps `src/`, `index.html`, `vite.config.ts`, `ssr.config.js`,
`functions/`, `migrations/`, and the service-worker build. coreforge owns the
identity, the release lane, and the output audits (`HEAD`, `SHIPPED`, `PERF`,
`LOCK`, `RELEASE LANE`). It never writes or judges the app source in external
mode.

`docs.enabled` stays `false`: Gistory's docs tree, pagefind index, and
freestruct workflow are mature and remain app-owned. Turning the shell docs lane
on is a separate migration (frontmatter, nav, layout, theme, docs gems), not an
app cutover.

Commands:

```bash
npm run sync       # regenerate the derived coreforge surfaces
npm run check      # identity, docs URL, output, lock and release-lane contract
npm run doctor     # the wider receipt pass
npm run update     # bring shell-owned files forward after a coreforge bump
```

The Pages build command can stay `npm run build`; it runs the same app pipeline
coreforge invokes. Running `npx --no-install coreforge build` adds the HEAD and
shipped-tree audits to a local build.

**Dependency pin:** this branch installs the public coreforge main/staging
snapshot `bc90944`, which carries the merged 1.11.0 line plus T372/T373
external-app support. It is a pre-release snapshot, not a 1.11.0 package:
coreforge's `package.json` still says 1.10.5, and `bc90944` is newer than the
`core/1.11.0-integration` branch (that branch predates T372/T373). The install
is reproduced from `https://github.com/dhaupin/coreforge/archive/bc90944.tar.gz`.
At cutover, replace it with `"coreforge": "^1.11.0"`, run `npm install`, then
regenerate the lane with `npx --no-install coreforge publish declare
--publishes npm --tag-trigger` and re-run `npm run update --adopt` so
`.coreforge/stamp.json` records the released version.

**Preview limits:** a Cloudflare Pages preview on the free tier has no D1
binding or runtime secrets, so `/sync`, billing, and VAPID wake paths are
expected to report as unavailable there. The static app, prerendered pages, and
all output audits are still exercised.

## First-deploy checklist

The whole product — static app **and** `/sync` API — ships as one Pages project. Pages serves assets from `dist/` and the API from `functions/` in the same deployment; there is no separate Worker.

1. **Create the database**

   ```bash
   npx wrangler d1 create gistory
   ```

2. **Apply the schema** — migrations, not the flattened `schema.sql` (see [Schema changes](#schema-changes) for why):

   ```bash
   cp wrangler.deploy.example.toml wrangler.deploy.toml   # paste database_id
   bun run db:migrate:remote
   ```

3. **Connect the repo** to a Pages project (Dashboard → Workers & Pages → Create → Pages → Connect to Git).

   - Build command: `bun run build` (or `npm run build`)
   - Build output directory: `dist`

   The `functions/` directory is detected automatically.

4. **Add the D1 binding** — Settings → Bindings → Add → **D1 database**

   - Variable name: `GISTRY_DB`
   - Database: the one you created

   Add it for **both production and preview**, then redeploy. The name `GISTRY_DB` is the only database identifier that lives in the source code, and binding names are not secret.

   ### No database ids in this repository

   Gistory is open source, so **no real D1 `database_id` is committed**. The binding is configured in the Cloudflare dashboard instead. That is the supported mechanism: Cloudflare bindings are **not** environment variables — `env.GISTRY_DB` is a binding object injected by the platform, and a Wrangler config file has no variable interpolation, so no secret or `[vars]` entry can supply a database id.

   `wrangler.toml` deliberately **omits** `pages_build_output_dir`. Per [Cloudflare's docs](https://developers.cloudflare.com/pages/functions/wrangler-configuration/), a Wrangler file containing that key becomes the *source of truth* and locks the dashboard's binding fields. Leaving it out keeps the file in "local development only" mode, so the dashboard owns preview/production bindings and the repo stays free of infrastructure identifiers. With the default setup, `wrangler pages deploy` prints a warning that the file is "used for local development only" — expected; Git integration deploys read the build and binding settings from the dashboard instead.

   ### File-as-source-of-truth (alternative)

   If you deploy with `wrangler pages deploy` from CI and have no dashboard access, uncomment `pages_build_output_dir = "dist"` and add your real id to `wrangler.toml`. That approach *does* put the id in the repo, so it is only recommended for a private fork.

5. **Configure background sync (optional)** — Settings → **Variables and Secrets** (add for production AND preview, then redeploy):

   | Variable | Value | Type |
   |---|---|---|
   | `VAPID_PUBLIC_KEY` | base64url P-256 public key | Text |
   | `VAPID_PRIVATE_KEY` | base64url private scalar | **Secret** |
   | `VAPID_SUBJECT` | `mailto:` + your contact address, one string, no space after the colon | Text |

   Generate the pair offline with `node scripts/vapid-keygen.mjs` — nothing is fetched, the private key never leaves the machine that prints it.

   - **Which is a secret:** only `VAPID_PRIVATE_KEY`. It signs every wake (JWS `Authorization` header) and must not ship anywhere. The public key is deliberately public (`GET /sync/subscribe` hands it to any `pushManager.subscribe` call), and the subject is just the `sub` claim the push service uses as a contact/abuse handle — RFC 8292 needs a real shape (`mailto:you@example.com`), not a verified address.
   - **Verify,** after the next deploy: `GET /sync/subscribe` answers `{"enabled":true,"publicKey":"…"}`, and the Settings row switches from "not configured" to a working toggle.
   - **Rotation caveat:** browsers subscribe against the CURRENT public key. Generating a new pair means every phone with Background sync on must toggle it off and on once to re-subscribe, so rotate only if the key leaked, not on a whim.
   - **Mind the kind:** `GISTRY_DB` (step 4) is a *binding*, but the `VAPID_*` entries are plain environment variables — set them here, not as bindings.

6. **Custom domain** — Settings → Custom domains → `gistory.creadev.org`.

7. **Verify** — open the app, enable sync in Settings, pair a second device with the QR. Both devices should show each other in the chain's device list.

8. **Verify the trust surface** — open `/security/` and `/.well-known/security.txt`, then call the public probe:

   ```bash
   curl -fsS https://gistory.creadev.org/api/health | jq .
   curl -fsS https://gistory.creadev.org/.well-known/security.txt
   ```

   The page should show the live status card as healthy; the probe should name the relay and D1 checks and should contain no chain ids, prompts, or secret values. If D1 is missing or broken, the probe answers `503` and the card says degraded. If the page says unavailable, the Pages Function route is not deployed at this origin.

## Environment, secrets, and bindings

This is the canonical inventory. Cloudflare's **Variables and Secrets** screen
calls a readable value **Text** and a write-only value **Secret**. A **binding**
is a platform object (D1, R2), not an environment variable; it is configured on
the Bindings screen and cannot be supplied by `[vars]` or a `.env` file. A
`VITE_*` value is compiled into the browser bundle, so treat it as public.

Set runtime values for **both production and preview**, then redeploy. A secret
saved once cannot be read back from the dashboard; store the source value in
your password manager.

### Pages runtime: bindings

| Name | Type | Required | Purpose |
|---|---|---|---|
| `GISTRY_DB` | D1 binding | Yes | Sync, secrets, billing, and passkey storage. Missing it is a visible 500/503, never a silent fallback. |
| `GISTRY_SECRETS` | R2 binding | Optional | One-time-secret payload bytes. Without it the relay uses the D1 `payload` column, capped at 1 MB. |

### Pages runtime: variables

| Name | Type | Required | Purpose |
|---|---|---|---|
| `GISTRY_BILLING` | Text | No | Adapter selector: `manual` (default), `none`, or `stripe`. |
| `GISTRY_PRO_CODE` | Secret | No | One or more comma-separated manual Pro codes. Anyone holding a code can grant themselves Pro, so treat it as a credential. |
| `GISTRY_MAINTENANCE_TOKEN` | Secret | No | Bearer for `POST /api/secrets/sweep`. Must match the GitHub Actions secret of the same name. |
| `GISTRY_TURNSTILE_SECRET` | Secret | No | Server-side Turnstile verification. Set it together with `VITE_TURNSTILE_SITE_KEY`. |
| `GISTRY_SITE_URL` | Text | No | Canonical origin used for billing checkout/portal redirects. Also a GitHub Actions repository variable for maintenance. |
| `GISTRY_WEBAUTHN_RP_ID` | Text | No | Passkey relying-party id. Defaults to the request hostname. |
| `GISTRY_WEBAUTHN_ORIGIN` | Text | No | Exact passkey page origin. Defaults to the request origin. Needed when Vite (`:5173`) and Wrangler (`:8788`) differ. |
| `VAPID_PUBLIC_KEY` | Text | No | Public P-256 key for background-sync wake. Deliberately public. |
| `VAPID_PRIVATE_KEY` | Secret | No | Private VAPID scalar. Signs every wake; never expose it. |
| `VAPID_SUBJECT` | Text | No | RFC 8292 `mailto:` or `https:` contact for the push service. |
| `STRIPE_SECRET_KEY` | Secret | Conditional | Stripe API key. Required only when `GISTRY_BILLING=stripe`. |
| `STRIPE_WEBHOOK_SECRET` | Secret | Conditional | Stripe endpoint signing secret. Required only when `GISTRY_BILLING=stripe`. |
| `STRIPE_PRICE_PRO_MONTHLY` | Text | Conditional | Stripe price ID for the monthly Pro offer. |
| `STRIPE_PRICE_PRO_YEARLY` | Text | Conditional | Stripe price ID for the yearly Pro offer. |
| `STRIPE_PRICE_PRO_LIFETIME` | Text | Conditional | Stripe price ID for the standard lifetime offer. |
| `STRIPE_PRICE_PRO_FOUNDER` | Text | Optional | Stripe price ID for the limited founder lifetime. When absent, the billing desk hides that card. |
| `STRIPE_API_BASE` | Text | No | Test/proxy override only. Leave unset in production. |

The price IDs are not secrets; they are public identifiers. The **amount** shown
on `/pricing/` comes from `src/lib/billing-plans.ts`, while the configured Stripe
price ID is what Stripe actually charges. Create the Stripe prices first and
make them match the catalog.

### Pages build: public variables

These are read by Vite at build time and embedded in the client bundle. Never
put a secret in a `VITE_*` value.

| Name | Type | Required | Purpose |
|---|---|---|---|
| `VITE_SYNC_URL` | Text (public) | No | Absolute API origin when the frontend is served separately from the Functions. |
| `VITE_SITE_URL` | Text (public) | No | Canonical site URL used by page metadata. |
| `VITE_TURNSTILE_SITE_KEY` | Text (public) | Conditional | Browser Turnstile site key. Set with `GISTRY_TURNSTILE_SECRET`, or leave both unset. |

### GitHub Actions: repository or `production` environment values

Prefer **Settings → Environments → production → Environment secrets** for an
open-source repository; the migrate job declares that environment.

| Name | Type | Required | Purpose |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Secret | Yes for migrations/maintenance | Token with *Account → D1 Database → Edit*. |
| `CLOUDFLARE_ACCOUNT_ID` | Secret or variable | Yes for migrations/maintenance | Cloudflare account id. |
| `CLOUDFLARE_D1_DATABASE_ID` | Secret or variable | Yes for migrations/maintenance | D1 database id from `wrangler d1 create`. |
| `GISTRY_MAINTENANCE_TOKEN` | Secret | Yes for maintenance | Same value as the Pages runtime secret. |
| `GISTRY_SITE_URL` | Repository variable | No | Target origin for the maintenance sweep; defaults to the production host. |

`GITHUB_TOKEN` is provided by Actions; do not create it.

### CLI-only

| Name | Type | Purpose |
|---|---|---|
| `GISTORY_SECRET_PASSWORD` | Secret (local shell) | Non-interactive password fallback for `gistory-sync secrets open`. It is a client-side convenience, never a relay variable. |

Human-only steps that cannot be completed from the repository are tracked in
[`HUMANS.md`](HUMANS.md).

## Schema changes

`schema.sql` can only ever *build* a database — re-running it against one that already exists does nothing, so it can never add a column to a live database. Schema changes therefore live in numbered files under `migrations/`:

```bash
bun run db:migrate:check      # build a fresh DB from the full history, verify it
bun run db:migrate:local      # apply pending migrations to local D1
bun run db:migrate:remote     # apply pending migrations to real D1
bun run db:migrate:status     # list applied/pending, change nothing
```

To add a column, create `migrations/0002_something.sql` containing the `ALTER TABLE …`, then run the migrate command. Never edit a migration that has already been applied: the runner records a checksum per file and refuses to continue if an applied one changes, because that silently leaves existing databases stranded on the old shape.

The relay's schema lives in `migrations/` and is applied by `scripts/db-migrate.mjs`, which records what each database has already applied and refuses to run if an applied file has since changed.

### Applying migrations from GitHub Actions

`.github/workflows/migrate.yml` runs the same command, triggered two ways:

- **Actions → Migrate D1 → Run workflow** (works from the GitHub mobile app). Defaults to a dry run that reports pending migrations without writing; untick *dry run* to apply.
- **Automatically** on any push to `main` that touches `migrations/`.

Add these three secrets in GitHub (Settings → Secrets and variables → Actions):

| Secret | What it is |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token with *Account → D1 Database → Edit* |
| `CLOUDFLARE_ACCOUNT_ID` | Account holding the D1 database |
| `CLOUDFLARE_D1_DATABASE_ID` | From `wrangler d1 create gistory` |

**These are never written to the repository.** GitHub stores them encrypted and only exposes them to a workflow run — there is nothing to commit and no `.env` file, so an open-source repo is not a problem here. The workflow writes the database id into `wrangler.deploy.toml` at run time, which is why that file is gitignored.

**Prefer environment secrets in an open-source repo.** The migrate job declares `environment: production`, so the tighter home for these is **Settings → Environments → production → Environment secrets** rather than repository secrets. Same three names, same workflow, but they are then only readable by jobs that declare that environment. Use whichever you prefer; both work with the workflow as written. Before it touches the database the workflow re-runs typecheck, the sync smoke test and the migration-history check on the same commit, and sits behind the `production` environment — add required reviewers or a wait timer there for a human in the loop.

## Maintenance (prune, retention, test debris)

The relay is append-only by design, so a scheduled job prunes the tables and rows that would otherwise grow forever:

- **`rate_limits`** — full sweep of long-expired buckets.
- **`blobs`** — per chain, only the newest few full-state snapshots are kept (default 5). Any surviving snapshot is a complete restore point, and the client jumps its watermark to `serverSeq` when a pull page comes back empty, so old sequence numbers disappearing costs a device nothing.
- **`live-test-*` chains** — debris from `bun run sync:live`, removed whole once past a 7-day grace / 30-day age window. Chains with no blobs are included — the obvious `MAX(created_at) < x` check is NULL for them and they would otherwise survive forever.
- **Stale devices** — `last_seen` older than 90 days; one handshake re-registers, nothing server-side needs the row.
- **Stale wake targets** — no confirmed stamp for 30 days.

Real sync chains are **never** deleted — the server cannot tell "on holiday since March" from "abandoned", and guessing wrong destroys the only server-side copy of a synced library. There is deliberately no endpoint that deletes a chain.

Run it yourself:

```bash
bun run db:maintain:local              # local .wrangler state
bun run db:maintain:local -- --status  # report what WOULD be pruned
bun run db:maintain:remote             # real D1 (needs wrangler.deploy.toml)
bun run db:maintain:check              # verifies the SQL on in-memory SQLite
```

`.github/workflows/maintenance.yml` runs the remote path daily (03:17 UTC) after re-running the full verify suite on the same commit, and prints row counts every run. A manual dispatch defaults to a dry run; untick `dry_run` to apply.

## Storage (D1 / SQLite)

| Table | Purpose |
|-------|---------|
| `chains` | chain id, created_at, version, push_hash (write-secret hash) |
| `devices` | device id → chain, name, last_seen, last_ip |
| `blobs` | `(chain_id, seq)` → encrypted payload, author device, created_at |
| `rate_limits` | throttle buckets: key, window_start, count |
| `push_subscriptions` | wake targets: endpoint, keys, last_seen |
| `secrets` | one-time share metadata, claim state, wrapped key, payload (R2 object key or D1 fallback), reveal receipt |
| `secret_entitlements` | hashed bearer token, subject, tier, limits JSON, expiry |
| `secret_usage` | append-only daily create/byte ledger (one row per admitted create; pruned after 90 days) |
| `subject_plans` | authoritative current plan for a subject (source, status, period end) |
| `billing_links` | subject → provider customer/subscription mapping |
| `billing_events` | provider webhook replay fence (pruned after 90 days) |
| `billing_accounts` | opaque account ids that group a passkey subject and its chain subjects |
| `passkeys` | WebAuthn public key, algorithm, sign count, label, account id |
| `passkey_challenges` | one-use registration/login challenges, five-minute expiry |
| `passkey_sessions` | SHA-256 of short-lived enrollment sessions, five-minute expiry |
| `passkey_link_codes` | SHA-256 of one-time cross-device passkey link codes |

## One-time secrets

The secrets relay is opt-in. Without extra bindings it still works for small text-only secrets through the D1 fallback, capped at 1 MB of ciphertext; larger payloads and most images need R2.

1. **Apply the schema.** `migrations/0006_secrets.sql`, `migrations/0007_secret_usage.sql`, `migrations/0008_passkeys.sql`, `migrations/0009_passkey_accounts.sql`, and `migrations/0010_passkey_link_code_account.sql` ride the normal migration path (`migrate.yml` on a push to `main`, or `bun run db:migrate:remote`). The usage ledger is what keeps a reveal or delete from refunding the day's create budget.
2. **Create an R2 bucket (recommended).** `npx wrangler r2 bucket create gistory-secrets`, then bind it in the Pages dashboard as `GISTRY_SECRETS` (Settings → Bindings → R2 bucket). The routes use the D1 `payload` column when the binding is absent.
3. **Turnstile (optional).** Create a Turnstile widget for the Pages hostname. Set the server secret as `GISTRY_TURNSTILE_SECRET` in Pages, and the site key as `VITE_TURNSTILE_SITE_KEY` in the build environment. Registration is gated on it; if neither is set, passkey registration is open (fine for local dev; a public deployment should set both).

   **Passkey domain.** WebAuthn binds a credential to an RP id and an exact page origin. Both default to the request URL, which is correct when the app and relay share an origin. If a proxy changes the host, or local dev serves the page from `localhost:5173` and the Functions from `localhost:8788`, set `GISTRY_WEBAUTHN_RP_ID` (usually the bare hostname, e.g. `localhost`) and `GISTRY_WEBAUTHN_ORIGIN` (the exact page origin, e.g. `http://localhost:5173`). Passkeys need HTTPS or localhost.
4. **Billing (optional).** The default is `GISTRY_BILLING=manual`: set `GISTRY_PRO_CODE` to one code or a comma-separated list, and a matching code writes a manual Pro plan grant. `GISTRY_BILLING=none` hides paid offers. `GISTRY_BILLING=stripe` enables the Stripe adapter; set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the `STRIPE_PRICE_PRO_MONTHLY` / `_YEARLY` / `_LIFETIME` price IDs, plus `STRIPE_PRICE_PRO_FOUNDER` for the limited founder lifetime. List prices live in `src/lib/billing-plans.ts`: $6/month, $48/year, $199 lifetime, $149 founder; the Stripe price ID is the charge truth, so create matching prices in Stripe before enabling checkout. Stripe Checkout and the Customer Portal are hosted by Stripe; card data never reaches the relay. The webhook endpoint is `/api/billing/webhook/stripe`. The public `/pricing/` page and the in-app `/#/billing` desk read `/api/billing/plans` and `/api/billing/status`; the descriptor's `capabilities` decide which actions render. Set `GISTRY_SITE_URL` to the canonical origin when checkout redirects must not follow the request origin.
5. **Payload sweep token.** Set `GISTRY_MAINTENANCE_TOKEN` to a random value. The daily `maintenance.yml` job calls `POST /api/secrets/sweep` with it: it deletes claimed/expired/revoked payload bytes, prunes the usage ledger past 90 days, and removes R2 objects no D1 row references (a create that died between the object PUT and the metadata INSERT). Without the token the step is a visible skip. The daily D1 maintenance also drops old secret tombstones, expired entitlements, and old ledger rows.
6. **Redirects.** `public/_redirects` already serves `/s/*` and `/secrets` from the app shell. No dashboard rewrite is needed.
7. **Expiry.** The hosted creator desk offers finite TTLs only (15m, 1h, 6h, 24h, 3d, 7d). The relay API still accepts `X-Gistry-Expires-At: 0` for self-hosted/CLI callers; a free-tier unlimited secret would otherwise occupy storage until claimed or revoked.

Routes live under `/api/secrets/` (create, key, claim, password, revoke, delete, status, quota, enroll, session, upgrade, link, sweep) plus the generic WebAuthn routes under `/api/passkey/` (register/login options and verify, plus a one-time link-code route) and the provider-neutral billing routes under `/api/billing/` (plans, status, checkout, portal, webhook/<provider>). `/api/secrets/enroll` now accepts a passkey session token, not a device id. The relay stores ciphertext and secret metadata; the URL key stays in the URL fragment. The free/pro limits live once in `src/lib/billing-plans.ts` (re-exported by `srv/billing/plans.ts`); `bun run secrets:smoke` and `bun run billing:smoke` catch drift.

## Public trust surface and health endpoint

The public `/security/` page is part of the product, not a marketing badge: it states what the relay stores and never stores, how one-time secrets burn, the write-secret membership rule, the audit commands, and the limits of the claim. It is prerendered and works without JavaScript; the live card is the only browser-side element. `/.well-known/security.txt` carries the machine-readable security contact, and [`SECURITY.md`](SECURITY.md) is the disclosure policy. A fork serves its own page and its own probe from the same route, so the status card follows that deployment.

`GET /api/health` is the small, unauthenticated probe behind the page. It runs one schema check against D1 and returns:

```json
{
  "ok": true,
  "service": "gistory-relay",
  "checks": [
    { "id": "relay", "label": "Relay route", "ok": true, "detail": "Answered this request" },
    { "id": "d1", "label": "D1 database", "ok": true, "detail": "Query completed" }
  ],
  "capabilities": {
    "sync": true,
    "oneTimeSecrets": true,
    "objectStorage": true,
    "turnstile": true,
    "backgroundWake": true
  }
}
```

It never reads chain ids, device rows, prompts, or secret values, and it names configuration presence only. A missing or failing `GISTRY_DB`, or a database without the `chains` table, answers `503` with the failing check named, so the page can distinguish "relay not deployed" from "storage degraded". The route is intentionally not behind the `/sync` guard table: it must answer while D1 is down. Edge rate limiting still applies. A fork serves its own response from the same route; the status card follows the deployment, not this hosted origin.

## Edge rate-limit rule on `/sync/*` and `/api/health` (recommended, one click away)

The relay already defends itself in-app (see the fallback section below), but an edge rule sheds floods **before** they consume any D1 time. The free plan includes exactly **one** rate-limiting rule, keyed by client IP.

Dashboard steps:

1. In the Cloudflare dashboard, select the **zone** that serves the Pages site (the apex domain), then go to **Security → Security rules** (older dashboards: Security → WAF → Rate limiting rules).
2. **Create rule → Rate limiting rules** and give it a name, e.g. `gistory-sync-edge-limit`.
3. Match only the relay API:
   - Field **URI Path**, operator **starts with**, value `/sync/`; add an OR rule for **equals** `/api/health`
   - or, in the expression editor: `starts_with(http.request.uri.path, "/sync/") or http.request.uri.path eq "/api/health"`
4. **With the same characteristics**: IP address (the free plan fixes this).
5. **When rate exceeds**: **50 requests** per **10 seconds**.

   The free plan's smallest counting window is 10 seconds — there is no 1-minute option — and 50/10s ≈ the ~300 req/min per IP target.
6. **Then take action**: **Block**, duration **10 seconds** (also fixed on free). A custom response body is a Pro-plan feature; the default 429 is all this API needs.
7. **Deploy**.

Sizing notes:

- One device's worst case is roughly 40 pushes/min (the client debounces to one push per 1.5 s) plus a paged sync of ~20 pulls, call it ~60 req/min ≈ 10 req/10s. 50/10s comfortably covers a few devices; **raise to 100/10s** if you expect a larger group behind one NAT.
- All devices behind one public IP (one office, one carrier-grade NAT) share a single counter. The threshold is per IP, not per device — the in-app per-device guards are what keep individual devices honest.

## Graceful fallback — the edge rule is optional

**The relay is safe without the rule.** Every `/sync` route already runs in-app guards (`functions/_shared/guards.ts`), checked in this order:

| Guard | Bucket | What it stops |
|-------|--------|---------------|
| flood | connecting IP (`CF-Connecting-IP`), 1200/min | an identity-rotating flood — the one bucket a caller cannot walk around |
| throttle | per-device / per-chain, various limits | one runaway client, or a chain being filled with junk |
| write-fail | per chain, 20/min | write-secret guessing; a missing secret is charged too |
| breaker | in-memory | a failing D1 pile-up (5 consecutive failures → fast 503s for 15 s) |
| WAF | shape + size caps | bodies that are not this protocol, or too big to be benign |

So the edge rule is **defense-in-depth**, not a dependency. Skip it and the worst case is an in-app throttled flood at 1200/min per IP instead of an edge-shed one.

Two things to know about how the rule behaves when it exists:

- **It is not a precise cap.** Edge rate counters are per data center with a few seconds of delay, so a burst can overshoot before the block lands. The in-app guards remain the authoritative limit.
- **A legitimate client that trips it degrades gracefully.** The app receives the 429, treats it as a pause rather than an error, backs off on its own exponential curve, and retries. Changes made while blocked stay local and are pushed on the next successful sync — local-first means the edit is not lost.

## Security policy and disclosure

[`SECURITY.md`](SECURITY.md) is the public vulnerability-disclosure policy: private GitHub advisories, supported versions, scope, safe harbor, and the no-bounty expectation. Do not open a public issue for a vulnerability. The machine-readable contact is `/.well-known/security.txt`; the human-readable trust surface is `/security/`. A fork should keep both routes and replace the maintainer contact in `SECURITY.md` and `public/.well-known/security.txt` with its own.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "Sync storage is not configured" | The `GISTRY_DB` binding is missing from the Pages project, or you did not redeploy after adding it |
| Build settings in the dashboard are read-only | `wrangler.toml` contains `pages_build_output_dir`; remove it to hand control back to the dashboard |
| "Unknown sync chain" | The device never completed a handshake, or the chain id changed |
| "N change(s) could not be decrypted — wrong passphrase?" | Devices are not using the same passphrase (or not the same chain) |
| "Cannot reach the sync server" | The API isn't deployed next to the app (Pages Functions missing) |

### Lost passphrase

There is no recovery — the encryption key is derived from it. Keep a JSON export from Settings somewhere safe.

## Configuration files

| File | Committed? | Purpose |
|------|-----------|---------|
| `wrangler.toml` | yes | Local development only (`wrangler pages dev`). Placeholder D1 id, no `pages_build_output_dir`. |
| `wrangler.deploy.example.toml` | yes | Template for the private config below. |
| `wrangler.deploy.toml` | **no** (gitignored) | Your real `database_id`, used only by remote D1 commands. |
| `schema.sql` | yes | Flattened D1 schema for a fresh build. Use `migrations/` for changes. |
| `migrations/` | yes | Versioned schema history applied by `bun run db:migrate:*`. |
| `scripts/db-migrate.mjs` | yes | Zero-dependency migration runner (local + remote D1). Ships in the npm tarball. |
| `scripts/db-maintain.mjs` | yes | D1 retention/cleanup runner; `--check` proves its SQL on in-memory SQLite. Ships in the npm tarball. |
| `.puppeteerrc.cjs` | yes | `skipDownload: true` — keeps `npm install` (and the Pages build) Chromium-free. |

## Ongoing operations

- **Migrations** — `migrate.yml` applies pending migrations on any push to `main` that touches `migrations/`, or on demand from the Actions tab (dry run by default).
- **Maintenance** — `maintenance.yml` runs daily at 03:17 UTC (see above).
- **Logs** — `npx wrangler pages deployment tail` for the live `/sync` log.
- **Releases** — version tags publish `gistory-sync` and cut GitHub releases; the runbook lives in [`AGENTS.md` → npm release](AGENTS.md#releasing-gistory-sync) and the landing [README](README.md#development).

Usage (creating a chain, pairing, sync timings, background sync) lives in the [documentation site](https://docs.creadev.org/gistory/getting-started) rather than this file — same content, better home. The trust model and audit path are in [Sync & security](https://docs.creadev.org/gistory/sync-and-security), [Security & audits](https://docs.creadev.org/gistory/security), and the public [trust center](https://gistory.creadev.org/security/).
