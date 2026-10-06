26 — Data Integrity

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.
Project: PropFirm V2
Status: Canonical system consistency, concurrency, idempotency and reconciliation specification
Primary Durable Authority: PostgreSQL
Live Trading Authority: One authoritative Engine owner per trading account
External Truth: Provider state only through authenticated provider adapters + reconciliation
Default Integrity Strategy: Explicit state machines + DB constraints + transactions + locks + idempotency + immutable evidence + reconciliation
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → implementation
Related Docs: 02-ARCHITECTURE.md, 03-DOMAIN-MODEL.md, 05-DATABASE-DESIGN.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 12-PAYMENTS-PAYOUTS.md, 27-LEDGER-FINANCIAL-MODEL.md

1. Objective
PropFirm V2 must make the following states difficult or impossible to create:

duplicate money movement
duplicate trade settlement
duplicate Challenge creation
duplicate Funded creation
duplicate payout
duplicate refund
duplicate affiliate commission
duplicate breach liquidation
duplicate scaling cycle
duplicate next Challenge phase
duplicate KYC approval side effects
11th Challenge open position
two active payout requests for one Funded account
two authoritative Engine owners for one trading account
silent balance mutation
silent immutable-history rewrite
invalid state transition
cross-user ownership mismatch
stale provider event moving state backwards
half-committed multi-record operation
lost outbox follow-up
frontend-authoritative business state
2. Golden Rule
For critical mutation:

authenticate
→ authorize
→ validate request
→ establish idempotency identity
→ acquire transaction / authoritative lock
→ re-read authoritative state
→ verify resource version where needed
→ enforce invariant
→ perform state transition
→ append ledger / audit / evidence / outbox
→ update projections
→ COMMIT
→ perform external / asynchronous side effects
→ reconcile
Never:

read
→ wait
→ mutate based on stale read
for a critical invariant.

3. Integrity Is Layered
No single mechanism is enough.

Use multiple layers:

Type system
DTO/schema validation
Domain invariant
Application/use-case validation
Database constraint
Transaction
Lock/version
Idempotency
Immutable evidence
Provider idempotency
Reconciliation
Monitoring
4. Application Validation Is Not Enough
A condition such as:

if no active payout then create
is unsafe without a database-backed invariant.

Two concurrent requests can both pass the check.

5. Database Constraint Is Not Enough
A unique constraint may prevent corruption, but application code still needs:

clear domain error
transaction rollback
idempotent retry
correct user response
6. Reconciliation Is Not a Substitute for Prevention
Prefer preventing invalid state.

Reconciliation exists for:

crashes
provider ambiguity
projection drift
cross-process failures
legacy/migration defects
unexpected operational faults
7. Integrity Ownership
Every authoritative fact must have one primary owner.

Examples:

User / Challenge / KYC durable state
→ API + PostgreSQL

Live Orders / Positions / Equity / Risk
→ Engine hot state

Immutable financial ledger
→ Financial domain + PostgreSQL

Payment / payout provider truth
→ provider adapter + durable normalized records

Notifications
→ notification subsystem, derived from domain state

Browser state
→ presentation only
8. Durable Truth
PostgreSQL is durable truth for:

business lifecycle states
executions
settlements
ledger
payments
payouts
KYC decisions
reviews
audit
provider operation records
outbox
9. Redis Is Not Durable Financial Truth
Redis may hold:

cache
rate limits
socket presence
queue coordination
temporary leases
read models
Do not make a critical invariant depend solely on Redis persistence.

10. Browser Is Never Authority
Browser must never decide:

payment CONFIRMED
payout eligibility
payout PAID
Challenge pass/fail
KYC approval
risk breach
position count
execution price
scaling eligibility
ledger amount
11. External Provider Is Not Direct Domain State
Provider payload:

→ authenticate
→ normalize
→ validate
→ dedupe
→ apply domain transition
Never map arbitrary provider JSON directly to database state.

12. State Machines
Every lifecycle with meaningful transitions should use explicit state machine rules.

Examples:

Payment
Payout
Challenge
Challenge Phase
KYC
Funded
Scaling
Competition
Support Ticket
Provider Operation
13. No Generic Status Setter
Forbidden pattern:

PATCH /resource/:id
{
  "status": "PAID"
}
for privileged lifecycle state.

Use named actions.

14. State Transition Validation
Every transition checks:

current state
requested transition
actor
resource ownership
business eligibility
version/lock
idempotency
15. Terminal State Protection
Terminal state cannot move backward because a late event arrives.

Examples:

PAYOUT PAID
← must not become PROCESSING

PAYMENT CONFIRMED
← must not become CONFIRMING

CHALLENGE FAILED
← must not become ACTIVE

KYC APPROVED
← must not become UNDER_REVIEW
unless a dedicated corrective workflow explicitly exists.

16. Transition History
Important decisions/transitions should retain:

from state
to state
actor/source
reason
timestamp
correlation
through audit/domain-event history.

17. Idempotency
Required for critical operations including:

Challenge order
Payment confirmation
Challenge creation
Challenge reset
Funded reset
Payout request
Payout approval
Payout provider send
Payout PAID finalization
Refund
Balance adjustment
Scaling target claim
Scaling payout finalization
Scaling review decision
Affiliate commission earning
Affiliate commission reversal
Affiliate payout
Competition prize fulfillment
Breach claim/finalization
KYC decision side effects
Challenge phase approval
Provider webhook processing
18. Durable Idempotency
Financial/critical idempotency must survive:

API restart
worker restart
process crash
Redis loss
network retry
provider retry
Therefore use durable PostgreSQL-backed identity where required.

19. Client Idempotency Key
For externally initiated critical mutations, use:

Idempotency-Key
where appropriate.

20. Same Key, Same Payload
Return/reuse the existing logical operation result.

21. Same Key, Different Payload
Reject:

IDEMPOTENCY_CONFLICT
Do not mutate previous operation.

22. Idempotency Scope
Key must be scoped safely.

Example:

actor/user
+
operation type
+
idempotency key
so unrelated users do not collide.

23. Deterministic Internal Idempotency
Worker/domain actions may use deterministic keys such as:

PAYMENT_CONFIRMED:<paymentId>
AFFILIATE_COMMISSION:<challengeOrderId>
SCALING_TARGET:<fundedId>:<generation>:<cycle>
BREACH:<tradingAccountId>:<breachOperation>
24. Provider Idempotency
If provider supports an idempotency key:

use it
but do not rely on provider alone.

Maintain local durable operation identity.

25. Idempotency Retention
Critical financial idempotency records should live long enough that retry cannot recreate a prior real-money action.

Exact retention may vary by domain/legal requirements.

26. Database Transactions
Use PostgreSQL transaction when one business operation mutates multiple durable records that must commit together.

27. Transaction Boundary Principle
A transaction should protect one coherent consistency boundary.

Do not create giant transactions spanning unrelated workflows.

28. No External Network Call Inside Long DB Transaction
Forbidden:

BEGIN
→ lock payout
→ call blockchain provider for 15 seconds
→ COMMIT
29. External-Call Pattern
Use:

BEGIN
→ create durable provider operation
→ COMMIT

worker
→ external provider call

BEGIN
→ reconcile provider response
→ transition state
→ ledger/outbox
→ COMMIT
30. Row Locks
Use PostgreSQL row locks where PostgreSQL owns truth.

Typical:

SELECT ... FOR UPDATE
31. Row Lock Candidates
Examples:

payment
payout
funded account
Challenge phase
coupon
affiliate payout state
KYC case
scaling review
financial transaction source
32. Lock the Aggregate Root
Prefer locking the entity whose invariant spans the mutation.

Example:

one active payout per FundedAccount
→ lock FundedAccount / enforce unique partial index
33. Lock Ordering
Choose consistent lock order to reduce deadlocks.

Recommended conceptual order:

parent aggregate
→ child operation
→ financial source
→ ledger/projection
Exact table order belongs to implementation.

34. Deadlock Handling
Deadlocks can still occur.

Use:

short transactions
consistent lock order
bounded retry for safe transactions
structured logging
35. Optimistic Concurrency
Mutable aggregates may have:

version
36. Optimistic Update
Conceptually:

UPDATE ...
SET ..., version = version + 1
WHERE id = ?
AND version = ?
37. Optimistic Conflict
If zero rows:

reload
→ re-evaluate
→ return conflict / retry if safe
38. Optimistic vs Pessimistic
Use optimistic concurrency for:

ordinary user/profile/config edits
non-contentious aggregate updates
Use row locks/stronger coordination for:

money movement
payout
scaling
Challenge phase progression
coupon final use
critical count constraints
39. Database Constraints
Database constraints are mandatory guardrails.

Use:

PRIMARY KEY
FOREIGN KEY
UNIQUE
CHECK
NOT NULL
partial UNIQUE
exclusion where justified
40. Foreign Keys
Protect ownership and source relationships.

Examples:

Payout → User
Payout → FundedAccount
ChallengePhase → Challenge
TradingAccount → purpose owner
LedgerEntry → source/financial transaction
41. Unique Constraints
Examples:

normalized email
public ID
provider reference where globally/scoped unique
one phase number per Challenge
one commission per attributed purchase/type
one KYC submission number per case
one Competition REAL entry per user when rule enabled
42. Partial Unique Constraints
Use for conditional uniqueness.

Example:

one active payout per Funded account
where active statuses are:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
43. Check Constraints
Examples:

amount > 0
approved_amount <= requested_amount
scale_level BETWEEN 0 AND 5
qualifying_payout_count BETWEEN 0 AND 2
phase_number > 0
percentage bounds where structurally valid
44. No MAX()+1
Forbidden for public/internal sequence:

SELECT MAX(number)+1
under concurrency.

Use database sequence / atomic allocator.

45. Public IDs
Public display IDs have dedicated monotonic namespace.

Internal PK remains opaque.

Public ID collision is database-prevented.

46. Ownership Integrity
A resource must not be attachable to the wrong user through request tampering.

47. Parent-Child Ownership
Example:

Trade
→ TradingAccount
→ User
Server resolves parent ownership.

Never trust submitted userId.

48. Purpose Integrity
TradingAccount purpose must match owner relation.

Examples:

CHALLENGE → ChallengePhase
FUNDED → FundedAccount
COMPETITION → CompetitionEntry
49. No Mixed-Purpose Account
A single TradingAccount cannot simultaneously represent:

Challenge
Funded
Competition
50. Challenge Lineage Integrity
A Challenge owns the correct number/order of phases for its model.

51. 1-Step Integrity
Exactly one Challenge phase lineage.

52. 2-Step Integrity (Historical contracts only)
Exactly:

Phase 1
Phase 2
with no duplicate phase number.

53. 3-Step Integrity (Historical contracts only)
Exactly:

Phase 1
Phase 2
Phase 3
with no duplicate phase number.

