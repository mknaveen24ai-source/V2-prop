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
- **Logs:** one JSON object per line (`backup.started`, `backup.dump_started`, `backup.staged`, `backup.rotated` (staging volume only), `backup.uploaded`, `backup.remote_retention_off`, `backup.completed`, `backup.failed`, …). No line contains a credential or a database URL.

### One backup set

Each run writes `<id>/` (`id` = UTC `YYYYMMDDTHHMMSSZ`) to the `backup-data` volume and to the remote:

| File                | Content                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `db.dump.age`       | `pg_dump -Fc` of the whole database, streamed through age (no plaintext dump touches a disk)   |
| `kyc.tar.age`       | tar of the KYC file store (mounted read-only), encrypted                                      |
| `manifest.json.age` | encrypted manifest: source, per-table row counts, money-table checksums, KYC file list/sha256 |
| `SET_ID`            | the set id on one line; must equal the directory name and the manifest's `id`                 |
| `SHA256SUMS`        | SHA-256 of each encrypted artifact and of `SET_ID` (checked before anything is decrypted)     |
| `SHA256SUMS.sig`    | detached signature of `SHA256SUMS`, added later **off the server** by a key holder (D-02)     |

**Consistency.** A `REPEATABLE READ` transaction exports a snapshot; `pg_dump --snapshot`, the row count of every table in the `public` and `drizzle` schemas and the checksums all read that exact snapshot, so the manifest describes the dump exactly even while the platform is trading. Checksums are `md5` over the rows as text ordered by primary key, for `balance_mutations`, `payout_requests`, `payout_provider_transfers`, `challenge_orders`, `orders`, `ledger_transactions`, `ledger_entries` and `trade_executions` (override with `BACKUP_CHECKSUM_TABLES`).

**KYC files** are written once and never changed, so the archive lists the files first and archives exactly that list; the manifest holds each file's SHA-256.

### Retention (D-27: 7 daily + 4 weekly + 12 monthly)

A set is kept if it is the latest of one of the newest 7 UTC days, or of one of the newest 4 weeks (Monday start), or of one of the newest 12 calendar months; a set serving several roles counts once. On the staging volume at most about 23 sets exist at a time; offsite about 45 or more, because nothing is removed before its 35-day lock ends (D-85). Names that are not backup ids are never deleted. The selection logic is tested (`scripts/ci/backup.test.mjs`).

- **On the staging volume:** the server applies the rule after every successful run.
- **Offsite (D-85):** the server never deletes offsite sets. Every offsite set is locked for 35 days, and the server's key cannot delete. A key holder prunes offsite sets from their laptop with `scripts/backup/prune-remote.sh`, by the same rule, after the lock has ended (see Pruning offsite sets). Every run logs `backup.remote_retention_off` to say so. Between two pruning runs the bucket holds more sets than the rule keeps; that is expected.

### Remote store

