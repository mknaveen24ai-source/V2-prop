# Payout requests and settlement

**Status:** universal funded and competition-prize payout requests, Admin transitions and PAID recording exist. A deployed outgoing transfer adapter or automatic crypto sending is not established. Incoming Plisio invoices are a separate boundary.

## Universal eligibility

[Payout policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts) uses settled balance above original funded starting balance, not floating profit or an evaluation target. It requires ACTIVE universal funding, approved KYC, no open positions/working orders, no active payout, password re-entry, at least $50 gross and an amount within eligible profit.

For funded activation `A` and PAID payout count `n`, next eligible time is `A + (n + 1) × 7 days`. Tier is determined by that count: 70%, 80%, 90%, then 100% trader share. Neither rule is a calendar-wide weekly payday or seven days after the last actual transfer date.

Destination asset/network/wallet confirmation is validated and captured immutably. Private destination data is encrypted by the persistence service with a 32-byte AES-256-GCM key.

## Workflow and monetary effects

The [universal persistence service](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts) snapshots eligibility and locks trading on request. States include REQUESTED, UNDER_REVIEW, APPROVED, PROCESSING, PAID, REJECTED and CANCELLED. Admin transition/paid routes enforce their selected permission, reason, version and security proof requirements.

PAID recording requires durable provider/reference/idempotency proof; replay must return the same effect and a conflicting transfer must fail. The transaction writes transfer/status/ledger evidence, subtracts approved gross from the trading account without withdrawing principal, updates equity and unlock state, and emits the lifecycle event. Rejection/cancellation follows its implemented release path.

The unchanged funded baseline and risk floors remain authoritative after payment. Simulated profit settlement and external money transfer evidence must be reconciled separately; changing a status does not itself send funds.

## Historical and competition boundaries

Historical NON_SCALING and SCALING policies keep their purchased funding/split/reset/scaling semantics. Do not apply the universal tier sequence to them. Competition cash-prize eligibility and payout use the [competition-prize service](../../apps/api/src/modules/payouts/infrastructure/drizzle-competition-prize-payout-service.ts), independent of funded trading profit.

## Sources and validation

Read [payout controller](../../apps/api/src/modules/payouts/presentation/payout-api.controller.ts), [policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts), [payout schema](../../packages/database/src/schema/payouts/), [funded snapshot](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts) and [ledger](../04-backend/ledger-model.md).

PostgreSQL tests cover eligibility/replay/settlement paths. Outgoing provider operation, reconciliation in production, secrets/keys and restore evidence remain unverified; no payout was requested or recorded by DOCS-001.
