# Environment variables

**Status:** names and defaults reviewed from source. No secret values are reproduced here. [Server schemas](../../packages/config/src/server.ts), [public configuration](../../packages/config/src/public.ts), [raw environment](../../packages/config/src/raw-environment.ts) and [database tooling](../../packages/config/src/database-tooling.ts) are the maintained authority.

## Templates

- [`.env.example`](../../.env.example) is the complete deployment template for `docker-compose.prod.yml`: every variable the API, Engine and Worker schemas read plus the compose and edge variables, each marked `# REQUIRED` or `# OPTIONAL (default: …)` with a one-line meaning. Secrets are left empty, so an unfilled template refuses to boot. [`env-example.test.ts`](../../packages/config/src/env-example.test.ts) fails when the template and the schemas or compose file drift (L-06).
- [`.env.development.example`](../../.env.development.example) is the local development template (`cp .env.development.example .env`) with the committed local-only values.

## Runtime groups

| Scope                      | Names / role                                                                                                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Common                     | `APP_ENV` (local/test/staging/production), `NODE_ENV`, `APP_VERSION`, `LOG_LEVEL`                                                                                                                                                                    |
| Service ports              | `API_PORT`, `ENGINE_PORT`, `WEB_PORT`, `ADMIN_PORT`, `SUPPORT_PORT`; backend `PORT` override where schema supports it                                                                                                                                |
| Durable/ephemeral services | `DATABASE_URL`, `REDIS_URL`                                                                                                                                                                                                                          |
| Human auth                 | `TRADER_JWT_SECRET`, `ADMIN_JWT_SECRET`, `SUPPORT_JWT_SECRET`, `AUTH_JWT_ISSUER`, surface `*_JWT_AUDIENCE` and access/session TTL settings                                                                                                           |
| Browser boundaries         | `CORS_ALLOWED_ORIGINS`, `TRUSTED_PROXY_HOPS`, `COOKIE_SECURE`, `CSRF_COOKIE_NAME`, `TRADER_APP_ORIGIN`, `ADMIN_APP_ORIGIN`, `SUPPORT_APP_ORIGIN`                                                                                                     |
| Admin cryptography         | `ADMIN_TOTP_ENCRYPTION_KEY`, `ADMIN_TOTP_PERIOD_SECONDS`, `ADMIN_REAUTH_TTL_SECONDS`; related TTL/rate-limit/Argon2 fields in schema                                                                                                                 |
| Private service commands   | `ENGINE_INTERNAL_URL`, `API_INTERNAL_URL`, `INTERNAL_SERVICE_AUTH_SECRET`, `INTERNAL_REQUEST_TIMEOUT_MS`, `REALTIME_TICKET_TTL_SECONDS`                                                                                                              |
| Engine ownership           | `ENGINE_INSTANCE_ID`, `ENGINE_OWNERSHIP_MODE` (supported mode SINGLE)                                                                                                                                                                                |
| Market data                | `MARKET_DATA_PROVIDER`, `MARKET_DATA_SYMBOLS`, `BIQUOTE_BASE_URL`, `BIQUOTE_HUB_URL`, `BROKER_TIME_ZONE`                                                                                                                                             |
| Quote safety               | `MARKET_DATA_STALE_FOREX_MS`, `MARKET_DATA_STALE_METAL_MS`, `MARKET_DATA_STALE_INDEX_MS`, `MARKET_DATA_FUTURE_TOLERANCE_MS`, retry/spread/jump fields                                                                                                |
| Execution                  | `EXECUTION_SPREAD_MARKUP_POINTS`, `EXECUTION_ADVERSE_SLIPPAGE_POINTS`, `EXECUTION_COMMISSION`                                                                                                                                                        |
| History reads              | `BIQUOTE_HISTORY_REQUEST_TIMEOUT_MS`, `TRADING_HISTORY_RATE_LIMIT_WINDOW_SECONDS`, `TRADING_HISTORY_RATE_LIMIT_MAX_ATTEMPTS`                                                                                                                         |
| Incoming payments          | `PAYMENT_PROVIDER` (mock/plisio), `MOCK_PAYMENT_CALLBACK_SECRET` (local/test only), `PLISIO_BASE_URL`, `PLISIO_API_KEY`, `PLISIO_CALLBACK_URL`, `PLISIO_SUCCESS_URL`, `PLISIO_FAILURE_URL`, `PLISIO_SOURCE_CURRENCY`, `PLISIO_EXPIRE_MINUTES`, `PLISIO_ALLOWED_PSYS_CIDS`, `PLISIO_REQUEST_TIMEOUT_MS` |
| Payment recovery           | `PAYMENT_RECONCILIATION_INTERVAL_MS`, `PAYMENT_RECONCILIATION_BATCH_SIZE`, `PAYMENT_RECONCILIATION_STALE_SECONDS`, `PAYMENT_RECONCILIATION_CLAIM_TTL_SECONDS`, `PAYMENT_RECONCILIATION_MAX_ATTEMPTS`, `PAYMENT_RECONCILIATION_BASE_BACKOFF_SECONDS`  |
| Personal-data export (L-02) | `DSAR_EXPORT_ENCRYPTION_KEY_BASE64` (required outside local/test, distinct from the KYC and payout keys), `DSAR_EXPORT_ENCRYPTION_KEY_ID`, `DSAR_EXPORT_PREVIOUS_KEYS`, `DSAR_EXPORT_STORAGE_ROOT` (absolute outside local/test; compose sets it to the `privacy-exports` volume), Worker `PRIVACY_JOB_INTERVAL_MS` (see [data retention](../09-security/data-retention.md)) |
| Payout chain checks (P-02, all optional) | `PAYOUT_RECONCILIATION_INTERVAL_MS`, `PAYOUT_RECONCILIATION_BATCH_SIZE`, `PAYOUT_RECONCILIATION_GRACE_SECONDS`, `PAYOUT_RECONCILIATION_BASE_BACKOFF_SECONDS`, `PAYOUT_RECONCILIATION_MAX_BACKOFF_SECONDS`, `PAYOUT_CHAIN_REQUEST_TIMEOUT_MS`; per chain `PAYOUT_BTC_API_URL`/`_API_KEY`/`_CONFIRMATIONS`, `PAYOUT_TRON_API_URL`/`_API_KEY`/`_CONFIRMATIONS`, `PAYOUT_ETHEREUM_RPC_URL`/`_RPC_API_KEY`/`_CONFIRMATIONS`, `PAYOUT_BSC_RPC_URL`/`_RPC_API_KEY`/`_CONFIRMATIONS`; optional `PAYOUT_FIRM_WALLET_BTC`/`_TRON`/`_ETHEREUM`/`_BSC` (see [payout processing](../07-commerce/payout-processing.md)) |
| Auth email                 | `AUTH_EMAIL_PROVIDER` (disabled/resend), `AUTH_EMAIL_FROM`, `RESEND_API_KEY`, `AUTH_EMAIL_TIMEOUT_MS`, `AUTH_EMAIL_ENCRYPTION_KEY_BASE64`                                                                                                            |
| KYC/private payouts        | `KYC_PRIVATE_STORAGE_ROOT`, `KYC_DATA_ENCRYPTION_KEY_BASE64`, `PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64`, `IDENTITY_LINKAGE_HMAC_KEY_BASE64`                                                                                                                                             |
| Calendar Worker            | `FOREX_FACTORY_FEED_URL` is retired; no active polling                                                                                                                                                                                               |
| Observability / Worker lifecycle | `SENTRY_DSN` (blank = error tracking off), `SENTRY_RELEASE`, `CRASH_FLUSH_TIMEOUT_MS`, `API_METRICS_PORT`, `ENGINE_METRICS_PORT`, `WORKER_HEALTH_PORT` (internal listeners, never published), `WORKER_SHUTDOWN_TIMEOUT_MS`, `WORKER_HEARTBEAT_MAX_AGE_SECONDS`; build/edge/compose only: `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_BROWSER_INGEST_ORIGIN`, `GRAFANA_ADMIN_PASSWORD`, `GRAFANA_PORT`, `PROMETHEUS_RETENTION` (see [monitoring](../08-infrastructure/monitoring.md)) |
| Database tooling           | `MIGRATION_MODE` (check/apply), `MIGRATION_DEPLOYMENT_CONTEXT`, `ALLOW_DESTRUCTIVE_TEST_DATABASE`                                                                                                                                                    |

