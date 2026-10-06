11 — Challenge Rules

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

> Current product authority: [P0-002A](P0-002A-BUSINESS-MODEL.md).
> ONE STEP ONLY; historical contracts retain their original model rules.


Project: PropFirm V2
Domain: Challenge lifecycle, rules, risk, eligibility, review and reset
Canonical Rule Authority: 44-PIPZORA-LABS-PRODUCT-CONTRACT.md & 45-CHALLENGE-RISK-QUALIFICATION-CONTRACT.md (Historical: 04-BUSINESS-RULES.md)
Risk Implementation: 10-RISK-ENGINE.md
Trading Implementation: 09-TRADING-ENGINE.md
Payments: 12-PAYMENTS-PAYOUTS.md
Purpose: Operational specification for challenge accounts (retained for historical context and non-conflicting operational details).

1. Authority and Scope

This document explains how Challenge rules operate.

If this document conflicts with:

01-PRODUCT-REQUIREMENTS.md
04-BUSINESS-RULES.md

the higher-authority rule wins.

This document must not silently invent:

new targets
new drawdown values
minimum trading days
inactivity failure
new payout rights
new funded rules
new trading restrictions

2. Supported Challenge Models

ONE STEP ONLY. New purchases offer exactly six products:

| Account size | Price (USD) |
| --- | ---: |
| $5,000 | $10 |
| $10,000 | $20 |
| $25,000 | $50 |
| $50,000 | $100 |
| $100,000 | $200 |
| $200,000 | $400 |

One evaluation has a 12% profit target, 2% daily DD with an EOD closed-balance/broker-day reference
at 00:00 UTC, 4% TRAILING maximum DD with NO LOCK, and a 40% consistency completion gate for new v2 sales.
Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.


3. Supported Account Sizes

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


4. Profit Targets

ONE STEP ONLY. One evaluation target = 12%; equality qualifies on realized net profit. Historical targets remain under their purchased contracts.

5. Challenge Risk Summary

Current new-sale rules are defined in [P0-002A](P0-002A-BUSINESS-MODEL.md).

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


6. Challenge Account Identity (Historical contracts only)

Each challenge phase receives its own public trading account ID.

Internal database identifiers remain opaque.

7. 1-Step Account ID

Format:

1S000001

Rule:

ID-003

8. 2-Step Account IDs (Historical contracts only)

Phase 1:

2S1P000001

Phase 2:

2S2P000001

Rule:

ID-004

9. 3-Step Account IDs (Historical contracts only)

3S1P000001
3S2P000001
3S3P000001

Rule:

ID-005

10. Separate Phase Account (Historical contracts only)

Each phase is a new TradingAccount.

Example:

2-Step Phase 1
2S1P000421

approved
↓

2-Step Phase 2
2S2P000421

Do not reactivate or rename the Phase 1 account into Phase 2.

11. Challenge Attempt Identity

Base attempt:

2S1P000421

First reset:

2S1P000421-R1

Second reset:

2S1P000421-R2

Rule:

ID-007

12. Reset Attempt History

Reset creates:

new attempt
new TradingAccount
fresh risk state
fresh timer

It does not delete:

previous trades
previous failure
previous breach
previous warnings
previous review
previous account events

Rule:

ID-008
RESET-CH-006

13. Challenge Purchase Flow — Paid

Trader selects model + size
→ server creates ChallengeOrder
→ Payment created
→ payment awaiting confirmation
→ PaymentProvider reports CONFIRMED
→ order completes
→ challenge lineage created
→ Phase 1 attempt created
→ TradingAccount created
→ rule snapshot attached
→ Day-1 risk state initialized
→ account activated

14. No Account Before Payment Confirmation

Paid challenge account must not become active on:

CREATED
DETECTED
CONFIRMING

Only:

CONFIRMED

Rule:

PMT-002

15. Duplicate Payment Webhook

Duplicate provider confirmation must not create:

two challenges
two Phase 1 accounts
duplicate ledger effects
duplicate affiliate commission

Rule:

PMT-008
DATA-001
DATA-002

16. Free Coupon Flow

If valid coupon reduces final price to:

$0

then:

validate coupon
→ consume coupon atomically
→ order COMPLETED/FREE
→ create Challenge
→ create Phase 1 account
→ initialize risk
→ activate

No crypto payment is required.

Rule:

PMT-007

17. Coupon and Affiliate Code

One purchase may use:

coupon
OR
affiliate code

Never both.

Rule:

CPN-001

18. Challenge Activation

Before TradingAccount becomes ACTIVE, server must have:

challenge lineage
phase definition
attempt
public account ID
starting Balance
rule snapshot
phase target
deadline
Day-1 DailyReference
Day-1 DailyFloor
trailing HighestBalance
trailing floor

19. Activation Atomicity

Account must never become safely tradeable with partial challenge state.

If required state creation fails:

do not activate

Retry safely/idempotently.

20. Phase Timer (Historical contracts only)

Each phase:

30 days

Rule:

CH-005

At activation:

startedAt = authoritative server timestamp
deadlineAt = startedAt + 30 days

21. Phase Timer Starts Per Phase (Historical contracts only)

Phase 2/3 does not reuse Phase 1 start date.

Each newly approved phase receives:

new startedAt
new deadlineAt

22. Phase Timer After Reset (Historical contracts only)

A reset creates:

new attempt
fresh 30-day timer

The failed attempt's timer remains historical.

23. No Minimum Trading Days

There is no launch requirement such as:

minimum 3 days
minimum 5 days
minimum 10 days

Rule:

CH-006

24. No Inactivity Rule

There is no challenge failure because the trader did not trade for a certain number of days.

Rule:

CH-007

25. Phase Deadline

At authoritative deadline:

if phase has not validly completed/reached review state
→ EXPIRED

Rule:

CH-009

26. Deadline Enforcement

Use:

scheduler/worker
+
defensive application/Engine checks

Do not depend on the trader refreshing a page.

27. Deadline vs Browser

Browser clock cannot decide:

expired
not expired

Server timestamp is authoritative.

28. Exact Deadline Race

If final qualifying execution occurs at exactly the deadline and precedence is not yet formally defined:

do not guess

Use the explicit unresolved rule marker from 04-BUSINESS-RULES.md.

29. Challenge Day-1 Daily Loss

At activation:

DailyReference
=
StartingBalance

DailyFloor
=
StartingBalance × 0.98

Rule:

RISK-CH-DL-002

30. Why Day-1 Initialization Is Mandatory

Without Day-1 initialization, an account could trade before the first broker midnight with no valid Daily Loss reference.

This is forbidden.

Activation must seed risk first.

31. Example — Day 1

Starting Balance:

$100,000

DailyReference:

$100,000

DailyFloor:

$98,000

If live Equity becomes:

$98,000

the challenge breaches.

32. Daily Loss Limit

2%

Rule:

RISK-CH-DL-001

33. Daily Reset Time

At:

00:00 UTC

not:

UTC necessarily
user local timezone
API server timezone
browser timezone

34. Daily Reset Formula

At broker day rollover:

DailyReference
=
EOD closed balance (new one-step mode)

Rule:

RISK-CH-DL-003

35. Daily Floor

DailyFloor
=
DailyReference × 0.98

Rule:

RISK-CH-DL-004

36. Daily Loss Breach

Live Equity <= DailyFloor
→ terminal failure

Rule:

RISK-CH-DL-005

Inclusive.

37. Example — Balance Higher

EOD:

Balance = $104,000
Equity  = $103,200

Reference:

$104,000

Floor:

$101,920

38. Example — Equity Higher

EOD:

Balance = $104,000
Equity  = $105,000

Reference:

$105,000

Floor:

$102,900

39. Floating P&L and Daily Loss

Live Equity includes floating P&L.

Therefore:

floating loss can breach Daily Loss

even if the position has not closed.

40. Daily Reference Does Not Move Intraday

Once captured for the broker day:

DailyReference remains fixed

until the next broker day reset.

Do not continuously trail it intraday.

41. Admin Adjustment and Daily Reference

Admin balance adjustment changes current:

Balance
Equity

but not an already captured DailyReference.

Rule:

RISK-CH-DL-010
BAL-005

42. Next Day After Adjustment

At next broker reset:

EOD closed balance (new one-step mode)

naturally captures the adjusted state.

43. Broker DST

New one-step broker-day risk uses the UTC calendar with no DST shift. Historical configured calendar infrastructure remains available.

Rule:

RISK-CH-DL-008

44. Daily Reset Idempotency

Exactly one Daily Risk state per:

account
+
broker trading day

Rule:

RISK-CH-DL-009

45. Engine Offline at Midnight

On recovery:

determine current broker day
→ load previous durable risk state
→ reconstruct missed rollover from authoritative durable evidence
→ reconcile
→ continue

Do not simply use current Balance as the missing EOD reference.

46. Challenge Maximum Drawdown

4% trailing

Rule:

RISK-CH-MD-001

47. Trailing Reference

HighestBalance
=
highest recorded settled Balance

Rule:

RISK-CH-MD-002

48. Trailing Floor

TrailingFloor
=
HighestBalance × 0.96

Rule:

RISK-CH-MD-003

49. Initial Trailing State

At activation:

HighestBalance = StartingBalance
TrailingFloor = StartingBalance × 0.96

50. New Settled Profit

If a trade closes and Balance reaches a new high:

HighestBalance = new Balance
TrailingFloor = HighestBalance × 0.96

immediately.

51. Floating Profit

Floating profit:

raises Equity
does not raise HighestBalance

until it becomes settled Balance.

Rule:

RISK-CH-MD-006

52. Trailing Reference Never Decreases

Under normal lifecycle:

HighestBalance never decreases
TrailingFloor never decreases

Rule:

RISK-CH-MD-004

53. Trailing Never Stops at Initial Balance

The floor continues upward as Balance makes new highs.

Rule:

RISK-CH-MD-005

54. Maximum Drawdown Breach

Live Equity <= TrailingFloor
→ terminal failure

Rule:

RISK-CH-MD-007

Inclusive.

55. Example — Trailing DD

Starting:

Balance = $100,000
HighestBalance = $100,000
Floor = $96,000

Later realized profit:

Balance = $110,000

Now:

HighestBalance = $110,000
Floor = $105,600

If Equity later becomes:

$105,600

the account breaches.

56. Daily Loss and Max DD Are Independent

Both apply simultaneously.

An account may be above one floor but below the other.

The stricter live constraint is whichever threshold is reached first.

57. Multiple Breach Conditions

If one Equity update crosses both:

DailyFloor
TrailingFloor

then:

one terminal liquidation workflow

not two.

Rule:

BREACH-004

58. Profit Target Accounting

Challenge target is evaluated from the authoritative challenge profit basis defined in Business Rules / Ledger model.

Do not substitute UI floating P&L unless the authoritative formula specifically includes it.

59. Consistency Threshold

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

60. Consistency Formula

Highest Profitable Broker Day
/
Total Net Profit
× 100

Rule:

CONS-002

61. Consistency Uses Realized Net P&L

Use:

realized net P&L

grouped by broker trading day.

Rule:

CONS-004

62. Losing Days

A losing day:

reduces Total Net Profit

but does not become Highest Profitable Day.

63. Zero/Negative Total Net Profit

If:

Total Net Profit <=0

the account cannot be considered consistency-compliant for completion.

No division by zero.

64. Required Total Profit

For explanation:

RequiredTotalProfit
=
HighestProfitableDay / 0.40 (v2; / 0.50 for purchased v1)

Rule:

CONS-007

65. Consistency Example

Suppose:

Highest Profitable Day = $1,000
Total Net Profit = $4,000

Then:

1,000 / 4,000 = 25%

Compliant under the 40% current one-step threshold.

Required total:

1,000 / 0.40
=
$2,500 (v2; v1 required $2,000)

66. Target Reached but Consistency Fails

If target reached while:

consistency >40%

then:

phase remains ACTIVE
trading continues
do not fail
do not send to Admin review

Rule:

CONS-008

67. Consistency Dilution

Additional profitable trading may increase Total Net Profit and reduce the ratio.

When:

consistency <=40%

