---
name: prop-venturas-deployment
description: Inspect or prepare Prop Venturas marketing or backend deployment, routing, health and recovery under the user's explicitly authorized release scope.
---

# prop-venturas-deployment

Separate source/build preparation from authorized external publication and runtime proof. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [08-infrastructure/deployment-overview.md](../../../docs/08-infrastructure/deployment-overview.md)
- [08-infrastructure/backend-deployment.md](../../../docs/08-infrastructure/backend-deployment.md)
- [08-infrastructure/incident-runbooks.md](../../../docs/08-infrastructure/incident-runbooks.md)
- [06-frontend/marketing-website.md](../../../docs/06-frontend/marketing-website.md)

Authoritative source entry points:

- [deploy/SAME-ORIGIN-API.md](../../../deploy/SAME-ORIGIN-API.md)
- [deploy/Caddyfile](../../../deploy/Caddyfile)
- [docker-compose.yml](../../../docker-compose.yml)
- [apps/marketing/scripts/build.mjs](../../../apps/marketing/scripts/build.mjs)
- [packages/config/src/server.ts](../../../packages/config/src/server.ts)

## Invariants

- Pages can host the static marketing artifact when configured; current hosting is externally unverified after the founder reported removing it while retaining the domain. Local Compose defines PostgreSQL 17 and Redis 7 data services only.
- PV-ROLLING-MODEL-002 has a plan-only [release runbook](../../../docs/08-infrastructure/rolling-model-release-runbook.md) and an [operator runbook](../../../docs/08-infrastructure/rolling-model-operator-runbook.md). The new API, Worker and Engine refuse to start until the database owner generation is `LIVE`; a fresh empty database is activated by the `migrate` job itself, while a database with data logs `ROLLING_CUTOVER_REQUIRED` and needs the reviewed cutover (`--confirm-environment <APP_ENV>` on staging and production; founder go-ahead needed; staging host unknown, founder input needed). Apply 0068 under a short session `lock_timeout` and retry. No rolling-model environment variable was added (one optional Worker key, `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS`, exists); NOWPayments variables are required for paid checkout and `NOWPAYMENTS_CREATE_ENABLED` defaults to `false`. Nothing was deployed; a live NOWPayments merchant, outgoing payout rail, hosting and DNS are NOT VERIFIED.
- A main push/merge can trigger production even for docs; task pushes may trigger previews. Source settings do not prove dashboard ownership or deployed readiness.

## Working procedure

1. Verify accepted SHA, task authorization, branch/worktree/status and actual operator topology before preparing actions.
2. Complete the concrete reviewed build/config/routing/recovery evidence within scope. Never invent host/service units or copy local secrets into nonlocal environments.
3. During documentation-only tasks such as DOCS-002 stop at the review handoff. Later release requires accepted review plus explicit publication/production authorization and preview-setting verification where relevant.

## Validation

Use existing build/output/health/routing checks only when in authorized scope. Mark migration/restore/provider smoke and actual cloud-setting checks NOT RUN until exercised in the correct environment.

## Prohibited changes and common mistakes

No deploy, DNS/Pages/Hostinger setting change, production env/migration/service action or main merge under DOCS-002. Do not alter the protected same-origin guide.

Common mistakes: Live marketing described as a live trading backend; SSR prerender renderer described as deployed Node server; branch push assumed harmless; archive listing called restore proof.

## Handoff

Report artifact/SHA, verified source versus cloud/runtime settings, release approvals, exercised checks, rollback/restore evidence and remaining gates.
