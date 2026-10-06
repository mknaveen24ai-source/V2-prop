04 — Business Rules

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

> Current product authority: [P0-002A — One-step business model](P0-002A-BUSINESS-MODEL.md).
> New sales use the six approved products; historical contracts retain their original rules.


Project: PropFirm V2
Status: Authoritative business-rule catalog (Amended by Canonical Product Reset Docs 44–49)
Purpose: Canonical source for product/business behavior that implementation, tests, Admin tooling, Support explanations and AI coding agents must follow
Authority: Docs 44–49 (Product Reset Authority) → 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → specialized domain documents → 02-ARCHITECTURE.md / 03-DOMAIN-MODEL.md → code
Primary rule: Do not invent business behavior that is not defined here or in a higher-authority document.

1. How to Read This Document

Every important business rule receives a stable rule ID.

Examples:

CH-001
RISK-CH-DL-004
SCALP-005
SCALE-003
PAY-005
AFF-004
KYC-004
SYS-002

Where practical, these IDs should appear in:

automated tests
risk evidence
breach records
Admin explanations
Support knowledge
API/domain error metadata
incident investigations
Codex/AI implementation notes

2. Rule Authority

If two documents conflict, use:

01-PRODUCT-REQUIREMENTS.md
→ 04-BUSINESS-RULES.md
→ specialized domain document
→ Architecture / Domain Model
→ code

A lower-authority document or implementation must not silently override a higher-authority rule.

If ambiguity remains:

STOP
→ identify the conflict
→ request/record the decision
→ update the authoritative document
→ then implement

3. Specific vs Generic Rules

A more specific rule may refine a generic rule only if it does not contradict a higher-authority source.

Example:

Generic:
payouts require no open positions

Specific:
scaling target operation automatically closes all positions before the qualifying payout is made available

The specific scaling flow is valid because it explains how the general payout precondition is reached.

4. Server Authority

SYS-AUTH-001 — Server-Side Business Decisions

The browser may request actions and display calculations.

It never authoritatively decides:

trade fill
spread
slippage
margin validity
risk breach
challenge completion
scalping compliance
news violation
funded eligibility
scaling target
payout eligibility
KYC approval
affiliate commission
competition result
Admin permission

5. Decimal Authority

SYS-MONEY-001 — Decimal Arithmetic

Authoritative:

money
price
volume
P&L
margin
percentage
risk thresholds
payouts
commissions

must use decimal-safe arithmetic.

Do not use binary floating-point equality for rule boundaries.

6. Inclusive Boundary Convention

SYS-BOUND-001

Where a drawdown/breach rule states:

Equity <= Floor

the boundary is inclusive.

Exactly equal to the floor:

BREACH

7. Crossing Convention

SYS-BOUND-002

Trigger logic must detect crossing, not depend on exact equality.

Example:

previous > threshold
current <= threshold

for downside breach.

Recovery/restart must also detect already-beyond-threshold state even if no prior value was observed.

8. Time Authority

SYS-TIME-001

Business timestamps are server-authoritative.

Browser clock is never authoritative.

SYS-TIME-002

Broker/MT5 server time is authoritative for:

daily challenge reset
broker trading day
consistency-day grouping
news-window comparison where provider/broker mapping requires it

9. Identity — Internal IDs

ID-001

Internal primary keys use opaque stable identifiers.

Recommended:

UUIDv7 or equivalent

Do not expose internal sequential database IDs as security boundaries.

10. User Public ID

ID-002

Format:

#000000001
#000000002
...

Nine numeric digits after #.

11. 1-Step Challenge Public ID

ID-003

Format:

1S000001

Six numeric digits.

12. 2-Step Challenge Public IDs (Historical contracts only)

ID-004

Phase 1:

2S1P000001

Phase 2:

2S2P000001

Each phase receives a distinct public trading account ID.

13. 3-Step Challenge Public IDs (Historical contracts only)

ID-005

3S1P000001
3S2P000001
3S3P000001

Each phase receives a distinct public trading account ID.

14. Funded Public ID

ID-006

Format:

F0000001

Seven numeric digits.

15. Challenge Reset Suffix

ID-007

Base attempt:

2S1P000001

First reset:

2S1P000001-R1

Second reset:

2S1P000001-R2

Continue incrementally.

16. Reset History

ID-008

A challenge reset creates a new attempt.

It never erases:

prior trades
prior breach
prior warning
prior review
prior risk evidence

Previous attempt becomes historical/read-only.

17. Sequence Separation

ID-009

Use separate sequence namespaces for major public entity types.

Do not use one global display-number sequence for:

Users
ONE STEP ONLY (historical types remain readable)
Funded

18. Atomic Public ID Allocation

ID-010

Public IDs must be allocated atomically.

Forbidden:

MAX(id) + 1

Database sequence/atomic counter required.

19. Multiple Active Accounts

ACC-001

Maximum active challenge/funded account counts are Admin-configurable.

ACC-002

Maximum total funded allocation per trader is Admin-configurable.

ACC-003

Limits must be enforced atomically at account creation/activation.

20. Challenge Models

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


21. Challenge Sizes

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).



22. Challenge Base Pricing

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


23. Challenge Profit Targets

ONE STEP ONLY. Evaluation target = 12%. No later evaluation targets. Historical purchased targets remain.

24. Challenge Phase Duration

CH-005

Each phase lasts:

30 days

from authoritative activation.

25. No Minimum Trading Days

CH-006

There is no launch minimum trading-day rule.

26. No Inactivity Rule

CH-007

There is no separate challenge inactivity failure rule.

27. Phase Deadline

CH-008

At activation:

startedAt = authoritative activation time
deadlineAt = startedAt + 30 days

28. Challenge Expiry

CH-009

If deadline is reached before successful phase completion/review transition:

→ EXPIRED

EXPIRED is a terminal unsuccessful challenge-phase outcome.

Do not silently convert it into another reason.

29. Challenge Numerical Eligibility

CH-010

Meeting the profit target alone does not pass a phase.

Numerical eligibility requires all applicable completion conditions.

30. Challenge Admin Review

CH-011

Flow:

ACTIVE
→ numerical eligibility
→ PENDING_ADMIN_REVIEW
→ APPROVE / HOLD / REJECT

No automatic phase progression.

31. Review Scope

CH-012

Admin review may inspect:

risk history
warnings
news events
scalping contribution
consistency
copy-trading signals
hedging/bot signals
identity/fraud indicators
trade history
support disputes
known technical incidents

Review must not fabricate violations.

32. Review — APPROVE

CH-013

APPROVE:

non-final phase
→ create/activate next phase

final challenge phase
→ KYC required

33. Review — HOLD

CH-014

HOLD:

does not progress
does not automatically fail

Admin must record reason.

34. Review — REJECT

CH-015

REJECT:

phase/challenge becomes unsuccessful according to challenge lifecycle

Reason and review evidence must be auditable.

35. Challenge Daily Loss

RISK-CH-DL-001 — Limit

2%

36. Day-1 Daily Reference

RISK-CH-DL-002

At initial challenge account activation:

DailyReference = StartingBalance
DailyFloor = StartingBalance × 98%

The account must never trade with an undefined Daily Loss floor.

37. Normal Daily Reference

New one-step challenge and funded daily DD = 2%. First-day reference = starting balance.
At 00:00 UTC, capture EOD closed balance as the broker-day reference R; dailyFloor = R × 0.98.
Keep this reference fixed until the next UTC rollover. Breach when live equity <= dailyFloor.
Historical daily-reference modes remain under their original model contract.

38. Daily Floor

RISK-CH-DL-004

DailyFloor
=
DailyReference × 0.98

39. Daily Loss Breach

RISK-CH-DL-005

Live Equity <= DailyFloor
→ terminal breach

Inclusive.

40. Floating Loss

RISK-CH-DL-006

Floating P&L contributes to live Equity.

Floating loss can cause Daily Loss breach.

41. Broker Trading Day

RISK-CH-DL-007