Outside `local` and `test`, API, Engine and Worker refuse to boot if `TRADER_JWT_SECRET`, `ADMIN_JWT_SECRET`, `SUPPORT_JWT_SECRET`, `ADMIN_TOTP_ENCRYPTION_KEY` or `INTERNAL_SERVICE_AUTH_SECRET` is missing, is a committed placeholder ([one shared list](../../packages/config/src/secrets.ts)), or is not canonical base64 of at least 32 bytes with 256 bits of estimated entropy. Generate each key independently with `openssl rand -base64 32`.

The API also refuses to boot outside `local` and `test` without an explicit `TRUSTED_PROXY_HOPS`: the number of proxies in front of it (1 behind Caddy alone, 0 when nothing proxies it). Per-IP rate limits key on the client address this yields, so a missing value would put every client in the proxy's bucket.

`MOCK_PAYMENT_CALLBACK_SECRET` signs mock payment callbacks and is accepted only in `local` and `test` (at least 32 characters, never the old public value). Unset, the API draws a random secret per process, so only code in that process (tests) can sign mock callbacks.

`KYC_DATA_ENCRYPTION_KEY_BASE64`, `PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64` and `KYC_PRIVATE_STORAGE_ROOT` are validated by `loadApiConfig` at boot: exactly 32 canonical base64 bytes, distinct from each other, the same placeholder/entropy rules as above, and an absolute storage root outside `local`/`test`. Each value is stored as `v1:<key id>:…` ([field encryption](../../apps/api/src/platform/security/field-encryption.ts)); to rotate, set a new key and `*_KEY_ID` and move the old pair into `*_PREVIOUS_KEYS` (`id:base64,…`, decrypt only). Values written before key ids existed still decrypt. `IDENTITY_LINKAGE_HMAC_KEY_BASE64` (F-01) is the HMAC key of the fraud identity-linkage blind indexes: 32 canonical base64 bytes, never an encryption key's value, explicit outside `local`/`test`. It is not a keyring: rotating it rebuilds the indexes ([fraud detection](../09-security/fraud-detection.md#key-rotation)). A [boundary test](../../tests/boundaries/config-boundary.test.ts) keeps backend `process.env` reads inside the config loaders. Check the consuming source and Turbo's explicit environment allowlist. Presence in `.env` does not guarantee a Turbo subprocess receives it.

