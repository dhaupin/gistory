# Labs index

`labs/` mixes live product canon, parked dockets, generated baselines, and dated receipts. This index says which is which so a fresh session does not treat an old receipt as a current runbook.

## Live canon

| File | Status | Purpose |
|---|---|---|
| `TASKS.md` | Living | Rolling work log; update before and after every pass. |
| `prd-gistory.md` | Current | Canonical product definition: features, data model, surfaces, non-goals, contributor rules. |
| `prd-sync.md` | Shipped, maintained | Background Sync (Web Push) product spec and deviations. |
| `prd-secrets.md` | Shipped, maintained | One-time-secret product spec, phases, caps, and open work. |
| `prd-tiers.md` | First slice shipped | Entitlements, quotas, and the path to billing. |
| `prd-native.md` | Parked | Native wrapper / screenshot-protection feasibility docket; not pursued. |

## Generated or measured

| File | Status | Purpose |
|---|---|---|
| `hardening.md` | Generated report | Crashtest findings for the current run; regenerate, do not hand-edit. |
| `crashledger.json` | Committed baseline | Crashtest accepted bounds; a new EXPLOITED or a regression fails CI. |
| `run-meta.json` | Generated | Wall-clock and run stamp; deliberately outside the report body. |
| `.eyes/` | Generated ledger | Visual-memory drift ledger read by `framework-gate.mjs`. |

## Historical receipts and proposals

These are dated records, not current runbooks. They preserve why a decision was made; the current state is in `README.md`, `DEPLOY.md`, `AGENTS.md`, the PRDs above, and the tests.

| File | Status | Purpose |
|---|---|---|
| `ecosystem.md` | Historical draft (2026-10-25) | Struct-family map at the time the staging mounts were being separated. |
| `packstruct-v1.1-proposal.md` | Historical proposal (2026-10-26) | Additive packstruct extension proposal; the spec now carries its own version. |
| `tar-move-plan.md` | Historical plan (2026-10-26) | Staging mounts to standalone repos; the mounts are gone from this repo. |
| `transport.md` | Historical house guide (2026-10-26) | Byte-carry size ladder and token laws from the ferry era. |
| `ci-repair-ledger-2026-10-26.md` | Historical receipt | The birth-run CI failures and their fixes. |
| `stone-ferry-receipt-2026-10-26.md` | Historical receipt | The first CI-cut stone ferry. |
| `stone-ferry-receipt-gistory-r2-2026-10-26.md` | Historical receipt | Gistory's own r2 stone cut. |
| `tasks-tail-receipt-2026-10-26.md` | Historical receipt | Preserved TASKS overflow from a session worktree. |

## Reading order for a new session

1. `README.md` — what the package is and where the public trust surface lives.
2. `DEPLOY.md` — how the product is deployed and verified.
3. `AGENTS.md` — the mechanics and family laws.
4. `labs/prd-gistory.md` — product canon; then the relevant PRD.
5. `labs/TASKS.md` — what is in flight.