that completion blocker clears.

68. Scalping Classification

A trade realization is scalping when authoritative duration is:

<5 minutes

Rule:

SCALP-001

69. Five-Minute Boundary

4m 59.999s
→ SCALPING

5m 00.000s
→ NON_SCALPING

70. Scalping Profit Contribution

When Total Net Profit >0:

ScalpingContribution
=
Scalping Realized Net Profit
/
Total Realized Net Profit
× 100

Rule:

SCALP-002

71. Scalping Completion Threshold (Historical completion contract)

Required:

<=20%

Rule:

SCALP-005

72. Scalping Is a Completion Gate (Historical completion contract)

Scalping contribution is not a warning counter.

It is evaluated as a completion condition.

Historical scalping contract only: 73. Target Reached but Scalping >20%

If:

target reached
AND
Historical scalping contract only: ScalpingContribution >20%

then:

DO NOT FAIL
DO NOT PASS
DO NOT SEND TO ADMIN REVIEW
KEEP PHASE ACTIVE

Rule:

SCALP-006

74. Scalping Dilution (Historical completion contract)

Trader may continue trading.

Additional non-scalping realized profit may lower:

ScalpingContribution

Once:

<=20%

the completion blocker clears.

Rule:

SCALP-007

75. Obsolete Scalping Rule

Do not implement:

first scalping violation → warning
second scalping violation → fail

Rule:

SCALP-008

This is explicitly obsolete.

76. Scalping Example (Historical completion contract)

Current:

Total Net Profit = $10,000
Scalping Profit = $3,000

Contribution:

30%

If profit target is already reached:

phase remains ACTIVE on scalping completion hold

If later non-scalping profit raises Total Net Profit to:

$15,000

then:

3,000 / 15,000 = 20%

Scalping condition becomes compliant.

77. Challenge Weekend Holding

Allowed.

Rule:

TR-CH-001

78. Challenge Overnight Holding

Allowed.

Rule:

TR-CH-002

79. Stop Loss

Optional.

Rule:

TR-CH-006

80. Take Profit

Optional.

Rule:

TR-CH-007

81. EA / Bots

Challenge EA/bot trading is prohibited.

Rule:

TR-CH-003

Detection may be surveillance-based.

Do not perform expensive behavioral inference in the per-tick risk loop.

82. Copy Trading

Challenge copy trading is prohibited.

Rule:

TR-CH-004

Signals alone do not automatically prove violation unless authoritative review/evidence policy says so.

83. Hedging

Challenge hedging is prohibited.

Rule:

TR-CH-005

Trading Engine should block deterministically prohibited opposite exposure according to the implemented same-account hedging definition.

84. Open Position Maximum

10 simultaneous OPEN positions

Rule:

TR-CH-008

85. Pending Orders

Pending orders:

do not count

toward the 10-position limit before execution.

Rule:

TR-CH-009

No separate pending-order count limit is currently defined.

86. 10th Position

If open count = 9 and valid order executes:

new count = 10
→ allowed

87. 11th Position

If open count = 10:

execution that would create 11th
→ reject

Rule:

TR-CH-010

88. 11th Attempt Is Not Failure

The rejected 11th execution:

does not fail challenge

Rule:

TR-CH-011

89. Pending Order Trigger at Limit

If:

pending order triggers
AND open position count = 10

then execution is rejected.

The pending order must not become position 11.

90. Position-Limit Concurrency

Two simultaneous executions when count = 9 must serialize.

Valid result:

one creates position 10
one is rejected

Never:

both create → 11 positions

91. No Maximum Lot Rule

No challenge-wide maximum lot rule is currently defined.

Symbol/provider minimum/step/margin rules still apply.

Do not invent a prop-firm lot cap.

92. High-Impact News Only

News restriction applies to:

HIGH-impact

events.

Rule:

NEWS-001

93. News Restricted Window

T-5 minutes
through
T+5 minutes

Rule:

NEWS-002

94. News Boundary

The restricted interval includes its documented boundary.

Implementation must use precise authoritative timestamps.

95. Prohibited News Action — Open

Opening new trade during relevant restricted window is prohibited.

Rule:

NEWS-003

96. Prohibited News Action — Manual Close

Manual close is prohibited.

Rule:

NEWS-004

97. Prohibited News Action — Modify SL/TP

Manual modification prohibited.

Rule:

NEWS-005

98. Prohibited News Action — Place Pending

Prohibited.

Rule:

NEWS-006

99. Prohibited News Action — Cancel Pending

Prohibited.

Rule:

NEWS-007

100. Pending Execution During News

If a pre-existing pending order triggers during relevant restricted window:

execution is treated as prohibited news activity

Rule:

NEWS-008

Trading Engine/Risk policy determines safe execution handling and violation evidence.

101. Automatic SL/TP During News

Pre-existing automatic SL/TP may execute for market/risk safety.

It still counts as a news-rule violation.

Rule:

NEWS-009

102. News First Violation

First logical violation:

WARNING

Rule:

NEWS-010

103. News Second Violation

Second logical violation:

BREACH / FAILED

Rule:

NEWS-010

104. News Violation Idempotency

One logical prohibited action:

one violation

even if:

API
Engine
Risk Engine
worker

all observe it.

Rule:

NEWS-011

105. Forex News Relevance

Currency-based mapping.

Example:

USD high-impact event
→ EURUSD
→ GBPUSD
→ USDJPY
...

Rule:

NEWS-012

106. Metals / Indices News Mapping

Use explicit configured mapping.

Rule:

NEWS-013

Do not invent hidden hardcoded mappings.

107. News Provider

Use:

EconomicCalendarProvider

normalized into platform event model.

Rule:

NEWS-014

108. Admin Calendar Correction

Legitimate calendar correction requires:

before
after
reason
actor
timestamp
audit

Rule:

NEWS-015

109. Supported Markets

Challenge trading supports:

Forex
Metals
Indices

No crypto trading instruments.

Rule:

MKT-001

110. Leverage

Forex   1:30
Metals  1:10
Indices 1:10

Rules:

MKT-002
MKT-003
MKT-004

111. Symbol Tradability

Admin can allow/deny symbols.

