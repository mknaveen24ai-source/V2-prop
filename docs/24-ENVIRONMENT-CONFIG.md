24 — Environment & Configuration

1. Environments

local
test
staging
production

Never point automated tests at production data/providers.

2. Config Principle

All environment variables parsed once through packages/config.

No scattered raw process.env reads.

Fail fast on invalid required config.

3. Config Categories

Infrastructure

DATABASE_URL

REDIS_URL

service URLs

object storage

secrets

Security

session/JWT keys

cookie config

encryption keys

2FA issuer

Providers

market provider

payment provider

email provider

storage provider

economic calendar provider

Runtime

service port

log level

environment

Engine shard/instance identity

UI broadcast throttle

4. Public vs Secret

Only explicitly prefixed/declared public values may enter frontend bundles.

Never expose:

DB URL,

provider secret,

JWT signing secret,

storage secret,

MT5 credentials.

5. Example Server Variables

Names are recommended, exact set may evolve:

NODE_ENV
APP_ENV
SERVICE_NAME
PORT
DATABASE_URL
REDIS_URL
LOG_LEVEL

SESSION_SECRET
ADMIN_2FA_ISSUER

MARKET_DATA_PROVIDER
PAYMENT_PROVIDER
EMAIL_PROVIDER
STORAGE_PROVIDER
ECONOMIC_CALENDAR_PROVIDER

WEB_ORIGIN
ADMIN_ORIGIN
SUPPORT_ORIGIN
API_PUBLIC_URL

Provider-specific credentials use clear names scoped to adapter.

6. Product Configuration

Do not store mutable product rules only in env.

Database/admin-managed:

challenge product catalog,

symbol allowlist,

coupon configuration,

competition configuration,

affiliate threshold,

news symbol mappings,

transparency overrides.

7. Rule Snapshots

When product config affects an active account:

create version/snapshot,

active account uses its assigned snapshot,

future edits do not silently change history.

8. Local Defaults

Safe local defaults may use:

mock market provider,

local Postgres,

local Redis,

local/dev email sink,

local storage emulator/filesystem adapter.

No fake default secret permitted in production.

9. Test Environment

Tests should be deterministic.

Use:

dedicated test DB,

dedicated Redis namespace,

mock providers,

fixed broker clock/scenario clock where needed.

10. Startup Validation

Each service validates only config it needs.

Example:

web does not need DB credentials.

worker requires queue/provider config.

Engine requires market/provider + DB/Redis config.

11. Feature Flags

Typed and centralized.

Use only for rollout/experimental capability.

Do not use flags to silently alter locked financial formulas.

12. Config Changes

Infrastructure config change:

deployment/config change.

Product business config:

admin action + audit/version where necessary.

Architecture change:

ADR when material.

13. TBD Values

Do not invent global values for:

session lifetimes,

rate limits,

stale-feed threshold,

USDT networks,

provider URLs,

affiliate payout threshold,

file size caps.

Set during implementation/provider selection and document there.