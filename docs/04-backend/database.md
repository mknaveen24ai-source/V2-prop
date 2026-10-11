# Database and migrations

**Status:** PostgreSQL with Drizzle schemas and checked-in SQL migrations. At the inspected base there are 113 `pgTable` definitions and migrations 0000 through 0033. Those are source counts, not a query of a deployed database.

## Schema map

[Schema exports](../../packages/database/src/schema/) group identity, commerce, challenges, trading, risk, compliance, funded, payouts, ledger, competitions, support and operations. Key durable relations include:

- Purchased model/rule/phase definitions, products, order-item snapshots, challenges, phases and attempts.
- Trading accounts, orders, positions, immutable executions and account events.
- Daily risk states, drawdown states, settled-profit/day aggregates, news evidence and breaches.
- Payments/provider invoices/events/reconciliation and inventory reservation/window records.
- KYC case/submission/document/review/access-token records.
- Funded accounts/instances, universal payout requests/status events and historical scaling/reset records.
- Ledger transactions/entries, audit/governance state, idempotency and transactional outbox records.

## Precision, identity and concurrency

Financial amounts commonly use `NUMERIC(24,8)` with Drizzle string mode. Percentage fields commonly use `NUMERIC(12,8)`. Do not convert query amounts to JavaScript numbers for decisions or financial text. Timestamps use timezone-aware types; date-only trading-day fields remain distinct.

Internal UUIDs identify relations. [Display counters](../../packages/database/src/schema/operations/display-id-counters.ts) allocate public numbers atomically; avoid `MAX()+1`. Gaps are acceptable and public numbers are not ownership proof.

[Transaction helpers](../../packages/database/src/) and domain persistence own lock order, uniqueness, optimistic versions and retry scope. A unique key is not a replacement for a transaction spanning balance, execution, ledger and outbox changes.

## Migration history and historical contracts

[Migration 0031](../../packages/database/src/migrations/0031_one_step_business_model.sql) creates a separate current model and retires sale eligibility, preserving old rows. [0032](../../packages/database/src/migrations/0032_one_step_consistency_40.sql) supersedes One-Step v1 for new sales and creates v2 with 40%, copying phase values. Purchased v1 remains 50%. [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql) adds constrained nullable close provenance without inventing historical reasons.

Generic multi-phase schema, scaling, resets, refunds and old provider identities may remain for compatibility even when new-sale flows no longer select them. Never delete a table because a new catalog has one phase.

## Tooling and validation

[Drizzle config](../../packages/database/drizzle.config.ts), [migration CLI](../../packages/database/scripts/migrate.ts), [journal/meta](../../packages/database/src/migrations/meta/) and [database-tooling validation](../../packages/config/src/database-tooling.ts) define execution. `db:check` checks migration metadata; it does not apply production migrations or prove runtime SQL.

Migration generation/application changes source/data and requires its own scope. Integration tests require an isolated test database and explicit destructive-test opt-in. DOCS-001 applied no migration and queried no production database.

Related: [ledger](ledger-model.md), [historical notes](../10-reference/historical-design-notes.md), [testing guide](../03-development/testing-guide.md).