For new one-step contracts, `broker_trading_day` is the UTC calendar date beginning at 00:00 UTC. Historical configured calendars remain infrastructure only.

Broker/MT5 server trading day is authoritative for:

daily reset
consistency day
day-based rule accounting

42. Broker DST

New one-step challenge and funded daily DD = 2%. First-day reference = starting balance.
At 00:00 UTC, capture EOD closed balance as the broker-day reference R; dailyFloor = R × 0.98.
Keep this reference fixed until the next UTC rollover. Breach when live equity <= dailyFloor.
Historical daily-reference modes remain under their original model contract.

43. Daily Reset Idempotency

RISK-CH-DL-009

One logical Daily Risk state per:

trading account
+
broker trading day

Duplicate reset execution must not create multiple references.

44. Admin Balance Adjustment vs Daily Reference

RISK-CH-DL-010

Admin balance adjustment changes current:

Balance
Equity

but does not retroactively rewrite an already captured DailyReference.

At the next normal broker reset, the adjusted EOD values participate normally.

45. Challenge Maximum Drawdown

RISK-CH-MD-001

4% trailing

46. Trailing Reference

RISK-CH-MD-002

Reference:

Highest Recorded Settled BALANCE

47. Trailing Floor

RISK-CH-MD-003

TrailingFloor
=
HighestBalance × 0.96

48. Trailing Reference Direction

RISK-CH-MD-004

Highest Balance:

may increase
must not decrease under normal lifecycle

49. Trailing Does Not Stop

RISK-CH-MD-005

Trailing floor continues moving upward with new settled balance highs.

It does not stop at the original starting balance.

50. Floating Profit

RISK-CH-MD-006

Floating profit does not increase HighestBalance.

It raises Equity only.

HighestBalance changes when profit becomes settled Balance.

51. Maximum Drawdown Breach

RISK-CH-MD-007

Live Equity <= TrailingFloor
→ terminal breach

Inclusive.

52. Consistency Threshold

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

53. Consistency Formula

CONS-002

Consistency %
=
Highest Profitable Broker Day
/
Total Net Profit
× 100

54. Consistency Compliance

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

55. Consistency Accounting Basis

CONS-004

Use:

realized net P&L

grouped by authoritative broker trading day.

Applicable trade costs/commissions are included according to the financial model.

`challenge_daily_profit.realized_net_pnl` contains only realized trading P&L after applicable trading costs. Deposits, credits, refunds, reset funding and manual balance adjustments are excluded. Executions and later ledger/account-adjustment records remain the authoritative evidence; future explicit execution corrections may rebuild the projection without deciding unrelated ledger-correction policy here.

56. Non-Positive Total Net Profit

CONS-005

If:

Total Net Profit <= 0

do not divide by zero or return a false pass.

The aggregate percentage is undefined and represented as null. Total Net Profit remains signed.

57. Highest Profitable Day

CONS-006

Only a positive-profit broker day can become the numerator.

The stored highest profitable day is non-negative. When Total Net Profit is positive, Consistency % is present and non-negative, with no 100% cap.

58. Required Total Profit

CONS-007

For explanation:

Required Total Profit
=
Highest Profitable Day / 0.40 (v2; / 0.50 for purchased v1)

59. Target Reached but consistency >40%

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

60. Weekend Holding

TR-CH-001

Challenge weekend holding is allowed.

61. Overnight Holding

TR-CH-002

Challenge overnight holding is allowed.

62. EA / Bots

TR-CH-003

Challenge EA/bot trading is prohibited.

63. Copy Trading

TR-CH-004

Challenge copy trading is prohibited.

64. Hedging

TR-CH-005

Challenge hedging is prohibited.

The exact technical same-account hedging definition must be implemented consistently with Trading Engine/Challenge Rules.

Do not invent cross-account hedging guilt rules from correlation alone.

65. Stop Loss

TR-CH-006

SL is optional.

66. Take Profit

TR-CH-007

TP is optional.

67. Challenge Open Position Maximum

TR-CH-008

Maximum simultaneous open positions:

10

68. Pending Orders

TR-CH-009

Pending orders:

do not count

toward the 10-position limit until execution.

No separate pending-order count limit is currently defined.

69. 11th Position

TR-CH-010

If execution would create open position 11:

reject execution
log rejection

Do not:

open the 11th position
then close/repair it

70. Position-Limit Failure Meaning

TR-CH-011

Attempting position 11:

is not itself a challenge failure

It is an execution rejection.

71. Scalping Classification

SCALP-001

holding duration <5 minutes
→ SCALPING

holding duration >=5 minutes
→ NON_SCALPING

Use authoritative execution timestamps.

72. Scalping Profit Contribution

SCALP-002

When total realized net profit is positive:

ScalpingContribution %
=
Scalping Realized Net Profit
/
Total Realized Net Profit
× 100

73. Scalping Accounting Basis

SCALP-003

Use realized net P&L consistent with challenge profit accounting.

Scalping Realized Net Profit and Total Net Profit remain signed.

74. Non-Positive Total Profit

SCALP-004

If:

Total Net Profit <=0

the percentage is not considered a valid completion ratio.

Do not divide by zero.

The aggregate percentage is undefined and represented as null.

When Total Net Profit is positive the percentage is present, but it is not constrained to 0–100: losing scalping realizations and denominator effects remain representable.

75. Scalping Completion Rule (Historical completion contract)

SCALP-005

Required:

Historical scalping contract only: Scalping Contribution <=20%

for phase completion eligibility.

Historical scalping contract only: 76. Scalping Above 20%

SCALP-006

If target is reached but:

Historical scalping contract only: Scalping Contribution >20%

then:

DO NOT FAIL
DO NOT PASS
DO NOT CREATE WARNING→FAIL COUNTER
KEEP PHASE ACTIVE

Trader may continue.

77. Scalping Dilution (Historical completion contract)

SCALP-007

Additional non-scalping realized profit may dilute the ratio.

Once:

Historical scalping contract only: Scalping Contribution <=20%

the completion hold clears.

78. Obsolete Scalping Enforcement

SCALP-008

Forbidden implementation:

1st scalping violation → warning
2nd scalping violation → fail

This is obsolete.

79. News Impact

NEWS-001

Only:

HIGH-impact

events are restricted.

Medium/Low are allowed unless Product Requirements later change.

80. News Window

NEWS-002

Restricted window:

5 minutes before
through
5 minutes after

the relevant high-impact event.

81. News — Open Trade

NEWS-003

Opening a trade during a relevant restricted window is prohibited.

82. News — Manual Close

NEWS-004

Manual close during a relevant restricted window is prohibited.

83. News — Modify SL/TP

NEWS-005

Manual SL/TP modification during a relevant restricted window is prohibited.

84. News — Pending Placement

NEWS-006

Placing a pending order during a relevant restricted window is prohibited.

85. News — Pending Cancellation

NEWS-007

Cancelling a pending order during a relevant restricted window is prohibited.

86. News — Pending Execution

NEWS-008

A pending order executing during a relevant restricted window counts as a news-rule violation.

87. News — Existing Automatic SL/TP

NEWS-009

Pre-existing automatic SL/TP may execute for market/risk safety.

Such execution:

still counts as a news-rule violation

under the current challenge rule.

88. News Enforcement

NEWS-010

First logical violation:

WARNING

Second logical violation:

BREACH / FAIL

89. News Violation Idempotency

NEWS-011

One logical prohibited action must create exactly one violation occurrence.

Repeated internal handlers must not double-count it.

90. News Relevance — Forex

NEWS-012

A high-impact event for currency X affects Forex symbols containing X.

91. News Relevance — Metals / Indices

NEWS-013

Relevant metals/indices mapping is explicit Admin-maintained configuration.

Do not invent implicit mappings in code.

92. Economic Calendar Source

NEWS-014

Use an external EconomicCalendarProvider.

Provider result is normalized.

93. Economic Event Correction

NEWS-015

Admin may add/remove/correct events/mappings only with:

before
after
reason
actor
timestamp
audit

