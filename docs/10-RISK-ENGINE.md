10 — Risk Engine

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

> Current product authority: [P0-002A — One-step business model](P0-002A-BUSINESS-MODEL.md).
> New sales use the six approved products; historical contracts retain their original rules.


Application: apps/engine risk domain/module
Runtime: Within/alongside the Trading Engine runtime
Authority: Server-side authoritative live risk decisions (Amended by Doc 45)
Primary inputs: Hot account state + active/mutable rule config + authoritative executable prices + UTC time
Primary rule: No PostgreSQL lookup per market tick
Primary goal: Evaluate account risk deterministically, prevent invalid trading actions, produce auditable eligibility facts, and trigger exactly-once terminal/locking workflows when authoritative thresholds are reached.

1. Risk Engine Mission

The Risk Engine protects the integrity of:

Challenge accounts
Funded accounts
Scaling-funded accounts
Competition accounts

It must determine risk from server-side facts, never from browser calculations.

The Risk Engine must be:

Deterministic
Decimal-safe
Restart-reconcilable
Idempotent
Evidence-rich
Broker-time aware
Provider-neutral
Concurrency-safe

2. Core Risk Principle

Risk decisions use:

Authoritative account state
+
Authoritative executable market prices
+
Snapshotted account rules
+
Authoritative broker/server time

The browser may display estimates/progress but never decides:

breach
pass
warning
scalping eligibility
news violation
position-limit eligibility
scaling target
funded failure
competition disqualification

3. Risk Profiles

Three independent profiles exist:

CHALLENGE
FUNDED
COMPETITION

Do not implement Funded by inheriting Challenge rules and disabling rules one-by-one.

Each profile must explicitly contain only the rules that apply to it.

4. Challenge Risk Profile

Challenge risk includes:

2% daily loss
4% trailing maximum drawdown
40% consistency completion rule for v2 (purchased v1 retains 50%)
<5 minute scalping classification
Historical scalping contract only: <=20% scalping-profit contribution completion gate
high-impact news restriction
10 simultaneous open-position maximum
hedging restriction
EA/bot restriction
copy-trading restriction
30-day phase deadline

Not every rule is evaluated on every tick.

5. Funded Risk Profile

Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.


6. Competition Risk Profile

Competition risk is independently snapshotted/configured per competition.

Possible controls:

daily drawdown
maximum drawdown
drawdown type
maximum open positions
maximum lot size
symbol restrictions
session restrictions
news rules
scalping rules
hedging rules
EA/bot rules
copy-trading rules

Never reuse Challenge percentages unless the competition explicitly configures them.

7. Risk Runtime State

Conceptual runtime:

RiskRuntime
- accountId
- lifecycleVersion
- profileType
- ruleSnapshotVersion

- dailyReference
- dailyFloor
- dailyBrokerDay

- highestBalance
- trailingFloor

- staticReference
- staticFloor

- totalNetProfit
- dailyRealizedNetPnl
- highestProfitableDay
- consistencyPct

- scalpingRealizedNetProfit
- scalpingPct
- scalpingCompletionState

- newsViolationCount
- activeWarnings

- positionLimit
- currentOpenPositionCount

- phaseStartedAt
- phaseDeadline

- scalingBaseline
- scalingTargetEquity
- scalingTargetState

- breachState
- previousAuthoritativeEquity
- lastAuthoritativeEquity
- lastRiskSequence

Exact TypeScript types belong in contracts/domain code.

8. Durable vs Hot State

Hot state is used for low-latency evaluation.

Durable state must preserve everything required to reconstruct correctness after restart.

Examples:

daily reference/floor
broker day
highest balance
static baseline
warnings
news violations
breach
phase deadline
rule snapshot
scaling baseline
scaling target state

Acceleration indexes may remain memory-only.

9. Rule Snapshot

At account activation, attach an immutable/versioned risk snapshot.

It may contain:

profile type
daily loss %
max drawdown %
drawdown type
position limit
consistency threshold
scalping classification
scalping completion threshold
news rules
symbol restrictions
funded mode
funded baseline
scaling baseline
competition rules
broker-time rules
version
effective timestamp

No DB lookup per tick.

10. Historical Rule Integrity

Changing a platform setting later must not silently rewrite historical rule evidence.

If active-account live rule changes are ever supported, they require:

explicit config version
effective timestamp
documented transition
audit

11. Decimal Safety

Use:

Decimal.js

or approved decimal-safe value objects for:

Balance
Equity
P&L
Percentages
Floors
Targets
Consistency
Scalping contribution

Never use native floating-point equality for authoritative risk boundaries.

12. Inclusive Boundaries

Locked risk floors are inclusive.

Equity == Floor
→ BREACH

not only:

Equity < Floor

13. Crossing Detection

Normal crossing:

previousEquity > floor
AND
currentEquity <= floor

is breach.

Recovery/hydration:

currentEquity <= floor

must also breach even if no previous-above point was observed.

14. Authoritative Equity

Conceptually:

Equity
=
Settled Balance
+
Floating P&L

Exact account/ledger semantics follow the financial model.

15. Marking Side

Risk uses Trading Engine marking semantics:

Long → Bid
Short → Ask