Any S3-compatible store through `rclone`, configured only by environment: `BACKUP_REMOTE=backup:<bucket>/<path>` plus `RCLONE_CONFIG_BACKUP_TYPE`, `_PROVIDER`, `_ENDPOINT`, `_REGION`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY`, `_NO_CHECK_BUCKET` (see `.env.example`). The store is Backblaze B2 (D-83). The server's key can upload, list and read, and cannot delete (see the credentials below). Unset, sets stay on the local volume only and every run logs `backup.remote_unset` — a single VPS volume is not a backup.

**Bucket setup (D-85, D-87).** One private B2 bucket for the sets:

1. **Object Lock on**, with a **default retention of 35 days** in **Compliance mode** (D-87). Every file version uploaded to the bucket, `SHA256SUMS.sig` included, is then locked for 35 days from its own upload, and B2 refuses to delete a locked version. In Compliance mode nobody can shorten or remove a lock before it ends: no application key, and not the Backblaze account owner's own login. Accepted cost (D-87): a set uploaded by mistake also stays, and is paid for, for 35 days.
2. **No lifecycle rule** (D-87). Do not add `daysFromHidingToDeleting` or `daysFromUploadingToHiding`. B2 then keeps every file version, and a hidden or overwritten file stays recoverable until a key holder deletes it for good. Reason: with a rule that deletes hidden files, a stolen server key could hide every file and so destroy every set older than the lock. The cost is that hidden versions pile up; that is small, and the laptop's prune removes the versions of the sets it deletes.
3. Uploading a file under an existing name creates a new current version and keeps the old one. So a forged `SHA256SUMS` uploaded over the real one is caught only by the D-02 signature: a restore reads the current versions and `restore.sh` verifies them, and the prune script treats such a set as unverified (see Pruning offsite sets).
4. **A throwaway drill bucket** (row DR-DRILL) uses the same settings but a **1-day** default retention. In Compliance mode a test upload cannot be removed before its lock ends, so a 35-day drill bucket would keep every test file for 35 days.

**Three B2 application keys**, each limited to this bucket:

| Key | Who holds it | Capabilities | Must NOT have |
| --- | --- | --- | --- |
| Server | the `backup` service (`RCLONE_CONFIG_BACKUP_*`) | `listFiles`, `readFiles`, `writeFiles` | `deleteFiles`, `bypassGovernance`, `writeFileRetentions`, `writeBucketRetentions`, `writeBuckets` |
| Restore operator | whoever downloads a set to restore or check it | `listFiles`, `readFiles` | everything else |
| Laptop (key holder) | the founder's laptop: signs sets, uploads `SHA256SUMS.sig`, prunes | `listFiles`, `readFiles`, `writeFiles`, `deleteFiles` | `bypassGovernance`, `writeFileRetentions`, `writeBucketRetentions`, `writeBuckets` |

The server key has no delete capability. It can still hide files (`writeFiles` allows a hide), and it can upload files under any name. A hide destroys nothing: the bucket has no lifecycle rule, so every hidden version stays and can be restored. A planted folder, or an overwritten `SET_ID`, `SHA256SUMS` or signature, never verifies, so the laptop's prune never trusts it (see below). An overwritten artifact is caught at restore by its hash, and its genuine older version stays in the bucket. `bypassGovernance` has no effect in Compliance mode; it stays on the "must not have" list so that no key could shorten a lock if the bucket mode were ever set wrong.

**Pruning offsite sets (key holder, laptop, D-85).** Once a month, with the laptop key in the rclone configuration. The remote must be set up on the laptop with `rclone config` as rclone's **native `b2` backend** (type `b2`, D-87): on that backend a purge deletes every version of a file, so a deleted set is really gone. The script reads the type with `rclone listremotes --long` and refuses (exit 64) any other type, for example `s3` through B2's S3 endpoint, where a purge would only hide the files, which the bucket keeps.

```bash
scripts/backup/prune-remote.sh --remote b2prune:<bucket>/<path>            # dry run: deletes nothing
scripts/backup/prune-remote.sh --remote b2prune:<bucket>/<path> --delete   # after checking the list
```

- **Only verified sets count.** For every listed set the script downloads `SET_ID`, `SHA256SUMS` and `SHA256SUMS.sig` (nothing larger), checks the signature against `allowed_signers` (the D-02 check that `restore.sh` uses; `--allowed-signers <file>` replaces it as for a restore), and checks that `SET_ID` equals the folder name and matches its line in the signed `SHA256SUMS`. An unverified set is never deleted and never counts as the kept set of a day, week or month, so a planted folder (stolen server key) or a partial upload cannot push a real set out of the rule. Each unverified set is logged (`prune.unverified`). One younger than `BACKUP_LOCK_DAYS` is `status=not_yet_signed` and ignored (the newest set is usually in this state). One older than that stops the run (`prune.unverified_sets`, exit 5, the ids named): either the server key was misused or a set was never signed, and a human must look before any prune. While the committed `allowed_signers` holds no key, every prune stops this way.
- The dry run lists every set it would delete (`prune.would_delete`) and the rule-selected sets it keeps because they are too young (`prune.kept reason=locked`). Read the list, then run the same command with `--delete`. When the run stops for an unverified old set, it still prints the plan and the unverified list first.
- It applies the 7 / 4 / 12 rule (`BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY`, as on the server) to the verified sets. A value below 7 / 4 / 12 is refused (exit 64); a larger one keeps more sets. It never deletes a set whose id is younger than `BACKUP_LOCK_DAYS` plus one day (default 35 + 1; a lock below 35 is refused): the lock starts when a file is uploaded, which is after the id time, so the extra day keeps a delete from meeting a lock that has not quite ended. It never deletes the newest verified set. Ages come from the set id against the laptop's UTC clock.
- It refuses, and deletes nothing (exit 5), when the remote looks wrong: `rclone` fails to list, the listing is empty, an entry is not a set id, a set is listed twice, an id is more than one hour in the future, fewer sets than `--min-sets` (default 7, lowest allowed 7) are listed, an unverified set is older than the lock, no set is verified, the newest verified set is more than 3 days older than the laptop's clock (backups or signing have stopped, or the laptop clock is ahead), or the listing changed between the plan and the delete. A missing remote, a remote that is not `name:bucket/path` or not of type `b2`, `rclone` not installed or an invalid setting exits 64. If the plan itself cannot be built, it stops with `prune.plan_failed` and exit 1.
- It logs every deleted id (`prune.deleted`) and ends with `prune.completed` and the counts. The first delete that fails (for example a version that is still locked) stops the run with `prune.delete_failed`, the set id and exit 1; no success line is written.
- **What a delete is:** `rclone purge <remote>/<id>`. On rclone's native `b2` backend it deletes every version of every file of the set, so the set is really gone, and B2 refuses a version that is still locked. That refusal is what stops the run. A hide (`rclone delete` without `--b2-hard-delete`) would succeed even on locked files and remove nothing, so the script does not use it.
- **A signature uploaded later is locked later:** `SHA256SUMS.sig` stays locked for 35 days from its own upload. If a set was signed more than a day after it was made, the purge of that set stops with `prune.delete_failed` (its other files may already be gone). Run the prune again after the signature's lock ends, or set `BACKUP_LOCK_DAYS` to 35 plus the usual signing delay.

**Not proven yet:** these behaviours are tested only against a stub `rclone` (`scripts/ci/backup.test.mjs`). How a real Compliance-locked B2 bucket answers a purge and a hide, what a real `rclone purge` on the native `b2` backend removes, and the exact output of `rclone listremotes --long` are proven only at row DR-DRILL of the production-readiness plan, on a throwaway locked bucket with a 1-day retention.

Use a dedicated database role for `BACKUP_DATABASE_URL`: `SELECT` on every table (and sequences), `INSERT/UPDATE` on `worker_heartbeats`, nothing else.

## Signing (D-02)

Whoever holds the server's remote credential could otherwise upload a self-consistent forged set (swap an artifact, recompute `SHA256SUMS`). So every set is signed **off the server**, and `restore.sh` refuses a set that no trusted key signed. The server holds no signing key: the sets it writes stay unsigned until a key holder signs them, and that is expected.

- **Key holders (D-83):** the founder and one trusted person. Each signing key is an SSH key (Ed25519) held in a password manager that acts as an SSH agent, protected by two-factor login. It never exists on the server, in the repository, in CI or in chat.
- **Tool:** `ssh-keygen -Y sign` / `-Y verify` with namespace `prop-venturas-backup`. The signature covers `SHA256SUMS`, which covers every artifact and `SET_ID`.
- **Trust:** [`scripts/backup/allowed_signers`](../../scripts/backup/allowed_signers) lists the **public** keys, one line per key holder: `<principal> namespaces="prop-venturas-backup" ssh-ed25519 AAAA…`. It is committed **without any key**. Until the founder adds the two public keys, every restore refuses with exit 5 (`restore.no_trusted_signers`). The restore run on the server (`dc run … backup restore.sh`) reads the copy baked into the backup image (`/opt/prop-venturas/backup/allowed_signers`), so a new or rotated key takes effect there only after the image is rebuilt, or with `--allowed-signers` (see Rotation).
- **Daily signing** (the founder's laptop, once a day, the newest set):

  ```bash
  rclone copy backup:<bucket>/<path>/<id> ~/prop-venturas-sets/<id>   # the directory name must be the id
  scripts/backup/sign-set.sh --backup-dir ~/prop-venturas-sets/<id> --key ~/.ssh/prop-venturas-backup-signing.pub
  rclone copy ~/prop-venturas-sets/<id>/SHA256SUMS.sig backup:<bucket>/<path>/<id>/   # the laptop key (see Remote store)
  ```

  With the key in the agent, `--key` is the **public** key file. Before signing, `sign-set.sh` refuses (exit 5) a set that is already signed, a set directory that is a symlink or cannot be listed, a malformed `SHA256SUMS`, files that differ from the list, a `SET_ID` that differs from the directory name, an id more than one hour ahead of the signer's UTC clock (`sign.id_in_future`: signing such an id would block every real set), and an id that is not newer than the newest id in its signing log (default `~/.local/state/prop-venturas/backup-signing.log`). This stops a replayed or back-dated set. A hash mismatch exits 3. It signs the copy of `SHA256SUMS` it checked, writes `SHA256SUMS.sig` without overwriting anything, and is all or nothing: if the log line cannot be written, the new signature is removed again (`sign.failed`, exit 1), so the set can be signed once the log is fixed. It needs bash 4.4 or newer, coreutils, jq and OpenSSH 8.9 or newer.

  Only one signing run per log runs at a time (`sign.busy`, exit 5). The lock is `flock` on `<log>.lock` where `flock` is installed (Linux). Stock macOS has no `flock`, so there the lock is an atomic `mkdir` of `<log>.lock.d`, removed when the run ends. A run that is killed (power loss, `kill -9`) can leave `<log>.lock.d` behind; remove it by hand only when no signing run is active.

- **Signing log, one per key holder:** each key holder keeps their own signing log on their own machine, so the "newer than the newest signed id" block works per holder, not across both. Because of that block, a day that was skipped cannot be signed later with the same log once a newer set is signed. That is acceptable: the newer set is the one to restore. Signing an older set with a fresh `--log` file is allowed only when that exact set is needed (for example a restore to a point before a bad change). It is a deliberate act: the key holder first checks the set id and its `SHA256SUMS` against the remote copy, records who signed which id with which fresh log and why (date, id, reason) in the incident record, and keeps that log file. Never start a fresh log to get past `sign.not_newer` on a set you have not checked.

- **What it proves, and what it does not:** a restore accepts only a set whose list a trusted key signed, with exactly the listed files, matching hashes and one id (directory = `SET_ID` = manifest). The server's credential cannot delete sets, but it can hold back the newest one or hide files. The 35-day B2 object lock (D-83, D-85) keeps every set for at least 35 days whatever a credential does.
- **Window:** a set is unsigned until the signer runs. In an emergency, a key holder signs the needed set first, on their own machine. Never bypass the check.
- **Rotation:** add the new public key line, rebuild and redeploy the backup image (the server-side restore reads `allowed_signers` from the image), sign with the new key, then remove the old line. To restore an old set signed only by a removed key, pass an `--allowed-signers` file that still lists it. A dated `valid-before="YYYYMMDD"` on a line also retires a key.
- **`--allowed-signers <file>`** replaces the committed file for one run. It has exactly three uses: a drill with throwaway keys, restoring an old set signed only by a retired key (the file holds that retired public key, taken from the repository history), and a new key holder's key before the rebuilt image is deployed. On the server, mount the file read-only into the container and pass its path. Never use it to trust a key that is not one of the D-83 key holders' keys.
- **Retention:** pruning (on the staging volume, and offsite with `prune-remote.sh`) deletes whole set directories, signatures included.
- **Still needed before production (D-83, D-85):** the two public keys in `allowed_signers` (update the test that asserts the file is empty in the same change), and the laptop B2 key (see Remote store) that uploads `SHA256SUMS.sig` and prunes.

## Encryption and key escrow

Backups contain financial records and identity data; they are encrypted with [age](https://age-encryption.org) to **public** recipient keys. The server holds only public keys (`BACKUP_AGE_RECIPIENTS`), so a compromised server cannot read old backups and cannot be tricked into restoring them.

1. Generate the key pair **offline**, on a machine that is not the server: `age-keygen -o prop-venturas-backup.key` (also available as `docker run --rm --entrypoint age-keygen prop-venturas/backup:local`). The file holds the private identity; the printed `age1…` line is the public key.
2. Put the public key in `BACKUP_AGE_RECIPIENTS`. List **two** recipients (primary custodian and second custodian, or current and next key) so no single lost key loses the backups.
3. **Escrow:** two named custodians each keep the identity file in (a) a password manager entry and (b) a sealed paper copy in a different physical location. The identity is never on the VPS, in the repository, in CI or in chat. Record who the custodians are and where the paper copies are in the company's access register (not in this repository).
4. **Test decrypt quarterly:** each quarter a custodian downloads the newest set from the remote and runs the restore procedure below into a disposable database. A key that has not been exercised is not a recovery plan. Record the date and result.
5. **Rotation:** to rotate, add the new public key to `BACKUP_AGE_RECIPIENTS` (both keys), wait for a daily run, keep the old identity until every set encrypted only to it has aged out of retention (12 months), then remove the old recipient. Revoke a leaked identity by rotating immediately and treating every set encrypted to it as exposed.
6. The application's own field-encryption keys (`KYC_DATA_ENCRYPTION_KEY_BASE64`, `PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64`, `ADMIN_TOTP_ENCRYPTION_KEY`, `AUTH_EMAIL_ENCRYPTION_KEY_BASE64`) are **also required** to read restored data: the restored KYC files and encrypted columns are useless without them. Escrow them with the same custodians (secret manager plus sealed copy), versioned with the key ids.
7. **KYC keyring retention (DB-02).** The KYC keyring encrypts the KYC submission fields and, since migration `0069`, the trader first and last names (`trader_profiles.first_name_encrypted` / `last_name_encrypted`, stored as `v1:<key id>:…`). A restored database is readable only with every KYC key id present in that backup. Backup sets are kept up to 12 months, so after a KYC key rotation keep the old key in `KYC_DATA_PREVIOUS_KEYS` **and** in escrow for at least 12 months after the rotation (longer while any row still carries its key id). The trader name search hashes use `IDENTITY_LINKAGE_HMAC_KEY_BASE64`; escrow it too. After rotating that key, run `node dist/scripts/backfill-profile-names.js --rehash` in the API container, or Admin name search misses traders (no data is lost).
8. **Start-up key check (DB-02).** The API refuses to start (`DATA_KEY_SELF_TEST_FAILED`) when the configured KYC key cannot decrypt a stored value that carries the current key id. After a restore, a refusal means the restored secrets do not match the restored data: fix the keys from escrow, never the data.

## Restore and verification

`scripts/backup/restore.sh` restores one set into a **disposable, empty** database and proves it:

```bash
# On a machine with age, postgresql-client 17, jq, tar, ssh-keygen (or: docker run … prop-venturas/backup:local):
rclone copy backup:<bucket>/<path>/<id> ./sets/<id>   # a SIGNED set, in a directory named after its id
scripts/backup/restore.sh --backup-dir ./sets/<id> --verify-only   # optional: step 0 only, no decrypt, no database
scripts/backup/restore.sh \
  --backup-dir ./sets/<id> \
  --identity /secure/prop-venturas-backup.key \
  --target-url 'postgresql://…/restore_check' \
  --kyc-dir ./restored-kyc            # optional; default is a temp dir that is removed
