# Deployment overview

**Status:** repository source describes static marketing hosting, local data containers and same-origin operational routing. It does not prove a running backend production deployment. DOCS-001 freezes publication and live settings.

## Two deployment domains

Marketing compiles to static `apps/marketing/dist`. Founder-provided hosting context names Cloudflare Pages project `pipzora-marketing`, Git-connected production branch `main`, and domain `https://pipzora.online`. Actual Pages project/build/domain/preview settings require account-side verification. Source build scripts support the named output; they cannot prove dashboard settings.

API, Engine and Worker require persistent Node processes and PostgreSQL/private dependencies. Trader, Admin and Support builds require appropriate API/realtime routing and cookie origins. These services are not shown deployed on Cloudflare Pages by the marketing application.

## Repository definitions

[Compose](../../docker-compose.yml) defines only local PostgreSQL 17 and Redis 7 containers, loopback ports and persistent volumes. It is not a full production app orchestration stack.

[Deploy/Caddyfile](../../deploy/Caddyfile) routes each operational app host to API unchanged under `/api/*`; Trader additionally proxies `/realtime*` to Engine before SPA fallback. Required upstream/host/dist values are operator inputs. The protected [same-origin guide](../../deploy/SAME-ORIGIN-API.md) remains the operational reference and is unchanged.

No source-proven Hostinger service inventory, infrastructure-as-code deployment, DNS ownership, backend container release or tested recovery environment is asserted.

## Release and validation

Build/test/typecheck/schema/migration checks plus approved environment/secret/network/provider/storage/supervision and backup evidence are required for a backend release. A main merge may automatically rebuild marketing even if the diff contains only Markdown. Branch pushes may create previews.

DOCS-001 has no commit/push/merge/deploy authorization. Review must remain on the isolated documentation worktree. Follow the [future Git procedure](../03-development/development-workflow.md) only after its distinct approval gates.

Related: [backend deployment](backend-deployment.md), [marketing](../06-frontend/marketing-website.md), [monitoring](monitoring.md), [incidents](incident-runbooks.md).