94. Supported Trading Markets

MKT-001

Launch trading instruments:

Forex
Metals
Indices

Not launch trading instruments:

Crypto

Crypto is used for payment/payout only.

95. Leverage — Forex

MKT-002

1:30

96. Leverage — Metals

MKT-003

1:10

97. Leverage — Indices

MKT-004

1:10

98. Symbol Allow/Deny

MKT-005

Admin may configure symbol tradability.

Provider/broker symbol specifications are authoritative where available.

99. Provider Bid/Ask

EXEC-001

Use normalized live provider:

Bid
Ask

as base executable market.

100. Long Mark / Close Side

EXEC-002

Long position:

mark / close using Bid

101. Short Mark / Close Side

EXEC-003

Short position:

mark / close using Ask

102. No Midpoint Risk Marking

EXEC-004

Do not use midpoint as authoritative risk/close price merely to improve user outcome.

103. Spread

EXEC-005

Base spread:

provider Ask - provider Bid

Admin may configure additional spread markup.

104. Spread Markup

EXEC-006

Markup must be explicit, deterministic and recorded in execution evidence.

The exact mathematical placement convention belongs in Trading Engine configuration.

Do not hide markup.

105. Slippage

EXEC-007

Slippage is Admin-configurable:

per symbol
+
per execution category

106. Slippage Categories

EXEC-008

Canonical execution slippage categories:

MARKET
STOP_TRIGGER
STOP_LOSS
TAKE_PROFIT

STOP_TRIGGER is the only canonical identifier for stop-order trigger slippage. STOP is not an alias for this persisted category.

107. Slippage Evidence

EXEC-009

Applied slippage configuration/value must be recordable for trade dispute evidence.

108. Commission

EXEC-010

Default:

provider/broker commission

Admin may override per symbol.

109. Swap

EXEC-011

Default:
provider/broker swap

Admin may override.

Swap Financial Treatment:
- Uses explicit immutable ledger/financial event types: SWAP_CHARGE, SWAP_CREDIT.
- Swap directly modifies Account Balance.
- Swap contributes to net realized trading P&L.
- Swap appears in trade settlement/dispute evidence.
- Never perform silent balance overwrites.

110. Insufficient Margin

EXEC-012

If margin is insufficient:

reject immediately

Do not open partial/temporary invalid exposure unless an explicit future rule supports it.

111. Margin Formula

EXEC-013

Exact provider-compatible margin formula must follow the final trading specification/symbol data.

Do not invent missing broker behavior.

112. Crossing Detection

EXEC-014

SL/TP/pending/risk thresholds use crossing semantics.

Do not rely on price equality.

113. Feed Failure

FEED-001

When authoritative feed is stale/disconnected:

reject new trading actions requiring price
preserve open positions
do not execute from stale/fake price

114. Feed Failure — Positions

FEED-002

Open positions remain open during feed outage unless a separate emergency/manual action is performed.

115. Feed Failure — Risk

FEED-003

Do not create a new price-dependent breach from invented/stale price.

On fresh recovery:

re-mark
reconcile
evaluate immediately

116. Feed Recovery

FEED-004

Fresh recovered market data may legitimately reveal:

SL/TP trigger
pending trigger
risk breach
scaling target

according to normal ordering.

117. Challenge Breach Sequence

BREACH-001

When a terminal challenge risk breach is confirmed:

claim breach idempotently
→ reject new trading
→ cancel pending orders
→ close open positions
→ settle
→ mark FAILED
→ notify
→ audit/evidence

118. Funded Breach Sequence

BREACH-002

Funded breach uses the same safe terminal concept:

lock
→ cancel pending
→ close positions
→ settle
→ FAILED
→ evidence

unless funded lifecycle specifically adds reset eligibility.

119. Breach Idempotency

BREACH-003

A single lifecycle can have one logical terminal breach operation.

Repeated ticks/processes must not duplicate liquidation.

120. Multiple Breach Rules

BREACH-004

If one Equity value crosses multiple applicable floors simultaneously:

one terminal liquidation workflow

Evidence may record all satisfied thresholds.

121. Breach Correction

BREACH-005

Verified technical-error correction:

preserve original breach
+
explicit correction/recovery
+
reason/evidence/audit

Never delete history.

122. Failed Challenge View

CH-FAIL-001

Failed challenge remains visible as read-only history.

Trader can see:

status
reason
trades
risk evidence
reset/buy-new options

123. Buy New Challenge

RESET-CH-001

After failure, trader may purchase a new challenge.

This is independent of reset.

124. Challenge Reset

RESET-CH-002

Paid reset returns trader to:
same failed phase
with a new attempt.

125. Reset P&L Calculation (ResetPnl)

RESET-CH-003

ResetPnl = net realized trading P&L of the failed ChallengePhaseAttempt after mandatory liquidation/settlement.

Include in ResetPnl:
- realized trade P&L
- commission
- swap

Exclude from ResetPnl:
- floating P&L
- other phases
- prior attempts
- Challenge purchase price
- refund
- Admin promotional credit
- technical compensation
- non-trading balance adjustment

126. Reset Pricing (Historical contracts only)

RESET-CH-004

Reset pricing rule:
- ResetPnl <= 0 → base reset price (standard challenge base price)
- ResetPnl > 0:
  - Phase 1: 10× base reset price
  - Phase 2: 20× base reset price
  - Phase 3: 30× base reset price

Old reset multipliers are obsolete.

127. Free Admin Challenge Reset

RESET-CH-005

SUPER_ADMIN may issue free challenge reset only for legitimate purposes such as:

gift
giveaway
promotion
verified technical compensation

Must be audited.

128. Free Reset Is Not Hidden Correction

RESET-CH-006

A free reset does not erase the failed attempt.

The prior account/history remains intact.

129. Funded Entry

FUND-001

Funded eligibility begins after:

final challenge phase APPROVED
+
KYC APPROVED

130. Funded Initial Size

FUND-002

Initial funded size equals passed challenge size.

131. Funded Modes

FUND-003

Trader chooses one permanent mode:

NON_SCALING
SCALING

132. Mode Selection Is Permanent

FUND-004

After activation/selection:

no switching

between NON_SCALING and SCALING.

133. Funded Has No Challenge Trading Restrictions

FUND-005

Funded accounts do not inherit challenge-only rules such as:

10-position maximum
scalping completion rule
news warning/fail rule
EA/bot restriction
copy restriction
hedging restriction
30-day deadline
consistency rule

unless a future funded-specific rule explicitly introduces one.

134. Funded No Expiry

FUND-006

Funded account has no challenge-style 30-day expiry.

135. Funded Static DD

RISK-F-001

Maximum funded drawdown:

2% static

136. Non-Scaling Static Reference

RISK-F-002

For NON_SCALING:

ReferenceBaseline
=
Original Funded Starting Balance

Permanent under normal lifecycle.

137. Scaling Static Reference

RISK-F-003

For SCALING:

ReferenceBaseline
=
Current Approved Scaling Baseline

138. Funded Floor

RISK-F-004

StaticFloor
=
ReferenceBaseline × 0.98

139. Funded Breach

RISK-F-005

Live Equity <= StaticFloor
→ breach

Inclusive.

140. Non-Scaling Payout Does Not Reset DD

RISK-F-006

Normal payout:

does not move original static reference
does not reset floor

141. Scaling Target Does Not Move DD Baseline

RISK-F-007

Reaching +2%:

does not itself change scaling baseline

Baseline changes only after an approved scale-up.

142. Admin Balance Adjustment

BAL-001

SUPER_ADMIN may apply legitimate balance adjustments according to Admin/financial rules.

143. Adjustment Effect

BAL-002

Balance adjustment changes:

Balance
Equity

144. Funded Baseline and Adjustment

BAL-003

Adjustment does not move funded static DD reference.

145. Immediate Risk Re-Evaluation

BAL-004

After balance adjustment:

risk is re-evaluated immediately

A negative adjustment may cause immediate breach.