Never use midpoint to soften risk.

16. Feed Freshness

Price-dependent risk evaluation requires fresh/reconciled market data.

When stale:

do not invent equity
do not create price breach from stale quote
do not create scaling target from stale quote

Existing durable state remains preserved until fresh prices return.

17. Challenge Day-1 Daily Loss Initialization

On challenge activation:

DailyReference = StartingBalance

DailyFloor
=
StartingBalance × 0.98

This must happen immediately.

There must be no undefined Daily Loss state before the first broker midnight.

18. Day-1 Persistence

Challenge activation should durably seed:

accountId
brokerDay
DailyReference
DailyFloor
initializedFrom = STARTING_BALANCE
capturedAt
ruleSnapshotVersion

19. Challenge Daily Loss

New one-step challenge and funded daily DD = 2%. First-day reference = starting balance.
At 00:00 UTC, capture EOD closed balance as the broker-day reference R; dailyFloor = R × 0.98.
Keep this reference fixed until the next UTC rollover. Breach when live equity <= dailyFloor.
Historical daily-reference modes remain under their original model contract.

20. Daily Loss Breach

if Equity <= DailyFloor
→ terminal breach

Inclusive.

21. Broker Day Authority

New one-step challenge and funded daily DD = 2%. First-day reference = starting balance.
At 00:00 UTC, capture EOD closed balance as the broker-day reference R; dailyFloor = R × 0.98.
Keep this reference fixed until the next UTC rollover. Breach when live equity <= dailyFloor.
Historical daily-reference modes remain under their original model contract.

22. Broker Midnight

Daily reset boundary:

00:00 UTC

New one-step boundaries are exactly 00:00 UTC with no DST shift. Historical configured calendars remain available.

23. Daily Reset Sequence

identify broker-day rollover
→ capture authoritative EOD Balance
→ capture authoritative EOD Equity
→ DailyReference = max(Balance, Equity)
→ DailyFloor = DailyReference × 0.98
→ persist DailyRiskState
→ update hot state
→ publish account/risk event

24. Daily Reset Idempotency

Each account/broker-day must have exactly one canonical reset.

Use a durable uniqueness concept such as:

accountId + brokerDay

or equivalent.

25. Midnight Execution Race

Potential race:

trade execution
and
daily rollover

must serialize using authoritative timestamps/account sequencing.

One execution cannot be counted in both days or neither.

26. Restart Across Midnight

If Engine was offline during reset:

startup
→ determine current broker day
→ inspect last durable daily state
→ reconstruct any missing day boundary from authoritative durable evidence
→ reconcile
→ READY

Do not silently use current balance as the missed EOD reference.

27. Daily Reference and Admin Adjustment

Admin balance adjustment changes:

Balance
Equity

It does not rewrite an already captured DailyReference.

The next normal broker-day reset captures the new EOD state.

28. Daily Breach Evidence

Persist:

broker day
DailyReference
DailyFloor
Balance
Equity
previous Equity
relevant quote
provider timestamp
broker timestamp
rule version

29. Challenge Trailing Maximum Drawdown

Locked:

Maximum Drawdown = 4% trailing

Reference:

Highest Recorded BALANCE

30. Trailing State

highestBalance
=
max(previousHighestBalance, newSettledBalance)

trailingFloor
=
highestBalance × 0.96

31. Trailing Reference Never Decreases

It cannot decrease because of:

loss
floating loss
payout-like movement
restart
normal correction sequence

unless a verified correction explicitly changes the underlying historical truth through an approved correction model.

32. Trailing Does Not Stop at Starting Balance

The 4% trailing floor continues to trail upward during the phase.

It does not stop once starting balance is reached.

33. Balance vs Equity

Reference moves using:

settled Balance

Breach uses:

live Equity

34. Challenge Trailing Breach

if Equity <= trailingFloor
→ terminal breach

Inclusive.

35. New Balance High

After any settled balance increase:

if newBalance > highestBalance:
    highestBalance = newBalance
    trailingFloor = highestBalance × 0.96

Apply immediately.

36. Balance Decrease

A balance decrease:

does not lower highestBalance
does not lower trailingFloor

It may immediately reduce Equity and breach.

37. Trailing State Recovery

Startup must hydrate:

highestBalance
trailingFloor

from durable state.

Do not initialize highestBalance from only current Balance.

38. Funded Static Drawdown

Locked:

Static Max DD = 2%

Formula:

StaticFloor
=
ReferenceBaseline × 0.98

Breach:

Equity <= StaticFloor

Inclusive.

39. Non-Scaling Funded Reference

ReferenceBaseline
=
Original Funded Starting Balance

Permanent.

40. Non-Scaling Payout Does Not Reset DD

After payout:

StaticReference unchanged
StaticFloor unchanged

41. Scaling Funded Reference

ReferenceBaseline
=
Current Approved Scaling Baseline

When a scale is approved:

new baseline
→ new static floor

42. Scaling Baseline Changes Only After Approval

Do not move scaling baseline because:

Equity increased
Balance increased
target reached
payout requested
payout paid
review started

It changes only on the approved scaling transition.

43. Funded Balance Adjustment

Admin credit/debit changes:

