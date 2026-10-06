03 — Domain Model

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

Project: PropFirm V2
Document: 03-DOMAIN-MODEL.md
Status: Domain-model baseline
Depends on: 01-PRODUCT-REQUIREMENTS.md, 02-ARCHITECTURE.md
Purpose: Define business entities, aggregates, value objects, relationships, invariants, ownership and state models before database/API implementation.

1. Domain Modeling Goals

The domain model must make the following difficult to do incorrectly:

mix challenge and funded rules,

let UI state become authoritative,

mutate balances without a ledger/audit trail,

duplicate payment/payout transitions,

create multiple active owners of a trading account,

bypass challenge phase review,

bypass KYC before funded activation,

bypass funded-mode choice,

bypass scaling review,

allow invalid payout states,

create an 11th open position,

lose breach state after restart,

silently change immutable financial history.

The model favors explicit business concepts over generic CRUD records.

2. Modeling Style

Use tactical DDD concepts where useful:

Aggregate Root — controls invariants for a consistency boundary.

Entity — has identity and lifecycle.

Value Object — immutable semantic value.

Domain Service / Policy — rule spanning entities or requiring calculation.

Domain Event — fact that already happened.

Repository — persistence abstraction for aggregate needs.

Read Model — optimized query projection, not an aggregate.

Do not turn every table into an aggregate.

Do not model every implementation detail as a domain object.

3. Bounded Contexts / Domain Areas

Recommended business contexts:

Identity & Access
Trader Profile
Product Catalog
Challenge Lifecycle
Trading
Risk
Funded Lifecycle
Scaling
Payments
Payouts
Ledger / Finance
KYC
Affiliate
Coupons / Promotions
Competitions
Certificates
Notifications
Support
Transparency
Audit
Market / Economic Calendar

These are modular boundaries, not separate microservices.

4. High-Level Domain Map

User
├── TraderProfile
├── Sessions
├── KycCase
├── AffiliateProfile [optional]
├── ChallengePurchases
├── Challenges
├── FundedAccounts
├── CompetitionEntries
├── PayoutRequests
├── Certificates
├── Notifications
└── SupportTickets

ChallengeOrder
├── Payment
├── CouponUse OR AffiliateAttribution
└── on success → Challenge

Challenge
├── ChallengePhase 1..N
│   └── TradingAccount
│       ├── Orders
│       ├── Positions
│       ├── Trades
│       ├── RiskState
│       └── AccountEvents
└── final approval → KYC → FundedAccount

FundedAccount
├── FundedMode
├── TradingAccount
├── PayoutRequests
├── Reset [non-scaling only]
└── ScalingProgress [scaling mode only]

Competition
└── CompetitionEntry
    └── isolated TradingAccount

5. Identity & Access Context

5.1 User — Aggregate Root

Represents a platform user identity.

Core properties:

UserId
Email
EmailVerificationStatus
AccountStatus
CreatedAt
UpdatedAt

Associated data:

TraderProfile,

authentication credentials,

sessions,

security events,

optional affiliate profile.

Invariants:

normalized email must be unique.

a disabled/blocked user cannot authenticate normally.

password hash is never part of public domain DTOs.

role/permission state is server-authoritative.

User does not directly own financial balance.

5.2 TraderProfile — Entity / Profile Aggregate

Core properties:

UserId
FirstName
LastName
Country
MarketingConsent
TermsAcceptedAt
PrivacyAcceptedAt
RiskDisclosureAcceptedAt
CreatedAt
UpdatedAt

KYC-sensitive fields may be stored in the KYC context rather than duplicated here.

Recommended:

keep ordinary profile data separate from KYC document state,

do not expose KYC-sensitive fields to support agents unless required.

5.3 AdminIdentity

At launch there is exactly one admin account.

Conceptual properties:

AdminId
Email
DisplayName
Role = SUPER_ADMIN
TwoFactorEnabled
Status
CreatedAt

Important:

do not authorize by hardcoded email.

the one-admin rule is a product constraint, not an excuse for special-case code scattered everywhere.

Admin persistence is isolated from Trader and Support authentication. The Day 9 foundation is exactly `admin_identities`, `admin_credentials`, `admin_sessions` and `admin_totp_recovery_codes`; password hashing, TOTP verification/encryption and session-rotation behavior remain Auth application concerns.

5.4 SupportAgent

Separate support identity.

Core properties:

SupportAgentId
Email
DisplayName
Status
PresenceStatus
PermissionSet
CreatedAt

Support agent is not SUPER_ADMIN.

Day 10 establishes the Support identity persistence foundation with exactly
`support_agents`, `support_credentials`, `support_sessions` and
`support_agent_permissions`. Support remains a separate trust domain from Trader and
SUPER_ADMIN. Support teams and support-workspace persistence remain deferred; `team_id` is
nullable and has no foreign key until the real `support_teams` table is introduced later.

6. Authentication Supporting Entities

These belong to the auth/security model, not the trading domain.

Recommended entities:

Credential
Session
RefreshSession
EmailVerificationToken
PasswordResetToken
TwoFactorSecret
TrustedDevice [FUTURE — NOT IMPLEMENTED AT LAUNCH]
SecurityEvent

Detailed rules belong in 07-AUTH-SECURITY.md.

7. Product Catalog Context

7.1 ChallengeProduct — Aggregate Root

Represents a purchasable challenge configuration.

Core properties:

ChallengeProductId
ChallengeType       = ONE_STEP | TWO_STEP | THREE_STEP
AccountSize
BasePrice
Currency
Status
Version
CreatedAt
UpdatedAt

Canonical statuses:

ACTIVE
INACTIVE
RETIRED

ACTIVE products are available for new challenge purchases.

INACTIVE products are unavailable for new purchases, remain retained and may later be reactivated.

RETIRED products are permanently unavailable for new purchases and remain retained for historical references.

The current product ladder:

$1K
$2K
$4K
$8K
$16K
$32K
$64K
$128K
$256K
$512K

Price rule:

$1 per $1,000 account size

Recommended implementation:

Persist product versions/config snapshots so historical orders/challenges do not change when the catalog changes later.

7.2 ChallengePhaseTemplate

Defines phase-level requirements for a challenge product/version.

Properties:

PhaseNumber
ProfitTargetPercent
DurationDays
DailyLossPercent
MaxDrawdownPercent
ConsistencyPercent
RuleProfileId / RuleSnapshot

Phase counts:

1-Step → 1 phase
2-Step → 2 phases
3-Step → 3 phases

Profit targets are product requirements, not inferred dynamically.

8. Challenge Purchase Context

8.1 ChallengeOrder — Aggregate Root

Represents intent to purchase a challenge.

Core properties:

ChallengeOrderId
UserId
ChallengeProductSnapshot
BaseAmount
DiscountAmount
FinalAmount
Currency
CodeApplicationType
Status
CreatedAt
UpdatedAt

Canonical statuses:

CREATED
AWAITING_PAYMENT
PAYMENT_CONFIRMED
MISMATCH_REVIEW
COMPLETED
CANCELLED
EXPIRED
REFUNDED

A valid zero-dollar/free-coupon order ends as COMPLETED. FREE_COMPLETED is not a separate ChallengeOrder state.

These are ChallengeOrder states. Payment-provider and Payment-record states remain separate.

Invariants:

one purchase uses either a Coupon or Affiliate code, never both.

FinalAmount >= 0.

a valid 100% coupon can produce FinalAmount = 0.

a paid order cannot create the challenge until payment is CONFIRMED.

challenge creation from an order must be idempotent.

8.2 AppliedPromotion — Value Object

Represents the immutable checkout result.

Variants:

None
CouponApplication
AffiliateCodeApplication

Do not store only the raw code string without the resolved attribution/config snapshot needed for audit.

9. Coupon Context

9.1 Coupon — Aggregate Root

Properties:

CouponId
Code
DiscountType = PERCENTAGE | FIXED
DiscountValue
MinimumPurchaseAmount?
Active
StartsAt?
ExpiresAt?
GlobalUsageLimit?
PerUserReusePolicy
EligibleChallengeTypes
EligibleAccountSizes
CreatedAt
UpdatedAt

Invariants:

code unique platform-wide within coupon namespace.

percentage discount has no monetary cap.

discount result cannot make order amount negative.

100% discount is valid.

checkout must satisfy applicability and minimum purchase rules.

usage count is concurrency-safe.

9.2 CouponRedemption — Entity / Immutable Usage Record

Properties:

CouponRedemptionId
CouponId
UserId
ChallengeOrderId
DiscountAmount
RedeemedAt

This should survive later coupon edits/deactivation.

10. Affiliate Context

10.1 AffiliateProfile — Aggregate Root

Properties:

AffiliateId
UserId
AffiliateCode
Status
IndividualCommissionOverride?
AttributedPurchaseCount
CreatedAt
UpdatedAt

Invariants:

affiliate code unique platform-wide.

self-referral allowed.

user ownership is not permanent.

attribution is per purchase.

10.2 AffiliateAttribution — Entity / Immutable Attribution

Properties:

AffiliateAttributionId
AffiliateId
ChallengeOrderId
BuyerUserId
CodeUsed
AttributedAt

A challenge order has:

0 or 1 affiliate attribution

when no coupon is applied.

10.3 AffiliateCommission — Aggregate / Financial Record

Properties:

AffiliateCommissionId
AffiliateId
ChallengeOrderId
Rate
CommissionAmount
Status
CreatedAt
ReversedAt?

Suggested statuses:

PENDING
EARNED
REVERSED
PAID

Recommended recognition:

Payment CONFIRMED
AND Challenge CREATED
→ EARNED

Refund/reversal reverses related commission.

10.4 AffiliateTierPolicy

Pure policy based on lifetime qualifying confirmed challenge purchases:
- 1–50    → 10%
- 51–200  → 15%
- 201–500 → 25%
- 501+    → 35%

Individual admin override is a FULL REPLACEMENT RATE and supersedes tier default for applicable calculations while active.
Example: Tier 15%, Override 22% -> Effective 22% (NOT 15% + 22%).

Historical commissions keep their original rate snapshot.
Refund uses immutable compensating reversal.

10.5 Day 17 Commerce Implementation Boundary

Day 17 persists Coupon ownership and immutable redemptions in `coupons`,
`coupon_challenge_types`, `coupon_account_sizes` and `coupon_redemptions`. Affiliate identity and
per-purchase attribution live in `affiliate_profiles`, `affiliate_codes` and
`affiliate_attributions`; `affiliate_commissions` is persistence foundation only. Attribution does
not snapshot a commission rate, increment the qualifying count, or create a commission. The rate is
snapshotted later at commission recognition.

Paid orders start in `CREATED` because Day 17 establishes no provider payment instructions. Public
order identity is a distinct opaque UUID-style value, not a sequential counter. A valid zero-dollar
Coupon order is `COMPLETED` and invokes the existing Day 14 Challenge creation primitive in the same
PostgreSQL transaction as order creation, Coupon redemption, usage increment and outbox writes. It
creates no Payment or ledger rows.

