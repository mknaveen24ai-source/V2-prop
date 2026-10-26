# Backup and restore (D-01)

What is backed up, how it is encrypted and rotated, how to restore and verify it, how to recover the managed database to a point in time, and the recovery targets the founder approved (D-16 managed PostgreSQL 17 with PITR on one VPS with Compose; D-27 Standard).

## Recovery targets (D-27 Standard)

| Data                                       | RPO (maximum loss)  | How                                                     |
| ------------------------------------------ | ------------------- | ------------------------------------------------------- |
| PostgreSQL (balances, ledger, orders, …)   | ≤ 5 minutes         | Managed point-in-time recovery (continuous WAL archive) |
| KYC files (`kyc-data` volume)              | ≤ 24 hours          | Daily encrypted archive to the off-site store           |
| Both, as a fallback if PITR is unavailable | ≤ 24 hours          | Daily encrypted dump + KYC archive                      |
| **Whole service**                          | **RTO ≤ 4 hours**   | Procedure below; measured drill timing is recorded      |

The daily dumps are the second line, not the first: the provider's PITR is what meets the 5-minute RPO. Both must be configured (see "Managed PostgreSQL: point-in-time recovery").

## What the `backup` service does

`docker-compose.prod.yml` runs the `backup` service (image target `backup`: Alpine, `postgresql17-client`, `age`, `rclone`, non-root uid 1000, read-only root filesystem, no capabilities, internal network only). It is always on:

- **Schedule:** one backup per day at `BACKUP_TIME_UTC` (default `02:30`), and one at first start when the volume has never held a successful backup. A failed run retries every 15 minutes until it succeeds.
- **Refusal rule:** with `APP_ENV=production` and no valid `BACKUP_AGE_RECIPIENTS`, the service logs `backup.refused`, does nothing and stays **unhealthy**. Outside production it idles healthy with a `backup.disabled` warning, so rehearsals boot without backup configuration. It never writes an unencrypted backup.
- **Health:** the container is healthy while the newest success (or, before the first one, the service start) is younger than `BACKUP_MAX_AGE_SECONDS` (default 93600 s = 26 h, the alert threshold).
- **Heartbeat:** every run upserts `worker_heartbeats` row `DATABASE_BACKUP` (`COMPLETED` or `FAILED`, `last_completed_at`), which the monitoring alert "backup not run in 26 h" reads.
- **Logs:** one JSON object per line (`backup.started`, `backup.dump_started`, `backup.staged`, `backup.uploaded`, `backup.rotated`, `backup.completed`, `backup.failed`, …). No line contains a credential or a database URL.

### One backup set

Each run writes `<id>/` (`id` = UTC `YYYYMMDDTHHMMSSZ`) to the `backup-data` volume and to the remote:

| File                | Content                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `db.dump.age`       | `pg_dump -Fc` of the whole database, streamed through age (no plaintext dump touches a disk)   |
| `kyc.tar.age`       | tar of the KYC file store (mounted read-only), encrypted                                      |
| `manifest.json.age` | encrypted manifest: source, per-table row counts, money-table checksums, KYC file list/sha256 |
| `SHA256SUMS`        | SHA-256 of each encrypted artifact (checked before anything is decrypted)                     |

**Consistency.** A `REPEATABLE READ` transaction exports a snapshot; `pg_dump --snapshot`, the row count of every table in the `public` and `drizzle` schemas and the checksums all read that exact snapshot, so the manifest describes the dump exactly even while the platform is trading. Checksums are `md5` over the rows as text ordered by primary key, for `balance_mutations`, `payout_requests`, `payout_provider_transfers`, `challenge_orders`, `orders`, `ledger_transactions`, `ledger_entries` and `trade_executions` (override with `BACKUP_CHECKSUM_TABLES`).

**KYC files** are written once and never changed, so the archive lists the files first and archives exactly that list; the manifest holds each file's SHA-256.

### Retention (D-27: 7 daily + 4 weekly + 12 monthly)

Applied locally on the volume and on the remote after every successful run. A set is kept if it is the latest of one of the newest 7 UTC days, or of one of the newest 4 weeks (Monday start), or of one of the newest 12 calendar months; a set serving several roles counts once. At most about 23 sets exist at a time. Names that are not backup ids are never deleted. The selection logic is tested (`scripts/ci/backup.test.mjs`).

### Remote store

