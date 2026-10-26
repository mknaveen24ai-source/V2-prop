# Local setup

P0-BR-002 uses one current policy for the unlaunched development platform. Run the normal incremental migration command with `APP_ENV=local`, `MIGRATION_MODE=apply` and `MIGRATION_DEPLOYMENT_CONTEXT=local`. Migration 0034 updates current/existing One-Step development rules to 35%, including retired One-Step accounts, and aligns Universal payout snapshots. It does not reset the database or rewrite balances, executions, payments or ledger entries. Fresh databases apply every migration in journal order. The repository keeps no compatibility path for databases created by older checkouts; recreate a local development database that the migration runner refuses and run `pnpm db:migrate` again. See the [implementation report](../10-reference/p0-br-002-implementation-report.md).

**Status:** commands verified against manifests and configuration source. DOCS-001 did not install dependencies, start services or apply migrations.

## Prerequisites

Use pnpm 11.24.0 and a supported Node version from the [root manifest](../../package.json); Node 22 matching CI is a practical default. A Docker Compose-compatible runtime is needed for the supplied `postgres:17-alpine` and `redis:7-alpine` containers. CI independently declares the same versions; no production database/Redis version was verified. Local ports are 3000/3001/3002 for web/Admin/Support, 4000 for API, 4100 for Engine, 5433 for PostgreSQL, 6380 for Redis, and 4174 for marketing.

From a clean intended development checkout:

```bash
pnpm install --frozen-lockfile
cp .env.development.example .env
docker compose up -d propfirm-v2-postgres propfirm-v2-redis
```

The environment template contains deliberately local-only credentials. Do not copy those values into staging or production. Review [environment variables](environment-variables.md) and keep the working `.env` private.

## Database and package preparation

Migration execution writes the selected database. First verify `APP_ENV=local`, the local database endpoint and `MIGRATION_DEPLOYMENT_CONTEXT=local`. Supply `MIGRATION_MODE=apply` only when applying the local schema is intended.

```bash
pnpm --filter @propfirm/config build
pnpm --filter @propfirm/shared build
pnpm --filter @propfirm/contracts build
pnpm --filter @propfirm/database build
pnpm --filter @propfirm/providers build
pnpm db:migrate
```

The migration CLI reads the root environment file and validates deployment context. Do not use a production URL for local work or a shared database for destructive tests. Generation of a migration is a separate source change, not setup.

## Run applications

```bash
pnpm dev
```

The root command loads `.env` before Turbo and honors upstream builds. To run just one backend app after dependencies are built, use a shell session with the reviewed root variables exported, then run `pnpm --filter @propfirm/engine dev`, `pnpm --filter @propfirm/worker dev`, or `pnpm --filter @propfirm/api dev`. A filtered Engine/Worker command alone does not load the root file. Do not paste private environment values into logs.

Frontend commands are `pnpm --filter @propfirm/web dev`, `@propfirm/admin dev`, and `@propfirm/support dev`. The local dev servers are not configured as a full same-origin reverse proxy. Browser API/realtime origins, cookies and CORS must match [the protected routing guide](../../deploy/SAME-ORIGIN-API.md); root `pnpm dev` alone does not configure production routing.

Marketing is independent:

```bash
pnpm --filter @propfirm/marketing dev
pnpm --filter @propfirm/marketing build
pnpm --filter @propfirm/marketing preview -- --port 4174
```

## Troubleshooting and sources

Missing workspace exports usually require dependency builds. Port collisions fail because frontend `strictPort` is enabled. Unavailable Redis/database blocks API readiness. Missing or stale symbol data must disable new execution. Do not fix setup failures by weakening authentication or financial guards.

Sources: [Compose](../../docker-compose.yml), [root manifest](../../package.json), [config](../../packages/config/src/server.ts), [migration CLI](../../packages/database/scripts/migrate.ts), and each application manifest. Related: [testing guide](testing-guide.md), [workflow](development-workflow.md).