Unresolved items preserved as TBD:
- Does a refunded purchase reduce lifetime tier count? (TBD)
- Recovery treatment when commission was already PAID before source refund? (TBD)

11. Challenge Context

11.1 Challenge — Aggregate Root

Represents one purchased challenge lifecycle.

Properties:

ChallengeId
UserId
ChallengeOrderId
ChallengeType
OriginalAccountSize
ProductVersion
CurrentPhaseNumber
Status
CreatedAt
CompletedAt?
FailedAt?

Canonical high-level statuses:

PENDING_ACTIVATION
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

PAYMENT_PENDING is not a Challenge state.

A Challenge is created only from a ChallengeOrder whose status is COMPLETED. For paid orders, Payment CONFIRMED precedes the order's transition to COMPLETED but is not itself sufficient Challenge creation authority. A valid zero-dollar order likewise authorizes creation only after the ChallengeOrder reaches COMPLETED.

A Challenge owns phase sequencing.

Invariants:

only configured number of phases may exist.

later phase cannot activate before previous phase approval.

no automatic phase progression.

final challenge cannot become PASSED before final admin approval.

failed challenge history remains immutable/readable.

reset creates/restarts the allowed phase according to reset policy, not by editing historical trades.

11.2 ChallengePhase — Entity

ChallengePhase is the logical phase. Timed trading incarnation and reset state belongs to its current ChallengePhaseAttempt.

Properties:

ChallengePhaseId
ChallengeId
PhaseNumber
CurrentTradingAccountId? [derived from the current attempt]
RuleSnapshot
ProfitTargetPercent
CurrentStartedAt? [derived from the current attempt]
CurrentDeadlineAt? [derived from the current attempt]
Status
ReviewStatus
CurrentCompletedAt? [derived from the current attempt]
CurrentFailedAt? [derived from the current attempt]

Canonical states:

PENDING
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

PAYMENT_PENDING and RESET are not ChallengePhase states.

Invariants:

duration = 30 days from activation.

phase expiration is automatic when deadline reached without successful completion.

Deadline expiry produces EXPIRED, not FAILED.

FAILED remains the terminal failure state for a qualifying breach or Admin rejection.

phase cannot pass solely because numerical target was reached.

review is required for every phase.

Any equivalent ChallengePhase trading-account, timing, completion or failure property is a current-attempt view. It is not independent persistence truth, and Day 7 does not alter the physical `challenge_phases` table.

11.2A ChallengePhaseAttempt — Entity

Represents one isolated timed trading incarnation of a logical ChallengePhase, including each reset.

Authoritative properties:

ChallengePhaseAttemptId
ChallengePhaseId
TradingAccountId
AttemptNumber
PublicAccountId
BasePublicNumber
StartedAt?
DeadlineAt?
CompletedAt?
FailedAt?
FailureReason?
Status

Canonical states:

PENDING
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

`PAYMENT_PENDING` and `PENDING_ACTIVATION` are not ChallengePhaseAttempt states. Attempt state follows the ChallengePhase lifecycle.

Each attempt owns exactly one unique Challenge-purpose TradingAccount. Transactional creation later validates that the TradingAccount purpose is `CHALLENGE` and that its user matches the Challenge owner.

`TradingAccount.PublicAccountId` is the canonical live trading-account identifier. `ChallengePhaseAttempt.PublicAccountId` is an immutable lineage copy and must equal it at attempt creation. `BasePublicNumber` is positive and is allocated by a sequence or atomic allocator, never `MAX()+1`.

Attempt 1 uses the base public ID. Attempt 2 persists suffix `-R1`, attempt 3 persists `-R2`, and later resets continue the same rule. Previous attempts remain historical lineage.

11.3 ChallengeReview — Entity / Decision Record

Properties:

ChallengeReviewId
ChallengePhaseAttemptId
AdminId
Decision = APPROVE | HOLD | REJECT
Reason
Notes?
AutomaticEligibilitySnapshot
CreatedAt

Do not overwrite old review history.

If multiple review actions occur, preserve each decision event/history.

Each decision applies to one specific ChallengePhaseAttempt: the timed trading incarnation/reset lineage whose eligibility, risk and trading evidence was reviewed. It does not attach to the logical ChallengePhase, and dual phase/attempt ownership is forbidden.

Challenge review physical persistence is implemented in Day 10 as append-oriented history owned
only by `ChallengePhaseAttempt`. Current operational state remains on
`challenge_phase_attempts.status`; the persistence slice does not implement review service logic or
database append-only triggers.

12. Trading Account Model

12.1 TradingAccount — Aggregate Root for Trade State

A common trading container used by:

challenge phases,

funded accounts,

competition entries.

Properties:

TradingAccountId
UserId
PublicAccountId
AccountPurpose
LifecycleOwnerReference? [introduced later through an explicit lifecycle link; not a Day 6 trading_accounts column]
Currency
StartingBalance
Balance
Equity
FloatingPnl
RealizedPnl
Status
OpenedAt
ClosedAt?
RuleProfileSnapshot

AccountPurpose:

CHALLENGE
FUNDED
COMPETITION

The later lifecycle-owner link points to:

ChallengePhaseId,

FundedAccountId,

CompetitionEntryId.

Day 6 persists only UserId and AccountPurpose for ownership-related TradingAccount state. It does not add a generic trading_account_owners table or polymorphic owner_type/owner_id/reference_type/reference_id columns.

Lifecycle ownership is introduced later through explicit one-to-one links:

CHALLENGE → challenge_phase_attempts.trading_account_id → TradingAccountId

FUNDED → funded_account_instances.trading_account_id → TradingAccountId

COMPETITION → competition_entries.trading_account_id → TradingAccountId

Each lifecycle link is unique and enforces one-to-one cardinality only. For the Day 7 Challenge link, transactional domain logic later validates `purpose = 'CHALLENGE'` and matching Challenge/TradingAccount user ownership; no trigger or polymorphic owner is introduced. The Day 6 slice does not alter already-merged Day 5 tables.

Invariants:

trading account has exactly one business purpose.

a trading account cannot simultaneously belong to challenge and funded lifecycles.

only Engine settles trading state.

balance changes caused by non-trade admin/financial operations require ledger-backed adjustment.

FAILED/LOCKED accounts reject new trading commands.

13. Trading Account Status

Canonical states:

PENDING
ACTIVE
LOCKED
BREACH_PROCESSING
FAILED
CLOSED
ARCHIVED

LOCKED is a general execution lock.

Domain-specific reason should be stored separately:

PAYOUT_TARGET_REACHED
SCALING_REVIEW
ADMIN_HOLD
FEED_SAFETY
BREACH_PROCESSING
OTHER

Avoid encoding every reason as a new global status.

Launch TradingAccount currency is USD only. BTC and USDT remain payment/payout assets and are not trading-account denominations.

14. Trading Order Context

14.1 Order — Entity

Properties:

OrderId
TradingAccountId
ClientCommandId
OrderType
Side
Symbol
RequestedVolume
RequestedPrice?
StopLoss?
TakeProfit?
Status
CreatedAt
ActivatedAt?
CancelledAt?

Order types:

MARKET
LIMIT
STOP

Order sides:

BUY
SELL

Canonical Day 6 order states:

PENDING
ACCEPTED
TRIGGERED
FILLED
CANCELLED
REJECTED
EXPIRED

PARTIALLY_FILLED is not supported in Day 6. Partial order fills are deferred until a selected execution model explicitly supports them and require a later canonical change and migration. This does not affect PARTIAL_CLOSE of an existing position.

Persistence invariants:

RequestedVolume > 0.

MARKET requires RequestedPrice absent.

LIMIT and STOP require RequestedPrice > 0.

StopLoss and TakeProfit are absent or > 0.

Version >= 0.

Status/timestamp cross-field consistency is deferred to the later order state machine and Engine transaction.

15. Position — Entity

Properties:

PositionId
TradingAccountId
Symbol
Side
Volume
EntryPrice
StopLoss?
TakeProfit?
OpenedAt
Status
CurrentMarkPrice
FloatingPnl

Status:

OPEN
CLOSING
CLOSED

Side:

BUY
SELL

Invariants:

challenge account may have maximum 10 OPEN positions.

open-position count is authoritative in Engine.

SL/TP are optional.

position mutation follows validated execution rules.

InitialVolume > 0.

OpenVolume >= 0 and OpenVolume <= InitialVolume.

EntryPrice > 0.

StopLoss and TakeProfit are absent or > 0.

Version >= 0.

CLOSED requires OpenVolume = 0 and ClosedAt present.

Generic TradingAccount persistence permits multiple positions for the same symbol. Challenge hedging prohibition remains an Engine/domain risk rule and is not generic position uniqueness.

16. TradeExecution — Immutable Entity

Represents a fill/execution.

Properties:

ExecutionId
OrderId?
PositionId?
TradingAccountId
Symbol
Side
ExecutionType
Volume
Price
RealizedPnl?
ProviderReference?
ExecutedAt

Canonical Day 6 execution types:

OPEN
CLOSE
PARTIAL_CLOSE
SL
TP
LIQUIDATION
PENDING_TRIGGER

ADMIN_CORRECTION is not a Day 6 execution type. It remains deferred until correction behavior is explicitly designed.

Canonical execution side:

BUY
SELL

Canonical non-null slippage categories:

MARKET
STOP_TRIGGER
STOP_LOSS
TAKE_PROFIT

TradingAccountId is mandatory. OrderId and PositionId are independently optional; Day 6 adds no execution-type-specific relation CHECK. The later Engine/execution state machine enforces valid reference combinations.

Volume and execution price are > 0. Optional provider/effective/base prices are > 0 when present. Spread markup points are >= 0. Slippage points, commission, swap, gross realized P&L and net realized P&L are signed.

Provider and ProviderReference remain optional. Day 6 adds no provider-reference uniqueness because no concrete trading-provider uniqueness guarantee has been selected.

Executions are immutable facts.

Corrections should create correction records, not silently rewrite execution history.

Day 6 adds no PostgreSQL immutability trigger or privilege/grant model. Physical role/grant enforcement is deferred until dedicated database roles are introduced; persistence/API surfaces must not expose execution update/delete operations.

17. AccountEvent — Immutable Entity

Append-only, account-scoped operational history used for user/admin account timelines and recovery/read models.

Non-exhaustive event-type examples:

ACCOUNT_ACTIVATED
ORDER_REJECTED
POSITION_OPENED
POSITION_CLOSED
DAILY_REFERENCE_RESET
WARNING_ISSUED
BREACH_DETECTED
ACCOUNT_FAILED
PAYOUT_LOCKED
PAYOUT_COMPLETED
SCALE_APPROVED
BALANCE_ADJUSTED

The event type is intentionally extensible rather than a closed registry. Sequence is account-local, monotonically increasing, permits gaps, and is allocated within the serialized account/Engine transaction without `MAX(sequence)+1`. It is not a business idempotency key.

