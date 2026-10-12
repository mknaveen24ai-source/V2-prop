# Database and migrations

**Status:** PostgreSQL with Drizzle schemas and checked-in SQL migrations. The local C1 foundation now retains 114 `pgTable` definitions and has 36 SQL migrations, 0000 through 0035. [Local Compose](../../docker-compose.yml) and [CI](../../.github/workflows/ci.yml) independently specify PostgreSQL **17-alpine** and Redis **7-alpine**. No production database version or deployed schema was verified.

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

Financial amounts commonly use `NUMERIC(24,8)` with Drizzle string mode. Percentage fields commonly use `NUMERIC(12,8)`. Plisio crypto quantities use `NUMERIC(38,18)`; provider source USD amounts remain `NUMERIC(24,8)`. Do not convert query amounts to JavaScript numbers for decisions or financial text. Timestamps use timezone-aware types; date-only trading-day fields remain distinct.

Internal UUIDs identify relations. [Display counters](../../packages/database/src/schema/operations/display-id-counters.ts) allocate public numbers atomically; avoid `MAX()+1`. Gaps are acceptable and public numbers are not ownership proof.

[Transaction helpers](../../packages/database/src/) and domain persistence own lock order, uniqueness, optimistic versions and retry scope. A unique key is not a replacement for a transaction spanning balance, execution, ledger and outbox changes.

## Payment schema and transactional authority

[Payments](../../packages/database/src/schema/commerce/payments.ts) bind public/internal payment IDs, unique retry identity and purchase checkout, provider root reference, timestamps, safe metadata, reconciliation claims/counts and review reason. [Provider invoices](../../packages/database/src/schema/commerce/payment-provider-invoices.ts) retain unique provider transaction/family identity; [payment events](../../packages/database/src/schema/commerce/payment-events.ts) deduplicate verified-body fingerprints; [reconciliation attempts](../../packages/database/src/schema/commerce/payment-reconciliation-attempts.ts) retain outcome/error evidence. Migration [0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql) adds Plisio runtime fields/tables and 18-place crypto precision while retaining historical provider/refund records.

Uniqueness/check constraints restrict identity and valid values. Signature, exact USD binding, permitted transitions and multi-record settlement depend on application checks/locks. [Payment security](../09-security/payment-security.md) separates these controls; [fulfillment](../07-commerce/order-fulfillment.md) distinguishes normal shared settlement from multiple manual-recovery transactions.

## Migration history and historical contracts

[Migration 0031](../../packages/database/src/migrations/0031_one_step_business_model.sql) creates a separate current model and retires sale eligibility, preserving old rows. [0032](../../packages/database/src/migrations/0032_one_step_consistency_40.sql) supersedes One-Step v1 for new sales and creates v2 with 40%, copying phase values. These are previous development-policy decisions, superseded by 0034. [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql) adds constrained nullable close provenance without inventing historical reasons.

[Migration 0034](../../packages/database/src/migrations/0034_development_business_rules.sql) updates existing One-Step rule rows to 35%, links all One-Step development challenges to current rules, aligns phase/trading/fulfillment snapshots and target/drawdown configuration, and updates Universal funded split/minimum snapshots. It creates no persistent table, new rule version, historical reader or financial backfill. Balances, executions, payments and ledger entries are not rewritten. Fresh initialization and populated upgrade use the same migration runner.

Generic multi-phase schema, scaling, resets, refunds and old provider identities remain outside this policy task. Never delete a table because a new catalog has one phase.

## Tooling and validation

[Drizzle config](../../packages/database/drizzle.config.ts), [migration CLI](../../packages/database/scripts/migrate.ts), [journal/meta](../../packages/database/src/migrations/meta/) and [database-tooling validation](../../packages/config/src/database-tooling.ts) define execution. `db:check` checks migration metadata; it does not apply production migrations or prove runtime SQL.

Migration generation/application changes source/data and requires its own scope. Integration tests require an isolated test database and explicit destructive-test opt-in. DOCS-001 applied no migration and queried no production database.

Related: [ledger](ledger-model.md), [historical notes](../10-reference/historical-design-notes.md), [testing guide](../03-development/testing-guide.md).

## P0-RISK-002C1 balance evidence and accepted lock protocol

The original isolated PostgreSQL reproducer retains the confirmed settlement/payout `40P01` cycle. The L1 correction acquires existing authority in separate statements: `trading_accounts` → `funded_accounts` → current instance → payout, scaling or breach domain rows. Non-locking relationship discovery must be revalidated under those locks; stale discovery aborts the transaction rather than acquiring a replacement trading row while funded authority is held. Payout replay reads take no early payout lock. The inactivity Worker skips locked candidates and rechecks the current deadline, identity, ownership and statuses before its atomic failure/event transaction.

[Migration 0035](../../packages/database/src/migrations/0035_balance_mutation_journal.sql) adds `balance_mutations`, an immutable account-scoped transition journal with UUID entry/source identities, dedicated BIGINT balance versions, exact NUMERIC(24,8) before/delta/after amounts, provenance and a diagnostic observation timestamp. Uniqueness covers account/version and account/source-type/event-ID; a CHECK requires `before_balance + delta = after_balance`. This records simulated closed-balance transitions separately from the existing cash ledger.

An immediate BEFORE row trigger owns `trading_accounts.balance_version`; a balance change advances it exactly once, while an unchanged balance or status/equity update consumes no mutation version. An AFTER row trigger appends evidence from that transition's exact OLD/NEW images in the same transaction. Each update consumes an account-bound business identity provided on the same PostgreSQL connection immediately before the original UPDATE. Missing, invalid or duplicate sources abort the financial transaction. Direct journal INSERT, UPDATE and DELETE are rejected. The trigger append uses a fixed search path and qualified table names. PUBLIC DML/TRUNCATE privileges are revoked; DDL-capable owners and superusers can disable triggers and must remain outside ordinary application access. Isolated test maintenance still truncates complete factory-created databases.

Every new account INSERT receives an atomic `INITIAL_ACCOUNT` version-zero anchor (zero → actual inserted balance), with the account UUID as source identity. Existing rows receive version zero and immutable `LEGACY_UNANCHORED` provenance without journal entries; later transitions retain that provenance. Starting principal, purpose and purchased rule snapshots are preserved. `trading_balance_history_complete(uuid)` checks anchored transition coverage from creation; it rejects legacy histories and does not prove a midnight balance, commit order or any temporal boundary.

Five production UPDATE sites supply identities: trade close execution, approved Admin adjustment, Universal gross payout debit, challenge breach finalization and competition breach finalization. All six account INSERT sites are covered by the common anchor trigger, including initial/next-phase/reset challenge provisioning, funded activation/provisioning and real/test competition participants. Replay behavior and the accepted L1 authority order remain in their original services. The [combined report](../10-reference/p0-risk-002c1-implementation-report.md) records exact coverage and validation. This local implementation has not been applied to ordinary development or production databases. Daily rollover/recovery and archived P2-006 remain blocked.
