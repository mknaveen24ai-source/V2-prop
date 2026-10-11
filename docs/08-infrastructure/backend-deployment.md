# Backend deployment preparation

**Status:** source-supported preparation procedure; production rollout, process supervision, backup restore and smoke tests are **NOT RUN / NOT VERIFIED** in DOCS-002. No production host/settings were accessed. Local Compose/CI use PostgreSQL 17 and Redis 7; production versions require independent verification.

## Before a separately approved release

Identify exact accepted commit, environment, verified host/service topology, rollback owner and release window. Reproduce required [repository/DB gates](../03-development/testing-guide.md), preserving known failures as blockers.

Provision an isolated PostgreSQL/Redis environment, private Engine/API reachability, TLS reverse proxy, private KYC storage and approved provider egress/callback routing. Configure validated runtime values with independent nonlocal keys. Authentication email requires Resend configuration and shared API/Worker payload-encryption key. Complete the payment merchant and market/calendar provider evidence before enabling paid trading.

[Server config](../../packages/config/src/server.ts) and module-specific key/storage readers must both be reviewed. Configuration passing does not prove topology or usable dependencies. Plisio is the active incoming source implementation with production operation unverified; its [production requirements](../07-commerce/plisio-integration.md#production-requirements-and-operational-evidence) and [security controls](../09-security/payment-security.md) are separate from outgoing payout evidence. P2-006 scheduled rollover remains [archived and blocked](../10-reference/blocked-development/p2-006/README.md), outside executable Worker startup.

## Build, migrations and process startup

Package `build` outputs are in `dist`; backend package `start` commands run built main files. Use the accepted frozen lockfile and the task graph's upstream builds.

Database migration execution must specify matching `APP_ENV` and `MIGRATION_DEPLOYMENT_CONTEXT`, with `MIGRATION_MODE=apply` only in the approved target. Take a verified backup and review [migration history](../10-reference/changelog.md), especially old purchases and pending paid orders. This document does not authorize running migrations.

An operator must select and verify the actual process supervisor. The repository does not establish a production systemd/PM2/Kubernetes unit set; do not invent commands for one. Start service dependencies, API, Engine and Worker with the approved environment, then prove readiness and durable recovery before opening trading.

## Routing and smoke evidence

Follow [SAME-ORIGIN-API.md](../../deploy/SAME-ORIGIN-API.md) and [Caddyfile](../../deploy/Caddyfile). Validate Caddy with the real environment before applying it. Verify each app's host-only cookies, CSRF/Origin rejection, deep links, private internal route protection, Trader WSS and exact data display.

Check API live/ready, Engine live/ready/version, feed safety, ticket consumption, worker leases, replay/recovery and a bounded authorized end-to-end flow. Deployed actor/secret/network identity must be proven, not assumed from unit mocks.

Rollback must preserve in-flight invoices, settlements, outbox and purchased rule history. Do not downgrade schema or switch an ambiguous invoice provider by editing rows.

Related: [monitoring](monitoring.md), [incident/restore procedure](incident-runbooks.md), [secrets](../09-security/secrets-management.md).