Payload is a versioned application-contract envelope validated at the contracts/Zod boundary. Day 7 does not model source, category or payload version as separate physical columns.

This is not a substitute for outbox messages, the financial ledger, audit records, trade executions or current risk state.

18. Trading Value Objects

Recommended:

Symbol
Money
Price
Volume
Percentage
Leverage
Spread
TickSize
TickValue
ContractSize
TradingDay
BrokerTimestamp
OrderSide
PositionSide
AccountPurpose

Each should enforce semantic validity.

Examples:

Percentage cannot represent NaN.

Volume must be positive.

Price must be positive where required.

Money uses Decimal, not JS float.

19. Money — Value Object

Conceptual fields:

amount: Decimal
currency: CurrencyCode

Rules:

immutable.

exact decimal operations.

cannot combine different currencies without explicit conversion.

serialization is string-safe.

20. AccountBalanceSnapshot — Value Object

Used for deterministic risk/reconciliation calculations.

balance
equity
floatingPnl
realizedPnl
capturedAt
sequence/version

Do not use browser-reported snapshots as authoritative input.

21. Risk Context

Risk uses account state + immutable rule snapshot.

Recommended domain concepts:

RiskProfile
RiskState
DailyLossState
TrailingDrawdownState
StaticDrawdownState
ViolationState
Warning
Breach

22. RiskProfile — Value Object / Snapshot

For challenge account:

dailyLossPercent = 2%
maxDrawdownPercent = 4%
maxDrawdownType = TRAILING_BALANCE_REFERENCE
maxOpenPositions = 10
consistencyPercent = 40% (current v2; purchased v1 remains 50%)
Historical scalping contract only: scalpingProfitPercentLimit = 20%
minimumNonScalpHold = 5 minutes
newsRestriction = enabled

For funded:

staticMaxDrawdownPercent = 2%
challengeTradingRestrictions = disabled

Competition profile is competition-specific.

Rule profile is snapshotted per active account/phase so later admin configuration changes do not silently rewrite an existing account’s contract unless an explicit migration policy says so.

23. DailyLossState

Properties:

TradingDay
ReferenceBalance
ReferenceEquity
DailyReference
DailyLossPercent
DailyLossFloor
CapturedAt

TradingDay is the broker/MT5 server calendar day beginning at 00:00 broker/server time. It is not a UTC date, user-timezone date, API-server date, browser date or fixed-offset date; broker DST applies. Instant timestamps remain UTC.

Formula:

On Day 1 of account creation/activation (prior to the first 00:00 broker server reset):
DailyReference = StartingBalance
DailyLossFloor = StartingBalance × 0.98

This remains until the first broker-server 00:00; afterward at each 00:00 reset:
DailyReference = EOD closed balance (new one-step mode)
DailyLossFloor = DailyReference × 98%

Breach:

LIVE EQUITY <= DailyLossFloor

24. TrailingDrawdownState

Challenge only.

Properties:

HighestBalance
DrawdownPercent = 4%
CurrentFloor
UpdatedAt

Formula:

CurrentFloor = HighestBalance × 96%

Rules:

highest balance only moves upward.

floor never moves backward.

breach uses LIVE EQUITY.

inclusive boundary.

25. StaticDrawdownState

Funded.

Properties:

ReferenceBalance
DrawdownPercent = 2%
Floor

Formula:

Floor = ReferenceBalance × 98%

For non-scaling funded:

ReferenceBalance = original funded starting balance

For scaling funded:

ReferenceBalance = current approved scaling level baseline

Within a level, reference does not trail.

26. RiskBreach — Durable Aggregate / Preserved Failure Evidence

Properties:

RiskBreachId
TradingAccountId
RuleType
Threshold
ObservedBalance
ObservedEquity
ObservedPriceContext?
DetectedAt
EngineSequence?
Status
FailureAccountState

Potential rule types:

DAILY_LOSS
MAX_DRAWDOWN
FUNDED_STATIC_DRAWDOWN
NEWS_SECOND_VIOLATION
OTHER_EXPLICIT_RULE

Invariants:

one qualifying breach transition must be idempotent.

duplicate ticks cannot create duplicate failure/liquidation.

breach record survives Engine restart.

For the Day 8 persistence boundary, breach claim/evidence fields are append-oriented and the original evidence is never deleted. Guarded processing may later change only lifecycle state such as status/finalization time. `LifecycleVersion` is the application-supplied TradingAccount lifecycle generation/version and is at least 1; it prevents breach evidence/idempotency from crossing logical account lifecycles or reset generations.

Day 8 does not define a breach-correction use case or correction record. A future canonically locked correction/audit workflow may mark a breach `CORRECTED` without erasing its original evidence.

27. Warning / Violation Model

27.1 RuleViolation

Properties:

ViolationId
TradingAccountId
RuleType
OccurrenceNumber
Evidence
OccurredAt
Disposition

For challenge news:

1st violation → WARNING
2nd violation → BREACH

Do not model warning count as an unstructured JSON counter only.

Day 8 stores warning history in `risk_warnings` and each logical news occurrence in `news_rule_events`. The first occurrence is `WARNING`, the second is `BREACH`, and duplicate handling of the same underlying action must reuse/conflict on its opaque event key rather than create another occurrence. A warning remains historical evidence after an application-owned clear transition.

28. News Rule Domain Objects

Recommended:

EconomicEvent
EconomicEventOverride
NewsSymbolMapping
RestrictedNewsWindow

Only `EconomicEvent` receives Day 8 persistence. `EconomicEventOverride` and `NewsSymbolMapping` remain deferred Admin-controlled domains.

EconomicEvent:

EconomicEventId
ProviderEventId
Currency
Impact
ScheduledAt
Title
Source

The persisted EconomicEvent is a mutable normalized provider projection. Provider corrections may update normalized event fields but must not rewrite already-recorded news-rule occurrences.

Only HIGH impact is restricted.

RestrictedNewsWindow:

start = event time - 5 minutes
end   = event time + 5 minutes

Affected symbol policy:

currency-containing Forex symbols,

admin-maintained related metal/index mappings.

29. Scalping Domain Policy

A trade is scalping when:

HoldingDuration < 5 minutes

A trade held for exactly 5:00 minutes or more is non-scalping.

Domain policy calculates:

ScalpingProfitPercent
= RealizedNetProfitFromScalpingTrades / TotalRealizedNetProfit × 100

Evaluate only when total net profit is positive.

When TotalRealizedNetProfit <= 0, ScalpingProfitPercent is undefined and represented as null. Scalping realized net profit and total net profit remain signed. When the denominator is positive, the percentage is required but may be negative or greater than 100; PostgreSQL does not clamp it or enforce the formula.

Scalping Enforcement & Dilution Gate:

Historical scalping contract only: At phase target eligibility review (and during EOD accounting), if ScalpingProfitPercent > 20%, the trader receives a notification and keeps the phase active, continuing to trade until the ratio is diluted to <= 20% before phase advancement can be approved.

There is NO scalping-only account breach or failure.

30. Consistency Domain Policy

Challenge-only.

Inputs:

Daily realized net P&L grouped by broker trading day

Calculation:

HighestProfitableDayProfit
TotalNetProfit

ConsistencyPercent
= HighestProfitableDayProfit / TotalNetProfit × 100

TotalNetProfit remains signed and HighestProfitableDayProfit is non-negative. When TotalNetProfit <= 0, ConsistencyPercent is undefined and represented as null. When TotalNetProfit > 0, it is present and non-negative but is not capped at 100. PostgreSQL does not enforce the formula.

Compliant:

<= purchased limit (40% v2; 50% v1)

Use broker-server trading day.

31. Funded Lifecycle Context

31.1 FundedAccount — Aggregate Root

Represents funded business lifecycle, separate from generic TradingAccount.

Properties:

FundedAccountId
UserId
SourceChallengeId
FundedMode
OriginalFundedSize
CurrentFundedSize
Status
ActivatedAt
FailedAt?

Funded mode:

NON_SCALING
SCALING

Invariants:

mode chosen before trading begins.

mode is permanent.

the funded lineage is created only after final Challenge approval and KYC approval.

the new lineage begins with null mode and `PENDING_MODE_SELECTION`.

funded size initially equals passed challenge size.

funded account has no expiry.

challenge restrictions do not automatically apply.

32. Funded Account States

Persisted `funded_accounts` states:

PENDING_MODE_SELECTION
PENDING_ACTIVATION
ACTIVE
PAYOUT_LOCKED
SCALING_REVIEW
HELD
FAILED
RESET_PENDING
CLOSED

`PENDING_KYC` is not a persisted funded-account state. Before KYC approval there is no
`funded_accounts` row.

Not every state applies to both modes.

Examples:

SCALING_REVIEW applies only to Scaling mode.

RESET_PENDING applies only to Non-Scaling mode.

33. FundedModeSelection — Immutable Decision

Properties:

FundedAccountId
Mode
SelectedAt
UserId

Once confirmed and funded trading begins:

cannot change

Do not model this as freely editable settings.

34. Non-Scaling Funded Policy

Properties/concepts:

OriginalBaseline
StaticDrawdownFloor
PayoutBaseline
ResetEligibility

Rules:

PayoutBaseline = Original Funded Starting Balance
Static DD Reference = Original Funded Starting Balance

Both remain anchored after payouts.

Reset:

allowed after funded breach
price = 1.5% of funded account size
restart from beginning

35. FundedReset — Aggregate / Transaction Record

Only Non-Scaling.

This record is created by Day 13 financial persistence. Its payment relationship is explicit and
one-way: `Payment.fundedResetId` references the reset. `FundedReset` has no `paymentId`, avoiding a
circular insertion dependency and allowing future policy to retain more than one payment attempt.

Properties:

FundedResetId
FundedAccountId
PreviousInstanceId
NewInstanceId?
ResetPrice
PriceCurrency = USD
IdempotencyKey
Status
CreatedAt
AppliedAt?

Recommended flow:

REQUESTED
→ PAYMENT_PENDING
→ PAID
→ APPLIED

Free/admin compensation behavior is not defined for funded resets in the PRD, so do not add it automatically.

Applying reset should create a clean new trading lifecycle/state rather than delete old breach/trade history.

36. Scaling Context

36.1 ScalingProgress — Entity / Aggregate Child

Properties:

FundedAccountId
CurrentScaleLevel
CurrentBaseline
GenerationNumber
PaidQualifyingPayoutCount

Constraints:

ScaleLevel: 0..5
PaidQualifyingPayoutCount: 0..2

`ScalingProgress` owns current scale level and baseline. `FundedAccount` does not duplicate these
mutable fields, and progress has no status field; global lifecycle state remains on FundedAccount.

At level 5:

no additional scaling review, but sequential +2% payout cycles continue.

37. Scaling Levels

A scaling event doubles current size:

new size = current size × 2

Up to five approved doublings.

No $512K cap for scaling.

Example:

$128K
→ $256K
→ $512K
→ $1.024M
→ $2.048M
→ $4.096M