146. Challenge Daily Reference and Adjustment

BAL-005

Already-captured challenge DailyReference is not rewritten.

147. Balance Adjustment Audit

BAL-006

Must record:

before
after
amount
direction
reason
actor
timestamp
ledger
audit

148. Non-Scaling Funded Reset Eligibility

RESET-F-001

Only:

NON_SCALING

funded accounts may reset after breach.

149. Scaling Funded Reset

RESET-F-002

SCALING
→ no funded reset

150. Funded Reset Price (Historical contracts only)

RESET-F-003

1.5% of funded account size

151. Funded Reset Result

RESET-F-004

Reset starts a fresh funded trading instance from the beginning according to the NON_SCALING model.

Historical failed account remains preserved.

152. Non-Scaling Profit Split

PAY-NS-001

100% trader
0% firm

for eligible non-scaling funded profit payout.

153. Non-Scaling Payout Baseline

PAY-NS-002

Original funded starting balance remains permanent payout principal baseline.

154. Non-Scaling Payoutable Profit

PAY-NS-003

Payoutable profit is realized/settled profit above the original principal according to Ledger/Payout rules.

155. Non-Scaling Minimum

PAY-NS-004

Minimum payout:

$50

156. Non-Scaling Cooldown

PAY-NS-005

No payout cooldown is currently defined after a prior payout becomes terminal.

Do not invent one.

157. Non-Scaling Payout Amount

PAY-NS-006

Trader may request:

full
or
partial

eligible profit, subject to minimum and other payout preconditions.

158. Scaling Maximum

SCALE-001

Maximum approved doublings:

5

Scaling can exceed the challenge maximum size of $512K.

159. Scaling Size

SCALE-002

On approved scale:

New Size
=
Current Size × 2

160. Scaling Target Basis

SCALE-003

Scaling target uses:

LIVE EQUITY

not settled Balance.

This replaces any older balance-based interpretation.

161. Scaling Target Formula

SCALE-004

TargetEquity
=
Current Approved Baseline × 1.02

162. Scaling Target Crossing

SCALE-005

When Equity reaches/crosses target:

claim target operation exactly once

Recovery at/above target must reconcile an unclaimed operation.

163. Scaling Trading Lock

SCALE-006

At target:

block new trading

before settlement continues.

164. Scaling Pending Orders

SCALE-007

At target:

cancel all pending orders

165. Scaling Open Positions

SCALE-008

At target:

market-close all open positions

using normal execution semantics.

166. Scaling Settlement

SCALE-009

After close:

settle Balance/Equity
→ calculate cycle result

before the qualifying payout is considered ready.

167. Scaling Qualifying Gross

SCALE-010

Qualifying gross amount is:

exactly 2% of current approved baseline

168. Scaling Overshoot

SCALE-011

Any amount beyond the exact +2% qualifying gross is removed through explicit:

SCALING_OVERSHOOT_RESET

or canonical equivalent ledger adjustment.

Never silently overwrite Balance.

169. Scaling Split Before Final Level

SCALE-012

Before final approved scaling level:

50% trader
50% firm

of the exact qualifying gross.

170. Scaling Split at Final Level

SCALE-013

At final scaling level:

90% trader
10% firm

171. Qualifying Payout Count

SCALE-014

Only a qualifying payout that reaches:

PAID

increments the scaling payout count.

Target reached, requested or approved does not increment it.

At levels 0 through 4 this count is progression toward the next scaling review. At level 5 there
is no level-6 progression counter or review.

172. Scaling Review Trigger

SCALE-015

After:

2 PAID qualifying payouts

the account enters scaling review.

This trigger applies only before final scale level 5.

173. Scaling Review Authority

SCALE-016

Only SUPER_ADMIN decides:

APPROVE
HOLD
REJECT_CONTINUE
REJECT_BREACH

174. Scaling APPROVE

SCALE-017

APPROVE:

size ×2
new approved baseline
new static DD reference
paid qualifying payout counter → 0/2
next scaling generation

175. Scaling HOLD

SCALE-018

HOLD:

account remains locked/review-held

until further Admin decision according to funded lifecycle.

176. Scaling REJECT_CONTINUE

SCALE-019

same size
same baseline
same static DD floor
counter → 0/2
new generation/cycle
continue trading

177. Scaling REJECT_BREACH

SCALE-020

funded account → FAILED

according to Admin review decision.

178. Final Scaling Level

SCALE-021

After fifth approved doubling:

no further size scaling

Account remains at final size.

179. Final-Level Cycles

SCALE-022

Final-level account continues:

+2% Equity target cycles
exact 2% gross
90/10 split
return to baseline

then the next positive sequential cycle begins. No level-6 review is created.

180. Scaling Idempotency

SCALE-023

One target event/cycle must not:

close positions twice
create two qualifying payouts
apply overshoot twice

181. Payout Assets

PAY-001

Supported payout assets:

BTC
USDT

182. Payout Networks

PAY-002

Networks/provider routes are Admin/provider-configurable.

Exact USDT network is not fixed by this document.

183. Payout Open Positions

PAY-003

Before payout submission/eligibility:

Open Positions = 0

184. Payout Pending Orders

PAY-004

Before payout submission/eligibility:

Pending Orders = 0

185. Payout Password Re-Entry

PAY-005

Trader must re-enter account password before payout request submission.

186. Wallet Confirmation

PAY-006

Trader must enter:

wallet address
confirm wallet address

Values must match.

187. Payout Destination Immutability

PAY-007

After submission:

asset
network
wallet

are immutable.

Neither Trader nor Admin edits them.

188. Wrong Wallet / Network

PAY-008

Wrong submitted destination:

reject/cancel request
→ create a new request

Never edit the existing destination.

189. One Active Payout

PAY-009

One active payout request per funded account.

Active states:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING

190. Payout State Flow

PAY-010

Normal:

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Terminal alternatives:

REJECTED
CANCELLED

191. Trader Payout Cancellation

PAY-011

Trader cannot cancel a submitted payout request.

192. Admin Cancellation

PAY-012

SUPER_ADMIN may cancel where valid, with reason/audit.

193. Payout Auto Expiry

PAY-013

No automatic payout-request expiry is defined.

194. Admin Reduction

PAY-014

Admin may:

reduce

but never increase requested payout.

195. Reduction Forfeiture

PAY-015

Difference between requested and approved amount is:

forfeited

and cannot later be requested from that removed profit.

Ledger entry:

PAYOUT_FORFEITURE

or canonical equivalent.

196. Payout Rejection

PAY-016

Admin selects profit treatment:

KEEP
FORFEIT

or authorized partial forfeiture if the payout workflow supports it.

Must record reason.

197. Payout Fee

PAY-017

Firm pays blockchain/provider network fee.

198. Payout TXID

PAY-018

Trader-facing UI/API does not show blockchain TXID/hash.

Internal provider reference may be stored for reconciliation.

199. Payout Certificate

PAY-019

Every:

PAID

payout generates a payout certificate.

200. Payout SLA

PAY-020

Payout processing target is Admin-configurable.

Examples may be:

24h
48h
72h

but no value is hardcoded by this business rule.

201. Challenge Payment Assets

PMT-001

Supported:

BTC
USDT

202. Payment Confirmation

PMT-002

A Challenge is created only from a ChallengeOrder whose status is COMPLETED. For paid purchases,
the PaymentProvider normalized state must reach CONFIRMED before the ChallengeOrder transitions to
COMPLETED; CONFIRMED alone is not sufficient Challenge creation authority.

203. Confirmation Count

PMT-003

Blockchain confirmation/finality count is provider/network-defined.

Do not hardcode universal count.

204. Payment Underpayment

PMT-004

Underpayment:

MISMATCH_REVIEW

No automatic fail/refund/credit.

205. Payment Overpayment

PMT-005

Overpayment:

MISMATCH_REVIEW

No automatic refund/credit.

206. Refund

PMT-006

Refund is case-by-case SUPER_ADMIN action.

Requires audit and provider-safe/idempotent operation.