54. Phase Activation Integrity
A next phase is created/activated only after approved prior phase.

55. Duplicate Phase Approval
Concurrent/repeated Admin approve cannot create two next phases.

56. Challenge Review Lock
Review action locks:

Challenge
current Phase
as needed.

57. Challenge Pass Integrity
Numerical completion alone does not transition to PASSED.

Requires:

PENDING_ADMIN_REVIEW
→ SUPER_ADMIN APPROVE
58. Challenge Failure Integrity
Risk breach terminal failure cannot be overwritten by delayed completion evaluation.

59. Challenge Reset Integrity
One reset operation creates one new attempt lineage.

Old attempt/history remains.

60. Challenge Reset Suffix Integrity
Reset display suffix increments atomically.

No duplicate -R1.

61. Day-1 Risk State Integrity
At Challenge activation:

DailyReference = StartingBalance
DailyFloor = StartingBalance × 0.98
must be initialized durably before/with ACTIVE state.

62. Daily Risk Reset Integrity
One reset per:

TradingAccount
+
BrokerTradingDay
63. Daily Reset Uniqueness
Database/state uniqueness prevents double midnight reset.

64. Daily Reset Reference
At broker midnight:

DailyReference = EOD closed balance (new one-step mode)
65. Midnight Race
Trade settlement and daily reset around broker midnight must use authoritative timestamps/trading-day assignment.

Do not use browser date.

66. Trailing Drawdown Integrity
Challenge highest recorded Balance:

never decreases
under normal trade settlement.

67. Highest Balance Update
Use atomic max semantics:

highestBalance = max(previousHighestBalance, settledBalance)
68. Static Funded Baseline Integrity
NON_SCALING:

static DD reference = original funded starting balance
Normal payout does not change it.

69. Scaling Baseline Integrity
SCALING:

static DD reference = current approved scaling baseline
changes only through approved scaling transition.

70. Funded Mode Integrity
Funded mode:

NON_SCALING
or
SCALING
is immutable after selection/activation.

71. Funded Mode Constraint
No generic update endpoint may switch mode.

72. Funded Activation Integrity
Funded activation requires:

final Challenge approved
KYC APPROVED
mode selected
according to Funded workflow.

73. One Funded Lineage
Repeated KYC approval/final Challenge worker retry must not create duplicate Funded account.

74. KYC Case Integrity
KYC submission version is immutable after submission.

75. KYC Submission Number
Unique per KYC case.

76. KYC Review Integrity
Admin decision references exact:

case
submission version
77. Stale KYC Review
If reviewer acts on old submission after newer one exists:

reject conflict
78. KYC Approval Side Effect
Repeated KYC approval cannot create duplicate Funded activation.

78A. Day 11 Permanent Manual KYC Integrity Lock

Day 11 adds exactly `kyc_cases`, `kyc_submissions`, `kyc_documents` and `kyc_reviews` in migration
`0008_manual-kyc-foundation`. KYC is permanently manual-only; only `SUPER_ADMIN` reviews it and
there is no external KYC verification-provider boundary.

`NOT_REQUIRED` means no persisted `kyc_cases` row. Persisted case status begins at `REQUIRED`.
`trigger_type` is `CHALLENGE` or `COMPETITION`; a structural CHECK requires an exact non-null
Challenge source for CHALLENGE and a null Challenge source for COMPETITION. No fake Challenge or
speculative Competition parent/identifier is created.

`kyc_cases` is mutable current aggregate state with optimistic `version`. Each finalized submission
is a new case-local immutable evidence snapshot with `submission_number >= 1` and
`UNIQUE(kyc_case_id, submission_number)`. One exact submission receives one authoritative review
through `UNIQUE(submission_id)`; review history remains append-oriented across later submissions.

PostgreSQL stores encrypted structured PII, metadata and private `StorageProvider` object references,
never raw document bytes, base64, public URLs or signed URLs. All seven Day 11 foreign keys use
`ON DELETE NO ACTION ON UPDATE NO ACTION`.

PostgreSQL owns PKs, the seven FKs, required nullability, trigger/status/decision/document checks,
submission numbering structure, submission/review uniqueness, allowed defaults and the exact ten
physical indexes. Future locking application transactions own case eligibility/current-cardinality,
transitions, latest-submission and cross-case review validation, encryption, document validation,
review authorization, stale review protection, customer-safe reason/corrections shape, audit,
private access and Funded/Competition eligibility effects.

The ten physical indexes are the four PK indexes; UNIQUE indexes on
`kyc_submissions(kyc_case_id, submission_number)` and `kyc_reviews(submission_id)`; plus
`kyc_cases(status, submitted_at)`, `kyc_cases(user_id, created_at DESC)`,
`kyc_documents(kyc_submission_id)` and `kyc_reviews(kyc_case_id, created_at DESC)`. No partial,
expression, redundant submission-DESC or user-lifetime UNIQUE index is authorized.

78B. Day 12 Funded and Scaling Persistence Integrity Lock

Migration `0009_funded-scaling-foundation` adds exactly eight tables: `funded_accounts`,
`funded_mode_selections`, `funded_account_instances`, `scaling_progress`, `scaling_generations`,
`scaling_cycles`, `scaling_target_operations` and `scaling_reviews`. The final chain contains ten
migrations and 48 application tables.

A funded lineage exists only after final Challenge approval and KYC approval; one source Challenge
can own only one funded lineage. Mode is nullable current state on `funded_accounts` and one-time
selection evidence on `funded_mode_selections`. Funded TradingAccount lifecycle instances are
explicit and unique. Existing `drawdown_states` supplies STATIC 2% funded risk state; historical funded contracts retain their daily-rule configuration. New one-step funded accounts persist 2% daily risk in `daily_risk_states`, with 00:00 UTC EOD closed-balance rollover.

`scaling_progress` exclusively owns current scale level, baseline, generation number and the PAID
qualifying-payout count toward the next pre-final review. Generations and positive sequential cycles
preserve history. Targets are Equity, never Balance, and cycle numbers above two preserve indefinite
level-5 +2% cycles without a level-6 review. Target operations are idempotent through UNIQUE cycle
and operation key constraints. Review rows are append-oriented SUPER_ADMIN decision evidence, so a
HOLD and later terminal action coexist; there is no pending row or partial review uniqueness.

All 14 Day 12 foreign keys use `ON DELETE NO ACTION ON UPDATE NO ACTION`. PostgreSQL owns structural
ranges, checks, nullability, uniqueness and exactly 21 BTREE indexes without predicates or
expressions. Application transactions own eligibility, same-user checks, transitions, arithmetic,
PAID-only progression and stale/terminal review serialization. `funded_resets`, payout linkage,
payments, payouts and ledger relations were deferred to the Day 13 financial-persistence closure.

78C. Day 13 Financial Persistence Integrity Lock

Migration `0010_financial-persistence-closure` adds exactly twelve tables and completes the
dedicated Database Foundation milestone at eleven migrations and 60 application tables. Those
tables contain exactly 23 `ON DELETE NO ACTION ON UPDATE NO ACTION` foreign keys and 48 physical
BTREE indexes.

Payment USD product price is separate from nullable provider-normalized BTC/USDT expected/received
quantities. Day 13 payment ownership is explicit for CHALLENGE_PURCHASE and FUNDED_RESET;
CHALLENGE_RESET waits for its real reset-order parent. Payment/provider/ledger operations have
durable idempotency identities, and provider UNKNOWN outcomes must be reconciled before retry.

Payout requests physically support only Funded Non-Scaling/Scaling owners. Durable
`reserved_gross_amount` exists without deciding reservation timing or treating reservation as a
settled debit. Partial uniqueness permits REJECTED/CANCELLED Scaling history and a later request,
while preventing more than one active-or-PAID request for a cycle. Actual crypto transfer and fee
quantities live on provider transfers, not the USD payout request.

The ledger is append-oriented operational subledger evidence, not a statutory GL. Open application
registries own transaction/source/scope/entry names; the database does not require debit totals to
equal credit totals. Balance adjustments link one-to-one to a ledger transaction and preserve
signed before/after balances.

79. Payment Confirmation Transaction
Canonical:

BEGIN
→ lock Payment
→ if already CONFIRMED return prior result
→ validate normalized provider event
→ transition Payment
→ complete Order
→ create Challenge/reset exactly once
→ create Affiliate commission if eligible
→ ledger/audit/outbox
→ COMMIT
80. Payment Provider Event Uniqueness & Invariants

Payment invariants:
- Provider reference uniqueness: (provider, provider_reference) index protects against duplicate invoice mapping.
- Provider event idempotency: `UNIQUE(provider, provider_event_id)` ensures one verified Plisio callback fingerprint produces at most one state transition.
- CONFIRMED fulfillment exactly once: only a bound Plisio `completed` observation may produce `CONFIRMED`; new/pending/pending-internal and client redirects never fulfill.
- Invoice-family identity: root, parent, child, and switch transaction IDs may converge only on their bound payment; cross-payment reuse fails closed.
- Missed callback recovery: bounded background reconciliation queries Plisio transaction details/search and converges through the same settlement service.
- Ambiguous create recovery: `CREATE_UNKNOWN` searches by immutable order number before any create retry.
- Restore reconciliation: post-database-restore procedures reconcile non-terminal Plisio payments and confirmed-but-unfulfilled checkouts before resuming payment traffic.

81. Payment State Monotonicity
Late:

DETECTED
event cannot downgrade already:

CONFIRMED
payment.

82. Challenge Creation Basis
A paid Challenge exists only from:

CONFIRMED payment
or:

valid FREE/$0 completed order
83. No Orphan Paid Challenge
Reconciliation detects Challenge with neither valid confirmed payment nor valid free order.

84. No Lost Confirmed Payment
Reconciliation detects CONFIRMED payment without expected fulfillment.

85. Mismatch Integrity
Under/overpayment remains:

MISMATCH_REVIEW
until explicit Admin resolution.

No automatic money movement.

86. Refund Integrity
Refund has one durable operation identity.

87. Refund Amount Constraint
Cannot exceed valid refundable amount.

88. Refund Provider Ambiguity
If provider response is uncertain:

RECONCILIATION_REQUIRED / equivalent
Do not resend blindly.

89. Refund Affiliate Link
If original purchase earned affiliate commission, refund reversal links to same source chain.

90. Coupon Usage Integrity
Within one transaction:

lock/update coupon usage
validate active/expiry/applicability
validate user reuse
create redemption unique to order
complete order
91. Coupon Check-Then-Increment Is Unsafe
Forbidden:

SELECT uses
→ later UPDATE uses+1
without atomic guard.

92. Coupon Final Use Race
If one usage remains and two requests race:

one succeeds
one fails
93. Coupon Case-Insensitive Identity
If codes are case-insensitive:

normalize
+
unique constraint
94. Coupon + Affiliate Mutual Exclusion
One Challenge purchase cannot apply both. Enforce in domain and storage representation.
$0 coupon checkout creates challenge account immediately with no Plisio invoice or fake payment record.

95. Affiliate Attribution Integrity
If no affiliate code at purchase:
no commission. Do not add later silently.
Tier evaluation uses LIFETIME qualifying confirmed purchases.
Admin override is a FULL REPLACEMENT RATE.

96. Affiliate Commission Uniqueness
Unique logical source:
ChallengeOrder + commission type.
Commission recognized on payment CONFIRMED + challenge CREATED.

97. Affiliate Tier Snapshot
Commission record stores rate/tier used at earning time.
Future tier changes do not rewrite historical snapshots.

97A. Certificate Data Integrity
- Sequential unique certificate number: CERT-00000001, CERT-00000002...
- Downloadable artifact immutable once generated.
- Public certificate verification is DISABLED at launch.
- Revocation requires reason, confirmation, fresh Admin password, fresh TOTP, and audit.

97B. Competition Cash Prize KYC Invariant
- Cash prize payout strictly requires KYC APPROVED. No cash payout without KYC approval.

97C. Swap Financial Invariant
- SWAP_CHARGE and SWAP_CREDIT are immutable ledger event types.
- Modifies account balance and net realized P&L with full auditability. No silent overwrites.

97D. Resend Webhook Deduplication Invariant
- Webhook events deduplicated by Resend event ID.
- Operational email suppressions maintain atomic integrity.

98. Affiliate Refund Reversal
Compensating record.

Never delete original commission.

99. Affiliate Available Balance
Must reconcile:

earned
- reversed
- reserved/paid
=
available
100. Affiliate Payout Race
Refund reversal concurrent with payout approval must not pay unavailable commission.

Lock/re-read available balance before final approval.

101. Payout Request Transaction
Canonical intention:

establish authoritative trading lock
→ BEGIN
→ lock Funded/Trading account
→ verify no active payout
→ verify KYC/mode/account state
→ verify flat positions/pending through synchronized Engine state
→ calculate eligible settled amount
→ create payout/reservation
→ audit/outbox
→ COMMIT
102. Payout vs Trade Race
Critical race:

Payout eligibility sees 0 positions
+
Trade opens immediately after
must not produce an invalid payout.

103. Cross-Process Account Lock Requirement
The API and Engine must coordinate an authoritative account trading lock/fence around payout eligibility.

The exact protocol is still:

TBD
104. Cross-Process Protocol Must Guarantee
Whatever implementation is selected must guarantee:

once payout eligibility enters critical section,
no new trade can become accepted without seeing the lock

or

the payout transaction detects a later accepted trade and fails safely
105. Possible Future Mechanisms
Implementation options may include:

Engine-owned account lock command + acknowledgement
fencing generation/token
durable desired-lock state + Engine acknowledgement
single command serialization through Engine
These are options, not yet canonical.

106. Redis Lock Alone Is Insufficient
A Redis mutex without Engine ownership/fencing and durable reconciliation does not guarantee trading correctness.

107. Payout Active Uniqueness
Database enforces:

one active payout per FundedAccount
108. Payout Active States
Current active set:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
109. Payout Destination Immutability
After submission:

asset
network
wallet
cannot be changed.

110. Destination DB Guard
Application update API should not include immutable columns.

Optional DB trigger/permission can add defense in depth.

111. Payout Approval Integrity
Admin may:

approve exact
or reduce
but:

approved <= requested
112. Payout Forfeiture Integrity
Reduction difference uses explicit:

PAYOUT_FORFEITURE
No silent Balance mutation.

113. Payout KEEP Integrity
Rejected KEEP:

no forfeiture
release reservation
114. Payout FORFEIT Integrity
Rejected FORFEIT:

explicit ledger effect once
115. Payout Debit Once
Payout must not debit at APPROVED and again at PAID.

116. Reservation Integrity
If payout reservation exists:

reservation
!=
final settled debit
unless ledger model explicitly defines encumbrance entries.

117. Provider Send Integrity
Before provider call:

durable provider operation exists
118. Provider Send Idempotency
Use:

local durable operation identity
+
provider idempotency key when supported
119. Ambiguous Payout Send
If timeout occurs after provider may have accepted transfer:

PROCESSING / RECONCILIATION_REQUIRED
Do not send again blindly.

120. PAID Integrity
Payout may reach PAID only from verified normalized provider evidence/policy.

121. Scaling Counter Integrity
Only qualifying payout:

PAID
increments scaling counter.

122. Duplicate PAID Event
Cannot increment counter twice.

123. Scaling Target Claim
At live Equity target:

claim scaling operation exactly once
124. Scaling Target Identity
Recommended logical key:

FundedAccount
+
ScalingGeneration
+
Level
+
Cycle
125. Scaling Lock Sequence Integrity
Once target claimed:

block new trading
cancel pending
close positions
settle
remove overshoot explicitly
process qualifying payout
126. Scaling vs Late Trade Command
A command already in flight when target is claimed must not reopen exposure after scaling lock.

Engine account command serialization/fencing must resolve this deterministically.

127. Scaling Overshoot Integrity
Overshoot removed via explicit:

SCALING_OVERSHOOT_RESET
or canonical equivalent.

No direct Balance overwrite.

128. Scaling Shortfall Integrity
If Equity reaches +2% but forced close settles below exact +2%:

business treatment remains unresolved
Do not fabricate money.

129. Scaling Review Integrity
Only when:

qualifying payout count = 2/2
may review become eligible.

130. No Automatic Scaling
Admin approval required.

131. Scale Approval Transaction
Canonical:

BEGIN
→ lock FundedAccount / ScalingReview
→ verify SCALING_REVIEW
→ verify counter 2/2
→ calculate next level <= 5
→ calculate new baseline = previous × 2
→ update approved baseline/reference
→ reset counter 0/2
→ create next generation/cycle
→ ledger/audit/outbox as applicable
→ COMMIT
132. Scale Level Bounds
0..5
database/domain enforced.

133. Final Level Integrity
At level 5:

no further size increase
but +2% payout cycles continue under final split.

134. Trading Command Identity
Each mutating trading command needs stable identity.

Examples:

clientCommandId
EngineCommandId
135. Execution Identity
Execution has unique:

EngineExecutionId

providerExecutionRef may be retained where applicable, but Day 6 does not make it unique because no concrete trading-provider guarantee is selected.
136. Duplicate Client Command
Retry must return/reconcile original outcome.

Never open a second position.

137. Trade Settlement Atomicity
Durable close settlement should consistently update:

execution
position quantity/state
realized P&L
Balance / ledger
account event
outbox
within the appropriate transaction.

138. Partial Close Integrity
Two partial-close commands cannot consume the same remaining quantity.

139. Position Quantity Invariant
closed quantity
<=
open remaining quantity
140. Position Terminal State
Fully closed position cannot later receive a second close execution.

141. Pending Order Integrity
A pending order can execute once.

142. Cancel vs Trigger Race
If cancellation and market trigger race:

one authoritative Engine command/order state transition wins
No both-cancelled-and-filled impossible state.

143. SL/TP Race
SL/TP trigger and manual close race must serialize at position/account ownership boundary.

144. Close-All Idempotency
Repeated Close All cannot close same quantity twice.

145. Maximum Open Positions
Challenge maximum:

10 simultaneous OPEN positions
146. 11th Position Race
Two concurrent opens when current count = 9:

only one may create position 10
147. Position Count Authority
Engine owns hot count.

Commands serialize per account.

Durable state reconciles after commit/restart.

148. Pending Order Count Rule
Pending orders do not count until execution would open position.

149. Pending Trigger Race at Position Limit
If multiple pending orders trigger simultaneously near limit:

account command serialization
→ each execution checks current count
→ only allowed executions open
150. Engine Single Owner
At initial topology:

one active authoritative Engine owner per TradingAccount
151. No Dual Engine Ownership
Two Engine processes must never concurrently execute commands for same account.

152. Future Sharding
If account sharding is added:

fencing token
lease generation
owner identity
reconciliation
are mandatory.

153. Lease Alone Is Not Enough
Expired old owner must be unable to commit after new owner takes over.

Requires fencing at command/persistence boundary.

154. Engine Ownership Generation
Future recommended concept:

accountOwnerGeneration
monotonically increases when ownership changes.

155. Stale Engine Commit
Persistence rejects commit from stale ownership generation.

This is a future sharded/failover requirement.

155A. Day 6 Trading Persistence Ownership

Day 6 creates no generic trading_account_owners table and no polymorphic owner_type/owner_id/reference_type/reference_id columns. trading_accounts persists user_id and purpose only for ownership-related state.

Lifecycle ownership is introduced later through unique explicit links:

CHALLENGE → challenge_phase_attempts.trading_account_id → trading_accounts.id
FUNDED → funded_account_instances.trading_account_id → trading_accounts.id
COMPETITION → competition_entries.trading_account_id → trading_accounts.id

An explicit unique lifecycle link enforces one-to-one cardinality. It does not by itself enforce purpose or user ownership; for the Day 7 Challenge link those checks belong to later transactional domain logic. Day 6 does not alter already-merged Day 5 tables.

155B. Day 6 Trading Foreign Keys

The canonical foreign-key matrix is:

trading_accounts.user_id → users.id: NOT NULL, ON DELETE NO ACTION, ON UPDATE NO ACTION
orders.trading_account_id → trading_accounts.id: NOT NULL, ON DELETE NO ACTION, ON UPDATE NO ACTION
positions.trading_account_id → trading_accounts.id: NOT NULL, ON DELETE NO ACTION, ON UPDATE NO ACTION
trade_executions.trading_account_id → trading_accounts.id: NOT NULL, ON DELETE NO ACTION, ON UPDATE NO ACTION
trade_executions.order_id → orders.id: NULLABLE, ON DELETE NO ACTION, ON UPDATE NO ACTION
trade_executions.position_id → positions.id: NULLABLE, ON DELETE NO ACTION, ON UPDATE NO ACTION

No trading-history relationship cascades on delete.

155C. Day 6 Trading Vocabularies

Canonical trading-account purpose: CHALLENGE, FUNDED, COMPETITION.

Canonical trading-account status: PENDING, ACTIVE, LOCKED, BREACH_PROCESSING, FAILED, CLOSED, ARCHIVED.

Canonical order status: PENDING, ACCEPTED, TRIGGERED, FILLED, CANCELLED, REJECTED, EXPIRED. PARTIALLY_FILLED is deferred and is not a Day 6 status.

Canonical position status: OPEN, CLOSING, CLOSED.

Canonical order, position and execution side: BUY, SELL.

Canonical execution type: OPEN, CLOSE, PARTIAL_CLOSE, SL, TP, LIQUIDATION, PENDING_TRIGGER. ADMIN_CORRECTION is deferred and is not a Day 6 execution type.