Balance
Equity

but not StaticReference.

Re-evaluate immediately.

44. Financial Adjustments and Risk

Any actual account movement from:

payout
forfeiture
admin adjustment
scaling overshoot adjustment
correction

flows through the financial/ledger model.

Risk evaluates the resulting authoritative Balance/Equity normally.

45. Funded Reset

Only NON_SCALING funded accounts may use funded reset after breach.

Risk Engine does not price or collect the reset.

On new reset lifecycle activation:

seed fresh funded risk state

according to the funded reset rules.

46. Challenge Position Limit

Maximum Open Positions = 10

This is a pre-execution rule.

47. Position-Limit Enforcement

Before an execution that would create a position:

if openPositionCount >= 10
→ REJECT

No challenge breach solely for attempting position 11.

48. Pending Orders

Pending orders do not count toward the 10-position limit until triggered.

At trigger time, revalidate position count.

49. Position-Limit Concurrency

Two simultaneous commands must not both observe 9 and create positions 10 and 11.

Trading Engine account serialization must make this impossible.

50. Repeated Limit Attempts

Repeated rejected attempts may feed:

surveillance
support evidence
fraud/risk review

but do not become automatic challenge failure without an explicit rule.

51. Consistency Rule

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

52. Consistency Source

Use:

realized net P&L

by authoritative broker trading day.

Applicable costs follow the financial model.

53. Consistency Hot Aggregates

Maintain:

dailyRealizedNetPnl[brokerDay]
totalNetProfit
highestProfitableDay

incrementally.

54. Total Net Profit <= 0

If:

totalNetProfit <= 0

then do not divide by zero.

The account is not completion-compliant on consistency.

55. Highest Profitable Day

Only positive broker days can become:

highestProfitableDay

56. Consistency Percentage

When totalNetProfit > 0:

consistencyPct
=
highestProfitableDay
/
totalNetProfit
× 100

Pass:

<= purchased limit (40% v2; 50% v1)

57. Required Total Profit

For explanation/UX:

RequiredTotalProfit
=
HighestProfitableDay / 0.40 (v2; / 0.50 for purchased v1)

58. Target Reached but Consistency Fails

If target reached and:

consistencyPct >40%

then:

DO NOT FAIL
DO NOT AUTO-PASS
KEEP PHASE ACTIVE

Trader may continue until compliant, failed, or expired.

59. Scalping Classification

A closed realization is scalping when authoritative holding duration is:

<5 minutes

Non-scalping:

>=5 minutes

60. Scalping Aggregate

Maintain:

scalpingRealizedNetProfit
totalNetProfit

61. Scalping Percentage

When totalNetProfit >0:

scalpingPct
=
scalpingRealizedNetProfit
/
totalNetProfit
× 100

62. No Scalping Warning→Fail Model

Do NOT implement:

first scalping violation → warning
second scalping violation → fail

That is obsolete.

63. Scalping Completion Gate (Historical completion contract)

At phase target eligibility:

Historical scalping contract only: if scalpingPct <=20%
→ scalping condition satisfied

If:

Historical scalping contract only: scalpingPct >20%

then:

DO NOT FAIL
KEEP PHASE ACTIVE
SHOW/NOTIFY COMPLETION HOLD
ALLOW TRADER TO CONTINUE

until the ratio is diluted to:

<=20%

or another terminal condition occurs.

64. Scalping Gate Timing

Scalping percentage may be recalculated after each realized trade for analytics/UI.

Its business significance is:

completion eligibility

not a per-tick failure counter.

65. Scalping Can Return to Compliance (Historical completion contract)

Additional non-scalping profit may lower the percentage.

When:

Historical scalping contract only: scalpingPct <=20%

the completion hold clears.

66. Scalping With Non-Positive Total Profit

If:

totalNetProfit <=0

do not calculate a misleading percentage.

67. Scalping Evidence

Persist/reconstruct:

qualifying <5m trades
realized net P&L of those trades
total net P&L
current percentage
rule version

68. News Restriction Window

Challenge high-impact restriction:

5 minutes before
through
5 minutes after

relevant major/high-impact events.

69. News Data Source

EconomicCalendarProvider normalizes external events before runtime use.

No synchronous external provider call for every trade command.

70. News Runtime Index

Precompute by:

currency/symbol mapping
event ID
impact
restricted start
restricted end
provider/version

71. News Mapping

Forex:

event currency
→ relevant pairs

Metals/indices:

explicit configured mapping

Do not invent hidden mappings.

72. Restricted Challenge Actions

During relevant high-impact window:

open
manual close
modify SL/TP
place pending
cancel pending
pending execution

are restricted.

73. Existing Automatic SL/TP

Pre-existing automatic SL/TP may execute for market safety.

But:

it counts as a news-rule violation

according to locked challenge rules.

74. News Violation Count

First logical violation:

WARNING

Second logical violation:

TERMINAL FAILURE

75. News Idempotency

One logical prohibited action creates one violation even if multiple handlers observe it.

Use a durable evidence/idempotency key.

76. News Evidence

Persist:

account
action
symbol
event ID
impact
currency/mapping
restricted window
action time
provider/broker time
related order/position/execution
violation number
rule version

