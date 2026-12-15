---
version: '1.0'
permalink: /deploy
layout: default
title: Deploy & self-host
nav_order: 11
---

# Deploy and self-host

Gistory ships as one Cloudflare Pages project: the static app in `dist/`, the `/sync` and `/api/secrets` routes from `functions/`, and one D1 database. There is no separate Worker to deploy.

The full runbook lives in [`DEPLOY.md`](https://github.com/dhaupin/gistory/blob/main/DEPLOY.md). This page is the short path.

## Local stack

```bash
git clone https://github.com/dhaupin/gistory.git
cd gistory
bun install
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
5. **Add optional services.** Bind an R2 bucket as `GISTRY_SECRETS` for larger one-time secrets. Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` for background sync. Set `GISTRY_TURNSTILE_SECRET` and `VITE_TURNSTILE_SITE_KEY` to require Turnstile enrollment. Set `GISTRY_PRO_CODE` for manual Pro access and `GISTRY_MAINTENANCE_TOKEN` for the payload sweep.
6. **Set the domain.** Add `gistory.creadev.org` or your own host in Settings, then verify sync by pairing a second device.

## What is not in the repository

No production database id, Cloudflare token, VAPID private key, Pro code, or maintenance token is committed. Bindings live in the Pages dashboard; secrets live in GitHub Actions or the Pages environment.

## Docs publishing

The docs site is built by `.github/workflows/docs.yml`, a thin caller of the `dhaupin/freestruct` docs lane. Pull requests build only. A push to `main` publishes to GitHub Pages at [docs.creadev.org/gistory](https://docs.creadev.org/gistory).
