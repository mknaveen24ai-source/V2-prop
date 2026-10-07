# P0-004C — Qualification re-evaluation after order cancellation

An otherwise eligible ACTIVE challenge can remain blocked by its final working
order. Cancelling that order does not settle a trade, so cancellation MUST provide
its own durable evaluation trigger.

`PostgresOrderPersistence.cancelPending` MUST retain ownership validation and its
existing `PENDING → CANCELLED` transition. It MUST lock the trading account before
the order, matching execution and completion lock order and serializing concurrent
cancellations. After a successful update, the same transaction MUST resolve an
ACTIVE challenge attempt linked to an ACTIVE trading account. If no orders in
`PENDING`, `ACCEPTED`, or `TRIGGERED` remain, it MUST insert:

- Event type: `ChallengeOrderTerminalized`
- Aggregate type: `ChallengePhaseAttempt`
- Aggregate ID: the linked attempt ID
- Payload: `attemptId`, `tradingAccountId`, `orderId`, `terminalStatus: CANCELLED`,
  and `occurredAt` (the cancellation timestamp in ISO format)

The order update and outbox insert MUST commit together. An outbox insertion
failure MUST roll the cancellation back. An `ALREADY_CANCELLED` replay MUST NOT
emit another event. Accounts without an active challenge attempt MUST continue
normal cancellation without this event. Any remaining working order MUST suppress
the trigger. The existing account/status order index is sufficient; no schema or
index migration is required.

The existing `ChallengeCompletionWorker` MUST claim both
`ChallengeSettlementEvaluated` and `ChallengeOrderTerminalized`, preserving leases,
retry, stale-lease recovery, and unrelated-event exclusion. It MUST extract only
`attemptId` and use the existing authenticated
`POST /api/v1/internal/challenges/attempts/:attemptId/evaluate-completion` command.
Qualification math, purchased-rule authority, current position/order counts, and
lifecycle changes MUST remain in the existing API policy and persistence. The
worker and event payload MUST NOT contain financial values or eligibility decisions.

An open position MAY coexist with this trigger; the API MUST enforce
`OPEN_POSITIONS_REMAIN`. Ineligible accounts MUST remain ACTIVE. Eligible accounts
MUST transition to `PENDING_ADMIN_REVIEW` with the trading account LOCKED and one
review request. Concurrent settlement/cancellation delivery and retry MUST reuse
the existing idempotent lifecycle transition. A terminal breach authoritative before
evaluation MUST block qualification. Purchased One-Step v1 retains its 50% limit;
v2 retains its 40% limit.

Current production emission covers manual `PENDING → CANCELLED` only. It MUST NOT
be added to `FILLED` or terminal-breach mass cancellation. `REJECTED` and `EXPIRED`
are reserved for future runtime support; P0-004C adds no rejection flow or expiration
scheduler. The settlement-trigger implementation and security boundaries remain
unchanged.