77. Warning Categories

Differentiate:

Advisory Warning
Rule Warning
Completion Hold
Terminal Breach

Examples:

News first occurrence
→ Rule Warning

consistency >40% at target
→ Completion Hold

Historical scalping contract only: Scalping >20% at target
→ Completion Hold

Equity <= floor
→ Terminal Breach

78. EA / Bots

Challenge EA/bots are prohibited.

Detection may live in separate surveillance logic.

Do not put expensive behavioral inference in the per-tick hot path without explicit design.

79. Copy Trading

Challenge copy trading is prohibited.

Detection may use:

pattern similarity
timing correlation
account linkage

but correlation alone is not proof unless a deterministic product rule explicitly says so.

80. Hedging

Challenge hedging is prohibited.

At minimum, Trading Engine must block prohibited opposite-direction exposure in the same challenge account according to final hedging policy.

Funded accounts do not inherit this automatically.

81. Challenge Phase Duration

Each challenge phase:

30 days

from authoritative activation/start.

82. Deadline Time Source

Use server-authoritative lifecycle time.

Never browser time.

83. Expiry

When authoritative time reaches/passes deadline before successful completion/review eligibility transition:

EXPIRED

through the lifecycle workflow.

84. Deadline Race

If a trade closes near the exact deadline:

target eligibility
vs
expiry

must resolve by authoritative timestamp and lifecycle serialization.

If final precedence is not explicitly documented, raise it as a documentation gap.

85. Challenge Eligibility Facts

Risk Engine provides:

profit target reached
consistency compliant
scalping compliant
no terminal breach
phase active/not expired
warning/violation state

Application service owns the review transition.

86. No Auto Pass

When all numerical conditions are eligible:

→ PENDING_ADMIN_REVIEW

not automatic PASSED.

87. Challenge Eligibility States

Useful conceptual states:

NOT_ELIGIBLE
TARGET_REACHED_CONSISTENCY_HOLD
TARGET_REACHED_SCALPING_HOLD
ELIGIBLE_FOR_ADMIN_REVIEW
PENDING_ADMIN_REVIEW
TERMINAL

Exact enum may differ.

88. Challenge Targets

One evaluation target = 12%. No later evaluation targets. No funded challenge target. Historical targets remain.

89. Profit Target Basis

Use the authoritative Product/Business Rule definition of net profit.

Do not silently substitute:

Balance profit
Equity profit
Gross P&L

for the documented completion basis.

90. Funded Scaling Target Basis

Locked:

EQUITY

not settled Balance.

91. Scaling Target Formula

ScalingTargetEquity
=
CurrentApprovedBaseline × 1.02

92. Scaling Target Crossing

Trigger:

previousEquity < target
AND
currentEquity >= target

Recovery/hydration at or above target must also reconcile the target operation if not already claimed.

93. Scaling Target Operation

When target is reached:

claim target operation idempotently
→ block new trading
→ cancel pending orders
→ market-close all open positions
→ settle executions
→ compute settled cycle result
→ remove overshoot with explicit ledger/account adjustment
→ lock for qualifying payout workflow

94. Scaling Target Is Not Just “Payout Eligible”

Old simplified behavior:

target reached
→ lock
→ payout eligible

is incomplete.

The cancel/close/settle flow is mandatory.

95. Scaling Liquidation Pricing

Use normal Trading Engine execution semantics:

Long close → Bid
Short close → Ask
spread
slippage
commission

96. Qualifying Gross

Locked:

Exact Qualifying Gross
=
2% of approved baseline

97. Overshoot

If Equity crosses beyond target:

qualifying gross remains exactly 2%

Excess is removed through explicit:

SCALING_OVERSHOOT_RESET

or canonical equivalent.

Never silently set Balance back.

98. Scaling Split Boundary

Risk Engine determines eligibility facts.

Payout/Ledger owns financial split.

Current business rules:

pre-final level
50% trader / 50% firm

final level
90% trader / 10% firm

99. Scaling Paid-Payout Counter

Only qualifying payout state:

PAID

increments the scaling cycle count.

Target detection does not.

100. Scaling Review

After two PAID qualifying payouts:

→ SUPER_ADMIN scaling review

Possible outcomes:

APPROVE
HOLD
REJECT_CONTINUE
REJECT_BREACH

101. Scaling Approval

On approval:

size doubles
new approved baseline
new static floor
counter reset 0/2

102. Reject Continue

same size
same baseline
same static floor
counter reset 0/2

103. Final Scaling Level

After fifth approved doubling:

no further size increases

But the final account continues +2% qualifying cycles under the final split.

104. Scaling vs Breach Race

Do not run two independent terminal/lock workflows concurrently.

If a pathological state can satisfy both a scaling target operation and terminal breach logic because of corrections/recovery/concurrency, precedence must be deterministic and tested.

If not defined in authoritative docs:

STOP AND RESOLVE

105. Feed Safety

If feed unhealthy:

no new price-dependent breach from stale quote
no scaling target from stale quote
no fictitious Equity
preserve durable state

106. Feed Recovery

fresh quote
→ reconcile positions
→ process required Trading Engine triggers
→ recalc Balance/Equity
→ risk evaluation
→ scaling target evaluation

