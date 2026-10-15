# Ledger and financial evidence

**Status:** ledger schema and monetary workflow writers exist. Source presence does not establish a fully reconciled production accounting system.

## Model

[Ledger transactions](../../packages/database/src/schema/ledger/ledger-transactions.ts) have a unique idempotency key, source type/ID, transaction type, status, occurrence/post timestamps and metadata. Statuses are PENDING, POSTED, REVERSED and FAILED.

[Ledger entries](../../packages/database/src/schema/ledger/ledger-entries.ts) reference a transaction and carry ledger scope, account/user attribution, entry type, DEBIT/CREDIT direction, nonnegative NUMERIC amount, currency and metadata. Balance adjustments have separate audit provenance.

Migration 0040 enforces deferred per-currency debit/credit equality for newly posted `PAYOUT_DEBIT` and `ADMIN_FORCE_BALANCE_ADJUSTMENT` transactions, with at least two finite positive entries. Posted capital headers and entries are immutable; corrections append evidence. Existing histories remain unchanged. Other ledger types still rely on their owning monetary writer and reconciliation tests; this is not universal cross-entry enforcement.

## Money and simulation

Simulated trading balance/P&L is distinct from paid challenge sales, payout obligations, affiliate commissions and provider cash movement. A CONFIRMED challenge payment is sales evidence; gross sales without attributed provider costs are not cash profit.

Opening/closing execution evidence records raw/effective prices, commission, required margin, realized P&L, timestamps and provider references. The current close path computes net as gross realized P&L minus closing commission and proportionally allocated opening commission; current execution swap values are zero. Do not claim accrual of overnight swap fees from schema fields alone.

## Transaction and replay rules

Persist the specific workflow's monetary effect with its immutable source, account state, relevant ledger/event and outbox evidence in one transaction. Stable retry keys must replay the existing effect; different commands with the same key must conflict. Preserve historical executions and paid/provider identities.

Payout PAID settlement and authorized balance adjustments need monetary proofs and audit reasons. Editing a browser balance or appending a made-up ledger entry cannot repair an unreconciled account.

## Sources and validation

Read [opening persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts), [closing persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts), [universal payout persistence](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts), [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/), and [ledger schema](../../packages/database/src/schema/ledger/).

Use transactional replay/concurrency/financial-invariance integration tests and compare durable account/execution/ledger evidence. None were executed for DOCS-001. Related: [payments](../07-commerce/payment-processing.md), [payouts](../07-commerce/payout-processing.md), [database](database.md).