`SANCTIONS_SCREENING_ADAPTER` (F-03, D-42) is optional: `manual` (default in staging and production) blocks payout release until the founder has recorded a sanctions and PEP no-match for the KYC case, `stub` (default in local and test) passes there and refuses payout release elsewhere. See [compliance gates](../04-backend/compliance-kyc.md#compliance-gates-f-03).

## Payment configuration and operation

The canonical [Plisio configuration table](../07-commerce/plisio-integration.md#production-requirements-and-operational-evidence) records all invoice/reconciliation defaults and bounds. `PLISIO_API_KEY` stays in API server secret storage; the Worker calls the authenticated internal API and does not need that merchant key. Production rejects mock, missing Plisio credentials and non-HTTPS provider/callback/redirect URLs. Passing config does not prove merchant approval or live checkout.

Callback raw-body retention, the fixed 65,536-byte use-case bound and the 300/60-second Redis limit are [implemented controls](../09-security/payment-security.md), not extra environment variables. No BTCPay runtime variable should be introduced for current incoming payments.

## Public configuration and marketing

Operational frontend Vite configurations expose `VITE_*` and `NEXT_PUBLIC_*`. Current shared public names include `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_REALTIME_URL` and `NEXT_PUBLIC_MARKET_DATA_STALE_*_MS`. These may contain only public origins/display staleness settings. Never prefix a private key, credential-bearing URL or service secret with either public prefix.

Marketing uses `envDir: false` and `MARKETING_UNUSED_` and does not use operational environment variables. It builds static public content without database, Redis, payment or AI credentials.

## Nonlocal validation and caveats

Production config rejects local/weak auth keys, insecure cookies and unsuitable provider settings; staging/production require auth email delivery and HTTPS app origins. Runtime modules have additional storage/encryption requirements. Configuration validation is not secret rotation, network security or a deployed environment audit.

Current evaluation risk uses UTC; historical/competition calendar settings are distinct. Do not change `BROKER_TIME_ZONE` to reinterpret purchased days.

Validate configuration with the config package tests and selected boot tests. No credentials or production settings were changed in DOCS-001. Related: [secrets management](../09-security/secrets-management.md), [deployment](../08-infrastructure/deployment-overview.md).

## Manual economic-news authority

MANUAL-NEWS-001 requires no external feed URL. `FOREX_FACTORY_FEED_URL` is ignored by Worker startup. Admin publication and funded restrictions use PostgreSQL manual authority; missing weeks allow otherwise eligible trading. Historical external records and purchased source labels remain immutable. See [manual calendar operations](../04-backend/manual-news-calendar.md).