Provider/broker symbol specifications are authoritative where available.

Rule:

MKT-005

112. Execution Price

Browser does not decide fill price.

Engine uses authoritative normalized:

Bid
Ask
spread
slippage
commission
swap

113. Long Marking

Long:

mark/close at Bid

Rule:

EXEC-002

114. Short Marking

Short:

mark/close at Ask

Rule:

EXEC-003

115. Spread

Base:

Ask - Bid

Optional Admin markup may be applied.

Rules:

EXEC-005
EXEC-006

116. Slippage

Admin-configurable:

per symbol
per category

Categories:

MARKET
STOP
STOP_LOSS
TAKE_PROFIT

Rules:

EXEC-007
EXEC-008

117. Commission

Default:

provider/broker

Admin may override per symbol.

Rule:

EXEC-010

118. Swap

Default:

provider/broker

Admin may override.

Rule:

EXEC-011

119. Insufficient Margin

reject immediately

Rule:

EXEC-012

120. Feed Unavailable

If feed stale/unhealthy:

reject new price-dependent trading actions
preserve positions
do not execute from stale/fake price

Rules:

FEED-001
FEED-002

121. Feed Outage and Risk

Do not invent breach from stale quote.

Rule:

FEED-003

122. Feed Recovery

On fresh recovery:

reconcile
process legitimate triggers
re-mark positions
recalculate Equity
evaluate risk

Rule:

FEED-004

123. Completion Eligibility

Challenge phase can become numerically eligible only when all applicable conditions are satisfied.

At minimum:

profit target reached
consistency <=40%
Historical scalping contract only: scalping contribution <=20%
no terminal breach
not expired

124. Completion Hold Reasons

Useful conceptual reasons:

TARGET_NOT_REACHED
CONSISTENCY_ABOVE_LIMIT
SCALPING_CONTRIBUTION_ABOVE_LIMIT
TERMINAL_RISK
EXPIRED

Do not convert completion holds into failure.

125. Numerical Eligibility Does Not Auto-Pass

When all numerical completion conditions are satisfied:

→ PENDING_ADMIN_REVIEW

not:

→ PASSED

Rule:

CH-010
CH-011

126. Eligibility Snapshot

When moving to Admin review, capture:

challenge
phase
attempt
account ID
rule snapshot version
starting balance
current settled balance
current equity
net profit
profit target
highest profitable day
consistency %
scalping realized profit
scalping %
DailyReference
DailyFloor
HighestBalance
TrailingFloor
news warnings/violations
position count
pending orders
phase start
phase deadline
trading summary
relevant fraud/surveillance references
known support dispute
known technical incident

127. Eligibility Snapshot Is Evidence

The snapshot supports review.

It must not be edited later to hide the original values.

Corrections are additive/audited.

128. Account Lock During Review

When phase enters:

PENDING_ADMIN_REVIEW

new trading should be locked.

The numerical phase is complete and awaiting human decision.

129. Admin Review Workspace

Admin should see:

eligibility snapshot
trade history
risk events
news evidence
consistency
scalping contribution
EA/bot signals
copy-trading signals
hedging signals
support disputes
technical incidents
fraud indicators
prior warnings

130. Review Decision — APPROVE

Supported.

Rule:

CH-013

131. Approve Non-Final Phase

current attempt PASSED
→ phase completed
→ next phase created
→ new public account ID
→ new TradingAccount
→ new rule snapshot
→ fresh 30-day timer
→ Day-1 risk initialized
→ ACTIVE

132. Approve Final Phase

final challenge phase PASSED
→ challenge passed
→ KYC REQUIRED

Funded account does not activate until KYC approval.

133. Review Decision — HOLD

Supported.

Rule:

CH-014

134. Hold Meaning

HOLD:

does not pass
does not fail automatically
does not progress

Reason required.

135. Held Trading State

Safe launch behavior:

trading remains locked

while review is held.

Do not resume automatically unless the authorized workflow explicitly returns the phase to ACTIVE.

136. Review Decision — REJECT

Supported.

Rule:

CH-015

137. Reject Result

Current launch interpretation:

REJECT
→ FAILED

with:

reason
evidence
audit
reset/new challenge options

138. Review Audit

Every review records:

challenge
phase
attempt
decision
reason
Admin
timestamp
eligibility snapshot

139. Challenge Failure Causes

Possible terminal unsuccessful causes include:

Daily Loss breach
Maximum Drawdown breach
Second relevant news violation
Admin rejection
Deadline expiry
other explicitly documented deterministic challenge-rule breach

Do not invent hidden failure categories.

140. Consistency Is Not Failure

consistency >40%

at target:

completion hold

not failure.

141. Scalping Contribution Is Not Failure (Historical completion contract)

Historical scalping contract only: ScalpingContribution >20%

at target:

completion hold

not failure.

142. Position Limit Attempt Is Not Failure

Attempting 11th position:

order rejection

not failure.

143. Terminal Breach Claim

When terminal risk breach occurs:

claim exactly once

Rule:

BREACH-003

144. Terminal Breach Sequence

claim breach
→ lock account
→ reject new trading
→ cancel pending orders
→ market-close open positions
→ settle executions
→ persist evidence
→ FAILED
→ notification
→ audit/outbox

Rule:

BREACH-001

145. Repeated Ticks During Breach

Must not:

close positions twice
create duplicate breach
send duplicate failure

146. Crash During Breach

If Engine restarts with breach state:

PROCESSING

resume idempotently.

Never restore account to ACTIVE merely because process restarted.

147. Breach Evidence

Persist:

rule ID
rule snapshot
reference
floor
Balance
Equity
previous Equity
relevant quote
provider timestamp
broker timestamp
positions
pending orders
operation/correlation ID

148. Wrong Technical Breach

Verified technical correction:

preserve original breach
→ append correction/recovery
→ reason
→ evidence
→ Admin audit

Rule:

BREACH-005
CORR-001
CORR-002
CORR-003

149. Failed Challenge UI

Trader may still view:

challenge status
failure reason
risk details
trade history
account history
reset availability
reset price
buy-new option

Account trading controls are disabled.

150. Buy New After Failure

