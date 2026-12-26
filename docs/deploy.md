---
version: '1.0'
permalink: /deploy
layout: default
title: Deploy & self-host
nav_order: 12
---

# Deploy and self-host

Gistory ships as one Cloudflare Pages project: the static app in `dist/`, the `/sync` and `/api/secrets` routes from `functions/`, and one D1 database. There is no separate Worker to deploy.

The full runbook lives in [`DEPLOY.md`](https://github.com/dhaupin/gistory/blob/main/DEPLOY.md), including the canonical environment, secret, and binding inventory. Human-only dashboard and account blockers live in [`HUMANS.md`](https://github.com/dhaupin/gistory/blob/main/HUMANS.md). This page is the short path. The [README](https://github.com/dhaupin/gistory/blob/main/README.md) is the npm landing, and [AGENTS.md](https://github.com/dhaupin/gistory/blob/main/AGENTS.md) carries the deep mechanics.

## Local stack

```bash
git clone https://github.com/dhaupin/gistory.git
cd gistory
npm ci
bun run db:migrate:local
bun run build
npx wrangler pages dev dist
```

`bun run dev` alone runs the Vite frontend without the relay. Point it at a deployed relay with `VITE_SYNC_URL`.

## Production checklist

1. **Create the database.** `npx wrangler d1 create gistory`, then copy `wrangler.deploy.example.toml` to `wrangler.deploy.toml` and paste the database id.
2. **Apply migrations.** `bun run db:migrate:remote`. Migrations, not the flattened `schema.sql`, are the supported schema path.
3. **Connect the repo to Pages.** Build command `bun run build`, output directory `dist`. Pages detects `functions/` automatically.
4. **Bind D1.** Add `GISTRY_DB` in the Pages dashboard for both production and preview. The database id stays out of git.
5. **Add optional services.** Bind an R2 bucket as `GISTRY_SECRETS` for larger one-time secrets. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` for background sync. Set `GISTRY_TURNSTILE_SECRET` and `VITE_TURNSTILE_SITE_KEY` to require Turnstile enrollment. Set `GISTRY_PRO_CODE` for manual Pro access and `GISTRY_MAINTENANCE_TOKEN` for the payload sweep. For Stripe, set `GISTRY_BILLING=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the `STRIPE_PRICE_PRO_*` IDs. The full table, including which values are Text and which are Secret, is in [`DEPLOY.md`](https://github.com/dhaupin/gistory/blob/main/DEPLOY.md#environment-secrets-and-bindings).
6. **Set the domain.** Add `gistory.creadev.org` or your own host in Settings, then verify sync by pairing a second device.
7. **Verify the trust surface.** Open `/security/` and `/.well-known/security.txt`, then call `GET /api/health`. The page should show the live card as healthy, the probe should name the relay and D1 checks, and neither should expose chain ids, prompts, or secret values. A missing D1 or schema answers `503` with the failing check named.
8. **Keep the disclosure path current.** A fork should update the contact in [`SECURITY.md`](https://github.com/dhaupin/gistory/blob/main/SECURITY.md) and `public/.well-known/security.txt` to its own maintainer, and keep the `/security/` page and health route. The [security and audits page](/gistory/security) explains what those surfaces claim.

## What is not in the repository

No production database id, Cloudflare token, VAPID private key, Pro code, Stripe key, or maintenance token is committed. Bindings live in the Pages dashboard; secrets live in GitHub Actions or the Pages environment. The human-only steps are in [`HUMANS.md`](https://github.com/dhaupin/gistory/blob/main/HUMANS.md). The public trust page, health probe, and `security.txt` are part of the deployment, not optional marketing.

## Docs publishing

The docs site is built by `.github/workflows/docs.yml`, a thin caller of the `dhaupin/freestruct` docs lane. Pull requests build only. A push to `main` publishes to GitHub Pages at [docs.creadev.org/gistory](https://docs.creadev.org/gistory).