Canonical non-null slippage category: MARKET, STOP_TRIGGER, STOP_LOSS, TAKE_PROFIT. STOP is not an alias for STOP_TRIGGER.

These categorical fields use TEXT + CHECK. Launch trading-account currency is USD only; BTC and USDT remain payment/payout assets.

155D. Day 6 Identity and Timestamp Defaults

Day 6 UUID primary keys and required timestamps are application supplied. They have no implicit database UUID or timestamp defaults. Explicit used_margin_snapshot DEFAULT 0 and version DEFAULT 0 remain valid.

155E. Day 6 Trading Numeric Integrity

All authoritative Day 6 trading numerics use numeric(24,8) and cross the TypeScript boundary as decimal strings for Decimal.js arithmetic. FLOAT, REAL and DOUBLE are forbidden for these values.

Trading-account checks: starting_balance > 0; used_margin_snapshot >= 0; rule_snapshot_version >= 1; version >= 0. Balance, equity snapshot, floating P&L snapshot and realized P&L snapshot remain signed.

Order checks: requested_volume > 0; MARKET requested_price IS NULL; LIMIT/STOP requested_price IS NOT NULL and > 0; stop_loss/take_profit are NULL or > 0; version >= 0. Day 6 adds no status/timestamp cross-column CHECK.

Position checks: initial_volume > 0; open_volume >= 0 and <= initial_volume; entry_price > 0; stop_loss/take_profit are NULL or > 0; version >= 0; CLOSED requires open_volume = 0 and closed_at IS NOT NULL.

Execution checks: volume > 0; execution_price > 0; base execution price and raw/effective bid/ask are NULL or > 0; spread markup points >= 0. Slippage points, commission, swap, gross realized P&L and net realized P&L remain signed.

155F. Day 6 Position Cardinality

Generic TradingAccount persistence permits multiple position rows for the same symbol and adds no per-account/symbol UNIQUE constraint. Challenge hedging prohibition remains an Engine/domain risk rule because Funded and Competition policies may differ.

155G. Day 6 Execution Relationships

trade_executions.trading_account_id is mandatory. order_id and position_id are independently nullable. Day 6 adds no execution-type-specific cross-column CHECK; the later Engine/execution state machine enforces valid reference combinations.

155H. Day 6 Provider References

provider and provider_reference remain nullable. Day 6 creates no provider-reference uniqueness because no concrete trading-provider guarantee is selected. The (provider, provider_reference) index is non-unique. A future provider guarantee requires a new migration for the appropriate provider-scoped/partial UNIQUE rule.

155I. Day 6 Trading Indexes

Exact indexes:

trading_accounts(user_id, status)
trading_accounts(purpose, status)
trading_accounts(status, updated_at)
orders(trading_account_id, status, created_at DESC)
orders(trading_account_id, created_at) WHERE status = 'PENDING'
orders(symbol, requested_price) WHERE status = 'PENDING'
positions(trading_account_id, status)
positions(symbol, status)
positions(symbol) WHERE status = 'OPEN'
trade_executions(trading_account_id, executed_at DESC)
trade_executions(order_id)
trade_executions(position_id, executed_at)
trade_executions(symbol, executed_at DESC)
trade_executions(provider, provider_reference) -- non-unique

public_account_id UNIQUE supplies its physical unique index. Repeated documentation entries must not create duplicate physical indexes.

155J. Day 6 Execution Immutability

trade_executions is append-only. Normal application behavior must never update or delete historical executions; corrections create new records.

Day 6 adds no PostgreSQL trigger or privilege/grant model. Physical role/grant enforcement is deferred until dedicated migration/runtime database roles are introduced. Persistence/API surfaces must expose no execution update/delete operation.

155K. Day 7 Attempt Ownership and Lifecycle Integrity

ChallengePhase is the logical phase. ChallengePhaseAttempt is each isolated timed trading incarnation/reset and owns `trading_account_id`, `attempt_number`, `public_account_id`, `base_public_number`, `started_at`, `deadline_at`, `completed_at`, `failed_at` and `failure_reason`. Equivalent ChallengePhase properties are derived current-attempt views; Day 7 does not alter `challenge_phases`.

Exact attempt states are `PENDING`, `ACTIVE`, `PENDING_ADMIN_REVIEW`, `HELD`, `RESET_PENDING`, `PASSED`, `FAILED`, `EXPIRED`. `PAYMENT_PENDING` and `PENDING_ACTIVATION` are forbidden attempt statuses. Day 7 adds no cross-column status/timestamp CHECK; lifecycle consistency belongs to the later canonical state-machine transaction. Challenge review remains deferred.

`challenge_phase_attempts.trading_account_id` is NOT NULL and UNIQUE, so one TradingAccount cannot belong to multiple attempts. Later transactional creation also validates purpose `CHALLENGE` and user ownership against the Challenge owner; Day 7 adds no trigger or polymorphic owner.

`trading_accounts.public_account_id` is the canonical live ID and the attempt value is an immutable lineage copy. They are equal at creation by later transactional enforcement, not a trigger. `base_public_number > 0`; reset suffixes are persisted as base ID, `-R1`, `-R2`, and so on. Allocation must never use `MAX()+1`.

155L. Exact Day 7 Foreign-Key Integrity

Every relationship below is `NOT NULL ON DELETE NO ACTION ON UPDATE NO ACTION`:

challenge_phase_attempts.challenge_phase_id → challenge_phases.id
challenge_phase_attempts.trading_account_id → trading_accounts.id
account_events.trading_account_id → trading_accounts.id
daily_risk_states.trading_account_id → trading_accounts.id
drawdown_states.trading_account_id → trading_accounts.id
challenge_daily_profit.challenge_phase_attempt_id → challenge_phase_attempts.id
challenge_profit_aggregates.challenge_phase_attempt_id → challenge_phase_attempts.id
challenge_scalping_aggregates.challenge_phase_attempt_id → challenge_phase_attempts.id

No Day 7 history relationship cascades on delete.

155M. Day 7 Event and Daily-Grain Integrity

`account_events` is append-only account-scoped operational history. `event_type` is extensible TEXT with no closed SQL CHECK. `payload` is a NOT NULL JSONB versioned application-contract envelope; `source`, `category` and `payload_version` are not physical Day 7 columns. Account events do not replace outbox messages, audit records, ledger entries, executions or risk state.

Event sequence is BIGINT, at least 1 and unique per `(trading_account_id, sequence)`. It is account-local and monotonically increasing, permits gaps, and is not globally sequential or a business idempotency key. Allocate it inside the serialized account/Engine transaction without `MAX(sequence)+1`.

`broker_trading_day` is the broker/MT5 server calendar day beginning at 00:00 broker/server time with broker DST respected. It is not a UTC, user-timezone, API-server, browser or fixed-offset date. Instant timestamps remain UTC `timestamptz`.

`daily_risk_states` has exactly one immutable row per `(trading_account_id, broker_trading_day)`. `reference_source` uses TEXT + CHECK for `STARTING_BALANCE` or `EOD_MAX`; Day 7 adds no breach status, current equity, current P&L or challenge-attempt FK.

155N. Day 7 Drawdown and Aggregate Integrity

`drawdown_states.drawdown_type` uses TEXT + CHECK for `TRAILING_BALANCE` or `STATIC`. Trailing requires non-null `highest_balance` and null `reference_balance`; static requires non-null `reference_balance` and null `highest_balance`. Enforce `rule_percent > 0 AND rule_percent <= 100` and `version >= 0`. Do not enforce high-water-mark monotonicity in SQL. Day 7 initializes Challenge state as trailing; static remains structural support for later Funded use.

`challenge_daily_profit` is unique per `(challenge_phase_attempt_id, broker_trading_day)`, with `trade_count >= 0` and `version >= 0`. Its signed realized net P&L includes only realized trading P&L after applicable costs, excluding deposits, credits, refunds, reset funding and manual balance adjustments. Executions and later ledger/account-adjustment records remain source evidence; future explicit execution corrections may rebuild the projection.

For `challenge_profit_aggregates`, total net profit remains signed and highest profitable day is non-negative. Total net profit <= 0 requires null consistency percentage; total net profit > 0 requires a non-null, non-negative percentage. There is no 100% cap or SQL formula check.

For `challenge_scalping_aggregates`, both profit values remain signed. Total net profit <= 0 requires null scalping percentage; total net profit > 0 requires a non-null percentage. A present percentage has no lower or upper SQL bound, and PostgreSQL does not enforce the formula.

155O. Day 7 Defaults, Versions and Mutability

All seven Day 7 tables use application-supplied UUID PK values and required UTC `timestamptz` values, without implicit UUID, `now()` or `CURRENT_TIMESTAMP` defaults. Nullable lifecycle timestamps remain nullable with no implicit default.

Structural checks are: attempt number >= 1; base public number > 0; account-event sequence >= 1; daily-risk rule snapshot version >= 1; daily-profit trade count >= 0; and every Day 7 version >= 0. All version columns default to 0. Later mutable updates use optimistic comparison with the expected version and increment by one; Day 7 adds persistence only.

The current attempt lifecycle row is mutable while previous/terminal attempts remain preserved lineage. Account events are immutable append-only records. Daily risk is immutable after capture. Drawdown is mutable current state. Daily profit, profit aggregate and scalping aggregate are mutable rebuildable projections.

Day 7 adds no triggers, database role/grant enforcement or RLS. Repository/domain write surfaces later enforce these semantic boundaries until database-role hardening.

155P. Exact Day 7 Index Integrity

Use only PK/UNIQUE indexes implied by the documented table keys plus `challenge_phase_attempts(status, deadline_at)`. In particular, do not add `(challenge_phase_id, attempt_number DESC)`, a descending daily-risk duplicate, extra account-event indexes or speculative indexes. The unique `(challenge_phase_id, attempt_number)`, `(trading_account_id, sequence)`, `(trading_account_id, broker_trading_day)` and `(challenge_phase_attempt_id, broker_trading_day)` B-trees already serve their leading-column access paths.

155Q. Day 8 Risk-Evidence Integrity Lock

Day 8 persistence is exactly `economic_events`, `risk_warnings`, `news_rule_events` and `risk_breaches` in planned migration `0005_challenge-risk-enforcement-evidence`. It adds four CREATE TABLE statements, taking the expected chain to six migrations and 26 application tables. There is no fifth Day 8 table.

All six real foreign keys are `ON DELETE NO ACTION ON UPDATE NO ACTION`: warning account; news account, economic event, optional related order and optional related execution; and breach account. Do not add direct attempt, challenge or user foreign keys. Same-account consistency and action relevance for optional related entities are transaction-owned.

UUID primary keys and required UTC `timestamptz` values are application supplied with no implicit UUID or current-time defaults. `provider`, `currency`, `impact`, economic-event `status`, `warning_type`, `action_type` and `rule_type` remain extensible TEXT without closed Day 8 CHECK constraints.