Any S3-compatible store through `rclone`, configured only by environment: `BACKUP_REMOTE=backup:<bucket>/<path>` plus `RCLONE_CONFIG_BACKUP_TYPE`, `_PROVIDER`, `_ENDPOINT`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`, `_NO_CHECK_BUCKET` (see `.env.example`). Use a **dedicated backup credential** that can write and list but, where the provider allows it, cannot delete outside the retention job, ideally with bucket object-lock/versioning. Unset, sets stay on the local volume only and every run logs `backup.remote_unset` — a single VPS volume is not a backup.

**Authenticity limit.** Sets are encrypted to public age keys and are not signed: whoever holds the remote credential (it lives on the server) can upload a self-consistent forged set, or purge sets. `restore.sh` proves that a set restores to exactly what its own manifest describes, not who made it. Object lock/versioning on the bucket, an upload-only credential and the off-site copy of each daily set are the controls; signing manifests with an offline key is the follow-up (AUDIT_REPORT §6).

Use a dedicated database role for `BACKUP_DATABASE_URL`: `SELECT` on every table (and sequences), `INSERT/UPDATE` on `worker_heartbeats`, nothing else.

## Encryption and key escrow

Backups contain financial records and identity data; they are encrypted with [age](https://age-encryption.org) to **public** recipient keys. The server holds only public keys (`BACKUP_AGE_RECIPIENTS`), so a compromised server cannot read old backups and cannot be tricked into restoring them.

1. Generate the key pair **offline**, on a machine that is not the server: `age-keygen -o prop-venturas-backup.key` (also available as `docker run --rm --entrypoint age-keygen prop-venturas/backup:local`). The file holds the private identity; the printed `age1…` line is the public key.
2. Put the public key in `BACKUP_AGE_RECIPIENTS`. List **two** recipients (primary custodian and second custodian, or current and next key) so no single lost key loses the backups.
3. **Escrow:** two named custodians each keep the identity file in (a) a password manager entry and (b) a sealed paper copy in a different physical location. The identity is never on the VPS, in the repository, in CI or in chat. Record who the custodians are and where the paper copies are in the company's access register (not in this repository).
4. **Test decrypt quarterly:** each quarter a custodian downloads the newest set from the remote and runs the restore procedure below into a disposable database. A key that has not been exercised is not a recovery plan. Record the date and result.
5. **Rotation:** to rotate, add the new public key to `BACKUP_AGE_RECIPIENTS` (both keys), wait for a daily run, keep the old identity until every set encrypted only to it has aged out of retention (12 months), then remove the old recipient. Revoke a leaked identity by rotating immediately and treating every set encrypted to it as exposed.
6. The application's own field-encryption keys (`KYC_DATA_ENCRYPTION_KEY_BASE64`, `PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64`, `ADMIN_TOTP_ENCRYPTION_KEY`, `AUTH_EMAIL_ENCRYPTION_KEY_BASE64`) are **also required** to read restored data: the restored KYC files and encrypted columns are useless without them. Escrow them with the same custodians (secret manager plus sealed copy), versioned with the key ids.

## Restore and verification

`scripts/backup/restore.sh` restores one set into a **disposable, empty** database and proves it:

```bash
# On a machine with age, postgresql-client 17, jq, tar (or: docker run … prop-venturas/backup:local):
rclone copy backup:<bucket>/<path>/<id> ./restore-set          # or take it from the backup volume
scripts/backup/restore.sh \
  --backup-dir ./restore-set \
  --identity /secure/prop-venturas-backup.key \
  --target-url 'postgresql://…/restore_check' \
  --kyc-dir ./restored-kyc            # optional; default is a temp dir that is removed
