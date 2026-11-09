# Local setup

PV-ROLLING-MODEL-002 is the current policy for the unlaunched development platform (168-hour rolling subscriptions, One-Step and Two-Step, see [rolling model policy](../01-product/rolling-model-policy.md)). Run the normal incremental migration command with `APP_ENV=local`, `MIGRATION_MODE=apply` and `MIGRATION_DEPLOYMENT_CONTEXT=local`. Fresh databases apply every migration in journal order, `0000` through the current tail, `0068_retire_legacy_billing_write_paths` (69 migrations; 0068 was uncommitted when checked, so a checkout at HEAD `bbac167` ends at 0067); the 0059 to 0068 migrations are forward-only. The repository keeps no compatibility path for databases created by older checkouts; recreate a local development database that the migration runner refuses and run `pnpm db:migrate` again. A database that already holds accounts from before the rolling model needs the guarded adoption runner (see [Rolling model on a local database](#rolling-model-on-a-local-database)) before the services will start. History: [P0-BR-002 implementation report](../10-reference/p0-br-002-implementation-report.md) (historical, 35% One-Step policy of that time).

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

## Rolling model on a local database

After the migrations the database owner generation starts at `PREPARING`. The API refuses to boot, and the Worker and Engine refuse to start, until the generation is `LIVE` (`AuthorityBootGate`, `requireAuthorityLive`, the Engine generation gate). A freshly created empty local database reaches `LIVE` through the adoption runner:

```bash
APP_ENV=local MIGRATION_MODE=check MIGRATION_DEPLOYMENT_CONTEXT=local \
  pnpm --filter @propfirm/database db:rolling-adoption manifest --expect-database <name> --expect-migrations <n>
```

The commands are `manifest`, `freeze`, `adopt`, `verify`, `activate` and `abort`; `adopt` and `activate` also need `--manifest-sha256`. In `local` and `test` it needs no extra flag; in `staging` and `production` every command except `bootstrap-empty` also needs `--confirm-environment <APP_ENV>` or it refuses with `ADOPTION_ENVIRONMENT_REFUSED`. On a fresh empty database `pnpm db:migrate` already activates the rolling authority itself (`ROLLING_BOOTSTRAP`); a database with data logs `ROLLING_CUTOVER_REQUIRED` and needs this runner. Never run it against a database you did not name with `--expect-database`. Procedure and findings: [release runbook](../08-infrastructure/rolling-model-release-runbook.md) and [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md#11-cutover-findings-operators-must-know). Evidence: the Phase 9 rehearsal on a scratch copy of the development database is recorded in the progress file; it is not a production or staging result.

## Run applications

```bash
pnpm dev
```

The root command loads `.env` before Turbo and honors upstream builds. To run just one backend app after dependencies are built, use a shell session with the reviewed root variables exported, then run `pnpm --filter @propfirm/engine dev`, `pnpm --filter @propfirm/worker dev`, or `pnpm --filter @propfirm/api dev`. A filtered Engine/Worker command alone does not load the root file. Do not paste private environment values into logs.

Frontend commands are `pnpm --filter @propfirm/web dev`, `@propfirm/admin dev`, and `@propfirm/support dev`. The local dev servers are not configured as a full same-origin reverse proxy. Browser API/realtime origins, cookies and CORS must match [the protected routing guide](../../deploy/SAME-ORIGIN-API.md); root `pnpm dev` alone does not configure production routing.

Payments run on the `mock` provider locally (`PAYMENT_PROVIDER=mock`, refused outside local and test); NOWPayments needs merchant credentials and is covered in [environment variables](environment-variables.md) and [NOWPayments integration](../07-commerce/nowpayments-integration.md). Never use a real merchant key in local setup.

Marketing is independent:

```bash
pnpm --filter @propfirm/marketing dev
pnpm --filter @propfirm/marketing build
pnpm --filter @propfirm/marketing preview -- --port 4174
```

## Troubleshooting and sources

Missing workspace exports usually require dependency builds. Port collisions fail because frontend `strictPort` is enabled. Unavailable Redis/database blocks API readiness. Missing or stale symbol data must disable new execution. Do not fix setup failures by weakening authentication or financial guards.

Sources: [Compose](../../docker-compose.yml), [root manifest](../../package.json), [config](../../packages/config/src/server.ts), [migration CLI](../../packages/database/scripts/migrate.ts), and each application manifest. Related: [testing guide](testing-guide.md), [workflow](development-workflow.md).