The warning, news-event and breach evidence values are JSONB NOT NULL storage. Zod application boundaries own their shape/version validation; Day 8 adds no evidence-version columns. Their opaque application keys are independently NOT NULL and UNIQUE and are never allocated with `MAX()+1`.

155R. Day 8 News Occurrence Integrity

Within one Challenge lifecycle, violation 1 corresponds only to `WARNING` and violation 2 corresponds only to `BREACH`; PostgreSQL enforces the two-value range, fixed disposition vocabulary and correspondence. A duplicate underlying prohibited action conflicts on the same `event_key` rather than becoming another occurrence.

First-versus-second allocation is atomic application/Risk Engine work. SQL does not require either optional order/execution link and uses no cross-table trigger. Relevant high-impact Challenge news windows and symbol relevance remain application rules. Scalping remains a completion-dilution gate and has no warning-to-breach counter.

`economic_events` is a mutable normalized provider projection. A provider correction may update its normalized values but must never rewrite an already-recorded news-rule occurrence. Admin economic-event overrides and news-symbol mappings remain deferred.

155S. Day 8 Breach and History Integrity

`risk_breaches.lifecycle_version` is application supplied, at least 1 and has no default. It separates logical TradingAccount lifecycles/reset generations. Breach money/evidence numerics are signed-capable `numeric(24,8)` values and remain TypeScript strings/Decimal values; SQL adds no non-negative checks.

One set of simultaneously crossed rules produces one terminal breach claim and one liquidation workflow. The primary `rule_type` is selected by the future Risk Engine contract; evidence may retain all crossed rules. TBD-007 blocks live precedence logic, not the Day 8 persistence schema, and SQL owns no precedence.

Original breach evidence is never deleted. Day 8 adds no correction table or correction use case. A future guarded workflow may transition status to `CORRECTED` only after its correction/audit contract is locked.

Mutability is exact: economic events are mutable projections; warnings are append-oriented with only a later `cleared_at` mutation; news-rule events are append-only; breach claim/evidence fields are append-oriented while guarded processing status/finalized time may mutate. Day 8 adds no DELETE-based history workflow, trigger, RLS, role or grant hardening.

155T. Day 8 Authority and Separation

PostgreSQL owns structure: PKs, FKs/actions, nullability, uniqueness, explicitly fixed vocabularies, numeric precision, JSONB storage, news violation/disposition correspondence, structural ranges and the exact index set.

The application/Risk Engine transaction owns opaque-key construction, news-window/symbol relevance, same-account link checks, occurrence allocation, the single breach claim, simultaneous evidence, state transitions, liquidation, Challenge failure, account-event/outbox emission, evidence validation and future correction behavior.

Risk evidence supplements rather than replaces `account_events`, `outbox_messages`, audit records, orders, trade executions, daily risk states and drawdown states. Challenge reviews and optional trade-rule classifications remain deferred from Day 8.

155D. Day 9 Admin Identity and Session Foundation Integrity Lock

Day 9 adds exactly `admin_identities`, `admin_credentials`, `admin_sessions` and `admin_totp_recovery_codes` in migration `0006_admin-identity-foundation`. Admin is a separate SUPER_ADMIN trust domain and must not authenticate through Trader or Support identities, credentials or sessions.

PostgreSQL is durable authority for Admin identity, credential, refresh-session and recovery-code metadata. Every Day 9 foreign key uses `ON DELETE NO ACTION ON UPDATE NO ACTION`, so deleting an Admin identity cannot cascade away credential, session or recovery-code history. Future administrative review actions reference `admin_identities(id)`.

Admin role is exactly `SUPER_ADMIN`; identity status is exactly `ACTIVE`, `SUSPENDED` or `DEACTIVATED`. Required UUIDs and timestamps are application supplied, and `admin_sessions.idle_expires_at` is required. Password hashing, TOTP secret encryption/verification, recovery-code consumption, refresh rotation/reuse detection, expiry, revocation and token-version validation remain application/transaction responsibilities.

The launch rule of one active SUPER_ADMIN remains a controlled-provisioning plus application/database-safe transaction invariant. Day 9 adds no trigger or singleton schema mechanism.

A ChallengeReview decision applies to the exact `ChallengePhaseAttempt` whose timed trading incarnation/reset evidence was reviewed. Future persistence uses `challenge_phase_attempt_id`; append-only review history remains required, while physical `challenge_reviews` persistence stays deferred from Day 9.

155E. Day 10 Challenge Review and Internal Identity Integrity Lock

Day 10 adds exactly `challenge_reviews`, `support_agents`, `support_credentials`,
`support_sessions`, `support_agent_permissions` and `security_events` in migration
`0007_challenge-review-internal-identity`, taking the schema to eight migrations and 36 application
tables.

Challenge review ownership is exact: every review references one
`challenge_phase_attempts(id)` and one `admin_identities(id)`, both with
`ON DELETE NO ACTION ON UPDATE NO ACTION`. There is no logical-phase FK and no uniqueness on the
attempt FK. Review records are append-oriented evidence, so later decisions create additional rows;
current lifecycle state remains authoritative on `challenge_phase_attempts.status`. Nonblank reason,
eligibility semantics, row locking, stale-state prevention and coordinated attempt transition are
future application-transaction responsibilities. Day 10 adds no append-only trigger.

Support is a third, isolated trust domain. Support credentials, sessions and permissions reference
only `support_agents`; they never fall back to Trader users or Admin identities. Support identities
have no role column, and the only status values are `ACTIVE`, `SUSPENDED` and `DEACTIVATED`.
`support_agents.team_id` is nullable and intentionally has no foreign key until the later
`support_teams` migration exists. No Day 10 behavior may depend on a valid team relation.

`support_agent_permissions` is the current assignment set, uniquely identified by
(`support_agent_id`, `permission_key`). Permission keys remain application-catalog TEXT. A nullable
`granted_by_admin_id` is reserved for controlled bootstrap/system provisioning; normal runtime
grants later retain the actor. Future revocation deletes the current assignment, while immutable
grant/revoke history belongs in security/audit evidence.

Security events are append-oriented authentication/security telemetry. `principal_id` and
`session_id` deliberately have no foreign keys because they may identify a Trader, Admin or Support
principal/session, or be NULL for unknown/unauthenticated activity. This telemetry-only
polymorphism must not spread to ordinary domain relations. Retention is a later controlled
operations concern, and Day 10 adds no history trigger or ordinary update/delete workflow.

PostgreSQL owns the Day 10 keys, NO ACTION foreign keys, normalized-email and composite permission
uniqueness, decision/status/principal-type checks, nullability, types, explicit defaults and exact
14-index physical plan. Future application/domain transactions own review lifecycle and concurrency,
password hashing, Support login and refresh behavior, permission validation/cache invalidation,
security-event production and append-oriented use policies.

156. Warm Standby
Standby must not execute live commands until authoritative promotion/fencing succeeds.

157. Engine Restart Integrity
On restart:

load durable state
rebuild hot indexes
reconcile open positions/orders/risk
load current configs
establish market readiness
only then accept trading
158. Startup Already-Breached Risk
If durable/current state is already at/below risk floor:

reconcile/claim breach
before normal trading resumes.

159. Startup Already-At-Scaling-Target
If scaling account current Equity is already at/above target after reconstruction:

claim target operation idempotently
according to Trading/Risk rules.

160. Breach Claim
Before liquidation:

ACTIVE
→ BREACH_PROCESSING
or canonical breach-claim state.

161. One Breach Winner
Only one operation owns liquidation/finalization.

162. Multiple Breach Causes
Multiple rule violations may be recorded as evidence.

They must not trigger multiple liquidation operations.

163. Duplicate Breach Tick
Repeated ticks below floor:

one breach
one liquidation
164. Crash During Breach
State must be discoverable.

Restart resumes/reconciles liquidation.

165. Breach Finalization
Do not mark fully FAILED while positions remain inconsistently open unless lifecycle explicitly distinguishes processing/final state.

166. Risk Projection Integrity
Hot RiskState must reconcile to durable authoritative facts.

167. Daily P&L Aggregate
Derived from realized trade facts by broker day.

168. Consistency Aggregate
Highest profitable day and total net profit are rebuildable from realized daily results.

169. Scalping Aggregate
Scalping realized net-profit contribution is rebuildable from trade durations + realized net P&L.

170. Aggregate Projection Drift
If aggregate disagrees with source trades:

rebuild aggregate
Do not rewrite trades to match aggregate.

171. Market Data Integrity
Only accepted normalized fresh quotes enter Engine current quote.

172. Late Tick
Late/out-of-order tick must not silently move current quote backward.

173. Duplicate Tick
Duplicate quote event must not duplicate trade/risk consequences.

174. Stale Feed
No new price-dependent execution from stale quote.

175. Feed Recovery
Fresh quote after outage may cross many triggers.

Engine processes crossing once under current state.

176. Symbol Spec Integrity
Trade uses active versioned symbol spec/policy.

Historical execution retains enough version/evidence for reconstruction.

177. Config Snapshot Integrity
Critical configurable business values should be snapshotted/versioned when later changes must not rewrite historical behavior.

Examples:

Challenge rule version
symbol spec
commission override
spread/slippage config
scaling baseline
payout request eligibility snapshot
affiliate commission rate
Competition rule version
178. Config Update Atomicity
Runtime must not see half-updated config.

Use:

version
validate full snapshot
atomic publish/swap
179. Config Effective Time
If live config changes are supported:

effectiveAt
must be explicit where historical reconstruction needs it.

180. No Retroactive Rule Rewrite
Changing Admin config today does not rewrite yesterday's trade/commission/risk evidence.

181. Ledger Integrity
Committed ledger entries are immutable.

182. Balance Integrity
Stored TradingAccount Balance must reconcile:

Opening
+ credits
- debits
=
Balance
183. No Silent Balance Mutation
All Balance-changing operations use traceable settlement/ledger source.

184. Ledger Entry Uniqueness
One logical source effect posts once.

185. Ledger Correction
Correction is compensating entry.

Never UPDATE old committed amount.

186. Payout Ledger Integrity
One payout has at most one final payout debit logical effect.

187. Scaling Ledger Integrity
One scaling cycle has one:

qualifying gross removal
overshoot reset if applicable
qualifying payout
188. Affiliate Ledger Integrity
One attributed purchase earns one logical commission record.

189. Refund Ledger Integrity
One provider refund operation posts one logical refund effect.

190. Financial Currency Integrity
Do not add:

USD
+
BTC
+
USDT
without explicit conversion.

191. Decimal Integrity
Use:

PostgreSQL NUMERIC
Decimal.js
string API serialization
documented rounding
192. Per-Asset Rounding
Exact per-asset/provider rounding rules remain:

TBD / provider-specific
Do not invent.

193. Decimal Scale Constraints
Database columns should choose adequate precision/scale for domain values.

Do not use one arbitrary scale for all:

prices
lots
USD
BTC
USDT
rates
percentages
194. Rounding Once
Prefer rounding at explicitly defined business/provider boundary.

Avoid repeated round-trip rounding across layers.

195. Comparison Precision
Risk threshold comparisons use exact Decimal values at canonical scale.

196. Time Integrity
Store normal timestamps in:

UTC
197. Broker Day
Challenge daily risk uses authoritative broker trading-day identifier.

198. Browser Clock Forbidden
Browser time cannot determine:

Challenge expiry
broker midnight
daily reset
news window
provider finality
payout SLA authority
199. Provider Timestamp
Retain provider timestamps where available.

Also retain server receipt time when operationally useful.

200. Clock Injection
Use injected Clock abstraction for:

expiry
midnight reset
timeouts
tests
scheduled jobs
201. Deadline Race
If an action occurs at exact Challenge deadline boundary, behavior must follow authoritative Challenge rule once defined.

Do not let API/Engine use different interpretations.

202. Scheduled Job Idempotency
Every scheduled job assumes it may run:

twice
late
after restart
concurrently
203. Midnight Risk Job
Unique by:

account + broker day
204. Expiry Job
Challenge expiry job re-reads state before transition.

It must not expire an already terminal Challenge.

205. Scaling Review Job
If background transition creates review after 2/2:

idempotent
206. Outbox Pattern
Insert outbox event in same PostgreSQL transaction as the state that requires asynchronous follow-up.

207. Outbox Delivery
Publisher is:

at-least-once
208. Consumer Requirement
Consumers must be idempotent.

209. Outbox Record
Recommended fields:

id
eventType
aggregateType
aggregateId
payload
occurredAt
createdAt
publishedAt?
attemptCount
nextAttemptAt?
210. Outbox Transaction
Domain write and outbox insert:

same transaction
211. No "Commit Then Publish" Only
Unsafe:

COMMIT business state
→ process crashes
→ event never published
Outbox closes this gap.

212. No "Publish Then Commit" Only
Unsafe:

publish event
→ DB rollback
→ consumer sees event for state that never committed
213. Outbox Worker Claim
Workers should claim rows safely to prevent duplicate concurrent processing.

At-least-once delivery remains expected.

214. Consumer Dedupe
Use:

eventId
+
consumer
or domain-specific deterministic idempotency.

215. Stuck Outbox
Detect:

old unpublished records
high retry count
216. Dead-Letter Behavior
Repeated failure should be visible operationally.

Do not silently drop critical event.

217. Queue Is Not Source of Truth
BullMQ job existence is not proof business state committed.

Job is delivery mechanism.

218. Worker Retry
Worker assumes crash can happen:

before side effect
after side effect
before state update
after state update
219. Side-Effect Operation Record
For external side effects, persist durable operation state before call.

220. Email/Notification Integrity
Notification failure does not roll back financial/business state.

221. Certificate Integrity
Certificate generation failure does not roll back Payout PAID/Challenge approval.

222. Notification Dedupe
One source event creates one logical notification per recipient/type.

223. Competition Registration Integrity
If one REAL entry per Trader per Competition:

UNIQUE(competition, user, REAL)
or equivalent DB guard.

224. Competition Capacity Race
If one slot remains:

one registration succeeds
225. Competition Threshold Start
Threshold crossing can start competition once.

226. Competition Start Idempotency
Two schedulers/Admin actions:

one ACTIVE transition
227. Competition End Idempotency
Repeated end operation cannot:

cancel pending twice
close positions twice
finalize twice
228. Competition Finalization
Requires all blocking settlement/reconciliation issues resolved according to Competition rules.

229. Competition Ranking Projection
Leaderboard is rebuildable from:

authoritative account results
rules
DQ
corrections
230. Ranking Drift
If cached rank differs:

rebuild rank projection
Do not edit trade history.

231. Competition Prize Integrity
Only:

REAL
+
eligible
+
finalized winner
may receive real prize.

232. Test Participant Integrity
TEST, DEMO, SIMULATION can never create real provider payout.

233. Support Ticket Ownership Integrity
Agent claim should be atomic.

234. Support Claim Race
Two agents claim same unowned ticket:

one succeeds
one receives conflict

The PostgreSQL-authoritative claim assigns the winner and changes only `NEW` to `OPEN`. Release,
transfer, supervisor reassign and reason-required supervisor override preserve lifecycle status.
Escalation creates `support_escalations` plus a status event, never an `ESCALATE` assignment, and
preserves ownership. Resolve moves to `RESOLVED`; reopen moves only `RESOLVED` or `CLOSED` to
`OPEN`. There is no `REOPENED` status.
235. Support Reply Ownership
Base Support Agent may reply only while assigned/authorized.

236. Support Internal Note
Internal note must never leak into Trader customer-message projection.

237. Auth Session Integrity
Session creation/revocation must be concurrency-safe.

238. Session Limit
If configurable max active sessions exists:

parallel login
must not exceed limit because of check-then-insert race.

239. Refresh Rotation
Refresh token rotation/reuse detection uses durable session generation/state.

240. Refresh Replay
Reused invalidated refresh secret cannot create second valid session generation.

241. Password Reset
Successful password reset revokes required sessions consistently.

242. User Suspension
Suspension revokes/invalidates sessions according to Auth policy.

243. Socket Session Integrity
Revoked session must not retain privileged long-lived socket indefinitely.

244. RBAC Integrity
Role/permission decision is server-side.

245. Permission Grant Race
Support permission revoke must invalidate cached permission promptly.

246. Cross-Surface Token Integrity
Trader token cannot call Admin/Support routes.

Support token cannot call Admin routes.

247. Audit Integrity
Privileged financial/security/system actions require audit where specified.

248. Audit Required Fields
actor
target
action
before
after
reason
timestamp
correlation
as applicable.

249. Audit in Same Transaction
Where audit is required for correctness of a privileged DB mutation:

business mutation
+
audit
commit together.

250. Audit Failure
If required audit cannot be written:

critical transaction fails
251. Audit Immutability
Audit records are append-only.

252. Immutable Record Classes
Append-only/immutable under normal app behavior:

ledger
audit
trade executions
KYC review history
Challenge review history
payout review history
provider receipts/evidence
financial corrections
253. Correction Principle
Correct with:

new compensating/correction record
not history rewrite.

254. Provider Receipt Integrity
Important provider evidence retains:

provider reference
event ID
normalized state
timestamps
payload hash/raw-safe reference where needed
255. Provider Webhook Replay
Duplicate provider webhook:

no duplicate state transition
no duplicate money
256. Provider Event Ordering
Late old provider event cannot move state backward.

257. Provider Unknown Result
Unknown external state creates reconciliation requirement.

Do not guess success/failure.

258. Reconciliation
Reconciliation is a first-class subsystem.

259. Reconciliation Domains
At minimum:

Payments
Payouts
Ledger vs Balance
Affiliate Commission
Engine Positions
Pending Orders
Risk State
Provider Operations
Outbox
Scaling
Challenge Phase Progression
KYC → Funded gate
Competition Prize fulfillment
Notifications/Certificates where important
260. Reconciliation Principle
Compare:

authoritative source A
↔ authoritative/projection source B
and classify mismatch.

261. No Silent Auto-Repair
Automated repair only where:

deterministic
rebuildable
no business judgment
no irreversible external side effect
262. Safe Auto-Repair Examples
Potentially safe:

rebuild read projection from immutable source
requeue missing notification
requeue missing certificate
mark outbox published after verified delivery record
recompute derived aggregate
only when exact rule is defined.

263. Unsafe Auto-Repair Examples
Do not automatically:

send payout again
refund again
delete ledger mismatch
change KYC decision
change Challenge result
invent provider confirmation
manufacture scaling profit
264. Reconciliation Issue Record
Recommended:

id
scope
resourceId
checkType
expected
actual
difference
severity
detectedAt
status
resolutionType
resolvedAt
resolvedBy
evidence
265. Reconciliation Status
Recommended:

OPEN
INVESTIGATING
RESOLVED
IGNORED_FALSE_POSITIVE
266. Severity
Recommended:

LOW
MEDIUM
HIGH
CRITICAL
267. Critical Integrity Examples
possible duplicate payout
PAID without provider evidence
provider transfer exists twice
ledger/balance mismatch
two active Engine owners
Challenge/Funded purpose mix
non-real Competition participant paid
268. Payment Reconciliation
Check:

provider state
Payment state
ChallengeOrder state
Challenge/reset fulfillment
affiliate commission
refund
269. Payout Reconciliation
Check:

Payout state
reservation
ledger debit
provider transfer
fee
certificate
notification
scaling counter
270. Ledger Reconciliation
Check:

opening
+ credits
- debits
=
stored Balance
271. Engine Position Reconciliation
Compare durable:

open positions
pending orders
with Engine hydrated/hot state after restart.

272. Risk Reconciliation
Rebuild:

DailyReference
DailyFloor
HighestBalance
Static baseline
daily profit aggregates
consistency
scalping contribution
warning counts
from durable source where possible.

273. Scaling Reconciliation
Check:

baseline
level
cycle
target claim
forced settlement state
qualifying payout
PAID counter
review state
274. KYC/Funded Reconciliation
Detect:

Funded ACTIVE while KYC != APPROVED
KYC APPROVED + eligible lineage but duplicate Funded
275. Challenge Phase Reconciliation
Detect:

duplicate phase
phase skipped
next phase active without prior approval
Challenge PASSED without final review
276. Affiliate Reconciliation
Check:

eligible attributed confirmed purchases
earned commissions
reversals
payouts
available amount
277. Competition Reconciliation
Check:

entry
Competition TradingAccount
participant type
final rank
DQ
PrizeAward
real payout eligibility
278. Outbox Reconciliation
Detect domain state requiring event but missing/stuck outbox.

Prefer transaction design that prevents missing event.

279. Provider Reconciliation
Use provider query/reference.

Do not infer from local timeout alone.

280. Reconciliation Frequency
Use a mix of:

event-driven immediate checks
startup checks
periodic targeted checks
periodic full integrity scans
Exact cadence is operational configuration.

281. Startup Reconciliation
Before service READY, reconcile required state.

282. Engine Startup Gate
Trading Engine not READY until critical:

account state
positions
orders
risk
market data
ownership
are reconciled.

283. Worker Startup
Worker may resume pending provider/outbox operations idempotently.

284. Migration Integrity
Database migrations can break invariants if handled carelessly.

285. Migration Rules
Use:

expand
backfill
verify
switch
contract
for risky schema evolution.

286. Do Not Edit Applied Production Migration
Create new migration.