Trader may always purchase a new challenge subject to account-count/platform limits.

Rule:

RESET-CH-001

151. Challenge Reset Eligibility

Paid challenge reset:

same failed phase
new attempt

Rule:

RESET-CH-002

152. Reset P&L Basis (ResetPnl)

ResetPnl = net realized trading P&L of the failed ChallengePhaseAttempt after mandatory liquidation/settlement.

Include:
- realized trade P&L
- commission
- swap

Exclude:
- floating P&L
- other phases
- prior attempts
- Challenge purchase price
- refund
- Admin promotional credit
- technical compensation
- non-trading balance adjustment

153. Reset Price — ResetPnl <=0 (Historical contracts only)

Base Challenge Price

Rule:
RESET-CH-003

154. Reset Price — ResetPnl >0 (Historical contracts only)

Phase 1 → 10 × Base Price
Phase 2 → 20 × Base Price
Phase 3 → 30 × Base Price

Rule:
RESET-CH-004

155. Reset Examples (Historical contracts only)

Base price:

$100

Failed Phase 1 with positive overall P&L:

$1,000

Failed Phase 2 with positive overall P&L:

$2,000

Failed Phase 3 with positive overall P&L:

$3,000

156. Old Reset Multipliers

Any older reset multiplier rules are obsolete.

Do not reintroduce them from old code.

157. Paid Reset Flow

failed attempt
→ calculate reset price
→ create reset order
→ crypto payment
→ CONFIRMED
→ create new phase attempt
→ create new TradingAccount
→ apply -Rn display suffix
→ starting Balance reset
→ new 30-day timer
→ new Day-1 risk state
→ ACTIVE

158. Reset Does Not Change Phase

Example:

2-Step Phase 2 failed
→ reset
→ still Phase 2

not Phase 1.

159. Reset Starting Balance

New reset attempt starts from the phase's original configured challenge account size.

It does not carry:

old P&L
old HighestBalance
old DailyReference
old warnings

as active state.

Old history remains stored.

160. Reset News Warning State

New reset attempt begins with fresh challenge-attempt rule state.

Historical news violations remain on prior attempt.

161. Reset Scalping State

New attempt starts fresh:

scalping aggregate
consistency aggregate
daily risk
trailing risk

for that attempt.

162. Free Reset

SUPER_ADMIN only.

Rule:

RESET-CH-005

Allowed legitimate reasons:

gift
giveaway
promotion
verified technical compensation

163. Free Reset Audit

Required:

reason category
free reset reference
Admin
timestamp
old attempt
new attempt
audit

164. Free Reset Does Not Rewrite History

Old failed account remains intact.

Rule:

RESET-CH-006

165. Multiple Active Challenges

Allowed subject to Admin-configurable account limits.

Rule:

ACC-001

166. Active Challenge Limit Concurrency

Two simultaneous purchases/activations must not bypass configured maximum.

Enforce transactionally.

167. Account Suspension

If user is suspended:

login blocked
trading blocked
payouts blocked
active sessions revoked
history retained

Challenge state/history remains stored.

Rule:

USER-001

168. User Reactivation

Reactivation does not create fresh Challenge attempt automatically.

Existing account states remain what they were.

Fresh login required.

169. Platform Mode — NORMAL

Challenge trading follows normal account/risk/feed rules.

170. Platform Mode — READ_ONLY

Challenge trading actions are unavailable according to system-mode semantics.

Do not let Challenge module independently redefine READ_ONLY.

171. Platform Mode — TRADING_DISABLED

New trading execution disabled.

Existing position handling follows System/Engine rules.

172. Platform Mode — MAINTENANCE

Challenge actions follow maintenance policy.

173. Emergency Trading Controls

Highly protected separate controls can:

disable new/pending execution
close all platform positions

Challenge module must honor them.

174. Challenge Rule Snapshot

Every attempt receives a versioned rule snapshot.

Recommended contents:

model
phase
size
profit target
daily loss %
max DD %
consistency %
scalping threshold
news restriction
position limit
EA rule
copy rule
hedging rule
symbol restrictions
phase duration
broker-time policy

175. Historical Rule Changes

Changing Admin/product settings later must not silently alter old attempt evidence.

If live migration is intentionally supported:

explicit new rule version
effective timestamp
migration
audit

176. Challenge Data Persistence

Critical durable data includes:

challenge lineage
phase
attempt
TradingAccount
public ID
product snapshot
rule snapshot
startedAt
deadlineAt
DailyReference
DailyFloor
HighestBalance
TrailingFloor
realized P&L aggregates
consistency
scalping aggregate
news events
warnings
breach
review
reset history

177. No DB Read Per Tick

Challenge Risk Engine hot path must not query PostgreSQL per tick.

Durable Challenge/risk state is loaded into Engine memory.

Rule:

DATA-005

178. Reconciliation

On startup/recovery verify:

active challenge attempt
rule snapshot
Balance
open positions
pending orders
DailyReference
DailyFloor
HighestBalance
TrailingFloor
warnings
news count
consistency aggregates
scalping aggregate
breach state
deadline

179. Startup Below Risk Floor

If fresh reconciled Equity is already:

<= applicable floor

the account breaches.

No prior crossing observation is required.

180. Startup Completion Hold

If target reached and:

consistency >40%
or
Historical scalping contract only: ScalpingContribution >20%

restore:

ACTIVE completion hold

not PENDING_ADMIN_REVIEW.

181. Startup Pending Review

If durable state says:

PENDING_ADMIN_REVIEW

account remains locked for trading after restart.

182. Challenge Realtime State

Frontend may receive:

challenge.progress
risk.updated
risk.warning
challenge.completion_hold
challenge.review_eligible
challenge.status

Exact event names follow Realtime Events doc.

183. Realtime Is Not Authority

Socket event loss must not change Challenge state.

On reconnect:

reload authoritative snapshot

184. Challenge API Read Model

Trader should be able to retrieve:

model
size
phase
status
public account ID
start
deadline
target
current net profit
consistency
scalping contribution
daily risk
max DD
warnings
review status
reset availability

185. Challenge Progress — Target

Example:

