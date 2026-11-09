# Backend deployment preparation

**Status:** source-supported preparation procedure; production rollout, process supervision, backup restore and smoke tests are **NOT RUN / NOT VERIFIED** in DOCS-002. No production host/settings were accessed. Local Compose/CI use PostgreSQL 17 and Redis 7; production versions require independent verification.

## Before a separately approved release

Identify exact accepted commit, environment, verified host/service topology, rollback owner and release window. Reproduce required [repository/DB gates](../03-development/testing-guide.md), preserving known failures as blockers.

Provision an isolated PostgreSQL/Redis environment, private Engine/API reachability, TLS reverse proxy, private KYC storage and approved provider egress/callback routing. Configure validated runtime values with independent nonlocal keys. Authentication email requires Resend configuration and shared API/Worker payload-encryption key. Complete the payment merchant and market/calendar provider evidence before enabling paid trading.

**PV-ROLLING-MODEL-002 release (2026-11-09; re-checked against HEAD `bbac167` plus the uncommitted Phase 10 working tree).** The rolling release has its own plan in the [release runbook](rolling-model-release-runbook.md) and operator procedures in the [operator runbook](rolling-model-operator-runbook.md). Two facts change this generic procedure: the new API, Worker and Engine **refuse to boot or serve until the database owner generation is `LIVE`** (so `up -d` after `migrate` alone does not produce a serving stack), and the cutover depends on the data: the `migrate` job activates a **fresh, empty** database by itself (`ROLLING_BOOTSTRAP`), while a database **with data** gets one `ROLLING_CUTOVER_REQUIRED` log line and needs the reviewed cutover (on `staging` and `production` with `--confirm-environment <APP_ENV>`; founder go-ahead needed each time; see Step 0 and Step 5 of the release runbook). The rolling model added no environment variable; one optional Worker setting, `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS` (default 420000), is documented in [environment variables](../03-development/environment-variables.md). The staging host is not known (founder input needed).

[Server config](../../packages/config/src/server.ts) and module-specific key/storage readers must both be reviewed. Configuration passing does not prove topology or usable dependencies. NOWPayments (which replaced Plisio, founder X15) is the incoming source implementation, tested against synthetic fixtures only with **no live merchant verified**; its [deployment verification before enabling creation](../07-commerce/nowpayments-integration.md#deployment-verification-before-enabling-creation) and [security controls](../09-security/payment-security.md) are separate from outgoing payout evidence. `NOWPAYMENTS_CREATE_ENABLED` defaults to `false`; Plisio is [historical](../07-commerce/plisio-integration.md). P2-006 scheduled rollover remains [archived and blocked](../10-reference/blocked-development/p2-006/README.md), outside executable Worker startup.

## Build, migrations and process startup

Package `build` outputs are in `dist`; backend package `start` commands run built main files. Use the accepted frozen lockfile and the task graph's upstream builds.

Database migration execution must specify matching `APP_ENV` and `MIGRATION_DEPLOYMENT_CONTEXT`, with `MIGRATION_MODE=apply` only in the approved target. Take a verified backup and review [migration history](../10-reference/changelog.md), especially old purchases and pending paid orders. This document does not authorize running migrations.

The supported production unit set (Phase 04, D-16) is [`docker-compose.prod.yml`](../../docker-compose.prod.yml) on a single VPS with managed PostgreSQL: images from the [`Dockerfile`](../../Dockerfile) (`api`, `engine`, `worker`, one-shot `migrate`, `edge` = Caddy with the static apps), configured from [`.env.example`](../../.env.example). The `migrate` job gates API, Engine and Worker ([migrations](migrations.md)). `deploy/rehearsal/clean-copy-proof.sh` rehearses the stack locally; nothing has been deployed. Prove readiness and durable recovery before opening trading.

## Routing and smoke evidence

Follow [SAME-ORIGIN-API.md](../../deploy/SAME-ORIGIN-API.md) and [Caddyfile](../../deploy/Caddyfile). Validate Caddy with the real environment before applying it. Verify each app's host-only cookies, CSRF/Origin rejection, deep links, private internal route protection, Trader WSS and exact data display.

Check API live/ready, Engine live/ready/version, feed safety, ticket consumption, worker leases, replay/recovery and a bounded authorized end-to-end flow. Deployed actor/secret/network identity must be proven, not assumed from unit mocks.

Rollback must preserve in-flight invoices, settlements, outbox and purchased rule history. Do not downgrade schema or switch an ambiguous invoice provider by editing rows.

Related: [monitoring](monitoring.md), [incident/restore procedure](incident-runbooks.md), [secrets](../09-security/secrets-management.md).
