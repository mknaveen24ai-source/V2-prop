---
name: prop-venturas-database
description: Work on Prop Venturas PostgreSQL/Drizzle schemas, migrations, transactional persistence, concurrency or historical account and payment evidence.
---

# prop-venturas-database

Protect durable financial/history integrity during authorized database work. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [04-backend/database.md](../../../docs/04-backend/database.md)
- [04-backend/ledger-model.md](../../../docs/04-backend/ledger-model.md)
- [10-reference/historical-design-notes.md](../../../docs/10-reference/historical-design-notes.md)

Authoritative source entry points:

- [packages/database/src/schema/](../../../packages/database/src/schema/)
- [packages/database/src/migrations/](../../../packages/database/src/migrations/)
- [packages/database/scripts/migrate.ts](../../../packages/database/scripts/migrate.ts)
- [packages/database/src/test-utils/isolated-test-database.ts](../../../packages/database/src/test-utils/isolated-test-database.ts)

## Invariants

- Keep financial NUMERIC as strings and preserve UUID/public-ID separation. Uniqueness does not replace an atomic multi-record transaction.
- Purchased rules, snapshots, executions, provider identities and historical evidence remain immutable. Generic multi-phase/scaling/refund storage can remain historical even when new sales do not select it.

## Working procedure

1. Verify task scope, target SHA/worktree and existing SQL/schema changes. Read schema, migration journal and the owning writer/readers.
2. Design stable replay/lock/version semantics and test a populated upgrade, not only a clean database.
3. Apply/generate migrations only when authorized. Use explicit matching environment/context and an isolated test target for destructive tests.

## Validation

Use pnpm db:check for metadata and focused package/type checks. PostgreSQL tests require APP_ENV=test, isolated *_test database, destructive opt-in, MIGRATION_MODE=apply and matching test context; never infer runtime behavior from metadata alone.

## Prohibited changes and common mistakes

No reset/shared-production test DB, old migration rewriting, history backfill invented from current policy, number conversion, MAX()+1 display IDs or unrelated schema cleanup. No unauthorized publication.

Common mistakes: Dropping legacy tables because One-Step has one phase; confusing Drizzle check with migration application; locking a child before the established account lock.

## Handoff

Report SQL/schema/source list, transaction and historical impact, clean/populated upgrade and concurrency results, skipped dependencies and rollback limits.