38. ScalingPayoutCycle

Represents one 2% milestone cycle.

Properties:

CycleId
ScalingGenerationId
CycleNumber >= 1
Baseline
TargetProfitPercent = 2%
TargetProfitAmount
TargetEquity
ReachedAt?
QualifyingGrossAmount?
Status

Cycle status remains open application-owned text in Day 12. Conceptual states may include:

ACTIVE
TARGET_REACHED
LOCKED_FOR_PAYOUT
PAYOUT_REQUESTED
PAYOUT_PAID
COMPLETED

Rules:

Scaling +2% target uses EQUITY.

When Equity reaches/crosses Baseline × 1.02:
→ Cancel all pending orders
→ Market-close all open positions
→ Lock trading immediately (no further trading allowed)
→ Settle the account
→ Remove any overshoot through an explicit ledger adjustment
→ Process exactly 2% qualifying gross profit (qualifying payout request becomes available)

No payout before target is reached and account is settled.

At levels 0–4, application logic permits two paid qualifying cycles before review. Level 5 uses
later sequential cycle numbers indefinitely. The payout pointer is deferred until payout
persistence exists.

39. Scaling Overshoot Treatment

Example:

Baseline = $100K
Target = $102K
Closing balance = $102.6K

Qualifying payout:

$2K exactly

Overshoot:

$600 removed/reset

For first qualifying payout:

after payout
→ balance returns to baseline
→ count = 1/2

For second:

after payout
→ count = 2/2
→ account remains locked
→ scaling review

Use explicit ledger adjustment for overshoot removal.

Never silently overwrite balance.

40. ScalingReview — Immutable Decision Record

Properties:

ScalingReviewId
FundedAccountId
FromScaleLevel
FromSize
ProposedScaleLevel
ProposedSize
Decision
AdminId
Reason
RiskSnapshot
CreatedAt

Decisions:

APPROVE
HOLD
REJECT_CONTINUE
REJECT_BREACH

A row is appended only when a SUPER_ADMIN acts. Current review state remains on FundedAccount. A
HOLD followed later by APPROVE produces two immutable decision rows for the same generation; there
is no pending placeholder row or active-review partial uniqueness.

Admin outcomes:

APPROVE

create next 2× level,

new baseline,

counter 0/2,

activate next level.

HOLD

account remains locked.

REJECT_CONTINUE

same size,

same drawdown baseline,

counter reset to 0/2,

begin two new cycles.

REJECT_BREACH

funded account fails.

41. Final Scaling Level

At scale level 5:

no further scale
payout split = 90% trader / 10% firm

Recommended current model:

retain 2% target cycles,

account locks at target,

exact 2% gross payout,

after payout account returns to final baseline,

repeat.

Before final level:

50% trader / 50% firm

42. Payment Context

42.1 Payment — Aggregate Root

Properties:

PaymentId
PublicPaymentId
IdempotencyKey
UserId
Purpose
ChallengeCheckoutId?
ChallengeResetOrderId?
FundedResetId?
Asset
Network
ExpectedAssetQuantity?
ReceivedAssetQuantity?
Status
Provider
ProviderReference?
ProviderStatus?
ProviderMetadata
ExpiresAt?
CreatedAt
ConfirmedAt?

The product payment rail includes:

CHALLENGE_PURCHASE
CHALLENGE_RESET
FUNDED_RESET

Physical `Payment` ownership uses one purpose-specific parent relation:

`CHALLENGE_PURCHASE` → `challenge_checkout_id`

`CHALLENGE_RESET` → `challenge_reset_order_id`

`FUNDED_RESET` → `funded_reset_id`

Challenge reset payments MUST NOT use purchase `challenge_orders`. The legacy Challenge-purchase
order relation does not remain after its one-time migration backfill.

Product USD price remains on the owning order/reset. `expectedAssetQuantity` and
`receivedAssetQuantity` are provider-normalized BTC/USDT quantities. The expected quantity is
nullable while a local `CREATED` Payment exists before provider instructions are durably
established. These units must never be collapsed into one ambiguous amount.

Statuses:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

Invariants:

provider confirmation is normalized before domain transition.

under/overpayment → MISMATCH_REVIEW.

confirmation processing is idempotent.

challenge creation after confirmation is idempotent.

43. PaymentMismatchReview

Properties:

PaymentMismatchReviewId
PaymentId
ExpectedAssetQuantity
ReceivedAssetQuantity
Asset
Network
ProviderReference
AdminDecision
Reason
ReviewedAt

No automatic refund/credit/fail behavior is assumed.

Admin decision is explicit.

44. Refund — Aggregate / Financial Operation

Properties:

RefundId
PaymentId
AssetQuantity
Asset
Network
Status
Reason
AdminId
Provider?
ProviderReference?
ProviderOutcomeState = PENDING | CONFIRMED | REJECTED | UNKNOWN
IdempotencyKey
CreatedAt
CompletedAt?

All refunds are case-by-case admin controlled.

45. Payout Context

45.1 PayoutRequest — Aggregate Root

Properties:

PayoutId
PublicPayoutId
IdempotencyKey
UserId
FundedAccountId
ScalingCycleId?
PayoutType
RequestedGrossAmount
EligibleGrossAmountSnapshot
EligibilitySnapshot
ReservedGrossAmount
ApprovedGrossAmount?
TraderNetAmount?
FirmShare?
ForfeitedAmount
AmountCurrency = USD
Asset
Network
WalletAddress
Status
RequestedAt
PaidAt?

The shared product payout rail supports:

AFFILIATE
COMPETITION_PRIZE
FUNDED_NON_SCALING
FUNDED_SCALING

Day 13 physical `PayoutRequest` rows support exactly `FUNDED_NON_SCALING` and `FUNDED_SCALING`,
because only those strong owner parents currently exist. Affiliate and Competition Prize payout
rows are deferred until their canonical parent relations exist. No opaque generic source UUID is a
substitute. `reservedGrossAmount` is durable reservation capacity; the exact request-versus-
approval reservation timing remains a payout-domain decision, and reservation is not a settled
ledger debit.

All request amounts are USD obligations/trading-balance amounts. `asset` and `network` select the
outgoing rail; actual crypto quantity and fee quantity belong on `PayoutProviderTransfer`.

46. Payout Destination — Value Object

CryptoDestination
├── asset
├── network
└── walletAddress

Rules:

entered twice in UI but stored once as confirmed value.

immutable after payout submission.

admin cannot edit.

trader cannot edit.

wrong destination requires rejection/cancellation of that request.

trader is responsible for submitted destination.

47. Funded Payout Eligibility Policy

For Non-Scaling:

balance > original payout baseline
eligible profit >= $50
open positions = 0
pending orders = 0
no active payout request

The payout amount may be full or partial eligible profit.

For Scaling:

no arbitrary payout.

only after current +2% milestone is reached.

account is locked.

exact gross 2% target amount.

48. Payout State Machine

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Terminal alternatives:

REJECTED
CANCELLED

Rules:

only one active payout request per funded account.

trader cannot cancel after submission.

no auto-expiry.

admin cannot increase requested amount.

invalid status jumps rejected.

49. PayoutReview — Entity / Decision History

Properties:

PayoutReviewId
PayoutId
AdminId
Decision
OriginalAmount
ApprovedAmount?
ForfeitedAmount?
ForfeitureTreatment?
Reason
CreatedAt

Decisions may include:

APPROVE_EXACT
APPROVE_REDUCED
REJECT_KEEP
REJECT_FORFEIT
CANCEL

Do not overwrite review history.

50. Payout Reduction

If:

Requested = $1,000
Approved = $800

then:

Forfeited = $200

Requirements:

admin cannot increase.

forfeited amount removed from trading balance.

forfeiture cannot be requested later.

explicit ledger entry required.

51. Rejected Payout Treatment

Admin selects:

KEEP

or:

FORFEIT all/part

KEEP:

profit remains in account.

FORFEIT:

amount removed from balance,

amount no longer payoutable,

ledger entry,

audit reason.

52. Payout Split Policy

Non-Scaling Funded

Trader = 100%
Firm = 0%

Scaling before final scale

Trader = 50%
Firm = 50%

Scaling final level

Trader = 90%
Firm = 10%

Firm pays crypto/network fee separately from trader payout split.

Use immutable split snapshots on each payout.

53. PayoutCertificate

Generated after every PAID payout.

Properties:

CertificateId
UserId
PayoutId
CertificateType = PAYOUT
StorageObjectRef
GeneratedAt
Status

No public verification ID/page/QR at launch.

54. Ledger Context

54.1 LedgerTransaction — Operational Transaction Group

Core properties:

LedgerTransactionId
TransactionType
SourceType
SourceId
IdempotencyKey
Status = PENDING | POSTED | REVERSED | FAILED
OccurredAt
PostedAt?
Metadata
CreatedAt

54.2 LedgerEntry — Immutable Entity

Core properties:

LedgerEntryId
AccountScope
AccountId
EntryType
Amount
Currency
Direction
LedgerTransactionId
CreatedAt

Suggested types:

CHALLENGE_PURCHASE
CHALLENGE_RESET
FUNDED_RESET
TRADE_REALIZED_PNL
ADMIN_BALANCE_ADJUSTMENT
PAYOUT_DEBIT
PAYOUT_FORFEITURE
PAYOUT_FEE
AFFILIATE_COMMISSION
AFFILIATE_PAYOUT
REFUND
SCALING_ADJUSTMENT

Invariants:

immutable after committed.

correction uses compensating entry.

no silent deletion.

source operation traceable.

idempotency key unique where applicable.

The Day 13 ledger is an immutable operational subledger, not a statutory accounting general
ledger. `ledgerScope`, `entryType`, `transactionType`, and `sourceType` remain open application
registries. Day 13 does not impose a debit-equals-credit SQL rule. Detailed accounting direction
belongs in 27-LEDGER-FINANCIAL-MODEL.md.

55. BalanceAdjustment — Aggregate / Financial Command Record

Used for admin funded balance adjustments.

Properties:

BalanceAdjustmentId
TradingAccountId
Amount
Direction = CREDIT | DEBIT
BeforeBalance
AfterBalance
Reason
AdminId
CreatedAt
LedgerTransactionId

Rule:

adjustment does not change funded static drawdown baseline.

if resulting live equity reaches/breaches floor, normal funded breach logic applies.

56. KYC Context

56.1 KycCase — Aggregate Root

Properties:

KycCaseId
UserId
TriggerType = CHALLENGE | COMPETITION
SourceChallengeId? (required for CHALLENGE; absent for COMPETITION)
Status
CreatedAt
SubmittedAt?
ReviewedAt?
Version

Persisted states:

REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

Invariants:

`NOT_REQUIRED` is a derived API/read-model absence state: no `KycCase` is persisted before KYC is
required.

KYC becomes required after final Challenge approval or a finalized Competition REAL cash-prize
entitlement. Competition KYC does not fabricate a Challenge source.

funded activation blocked until APPROVED.