```

What it does, in order, stopping with a non-zero exit at the first failure:

1. checks the SHA-256 of every encrypted artifact (exit 3);
2. decrypts the manifest (wrong identity → exit 3);
3. **refuses** a target that is the source database (same host:port/database as the manifest or `RESTORE_SOURCE_URL`/`DATABASE_URL`) and a target that is not empty (exit 2). The system identifier is deliberately not compared: a PITR clone legitimately shares the source's identifier;
4. `pg_restore` in one transaction with `--exit-on-error`;
5. recomputes every table's row count and the money-table checksums on the restored database and prints them next to the manifest values — any difference exits 3;
6. extracts the KYC archive and compares the file count and every file's SHA-256 (exit 4).

A successful run ends with `restore.completed` and a per-phase duration log. Anything else is a failed restore: do not cut traffic over.

### Full recovery from a backup set (database lost, RTO ≤ 4 h)

1. Provision a new managed PostgreSQL 17 cluster (or an empty database) and a new VPS volume; do not touch the failed one until recovery is verified.
2. Fetch the newest verified set from the remote (or the previous one if its checks fail).
3. Run `restore.sh` into the new, empty database. Note `restore.completed`'s duration for the record.
4. Restore the KYC files into the new `kyc-data` volume (`--kyc-dir` pointed at a directory you then copy into the volume, owner uid 1000, mode 0700).
5. Set `DATABASE_URL` to the new cluster, restore the application secrets from escrow, `docker compose -f docker-compose.prod.yml up -d`. The `migrate` job must exit 0 (it finds an up-to-date schema).
6. Before opening traffic: check balances against `balance_mutations`, payout and ledger identities, and that no paid payout or provider transfer is replayed. Closing the gap since the last backup (≤ 24 h) is a manual reconciliation against the payment provider and the market-data record.
7. Record measured recovery point, RTO and the checks in the incident record.

## Managed PostgreSQL: point-in-time recovery

PITR meets the 5-minute RPO; it is provider-specific in its console steps but identical in principle. Do this once now (to confirm it is on and to learn the console) and again at least yearly:

1. **Confirm it is enabled:** continuous WAL archiving on, retention window at least 7 days (match the daily set depth), backups encrypted at rest, and the cluster's recovery-time-objective documented by the provider.
2. **To recover:** choose the target timestamp (UTC) just before the damage — for logical damage (a bad migration, a wrong admin action) use the `admin_audit_events` trail to find the time; for loss of the cluster use "latest".
3. **Restore into a NEW cluster** (never over the live one). Providers' "fork" or "restore to point in time" create it.
4. Verify the new cluster the same way as a dump: run `restore.sh`-style checks against it — at minimum row counts and the money checksums of the tables above compared to a manifest from a daily set taken before the incident (counts will legitimately be higher for activity since), plus `SELECT max(…)` of the newest `balance_mutations` and `payout_status_events` against what the provider and your records show.
5. Repoint `DATABASE_URL` (and `BACKUP_DATABASE_URL` if set) to the new cluster; restart the stack so the `migrate` job verifies the schema. Keep the old cluster, untouched, until the new one is verified in production and the incident is closed.
6. A PITR restore recovers the database only. The KYC volume is restored separately from its daily archive (≤ 24 h RPO). Do not replay payouts, provider transfers or email jobs that the restored state shows as already done.

## Operations

| Task                       | How                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| See the last result        | `docker compose -f docker-compose.prod.yml logs backup` (`backup.completed` / `backup.failed`)           |
| Run a backup now           | `docker compose -f docker-compose.prod.yml exec backup /opt/prop-venturas/backup/backup.sh`                     |
| List sets                  | `docker compose -f docker-compose.prod.yml exec backup ls /backups`; `rclone lsf --dirs-only <remote>`    |
| Alert                      | `DATABASE_BACKUP` heartbeat older than 26 h (see monitoring), or the `backup` container unhealthy         |
| Prove restorability        | quarterly decrypt test, and after any change to these scripts, the restore drill (below)                  |

## Restore drill (evidence)

The drill backs up a seeded database with `backup.sh` and restores it into an empty database on a different server with `restore.sh`. The recorded run (row counts for every table, the money checksums, KYC file checks, measured timings) is in `output/phase05-evidence/d01-restore-drill.txt` of the Phase 05 evidence and summarized in `FIX_PROGRESS.md`:

| Drill                                                   | Data                                                                         | Backup           | Restore + verification | Result                                                                                     |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------- | ---------------------- | ------------------------------------------------------------------------------------------ |
| 2026-10-24, seeded `pf_sec`                             | 2,000 users, 4,000 accounts, 400,000 trade executions, 25 KYC files          | 9 s, 42 MB       | 14 s                   | 146 table counts, 7 checksums, 25/25 KYC files match; exit 0                               |
| 2026-10-25, seeded `pf_sec` (8 checksum tables)         | 2,001 users, 4,000 accounts, 400,000 trade executions                        | 9 s, 42 MB       | 11 s                   | 146 table counts and 8 checksums (now incl. `trade_executions`) match; exit 0              |
| 2026-10-25, runbook rehearsal (production compose)      | fresh stack plus 2 KYC files                                                 | `backup.sh` exit 0 | 4 s                  | exit 0; refusals: non-empty target 2, source database 2, wrong identity 3, tampered dump 3, forged manifest 3 |
| 2026-10-25, checksum at scale (disposable database)     | one 4.2M-row table (1.46 GB)                                                 | —                | 16 s for the checksum  | the former whole-table `md5(string_agg)` failed with `out of memory` (1 GB string limit); the chunked checksum is deterministic and detects a one-row change |

Evidence: `output/phase05-evidence/d01-restore-drill.txt`, `d01-redrill.txt`, `runbook-rehearsal.txt` (Phase 05, git-ignored). Repeat the drill quarterly and after any change to `scripts/backup/`.

## Related

[Incident runbooks](incident-runbooks.md), [monitoring](monitoring.md), [backend deployment](backend-deployment.md), [data protection](../09-security/data-protection.md).