287. Backfill Idempotency
Backfill can restart without duplicating/corrupting data.

288. Backfill Validation
After backfill:

count
checksum/aggregate
constraint validation
reconciliation
289. Adding NOT NULL
For large tables:

add nullable
backfill
validate
add constraint
or safe DB-specific equivalent.

290. Adding Unique Constraint
First detect/resolve existing duplicates through explicit migration process.

Do not let deployment fail unpredictably in production.

291. Destructive Migration
Requires:

backup
restore plan
data impact analysis
approval
292. Backup Integrity
Backup is incomplete until restore has been tested.

293. PITR
Production PostgreSQL should use point-in-time recovery where supported.

294. Restore Reconciliation
After restore:

ledger/balance
payment/payout provider state
Engine durable state
outbox
scaling
must reconcile.

295. External State After DB Restore
Important:

provider may contain transfers that occurred after restored DB timestamp
Never resume outbound sends before provider reconciliation.

296. Restore Safe Mode
After major restore:

disable risky external financial sends/trading as needed
→ reconcile
→ reopen safely
Exact operational runbook belongs in Incident/Deployment docs.

297. Cross-Process Races
Must explicitly test.

298. Race — Trade vs Payout
new trade
vs
payout request
299. Race — Scaling Target vs Late Command
target claim
vs
order/close/modify command
300. Race — Duplicate Breach Ticks
two ticks cause same breach
301. Race — Admin Debit vs Market Tick
Admin Balance debit changes Equity/risk while Engine is processing market state.

Must re-synchronize/risk-evaluate.

302. Race — Engine Restart During Liquidation
Breach/scaling close-all operation resumes safely.

303. Race — Payout PAID vs Provider Webhook Duplicate
One ledger debit/counter/certificate.

304. Race — Refund vs Affiliate Payout
Cannot withdraw commission that became reversed.

305. Race — Coupon Final Use
Usage cap not exceeded.

306. Race — Challenge Review Double Click
One next phase.

307. Race — KYC Approval Double Click
One Funded transition.

308. Race — Competition Final Slot
Capacity not exceeded.

309. Race — Competition Finalize Double Click
One winner/prize fulfillment set.

310. Race — Support Ticket Claim
One owner.

311. Cross-Process Lock Protocol
Must be defined before production for operations spanning:

API durable state
+
Engine hot trading ownership
312. Required Protocol Properties
Must provide:

account identity
operation identity
lock reason
lock generation / fence
owner
acknowledgement
timeout policy
recovery policy
durable reconciliation
The exact mechanism remains TBD.

313. Lock Reasons
Possible semantic reasons:

PAYOUT
BREACH
SCALING_TARGET
ADMIN_ADJUSTMENT
EMERGENCY
RECONCILIATION
These are semantic states, not an endorsement of one protocol.

314. Fencing
A stale process must not regain ability to commit merely because its local lock object still exists.

315. Lock Timeout
Timeout cannot automatically mean:

safe to trade
if ownership/outcome is uncertain.

Reconcile first.

316. Lock Recovery
After crash:

read durable intended state
query Engine ownership/state
reconcile
317. No Distributed Transaction Across Provider
Do not attempt 2PC with blockchain/external provider.

Use:

durable operation
idempotency
state machine
reconciliation
318. Exactly-Once Reality
Across distributed systems, design for:

at-least-once delivery
+
idempotent effect
rather than assuming exactly-once transport.

319. Invariant Registry
Maintain a canonical integrity registry in docs/tests.

Recommended fields:

Invariant ID
Description
Owner
Enforcement Layer
Database Constraint?
Lock?
Idempotency?
Reconciliation Check?
Severity
Tests
320. Example Integrity IDs
INT-PAYMENT-001
INT-PAYOUT-001
INT-TRADE-001
INT-RISK-001
INT-SCALE-001
INT-KYC-001
INT-AFF-001
INT-COMP-001
INT-LEDGER-001
321. INT-LEDGER-001
No committed TradingAccount Balance mutation without traceable financial source.
Enforce with:

application use cases
ledger design
restricted repository access
reconciliation
tests
322. INT-PAYOUT-001
At most one active payout per FundedAccount.
Enforce with:

partial unique index
transaction
application validation
323. INT-PAYOUT-002
Submitted payout destination is immutable.
324. INT-PAYOUT-003
One logical provider transfer at most once.
325. INT-PAYMENT-001
One paid/free Challenge order creates one Challenge lineage.
326. INT-TRADE-001
One client command cannot create duplicate execution.
327. INT-TRADE-002
Position remaining quantity cannot become negative.
328. INT-TRADE-003
Challenge cannot exceed 10 simultaneous open positions.
329. INT-RISK-001
One breach operation per account terminal breach event.
330. INT-SCALE-001
One scaling target claim per generation/cycle.
331. INT-SCALE-002
Scaling payout counter increments only on PAID qualifying payout.
332. INT-KYC-001
Funded activation requires KYC APPROVED.
333. INT-AFF-001
One eligible Challenge purchase earns one commission effect.
334. INT-COMP-001
Non-real Competition participant can never receive a real prize payout.
335. Integrity Test Levels
Every critical invariant should have:

unit
integration
concurrency
failure/restart
reconciliation
coverage where applicable.

336. Property-Based Tests
Useful for:

money arithmetic
state transitions
position quantities
ledger reconciliation
risk thresholds
sequence/ordering
337. Fault Injection
Test crashes at boundaries:

before transaction
after lock
after state mutation before commit
after commit before response
after provider call before DB update
during liquidation
during finalization
338. Retry Tests
Every idempotent operation should be intentionally retried.

339. Parallel Tests
Run two/many parallel requests for race-prone operations.

340. Database Constraint Tests
Attempt invalid raw/integration inserts where feasible and verify constraint rejection.

341. Reconciliation Tests
Deliberately corrupt rebuildable projection and verify mismatch detection/rebuild.

342. Immutable History Tests
Verify normal repositories expose no update/delete for immutable records.

343. Payment Tests
duplicate webhook
out-of-order webhook
poll + webhook
CONFIRMED twice
challenge fulfillment once
344. Payout Tests
parallel requests
double approval
double send
provider timeout
duplicate PAID
forfeiture
wallet immutability
345. Trade Tests
duplicate command
cancel vs trigger
close vs SL
two partial closes
11th position
restart
346. Risk Tests
duplicate breach
midnight reset race
restart below floor
admin adjustment re-evaluation
347. Scaling Tests
two crossing ticks
late trade command
restart at target
duplicate PAID
2/2 review once
overshoot
shortfall unresolved
348. KYC Tests
resubmission version
stale review
double approve
Funded one-time activation
349. Affiliate Tests
duplicate earning
refund reversal
payout race
350. Competition Tests
duplicate registration
final capacity race
threshold start race
finalize twice
test participant prize block
351. Outbox Tests
business commit + worker crash
publish twice
consumer dedupe
stuck event
352. Migration Tests
Run:

fresh migration
upgrade migration
backfill
re-run safe backfill
constraint validation
rollback/restore where applicable
353. Integrity CI
Critical integrity integration tests block merge.

354. Integrity Load Tests
Concurrency invariants must hold under load, not only two-request unit tests.

355. Integrity Observability
Recommended metrics:

integrity_conflicts_total
idempotency_replays_total
idempotency_conflicts_total
db_deadlocks_total
optimistic_conflicts_total
reconciliation_issues_open
reconciliation_issues_critical
ledger_balance_mismatch_total
provider_unknown_operations
outbox_stuck_total
engine_ownership_conflicts_total
duplicate_provider_events_total
356. Metric Labels
Use low-cardinality:

domain
operation
invariant
severity
result
Do not label by user ID.

357. Structured Integrity Logs
Include:

correlationId
operationId
idempotencyKey hash/reference
aggregateId
version
lock/fence generation where relevant
result
conflict type
358. Alerting
Alert on:

critical reconciliation issue
possible duplicate payout/refund
ledger mismatch
two Engine owners
provider unknown operation aging
outbox backlog
repeated deadlocks
constraint violation spike
359. Integrity Dashboard
SUPER_ADMIN operational dashboard may show:

Open Critical Issues
Financial Reconciliation
Engine Ownership
Provider Unknowns
Outbox Backlog
Ledger Drift
Scaling Drift
Payment Fulfillment Drift
360. No Admin "Fix Everything"
Admin UI should present named repair actions only.

No generic:

force status
set balance
delete duplicate
mark reconciled without evidence
361. Repair Classification
Every repair should be classified:

REBUILD_PROJECTION
RETRY_SAFE_SIDE_EFFECT
COMPENSATING_CORRECTION
MANUAL_BUSINESS_DECISION
NO_ACTION_FALSE_POSITIVE
362. Rebuild Projection
Safe when immutable source truth is complete.

363. Retry Safe Side Effect
Examples:

certificate
notification
read-model job
not uncertain real-money send.

364. Compensating Correction
Used for wrong committed financial/business history where explicit correction policy exists.

365. Manual Business Decision
Used when source facts conflict and no deterministic rule chooses outcome.

366. Integrity Incident Evidence
Preserve:

detected invariant
affected resources
before state
current state
provider evidence
ledger evidence
timeline
actor/system
resolution
367. Data Retention
Integrity evidence retention follows underlying domain/legal retention.

Do not invent one global retention duration.

368. Security
Integrity mechanisms must not leak secrets.

369. Idempotency Key Privacy
Do not use raw sensitive token as idempotency key.

370. Lock Information
Do not expose internal fencing/ownership details to untrusted Trader clients.

371. Error Handling
Integrity conflict returns stable error.

Examples:

RESOURCE_VERSION_CONFLICT
IDEMPOTENCY_CONFLICT
ACTIVE_PAYOUT_EXISTS
ACCOUNT_LOCKED
STATE_CONFLICT
372. Retryability
Errors should indicate whether safe retry is possible where useful.

373. 409 Conflict
Use for state/version/idempotency conflicts where API contract chooses.

374. Do Not Turn Constraint Error Into 500
Map expected uniqueness/check violations to domain-safe errors.

375. Unknown Constraint Error
Log safely and fail closed.

376. Integrity Acceptance Criteria — General
Complete when:

critical state machines are explicit;

DB constraints back important invariants;

financial operations use durable idempotency;

critical multi-record writes use transactions;

immutable history is append-only;

reconciliation exists;

frontend cannot mutate authority fields.

377. Integrity Acceptance Criteria — Payment
Complete when:

duplicate provider events are harmless;

CONFIRMED is monotonic;

Challenge fulfillment occurs once;

affiliate commission occurs once;

mismatch never silently fulfills;

refund is idempotent.

378. Integrity Acceptance Criteria — Payout
Complete when:

one active payout exists per Funded account;

trade-vs-payout race is solved by authoritative coordination;

destination is immutable;

approved never exceeds requested;

final debit occurs once;