Fresh price can legitimately cause a breach.

107. No Artificial Risk Pause

Risk did not “stop existing” during outage.

The system simply refuses to invent price.

Fresh authoritative price is evaluated immediately upon recovery.

108. Risk Evaluation Triggers

Risk evaluation occurs after relevant events:

market tick affecting positions
trade execution
partial close
full close
commission
swap
balance adjustment
payout/forfeiture
daily rollover
scaling approval
correction
reconciliation
feed recovery

109. Incremental Evaluation

On one symbol tick:

affected positions
→ affected accounts
→ Equity updates
→ relevant live risk only

Do not recompute all challenge history.

110. Event-Driven Rules

Primarily event-driven:

Consistency
Scalping %
Highest Balance
News count
Daily rollover

111. Recommended Tick Evaluation Order

1. Validate/update fresh quote
2. Process required SL/TP/pending triggers
3. Settle executions
4. Update Balance
5. Update HighestBalance where applicable
6. Update Floating P&L
7. Update Equity
8. Evaluate Daily Loss
9. Evaluate Trailing or Static DD
10. Evaluate Scaling Equity Target where applicable
11. Claim exactly one terminal/locking workflow
12. Publish updated risk state

112. Realized Trade Evaluation Order

settle trade
→ update Balance
→ update HighestBalance if applicable
→ update broker-day realized P&L
→ update total net profit
→ update highest profitable day
→ recalc consistency
→ classify/update scalping aggregates
→ recalc Equity
→ evaluate drawdown
→ evaluate completion facts

113. Admin Adjustment Evaluation

apply durable adjustment
→ update Balance
→ update Equity
→ keep captured DailyReference unchanged
→ keep Funded StaticReference unchanged
→ evaluate applicable risk

For Challenge highestBalance, follow the final authoritative balance-adjustment rule. If documentation conflicts, resolve before coding.

114. Breach State

Conceptual:

NONE
CLAIMING
BREACH_PROCESSING
FINALIZED

115. Breach Claim

Use durable uniqueness such as:

accountId
+
activeLifecycleVersion
+
terminalFailureCategory

or equivalent.

Only one process/operation wins.

116. Immediate Lock

Once breach claim succeeds:

block new trader trading commands

before liquidation continues.

117. Breach Finalization

claim breach
→ BREACH_PROCESSING
→ reject new trading
→ cancel pending orders
→ close open positions
→ persist executions
→ settle Balance/Equity
→ persist breach evidence
→ lifecycle FAILED
→ account FAILED
→ outbox/notification/audit

118. Multiple Breach Causes

One Equity point may satisfy both:

Daily Loss
Max Drawdown

Do not start duplicate liquidation.

Persist all relevant evidence.

Primary terminal reason precedence must be deterministic.

119. Repeated Ticks During Breach

Repeated ticks while BREACH_PROCESSING must not trigger duplicate breach/liquidation jobs.

120. Breach With No Positions

Still finalize failure exactly once.

121. Crash During Breach

Startup sees:

BREACH_PROCESSING

and continues idempotently.

Do not restore ACTIVE.

122. Breach Evidence

Persist:

breach ID
account
lifecycle version
risk profile
rule ID/type
rule snapshot/version
reference
floor/threshold
Balance
Equity
previous Equity
quote
provider timestamp
broker timestamp
Engine timestamp
affected positions
pending orders
warning history
news evidence where relevant
correlation/operation ID

123. Evidence Immutability

Do not edit breach evidence later to hide the original decision.

Corrections use compensating/correction records.

124. Risk Timeline

Admin/support should be able to reconstruct:

Daily reset
Reference change
Warning
Completion hold
News violation
Risk crossing
Breach claim
Pending cancellation
Liquidation
Final failure
Correction

125. Manual Trade Correction

A verified execution correction may affect:

Balance
daily realized P&L
consistency
scalping %
historical risk projections

Recompute affected projections using explicit correction records.

Do not edit historical execution.

126. Incorrect Historical Breach

If a technical error is verified:

preserve original breach
add correction/recovery records
audit actor/reason/evidence

Exact restoration flow belongs to Incident/Admin/Challenge/Funded lifecycle docs.

127. Optional Proximity Warnings

UI/admin may show advisory thresholds such as:

75% risk used
90% risk used

only if clearly advisory/configured.

They cannot fail an account unless made authoritative by business rules.

128. Remaining Risk Buffer

For UX:

RemainingBuffer
=
Equity - Floor

Use exact Decimal values.

Breach still uses direct Equity/Floor comparison.

129. Risk Utilization

If displayed, define formula clearly.

Never use rounded UI percentage as the breach calculation.

130. Competition Isolation

Competition risk affects only the competition account/lifecycle.

It must not change:

Challenge
Funded
Payout eligibility

131. Competition Drawdown Types

May include:

STATIC
TRAILING_BALANCE
DAILY_REFERENCE
CUSTOM

Exact formulas must be in the competition rule snapshot.

132. Custom Competition Risk

Any custom rule must be:

deterministic
documented
server-side
testable
versioned
snapshotted

133. Competition Outcome

Risk Engine may emit a breach/violation fact.

