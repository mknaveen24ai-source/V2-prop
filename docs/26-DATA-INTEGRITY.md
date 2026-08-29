
/
DATA-INTEGRITY.md


26 — Data Integrity
1. Objective
No duplicate money movement, duplicate trade settlement, duplicate breach, silent balance mutation or invalid state transition.

2. Golden Rule
For critical mutation:

authorize
→ validate
→ acquire transaction/lock
→ re-read authoritative state
→ enforce invariant
→ mutate
→ ledger/audit/outbox
→ commit
→ side effects
3. Idempotency
Required for:

challenge order,

payment confirmation,

challenge creation,

reset application,

payout request,

payout processing/send/paid,

refund,

balance adjustment,

scaling action,

affiliate commission,

breach.

Durable idempotency record for financial operations.

4. Database Locks
Use PostgreSQL row locks where PostgreSQL owns truth.

Examples:

SELECT ... FOR UPDATE
for:

funded account financial state,

payout,

payment,

coupon usage,

challenge phase progression.

Do not replace all correctness locks with Redis.

5. Optimistic Concurrency
Mutable aggregates may have:

version
Update:

WHERE id = ? AND version = expected
If 0 rows, reload/reject conflict.

Critical operations may still use row lock.

6. Payment Confirmation Transaction
BEGIN
lock payment
if already CONFIRMED → return prior result
validate normalized provider event
transition payment
create challenge if absent
create affiliate commission if eligible
write audit/outbox
COMMIT
Unique constraints provide second line of defense.

7. Payout Request Transaction
BEGIN
lock funded/trading account
check active payout uniqueness
check flat positions/pending state through authoritative synchronized source
check eligibility/baseline
create payout
write audit/outbox
COMMIT
Engine/API synchronization must prevent a trade from opening concurrently with a payout request. Exact cross-process lock protocol must be finalized before implementation.

Recommended: acquire authoritative account trading lock before final payout eligibility commit.

8. Payout Approval / Forfeiture
BEGIN
lock payout
lock account
verify state
calculate approved/forfeit
append ledger
apply balance adjustment through financial service
append review/audit
transition payout
outbox
COMMIT
No direct balance update outside this operation.

9. Payout Provider Send
Use provider idempotency key if supported.

If send result is ambiguous:

PROCESSING / RECONCILIATION_REQUIRED
Do not blindly send again.

10. Balance Adjustment
BEGIN
lock trading/funded account
validate amount
append adjustment + ledger
apply balance
do not change DD reference
commit
Risk Engine must re-evaluate resulting live state.

If debit reaches floor → breach.

11. Scale Approval
BEGIN
lock funded account/scaling review
require review pending/eligible
require counter 2/2
calculate 2× size
increment level <=5
set new baseline/reference
reset counter 0/2
append scaling ledger/audit/outbox
COMMIT
No automatic scaling.

12. Challenge Review
Lock phase/challenge.

Approve can activate next phase only once.

Unique phase/activation constraint prevents duplicate next phase.

13. Coupon Usage
Within transaction:

lock/update coupon usage atomically,

validate expiry/active/applicability,

validate per-user reuse,

create redemption unique to order.

Do not “check then later increment” outside transaction.

14. Affiliate Commission
Unique source:

challenge_order_id / commission-type
prevents duplicate earning.

Refund reversal uses compensating commission record/state, not deleting history.

15. Trade Execution
Unique:

client command ID,

provider execution reference where applicable,

Engine execution ID.

Settlement must update execution + balance/position consistently.

16. Breach
Claim breach before liquidation:

ACTIVE → BREACH_PROCESSING
Only winner performs liquidation/finalization.

Crash during breach must be discoverable/reconciled.

17. Outbox
Insert outbox in same transaction as state that requires asynchronous follow-up.

Worker publish is at-least-once.

Consumers idempotent.

18. Reconciliation
Scheduled:

payments,

payouts,

ledger/balance,

Engine positions,

provider refs,

outbox stuck,

scaling state.

Reconciliation reports mismatch; automated repair only where explicitly safe.

19. Immutability
Append-only:

ledger,

audit,

executions,

review history,

important provider receipts.

Corrections are new records.

20. Database Constraints
Use constraints as guardrails:

FK,

UNIQUE,

CHECK,

partial unique active payout,

ownership-purpose checks,

scale-level bounds.

Application validation alone is insufficient.

21. Decimal Integrity
NUMERIC DB,

Decimal.js domain,

string API serialization,

documented rounding.

TBD: exact per-asset rounding rules.

22. Time Integrity
UTC timestamps,

broker trading-day identifier,

provider timestamp retained,

no browser clock for risk.

23. Audit Integrity
Admin financial actions require:

actor,

target,

before,

after,

reason,

timestamp,

correlation.

Audit failure should fail the critical transaction when audit is required as part of correctness.

24. Cross-Process Races
Particularly test:

trade opens while payout request attempts,

second +2% target and late command,

duplicate breach ticks,

admin debit concurrent with market tick,

Engine restart during liquidation.

Define ownership/lock protocol before production.