Target                  12%
Current Net Profit      11.8%
Status                  NOT_REACHED

186. Challenge Progress — Consistency

Example:

Current                 18.2%
Required                <= purchased limit (40% v2; 50% v1)
Status                  COMPLIANT

187. Challenge Progress — Scalping (Historical completion contract)

Example:

Current                 24.1%
Required                <=20%
Target reached          yes
Status                  COMPLETION_HOLD

Do not label:

FAILED

188. Challenge Progress — Daily Loss

Show:

DailyReference
DailyFloor
Current Equity
Remaining Buffer
Broker Day

189. Challenge Progress — Maximum DD

Show:

HighestBalance
TrailingFloor
Current Equity
Remaining Buffer

190. Warning Display

Warnings should identify:

type
occurred at
relevant rule
evidence summary
current consequence

Example:

NEWS_WARNING_1

191. Admin Review Queue Filters

Useful filters:

model
phase
size
review age
target %
consistency
scalping contribution
news warnings
fraud flag
support dispute
country

192. Admin Review Comparison

For every completion rule show:

Rule
Required
Actual
State
Evidence

Example:

Consistency
<=20%
18.2%
PASS

193. Support View

Support should be able to explain:

target
daily loss
max DD
consistency
scalping hold
news warning
deadline
review state
failure reason
reset price

using server-calculated values.

194. Support Cannot Review Challenge

Support cannot:

approve
hold
reject
reset for free
change breach
change target

They may investigate/explain/escalate.

195. Challenge Review Audit

Review records are append-oriented.

Do not overwrite a prior review to make history cleaner.

196. Trade Correction Impact

A verified technical trade correction may affect:

Balance
P&L
HighestBalance
consistency
scalping contribution
risk evidence
completion eligibility

Recompute affected derived projections explicitly.

197. Manual Correction Authority

Only authorized Admin/system corrective workflow.

Support cannot perform it.

198. No Hidden Challenge Rules

Do not implement:

minimum trading days
minimum number of trades
maximum lot size
challenge payout
challenge profit split
inactivity fail
mandatory SL
mandatory TP
crypto instruments
trader 2FA requirement

unless authoritative requirements change.

199. No Automatic KYC Before Final Approval

KYC begins only after final challenge approval.

Do not block earlier phases waiting for KYC under current launch rules.

200. No Automatic Funded Activation Before KYC

Final challenge approval:

→ KYC REQUIRED

Funded:

only after KYC APPROVED

201. Transition Table

Current

Event

Next

Payment pending

Payment confirmed

Phase 1 attempt created

Attempt ready

Activate

ACTIVE

ACTIVE

Daily-loss breach

FAILED

ACTIVE

Max-DD breach

FAILED

ACTIVE

Second news violation

FAILED

ACTIVE

Deadline reached

EXPIRED

ACTIVE

Target + Consistency + Scalping compliant

PENDING_ADMIN_REVIEW

ACTIVE

Target + consistency >40%

ACTIVE / completion hold

ACTIVE

Historical scalping contract only: Target + Scalping >20%

ACTIVE / completion hold

PENDING_ADMIN_REVIEW

Approve non-final

PASSED → next phase ACTIVE

PENDING_ADMIN_REVIEW

Approve final

PASSED → KYC REQUIRED

PENDING_ADMIN_REVIEW

Hold

HELD

HELD

Approve

PASSED / next lifecycle

HELD

Reject

FAILED

PENDING_ADMIN_REVIEW

Reject

FAILED

FAILED

Paid reset confirmed

New same-phase attempt ACTIVE

FAILED

Free Admin reset

New same-phase attempt ACTIVE

EXPIRED

Reset if allowed by reset workflow

New same-phase attempt ACTIVE

202. Canonical Completion State Logic

Pseudo-domain flow:

if terminalBreach:
    fail()

else if deadlineReached:
    expire()

else if !profitTargetReached:
    stayActive()

else if consistencyPct > purchasedConsistencyLimit:
    stayActive(CONSISTENCY_HOLD)

else if scalpingPct > 20:
    stayActive(SCALPING_HOLD)

else:
    lockTrading()
    submitForAdminReview()

This is conceptual, not code to paste directly.

203. Canonical News Logic

Conceptual:

if prohibitedNewsAction:
    if logicalViolationCount == 0:
        warning()
    else:
        fail()

Ensure one logical action counts once.

204. Canonical Position-Limit Logic

Before an execution creates a new position:

if openPositionCount >= 10:
    reject(OPEN_POSITION_LIMIT_REACHED)
else:
    execute()

205. Canonical Daily-Loss Logic

if firstBrokerDayBeforeReset:
    DailyReference = StartingBalance

else at broker rollover:
    DailyReference = EOD closed balance (new one-step mode)

DailyFloor = DailyReference × 0.98

if LiveEquity <= DailyFloor:
    breach()

206. Canonical Max-DD Logic

HighestBalance
=
max(previousHighestBalance, newSettledBalance)

TrailingFloor
=
HighestBalance × 0.96

if LiveEquity <= TrailingFloor:
    breach()

207. Canonical Consistency Logic

if TotalNetProfit <=0:
    compliant = false
else:
    pct = HighestProfitableDay / TotalNetProfit ×100
    compliant = pct <= purchasedConsistencyLimit

purchasedConsistencyLimit = 40% for new v2 sales; 50% for purchased v1.

208. Canonical Scalping Logic (Historical completion contract)

duration <5m
→ classify as scalping

if TotalNetProfit >0:
    scalpingPct
    =
    ScalpingRealizedNetProfit / TotalNetProfit ×100

completion compliant
=
scalpingPct <=20

No warning/breach counter.

209. Challenge Test Matrix — Product

For each model/size verify:

correct phase count
correct target
correct base price
correct public ID
correct rule snapshot

210. Challenge Test Matrix — Activation

Test:

paid confirmed activation
unconfirmed payment cannot activate
free coupon activation
duplicate payment webhook
duplicate activation retry
Day-1 risk seeded
timer created
public ID unique

211. Daily Loss Tests

Must include:

Day-1 StartingBalance reference
exact floor
one smallest unit above floor
below floor
Balance > Equity at reset
Equity > Balance at reset
equal values
broker midnight
DST
duplicate reset
restart across midnight
admin adjustment before next reset

212. Trailing DD Tests

initial reference
new settled high
floating profit does not move high
loss after high
floor never decreases
exact floor breach
below floor
restart preserves high

213. Consistency Tests

TotalNetProfit <=0
exact 40% for v2
below 40% for v2
above 40% for v2
losing day
new highest profitable day
target reached while >40% for v2
continued trading
later dilution to <=40% for v2

214. Scalping Tests (Historical completion contract)

4m59.999s = scalping
5m exactly = non-scalping
scalping P&L aggregate
TotalNetProfit <=0
exact 20%
above 20% at target = hold
no warning 1/2 logic
continued trading
later dilution to <=20%
eligibility then clears

215. Position Limit Tests

9 → 10 allowed
10 → attempted 11 rejected
two simultaneous opens at 9
pending does not count
pending trigger at count 10 rejected
attempt is not challenge failure

216. News Tests

outside window
exact T-5m
inside before
at event
inside after
exact T+5m
irrelevant currency
relevant Forex
mapped metal/index
open
manual close
modify SL/TP
place pending
cancel pending
pending execution
automatic SL/TP
first warning
second failure
duplicate logical event

217. Deadline Tests

before deadline
at deadline
after deadline
restart near deadline
target just before deadline
target at exact deadline

Exact collision precedence must use authoritative documented decision.

218. Review Tests

target only does not auto-pass
consistency hold blocks review
scalping hold blocks review
all completion gates satisfied
PENDING_ADMIN_REVIEW locks trading
APPROVE creates next phase
final APPROVE triggers KYC
HOLD
REJECT
duplicate Admin action

219. Reset Tests

P&L negative → base price
P&L zero → base price
P&L positive P1 → 10×
P&L positive P2 → 20×
P&L positive P3 → 30×
-R1
-R2
payment confirmation
duplicate reset webhook
new attempt same phase
old history preserved
fresh 30-day timer
fresh risk state
free Admin reset audit

220. Breach Tests

Daily Loss
Max DD
exact threshold
multiple rules same tick
duplicate tick
two breach claimers
zero open positions
many open positions
pending cancellation
crash during liquidation
restart processing

221. Feed Tests

fresh feed
stale feed
new order rejected during stale feed
no stale-price breach
fresh recovery
gap through DailyFloor
gap through TrailingFloor

222. Reconciliation Tests

Deliberately corrupt a rebuildable projection and verify:

detect mismatch
rebuild from executions/history
preserve authoritative state
audit/reconciliation issue

223. Load Tests

At platform target verify challenge paths under:

1,000 concurrent/logged-in users
10k–25k open trades
hot-symbol concentration
broker-midnight DailyRisk rollover
many simultaneous challenge reviews

224. Acceptance Criteria — Product

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


225. Acceptance Criteria — Daily Risk

Complete when:

Day-1 DailyReference exists immediately;

broker rollover uses EOD closed balance (new one-step mode);

DailyFloor is exactly 2% below reference;

Equity <= floor breaches;

reset is idempotent;

DST/restart are safe.

226. Acceptance Criteria — Max DD

Complete when:

reference is highest settled Balance;

floor is 4% below high;

high/floor never decrease normally;

floating profit does not move high;

live Equity breaches inclusively;

restart preserves state.

227. Acceptance Criteria — Consistency

Complete when:

broker-day realized net P&L is used;

formula is correct;

exact 40% for v2 passes;

target + >40% for v2 is completion hold;

no auto-fail;

trader can dilute ratio.

228. Acceptance Criteria — Scalping (Historical completion contract)

Complete when:

<5m classification is exact;

realized net scalping profit is tracked;

ratio formula is correct;

>20% at target is hold;

trader can continue;

ratio can be diluted;

no obsolete warning→second-fail implementation remains.

229. Acceptance Criteria — News

Complete when:

high-impact events only;

T-5m through T+5m enforced;

prohibited actions covered;

automatic SL/TP behavior preserved;

first logical violation warns;

second fails;

duplicate handler cannot double count.

230. Acceptance Criteria — Position Limit

Complete when:

max open positions =10;

pending orders do not count before execution;

11th execution is rejected;

concurrency cannot create 11;

rejection does not fail Challenge.

231. Acceptance Criteria — Admin Review

Complete when:

all completion gates must pass;

numerical eligibility does not auto-pass;

trading locks pending review;

Admin can Approve/Hold/Reject;

next phase receives fresh account/timer/risk state;

final approval requires KYC before funded.

232. Acceptance Criteria — Reset

Complete when:

same failed phase resets;

reset pricing uses locked formulas;

payment confirmation required for paid reset;

old attempt preserved;

new attempt starts clean;

free reset restricted/audited.

233. Acceptance Criteria — Failure

Complete when:

breach processing is exactly once;

pending orders cancel;

open positions close;

failure evidence persists;

failed account becomes read-only;

crash/restart resumes safely.

234. Explicit Do-Not-Invent List

Do not add:

minimum trading days
minimum trades
maximum lot
inactivity failure
trader payout from challenge
challenge profit split
automatic phase pass
automatic scalping fail
crypto trading symbols
mandatory Trader 2FA
challenge-wide trailing-equity reference
static challenge DD
daily DD based only on Balance
daily DD based only on Equity
news restriction for medium/low events

without changing authoritative Business Rules first.

235. Explicit Unresolved Items

Do not guess:

exact deadline-vs-final-execution precedence at identical timestamp
exact canonical primary failure reason when Daily and Max DD cross together
unusual Admin correction treatment of historical Challenge HighestBalance if conflicting docs exist
exact future cross-account copy/hedging surveillance thresholds

Resolve authoritative rule before implementation.

236. Final Challenge Principle

Challenge evaluation must always be:

server-authoritative
decimal-safe
broker-time aware
rule-snapshotted
idempotent
auditable
recoverable

A Challenge phase is not considered passed because:

the UI says target reached

It is passed only through:

target reached
+
consistency compliant
+
scalping contribution compliant
+
no terminal failure
+
valid deadline state
+
PENDING_ADMIN_REVIEW
+
SUPER_ADMIN APPROVE

For the final phase:

Challenge Approved
→ KYC
→ KYC APPROVED
→ Funded eligibility

When any rule is unclear:

do not infer an industry standard
do not copy old V1 behavior
do not silently select a favorable interpretation
stop
resolve the rule
then implement

237. Day 14 Lifecycle Lock

Challenge creation requires a `COMPLETED` ChallengeOrder. The order's immutable product snapshot is
the historical rule/economic authority; a later-mutated product row is not. Initial creation makes
only Phase 1 and allocates one type-scoped base public number. Later phases use a new TradingAccount
and phase designator but reuse that base number.

An ACTIVE attempt may enter review once. Its supplied server-generated eligibility snapshot is
persisted before the Attempt, Phase and Challenge enter `PENDING_ADMIN_REVIEW`; the TradingAccount
becomes LOCKED. APPROVE progresses or finally passes the Challenge, HOLD stays review-locked, and
REJECT fails the same attempt without inventing RiskBreach evidence or closing positions.

Each activation uses server time for `startedAt` and `deadlineAt = startedAt + 30 days`, plus the
broker/MT5 calendar-day boundary supplied through an adapter. The exact final-execution-at-deadline
precedence remains unresolved. Expiry is EXPIRED, not FAILED, and EXPIRED is not currently eligible
for reset. An authorized reset applies only to a FAILED phase and creates a new attempt/account with
the `-R(N-1)` suffix; pricing, payment and free-Admin authorization orchestration remain outside this
lifecycle slice.

238. Day 15 Challenge Risk Implementation Boundary

Every Day 14 activation now transactionally inserts its Day-1 `daily_risk_states` and
`drawdown_states` rows before the TradingAccount can commit ACTIVE. Values come from the immutable
rule snapshot and authoritative starting Balance using Decimal arithmetic: Daily Loss is 2%,
trailing maximum drawdown is 4%, and exact floor equality is a breach.

Normal broker-day rollover is append-once and uses authoritative boundary evidence:
`DailyReference = EOD closed balance (new one-step mode)`. New one-step contracts use the UTC calendar; historical configured calendar infrastructure remains available. Replays with identical evidence are idempotent; changed evidence
conflicts, and missing historical boundary evidence fails closed instead of substituting current
Balance. Stale or unreconciled pricing cannot create a new price-dependent breach.

Only settled trade Balance can invoke the monotonic Challenge high-water update. Floating profit
does not move HighestBalance. Admin adjustment treatment of Challenge HighestBalance remains
UNRESOLVED and is not implemented.

A terminal observation claims one lifecycle-wide breach, transitions the TradingAccount to
`BREACH_PROCESSING`, records all triggered canonical rule IDs, and writes `RiskBreachClaimed` in
the same transaction. Restart recovery returns that non-finalized work without restoring ACTIVE.
Day 15 defines an internal future-execution settlement proof boundary; it does not cancel orders,
liquidate positions, or create fills. Valid proof atomically fails the TradingAccount, Attempt,
Phase and Challenge, finalizes the RiskBreach, and writes `ChallengeFailed`.

The exact pathological completion-vs-breach precedence remains UNRESOLVED.

239. Day 16 Progress, News and Completion Implementation Boundary

Challenge progress is projected only from settled closing `trade_executions` carrying authoritative
`net_realized_pnl`. Admin adjustments, floating P&L and non-trading credits do not enter daily
profit, consistency, or scalping calculations. The target uses persisted settled equity after the account is flat. The complete current broker-day projection
is the source for total net profit and highest profitable day. Each partial close uses the
position's original opening timestamp and its own execution timestamp and signed realized slice.

Target authority is the persisted phase `profit_target_pct` applied to the starting balance. A
target-reached attempt stays ACTIVE while consistency exceeds its configured threshold (40% for new v2 one-step products; purchased v1 retains 50%); historical scalping gates retain their original threshold. Equality is
compliant. Percentage projections use PostgreSQL-compatible rounding at the canonical eight-decimal
scale before persistence. Completion uses the unrounded settled ratio for gate evaluation. Undefined percentages never silently pass. One news
warning is review evidence and does not numerically block completion.

A completed settled-execution projection remains replayable from durable idempotency evidence after
the lifecycle becomes non-ACTIVE. Changed authoritative evidence still conflicts, while a new,
previously unapplied execution requires the current Challenge lifecycle and account to be ACTIVE.

News actions are exactly `OPEN_TRADE`, `MANUAL_CLOSE`, `MODIFY_SL_TP`, `PLACE_PENDING`,
`CANCEL_PENDING`, `PENDING_EXECUTION`, and `AUTOMATIC_SL_TP`. There is no `MODIFY_PENDING` or
separate `PARTIAL_CLOSE` news category. HIGH events use inclusive `[T-5m,T+5m]`. The first logical
violation is a warning; the second claims the Day 15 terminal lifecycle as `NEWS-010` atomically and
waits for future liquidation/finalization. The shared claim input is discriminated: floor causes
retain Day 15 threshold evidence, while `NEWS-010` requires canonical high-impact news evidence and
always persists NULL threshold/reference values.

Completion re-locks the current lifecycle, reloads projection/risk/news/order/position evidence,
evaluates the pure policy, persists the first immutable `challenge_review_requests` snapshot, and
reuses the Day 14 review transition and `ChallengePhaseReviewRequested`. Open positions and pending
orders are explicit flatness blockers under P0-004B; completion requires zero of each. Required daily-risk and trailing-drawdown state is
runtime-validated; missing or malformed state rejects completion instead of producing an incomplete
snapshot. An already durable terminal breach cannot be overwritten.

Qualification clearly before the deadline may request review; clearly after cannot. Exact
qualification at the deadline and exact simultaneous completion versus a new terminal breach remain
UNRESOLVED and do not transition. An internal authoritative caller may supply the simultaneous new
breach timestamp; Day 16 does not implement the live orchestration that discovers it. Admin
adjustment treatment of Challenge HighestBalance and calendar-outage allow/deny also remain
UNRESOLVED.
