# Database migrations

**Status:** DB-03 (Phase 04). Describes the migration runner in [`packages/database/src/migrations/migrate.ts`](../../packages/database/src/migrations/migrate.ts), its CLI [`cli.ts`](../../packages/database/src/migrations/cli.ts) and the `migrate` service in [`docker-compose.prod.yml`](../../docker-compose.prod.yml). Nothing here has run against a production database.

## Forward-fix policy

- **Migrations only move forward.** There are no down migrations. A bad migration is corrected by a new migration (`pnpm db:generate`, reviewed SQL, tests), never by editing or deleting an applied one.
- **Applied migrations are immutable.** `migrate.test.ts` pins the SHA-256 of every historical SQL file and snapshot. The runner refuses a database whose recorded history differs from the journal (`UNKNOWN_STANDARD_MIGRATION_HISTORY`).
- **Rolling back the schema means restoring the database** to a point in time before the migration (managed PostgreSQL PITR, D-16; backups and restore drills are D-01, Phase 05). Restore also rolls back every write since that point, so it is a last resort. Prefer a forward fix.
- **Old code must survive the new schema.** During a deploy the previous API/Engine/Worker containers keep running against the migrated schema until Compose replaces them. Every migration must therefore be backward-compatible with the release before it. Anything that is not (renames, drops, new `NOT NULL` without default, narrowed types or checks) goes through expand/contract.
- **Money, ledger and audit tables** (balance journal, payouts, payments) keep their trigger-owned invariants. A migration never rewrites ledger rows; corrections are new journal entries.

## Expand / contract

Split an incompatible change across releases, so every release runs against a schema both it and its predecessor understand.

| Step | Release | Schema change                                                                  | Code change                                                                                    |
| ---- | ------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| 1    | N       | **Expand:** add the new structure, nullable or with a default; no constraint yet | Write both old and new; keep reading the old                                                   |
| 2    | N       | **Backfill** in bounded batches (separate migration or job)                     | —                                                                                              |
| 3    | N+1     | Add the constraint (`NOT NULL`, `CHECK`, FK) once the backfill is complete      | Read the new; still write both, so N can run during the deploy                                 |
| 4    | N+2     | —                                                                              | Stop writing the old                                                                           |
| 5    | N+3     | **Contract:** drop the old structure                                            | —                                                                                              |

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
4. It logs `{"event":"DATABASE_MIGRATIONS","result":"applied"}` and exits 0. `api`, `engine` and `worker` depend on `migrate: service_completed_successfully`, so they start (or are replaced) only after a successful run. A failed run leaves the previous containers serving the previous schema.

### Before a production deploy

- Note the PITR restore point (time just before the deploy).
- Read the release's migration SQL for lock-heavy statements (above) and for checks that existing rows may violate. Example: before [migration 0050](../../packages/database/src/migrations/0050_payout_separation_of_duties.sql), run its [pre-rollout query](../07-commerce/payout-processing.md) on databases with payouts in flight.
- Apply it to staging (synthetic data, D-10) first.
- Validate the configuration without applying: `docker compose -f docker-compose.prod.yml run --rm -e MIGRATION_MODE=check migrate`.

Related: [backend deployment](backend-deployment.md), [deployment overview](deployment-overview.md), [incident runbooks](incident-runbooks.md).