Competition REAL cash payout blocked until APPROVED.

review action is controlled only by `SUPER_ADMIN`.

current aggregate state is mutable through status, latest submitted/reviewed timestamps and
optimistic Version; submission and review history remain separate.

57. KycSubmission

Properties:

KycSubmissionId
KycCaseId
SubmissionNumber
FirstNameEncrypted
LastNameEncrypted
DateOfBirthEncrypted
ResidentialAddressEncrypted
CountryCode
PhoneEncrypted
SubmittedAt

Documents are separate `KycDocument` rows with type, private StorageProvider object reference,
content type, size, optional checksum/scan status and upload time. Multiple documents of the same
type are valid.

A resubmission creates a new submission/version rather than destroying historical review evidence.

58. KycReview

Properties:

KycReviewId
KycCaseId
SubmissionId
AdminId
Decision
Reason (internal rationale)
CustomerSafeReason?
RequiredCorrections
CreatedAt

Decision:

APPROVE
REJECT
REQUEST_RESUBMISSION

One exact submission receives one authoritative review. A resubmission creates a new submission,
which may receive its own review. Internal `Reason` is not returned to the Trader by default.

59. Competition Context

59.1 Competition — Aggregate Root

Properties:

CompetitionId
Name
Description
Status
StartingBalance
RankingPolicy
EligibilityPolicy
RiskProfile
SchedulePolicy
RegistrationPolicy
MaxParticipants?
LeaderboardPolicy
ViolationPolicy
PrizeConfiguration
CreatedAt

Admin-configurable according to PRD.

60. Competition States

Recommended:

DRAFT
REGISTRATION_OPEN
WAITING_FOR_START
ACTIVE
ENDED
FINALIZING
COMPLETED
CANCELLED

Do not start automatically unless its configured schedule/participant threshold says so.

61. CompetitionEntry — Entity

Properties:

CompetitionEntryId
CompetitionId
UserId?
ParticipantType
TradingAccountId
JoinedAt
Status
Rank?

Participant type:

REAL
TEST
DEMO
SIMULATION

Rules:

test/demo/simulation entries must be clearly labeled.

non-real participants excluded from real prizes.

competition account isolated from challenge/funded state.

62. CompetitionScore

Derived/read-model concept.

Possible inputs:

profit %,

net P&L,

custom/risk-constrained formula.

The competition configuration decides ranking policy.

Real participant score derives from actual trades.

Corrections require explicit audited correction records.

63. CompetitionCorrection

Properties:

CorrectionId
CompetitionId
CompetitionEntryId
BeforeValue
AfterValue
Reason
AdminId
CreatedAt

Only for verified technical/calculation error correction.

64. Prize Domain

Recommended objects:

PrizePlan
PrizePlacement
PrizeReward
CompetitionAward

Reward types:

CASH
FREE_CHALLENGE
CERTIFICATE_BADGE
COMBINATION

Prize details remain admin-configurable.

65. Certificate Context

65.1 Certificate — Aggregate Root

Types and Triggers:
- CHALLENGE_PASSED: Final Challenge phase SUPER_ADMIN APPROVE
- FUNDED_TRADER: KYC APPROVED + Funded Account ACTIVE
- PAYOUT: Payout PAID
- COMPETITION_ACHIEVEMENT: Finalized eligible REAL Competition achievement

Properties:
- CertificateId (UUID)
- CertificateNumber (e.g. CERT-00000001, CERT-00000002...)
- UserId
- Type = CHALLENGE_PASSED | FUNDED_TRADER | PAYOUT | COMPETITION_ACHIEVEMENT
- SourceType
- SourceId
- StorageObjectRef
- Status = ACTIVE | REVOKED
- GeneratedAt
- RevokedAt?
- RevokedByAdminId?
- RevocationReason?

Current launch behavior:
- Downloadable only.
- Launch public certificate verification: DISABLED (no public verification page, API, public_hash, or QR).
- Regenerate: reason required, audit required, NO fresh password/TOTP.
- Revoke: reason required, confirmation required, fresh Admin password, fresh TOTP, audit required.
- Certificate retention duration: TBD.

66. Notification Context

66.1 Notification

Properties:

NotificationId
UserId
Type
Title
Body
DeepLink?
ReadAt?
CreatedAt

In-app state is durable where appropriate.

Notification delivery failure does not roll back core business transactions.

67. Email Delivery

EmailDelivery is infrastructure/application supporting data rather than a core aggregate.

Properties may include:

EmailDeliveryId
UserId
Template
Status
ProviderReference
AttemptCount
LastError?
CreatedAt
SentAt?

Business event → outbox → worker → provider.

68. Support Context

68.1 SupportTicket — Aggregate Root

Properties:

TicketId
UserId
Category
Priority
Status
AssignedAgentId?
TeamId?
Subject
CreatedAt
UpdatedAt
ResolvedAt?

Categories:

TRADING
CHALLENGE
ACCOUNT
KYC
PAYOUT
PAYMENT
COMPETITION
TECHNICAL
GENERAL

Priorities:

LOW
NORMAL
HIGH
URGENT

69. Support Ticket States

Canonical durable lifecycle states:

NEW
OPEN
WAITING_ON_CUSTOMER
WAITING_INTERNAL
ESCALATED
RESOLVED
CLOSED

Unassigned/owned/claimed are ownership projections, not ticket statuses. Claiming a NEW ticket
changes its status to OPEN; otherwise claim, release, transfer, reassign and override preserve the
current lifecycle status. Reopening RESOLVED or CLOSED changes the status to OPEN; there is no
REOPENED status.

Ownership invariant:

only the assigned/claim-owning agent can send normal agent replies unless supervisor override/transfer applies.

70. SupportMessage

Properties:

MessageId
TicketId
AuthorType
AuthorId
Body
AttachmentRefs
Visibility
CreatedAt

Visibility:

CUSTOMER_VISIBLE
INTERNAL_NOTE

Messages are durable.

Typing/presence are ephemeral and not part of durable ticket history.

71. TicketAssignment

Properties:

AssignmentId
TicketId
AgentId
Action
FromAgentId?
ToAgentId?
CreatedAt

Actions:

CLAIM
RELEASE
TRANSFER
REASSIGN
OVERRIDE

Assignment history should be retained.

Escalation is not an assignment action. It creates durable Support escalation evidence and a ticket
status event while preserving ownership unless a separate transfer occurs.

72. Transparency Context

72.1 TransparencyMetric

Represents real platform-derived metric definition/read value.
REAL DATA ONLY. Never include fake payouts, fake traders, fake testimonials, fake recent activity, or test/demo records.

Metrics:
- TOTAL_PAYOUTS
- PAYOUTS_THIS_MONTH
- FUNDED_TRADERS
- CHALLENGES_PURCHASED
- PASS_RATE
- FUNDED_RATE
- AVG_PAYOUT_PROCESSING_TIME
- RESERVE_COVERAGE (formula TBD; numeric reserve coverage remains disabled until Finance/Legal approval)
- RECENT_ACTIVITY

Derived exclusively from real production records.

73. TransparencyOverride

Properties:
- OverrideId
- MetricKey
- AutomaticValueBefore
- OverrideValue
- Reason
- AdminId (SUPER_ADMIN only)
- StartsAt
- ExpiresAt?
- RevertedAt?
- CreatedAt

Rules:
- Legitimate technical/projection correction only.
- Always strictly audited.
- Revert-to-auto supported.
- Zero fake/simulated records.

74. Market Context

74.1 SymbolDefinition

Properties:

Symbol
AssetClass
ProviderSymbol
Digits
TickSize
TickValue
ContractSize
MarginProperties
SwapProperties
SessionProfile
Tradable

Asset classes:

FOREX
METAL
INDEX

Crypto trading instruments excluded currently.

75. SymbolTradingPolicy

Admin-managed allow/deny state.

Properties:

Symbol
Enabled
Reason?
UpdatedBy
UpdatedAt

Do not hardcode the final provider symbol set into domain code.

76. NormalizedTick — Value Object / Event

Properties:

Symbol
Bid
Ask
ProviderTimestamp
ReceivedTimestamp
ProviderSequence?

Immutable.

Provider-neutral.

Engine never exposes raw provider payload as core domain object.

77. SymbolQuoteState — Engine Hot State

In-memory:

Symbol
Bid
Ask
Timestamp
Sequence
Health

Not a durable aggregate.

Can be reconstructed from provider stream.

78. Economic Calendar Context

78.1 EconomicEvent

Properties:

EconomicEventId
ProviderEventId
Title
Currency
Impact
ScheduledAt
Source
Status

Impact:

LOW
MEDIUM
HIGH

Only HIGH is restricted.

79. NewsSymbolMapping

Properties:

MappingId
Currency
Symbol
MappingType
Enabled
UpdatedAt

MappingType:

DIRECT_FOREX
RELATED_METAL
RELATED_INDEX

Direct currency-containing Forex mapping may be derived; metals/indices use admin-maintained mapping.

80. Audit Context

80.1 AuditRecord — Immutable Entity

Properties:

AuditId
ActorType
ActorId
Action
TargetType
TargetId
Before
After
Reason
CorrelationId
IpAddress?
DeviceContext?
CreatedAt

Audit is append-oriented.

It is not the same as:

business domain event,

account event,

financial ledger.

Each has a different purpose.

81. Distinguishing Event Types

Domain Event

Business fact:

PayoutPaid
ChallengeFailed
KycApproved

Audit Record

Who did what and why:

Admin reduced payout from X to Y

Ledger Entry

Financial effect:

PAYOUT_FORFEITURE -$200

Account Event

Trader-facing operational timeline:

Account locked after 2% scaling target

Do not merge all four into one generic events table.

82. Domain Events Catalog

Recommended initial events:

UserRegistered
EmailVerified

ChallengeOrderCreated
PaymentDetected
PaymentConfirmed
PaymentMismatchDetected
PaymentRefunded
ChallengeCreated

ChallengePhaseActivated
ChallengePhaseTargetReached
ChallengePhaseReviewRequested
ChallengePhaseApproved
ChallengePhaseHeld
ChallengePhaseRejected
ChallengeFailed
ChallengeExpired
ChallengeResetApplied

OrderAccepted
OrderRejected
PendingOrderTriggered
PositionOpened
PositionModified
PositionPartiallyClosed
PositionClosed
TradeExecutionRecorded

DailyRiskReferenceReset
RiskWarningIssued
RiskBreachDetected
TradingAccountFailed

KycRequired
KycSubmitted
KycResubmissionRequested
KycApproved
KycRejected

FundedModeSelected
FundedAccountActivated
FundedAccountFailed
FundedResetApplied

ScalingTargetReached
ScalingPayoutPaid
ScalingReviewRequested
ScalingApproved
ScalingHeld
ScalingRejectedContinue
ScalingRejectedBreach

PayoutRequested
PayoutUnderReview
PayoutApproved
PayoutReduced
PayoutRejected
PayoutProcessing
PayoutPaid
PayoutCancelled
PayoutForfeitureApplied