provider uncertainty does not blind-resend;

scaling counter increments once.

379. Integrity Acceptance Criteria — Trading
Complete when:

commands are idempotent;

one account has one active Engine owner;

position quantities cannot be double-consumed;

pending trigger executes once;

11th Challenge position cannot open;

close-all is idempotent;

restart reconciles.

380. Integrity Acceptance Criteria — Risk
Complete when:

daily state initializes correctly;

midnight reset is once per broker day;

highest Balance does not decrease;

one breach owner liquidates;

aggregate projections rebuild from source;

restart detects already-breached state.

381. Integrity Acceptance Criteria — Scaling
Complete when:

target claim is once per cycle;

late command cannot reopen exposure after lock;

forced settlement is restart-safe;

overshoot is explicit;

PAID counter is once;

2/2 review is once;

unresolved shortfall is not invented.

382. Integrity Acceptance Criteria — Ledger
Complete when:

no direct Balance mutation exists outside named financial operations;

immutable entries reconcile to stored Balance;

corrections are compensating;

currencies are separated;

duplicate financial source cannot post twice.

383. Integrity Acceptance Criteria — KYC
Complete when:

submission versions are immutable;

stale review is rejected;

duplicate approve is safe;

Funded cannot activate without APPROVED KYC;

approval retry cannot create duplicate Funded.

384. Integrity Acceptance Criteria — Affiliate
Complete when:

commission earning is unique;

historical rate is snapshotted;

refund reversal preserves history;

payout cannot consume reversed/unavailable commission.

385. Integrity Acceptance Criteria — Competition
Complete when:

registration uniqueness/capacity is DB-safe;

start/end/finalization are idempotent;

ranking is rebuildable;

test participants cannot receive real prize.

386. Integrity Acceptance Criteria — Outbox
Complete when:

state + outbox commit atomically;

publisher can retry;

consumers dedupe;

stuck events are visible;

no critical event is silently dropped.

387. Integrity Acceptance Criteria — Migration/Recovery
Complete when:

migrations preserve constraints;

backfills are restartable;

backup restore is tested;

restored DB reconciles external provider state before risky operations resume.

388. Explicit Non-Goals
Do not introduce without architecture approval:

distributed 2-phase commit with external providers
Kafka purely for "exactly once"
global Redis lock as sole financial guard
database query per market tick
generic Admin row editor
silent automatic money correction
hidden dual Engine ownership
frontend-owned idempotency only
389. Explicit TBDs
Current unresolved integrity implementation details:

exact API↔Engine cross-process trading-lock/fencing protocol
exact future Engine sharding/fencing implementation
exact per-asset/provider rounding rules
exact Challenge deadline-vs-final-trade precedence if still unresolved
exact simultaneous rare SL/TP ambiguity if provider data can produce it
exact scaling Equity-trigger settlement shortfall treatment
exact automatic reconciliation repair allowlist
390. AI / Codex Rule — Re-Read Under Lock
For critical mutation, do not trust pre-lock state.

Re-read authoritative state after acquiring consistency boundary.

391. AI / Codex Rule — No Check-Then-Act Race
If an invariant can be violated by concurrency, enforce with:

transaction
lock/version
DB constraint
idempotency
not only an if.

392. AI / Codex Rule — No Redis-Only Money Lock
Redis can coordinate, but PostgreSQL/domain/provider evidence must protect durable financial truth.

393. AI / Codex Rule — No Silent Repair
If immutable/source truth conflicts:

report reconciliation issue
unless deterministic repair is explicitly documented.

394. AI / Codex Rule — No Blind Provider Retry
Unknown real-money outcome:

reconcile
before retry.

395. AI / Codex Rule — No Direct Balance Edit
Every Balance mutation must have traceable financial source.

396. AI / Codex Rule — No State Backward From Late Event
Provider/worker events must respect current state machine.

397. AI / Codex Rule — No Browser Authority
Never trust browser-calculated:

P&L
Equity
eligibility
risk
status
provider confirmation
as authoritative.

398. AI / Codex Rule — Stop on Missing Cross-Process Semantics
If implementation requires trade/payout/scaling/admin coordination and the selected fencing protocol is not defined:

STOP
report the required guarantee
propose implementation options
do not silently invent a weak lock
399. Final Data Integrity Principle
Every critical PropFirm V2 mutation should be explainable as:

one authoritative owner
+
one explicit state transition
+
one concurrency boundary
+
one idempotent operation identity
+
database guardrails
+
immutable evidence
+
reconciliation
The goal is not merely:

"the happy path works"
The goal is:

retry works
double-click works
two requests race safely
worker crashes safely
provider times out safely
Engine restarts safely
database restores safely
late events do not corrupt state
financial history remains explainable
When uncertainty remains:

fail closed
preserve evidence
reconcile
do not invent money/state
PropFirm V2 integrity is considered correct only when the same logical action can be repeated, interrupted, raced and recovered without creating a second authoritative outcome.

400. Day 14 Challenge Lifecycle Integrity

`challenge_review_requests` is the immutable one-row-per-attempt request-time eligibility evidence.
Its attempt primary key prevents a second snapshot; application persistence has no update/delete
surface. Queue state stays on the attempt and Admin history stays in `challenge_reviews`.

Challenge lifecycle mutations serialize the exact Attempt, Phase, Challenge and TradingAccount in
one transaction. Expected `challenge_phase_attempts.version`, `challenges.version` and
`trading_accounts.version` values prevent review, progression, expiry and reset races from producing
two successful outcomes. `UNIQUE(challenges.challenge_order_id)` prevents duplicate creation;
`UNIQUE(challenge_id, phase_number)` prevents duplicate next phases; Admin review commands use the
`CHALLENGE_ADMIN_REVIEW` idempotency scope and reject changed-payload reuse.

Creation, review request, Admin decision, phase progression, expiry and authorized reset persist
their canonical Challenge events to `outbox_messages` in the same transaction. They do not publish,
deliver, close positions, settle trades or invent later-day risk/commerce/funded behavior. A reset
retains FAILED history and the base public number, while EXPIRED remains ineligible. Exact
execution/completion-versus-expiry precedence at the deadline remains a documented unresolved rule.

401. Day 16 Challenge Projection and Completion Integrity

Settled Challenge projections serialize on `trading_accounts` and use the execution ID as the
deterministic idempotency key. The stored fingerprint covers authoritative execution, position and
attempt evidence. A matching COMPLETED operation replays its stored result even after lifecycle
locking or terminal transition; changed evidence conflicts, and a new operation still requires an
ACTIVE lifecycle. Daily, profit and scalping rows commit together, with aggregate versions
incremented under the same account lock. Percentage projections are rounded to the physical
eight-decimal NUMERIC scale before their durable value and compliance/hold state are derived.

News logical identity combines account, economic event, canonical action and stable action ID.
`news_rule_events.event_key` is the durable replay guard. Account locking orders two distinct
actions as warning then breach. Warning evidence and `ChallengeNewsWarningIssued` share one
transaction; violation 2, RiskBreach and `RiskBreachClaimed` also share one transaction and the
unchanged lifecycle-wide breach key. The transaction primitive derives its rule IDs and
threshold/reference columns from a validated discriminated floor-risk or `NEWS-010` cause.

Completion takes the Day 14 lifecycle locks and cannot transition `BREACH_PROCESSING` or FAILED
state back to review. Current aggregates and durable terminal evidence are revalidated before the
immutable review snapshot and lifecycle mutations commit. The attempt primary key preserves the
first snapshot on replay. Required current daily and trailing risk rows are runtime-validated rather
than serialized as nullable evidence. An authoritative same-boundary new-breach timestamp can yield
the unresolved result without writes; live discovery/orchestration remains outside Day 16. No Day 16
migration, schema, journal, or snapshot change is required.

## Multi-account serialization

Every capacity transaction locks `users` first; `COUNT(*) ... FOR UPDATE` is not authority. Challenge
usage is open states plus awaiting quantities. Funded active states include `RESET_PENDING`. Singleton
limits enforce 1–10. Checkout, N orders/redemptions/attributions/Challenges/bootstrap/outbox commit or
roll back together. Each paid checkout has at most one Payment. Migration compatibility is data-only:
0013 backfills historical parents and Payment links once, then requires explicit checkout FKs, drops
the legacy Payment order authority and leaves no compatibility trigger installed.

## Authentication integrity

Email-verification and password-reset consumption lock the token row and update only a currently
usable, unconsumed hash. Verification resend supersedes earlier usable evidence. Password reset,
credential replacement, User token-version increment, Trader session revocation, security evidence,
and notification outbox fact commit in one PostgreSQL transaction.

Trader and Admin refresh operations retain current plus immediately previous hashes. A conditional
generation update gives concurrent CURRENT requests one winner; a stale loser cannot revoke the
winner. A later PREVIOUS replay revokes the affected family and records security evidence, while an
unrelated INVALID secret never revokes a valid family. Admin recovery-code consumption is a
conditional one-row update. Redis stores only short-lived one-time Admin pre-auth and reauth
coordination; durable session and principal authority remain PostgreSQL. Admin logout-all changes
only Admin token/session state and cannot revoke Trader sessions.

Support refresh now follows the same bounded PostgreSQL ordering model. Migration 0015 adds only the
two nullable immediately-previous evidence columns to `support_sessions`, producing 16 migrations
and no additional table. Support invalid-secret, stale-concurrent and genuine-later-replay outcomes
have the same isolation properties and write Support-specific security evidence.

Migration 0016 adds the dedicated `challenge_reset_orders` parent and the explicit
`payments.challenge_reset_order_id` relation, producing 17 migrations and 74 application tables.
One partial unique index serializes simultaneously valid reset orders per failed attempt; another
ensures one normal Challenge-reset Payment per reset order. The Payment relation CHECK requires the
single owner matching CHALLENGE_PURCHASE, CHALLENGE_RESET or FUNDED_RESET. Reset-order creation locks
the latest attempt, accepts FAILED only, preserves the failed row, snapshots settled attempt-only
ResetPnl and the computed USD price, and creates no replacement attempt before confirmed-payment
fulfillment.

## Day 29 Engine reconstruction integrity

The launch Engine owns all operational TradingAccounts only after acquiring its current-database
PostgreSQL advisory lock. Hydration is read-only and repeatable-read so account, position, pending
order, risk and event-sequence state cannot be assembled from different committed snapshots.
Rebuilt maps remain derived hot state; PostgreSQL remains restart authority.

Readiness fails closed for duplicate in-memory ownership, inconsistent Equity snapshots, missing or
wrong-version risk state, invalid live position volume, unresolved breach recovery, unavailable
PostgreSQL or unavailable fresh market prerequisites. Day 29 makes no corrective writes and does not
turn an incomplete recovery into ACTIVE state. Draining removes readiness before releasing the
ownership lock and discarding hot state.