207. Free Coupon Purchase

PMT-007

If coupon reduces final amount to:

$0

then:

validate coupon
→ consume usage
→ order COMPLETED
→ create challenge immediately

No blockchain payment required.

208. Payment Idempotency

PMT-008

Duplicate provider webhook/confirmation must not create duplicate:

payment completion
challenge
reset
refund
ledger effect

209. Coupon vs Affiliate

CPN-001

One challenge purchase may use:

COUPON
OR
AFFILIATE CODE

Never both.

210. Coupon Types

CPN-002

Supported:

PERCENTAGE
FIXED

211. Coupon Applicability

CPN-003

Admin may configure:

challenge model
account size
minimum amount
usage limit
expiry
active state
reuse policy

212. Coupon Reuse

CPN-004

Admin chooses:

one-time per user
or
reusable

subject to global expiry/limit/active status.

213. Percentage Discount

CPN-005

No separate monetary discount cap is defined.

Percentage may reduce final amount to $0 if configuration permits.

214. Fixed Discount

CPN-006

Fixed discount clamps final amount at:

$0 minimum

Never negative.

215. Coupon Code Uniqueness

CPN-007

Coupon code should be platform-unique/case-insensitive according to configured normalization.

216. Coupon Atomic Consumption

CPN-008

Validation and consumption must be concurrency-safe.

A usage limit cannot be exceeded by simultaneous purchases.

217. Affiliate Launch Scope

AFF-001

Launch affiliate capability includes:

affiliate profile
dashboard
generated/custom code
purchase attribution
commission
history
admin review
crypto payout

218. Affiliate Attribution Model

AFF-002

Attribution is:

purchase-level
+
code-based

No cookie/permanent-owner attribution.

219. No Affiliate Code

AFF-003

If no valid affiliate code is used on purchase:

no affiliate commission

220. Self-Referral

AFF-004

Affiliate may use their own affiliate code on their own challenge purchase.

Self-referral is allowed.

221. Affiliate Code Types

AFF-005

Support:

system-generated code
custom code

222. Affiliate Code Uniqueness

AFF-006

Every affiliate code must be unique platform-wide.

Final assignment must atomically validate uniqueness.

223. Affiliate Tier 1

AFF-007

Qualifying lifetime confirmed purchases:
1–50
→ 10%

224. Affiliate Tier 2

AFF-008

Qualifying lifetime confirmed purchases:
51–200
→ 15%

225. Affiliate Tier 3

AFF-009

Qualifying lifetime confirmed purchases:
201–500
→ 25%

226. Affiliate Tier 4

AFF-010

Qualifying lifetime confirmed purchases:
501+
→ 35%

227. Affiliate Override

AFF-011

SUPER_ADMIN may configure an individual affiliate commission-rate override.

Override rule:
FULL REPLACEMENT RATE.
Example:
tier = 15%
override = 22%
effective = 22% (NOT 15% + 22%).

228. Affiliate Commission Recognition

AFF-012

Commission is earned when:
Payment CONFIRMED
AND
Challenge CREATED

Historical commission rate is snapshotted at commission creation.

229. Affiliate Commission Basis

AFF-013

Commission is calculated from:
actual final paid challenge amount
after coupon/price effects applicable to that order.

Coupon and affiliate cannot combine.

230. Affiliate Refund Reversal

AFF-014

Refund/reversal:
reverses related affiliate commission using an immutable compensating reversal entry.

Unresolved Affiliate Items (preserved as TBD):
- Does a refunded purchase reduce lifetime Affiliate tier count? (TBD)
- Recovery treatment when Affiliate commission was already PAID before source purchase refund? (TBD)

231. Affiliate Hold

AFF-015

No initial commission holding period is defined.

Do not invent one.

232. Affiliate Payout Threshold

AFF-016

Affiliate payout threshold is Admin-configurable.

233. Affiliate Payout Assets

AFF-017

Affiliate payouts use the same crypto payout rail as funded payouts:

BTC
USDT

234. Affiliate Payout Review

AFF-018

Affiliate payouts are manually Admin-reviewed.

235. KYC Timing

KYC-001

KYC starts after:

final challenge phase Admin APPROVAL

236. KYC Registration Timing

KYC-002

KYC is not required during initial user registration.

237. KYC Required Data

KYC-003

Collect:

government ID
selfie
proof of address
date of birth
residential address
country
phone

238. KYC Review Decisions

KYC-004

SUPER_ADMIN may:

APPROVE
REJECT
REQUEST_RESUBMISSION

239. Funded Activation KYC Gate

KYC-005

Funded activation is blocked until KYC:

APPROVED

240. Duplicate Identity

KYC-006

Possible duplicate identity:

flag
→ Admin/Fraud review

Do not auto-ban solely from duplicate signal.

241. KYC Resubmission

KYC-007

Trader may submit a new KYC version when:

RESUBMISSION_REQUIRED

Prior submission remains historical.

242. KYC Document Security

KYC-008

KYC documents are private sensitive data.

Require:

least privilege
encrypted/private storage
authorized access
no raw documents in logs

243. KYC Retention

KYC-009

Exact KYC retention period is not defined by product alone.

Must be determined by legal/compliance policy before production.

Do not invent a fixed number.

244. Production Age

KYC-010

Recommended production requirement:

18+

subject to legal finalization.

KYC cannot be approved for underage user under this policy.

245. Country Default

GEO-001

Default:

ALLOW

unless country appears on Admin denylist.

246. Legal Country Review

GEO-002

Production country availability remains subject to legal/compliance review.

Do not market universal availability simply because default is allow.

247. Fraud Signals

FRAUD-001

Signals may include:

IP
device/client ID
user-agent/session
wallet
KYC identity
login pattern
account linkage
affiliate pattern
trade pattern

248. Fraud Signal Is Not Proof

FRAUD-002

Correlation alone does not establish fraud.

249. IP Is Not Proof

FRAUD-003

Shared IP alone must never automatically ban or reject.

250. Shared Device

FRAUD-004

Shared device/client ID may create a fraud linkage signal.

No automatic ban solely from this signal.

251. Shared Payout Wallet

FRAUD-005

Same payout wallet across unrelated users:

fraud review flag

not automatic payout rejection.

252. Duplicate KYC Identity

FRAUD-006

Duplicate identity signal:

review

not automatic guilt.

253. Fraud Decision

FRAUD-007

Flow:

signals
→ risk score/case
→ SUPER_ADMIN review
→ explicit action

254. Fraud Center

FRAUD-008

SUPER_ADMIN has dedicated:

Fraud / Risk Intelligence

area.

255. Security Log Retention

FRAUD-009

Detailed IP/device/security log retention is Admin-configurable.

256. Browser Device Identity

FRAUD-010

Browser cannot reliably expose a stable hardware CID.

Use application-generated:

device_id

as a signal only.

257. Authentication Model

AUTH-001

Use:

short-lived JWT access token
+
rotating server-tracked refresh session

258. JWT Storage

AUTH-002

Browser authentication credentials are stored in:

Secure
HttpOnly
cookies

Do not store long-lived bearer tokens in localStorage.

259. Refresh Rotation

AUTH-003

Refresh credentials rotate after use.

Reuse of already-rotated refresh credential is treated as a possible credential compromise event.

260. Session Revocation

AUTH-004

System must support:

logout current
logout one session
logout all
password-change/reset revocation
suspension revocation
Admin forced revocation

261. Active Session Maximum

AUTH-005

Maximum active Trader sessions/devices is Admin-configurable.

262. Trader Security Page

AUTH-006

Trader may see:

active sessions
device/user-agent
IP
approximate location if safely derived
login time
last active
logout session
logout all

263. Suspicious Login

AUTH-007

Unusual login/device behavior:

log
flag

Do not automatically ban or force OTP solely because behavior is unusual.

264. Trader 2FA

AUTH-008

Mandatory Trader 2FA is not a launch business requirement.

Do not invent it.

265. Admin Authentication

AUTH-009

