# Database migrations

**Status:** DB-03 (Phase 04). Describes the migration runner in [`packages/database/src/migrations/migrate.ts`](../../packages/database/src/migrations/migrate.ts), its CLI [`cli.ts`](../../packages/database/src/migrations/cli.ts) and the `migrate` service in [`docker-compose.prod.yml`](../../docker-compose.prod.yml). Nothing here has run against a production database. Rolling-model section added 2026-11-09 and re-checked against source after Phase 10 (HEAD `bbac167` plus the uncommitted Phase 10 working tree).

## Forward-fix policy

- **Migrations only move forward.** There are no down migrations. A bad migration is corrected by a new migration (`pnpm db:generate`, reviewed SQL, tests), never by editing or deleting an applied one.
- **Applied migrations are immutable.** `migrate.test.ts` pins the SHA-256 of every historical SQL file and snapshot. The runner refuses a database whose recorded history differs from the journal (`UNKNOWN_STANDARD_MIGRATION_HISTORY`).
- **Rolling back the schema means restoring the database** to a point in time before the migration (managed PostgreSQL PITR, D-16; backups and restore drills are D-01, Phase 05). Restore also rolls back every write since that point, so it is a last resort. Prefer a forward fix.
- **Old code must survive the new schema.** During a deploy the previous API/Engine/Worker containers keep running against the migrated schema until Compose replaces them. Every migration must therefore be backward-compatible with the release before it. Anything that is not (renames, drops, new `NOT NULL` without default, narrowed types or checks) goes through expand/contract.
- **Money, ledger and audit tables** (balance journal, payouts, payments) keep their trigger-owned invariants. A migration never rewrites ledger rows; corrections are new journal entries.

## Expand / contract

Split an incompatible change across releases, so every release runs against a schema both it and its predecessor understand.

| Step | Release | Schema change                                                                    | Code change                                                    |
| ---- | ------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| 1    | N       | **Expand:** add the new structure, nullable or with a default; no constraint yet | Write both old and new; keep reading the old                   |
| 2    | N       | **Backfill** in bounded batches (separate migration or job)                      | —                                                              |
| 3    | N+1     | Add the constraint (`NOT NULL`, `CHECK`, FK) once the backfill is complete       | Read the new; still write both, so N can run during the deploy |
| 4    | N+2     | —                                                                                | Stop writing the old                                           |
| 5    | N+3     | **Contract:** drop the old structure                                             | —                                                              |

### Example: rename `support_tickets.subject` to `title`

Illustration only; no such rename is planned.

```sql
-- Release N, migration A (expand): new column, compatible with release N-1.
ALTER TABLE support_tickets ADD COLUMN title text;

-- Release N, migration B (backfill): bounded batches; re-run until 0 rows.
UPDATE support_tickets SET title = subject
WHERE id IN (SELECT id FROM support_tickets WHERE title IS NULL LIMIT 5000);

-- Release N+1 (constraint): N still writes both columns, so nothing is NULL.
-- On a large table: ADD CONSTRAINT … CHECK (title IS NOT NULL) NOT VALID, then VALIDATE.
ALTER TABLE support_tickets ALTER COLUMN title SET NOT NULL;

-- Release N+3 (contract): no running release reads or writes `subject` any more.
ALTER TABLE support_tickets DROP COLUMN subject;
```

Release N writes `subject` and `title`; N+1 reads `title` and still writes both; N+2 writes only `title`; N+3 drops `subject`. Each step is a normal deploy, and each can be stopped without a restore.

### Lock-heavy statements

The runner applies all pending migrations in **one transaction**, so the deploy is all-or-nothing, but statements hold their locks until the end of the run:

- `CREATE INDEX CONCURRENTLY` cannot run inside a transaction. A new index on a large table is a separate, reviewed operator step (outside the runner) before the release that needs it.
- `ALTER TABLE … ADD COLUMN … DEFAULT <constant>` is metadata-only; volatile defaults and type changes rewrite the table under an `ACCESS EXCLUSIVE` lock.
- Add foreign keys and checks as `NOT VALID`, then `VALIDATE CONSTRAINT` in a later migration.

## How the `migrate` service runs on deploy