Competition domain decides:

DQ
ranking impact
other configured outcome

134. Risk Persistence

Critical changes:

DailyRiskState
HighestBalance
StaticReference
Warning
NewsViolation
Breach
ScalingTargetClaim
RiskAccountEvent
Outbox

must be durable where required.

135. Transaction Boundary

Avoid impossible durable states such as:

account FAILED
but no breach record

or:

breach exists
but account remains tradable

after a successful transaction.

136. Outbox

Critical risk transitions may emit outbox events for:

realtime
notifications
admin queue
analytics
support context

Email success is never required to finalize risk state.

137. Realtime Risk Events

Possible normalized concepts:

risk.snapshot
risk.updated
risk.warning
risk.breach_started
risk.breach_completed
challenge.completion_hold
challenge.review_eligible
funded.scaling_target_reached

Exact names belong to Realtime Contracts.

138. Risk Snapshot

Useful facts:

profile
references
floors
Balance
Equity
remaining buffer
consistency
scalping contribution
warnings
deadline
scaling target
state
feed freshness
sequence

139. Sequence / Version

Risk snapshots/events should carry version/sequence where useful.

Clients can detect stale/out-of-order state.

140. Reconnect

client reconnect
→ latest account/risk snapshot
→ establish current sequence
→ resume events

Socket events are not durable truth.

141. Startup Hydration

load active accounts
→ load rule snapshots
→ load DailyRiskState
→ load HighestBalance
→ load Funded StaticReference
→ load warning/news state
→ load/rebuild realized aggregates
→ load scaling state
→ rebuild hot risk state
→ wait for fresh quotes
→ recalc Equity
→ evaluate
→ READY

142. Startup Below Floor

If fresh reconciled state shows:

Equity <= floor

then breach immediately.

No previous crossing required.

143. Startup at Scaling Target

If scaling account hydrates:

Equity >= target

and no durable target operation exists:

claim/reconcile target operation

Do not reopen trading.

144. Startup Completion Hold

If target reached and:

consistency >40%
or
Historical scalping contract only: scalping >20%

restore completion hold.

Do not accidentally send account to admin review.

145. Risk Reconciliation

Verify:

rule snapshot
DailyReference
DailyFloor
HighestBalance monotonicity
TrailingFloor
StaticReference
warnings
news count
breach state
phase status
scaling state
realized aggregates

146. Aggregate Rebuild

System must be able to recompute from durable history:

daily realized P&L
total net profit
highest profitable day
consistency
scalping realized profit
scalping %

Hot aggregates are optimization only.

147. Reconciliation Mismatch

If projection differs from authoritative history:

record reconciliation issue
lock sensitive workflow if necessary
rebuild from durable truth
audit

Do not choose the more favorable number.

148. Broker Clock

Use shared:

Clock
BrokerClock
TradingDay

utilities.

Risk modules should not each implement timezone logic separately.

149. Test Clock

Inject time in tests.

Do not call system time deep inside pure domain policies.

150. Recommended Risk Module Structure

risk/
├── profiles/
├── daily-loss/
├── trailing-drawdown/
├── static-drawdown/
├── consistency/
├── scalping/
├── news/
├── position-limit/
├── challenge-eligibility/
├── funded/
├── scaling/
├── competition/
├── breach/
├── evidence/
├── reconciliation/
└── events/

Avoid one giant RiskService.

151. Pure Policies

Prefer pure functions for formulas:

computeDailyFloor
computeTrailingFloor
computeStaticFloor
computeConsistency
computeScalpingPct
isFloorBreached
isScalingTargetReached

I/O belongs outside pure policies.

152. Domain Independence

Risk domain must not directly depend on:

React
Socket.IO
NestJS controller decorators
Redis SDK
Provider SDK

Infrastructure provides normalized inputs.

153. No Hidden DB Calls

Pure risk policies consume already-loaded state.

Never hide a repository call inside:

isBreached()

154. Observability Metrics

Track:

risk evaluations/sec
risk evaluation latency
accounts per profile
daily-loss breaches
max/static breaches
news warnings
news failures
consistency holds
scalping holds
scaling target locks
breach claim conflicts
daily reset failures
reconciliation mismatches
risk hydration failures

155. Metrics Cardinality

Do not label metrics with:

userId
accountId
tradeId

Use logs/traces for entity detail.

156. Risk Logging

Important transitions may log:

accountId
riskProfile
ruleType
reference
floor/target
Equity
operationId
correlationId
ruleVersion

Do not INFO-log every tick evaluation.

157. Alerts

Operational alerts may include:

abnormal breach spike
risk evaluation lag
daily reset failure
reconciliation mismatch
news calendar unavailable
duplicate breach claim activity
risk hydration failure

These alerts do not change business rules.

158. Performance

Evaluate only affected accounts.

Use:

positionsBySymbol
affectedAccountIds
incremental aggregates
precomputed news windows

159. No Full Scan Per Tick

Forbidden:

tick
→ all accounts
→ all risk rules

Required:

tick(symbol)
→ affected accounts
→ price-dependent rules only

160. Risk Threshold Indexes

Introduce threshold indexes only if profiling shows they improve performance safely.