Admin uses separate authentication surface.

266. Admin 2FA

AUTH-010

SUPER_ADMIN TOTP 2FA is mandatory.

Password alone cannot create full Admin session.

267. Admin Critical Re-Auth

AUTH-011

Critical actions require fresh:

password
+
TOTP

according to Auth/Security policy.

268. Rate Limits

AUTH-012

Authentication and abuse-sensitive endpoints must be rate limited.

Exact rate-limit values are security configuration, not prop-firm business economics.

269. CSRF/CORS

AUTH-013

Cookie-authenticated state-changing requests require CSRF/origin protection.

Credentialed CORS uses explicit origin allowlist.

270. User Suspension

USER-001

Suspension:

blocks login
blocks trading
blocks payouts
revokes active sessions
retains history

271. Reactivation

USER-002

Reactivation does not restore old sessions.

Fresh authentication required.

272. User Deletion Request

USER-003

Deactivate/anonymize personal data as legally appropriate while retaining required:

financial
trading
audit
compliance

history.

273. No Financial Cascade Delete

USER-004

User deletion must not cascade-delete:

ledger
payments
payouts
executions
audit
required compliance evidence

274. Platform Modes

SYS-001

Supported:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

275. NORMAL

SYS-002

Normal platform operation subject to per-user/account/provider rules.

276. READ_ONLY

SYS-003

Platform is view-focused.

State-changing behavior follows system-control implementation.

No component should independently redefine READ_ONLY semantics.

277. TRADING_DISABLED

SYS-004

New trading execution is disabled platform-wide according to Engine/System rules.

278. MAINTENANCE

SYS-005

Platform enters maintenance behavior according to deployment/system policy.

279. Emergency Disable Execution

SYS-006

Separate highly protected emergency control must support:

disable new/pending execution

280. Emergency Close All

SYS-007

Separate highly protected emergency control must support:

close all open positions platform-wide

281. Emergency Control Security

SYS-008

Emergency controls require:

explicit confirmation
reason
critical re-auth / 2FA
audit
idempotency

282. Manual Trade Correction

CORR-001

Allowed only for:

verified technical/calculation error

not to manufacture desired outcome.

283. Execution History Immutability

CORR-002

Do not silently edit historical execution.

284. Correction Model

CORR-003

Use:

original fact
+
compensating/correction record
+
before/after
+
reason
+
actor
+
timestamp
+
evidence
+
audit

285. Competition Entry

COMP-001

Competition entry is free at launch.

286. Competition Isolation

COMP-002

Competition account is isolated from:

challenge balance
funded balance
funded payout eligibility

287. Competition Rewards

COMP-003

Admin may configure:
- cash
- free challenge
- certificate
- badge
- combination

Real cash Competition prize payout rule:
Competition FINALIZED
→ REAL participant/winner
→ prize entitlement
→ KYC REQUIRED
→ KYC APPROVED
→ COMPETITION_PRIZE payout
→ PayoutProvider
→ PAID

No real cash payout before KYC approval.

TEST / DEMO / SIMULATION participants never receive real cash prizes.

Non-cash rewards do not automatically require KYC unless their own competition rule requires it.

288. Competition Ranking

COMP-004

Ranking is Admin-configurable.

Possible metrics include:

profit %
net P&L
risk-adjusted/custom documented metric

289. Competition Risk

COMP-005

Competition risk profile is separate.

Do not automatically apply challenge rules.

290. Competition Start

COMP-006

May be:

fixed schedule
or
participant-threshold based

according to competition configuration.

291. Competition Test Participants

COMP-007

Test/demo/simulation participants must be explicitly labeled:

TEST
DEMO
SIMULATION

and excluded from real prizes.

292. Competition Ranking Truth

COMP-008

Real leaderboard rank uses real authoritative competition trades/results.

293. Competition Correction

COMP-009

Correction only for verified technical/calculation issue with:

before
after
reason
actor
audit

294. Certificate Types and Numbering

CERT-001

Certificate number format:
CERT-00000001
CERT-00000002
...

Supported Certificate Types & Triggers:
1. Challenge Passed: Final Challenge phase SUPER_ADMIN APPROVE → CHALLENGE_PASSED certificate
2. Funded Trader: KYC APPROVED + Funded Account ACTIVE → FUNDED_TRADER certificate
3. Payout: Payout PAID → PAYOUT certificate
4. Competition Achievement: Finalized eligible REAL Competition achievement → COMPETITION_ACHIEVEMENT certificate

295. Certificate Download

CERT-002

Certificates are authenticated downloadable artifacts only.

296. Certificate Administration & Lifecycle

CERT-003

Regenerate:
- reason required
- audit required
- NO fresh password/TOTP required

Revoke:
- reason required
- confirmation required
- fresh Admin password required
- fresh TOTP required
- audit required

Certificate retention duration:
TBD (preserved as unresolved).

297. Public Certificate Verification

CERT-004

Launch public certificate verification:
DISABLED

Do NOT add:
- public verification page
- public verification API
- public_hash
- verification QR

298. Notifications

NOTIF-001

Trader notifications use:
in-app bell
+
email for configured lifecycle/security events (via ResendEmailProvider)

Launch rule:
NO user notification preference center.

Do NOT create:
- user_notification_preferences
- notification preference API
- notification preferences page
- per-user email/in-app toggle system

Operational email suppression for hard bounce, spam complaint, provider suppression is permitted and is not a user preference system.

299. No Full Notifications Page

NOTIF-002

No dedicated full Notifications route/page is required.

The top-right bell provides:

unread badge
list
mark read
mark all read
deep links

300. Notification Truth

NOTIF-003

Notification is derived from actual lifecycle state.

Do not send fake/optimistic status.

301. Public Transparency

TRANS-001

Public transparency uses real data only.

302. Transparency Metrics

TRANS-002

May include:

total payouts/month
funded traders
challenges
pass/funded rates
average payout processing
reserve coverage
recent activity

only when calculated from real data.

303. Transparency Corrections

TRANS-003

Admin may perform legitimate audited correction/override.

Must record:

reason
operator
time
before/after
optional expiry
revert

304. No Fabricated Testimonials

TRANS-004

Never fabricate customer testimonials.

305. No Fabricated Activity

TRANS-005

Never fabricate:

payout activity
trader count
recent trades
competition participants
reserve data

306. Reserve Coverage

TRANS-006

Exact financial formula is not finalized.

Recommended direction:

Verified Liquid/Available Firm Reserve
/
Defined Eligible Payout Liability

Finance/legal must approve numerator and denominator before public publication.

Do not fabricate the metric.

307. Trader Portal Routes

UX-TR-001

Trader portal includes:

Dashboard
Trading Terminal
Accounts
Challenge Progress
Analytics
Trade History
Competitions
KYC
Payouts
Certificates
Support
Settings

308. No Trading Journal

UX-TR-002

No dedicated Trading Journal page at launch.

309. Trader Top Account Context

UX-TR-003

Primary authenticated header/context should make available:

Account selector
Balance
Equity
P&L
Daily Loss
Max Loss
Target
Feed state
Notification bell
Profile

where applicable.

310. Trader Mobile Navigation

UX-TR-004

Primary mobile:

Terminal
Dashboard
Analytics
Trades
More

More contains secondary routes.

311. Admin Separate App

ADMIN-001

SUPER_ADMIN uses:

apps/admin

separate from Trader app.

312. Support Separate App

ADMIN-002

Support uses:

apps/support

separate from Admin and Trader.

313. Launch Admin Role

ADMIN-003

At launch:

SUPER_ADMIN

is the only Admin role.

Do not invent additional Admin roles.

314. Support Is Not Admin

ADMIN-004

Support Agent cannot perform:

payout approval
KYC approval
challenge review decision
balance adjustment
trade correction
funded mode change
scaling approval
platform mode change
emergency close-all

Support uses context + escalation.

315. Admin Confirmation

ADMIN-005

Sensitive/destructive/financial/system actions require:

explicit confirmation
reason

