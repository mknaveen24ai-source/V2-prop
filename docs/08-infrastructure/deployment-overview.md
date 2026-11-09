# Deployment overview

**Status:** repository source describes static marketing output, local data containers and same-origin operational routing. It does not prove any current production deployment. The founder reported removing website hosting while retaining the domain of the earlier brand; the Prop Venturas domain is `propventuras.com`. Pages/DNS/domain operation is externally unverified. DOCS-002 freezes publication and live settings.

## Two deployment domains

Marketing compiles to static `apps/marketing/dist`. Earlier founder-provided context named a Cloudflare Pages project and production branch `main` for the domain of the earlier brand; the latest removal-of-hosting report prevents treating that record as current hosting proof. The selected Prop Venturas domain is `propventuras.com`; the Pages project name is to be configured, and configuring or verifying the project and domain is separate release work. Actual project/build/domain/preview settings require account-side verification. Source scripts support the output, not dashboard state.

API, Engine and Worker require persistent Node processes and PostgreSQL/private dependencies. Trader, Admin and Support builds require appropriate API/realtime routing and cookie origins. These services are not shown deployed on Cloudflare Pages by the marketing application.

## Repository definitions

[Compose](../../docker-compose.yml) defines only local `postgres:17-alpine` and `redis:7-alpine` containers, loopback ports and persistent volumes. [CI](../../.github/workflows/ci.yml) independently specifies the same images. The production stack is [`docker-compose.prod.yml`](../../docker-compose.prod.yml) (Phase 04: digest-pinned images, managed PostgreSQL via `DATABASE_URL`, Redis 7.4, Caddy edge); it has been rehearsed locally only, never deployed. [`security.yml`](../../.github/workflows/security.yml) scans secrets, code and images.

[Deploy/Caddyfile](../../deploy/Caddyfile) routes each operational app host to API unchanged under `/api/*`; Trader additionally proxies `/realtime*` to Engine before SPA fallback. Required upstream/host/dist values are operator inputs. The protected [same-origin guide](../../deploy/SAME-ORIGIN-API.md) remains the operational reference and is unchanged.

No source-proven Hostinger service inventory, infrastructure-as-code deployment, DNS ownership, backend container release or tested recovery environment is asserted.

## Release and validation

Build/test/typecheck/schema/migration checks plus approved environment/secret/network/provider/storage/supervision and backup evidence are required for a backend release. A main merge may automatically rebuild marketing even if the diff contains only Markdown. Branch pushes may create previews.

DOCS-002 has no commit/push/merge/deploy authorization. Review remains on the isolated documentation worktree. Follow the [future Git procedure](../03-development/development-workflow.md) only after its distinct approval gates. For paid launch, independently prove the [NOWPayments merchant, IPN signature profile and recovery requirements](../07-commerce/nowpayments-integration.md#deployment-verification-before-enabling-creation) (Plisio is retired and [historical](../07-commerce/plisio-integration.md)) and outgoing payout execution. The release-specific plan for PV-ROLLING-MODEL-002 (migrations 0059 onward, owner-generation cutover, start order, smoke checks, rollback and the explicit not-verified table) is the [release runbook](rolling-model-release-runbook.md); it is a plan, not a deployment authorization.

Related: [backend deployment](backend-deployment.md), [marketing](../06-frontend/marketing-website.md), [monitoring](monitoring.md), [incidents](incident-runbooks.md).