Correctness first.

161. Test Categories

Required:

unit
integration
concurrency
restart/reconciliation
feed failure
time-boundary
property/boundary tests
load/soak

162. Daily Loss Tests

Must cover:

Day-1 starting-balance seed
exact floor
one minimal unit above
below floor
balance > equity at reset
equity > balance at reset
equal at reset
broker midnight
DST transition
duplicate reset
restart across midnight
admin adjustment before reset
admin adjustment after reset

163. Trailing Drawdown Tests

Must cover:

starting highest balance
new balance high
floor moves up
loss after high
floor never decreases
Equity exact floor
Equity below floor
restart
balance correction

164. Funded Static DD Tests

Must cover:

non-scaling original baseline
profit does not move baseline
normal payout does not move baseline
admin adjustment does not move baseline
scaling approval changes baseline
exact floor breach
restart

165. Position-Limit Tests

9 → 10 success
10 → 11 reject
two simultaneous opens at 9
pending orders do not count
pending trigger at 10 rejects

166. Consistency Tests

totalNetProfit <=0
exact 40% for v2
49.999...%
50.001...%
highest profitable day changes
losing day
broker-day grouping
commission/cost inclusion
target reached while >40% for v2
later dilution to <=40% for v2

167. Scalping Tests (Historical completion contract)

4m59.999s → scalping
5m exactly → non-scalping
scalping profit aggregate
total profit <=0
exact 20%
above 20% at target → hold
no warning/fail counter
Historical scalping contract only: later non-scalping profit dilutes to <=20%
eligibility then clears

168. News Tests

outside window
exact T-5m
inside before
event timestamp
inside after
exact T+5m
irrelevant currency
mapped metal/index
open blocked
manual close blocked
modify blocked
pending place/cancel blocked
pending execution violation
automatic SL/TP executes + violation
duplicate handler does not double count
first warning
second terminal failure

169. Phase Deadline Tests

before deadline
exact deadline
after deadline
target close immediately before deadline
restart around deadline

If precedence is unresolved, test must wait for explicit business decision.

170. Breach Tests

daily breach
max DD breach
static DD breach
exact threshold
multiple breach causes
duplicate tick
two breach claimers
zero positions
crash during liquidation
restart in BREACH_PROCESSING

171. Scaling Tests

Equity below target
exact +2%
cross above +2%
target uses Equity not Balance
pending orders cancelled
open positions closed
normal execution costs applied
overshoot explicit adjustment
qualifying gross exact 2%
duplicate target event
restart during target operation
counter not incremented until PAID

172. Feed Tests

fresh feed
stale feed
no stale breach
no stale scaling target
fresh recovery
gap through risk floor
recovery-triggered breach

173. Reconciliation Tests

Create intentionally inconsistent projection state and verify:

rebuild aggregates
detect mismatch
repair from durable truth
keep account safe

174. Property / Invariant Tests

Useful invariants:

Trailing highestBalance never decreases
Trailing floor never decreases
Funded static floor unchanged by normal payout
At most one terminal breach operation per lifecycle
Historical scalping contract only: Scalping >20% never directly fails account
Completion review eligibility requires all completion gates
No risk rule uses stale quote as fresh

175. Load Tests

At target scale, validate:

10k open trades
25k open trades
hot-symbol concentration
risk evaluation burst
broker midnight reset burst
recovery burst
1k concurrent/logged-in users

176. Broker Midnight Burst

Do not synchronously perform thousands of expensive full-history calculations at 00:00.

Daily reset should use current authoritative EOD snapshots and efficient persistence.

177. Failure Injection

Simulate:

Engine crash
DB timeout
feed disconnect
Redis degradation
daily reset DB failure
duplicate outbox delivery
restart during breach
restart during scaling lock

178. Risk Incident Handling

Use:

33-INCIDENT-RUNBOOKS.md

for production incidents.

Risk-specific incidents include:

wrong breach
missed breach
daily reset failure
risk lag
stale-feed evaluation
duplicate breach
wrong scaling trigger
news-calendar failure

179. Acceptance Criteria — Challenge Daily Loss

Complete when:

Day-1 risk is seeded immediately;

broker midnight reset is authoritative;

new one-step formula uses EOD closed balance at 00:00 UTC;

floor is 2% below reference;

breach is inclusive;

reset is idempotent;

restart across midnight is safe.

180. Acceptance Criteria — Challenge Max DD

Complete when:

highest recorded Balance is authoritative;

floor trails at 4%;

highest Balance never decreases;

floor never decreases;

Equity causes breach;

inclusive boundary works;

restart preserves high-water mark.

181. Acceptance Criteria — Funded DD

Complete when:

2% static DD implemented;

non-scaling uses original funded baseline;

scaling uses approved current baseline;

normal payout does not reset baseline;

admin adjustment does not move baseline;

scaling approval moves baseline exactly once.

182. Acceptance Criteria — Consistency

Complete when:

realized net P&L used;

broker-day grouping correct;

40% v2 threshold exact;

divide-by-zero avoided;

target reached while >40% for v2 becomes completion hold;

later dilution can restore eligibility.

183. Acceptance Criteria — Scalping (Historical completion contract)