AffiliateAttributed
AffiliateCommissionEarned
AffiliateCommissionReversed
AffiliatePayoutPaid

CouponRedeemed

CompetitionJoined
CompetitionStarted
CompetitionEnded
CompetitionCorrectionApplied
CompetitionAwardGranted

CertificateRequested
CertificateGenerated
CertificateRevoked

SupportTicketCreated
SupportTicketClaimed
SupportTicketTransferred
SupportTicketResolved

TransparencyOverrideApplied
TransparencyOverrideReverted

AdminBalanceAdjusted

Not every event requires external publishing.

83. Aggregate Summary

Aggregate Root

Main Responsibility

User

platform identity lifecycle

TraderProfile

trader profile data

ChallengeProduct

purchasable challenge configuration

ChallengeOrder

checkout/purchase intent

Coupon

promotion eligibility/usage policy

AffiliateProfile

affiliate identity/code

AffiliateCommission

commission lifecycle

Challenge

challenge progression

TradingAccount

authoritative trade-account state

RiskBreach

durable breach record

FundedAccount

funded lifecycle/mode/baseline

FundedReset

funded reset operation

ScalingReview

admin scaling decision

Payment

crypto payment lifecycle

Refund

refund lifecycle

PayoutRequest

payout lifecycle

LedgerEntry*

financial fact (*normally ledger append service rather than independently mutated aggregate)

KycCase

KYC lifecycle

Competition

competition definition/lifecycle

Certificate

certificate lifecycle

SupportTicket

support conversation/workflow

TransparencyOverride

audited manual override

84. Aggregate Transaction Boundaries

Prefer one aggregate per transaction unless business correctness requires coordinated state changes.

Examples that legitimately require a larger application transaction:

Payment confirmation

lock Payment
→ transition Payment to CONFIRMED
→ transition ChallengeOrder to COMPLETED
→ create Challenge if absent
→ create ledger effects
→ outbox event
→ commit

Payout approval/reduction

lock Payout
→ lock FundedAccount/TradingAccount financial state
→ validate amount
→ apply approved/forfeiture accounting
→ write ledger
→ transition payout
→ audit/outbox
→ commit

Breach finalization

claim breach idempotently
→ persist executions/liquidation
→ settle balance
→ persist RiskBreach
→ mark TradingAccount FAILED
→ mark lifecycle owner failed where applicable
→ ledger/account events/outbox
→ commit

Exact transaction design belongs in 26-DATA-INTEGRITY.md.

85. Cross-Aggregate References

Use IDs, not giant nested mutable object graphs.

Example:

FundedAccount
  has TradingAccountId

not

FundedAccount
  contains every Order/Position/Execution object forever

Repositories/loaders retrieve only what a use case requires.

Engine hot state may materialize richer structures in memory.

86. Entity Identity

Use opaque IDs.

Recommended:

UUID / UUIDv7 / ULID-like sortable IDs

Exact ID choice belongs in coding/database standards.

Do not expose sequential database IDs if avoidable for externally visible resources.

87. Versioning / Optimistic Concurrency

Recommended for mutable aggregates:

version

Useful for:

Challenge,

FundedAccount,

PayoutRequest,

Payment,

KycCase,

SupportTicket.

Critical financial operations still use database locks/transactions where necessary.

88. Historical Snapshots

Historical transactions must retain configuration used at the time.

Examples:

ChallengeOrder
→ product price snapshot

ChallengePhase
→ rule snapshot

Payout
→ split snapshot

AffiliateCommission
→ commission rate snapshot

CompetitionEntry
→ competition rule version

Do not recalculate history from today's config.

89. Derived Values vs Stored Facts

Store authoritative facts

Examples:

entry execution price,

realized P&L settlement,

payout amount,

payment received amount,

baseline,

review decision,

breach threshold used.

Derive when safe

Examples:

UI percentage progress,

current display labels,

analytics ratios.

For expensive derived values, use read-model aggregates/materialized summaries without making them authoritative write inputs.

90. Read Models

Recommended read models:

TraderDashboardView
TradingTerminalAccountView
ChallengeProgressView
TraderAnalyticsView
AdminCommandCenterView
PayoutQueueView
KycQueueView
ScalingReviewQueueView
SupportCustomerContextView
CompetitionLeaderboardView
PublicTransparencyView
AffiliateDashboardView

Read models may join across contexts.

They must not become mutation paths.

91. Trader Dashboard Read Model

May combine:

TradingAccount
Challenge/Funded lifecycle
RiskState
Payout summary
Recent trades
Analytics summary

It is a projection.

The dashboard does not own these rules.

92. Admin Command Center Read Model

May combine:

users
accounts
open trades
risk events
challenge reviews
KYC queue
payment mismatches
payout queue
scaling queue
support escalations
system health
recent admin activity

Do not create a single god aggregate to power this page.

93. Domain Services / Policies

Recommended pure domain services:

ChallengeEligibilityPolicy
ConsistencyPolicy
ScalpingPolicy
NewsRestrictionPolicy
DailyLossPolicy
TrailingDrawdownPolicy
StaticDrawdownPolicy
PayoutEligibilityPolicy
ScalingTargetPolicy
ScalingEligibilityPolicy
AffiliateTierPolicy
CouponEligibilityPolicy
CompetitionRankingPolicy

Use domain service when calculation spans values but does not naturally belong to one entity.

94. Application Services / Use Cases

Examples:

RegisterUser
CreateChallengeOrder
ConfirmPayment
CreateChallengeFromOrder
ActivateChallengePhase
SubmitChallengeForReview
ReviewChallengePhase
ApplyChallengeReset

PlaceOrder
CancelOrder
ModifyPosition
ClosePosition

ProcessRiskBreach

RequireKyc
SubmitKyc
ReviewKyc

SelectFundedMode
ActivateFundedAccount
ApplyFundedReset

RequestPayout
StartPayoutReview
ApprovePayout
RejectPayout
MarkPayoutPaid

EvaluateScalingTarget
StartScalingReview
ApproveScaling
RejectScalingContinue
RejectScalingBreach

RedeemCoupon
AttributeAffiliate
CreditAffiliateCommission

CreateCompetition
JoinCompetition
FinalizeCompetition

CreateSupportTicket
ClaimSupportTicket
ResolveSupportTicket

Application use cases orchestrate repositories, domain policies, transactions and events.

95. Rule Snapshot Model

Every active trading account should have an immutable/controlled RuleProfileSnapshot.

Conceptual:

RuleProfileSnapshot
├── accountPurpose
├── challenge/funded/competition identifiers
├── drawdown parameters
├── daily loss parameters
├── consistency parameters
├── trading restriction parameters
├── max open positions
├── news profile
├── scalping profile
├── leverage/symbol restrictions
└── version

Engine loads snapshot into hot state.

Do not query product settings on every tick.

96. Challenge Rule Precedence

Recommended precedence:

1. Account terminal state
2. Engine safety/feed state
3. Breach/risk state
4. Challenge trading restrictions
5. Order validity
6. Execution
7. Post-execution risk re-evaluation
8. Challenge progress eligibility

Detailed rule precedence belongs in 04-BUSINESS-RULES.md.

97. Funded Rule Separation

Funded account does not share the challenge restriction profile.

This is a critical domain invariant.

Do not create:

BaseRules = challenge rules
FundedRules extends BaseRules

if that accidentally inherits:

news restriction,

scalping restriction,

EA restriction,

copy restriction,

hedging restriction.

Prefer explicit rule composition per account purpose.

98. Competition Isolation

Competition account:

separate TradingAccountId,

separate risk profile,

separate P&L,

separate ranking,

no effect on funded/challenge balance,

no funded payout eligibility effect.

Never reuse funded TradingAccount for competition.

99. Account Failure Ownership

When TradingAccount fails:

Challenge

Lifecycle consequence:

ChallengePhase → FAILED
Challenge → FAILED when appropriate

Funded

FundedAccount → FAILED

Competition

Failure/disqualification follows competition policy, not challenge/funded rules.

TradingAccount failure and lifecycle failure should be coordinated transactionally.

100. Breach Processing Internal Guard

Recommended internal state:

ACTIVE
→ BREACH_PROCESSING
→ FAILED

BREACH_PROCESSING may be an internal technical/domain guard even if not user-facing.

Purpose:

prevent duplicate liquidation,

reject new commands,

support crash recovery.

101. Account Locks

Use explicit lock reason.

Example:

TradingLock
├── reason
├── sourceType
├── sourceId
├── lockedAt
└── releasedAt?

Potential reasons:

SCALING_TARGET
SCALING_REVIEW
PAYOUT_PROCESSING
ADMIN_HOLD
FEED_UNHEALTHY
BREACH

Do not overload FAILED for temporary locks.

102. Payout Lock vs Scaling Lock

Non-scaling payout request requires account to be flat but does not automatically imply permanent account lock unless payout processing policy later says so.

Scaling target explicitly locks the account at +2%.

Keep these concepts separate.

103. Account Balance Semantics

Authoritative account state should distinguish:

StartingBalance
Balance
Equity
FloatingPnl
RealizedPnl
ProtectedPayoutBaseline
DrawdownReference

Do not reuse one field for multiple meanings.

For example:

Funded Original Starting Balance
≠ Current Balance
≠ Current Scaling Baseline
≠ Current Equity

104. Scaling Baseline Semantics

For Scaling Funded:

CurrentFundedSize
= CurrentProtectedPayoutBaseline
= CurrentStaticDrawdownReference

at the start of each approved scaling level.

Within level:

payout operations may reset account to baseline according to cycle rules,

drawdown reference stays at that level baseline,

scaling approval creates next baseline.

105. Challenge Max Drawdown Semantics

Separate:

HighestBalance

from:

CurrentBalance
CurrentEquity
TrailingFloor

The floor is derived from HighestBalance, but breach uses Equity.

Do not implement breach as balance <= floor.

106. Daily Loss Semantics

At broker-day reset store the actual snapshot used:

ReferenceBalance
ReferenceEquity
SelectedDailyReference
CalculatedFloor

This allows audit/debugging later.

107. Trade-Day Aggregation

Use canonical broker trading day ID/value.

Recommended value object:

BrokerTradingDay

Derived from:

broker/server timestamp,

broker timezone/calendar configuration.

Used by:

daily loss,

consistency,

day analytics.

108. Time Semantics

Every business timestamp should be stored in an absolute form, typically UTC.

When a rule depends on broker day:

store UTC timestamp,

store/derive broker trading day,

do not use browser local timezone.

109. Status Transition Pattern

Entities with state machines should expose methods such as:

challenge.activate()
challenge.fail(reason)
payout.startReview()
payout.approve(...)
kyc.approve(...)
funded.startScalingReview()

Avoid generic:

entity.setStatus(anyString)

110. Domain Error Types

Recommended:

InvalidStateTransition
InvariantViolation
InsufficientEligibleProfit
TradingAccountLocked
TradingAccountFailed
OpenPositionLimitReached
PayoutAlreadyActive
PayoutDestinationImmutable
ScalingNotEligible
ResetNotAllowed
CouponNotEligible
CouponUsageExceeded
PaymentNotConfirmed
KycNotApproved
ChallengeNotReviewable

Infrastructure exceptions should be mapped separately.

111. Domain Repository Interfaces

Examples:

UserRepository
ChallengeProductRepository
ChallengeOrderRepository
ChallengeRepository
TradingAccountRepository
PaymentRepository
PayoutRepository
FundedAccountRepository
KycRepository
AffiliateRepository
CouponRepository
CompetitionRepository
CertificateRepository
SupportTicketRepository
AuditRepository
LedgerRepository

Repository methods should express business needs.

Avoid one generic repository for every table.

112. Engine Repository Needs

Engine-specific repository interfaces may include:

ActiveTradingAccountRepository
OrderRepository
PositionRepository
ExecutionRepository
RiskStateRepository
BreachRepository
EngineCheckpointRepository

The engine may use optimized persistence APIs not exposed to ordinary API modules.

113. Engine Hot Aggregate

In memory, Engine can maintain a runtime model:

TradingAccountRuntime
├── account snapshot
├── rule snapshot
├── risk state
├── open positions index
├── pending orders index
├── symbol subscriptions
├── current P&L
└── execution sequence/version

This runtime model is reconstructable from durable state.

It is not a replacement for PostgreSQL truth.

114. Engine Runtime Ownership

At any moment:

one active Engine owner per TradingAccount

If sharding arrives later:

TradingAccountId → one shard owner

Dual active ownership is invalid.

115. Reconciliation Domain Concepts

Recommended:

ReconciliationRun
ReconciliationIssue
ReconciliationResolution

Issue examples:

ORPHAN_POSITION
BALANCE_MISMATCH
DUPLICATE_EXECUTION_REFERENCE
MISSING_DURABLE_EVENT
PROVIDER_STATE_MISMATCH

Detailed design belongs in integrity/engine docs.

116. Outbox Entity

OutboxMessage is infrastructure persistence.

Properties:

OutboxId
EventType
AggregateType
AggregateId
Payload
CreatedAt
PublishedAt?
AttemptCount

Inserted in same DB transaction as critical state mutation.

117. Idempotency Record

Recommended supporting entity:

IdempotencyRecord
├── scope
├── key
├── request fingerprint
├── result reference
├── status
└── createdAt

Required around financial/state-changing operations.

118. Provider Reference

Value object:

ProviderReference
├── provider
├── externalId

Use uniqueness constraints where the external provider promises uniqueness.

Do not mix provider IDs with internal entity IDs.

119. Immutable Destination Snapshot

Payout stores destination snapshot directly/immutably.

Even if a user later saves wallets in a future feature, historical payout destination remains unchanged.

120. Immutable Product Snapshot

ChallengeOrder / Challenge retain:

challenge type
account size
base price
phase targets/rules version

Historical challenge behavior must not mutate when admin edits future products.

Every ChallengeOrder references exactly one ChallengeProduct and also retains an immutable product snapshot. The live product reference supplies identity/reference metadata; the snapshot supplies the purchased historical configuration. Later ChallengeProduct changes do not rewrite an existing order snapshot.

121. Audit Reason

Recommended value object:

AdminReason

Non-empty for actions that require explanation.

Examples:

balance adjustment,

payout reduction,

payout rejection/forfeiture,

scaling decision,

challenge review rejection/hold,

KYC rejection/resubmission,

transparency correction,

competition correction,

free challenge reset,

news-event correction.

122. Role Concepts

Roles:

TRADER
SUPER_ADMIN
SUPPORT_AGENT

Support permissions may be more granular.

Do not create additional admin roles at launch without changing requirements.

123. Domain Ownership Matrix

Concept

Domain Owner

User identity

Identity

Challenge plan

Product Catalog

Checkout order

Challenge Purchase

Coupon

Coupons

Affiliate attribution

Affiliate

Payment

Payments

Challenge lifecycle

Challenge

Trading execution

Trading / Engine

Risk state/breach

Risk / Engine

Funded lifecycle

Funded

Scaling review

Scaling

Payout

Payouts

Financial ledger

Ledger

KYC

KYC

Competition

Competitions

Certificate

Certificates

Notification

Notifications

Ticket

Support

Transparency override

Transparency

Admin audit

Audit

Symbol/feed

Market

124. Relationship Cardinality Summary

User 1 ── 1 TraderProfile

User 1 ── * ChallengeOrder
User 1 ── * Challenge
User 1 ── * FundedAccount
User 1 ── * CompetitionEntry
User 1 ── * PayoutRequest
User 1 ── * Certificate
User 1 ── * SupportTicket
User 1 ── * Notification

ChallengeOrder 1 ── 0..* Payment attempts for CHALLENGE_PURCHASE
ChallengeOrder 1 ── 0..1 CouponRedemption
ChallengeOrder 1 ── 0..1 AffiliateAttribution
Constraint: coupon and affiliate attribution mutually exclusive

ChallengeProduct 1 ── * ChallengeOrder
Constraint: every ChallengeOrder references exactly one ChallengeProduct and retains its immutable product snapshot

Challenge 1 ── 1..3 ChallengePhase
ChallengePhase 1 ── 1 TradingAccount

FundedAccount 1 ── 1 active TradingAccount lifecycle at a time
FundedAccount 1 ── * PayoutRequest
FundedAccount 1 ── * FundedReset
FundedReset 1 ── 0..* Payment attempts for FUNDED_RESET
Scaling FundedAccount 1 ── 1 ScalingProgress
ScalingProgress 1 ── * ScalingPayoutCycle
ScalingProgress 1 ── * ScalingReview

TradingAccount 1 ── * Order
TradingAccount 1 ── * Position
TradingAccount 1 ── * TradeExecution
TradingAccount 1 ── * AccountEvent
TradingAccount 1 ── * RuleViolation
TradingAccount 1 ── 0..* RiskBreach records

KycCase 1 ── * KycSubmission
KycCase 1 ── * KycReview

Competition 1 ── * CompetitionEntry
CompetitionEntry 1 ── 1 TradingAccount

SupportTicket 1 ── * SupportMessage
SupportTicket 1 ── * TicketAssignment

125. Core Lifecycle — Challenge to Funded

User
→ ChallengeOrder
→ Payment CONFIRMED
→ ChallengeOrder COMPLETED
→ Challenge created
→ Phase 1 ACTIVE
→ target/rules eligible
→ PENDING_ADMIN_REVIEW
→ APPROVE
→ next phase (if any)
→ final phase APPROVE
→ KYC REQUIRED
→ KYC APPROVED
→ FundedModeSelection
→ FundedAccount ACTIVE

No step may be skipped by frontend manipulation.

126. Core Lifecycle — Challenge Failure

ChallengePhase ACTIVE
→ qualifying breach / admin rejection
→ FAILED
→ TradingAccount FAILED/read-only

or:

ChallengePhase ACTIVE
→ deadline expiry
→ EXPIRED
→ TradingAccount FAILED/read-only
→ trader may:
   - buy new challenge
   - buy reset

Paid challenge reset restarts same failed phase under reset rules.

Historical trades remain intact.

127. Core Lifecycle — Non-Scaling Funded

Funded ACTIVE
→ trade
→ profit above original baseline
→ flat account
→ request payout
→ admin review
→ PAID / REJECTED / CANCELLED
→ continue same funded account

If breach:

FAILED
→ reset available
→ paid reset
→ fresh funded trading start

128. Core Lifecycle — Scaling Funded

Scaling Funded ACTIVE
→ reach +2%
→ LOCK
→ exact 2% payout
→ first payout complete
→ reset to same baseline
→ counter 1/2
→ reach +2% again
→ LOCK
→ second payout complete
→ counter 2/2
→ SCALING_REVIEW
→ admin APPROVE/HOLD/REJECT

APPROVE:

2× account
→ new baseline
→ counter 0/2

REJECT_CONTINUE:

same size
→ same DD reference
→ counter 0/2
→ continue

REJECT_BREACH:

FAILED
→ no reset

129. Core Lifecycle — Breach

Risk policy detects threshold
→ claim idempotent breach
→ TradingAccount BREACH_PROCESSING
→ reject new orders
→ cancel pending orders
→ liquidate open positions
→ settle
→ RiskBreach record
→ lifecycle owner FAILED
→ TradingAccount FAILED
→ audit/outbox/notification

130. Core Lifecycle — Payout

Eligibility check
→ destination confirmation
→ password re-entry
→ REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Alternative:

UNDER_REVIEW
→ REJECTED

or
→ CANCELLED by admin

Destination is immutable after request.

131. Invariant Catalog — Identity

unique user email.

only SUPER_ADMIN has admin authority.

support agents are not admins.

server validates permissions.

disabled identity cannot act normally.

132. Invariant Catalog — Challenge

only one-step products for new sales; historical multi-phase contracts remain readable.

phase count matches product type.

30-day phase duration.

no automatic phase progression.

every phase requires admin review.

final pass requires final admin approval.

funded activation requires KYC.

challenge failed history remains readable.

133. Invariant Catalog — Challenge Risk

daily loss = 2%.

daily reference = EOD closed balance (new one-step mode).

reset uses broker trading day.

daily breach uses live equity <= floor.

max DD = 4% trailing from highest balance.

max-DD breach uses live equity <= floor.

floor never moves backward.

consistency <= 40%.

max open positions = 10.

challenge restrictions only unless explicitly extended.

134. Invariant Catalog — Challenge Restrictions

EA/bots prohibited.

copy trading prohibited.

hedging prohibited.

weekend holding allowed.

overnight holding allowed.

SL optional.

TP optional.

scalping < 5 minutes.

Historical scalping contract only: scalping profit > 20% at target review = dilution gate (phase remains active to dilute <= 20%; no scalping-only failure).

high-impact news only.

±5-minute news window.

first news violation warning, second breach.

automatic SL/TP in restricted news window still counts as violation.

135. Invariant Catalog — Funded

initial size = passed challenge size.

funded mode selected before trading.

funded mode immutable.

funded DD = 2% static.

funded account has no challenge trading restrictions.

no expiry.

non-scaling reset allowed.

scaling reset prohibited.

136. Invariant Catalog — Non-Scaling Payout

payout baseline never moves from original funded size.

only profit above baseline payoutable.

minimum $50.

full or partial allowed.

no cooldown.

no open position.

no pending order.

only one active payout.

payout split 100/0.

trader cannot cancel request.

137. Invariant Catalog — Scaling

max five approved doublings.

scaling can exceed $512K.

current level baseline is protected payout baseline.

current level baseline is static DD reference.

no interim payout.

target = +2%.

account locks at target.

qualifying gross payout = exactly 2%.

overshoot removed.

two paid qualifying cycles required for review.

scale not automatic.

admin APPROVE/HOLD/REJECT.

