# Prop Venturas Runbook

Operational procedures for the production stack: one Linux VPS running [`docker-compose.prod.yml`](docker-compose.prod.yml), managed PostgreSQL 17 with PITR, self-hosted Redis, Cloudflare in front of the edge (D-16, D-24). Every procedure follows **symptom → check → action → verify → escalate**. Commands were rehearsed on the local production rehearsal stack (see [Rehearsal evidence](#rehearsal-evidence)); nothing here has run against production.

Security model and key classes: [SECURITY.md](SECURITY.md). Backups and PITR: [docs/08-infrastructure/backup-restore.md](docs/08-infrastructure/backup-restore.md). Migration policy: [docs/08-infrastructure/migrations.md](docs/08-infrastructure/migrations.md). Alerts: [`ops/alerts.yml`](ops/alerts.yml). Monitoring: [docs/08-infrastructure/monitoring.md](docs/08-infrastructure/monitoring.md).

## Conventions

```bash
cd /opt/prop-venturas                                       # the checkout holding .env (mode 0600)
dc() { docker compose -f docker-compose.prod.yml "$@"; }
export PROP_VENTURAS_IMAGE_TAG="$(cat .release)"            # the running release (12-char commit sha)
```

- `.release` holds the running release's short sha and `.release.previous` the one before it. Images are tagged `prop-venturas/<service>:<sha>`; keep the previous release's images until the next deploy is verified (`docker image prune` only removes untagged images).
- Never print `.env` or paste secrets into a terminal that is logged. Edit it with `sudoedit .env` (or `nano .env`); compose re-reads it on every `up`.
- Service names: `edge`, `api`, `engine`, `worker`, `redis`, `migrate` (one-shot), `backup`; optional profile `monitoring` adds `prometheus`, `grafana`, `node-exporter`.
- Internal health endpoints (not reachable from the internet):

  ```bash
  dc exec api    wget -qO- http://127.0.0.1:4000/api/v1/health/ready
  dc exec engine wget -qO- http://127.0.0.1:4100/ready
  dc exec worker wget -qO- http://127.0.0.1:4200/health   # from the Phase 05 release on
  ```

- Public checks: `curl -fsS https://$TRADER_HOST/api/v1/health/ready` (repeat for the admin/support hosts).
- Alerts (`ops/alerts.yml`) arrive in the founder's Telegram chat through Alertmanager (D-30, setup in [monitoring.md](docs/08-infrastructure/monitoring.md)); the **Symptom** lines below name the alerts that lead to each procedure.
- Admin UI paths below are on `https://$ADMIN_HOST`; sensitive actions ask for TOTP re-authentication and a reason, and every admin mutation lands in **Audit log** (`/audit-log`).
- Escalation: `<ON_CALL_PRIMARY — founder to fill in>` → `<ON_CALL_SECONDARY — founder to fill in>`. Money-moving or legal incidents (payout fraud, data breach, leaked keys) always go to the founder immediately.

## Deploy

**Symptom / trigger:** a release commit has passed CI and staging.

**Check**

```bash
git fetch --tags origin && git log --oneline -1 <release-sha>
dc ps                                                  # current stack healthy before you start
dc exec backup /opt/prop-venturas/backup/backup.sh     # a fresh encrypted set before the deploy
date -u +%FT%TZ                                        # write down: PITR restore point
```

Read the release's new migrations for lock-heavy statements and pre-rollout queries ([migrations.md › Before a production deploy](docs/08-infrastructure/migrations.md#before-a-production-deploy)).

**Action**

```bash
cp .release .release.previous
git checkout --detach <release-sha>
git rev-parse --short=12 HEAD > .release
export PROP_VENTURAS_IMAGE_TAG="$(cat .release)"
dc build                                               # api, engine, worker, migrate, edge, backup
dc run --rm -e MIGRATION_MODE=check migrate            # validates the migrate config; no database access
dc up -d                                               # migrate runs first; services wait for it
```

**Verify**

```bash
dc ps                                                  # every service "healthy"; migrate "exited (0)"
dc logs migrate | tail -3                              # {"event":"DATABASE_MIGRATIONS","result":"applied"}
curl -fsS https://$TRADER_HOST/api/v1/health/ready
dc exec engine wget -qO- http://127.0.0.1:4100/ready
dc exec worker wget -qO- http://127.0.0.1:4200/health
```

Then a smoke pass: trader login, quotes streaming, one Admin page, Grafana with no firing alerts.

With the monitoring profile, require healthy Prometheus targets and nonempty successful readiness/operational samples (`prop_venturas_engine_ready = 1` and `prop_venturas_operational_snapshot_up = 1`). An empty query or an absence of firing alerts does not pass this check.

**Escalate** if `migrate` fails (old containers keep serving; see [Migrations](#run-and-roll-back-migrations)) or any service stays unhealthy after 3 minutes → [Roll back](#roll-back).

## Roll back

**Symptom:** a new release misbehaves (errors, failing health, wrong numbers) and the cause is the code, not data.

**Check:** `dc ps`, `dc logs --since 15m api engine worker | grep -E '"level":"error"|PROCESS_FATAL'`, Grafana 5xx/latency panels. If a migration ran, schema rollback is **not** part of this procedure (forward-fix or PITR, below).

**Action**

```bash
git checkout --detach "$(cat .release.previous)"
cp .release.previous .release
export PROP_VENTURAS_IMAGE_TAG="$(cat .release)"
# --no-deps: skip the previous release's migrate job. Its runner refuses a database that already
# has the newer release's migrations (UNKNOWN_STANDARD_MIGRATION_HISTORY), which would block startup.
dc up -d --no-deps --no-build api engine worker edge
```

Old code runs against the newer schema by design (expand/contract policy). If the previous images were pruned, rebuild them first with `dc build api engine worker edge`.

**Verify:** same as [Deploy › Verify](#deploy); `dc images | grep "$PROP_VENTURAS_IMAGE_TAG"` shows the previous tag in use.

**Escalate** if the previous release cannot run on the new schema (a migration broke backward compatibility): that is a data incident → founder + [Restore the database](#restore-the-database) decision.

## Run and roll back migrations

**Symptom:** a deploy's `migrate` job exits non-zero, or a migration must be checked before a deploy.

**Check**

```bash
dc run --rm -e MIGRATION_MODE=check migrate            # validates the migrate config only (no database access)
dc logs migrate | tail -20                             # failure reason
```

`MIGRATION_LOCK_UNAVAILABLE` = another runner holds the advisory lock (wait, or find it: `SELECT pid, query FROM pg_stat_activity WHERE query ILIKE '%advisory%';`). A failed run is one rolled-back transaction: the schema is unchanged and the previous containers keep serving. Check mode never connects to the database: the history check (the applied migrations must match this release's files, else `UNKNOWN_STANDARD_MIGRATION_HISTORY`) runs in apply mode, inside the migration transaction, before any statement.

**Action**

- **Failed migration:** fix forward. Write a new migration (or a corrected release), test it on a restore of production data in a disposable database ([Restore the database](#restore-the-database) step 1–3), deploy it. Never edit or delete an applied migration; `migrate.test.ts` pins their hashes.
- **Applied migration that is wrong:** forward-fix migration in the next release (expand/contract). Only if data is damaged and cannot be repaired forward: PITR to the restore point noted at deploy time ([Restore the database › B](#b-point-in-time-recovery-managed-postgresql)).

**Verify:** `dc up -d` completes; `dc logs migrate | tail -3` shows `"result":"applied"`; services healthy.

**Escalate:** any PITR decision, or any migration touching `balance_mutations`, payouts or payments → founder.

## PV-ROLLING-MODEL-002 release

**Symptom / trigger:** a release that contains the rolling-model migrations (0059 onward) is being prepared, or an Admin needs a rolling-model procedure (Proceed, boundary-day release, held-receipt release, price versions).

This release changes the deploy in three ways the generic [Deploy](#deploy) section does not cover: the new API, Engine and Worker refuse to start until the database owner generation is `LIVE` (the one-time "cutover"), the cutover differs for an empty and a populated database, and the previous release cannot run after the cutover.

- **Fresh install (empty database): automatic.** The `migrate` job in `dc up -d` applies the migrations and then switches the database to `LIVE` by itself. Check `dc logs migrate | tail -3` for `"event":"ROLLING_BOOTSTRAP"` with `"result":"ACTIVATED"`. Nothing else to run.
- **Existing data: reviewed cutover.** `migrate` still exits 0 but logs one line, `ROLLING_CUTOVER_REQUIRED`, and the API, Worker and Engine refuse to start on purpose. Do the reviewed manifest, freeze, adopt, verify, activate sequence from [Step 5 of the release runbook](docs/08-infrastructure/rolling-model-release-runbook.md); on `staging` and `production` each command also takes `--confirm-environment <APP_ENV>` (the same word as `APP_ENV`), and running it on a real database needs the founder's go-ahead, a restore point and a reviewed manifest.
- **Migration 0068 locks.** On a database that already has traffic, apply under a short session `lock_timeout` (about 5 seconds is suggested in the migration file) and rerun the `migrate` job if it stops on a lock timeout; the run is one transaction, so a timeout changes nothing. The job sets no `lock_timeout` itself and none is configured in this repository (how to set it: founder input needed).
- **One optional setting.** `PAYMENT_RECONCILE_REQUEST_TIMEOUT_MS` (Worker, default 420000 ms) needs no action unless the payment reconciliation batch size or the NOWPayments request timeout is raised; see [docs/03-development/environment-variables.md](docs/03-development/environment-variables.md).

Do not deploy this release from this file; follow the plan in [docs/08-infrastructure/rolling-model-release-runbook.md](docs/08-infrastructure/rolling-model-release-runbook.md) (plan only, not a deployment authorization) and the Admin procedures in [docs/08-infrastructure/rolling-model-operator-runbook.md](docs/08-infrastructure/rolling-model-operator-runbook.md). Release summary: [docs/10-reference/rolling-model-release-notes.md](docs/10-reference/rolling-model-release-notes.md).

**Escalate:** anything about the cutover (a populated database), a quarantined legacy Funded account or enabling `NOWPAYMENTS_CREATE_ENABLED` → founder.

## Trader name backfill (migration 0069)

**Symptom / trigger:** the first deploy that contains migration `0069` (DB-02, trader names encrypted at rest) on a database that already has traders, or a roll forward after a code-only rollback of that release.

Admin name search matches only the encrypted names' search hashes, so until this backfill runs it does not find existing traders by name (email and display number still work; nothing is lost). After `dc up -d` is healthy on the new release:

```bash
dc exec api node dist/scripts/backfill-profile-names.js
# one JSON line, counts only: {"event":"PROFILE_NAME_BACKFILL","mode":"encrypt","scanned":…,"encrypted":…,"skippedConcurrent":…,"skippedErased":…,…}
```

**Verify:** `encrypted` equals `scanned`. If `skippedConcurrent` is above 0 (a trader changed their name during the run), run the same command again until it reports `"scanned":0`. `skippedErased` counts erased traders, which stay unencrypted on purpose.

After a code-only rollback and a roll forward, run the backfill again: a rename made by the older release clears that trader's encrypted name, so the trader shows the new name at once but is found by name only after the next backfill. After rotating `IDENTITY_LINKAGE_HMAC_KEY_BASE64`, run it with `--rehash` ([backup-restore.md › Encryption and key escrow](docs/08-infrastructure/backup-restore.md#encryption-and-key-escrow)).

**Escalate:** a non-zero exit, or `encrypted` still below `scanned` after a rerun → founder.

## Restore the database

**Symptom:** data loss or corruption, a bad migration that cannot be fixed forward, provider failure, or the quarterly restore drill.

Targets (D-27): RPO ≤ 5 min for the database (managed PITR) and ≤ 24 h for KYC files (daily backup); RTO ≤ 4 h.

### A. From an encrypted backup (drill, provider loss, KYC files)

Restores one backup set into a new, **empty** database and proves it (row counts of every table, money-table checksums, every KYC file's SHA-256). Details and exit codes: [backup-restore.md › Restore and verification](docs/08-infrastructure/backup-restore.md#restore-and-verification).

```bash
dc exec backup ls /backups                             # set ids, newest last (YYYYMMDDTHHMMSSZ)
# /backups/<id> is the server's own UNSIGNED copy: restore.sh refuses it (exit 5). Restore the SIGNED
# copy from B2, in a folder named after its id (if it is not signed yet, a key holder signs it first
# with sign-set.sh, see backup-restore.md › Signing):
rclone copy backup:<bucket>/<path>/<id> /srv/prop-venturas-restore/sets/<id>

# The private age identity comes from escrow onto a tmpfs, readable only by uid 1000 (the backup
# user); the target URL goes in a file there too, so neither lands in shell history.
sudo install -d -m 0700 -o 1000 -g 1000 /run/prop-venturas-restore /srv/prop-venturas-restore/kyc
sudo install -m 0400 -o 1000 -g 1000 <escrow copy>/prop-venturas-backup.key /run/prop-venturas-restore/
sudo install -m 0400 /dev/stdin /run/prop-venturas-restore/target-url   # paste the EMPTY target's URL, Ctrl-D

# KYC files go to a mounted directory: the service's own /tmp is a 64 MB tmpfs.
dc run --rm --no-deps \
  -v /run/prop-venturas-restore:/run/prop-venturas-restore:ro -v /srv/prop-venturas-restore/kyc:/restore/kyc \
  -v /srv/prop-venturas-restore/sets:/sets:ro \
  backup /opt/prop-venturas/backup/restore.sh \
  --backup-dir /sets/<id> \
  --identity /run/prop-venturas-restore/prop-venturas-backup.key \
  --target-url "$(sudo cat /run/prop-venturas-restore/target-url)" \
  --kyc-dir /restore/kyc/<id>
sudo rm -rf /run/prop-venturas-restore                       # the identity never stays on the server
```

The service passes its own `DATABASE_URL` as the source, so the live database is refused (exit 2), as is any non-empty target. Exit 5 = unsigned, untrusted signer, incomplete set or id mismatch; a key holder signs the set first (`sign-set.sh`); never bypass. Exit 3 = artifact checksum, identity or restored-data mismatch (a forged manifest is caught here); 4 = KYC mismatch. Anything but `restore.completed` (exit 0) is a failed restore: do not cut over.

**Cut over** (database lost): [backup-restore.md › Full recovery](docs/08-infrastructure/backup-restore.md#full-recovery-from-a-backup-set-database-lost-rto--4-h) steps 4–7: KYC files into the `kyc-data` volume (uid 1000, mode 0700), `DATABASE_URL` → the restored database, application keys from escrow, `dc up -d`, reconcile the gap since the backup with the payment provider before opening traffic.

### B. Point-in-time recovery (managed PostgreSQL)

1. In the provider console, restore the cluster **to a new cluster** at the chosen UTC time (just before the incident or the deploy's noted restore point). Never restore over the live cluster.
2. Verify the new cluster with the restore checks in [backup-restore.md](docs/08-infrastructure/backup-restore.md) (row counts, `balance_mutations`/payout/order checksums against the last good manifest, latest `balance_mutations.created_at`).
3. Stop writers: `dc stop api engine worker backup`.
4. Point `DATABASE_URL` in `.env` at the new cluster; `dc up -d`.
5. Keep the old cluster read-only until the founder signs off.

**Verify:** health checks, Admin dashboards show expected balances, `BackupNotRun26h` clears after the next backup.

**Escalate:** always to the founder before step 3 (it discards every write after the restore point: trades, payments, payouts).

## Rotate secrets and keys

Generate values with `openssl rand -base64 32` (`openssl rand -hex 32` for `REDIS_PASSWORD`); every secret distinct. After editing `.env`, `dc up -d <services>` recreates exactly the containers whose environment changed. Record each rotation (date, class, operator) in the incident/ops log, never the value.

| Key class                                                                                     | Services to recreate                 | Command after editing `.env`                                 | Verify                                                                                                       |
| --------------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `TRADER_JWT_SECRET`, `ADMIN_JWT_SECRET`, `SUPPORT_JWT_SECRET`                                 | api, engine                          | `dc up -d --no-deps api engine`                              | Health 200; signed-in users stay signed in through their refresh cookie; an access token issued before → 401 |
| `INTERNAL_SERVICE_AUTH_SECRET`                                                                | api, engine, worker (together)       | `dc up -d --no-deps api engine worker`                       | Worker `/health` 200; no `INTERNAL_AUTH` errors in `dc logs --since 5m worker`                               |
| `KYC_DATA_ENCRYPTION_KEY_BASE64` / `PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64` (keyring, S-02) | api                                  | `dc up -d --no-deps api`                                     | API boots (it refuses malformed keyrings); an existing KYC case and payout destination still open in Admin   |
| `AUTH_EMAIL_ENCRYPTION_KEY_BASE64`                                                            | api, worker (after draining)         | `dc up -d --no-deps api worker`                              | Outbox email backlog 0 before; a test verification email sends after                                         |
| `REDIS_PASSWORD`                                                                              | redis, api, engine, worker           | `dc up -d redis api engine worker`                           | All healthy; rate limits work (Redis reachable)                                                              |
| `DATABASE_URL` credentials                                                                    | migrate, api, engine, worker, backup | rotate at the provider, then `dc up -d`                      | All healthy; a backup now succeeds                                                                           |
| `RESEND_API_KEY`, `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`, `NOWPAYMENTS_AUTH_*`       | api, worker                          | rotate at the provider, then `dc up -d --no-deps api worker` | Test email sends; a test invoice appears in NOWPayments' dashboard; no new IPN signature failures            |
| `ADMIN_TOTP_ENCRYPTION_KEY` (keyring, S-15)                                                   | api                                  | `dc up -d --no-deps api`, then the re-encryption job         | See [Rotate the Admin TOTP key](#rotate-the-admin-totp-key): boot check passes, `--check` exits 0            |

**KYC / payout key rotation (key ids):**

```bash
# 1. In .env: move the current key into the previous-keys list under its current id (default k1).
#    KYC_DATA_PREVIOUS_KEYS=k1:<current KYC key>            (append with a comma if already set)
# 2. Set the new key and a new id.
#    KYC_DATA_ENCRYPTION_KEY_BASE64=<openssl rand -base64 32>
#    KYC_DATA_ENCRYPTION_KEY_ID=k2
#    (same pattern for PAYOUT_DESTINATION_*; the two keys must differ)
dc up -d --no-deps api
```

New writes carry `v1:k2:`; older values keep decrypting with `k1`. Keep every previous key in `.env` and in the backup key escrow until no stored value uses it.

### Rotate the Admin TOTP key

`ADMIN_TOTP_ENCRYPTION_KEY` encrypts the admins' authenticator seeds. Stored values carry a key id (`v1:<id>:…`); values written before key ids existed have none and still decrypt. Rotate only after a suspected leak or when a key holder leaves, plus one rehearsal before launch; there is no calendar schedule (D-90).

Add a key and rotate:

1. Generate the new key: `openssl rand -base64 32`. Put it in the backup key escrow first ([backup-restore.md](docs/08-infrastructure/backup-restore.md) › Encryption and key escrow, step 6).
2. In `.env`: `ADMIN_TOTP_PREVIOUS_KEYS=k1:<current key>` (append with a comma if already set; use the current id, default `k1`), then `ADMIN_TOTP_ENCRYPTION_KEY=<new key>` and `ADMIN_TOTP_ENCRYPTION_KEY_ID=k2`. The TOTP keys must differ from every KYC, payout, DSAR and identity-linkage key; the API refuses to start otherwise.
3. `dc up -d --no-deps api`. The start-up check must pass: `dc logs --since 5m api | grep AdminTotpKeySelfTest` shows the stored values per key id. A refusal (`TOTP_KEY_SELF_TEST_FAILED`) names the key id and table; fix `.env`, never the data.
4. `dc exec api node dist/scripts/rewrap-admin-totp.js`, then `dc exec api node dist/scripts/rewrap-admin-totp.js --check`. The check must exit 0. Exit 1 lists `undecryptableRows` (table and row id): put the missing key back into `ADMIN_TOTP_PREVIOUS_KEYS` and rerun, or disable and re-invite that admin. Exit 2 means another run holds the lock, or a wrong argument. Each rewrapped row writes one `ADMIN_TOTP_KEY_REWRAPPED` row to `security_events`; nobody is signed out.
5. One admin signs in with TOTP to confirm.

Retire the old key:

6. Only after `--check` exits 0: remove `k1` from `ADMIN_TOTP_PREVIOUS_KEYS` and `dc up -d --no-deps api`. The start-up check proves no stored value still uses `k1`.
7. Keep `k1` in the escrow until the oldest backup taken before step 4 has aged out (about 12 months, D-27): restoring such a backup needs it. Same rule as the KYC keys.

After a restore: run `--check`. If a value under a retired id appears, add that key back from escrow to `ADMIN_TOTP_PREVIOUS_KEYS`, run the job, then retire it again.

**Auth-email key:** wait until the email backlog is 0 (`prop_venturas_outbox_pending_messages` in Grafana, or `dc logs worker | grep AUTH_EMAIL`), stop the worker (`dc stop worker`), rotate on api + worker, `dc up -d --no-deps api worker`.

**Escalate:** any rotation forced by a compromise → [Leaked secret](#leaked-secret).

## Scale API and Worker

**Symptom:** `ApiLatencyP95High` with CPU-bound API containers, or outbox/job backlog growing (`OutboxBacklogOld`) with a busy worker.

**Check:** `docker stats --no-stream`, Grafana pool and event-loop panels. If PostgreSQL is the bottleneck (pool waiting > 0 everywhere), scaling the app makes it worse; scale the database plan instead.

**Action**

```bash
dc up -d --no-deps --no-recreate --scale api=2 api     # Docker DNS returns every replica for api:4000
dc up -d --no-deps --no-recreate --scale worker=2 worker  # jobs use leases; replicas are safe
```

Caddy dials `api:4000` for each new upstream connection, so load spreads across replicas but not evenly (kept-alive connections stay on one replica). Replicas share one `WORKER_PROCESS` heartbeat row, so `WorkerHeartbeatStale` cannot see a dead second replica: check `dc ps worker` while scaled. Never scale `engine` (single instance by design, D-14) or `redis`. Each API replica opens up to `API_DATABASE_POOL_MAX` (default 10) connections plus 2 for readiness: keep the total under the managed database's connection limit. Scale back with `--scale api=1`.

**Verify:** `dc ps` shows the replicas healthy; `curl -fsS https://$TRADER_HOST/api/v1/health/ready` still 200; latency/backlog panels recover.

**Escalate** if the VPS is CPU or memory bound with replicas running: move to a larger VPS.

## Engine outage

**Symptom:** `EngineNotReady` or `TargetDown{job="engine"}`; traders see stale quotes or cannot connect to `/realtime`; order commands fail.

**Check**

```bash
dc ps engine
dc logs --since 15m engine | tail -50
dc exec engine wget -qO- http://127.0.0.1:4100/ready   # readiness detail (feed, database, recovery)
dc exec engine wget -qO- http://127.0.0.1:4100/version
```

**Action**

1. Crashed or crash-looping: the restart policy restarts it; look for `PROCESS_FATAL` in the logs and the Sentry event.
2. Running but not ready because of a dependency: fix the dependency first (database → provider status; feed → [Market feed down](#market-feed-down)). Do not restart a healthy-but-waiting Engine repeatedly.
3. Wedged (live but never ready, no dependency problem): `dc restart engine` (60 s grace period secures in-flight state).
4. If trading must stop while you investigate: Admin → **Operations › Break-glass** → global **new-order halt** (blocks new intent only; it is not liquidation).

**Verify:** `/ready` 200, `prop_venturas_engine_ready` = 1, `EngineReconciliationIssues` not firing, quotes flowing in the trader app; lift the order halt only after reconciliation is clean.

**Escalate:** open positions without price updates for more than a few minutes, or breaches not processing → founder.

## Breach disable latency high

**Symptom:** `BreachDisableLatencyHigh` (critical, D-64): over the last 5 minutes the p95 of the time from an accepted tick to the account refusing new orders (the durable breach claim has committed and the account is `BREACH_PROCESSING`) was above 2 s, so a breached account kept accepting orders for that long. There is no `for:` delay, so one slow breach fires it; with no breach in the window it stays quiet.

A breached account stays durably claimed: observability never changes a claim (a failing recorder is logged as `BREACH_LATENCY_REPORT_FAILED` and the claim stays durable). The histogram is observed only after the claim has committed, so this alert cannot see a claim that is not processing at all (that is [Engine outage](#engine-outage)).

**Check**

```bash
dc exec engine wget -qO- http://127.0.0.1:4101/metrics | grep -E 'prop_venturas_engine_breach_(latency|liquidation)_seconds'
dc logs --since 15m engine | grep BREACH_LATENCY_REPORT_FAILED | tail -20
dc logs --since 15m engine | grep OPERATIONAL_METRICS | tail -1   # database.pool and database.timings
dc exec engine wget -qO- http://127.0.0.1:4100/ready
```

- The histograms are cumulative and process-local (an Engine restart resets them). For `stage="disabled"`, `_count` minus the `le="2"` bucket is the number of breaches slower than 2 s since the Engine started.
- Compare `stage="detected"` (tick received to the decision timestamp, written before the claim transaction): slow `detected` means the delay came before the claim (queue and fan-out wait); normal `detected` with slow `disabled` means it came after the decision, in the claim transaction. A breach seen while risk was unavailable and claimed on a later tick has no `detected` sample.
- The alert names three likely causes. Engine event-loop lag: Grafana **Event-loop lag (p99)** (`nodejs_eventloop_lag_p99_seconds`). Database pool: Grafana **DB pool connections** (`prop_venturas_db_pool_connections{pool="main"}`; `waiting` above 0 for long means saturated) and `database.pool` in the `OPERATIONAL_METRICS` line. Slow claim transactions: no metric or log is dedicated to them; `database.timings` in the `OPERATIONAL_METRICS` line is cumulative since the Engine started, so it shows that something was slow, not when.
- `BREACH_LATENCY_REPORT_FAILED` means that breach's sample may be missing from the histograms; the claim is unaffected.

**Action**

1. Do not change balances, positions or account status by hand: the claim is already durable, and flattening the account is the Engine's own job (`prop_venturas_engine_breach_liquidation_seconds` ends when the account is flat).
2. Database slow or unreachable: check the database provider's status and fix that dependency first, as in step 2 of [Engine outage](#engine-outage).
3. Pool saturated: the Engine pool is `ENGINE_DATABASE_POOL_MAX` (default 8, range 3–64, `packages/config/src/server.ts:843`). No documented procedure resizes it during an incident: D-66 allows up to 32 only if measurements justify it, and the sum of every API, Engine and Worker pool maximum is budgeted against PostgreSQL capacity ([Pool and recovery limits](docs/08-infrastructure/phase3-trading-reliability.md)); escalate per Conventions.
4. Event-loop lag or a slow claim with a healthy database and pool: no documented procedure; escalate per Conventions. A restart is documented only for a wedged Engine (step 3 of [Engine outage](#engine-outage)), not for latency.
5. If trading must stop while you investigate: the global **new-order halt**, as in step 4 of [Engine outage](#engine-outage) (blocks new intent only; it is not liquidation).
6. To measure a change, never touch production: run `SEED_PASSWORD='<seed password>' node perf/breach-latency.mjs --accounts 2000` from a repository checkout against the disposable security stack set up in [perf/README.md](perf/README.md). It opens positions on seeded accounts and posts a harness tick (harness ingest is refused outside local and test), then prints `metric.disabled` (p50, p95, p99) and `alert.wouldFire`.

**Verify:** `/ready` 200; the cause you found is gone (pool `waiting` back to 0, event-loop lag back to normal); new breaches no longer add to the above-2 s count. The alert clears once no slow breach is left in its 5-minute window, which proves nothing about the cause.

**Escalate:** no documented fix for a slow claim or a saturated pool: escalate per Conventions with the Check output. To the founder at once if breaches are not being processed (as in Engine outage).

## Payment provider down

**Symptom:** checkout errors for traders, NOWPayments errors in the API logs, `PaymentReconciliationFailures` firing, a growing IPN inbox backlog, or IPN signature failures in Admin → System health (component `payment-provider`).

**Check**

```bash
dc logs --since 30m api worker | grep -i -E 'nowpayments|PAYMENT_' | tail -50
```

NOWPayments' status page and merchant dashboard; Admin → System health (inbox states, `UNBOUND` and `FAILED_REVIEW` counts, IPN signature failures, reconciliation backlog); Grafana `prop_venturas_payment_reconciliation_failures_24h`. Design and limits: [NOWPayments integration](docs/07-commerce/nowpayments-integration.md), [payment security](docs/09-security/payment-security.md).

**Action**

1. Confirm it is the provider, not us (our egress/DNS: `dc exec api wget -qS --spider https://api.nowpayments.io 2>&1 | head -3`).
2. To stop new invoices while the incident lasts, set `NOWPAYMENTS_CREATE_ENABLED=false` in `.env` and run `dc up -d --no-deps api worker`. New checkouts are then refused with `PAYMENT_CREATION_DISABLED`; IPN ingestion, retrieval, reconciliation and Admin reviews keep running. Tell traders on the status page / social channels that checkout is degraded. Set it back to `true` only after a test checkout succeeds.
3. Let the worker reconcile: it retries each payment with backoff (`PAYMENT_RECONCILIATION_BASE_BACKOFF_SECONDS`) and sends a payment to manual review after `PAYMENT_RECONCILIATION_MAX_CONSECUTIVE_FAILURES` consecutive failures. Do not create duplicate invoices for the same order; a checkout in `CREATE_UNKNOWN` is never recreated automatically.
4. Many `401 PAYMENT_CALLBACK_SIGNATURE_INVALID` responses mean the IPN secret in the dashboard and in `.env` differ, or the signed format is not yet verified: do not disable verification. Missed IPNs are recovered by polling (and by listing when `NOWPAYMENTS_AUTH_EMAIL`/`NOWPAYMENTS_AUTH_PASSWORD` are set).
5. After recovery, work through Admin → **Payment reviews** (manual-review, unbound IPN and unknown-creation cases) with provider evidence from the NOWPayments dashboard. Never mark a payment paid without the provider's record.

**Verify:** a new checkout completes; reconciliation failures stop growing; the inbox backlog drains (no `PENDING` rows older than a few minutes); no orders stuck in pending beyond expiry.

**Escalate:** money received but not fulfilled, or fulfilled but not received → founder. Enabling creation in production, pinning `NOWPAYMENTS_IPN_SIGNATURE_PROFILE` or any change to the IPN secret after go-live also needs the founder.

## Market feed down

**Symptom:** quotes stale or missing; `/ready` shows the market feed disconnected (`prop_venturas_engine_market_data_connected` = 0); `EngineNotReady`.

**Check**

```bash
dc logs --since 15m engine | grep -i -E 'biquote|market|feed|stale' | tail -50
dc exec engine sh -c 'wget -qS --spider "${BIQUOTE_BASE_URL:-https://biquote.io}" 2>&1 | head -3'
```

**Action**

1. The Engine fails closed: stale prices block new orders; nothing to switch off. Do not synthesize prices, widen staleness thresholds or edit balances.
2. Provider outage: wait; consider the global new-order halt (Admin → Operations › Break-glass) if the outage is long, so traders get a clear refusal.
3. Our side (credentials, egress, DNS): fix, then `dc restart engine` only if it does not reconnect by itself within a few minutes.

**Verify:** `market_data_connected` = 1, `/ready` 200, quotes fresh in the trader app, reconciliation clean before lifting any halt.

**Escalate:** positions near stop-out during the outage, or the outage spans a session close/news window → founder (risk decisions per [evaluation rules](docs/01-product/evaluation-rules.md)).

## Suspected payout fraud

**Symptom:** a payout request with signals of abuse (shared wallet/device/IP across accounts, hedging between accounts, rapid profit after a reset, a tip-off), or a payout someone did not authorise.

**Check:** Admin → **Payouts** (request, account history, destination); **Audit log** filtered by the trader's account or payout id; **Traders** → trader detail for linked accounts. Preserve evidence before touching anything: `dc exec backup /opt/prop-venturas/backup/backup.sh`.

**Action**

1. Do not approve. Reject or leave the payout in review in Admin → Payouts (a reviewer, an approver and a payer must be three different admins, P-01).
2. Lock the trading account: Admin → **Accounts** → account → **Lock** (reason required).
3. Revoke the trader's sessions: Admin → **Traders** → trader → **Sign out all trader sessions** (**Suspend trader** if the account itself is compromised).
4. If an admin account is involved: Admin → **Admin users** → **Revoke sessions** / **Disable**; check that admin's rows in the Audit log.
5. If already PAID: crypto transfers cannot be reversed; record the transaction reference and escalate.

**Verify:** payout not in `APPROVED`/`PROCESSING`; account `LOCKED`; Audit log shows each step with your admin id.

**Escalate:** always to the founder (and legal counsel for suspected fraud rings or insider involvement).

## Leaked secret

**Symptom:** a secret appears in Git (gitleaks alert), a log, a ticket, chat or a screenshot, or a machine holding `.env` is compromised.

**Check:** which key class (see [Rotate secrets and keys](#rotate-secrets-and-keys)); where it leaked and since when; whether it was used (Audit log, `security_events` on Admin → Security, provider dashboards for NOWPayments/Resend, managed-database connection logs).

**Action**

1. Rotate the class immediately (table above). For JWT secrets also revoke sessions: Admin → Admin users → **Revoke sessions** for every admin; traders → **Sign out all trader sessions** where abuse is suspected.
2. `ADMIN_TOTP_ENCRYPTION_KEY`: rotate it at once with [Rotate the Admin TOTP key](#rotate-the-admin-totp-key) (steps 1 to 6); admins keep signing in. Leaked alone it is not enough to log in (passwords are still required). If a database copy leaked too, the seeds themselves are exposed: until forced re-enrolment exists (row S-15B), disable and re-invite the affected admins, and revoke their sessions.
3. KYC/payout keys: rotate with a new key id (stored values stay readable); treat the old key as compromised for any copied database dump.
4. Leaked in Git: rotate first. Rewriting history needs founder authorization; the secret is burned either way.
5. Check the rest: `docker run --rm -v "$PWD:/repo" zricethezav/gitleaks:v8.28.0@sha256:cdbb7c955abce02001a9f6c9f602fb195b7fadc1e812065883f695d1eeaba854 detect --source /repo` (the pinned image used by CI).

**Verify:** the old value no longer works (old JWT → 401; old provider key rejected at the provider); services healthy; no unexplained rows in the Audit log or `security_events` since the leak.

**Escalate:** always to the founder; personal data exposure may require breach notification (legal counsel).

## Rehearsal evidence

`deploy/rehearsal/runbook-rehearsal.sh` runs these procedures, in operator order, against a disposable copy of `docker-compose.prod.yml` (local PostgreSQL profile, rehearsal secrets) and prints every command before it runs. Run of 2026-10-25 (previous release `4b12888`, current = the Phase 05 working tree):

| Procedure                             | Result                                                                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Deploy previous, then current release | both healthy; migrate check mode exit 0; `"result":"applied"` (migration 0051); internal and public readiness 200                                                                       |
| Backup now                            | service's first backup and `backup.sh` exit 0                                                                                                                                           |
| Restore § A                           | restore into an empty database exit 0 (4 s, KYC files verified); refusals: non-empty target 2, source database 2, wrong identity 3, tampered dump 3, forged manifest 3                  |
| Roll back                             | `up -d --no-deps --no-build api engine worker edge` healthy on `4b12888`; the previous migrate job exits 1 `UNKNOWN_STANDARD_MIGRATION_HISTORY` (why `--no-deps`); roll forward healthy |
| Migrations check                      | check mode exit 0 (`"result":"checked"`, configuration only)                                                                                                                            |
| Rotate keys                           | `INTERNAL_SERVICE_AUTH_SECRET`, the three JWT secrets, KYC keyring `k1` → `k2`, `REDIS_PASSWORD`: services healthy, no internal-auth errors                                             |
| Scale                                 | api = 2 and worker = 2 healthy, readiness 200, back to 1                                                                                                                                |
| Engine outage                         | `/version` answers; `dc restart engine` ready again in 7 s                                                                                                                              |
| Provider egress checks                | Plisio answers 302, BiQuote 200 from inside the containers                                                                                                                              |

Re-run from the committed release `6c539d8` (`SOURCE=head`): passed, every check ok (restore 7 s, Engine ready again in 7 s), nothing left behind.

These runs predate the Prop Venturas rename of the Compose project, database role and image names. A new run needs `PREVIOUS` set to a release cut after the rename (see the header of the script).

Not rehearsable locally: managed-PostgreSQL PITR (§ B, provider console), Cloudflare, real provider outages, Admin UI steps (covered by the Admin test suites).