Complete when:

<5 minutes classification correct;

scalping realized net profit tracked;

ratio calculated correctly;



20% does not create automatic failure;



20% at target creates completion hold;

trader can dilute to <=20%;

no obsolete first-warning/second-breach logic remains.

184. Acceptance Criteria — News

Complete when:

relevant high-impact windows precomputed;

T-5m through T+5m enforced;

restricted actions covered;

automatic SL/TP still executes safely;

first logical violation warns;

second fails;

duplicate event cannot double count;

evidence is durable.

185. Acceptance Criteria — Breach

Complete when:

claim is idempotent;

trading locks immediately;

pending orders cancel;

open positions close;

evidence persists;

lifecycle fails exactly once;

crash/restart resumes safely;

multiple breach causes do not duplicate liquidation.

186. Acceptance Criteria — Scaling Risk

Complete when:

target uses Equity;

target = baseline ×1.02;

crossing detection works;

account locks;

pending orders cancel;

positions market-close;

settlement occurs before final cycle accounting;

overshoot is explicit;

exact 2% qualifying gross preserved;

duplicate target does not repeat operation.

187. Acceptance Criteria — Competition Risk

Complete when:

competition uses its own rule snapshot;

Challenge/Funded rules are not inherited silently;

custom risk is deterministic/versioned;

leaderboard/result logic consumes server-authoritative risk facts.

188. Acceptance Criteria — Recovery

Complete when:

startup hydrates all risk references;

stale feed does not create fictitious risk;

fresh recovery re-evaluates immediately;

hot aggregates can rebuild from durable history;

mismatches are detected and reconciled;

Engine does not become READY with unresolved critical risk state.

189. Explicit Documentation Gaps

Do not invent these if unresolved elsewhere:

Exact deadline-vs-final-trade precedence at the same timestamp
Primary breach reason precedence when multiple floors are crossed simultaneously
Exact challenge highestBalance treatment for unusual admin balance corrections if specialized docs conflict
Any future advanced cross-account hedging/copy-trading detection rule
Competition CUSTOM risk formulas

When encountered:

STOP
→ report documentation gap
→ resolve authoritative rule
→ then implement

190. Final Risk Rule

When choosing between:

more aggressive automation

and:

a deterministic auditable risk decision

choose determinism and auditability.

When choosing between:

guessing from prop-firm industry habits

and:

following the locked PropFirm V2 rule

follow PropFirm V2.

When risk state is uncertain:

do not invent
do not fabricate prices
do not silently change history
preserve evidence
reconcile

The Risk Engine must be able to explain every warning, hold, breach and scaling lock from authoritative stored facts.

191. Day 16 Settled Progress and News Boundary

Day 16 consumes authoritative closing realizations from `trade_executions`; it does not settle
executions or derive realized money. Each execution is applied once under the
`CHALLENGE_SETTLED_EXECUTION_METRICS` idempotency scope and the Challenge TradingAccount lock.
An already COMPLETED operation replays from its stored result even after review locking, breach
processing, failure, or expiry, provided its authoritative fingerprint still matches. A previously
unapplied execution still requires an eligible ACTIVE lifecycle and cannot add post-terminal
completion progress.
The broker day comes only from the configured BrokerCalendar. Daily profit is updated first, then
total net profit and the highest positive current broker-day result are recomputed from the full
daily projection, so a late same-day loss can lower a formerly high profitable day.

Holding duration runs from the position's original `opened_at` to each realization's `executed_at`;
less than five minutes is scalping and exactly five minutes is not. Scalping profit is a signed sum.
Consistency and scalping percentages exist only while total net profit is positive. Current v2 one-step consistency is compliant at exactly 40%; purchased v1 retains 50% and historical scalping gates retain their original threshold. Telemetry is persisted at the physical eight-decimal scale. Completion compares the unrounded settled consistency ratio against the purchased rule; rounded telemetry cannot decide eligibility. A greater scalping
percentage is an ACTIVE completion hold, not a warning or failure.

Only HIGH economic events are restricted in the inclusive five-minute window. Forex relevance
uses normalized base/quote currencies; metals and indices require an explicit relevance adapter.
Calendar-unavailable evaluation is explicit and does not choose allow or deny. The first logical
account/attempt violation writes immutable news evidence, `NEWS_RESTRICTION_WARNING`, and
`ChallengeNewsWarningIssued`. The second invokes the same lifecycle-wide Day 15 terminal-claim
primitive inside that transaction with rule `NEWS-010`; the account becomes `BREACH_PROCESSING`,
not immediately FAILED. The shared terminal primitive accepts a discriminated risk-floor or news
cause and derives the canonical rule IDs and nullable threshold/reference columns from that cause.

No tick ingestion, provider sync, order matching, liquidation, Redis, BullMQ, Socket.IO, or live
Engine orchestration is part of this boundary. Exact completion versus a new terminal breach at
the same authoritative boundary and calendar-outage allow/deny both remain UNRESOLVED. The internal
completion boundary can carry an authoritative simultaneous-new-breach timestamp and returns the
unresolved result without mutation when it equals the qualification timestamp; discovering both
facts in live orchestration is not implemented by Day 16.