reject-continue resets counter 0/2.

reject-breach fails account.

split 50/50 before final level.

split 90/10 at final level.

138. Invariant Catalog — Payout

destination entered/confirmed before submission.

destination immutable after submission.

trader responsible for destination.

admin cannot increase requested amount.

admin may reduce with reason.

reduction difference forfeited and removed from balance.

rejection treatment KEEP or FORFEIT.

no automatic expiry.

TXID not shown to trader.

PAID payout generates payout certificate.

139. Invariant Catalog — Finance

all authoritative money uses decimal arithmetic.

no silent balance mutation.

financial operations idempotent.

ledger entries immutable.

admin financial actions audited.

compensating entry instead of editing ledger history.

140. Invariant Catalog — Competition

free entry.

isolated trading account.

competition P&L does not affect challenge/funded.

real ranking from real trades.

test/demo/simulation participants clearly labeled.

non-real participants excluded from real prizes.

manual corrections only for verified errors and audited.

141. Invariant Catalog — Coupons/Affiliates

coupon OR affiliate per purchase, never both.

100% coupon allowed.

coupon eligibility checked server-side.

affiliate attribution per purchase.

self-referral allowed.

affiliate code unique.

commission tier based on attributed challenge purchases.

historical commission rate snapshotted.

142. Unsupported / Intentionally Deferred Details

This domain model must not invent the following until their specialized docs decide them:

exact MT5 symbol list,

exact USDT networks,

exact payment provider,

exact blockchain confirmation counts,

exact provider retry/finality policies,

exact trading margin algorithm,

exact broker commission/swap model,

exact partial-fill execution behavior,

exact market-feed stale timeout,

exact automatic EA/copy-trading detection algorithm,

exact KYC document retention period,

exact affiliate payout threshold value,

exact competition formulas beyond configured policy,

exact storage provider,

exact GCP service products.

Represent these as configuration/provider boundaries, not hardcoded assumptions.

143. Recommended Folder Mapping

Within API modules:

challenges/
├── domain/
│   ├── challenge.ts
│   ├── challenge-phase.ts
│   ├── challenge-review.ts
│   ├── challenge-status.ts
│   └── policies/
├── application/
└── infrastructure/

funded/
├── domain/
│   ├── funded-account.ts
│   ├── funded-mode.ts
│   ├── funded-reset.ts
│   └── policies/
└── ...

payouts/
├── domain/
│   ├── payout-request.ts
│   ├── payout-review.ts
│   ├── crypto-destination.ts
│   └── policies/
└── ...

ledger/
├── domain/
│   ├── ledger-entry.ts
│   ├── entry-type.ts
│   └── money.ts
└── ...

Engine may use its own optimized domain/runtime representation while sharing contracts/value semantics.

144. Recommended TypeScript Modeling Pattern

Example style:

type FundedMode = 'NON_SCALING' | 'SCALING';

class FundedAccount {
  private status: FundedAccountStatus;
  private mode: FundedMode | null;

  selectMode(mode: FundedMode): DomainEvent[] {
    // enforce invariant
    // mutate valid state
    // return domain event(s)
  }
}

Avoid:

updateFundedAccount(data: any) {
  Object.assign(account, data);
}

Business methods should communicate intent.

145. Value Object Construction

Use validated constructors/factories.

Example concept:

Money.from('1000.00', 'USD')
Percentage.from('2')
CryptoDestination.create(asset, network, wallet)
BrokerTradingDay.fromTimestamp(timestamp, brokerZone)

Invalid values fail early.

146. Domain Event Naming

Use past tense.

Good:

PayoutPaid
ChallengeFailed
ScalingApproved

Avoid command-like event names:

PayPayout
FailChallenge
ApproveScaling

Commands describe intent; events describe facts.

147. Read Model Naming

Use clear projection naming:

TraderDashboardView
AdminPayoutQueueView
CompetitionLeaderboardView

Do not call read projections User, Account, Challenge if they are flattened multi-domain responses.

148. Data Correction Model

Never silently overwrite important historical facts.

Correction pattern:

Original immutable record
+
Correction / compensating record
+
Audit reason
+
recomputed projection

Applies particularly to:

ledger,

competition score correction,

transparency override,

admin balance adjustment,

provider reconciliation correction.

149. Soft Delete Guidance

Do not soft-delete everything by default.

For regulatory/audit/history concepts:

retain immutable historical record,

use status/revocation/archive.

For ordinary ephemeral data, actual deletion may be appropriate according to retention policy.

Detailed retention belongs in security/compliance docs.

150. Aggregate Loading Guidance

Avoid loading:

User
→ every challenge
→ every phase
→ every order
→ every trade
→ every payout
→ every ticket

as one object graph.

Load narrow aggregate + query/read models.

Engine maintains only active hot data required for trading.

151. Domain Model Acceptance Criteria

The domain model is ready for database design when:

each major concept has one owner,

Challenge and Funded lifecycles are separate,

TradingAccount is reusable without inheriting challenge rules,

account-purpose rule snapshots are explicit,

financial mutations map to ledger operations,

payout destination immutability is explicit,

scaling cycles/reviews are explicit,

breach is an idempotent durable concept,

KYC gates funded activation,

competition accounts are isolated,

coupon/affiliate mutual exclusion is explicit,

state transitions are modeled rather than freeform status edits,

historical config uses snapshots,

deferred provider details remain configurable.

152. Next Documentation Dependency

The next document should be:

04-BUSINESS-RULES.md

It should convert this domain model and the PRD into a rule catalog with:

rule IDs,

formulas,

applicability,

precedence,

trigger timing,

warning/breach outcomes,

state transitions,

edge cases,

authoritative source,

test cases.

After that:

05-DATABASE-DESIGN.md

can map the approved aggregates/entities into normalized PostgreSQL tables, indexes, constraints and transaction boundaries.

153. Final Domain Model Statement

The core V2 model is:

User
→ purchases Challenge
→ Challenge owns reviewed Phase lifecycle
→ each Phase references an isolated TradingAccount
→ Trading Engine owns live Order/Position/Risk state
→ final approved Challenge + approved KYC
→ FundedAccount
→ permanent mode selection
   ├── Non-Scaling
   │   ├── anytime eligible profit payouts
   │   └── funded reset after breach
   └── Scaling
       ├── +2% locked payout cycles
       ├── two qualifying payouts
       ├── admin scaling review
       ├── up to five doublings
       └── no reset after breach

All authoritative money
→ explicit Ledger

All privileged corrections
→ explicit Audit

All external providers
→ normalized adapters

All frontend surfaces
→ projections/commands only, never authoritative business state

154. Day 14 Challenge Lifecycle Foundation

Challenge creation consumes a `COMPLETED` ChallengeOrder. `PAYMENT_CONFIRMED` alone is not
creation authority; paid and zero-dollar flows both complete the order before Challenge creation.
Only Phase 1 is created initially. A non-final Admin approval atomically creates and activates the
next phase with a new TradingAccount while retaining the Challenge's original base public number.

`ChallengeReviewRequest` is immutable request-time evidence owned one-to-one by the exact
`ChallengePhaseAttempt`. It captures the server-generated eligibility snapshot before any Admin
decision. Queue state remains on `ChallengePhaseAttempt.Status`; `ChallengeReview` remains the
append-only decision history and copies the original request evidence into each later decision.

HOLD leaves the attempt review-locked and may be followed directly by another review decision.
Deadline expiry produces EXPIRED and is not currently reset-eligible. Reset applies only to a
FAILED phase, creates a new attempt and TradingAccount, and preserves the phase/base-number lineage.
The execution/completion-versus-expiry precedence at the exact deadline remains unresolved.

155. Day 18 Funded Domain Implementation Boundary

Day 18 implements the Funded business layer against the existing Day 12/13 persistence. It adds no
migration or table; the physical baseline remains 13 migrations and 69 application tables.

The internal Funded-root primitive locks and reads one authoritative source Challenge, requires
`PASSED`, and requires exactly one unambiguous `APPROVED` manual KYC case for the same user, same
source Challenge and `CHALLENGE` trigger. The server derives owner, original/current size and the
atomic `Fxxxxxxx` identity. Replay of the same source Challenge returns its one compatible root.

Mode selection locks the Funded root, verifies owner, persists one immutable selection and moves
`PENDING_MODE_SELECTION` to `PENDING_ACTIVATION`. Same-mode replay is safe; any different-mode
selection is a conflict.

Initial activation is an internal transaction-bound primitive. It creates one `FUNDED` USD
TradingAccount and one ACTIVE instance using the Funded root public ID, an immutable server-generated
rule snapshot, one 2% STATIC drawdown state. New one-step funded activation also seeds 2% daily-risk state with a 00:00 UTC boundary; historical contracts retain zero daily-risk rows. Scaling activation additionally
creates level-zero progress, generation 1 and cycle 1. The root, activation evidence and outbox fact
commit or roll back together.

Funded risk on Day 18 is only the pure inclusive `LiveEquity <= StaticFloor` evaluator and bootstrap
evidence. Live ticks, liquidation, pending-order cancellation and Engine orchestration remain
deferred in the historical Day 18 milestone. P0-002A uses Engine liquidation/recovery for funded risk. New one-step funded accounts have 2% daily loss at 00:00 UTC and 2% STATIC max DD, with no qualification target. Funded accounts do not inherit challenge trailing-drawdown, position, consistency,
scalping, news, EA, copy, hedging or expiry rules.

Non-Scaling policy owns the 100/0 split, $50 minimum, no cooldown, original funded-size payout
baseline, settled-Balance profit calculation and failed-account 1.5% reset price. It does not create
payouts, payments, ledger records or a replacement reset TradingAccount; paid-reset application and
replacement public-ID semantics remain deferred.

Scaling policy owns levels 0 through 5, multipliers 1/2/4/8/16/32, the live-Equity +2% target, exact
2% qualifying gross, 50/50 split through level 4, 90/10 at level 5, the bounded future PAID-payout
counter and repeating final-level cycle calculation. Live target claim and settlement are deferred.

Scaling review persistence locks the Funded root, scaling progress and current generation. It
appends immutable `APPROVE`, `HOLD`, `REJECT_CONTINUE` or `REJECT_BREACH` history and performs the
corresponding root/progress/generation/cycle/static-floor/instance/TradingAccount transition plus
outbox atomically. Concurrent terminal decisions can advance or create a generation only once.

## ChallengeCheckout and PlatformLimits

`ChallengeCheckout` is the parent with opaque UUID public identity, one User/product snapshot,
quantity 1–10, Decimal unit/totals, and N quantity-one ChallengeOrders. Only `AWAITING_PAYMENT`
quantity reserves Challenge capacity. Paid cardinality is exactly one Payment; zero-dollar is zero.
Every post-0013 ChallengeOrder explicitly references its checkout; there is no automatic synthesis
trigger. Challenge-purchase Payments reference only the checkout. `PlatformLimits` is singleton
identity 1, starts at 10/10, permits 1–10, and is effective authority.