```

The copy on the server's `backup-data` volume is unsigned, so `restore.sh` refuses it. Restore from the signed remote copy. The set directory must be the real directory, not a symlink to it (exit 5). `--allowed-signers <file>` replaces the committed `allowed_signers` for one run: for a drill, a set signed only by a retired key, or a new key before the image is rebuilt (see Signing › `--allowed-signers`).

What it does, in order, stopping with a non-zero exit at the first failure:

0. **before any decrypt or database access** (D-02): verifies `SHA256SUMS.sig` with a trusted key from `allowed_signers`, checks that `SHA256SUMS` is a strict list, that the directory holds exactly the listed files plus `SHA256SUMS` and its signature, the SHA-256 of every file (mismatch → exit 3), and that `SET_ID` equals the directory name. Unsigned set, no trusted signer, untrusted or invalid signature, malformed list, extra or missing file, or id mismatch → **exit 5**. `--verify-only` stops here (exit 0, `restore.set_verified`);
1. decrypts the manifest (wrong identity → exit 3); its `id` must equal `SET_ID` (exit 5);
2. **refuses** a target that is the source database (same host:port/database as the manifest or `RESTORE_SOURCE_URL`/`DATABASE_URL`) and a target that is not empty (exit 2). The system identifier is deliberately not compared: a PITR clone legitimately shares the source's identifier;
3. `pg_restore` in one transaction with `--exit-on-error`;
4. recomputes every table's row count and the money-table checksums on the restored database and prints them next to the manifest values — any difference exits 3;
5. extracts the KYC archive and compares the file count and every file's SHA-256 (exit 4).

A successful run ends with `restore.completed` and a per-phase duration log. Anything else is a failed restore: do not cut traffic over.

### Full recovery from a backup set (database lost, RTO ≤ 4 h)

1. Provision a new managed PostgreSQL 17 cluster (or an empty database) and a new VPS volume; do not touch the failed one until recovery is verified.
2. Fetch the newest **signed** set from the remote into a directory named after its id (or the previous one if its checks fail). If the newest set is not signed yet, a key holder signs it first.
3. Run `restore.sh` into the new, empty database. Note `restore.completed`'s duration for the record.
4. Restore the KYC files into the new `kyc-data` volume (`--kyc-dir` pointed at a directory you then copy into the volume, owner uid 1000, mode 0700).
5. Set `DATABASE_URL` to the new cluster, restore the application secrets from escrow, `docker compose -f docker-compose.prod.yml up -d`. The `migrate` job must exit 0 (it finds an up-to-date schema).
6. Before opening traffic: check balances against `balance_mutations`, payout and ledger identities, and that no paid payout or provider transfer is replayed. Closing the gap since the last backup (≤ 24 h) is a manual reconciliation against the payment provider and the market-data record. Also prove the restored keys read the restored personal data (DB-02): the API must start (its start-up key check passed), then open one KYC case in the Admin KYC detail and one trader in the Admin users list, and confirm the decrypted names show (a trader with an unreadable name shows no profile). Do the same in every restore drill and quarterly decrypt test.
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
| Sign the daily set         | off the server, once a day: `scripts/backup/sign-set.sh` (see Signing)                                    |
| Check a set without restoring | `scripts/backup/restore.sh --backup-dir ./sets/<id> --verify-only`                                     |
| Prune offsite sets         | off the server, once a month: `scripts/backup/prune-remote.sh` (dry run), then `--delete` (see Remote store) |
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

These records predate D-02. Since D-02 the rehearsal also signs the set off the server with a throwaway drill key. It proves exit 5 for the server's unsigned set, for the committed `allowed_signers` while it holds no key, and for a forged, re-hashed set. It proves exit 3 for a forged manifest signed by a compromised signer, after restoring. No run of that version is recorded yet. The signing refusals themselves are tested in `scripts/ci/backup.test.mjs`.

## Related

[Incident runbooks](incident-runbooks.md), [monitoring](monitoring.md), [backend deployment](backend-deployment.md), [data protection](../09-security/data-protection.md).