1. `docker compose -f docker-compose.prod.yml up -d` starts `migrate` (image target `migrate`, `node dist/migrations/cli.js`) with only `APP_ENV`, `DATABASE_URL`, `MIGRATION_MODE=apply` and `MIGRATION_DEPLOYMENT_CONTEXT=${APP_ENV}`. The CLI refuses to run when the deployment context differs from `APP_ENV`.
2. The runner opens one transaction and takes the migration advisory lock (`pg_try_advisory_xact_lock(1790001047)`). If another runner holds it (a second deploy, an operator's manual run), it retries every 0.5 s for up to **120 s** (`MIGRATION_LOCK_TIMEOUT_SECONDS`), then exits non-zero with `MIGRATION_LOCK_UNAVAILABLE` before touching the schema. It never runs without the lock. Test: [`migration-lock.integration.test.ts`](../../packages/database/src/migration-lock.integration.test.ts).
3. Holding the lock, it verifies the recorded history against the journal and applies the pending migrations through Drizzle in the same transaction. Any error rolls back the whole run.
4. It logs `{"event":"DATABASE_MIGRATIONS","result":"applied"}` and, for this release, then runs the rolling bootstrap job (`ROLLING_BOOTSTRAP` on an empty database, `ROLLING_CUTOVER_REQUIRED` on a database with data) before exiting 0. `api`, `engine` and `worker` depend on `migrate: service_completed_successfully`, so they start (or are replaced) only after a successful run. A failed run leaves the previous containers serving the previous schema.

## PV-ROLLING-MODEL-002 migrations (0059 to 0068)

The program adds ten forward-only migrations, 0059 to 0068; 0068 `retire_legacy_billing_write_paths` is the Phase 10 seal and was uncommitted when this page was checked (journal and SQL files both count 69 migrations). A fresh database applies 0000 to the tail in one transaction under the advisory lock. File-by-file contents are in [database](../04-backend/database.md#rolling-model-schema-migrations-0059-to-0068). What matters operationally:

- **Applying is not going live.** 0066 seeds `lifecycle_authority_state` as `PREPARING` generation 0 and every barrier it adds is a no-op until an account has an `ADOPTED` row. A database at `PREPARING` or `FROZEN` is not served by the new release: the API refuses to boot, the Worker and Engine exit, and readiness answers 503. Reaching `LIVE` depends on the data. On a **fresh, empty** database the `migrate` job itself activates the rolling authority right after a successful `apply` (it logs `ROLLING_BOOTSTRAP` with `result` `ACTIVATED`; `check` mode never activates). On a database **with data** the job still exits 0 but logs one `ROLLING_CUTOVER_REQUIRED` line and leaves the state as it is; the services then refuse to start until the reviewed guarded cutover (`pnpm --filter @propfirm/database db:rolling-adoption ...`; on `staging` and `production` every command except `bootstrap-empty` also needs `--confirm-environment <APP_ENV>`, otherwise `ADOPTION_ENVIRONMENT_REFUSED`). A failure of the bootstrap step itself exits non-zero (`ROLLING_BOOTSTRAP_FAILED`). See the [release runbook](rolling-model-release-runbook.md).
- **Old code does not survive the new schema after cutover.** The generic rule above (previous containers keep serving during a deploy) does not hold for this release: the new schema's owner-generation barriers and the 0068 seal refuse writes the old release makes (`LEGACY_BILLING_WRITE_RETIRED`). The supported recovery after `LIVE` is a forward fix, or a database restore to a noted point as a last resort.
- **Lock-heavy statements.** 0066, 0067 and 0068 take SHARE ROW EXCLUSIVE (and for 0067 briefly ACCESS EXCLUSIVE) locks while creating triggers or altering `payments`, `payment_provider_invoices`, `billing_obligations`, `billing_periods`, `weekly_subscriptions`, `risk_breaches`, `coupons`, `funded_accounts` and `weekly_affiliate_commissions`. The file comments advise a session `lock_timeout` (for example 5 s) and a retry on a populated database. The `migrate` job sets no `lock_timeout` of its own and this repository configures none, so arrange a short session `lock_timeout` for the migration connection before applying 0068 on a populated database (how to set it is a deployment decision, founder input needed) and rerun the job if it stops on a lock timeout; the run is one transaction, so a timeout changes nothing. The runner itself waits up to 120 s for the advisory lock only.
- **Seal, not drop.** 0068 refuses new legacy-shaped rows; no table, column or constraint is dropped, so history stays readable (see Expand/contract above: a later contract step would be its own reviewed migration and is not scheduled).
- **Frozen files.** 0000 to 0066 are byte-pinned by `migrate.test.ts`; do not edit them. Tests that need legacy-shaped rows use the 0068 fixture seam, available only in isolated test databases.
- **Mode values.** `MIGRATION_MODE` is `check` or `apply` (`packages/config/src/database-tooling.ts`); the production `migrate` service sets `apply`. Use `check` to validate configuration without applying.

### Before a production deploy

- Note the PITR restore point (time just before the deploy).
- Read the release's migration SQL for lock-heavy statements (above) and for checks that existing rows may violate. Example: before [migration 0050](../../packages/database/src/migrations/0050_payout_separation_of_duties.sql), run its [pre-rollout query](../07-commerce/payout-processing.md) on databases with payouts in flight.
- Apply it to staging (synthetic data, D-10) first.
- Validate the configuration without applying: `docker compose -f docker-compose.prod.yml run --rm -e MIGRATION_MODE=check migrate`.

Related: [backend deployment](backend-deployment.md), [deployment overview](deployment-overview.md), [incident runbooks](incident-runbooks.md).