316. Admin Re-Authentication

ADMIN-006

Critical actions additionally require fresh security re-authentication where defined.

317. No Launch Second-Admin Approval

ADMIN-007

No mandatory second-admin approval workflow at launch.

Do not invent maker-checker unless requirements change.

318. Admin Global Search

ADMIN-008

Admin should be able to search by major operational identifiers:

user
name
email
phone
account
trade
order
payment
payout
challenge
competition
ticket

319. Admin Command Center

ADMIN-009

Design goal:

~90% of routine daily operations reachable in 1–2 clicks

This is an operational UX target, not a security bypass.

320. Support Queues

SUPPORT-001

Support operational queues include concepts such as:

Unassigned
My
Team
Waiting
Escalated
Urgent
Resolved

321. Ticket Ownership

SUPPORT-002

One normal owner at a time.

Claim is concurrency-safe.

322. Simultaneous Reply

SUPPORT-003

Non-owner normal customer-facing reply is blocked unless authorized override/reassignment occurs.

323. Support Transfer

SUPPORT-004

Support may:

transfer
reassign
escalate
resolve
reopen

according to permissions.

324. Support Supervisor Override

SUPPORT-005

Authorized supervisor may override ticket ownership operationally.

Override must be explicit/audited.

It does not grant Admin financial authority.

325. Support Categories

SUPPORT-006

Canonical categories:

Trading
Challenge
Account
KYC
Payout
Payment
Competition
Technical
General

326. Support Priority

SUPPORT-007

Canonical:

Low
Normal
High
Urgent

327. Support SLA

SUPPORT-008

Support may track:

first response
next response
resolution

according to configured SLA policy.

This is separate from payout processing SLA.

328. Trading Dispute Evidence

SUPPORT-009

Support trading dispute view should include permission-safe evidence such as:

trade/order/execution IDs
symbol
volume
side
entry/exit
SL/TP
bid/ask
spread
slippage
commission
swap
P&L
execution/feed timestamps
risk state
account events
known incident

329. Support Cannot Correct Trades

SUPPORT-010

Support can:

investigate
explain
escalate

but cannot alter historical execution.

330. Landing Page Order

LAND-001

Canonical landing section order:

Navbar
→ Hero
→ Live Transparency
→ Challenge Plans
→ How It Works
→ Product Preview
→ Why
→ Conditions
→ Rules
→ Payouts
→ Security / Trust
→ Real Testimonials Only
→ FAQ
→ CTA
→ Footer

331. Registration Fields

LAND-002

Registration:

first name
last name
email
country
password
terms acceptance
privacy acceptance
risk disclosure acceptance
optional marketing consent

332. Registration KYC

LAND-003

No KYC during initial registration.

333. Registration Marketing Consent

LAND-004

Marketing consent is optional.

Terms/Privacy/Risk Disclosure are mandatory.

334. Production Legal Gate

LEGAL-001

Before public production launch:

legal review
country restrictions
18+ policy
Terms
Privacy
Risk Disclosure
KYC/AML/sanctions obligations

must be finalized.

Technical implementation alone is not a claim of legal compliance.

335. Canonical Day 5 Commerce / Challenge States

STATE-CH-001

ChallengeProduct:

ACTIVE
INACTIVE
RETIRED

ACTIVE is available for new challenge purchases.

INACTIVE is unavailable for new purchases, remains retained and may later be reactivated.

RETIRED is permanently unavailable for new purchases and remains retained for historical references.

ChallengeOrder:

CREATED
AWAITING_PAYMENT
PAYMENT_CONFIRMED
MISMATCH_REVIEW
COMPLETED
CANCELLED
EXPIRED
REFUNDED

A valid zero-dollar/free-coupon ChallengeOrder ends as COMPLETED. FREE_COMPLETED is not a separate state.

These ChallengeOrder states do not replace or alter the canonical Payment state vocabulary.

Challenge:

PENDING_ACTIVATION
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

ChallengePhase:

PENDING
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

ChallengePhaseAttempt:

PENDING
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

PAYMENT_PENDING is not a Challenge, ChallengePhase or ChallengePhaseAttempt state. A Challenge is created only from a ChallengeOrder whose status is COMPLETED. For paid orders, Payment CONFIRMED precedes the order's transition to COMPLETED but is not itself sufficient Challenge creation authority. A valid zero-dollar order likewise authorizes creation only after the ChallengeOrder reaches COMPLETED.

PENDING_ACTIVATION is a Challenge state, not a ChallengePhaseAttempt state. Attempt state follows the ChallengePhase lifecycle.

RESET is not a ChallengePhase state; use RESET_PENDING where the lifecycle is awaiting reset processing.

ChallengePhase deadline expiry produces EXPIRED, not FAILED. FAILED remains the terminal failure state for qualifying breach or Admin rejection behavior.

Use these exact domain-specific vocabularies consistently. These definitions establish vocabulary and integrity; they do not implement state transitions.

336. Canonical KYC States

STATE-KYC-001

NOT_REQUIRED
REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

`NOT_REQUIRED` is a derived read-model state represented by the absence of a persisted KYC case.
Persisted KYC case status begins at `REQUIRED` and contains only the other six states. KYC becomes
required through final Challenge approval or a finalized Competition REAL cash-prize entitlement.
Competition KYC does not create or require a fake Challenge.

KYC review is permanently manual and only `SUPER_ADMIN` may approve, reject or request
resubmission. `SUPPORT_AGENT` cannot review KYC or read unrestricted raw KYC documents.

337. Canonical Funded States

STATE-FUND-001

PENDING_ACTIVATION
ACTIVE
PAYOUT_LOCKED
SCALING_REVIEW
HELD
FAILED
RESET_PENDING

338. Canonical Payout States

STATE-PAY-001

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
PAID
REJECTED
CANCELLED

339. Canonical Payment States

STATE-PMT-001

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

340. State Transition Rule

STATE-001

Lifecycle changes must occur through explicit valid transitions.

Do not permit arbitrary:

status = <anything>

from generic Admin API.

341. Financial History

FIN-001

Financial history is append-oriented.

342. Ledger Corrections

FIN-002

Correct financial error through:

reversal
compensating entry
correction

not silent mutation.

343. Scaling Overshoot Financial Record

FIN-003

Scaling overshoot removal must have explicit ledger entry.

344. Payout Forfeiture Financial Record

FIN-004

Payout reduction/rejection forfeiture must have explicit ledger entry.

345. Affiliate Reversal Financial Record

FIN-005

Affiliate commission reversal must have explicit financial evidence.

346. Network Fee Financial Record

FIN-006

Actual payout network/provider fee should be recorded when available.

347. Trading Balance vs Company Cash

FIN-007

Simulated challenge/funded trading balances are not automatically platform cash assets/liabilities.

Financial reporting must distinguish:

simulation capital
real cash flows

348. Idempotency

DATA-001

Critical create/financial/admin operations must be idempotent.

349. Idempotency Required Examples

DATA-002

Includes:

challenge order
payment confirmation
challenge creation
challenge reset
funded reset
payout request
payout review
provider payout send
refund
balance adjustment
scaling target
scaling review
affiliate commission
breach
emergency close-all

350. Transactional Outbox

DATA-003

Critical durable business state changes that require async/realtime side effects should use transactional outbox or equivalent reliable publication.

351. Database Row Locks

DATA-004

Use DB locking/concurrency controls for PostgreSQL-owned financial state.

Redis lock alone is insufficient.

352. No DB Per Tick

DATA-005

Trading Engine must not query PostgreSQL per market tick.

Hot state must already be loaded in memory.

353. Engine Account Ownership

DATA-006

Exactly one authoritative Engine owner processes a TradingAccount at a time.

Future multi-Engine sharding requires:

account ownership
lease/epoch
fencing
reconciliation

and an ADR.

354. Startup Reconciliation

DATA-007

Engine startup must hydrate durable active state and reconcile before becoming READY.

355. Unrecoverable Engine State

DATA-008

