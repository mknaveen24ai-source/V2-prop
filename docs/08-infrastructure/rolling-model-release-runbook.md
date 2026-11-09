# Rolling model release runbook

**Status:** PLAN ONLY, not a deployment authorization. Written 2026-11-09 from source at HEAD `bbac167` plus the uncommitted Phase 10 working tree, and re-checked after Phase 10 (migration 0068, deleted files and error codes were read from source; the Phase 10 commit itself is the coordinator's). **No staging or production host, database or provider account was accessed.** The development database `propfirm_v2` was migrated and cut over (generation `LIVE`; it was migrated to 0067, so it does not yet have 0068) as a local rehearsal only (see the [progress file](../engineering/PV-ROLLING-MODEL-002-PROGRESS.md), "NP close"). Nothing below claims production readiness, a live NOWPayments merchant, an outgoing payout rail, legal approval or a public launch.

This runbook adds release-specific content to [RUNBOOK.md](../../RUNBOOK.md) (Deploy, Roll back, Run and roll back migrations) and [migrations](migrations.md); it does not repeat their commands. Day-to-day Admin work after go-live is in the [operator runbook](rolling-model-operator-runbook.md); policy is in [rolling model policy](../01-product/rolling-model-policy.md); the plain summary of the release is in the [release notes](../10-reference/rolling-model-release-notes.md).

## How to deploy: plain-language guide for a non-specialist operator

Read this section first. It is the same plan as the technical sections below, in the order you would do it. Every command here is copied from a real script or from `RUNBOOK.md`. Where something does not exist yet, this guide says **founder input needed** instead of guessing.

### Step 0. The one-time switch to the rolling model (read this first)

The new Prop Venturas software will **not start** until the database has been moved to the "rolling model" (a one-time, one-way switch called the cutover; the database then reports `LIVE`). Right after the database changes (migrations) the database is in state `PREPARING`, and the API, Worker and Engine refuse to boot until it is `LIVE`. There are two cases, and the deploy picks the right one by looking at the data:

- **A brand-new, empty database (a fresh install): automatic.** The `migrate` job that `dc up -d` runs does the switch by itself, right after it applies the migrations. You type nothing extra. It only does so when the database holds no trader, account, payment or billing data at all. In the log you will see one line with `"event":"ROLLING_BOOTSTRAP"` and `"result":"ACTIVATED"`.
- **A database that already holds data (an upgrade of a live system): a reviewed manual cutover.** The `migrate` job still finishes successfully (exit 0), but it changes nothing about the switch and prints one clear line, `ROLLING_CUTOVER_REQUIRED`, that points to this runbook. The API, Worker and Engine then refuse to start **on purpose** until someone completes Step 5 and the database is `LIVE`. This is not a failure of the deploy.

The manual cutover tool (`db:rolling-adoption`) works in every environment. In `local` and `test` it needs nothing extra. In `staging` and `production` every command except `bootstrap-empty` also needs `--confirm-environment <the same word as APP_ENV>` (for example `--confirm-environment production`); without it the tool refuses with `ADOPTION_ENVIRONMENT_REFUSED`. That flag is a typed confirmation, not an approval: running Step 5 on a real database still needs the founder's decision to proceed, a restore point and a reviewed manifest (Step 5). Writing the flag does not remove any other safety check.

### Step 1. What you need before you start

| You need                                                                                                 | Why                                          | Status                                                                             |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- |
| The exact release version (the 12-character commit id) that passed CI                                    | You deploy one exact version, never "latest" | Final SHA recorded at merge by the coordinator; CI on that SHA NOT VERIFIED        |
| A staging server and a production server                                                                 | Rehearse first                               | **Staging host is unknown. Founder input needed.** Production host also unverified |
| Managed PostgreSQL with point-in-time recovery, and the self-hosted Redis from `docker-compose.prod.yml` | The database and cache                       | Production versions not verified                                                   |
| A named person who can roll back, and a release window                                                   | Someone must decide fast if it goes wrong    | Founder input needed (on-call names are unset in `RUNBOOK.md`)                     |
| Verified fresh backup and its restore point                                                              | The only full undo after the cutover         | Production backups for this schema NOT VERIFIED                                    |
| The settings file `.env` filled in                                                                       | Services refuse to start with blanks         | See Step 2                                                                         |
| NOWPayments merchant evidence (only for paid checkout)                                                   | Money comes in through it                    | No live merchant verified; see Step 8                                              |
| Founder approval of the cutover on a database that already holds data (not needed for an empty database) | See Step 0 and Step 5                        | Founder input needed each time; the tool no longer blocks the environment           |

### Step 2. Settings (`.env`)

Copy `.env.example` (the complete template) and fill every line marked `# REQUIRED`. Never paste secret values into chat, tickets or logs. **The rolling model added no new setting**: you do not need anything new for subscriptions, prices, lifecycle or payouts. One unrelated optional Worker setting exists, `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS`, and its default is correct unless you raise the payment reconciliation batch size or the NOWPayments request timeout. The settings that matter for this release:

| Setting                                                                                                                       | What it is                                                                                                        | Note                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `APP_ENV`                                                                                                                     | `staging` or `production`                                                                                         | The deploy tooling also sets `MIGRATION_DEPLOYMENT_CONTEXT` to the same value                             |
| `DATABASE_URL`, `REDIS_PASSWORD`                                                                                              | Where the data lives                                                                                              | Required                                                                                                  |
| `PAYMENT_PROVIDER`                                                                                                            | `nowpayments` (the value `mock` is refused outside local and test; `plisio` is retired and refused)               | Required                                                                                                  |
| `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`                                                                               | Secrets from the NOWPayments dashboard (the IPN secret must differ from the API key, at least 16 characters each) | Required; server only                                                                                     |
| `NOWPAYMENTS_IPN_CALLBACK_URL`, `NOWPAYMENTS_SUCCESS_URL`, `NOWPAYMENTS_CANCEL_URL`                                           | Public https addresses (the callback must be `https://<TRADER_HOST>/api/v1/webhooks/payments/nowpayments`)        | Required                                                                                                  |
| `NOWPAYMENTS_CREATE_ENABLED`                                                                                                  | `false` is the template default: no new invoices                                                                  | Switch to `true` only in Step 8                                                                           |
| `NOWPAYMENTS_IPN_SIGNATURE_PROFILE`                                                                                           | Optional pin of the signature format                                                                              | Pin only after a real IPN verified (Step 8)                                                               |
| `NOWPAYMENTS_AUTH_EMAIL`, `NOWPAYMENTS_AUTH_PASSWORD`                                                                         | Optional pair that lets the platform recover missed notifications                                                 | Recommended                                                                                               |
| `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS`                                                                                        | Optional, Worker only; default 420000 ms (range 5000-3600000); the Worker's deadline for one payment reconcile call | Leave unset unless you raise `PAYMENT_RECONCILIATION_BATCH_SIZE` or `NOWPAYMENTS_REQUEST_TIMEOUT_MS` (see [environment variables](../03-development/environment-variables.md)) |
| `NOWPAYMENTS_PAY_CURRENCIES`                                                                                                  | Allowed coins, `code:ASSET:NETWORK`                                                                               | Template default `btc:BTC:BITCOIN_MAINNET,usdttrc20:USDT:TRON_TRC20` is unverified against a live account |
| JWT secrets, `ADMIN_TOTP_ENCRYPTION_KEY`, `INTERNAL_SERVICE_AUTH_SECRET`, KYC, payout, fraud and export keys, Resend settings | Existing security settings                                                                                        | Required (see `.env.example`); never reuse local development values                                       |
| `ENGINE_OWNERSHIP_MODE`                                                                                                       | Must stay `SINGLE`; exactly one Engine instance                                                                   | Required                                                                                                  |

Full list, defaults and bounds: [environment variables](../03-development/environment-variables.md). The hostnames (`TRADER_HOST`, `ADMIN_HOST`, `SUPPORT_HOST`, marketing host) are founder inputs and are not written in this repository.

### Step 3. Back up first

On the server, in the checkout that holds `.env` (see the Conventions block of `RUNBOOK.md` for the `dc` shortcut):

```bash
dc ps                                                  # everything healthy before you start
dc exec backup /opt/prop-venturas/backup/backup.sh     # a fresh encrypted set
date -u +%FT%TZ                                        # write this time down: the restore point
```

Check that the new backup exists (`backup.completed` in the log) and note the managed-database restore point. If you cannot restore, do not continue.

### Step 4. Check, then apply, the database changes

"Check" validates the settings without touching data; "apply" runs the migrations (0059 to the latest). Both use the real migration service. From `RUNBOOK.md` (Deploy):

```bash
dc build                                               # builds api, engine, worker, migrate, edge, backup
dc run --rm -e MIGRATION_MODE=check migrate            # check: settings only, no database changes
```

`MIGRATION_MODE` has exactly two values, `check` and `apply`. The production `migrate` service is fixed to `apply` and runs when you start the stack (Step 6). Because 0066, 0067 and 0068 take brief locks on busy tables (0068 creates triggers on seven tables: `weekly_subscriptions`, `billing_obligations`, `billing_periods`, `weekly_affiliate_commissions`, `payments`, `coupons` and `funded_accounts`), read [migrations](migrations.md#pv-rolling-model-002-migrations-0059-to-0068) first and apply at a quiet time. On a database that already has traffic, apply under a short session `lock_timeout` (the 0068 file suggests about 5 seconds) and simply run the job again if it stops on a lock timeout: all migrations run in one transaction, so a timeout changes nothing. The `migrate` job sets no `lock_timeout` itself and this repository configures none, so how to set it is **founder input needed** (a database role or connection setting; do not edit the compose file on the fly). The job also waits up to 120 seconds for the migration lock and then stops without changing anything (`MIGRATION_LOCK_UNAVAILABLE`).

After the migrations the database is in state `PREPARING`. On an **empty** database the same `migrate` job then switches it to `LIVE` by itself (Step 0, `ROLLING_BOOTSTRAP`). On a database **with data** it stays `PREPARING` and the job logs `ROLLING_CUTOVER_REQUIRED`; continue with Step 5.

### Step 5. Move a database that holds data to the rolling model (the cutover)

**Skip this step on a brand-new empty database:** the `migrate` job already did it (Step 0). Do this step only when the `migrate` log shows `ROLLING_CUTOVER_REQUIRED`, or when you rehearse on a local or test database.

This is the one-way switch. On staging and production it needs the founder's go-ahead, a restore point from Step 3 and the manifest reviewed with Engineering. Run the commands from the repository root with the API, Worker and Engine stopped (`dc stop api engine worker`; the `migrate` job has already exited). For staging and production add `--confirm-environment <APP_ENV>` to **every** command below (shown as `$CONFIRM`; for local and test leave it out):

```bash
# APP_ENV, MIGRATION_DEPLOYMENT_CONTEXT (same value) and DATABASE_URL come from .env or are exported; never print DATABASE_URL
export MIGRATION_MODE=check
CONFIRM="--confirm-environment $APP_ENV"               # staging and production only; local and test: CONFIRM=""
pnpm --filter @propfirm/database db:rolling-adoption manifest --expect-database <db name> --expect-migrations <count> $CONFIRM --out manifest.json
#   read manifest.json with Engineering (keep the file private); note the manifestSha256 it prints
pnpm --filter @propfirm/database db:rolling-adoption freeze   --expect-database <db name> --expect-migrations <count> $CONFIRM
pnpm --filter @propfirm/database db:rolling-adoption adopt    --expect-database <db name> --expect-migrations <count> $CONFIRM --manifest-sha256 <sha>
pnpm --filter @propfirm/database db:rolling-adoption verify   --expect-database <db name> --expect-migrations <count> $CONFIRM
pnpm --filter @propfirm/database db:rolling-adoption activate --expect-database <db name> --expect-migrations <count> $CONFIRM --manifest-sha256 <sha>
```

An empty database can also be switched by hand with `bootstrap-empty` (same name and count flags, no manifest fingerprint, no `--confirm-environment`). It refuses with `ADOPTION_BOOTSTRAP_NOT_EMPTY` and writes nothing if the database holds any data. If a previous automatic run crashed after the freeze, the next `migrate` run (or `bootstrap-empty`) resumes it when the database is still empty, or puts it back to `PREPARING` if a step is refused (for example while another program is connected); on a database with data the freeze is left as it is and `abort` is the operator's call.

Rules the tool enforces: you must name the database and the migration count you expect (a wrong name or count refuses); `adopt` and `activate` need the reviewed manifest fingerprint; `freeze` and `activate` refuse while **any other program** is connected to the database (close database tools and stop the API, Worker and Engine first; the three main programs identify themselves as `prop-venturas-api`, `prop-venturas-worker` and `prop-venturas-engine`). `abort` returns a `FROZEN` database to `PREPARING`; once `LIVE`, there is no way back, only forward fixes. Never print the database address or a password while doing this.

What the cutover does to existing accounts (from the Phase 9 design): every trading account is sorted into one class by the manifest. Evaluation accounts that have enough evidence are adopted into the new lifecycle; accounts that cannot be adopted safely are quarantined; competitions and finished accounts are left out. **Quarantined legacy Funded accounts have no supported payout or unlock path** until the founder decides one (see the [operator runbook](rolling-model-operator-runbook.md#10-quarantined-legacy-funded-accounts-founder-visible-limit)). Money history is never rewritten.

### Step 6. Start the services

Only after the database reports `LIVE` (on an empty database the `migrate` job in this same command does that for you):

```bash
export PROP_VENTURAS_IMAGE_TAG="$(cat .release)"       # the exact release id
dc up -d                                               # redis, then migrate (must finish), then api, engine, worker, edge
```

Start order is built into the compose file: `redis` becomes healthy, `migrate` runs and must exit 0, then `api`, `engine` and `worker` start, and `edge` (the web front door) starts after the API and Engine. Exactly one Engine runs. If the database is not `LIVE`, the API refuses to boot and the Worker and Engine stop (`AUTHORITY_GENERATION_MISMATCH`); Docker keeps restarting them (`restart: unless-stopped`), so read the `migrate` log: `ROLLING_CUTOVER_REQUIRED` means do Step 5 rather than restarting by hand.

### Step 7. Check that it works (smoke checks)

```bash
dc ps                                                  # every service healthy; migrate "exited (0)"
dc logs migrate | tail -3                              # {"event":"DATABASE_MIGRATIONS","result":"applied"} then {"event":"ROLLING_BOOTSTRAP","result":"ACTIVATED"} (empty database)
                                                       # or ROLLING_CUTOVER_REQUIRED: do Step 5 (database with data)
curl -fsS https://$TRADER_HOST/api/v1/health/ready     # also for the admin and support hosts
dc exec api    wget -qO- http://127.0.0.1:4000/api/v1/health/ready
dc exec engine wget -qO- http://127.0.0.1:4100/ready
dc exec worker wget -qO- http://127.0.0.1:4200/health
```

Then, signed in as a test trader and as an Admin (never with real customer funds):

1. `GET /api/v1/billing/capabilities` returns `phase` `LIVE`, `generation` `1` and the booleans you expect; the Admin equivalent is `GET /api/v1/admin/billing/capabilities`.
2. Quote each plan and size (`POST /api/v1/billing/quotes`, or the checkout screen). Each of the ten prices must equal the approved value exactly: One-Step 14.99, 29.99, 49.99, 69.99, 119.99 and Two-Step 11.99, 23.99, 39.99, 55.99, 95.99 for 10K, 25K, 50K, 100K, 200K ([policy](../01-product/rolling-model-policy.md)). Any other number stops the release.
3. Open an account's lifecycle (`GET /api/v1/admin/accounts/:id/lifecycle`): deadlines are shown in UTC. The Worker log shows `ACCOUNT_LIFECYCLE_LAG_SECONDS` lines (the sweep runs every 60 seconds).
4. Admin screens open: `/payouts`, `/challenge-reviews`, `/subscription-prices`, `/payment-reviews`, `/system-health`.
5. With the monitoring profile, `prop_venturas_engine_ready = 1` and `prop_venturas_operational_snapshot_up = 1` (see `RUNBOOK.md`).

A purchase through the **mock** provider is possible in local and test only. In staging, payments need Step 8; do not claim a paid flow works without it.

### Step 8. Turn on paid checkout (only with founder approval and evidence)

Leave `NOWPAYMENTS_CREATE_ENABLED=false` until all of this is true and written down (the full list is in [NOWPayments integration](../07-commerce/nowpayments-integration.md#deployment-verification-before-enabling-creation)): an approved merchant account; keys and secrets in the secret store; https callback and return addresses; **one captured real notification (IPN) checked against each signature format, with the matching one pinned in `NOWPAYMENTS_IPN_SIGNATURE_PROFILE`** (if none matches, stay disabled); the real payment-status response shape confirmed; the exact coin codes confirmed against the merchant account. Then set `NOWPAYMENTS_CREATE_ENABLED=true` and restart api and worker (`dc up -d --no-deps api worker`). To stop new invoices again at any time, set it back to `false` (RUNBOOK "Payment provider down").

### Step 9. If something goes wrong

- **Before the cutover** (`PREPARING` or `FROZEN`): `abort` returns a `FROZEN` database to `PREPARING`; to undo applied migrations restore the backup from Step 3 ([RUNBOOK.md](../../RUNBOOK.md) "Restore the database"). Old software does not run on the new schema after 0068 (`LEGACY_BILLING_WRITE_RETIRED`), so a restore is the undo.
- **After the cutover** (`LIVE`): there is no switch back. The old release must **not** be started: the old billing and Funded rules are retired and the new database refuses their writes. Fix forward with a new release, or, as an absolute last resort, restore the database to the Step 3 point (this loses every write since that moment and needs the founder).
- **Payments misbehave**: set `NOWPAYMENTS_CREATE_ENABLED=false`; ingestion and reviews keep running.
- Never edit database rows, never downgrade the schema, never switch an ambiguous invoice to another provider, and never reactivate a terminal account.

### Words used in this guide

| Word                                     | Plain meaning                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Migration                                | A numbered, one-way database change. They only go forward                                                                         |
| Cutover or adoption                      | The one-time switch that makes the rolling model the only authority                                                               |
| Generation `PREPARING`, `FROZEN`, `LIVE` | The three states of that switch. `LIVE` is final                                                                                  |
| IPN                                      | The "payment status" message NOWPayments sends to the platform; it is only a trigger, the platform then asks NOWPayments directly |
| Manifest                                 | The list, with a fingerprint (sha256), of what the cutover will do to every account                                               |

## Technical reference

### 1. Scope and prerequisites

Exact release SHA (CI green on exactly that SHA), backup and restore point, rollback owner, release window and sign-off (section 9). Local gates are in the [testing guide](../03-development/testing-guide.md#rolling-model-suites-pv-rolling-model-002); the Phase 12 evidence report is not yet written and is NOT VERIFIED here.

### 2. What changes

| Area        | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema      | Forward-only 0059 `daily_reference_max_balance_equity`, 0060 `boundary_day_admin_release`, 0061 `account_lifecycle_foundation`, 0062 `lifecycle_close_reasons`, 0063 `rolling_billing_foundation`, 0064 `two_step_funded_activation_witness`, 0065 `affiliate_first_purchase_authority`, 0066 `lifecycle_adoption_authority`, 0067 `nowpayments_incoming_provider`, and the Phase 10 seal 0068 `retire_legacy_billing_write_paths` (journal `packages/database/src/migrations/meta/_journal.json`, 69 entries; 0068 refuses new legacy-shaped rows, drops nothing, and was uncommitted when checked). The journal idx 59 to 67 are committed at HEAD `bbac167`; a fresh chain through 0068 is 69 migrations |
| Composition | `RollingBillingModule` is the only billing owner (via `commerce.module.ts`); the calendar billing module, the funded-only inactivity worker and the payment-driven expiry hook are no longer registered; `AccountLifecycleWorker` calls the service-authenticated API sweep every 60 s; `AuthorityBootGate`, `AuthorityGenerationGuard`, the Worker `requireAuthorityLive` and the Engine `generationGate` enforce `LIVE`; the legacy billing controller (`billing-api.controller.ts`), `weekly-billing-service.ts`, the Worker `funded-inactivity.ts` and their tests are deleted (shown as deleted in the working tree)                                                                                                                                                                                                    |
| Catalog     | Ten approved prices (0063 seed) and the Two-Step catalog (0064, inactive until the activation transaction in cutover)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Providers   | NOWPayments replaces Plisio (0067); Plisio code is deleted, history readable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Permissions | `AFFILIATES_READ`, `AFFILIATE_COMMISSION_MANAGE`, `AFFILIATE_DISCOUNT_MANAGE`, `AFFILIATE_WITHDRAWALS_PROCESS`, `PAYOUTS_PROCEED` plus the reauth scopes listed in [authorization](../04-backend/authorization.md); no new role; Super Admin may do everything an Admin with the permission may                                                                                                                                                                                                                                                                                                                                         |
| Environment | No rolling-model variable; NOWPayments variables replace the retired `PLISIO_*` set; one optional Worker key `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS` (default 420000)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### 3. Migration procedure

The runner applies 0000 to the latest in one transaction under advisory lock `1790001047` (120 s timeout, `MIGRATION_LOCK_UNAVAILABLE`); journal and SHA pins refuse drift (`UNKNOWN_STANDARD_MIGRATION_HISTORY`); `MIGRATION_MODE=check` validates configuration, `apply` writes, and the compose `migrate` service sets `MIGRATION_DEPLOYMENT_CONTEXT` to `APP_ENV`. Lock notes for 0066 to 0068, including the session `lock_timeout` and retry for 0068, are in [migrations](migrations.md#pv-rolling-model-002-migrations-0059-to-0068). A database created before 0059 that holds accounts needs the adoption manifest first (spec section 25); never run the cutover without a reviewed manifest. After a successful `apply`, the same job (`packages/database/src/migrations/cli.ts`, `runRollingBootstrapJob`) activates an **empty** database (zero accounts, zero obligations, and no row in any pinned money or trading evidence table except the audit log and the migration-seeded price catalog) through freeze, adopt, verify and activate in the runner's named sessions under the session fence; it is a no-op once `LIVE`, resumes a freeze left by a crash only while the database is still empty, and serializes two jobs with advisory lock `1790001048`. For a database with data it exits 0 and logs `ROLLING_CUTOVER_REQUIRED`; any other failure (for example another client session at freeze time, `FREEZE_ACTIVE_SESSIONS`) exits non-zero with `ROLLING_BOOTSTRAP_FAILED` and the stack stays down. Development database path (rehearsed, not production): `pg_dump` backup, `APP_ENV=local MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=local pnpm db:migrate` with a session `lock_timeout`, then the Step 5 commands (progress file S10 "NP close" and S9).

### 4. Environment

The table in Step 2 is the release-relevant subset; the authoritative lists are `packages/config/src/server.ts`, `.env.example` and [environment variables](../03-development/environment-variables.md). Verified 2026-11-09: no rolling, authority or lifecycle key exists in `packages/config/src`; the one optional addition near this release is `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS` (Worker schema, default 420000).

### 5. Service start order and fencing

`redis` (healthy) then `migrate` (one-shot, `restart: "no"`, must exit 0) then `api`, `engine`, `worker` (`depends_on migrate: service_completed_successfully`, redis healthy) then `edge` (after api and engine started); optional `backup` and the `monitoring` profile (Prometheus, Alertmanager, node-exporter, Grafana). Exactly one Engine owner (`ENGINE_OWNERSHIP_MODE=SINGLE`). Never run two Workers at different owner generations; freeze and activation refuse extra sessions precisely to prevent a stale writer. `docker-compose.prod.yml` line 18 still lists Plisio in a header comment (not owned by this runbook).

### 6. Cutover and inertness

Preconditions enforced by `activateRollingAuthority` (one transaction, `FOR UPDATE` on the state row): state `FROZEN`; reviewed manifest sha equals a fresh recompute; every adoptable or quarantined account has its adoption row; no blocking quarantined account is still ACTIVE (lock it first); no legacy `DUE` obligation without a disposition; `verifyAdoption` green; no due lifecycle work; no pending review for an unmapped active challenge; the catalog flip applies; then generation `LIVE`. Lock timeouts surface as `FREEZE_LOCK_TIMEOUT`, `ACTIVATION_LOCK_TIMEOUT`; a new legacy obligation after review surfaces as `ACTIVATION_MANIFEST_MISMATCH`; locking a quarantined ACTIVE account after the freeze makes `verify` fail with `IMMUTABLE_trading_accounts` (abort, lock, freeze again). At `PREPARING` every barrier is inert and the rolling surfaces report `phase` not `LIVE` through `GET /api/v1/billing/capabilities`. There is no permanent legacy mode. After `LIVE`: new standalone `CHALLENGE_PURCHASE` is refused (`LEGACY_PURCHASE_RETIRED`); a pre-cutover invoice paid late is held (`LEGACY_INVOICE_PAID_AFTER_CUTOVER`, no grant).

### 7. Health and smoke

Commands are in Step 7. Readiness includes `assertAuthorityLive` (`health.service.ts`). Worker health is 200 only while the database answers and the heartbeat is younger than 60 s.

### 8. Rollback and forward recovery

As Step 9. Code-only rollback with the previous images (`RUNBOOK.md` Roll back) is valid only while the previous release tolerates the new schema, which is **not true** for this release after 0066 and 0068. The supported paths are forward fix, or database restore to the noted point as a last resort. In-flight invoices, settlements and the outbox are preserved by a forward fix; approved payout liabilities survive terminal closure; terminal accounts are never resurrected.

### 9. What is NOT verified

| Item                                                                                | State                                                                                    |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Live NOWPayments merchant, real IPN signature format, coin codes, production egress | NOT VERIFIED (synthetic fixtures only; creation off)                                     |
| Outgoing payout rail (findings F2, F4, F5)                                          | NOT VERIFIED; manual payments only, no custody sender                                    |
| Staging or production cutover of a database with data                               | Tool allows it with `--confirm-environment`; never run against a real database; needs founder go-ahead |
| Automatic bootstrap of an empty database in the compose stack                       | Tested on disposable databases only; `clean-copy-proof.sh` run is the coordinator's      |
| Staging host, production host, Cloudflare, DNS, hosting                             | NOT VERIFIED; staging host unknown                                                       |
| Production backups and a restore drill for this schema                              | NOT VERIFIED                                                                             |
| Legal review of public terms                                                        | Not performed; not approved (`LEGAL_REVIEW.md`)                                          |
| Any production or staging deployment of this release                                | None                                                                                     |
| Load or soak at real volume                                                         | NOT RUN                                                                                  |
| CI and Graphify state of the final SHA                                              | Reported by Phase 12 / the coordinator; NOT VERIFIED here                                |
| Monitoring and paging for sweep lag, liquidation intents, owner generation          | None exists (see [monitoring](monitoring.md#rolling-model-signals-pv-rolling-model-002)) |

### 10. Founder-input-needed list

1. Go-ahead and timing for the first cutover of a staging or production database that holds data (the tool accepts `--confirm-environment`; the decision stays with the founder).
2. Staging host, production host names and the rollback owner.
3. Disposition of quarantined legacy Funded accounts (no supported payout path).
4. Approval to enable `NOWPAYMENTS_CREATE_ENABLED` and the evidence for Step 8.
5. Paging rules for the new signals.

### 11. Sign-off checklist

- [ ] Exact SHA, CI green on that SHA
- [ ] Backup and restore point recorded; restore proven
- [ ] `.env` complete, no secrets in logs
- [ ] `migrate` check passed; migrations applied on staging first
- [ ] Empty database: `migrate` log shows `ROLLING_BOOTSTRAP` `ACTIVATED`. Database with data: `ROLLING_CUTOVER_REQUIRED` seen, cutover approved and done (Step 5) with manifest sha recorded
- [ ] Smoke checks (Step 7) all pass; ten prices exact
- [ ] NOWPayments evidence (Step 8) accepted or creation left off
- [ ] Founder / CTO sign-off

## Open items for the coordinator

1. No `[RV-FINAL]` line is needed here: this runbook lists no billing routes and states no invoice-deadline rule (Step 7 names only the quote route).
2. After the Phase 10 commit, change the two "uncommitted when checked" phrases (section 2 and the status line) to the commit id.

Related: [operator runbook](rolling-model-operator-runbook.md), [migrations](migrations.md), [backend deployment](backend-deployment.md), [deployment overview](deployment-overview.md), [incident runbooks](incident-runbooks.md), [release notes](../10-reference/rolling-model-release-notes.md), [RUNBOOK.md](../../RUNBOOK.md).

## Verified against

| Source                                                                                                               | What was checked                                         |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `docker-compose.prod.yml`                                                                                            | services, `depends_on`, `restart`, `migrate` environment |
| `RUNBOOK.md`                                                                                                         | Deploy, Roll back, Restore commands                      |
| `packages/database/src/migrations/cli.ts`, `packages/config/src/database-tooling.ts`                                 | `MIGRATION_MODE` values, deployment context              |
| `packages/database/scripts/rolling-adoption.ts`, `src/operations/rolling-adoption-manifest.ts`, `rolling-cutover.ts` | CLI usage, guards, refusals                              |
| `packages/config/src/server.ts`, `.env.example`                                                                      | required variables, NOWPayments names and defaults       |
| `apps/api/src/platform/http/authority-generation.guard.ts`, `apps/worker/src/main.ts`, `apps/engine/src/main.ts`     | boot and readiness gates                                 |
| `packages/contracts/src/rolling-billing/capabilities.ts`                                                             | capability read                                          |
| `output/pv-rolling-model-002/phase9/design/DESIGN.md` sections 5 and 9, `phase9/reports/*.md`                        | adoption classes, preconditions, rehearsal procedure     |