If active state cannot be reconstructed safely:

DO NOT mark Engine READY

356. Backups

OPS-001

Production PostgreSQL:

automated backups
+
PITR where supported

357. Restore Testing

OPS-002

Backup correctness requires restore testing.

358. Environment Separation

OPS-003

V2 environments must not use V1 production/local DB/network/volumes accidentally.

359. Local V2 Ports

OPS-004

Recommended local defaults:

web       3000
admin     3001
support   3002
api       4000
engine    4100
Postgres  5433
Redis     6380

These are development defaults, not business rules that clients depend on.

360. MT5 Deployment

OPS-005

Future MT5/Wine integration runs on separate trading VM/VPS.

Do not place MT5 Wine inside normal application containers.

361. Mock Market Data

OPS-006

Development may use MockMarketDataProvider.

Mock data must never be presented as real production trading data.

362. Provider Abstraction

PROVIDER-001

Use provider interfaces for:

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
EconomicCalendarProvider
SMSProvider where needed

KYC verification is not a provider boundary. Do not create a KYC provider interface, adapter,
vendor integration, webhook, polling/reconciliation flow or provider selection configuration.
`StorageProvider` remains valid for private KYC evidence objects.

363. Provider Normalization

PROVIDER-002

Provider-specific status/data must be normalized before domain logic consumes it.

364. Provider Finality

PROVIDER-003

Do not let provider-specific confirmation semantics leak into business logic as universal constants.

365. Provider Uncertainty

PROVIDER-004

If financial provider request outcome is uncertain:

preserve UNKNOWN/PENDING state
reconcile
do not blindly send a second transfer

366. Performance Target

PERF-001

Initial engineering target:

~1,000 concurrent/logged-in users
~10,000–25,000 open trades

This is a load-test target, not a marketing guarantee.

367. Browser Quote Updates

PERF-002

Browser realtime quote display may be throttled/coalesced approximately:

4–10 updates/sec per subscribed symbol

while Engine processes every valid authoritative tick.

368. No Premature Infrastructure

PERF-003

Do not introduce at initial scale without demonstrated need/ADR:

Kafka
Kubernetes
Elasticsearch
premature microservice split
multiple primary databases

369. API Style

API-001

Primary public/application API:

REST
+
OpenAPI

370. Realtime

API-002

Realtime:

Socket.IO

with authoritative snapshots/reconnect recovery.

371. API Financial Decimal

API-003

Financial decimal values are serialized safely as strings.

372. API Business Transitions

API-004

Use named domain actions:

approve
reject
hold
reset
suspend
close

rather than generic status mutation.

373. Realtime Is Not Durable Truth

API-005

Socket events are incremental delivery.

After reconnect/gap:

reload authoritative snapshot

374. Notification / Email Side Effects

DATA-009

Failure to send email/notification must not roll back an already valid financial/risk state transition.

Use outbox/worker retry.

375. Audit

AUDIT-001

Privileged/sensitive actions must be auditable.

376. Audit Required Examples

AUDIT-002

At minimum:

challenge review
KYC review
payout decisions
refund
balance adjustment
scaling review
free reset
trade correction
fraud action
platform mode
emergency control
provider/security config
transparency override
support ownership override where relevant

377. Audit Fields

AUDIT-003

Where relevant:

actor
action
target
before
after
reason
timestamp
correlation ID
IP/device context

378. Audit Immutability

AUDIT-004

Audit history is append-only under normal application behavior.

379. Rule Snapshot

DATA-010

Active Challenge/Funded/Competition accounts should carry versioned/snapshotted applicable rules.

380. Historical Product Changes

DATA-011

Changing a product setting later must not silently rewrite historical account behavior/evidence.

If live migration is intended:

explicit rule version
effective time
migration
audit

381. Support Rule Explanations

SUPPORT-011

Support should use authoritative server-calculated values when explaining:

daily floor
max DD
consistency
scalping contribution
payout eligibility
scaling target

Do not manually calculate differently.

382. Admin Rule Explanations

ADMIN-010

Admin review screens should show:

rule ID
rule threshold
actual value
evidence
status

where practical.

383. Test Requirement

TEST-001

Every critical rule should have automated tests at the appropriate layer.

384. Boundary Tests

TEST-002

Risk/threshold rules require at least:

below
exact
above

tests.

385. Concurrency Tests

TEST-003

Concurrency-sensitive rules require parallel tests.

Examples:

10th vs 11th position
coupon last use
payment duplicate webhook
one active payout
refresh rotation
challenge review
scaling target
breach claim
ticket claim

386. Idempotency Tests

TEST-004

Critical retry-safe operations must test:

same key same payload
same key different payload
parallel duplicate
retry after timeout

387. Restart Tests

TEST-005

Trading/Risk must test restart during:

open positions
pending orders
feed outage
breach processing
scaling target settlement
broker midnight

388. Reconciliation Tests

TEST-006

Derived state must be rebuildable and checked against durable evidence.

389. Explicit Non-Rules / Do Not Invent

TBD-001

Do not invent:

payout cooldown
maximum lot size
exact crypto confirmation count
exact USDT network
mandatory Trader 2FA
additional Admin roles
withdrawal fee
automatic fraud ban
hidden inactivity rule
challenge minimum trading days
public certificate verification
payout TXID display
crypto trading instruments

unless Product Requirements are formally changed.

390. Known Decisions Still Requiring Final Operational Definition

TBD-002

Incoming PaymentProvider: Plisio — SELECTED.
Production shop/credentials/high-risk approval: PENDING.

Enable only exact Plisio currency/network identifiers validated through the shop, current API,
staging, and Product sign-off. Do not invent network support.

TBD-003

Exact broker-compatible margin formula/provider behavior must be finalized in Trading Engine/provider integration.

TBD-004

Exact legal KYC/PII retention duration requires legal/compliance approval.

TBD-005

Exact reserve-coverage numerator/denominator requires finance/legal approval.

TBD-006

Exact deadline-vs-last-trade precedence at the same authoritative timestamp must be explicitly resolved if implementation encounters ambiguity.

TBD-007

Primary breach-reason precedence when multiple challenge floors are crossed simultaneously should be defined if one reason must be displayed as canonical.

This remains a future Risk Engine contract and must be resolved before live simultaneous-breach evaluation. It does not block the Day 8 persistence schema: one terminal breach is stored, `risk_breaches.rule_type` carries the application-selected primary identifier, evidence may retain all crossed rules, and SQL does not choose precedence.

TBD-008

Exact treatment of unusual Admin challenge-balance corrections against HighestBalance must follow the final correction/business policy and must not be guessed.

391. AI / Codex Enforcement

AI-001

AI coding agents must read the relevant authoritative docs before changing business behavior.

392. AI Must Not Infer Industry Defaults

AI-002

Do not implement a rule because:

"most prop firms do this"

If PropFirm V2 documents say otherwise, follow PropFirm V2.

393. AI Conflict Rule

AI-003

When documents conflict:

apply authority hierarchy

If unresolved:

STOP
REPORT
DO NOT GUESS

394. AI Architecture Change

AI-004

Material architectural change requires ADR where defined.

Business-rule changes require Product/Business Rules update first.

395. Final Business Rule

CORE-001

PropFirm V2 must prefer:

deterministic
auditable
server-authoritative
idempotent
recoverable
evidence-backed

behavior over hidden convenience.

When a rule is uncertain:

do not invent
do not silently choose an industry convention
do not mutate history to make the result fit
preserve evidence
resolve the authoritative rule
then implement

The business rules in this document define what the platform is allowed to do. Specialized documents define how each domain implements those rules without changing them.

## Multi-account capacity rules

Lock User first, read `platform_limits`, count open Challenges, sum awaiting quantities, and count
active Funded roots. Purchasable quantity is the minimum of 10 and both remaining capacities.
Reusable coupons consume/create N uses/redemptions; one-time-per-user requires quantity 1. Affiliate
application creates N attributions. Funded conversion rechecks capacity before ID/insert/outbox.
