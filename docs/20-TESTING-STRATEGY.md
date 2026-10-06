20 — Testing Strategy

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

Project: PropFirm V2
Status: Canonical testing, verification, quality-gate and release-confidence specification
Primary Goal: Deterministic proof of financial, trading, risk, security, state-machine and recovery behavior — not merely route coverage.
Primary Test Runner: Vitest
HTTP/API Integration: Supertest
Frontend Components: React Testing Library
Browser E2E: Playwright
Load / Performance: k6 or Artillery
Database / Redis Integration: isolated test services/containers
Mocking Principle: Mock external providers at the adapter boundary; do not mock the domain rules under test.
Authority: Product and business specifications define expected behavior; tests prove the implementation conforms to them.
Related Docs: 04-BUSINESS-RULES.md, 05-DATABASE-DESIGN.md, 06-API-CONTRACTS.md, 07-AUTH-SECURITY.md, 08-RBAC-PERMISSIONS.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 11-CHALLENGE-RULES.md, 12-PAYMENTS-PAYOUTS.md, 13-KYC-COMPLIANCE.md, 20-TESTING-STRATEGY.md, 21-ERROR-HANDLING.md, 22-OBSERVABILITY.md, 23-DEPLOYMENT-INFRA.md, 24-ENVIRONMENT-CONFIG.md, 25-REALTIME-EVENTS.md, 26-DATA-INTEGRITY.md, 27-LEDGER-FINANCIAL-MODEL.md, 28-MARKET-DATA.md, 29-COMPETITIONS.md, 30-NOTIFICATIONS.md, 31-PROVIDER-INTEGRATIONS.md, 32-PERFORMANCE-SCALING.md, 33-INCIDENT-RUNBOOKS.md

1. Testing Philosophy

PropFirm V2 contains:

financial state
trading execution
risk calculations
Challenge progression
Funded accounts
payouts
crypto payment rails
KYC
privileged Admin operations
provider integrations
realtime state
concurrency
recovery logic

Therefore test quality must prioritize:

correctness
determinism
state integrity
boundary behavior
idempotency
concurrency
failure recovery
security
auditability

over raw coverage percentage.

2. Core Rule

A feature is not complete because:

the happy path works

It is complete when:

normal path
+
boundary path
+
invalid path
+
concurrent path
+
duplicate path
+
restart path
+
provider failure path
+
authorization path

are appropriately tested for its risk level.

3. Test Pyramid

Canonical layers:

Unit
Domain / Policy
Integration
Database Integration
API / Contract
Engine Scenario
Risk Scenario
Provider Contract
Realtime
Frontend Component
Browser E2E
Security
Concurrency
Failure Injection
Migration / Restore
Load
Soak
Staging Verification

4. Coverage Weight

Critical financial/trading/risk behavior should have:

many fast unit/scenario tests
+
targeted integration tests
+
selected end-to-end tests

Do not rely mostly on browser E2E for correctness.

5. Tooling

Baseline:

Vitest
Supertest
React Testing Library
Playwright
k6 or Artillery
PostgreSQL test instance
Redis test instance

Optional where useful:

Testcontainers or Docker Compose orchestration
property-based testing library such as fast-check
fake timers / injected Clock
HTTP/provider test server

Do not add tooling without a concrete testing need.

6. Strict TypeScript

Tests are TypeScript.

Shared fixtures/builders should also be strongly typed.

Avoid:

any
untyped JSON blobs
cast-until-it-compiles

in critical financial tests.

7. Tests Follow Documentation Authority

Expected behavior comes from:

Product Requirements
→ Business Rules
→ specialized domain specification
→ API/Database/Architecture contracts

If docs conflict:

stop
report conflict
do not encode a guessed rule in tests

8. Test Names as Specification

Critical tests should read like business rules.

Good:

breaches daily loss when Equity equals DailyFloor
does not move Challenge DailyReference after intraday Admin credit
does not increment scaling payout counter until payout is PAID
Historical scalping contract only: keeps Challenge ACTIVE when scalping contribution is above 20% at target

Avoid:

works
test 1
should return true

9. Arrange / Act / Assert

Use clear structure:

Arrange authoritative state
Act with one business operation/event
Assert durable + observable outcome

10. One Test, One Primary Reason

A test may verify multiple related invariants, but failure should identify one primary behavior.

Avoid giant E2E tests covering the entire platform with no diagnostic precision.

11. Determinism

Tests must control:

time
randomness
provider responses
market ticks
IDs where relevant
database state
Redis namespace
queue processing

12. No Real-Time Sleeps for Business Logic

Avoid:

await sleep(5000)

to test:

Challenge expiry
JWT expiry
broker midnight
stale feed
worker retry

Use injected/fake clocks where possible.

13. Authoritative Clock

Use shared/injected:

Clock
BrokerClock
ScenarioClock

instead of direct Date.now() in domain tests.

14. Broker-Time Testing

Risk tests must explicitly control:

UTC instant
broker timezone
broker trading day
DST transition
midnight boundary

15. Randomness

Where production behavior uses randomness:

inject seeded RNG

for tests.

16. Stable IDs

Tests may use fixed opaque IDs for readability.

Do not depend on random UUID textual order unless the behavior under test is ID ordering.

17. Test Isolation

Every test must be independent.

A test must not depend on:

execution order
prior test database rows
shared mutable singleton state
another test's Redis keys
another test's fake time

18. Parallel Safety

Tests should be parallelizable where possible.

Tests requiring shared global resource must:

use isolated schema/database/namespace
or
run in explicitly serialized suite

19. Environment Safety

Automated tests run only with:

APP_ENV=test

or equivalent explicitly safe environment.

20. Never Use Production

Automated tests must never target:

production PostgreSQL
production Redis
production object storage
production payment provider
production payout provider
production MT5
production KYC bucket
production email recipients

21. Destructive Test Guard

Any helper capable of:

TRUNCATE
DROP
RESET DATABASE
flush Redis
delete bucket contents

must refuse outside test/local-safe environment.

22. V2 Isolation

Testing infrastructure belongs to V2.

Never reuse:

V1 database
V1 Redis
V1 Docker volume
V1 fixtures
V1 hidden business behavior

as a shortcut.

23. Test Data Classification

Synthetic entities must be clearly classified:

TEST
DEMO
SIMULATION

when persisted in environments where classification matters.

24. No Synthetic Public Truth

Synthetic entities must never contaminate:

real payout totals
public transparency metrics
real competition ranking/prizes
fraud statistics presented as real
production business KPIs

25. Test Data Factories

Prefer factories/builders:

UserFactory
ChallengeFactory
TradingAccountFactory
OrderFactory
PositionFactory
PayoutFactory
PaymentFactory
KycCaseFactory
CompetitionFactory

26. Factory Defaults

Factory defaults should create:

valid minimal entity

Tests override only what matters.

27. Factory Rule

Do not hide business behavior inside factories.

Factory creates state.

Domain/application code performs transitions.

28. Fixture Versioning

Provider/event fixtures should record:

schema version
provider type
purpose

where long-lived.

29. Golden Fixtures

Use fixed provider payload fixtures for:

payment webhooks
payout provider responses
market ticks
economic-calendar events
storage metadata

after stripping secrets/PII.

30. No Production PII in Fixtures

Never commit real:

government IDs
selfies
wallets linked to users
emails
addresses
provider secrets

into test fixtures.

31. Unit Tests

Unit tests cover pure primitives and domain logic.

Examples:

Money
Decimal calculations
Percentage
Clock
BrokerTradingDay
public ID formatting
state transition guards
risk formulas
pricing formulas
eligibility

32. Money Tests

Cover:

exact decimal arithmetic
positive
negative
zero
large amount
small amount
scale
rounding policy where defined
currency separation
serialization

33. No Native Float Assumption

Financial assertions must not rely on binary floating point.

Use:

Decimal/value object equality

34. Percentage Tests

Cover:

0
boundary
>100 where mathematically possible
division guard
decimal precision

35. Public ID Tests

Cover:

User #000000001
1S000001
2S1P000001
2S2P000001
3S1P000001
3S2P000001
3S3P000001
F0000001
reset suffix -R1

36. Display Sequence Concurrency

Parallel ID allocation must:

never duplicate
not use MAX()+1

Sequence gaps are acceptable.

37. Boundary Testing Rule

Every important threshold receives:

below
exactly equal
above

tests.

38. Inclusive Breach Boundaries

Where rule states:

Equity <= floor

test exact equality as breach.

39. Daily Loss Boundary

Equity = DailyFloor + minimal unit
→ no breach

Equity = DailyFloor
→ breach

Equity < DailyFloor
→ breach

40. Max Drawdown Boundary

Same inclusive approach:

Equity > floor
→ active

Equity = floor
→ breach

Equity < floor
→ breach

41. Funded Static DD Boundary

Equity > baseline × 0.98
→ active

Equity = baseline × 0.98
→ breach

Equity < baseline × 0.98
→ breach

42. Scalping Duration Boundary

4:59.999
→ scalping

5:00.000
→ not scalping

43. Consistency Boundary

Canonical gate:

Highest Profitable Day / Total Net Profit × 100 <= purchased limit (40% v2; 50% v1)

Tests:

49.999%
20.000%
50.001%

44. Scalping Contribution Boundary (Historical completion contract)

Canonical:

Historical scalping contract only: Realized Scalping Profit / Total Net Profit × 100 <= 20%

At target:

19.999%
→ eligible if all other gates pass

20.000%
→ eligible if all other gates pass

20.001%
→ completion hold; remain ACTIVE

45. No Scalping Failure Counter

Explicitly forbidden test expectation:

first scalping violation → warning
second scalping violation → fail

That behavior is obsolete.

46. Challenge Models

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


47. Challenge Sizes

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


48. Challenge Size Parameterization

Do not duplicate every identical formula test across ten sizes.

Use:

parameterized/property tests

for formula generality.

Still test:

catalog
display IDs
pricing
API selection

across all supported sizes.

49. Challenge Base Pricing

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


50. Challenge Profit Targets

Test 12% realized net profit immediately below, exactly at, and above target. Equality passes. No Phase 2 or Phase 3 is offered.

51. Challenge Duration

Each phase:

30 days

Test:

activation timestamp
just before deadline
deadline boundary
just after
new phase new timer
reset new timer

52. No Minimum Trading Days

Do not create tests requiring minimum trading days.

53. No Separate Inactivity Rule

Do not create an inactivity-failure test unless product rule changes.

54. Day-1 Daily Loss Initialization

Critical activation test:

DailyReference = StartingBalance
DailyFloor = StartingBalance × 0.98

must exist before trading begins.

55. Day-1 Durable Risk State

Activation must persist/prepare durable:

daily_risk_state

so restart before first midnight preserves correct reference.

56. Day-1 Boundary Example

For StartingBalance:

100000

expected:

DailyReference = 100000
DailyFloor = 98000

57. Daily Loss Midnight Reset

At broker/MT5 server 00:00:

DailyReference = EOD closed balance (new one-step mode)
DailyFloor = DailyReference × 0.98

58. Daily Reset — Balance Higher

EOD Balance > EOD Equity
→ use Balance

59. Daily Reset — Equity Higher

EOD Equity > EOD Balance
→ use Equity

60. Daily Reset — Equal

Use equal value exactly once.

61. Daily Reset Fixed Intraday

After reset:

DailyReference does not move during the broker day

unless the canonical rule explicitly says otherwise.

62. Admin Adjustment After Reset

Admin credit/debit must not retroactively rewrite current DailyReference.

Next midnight captures according to normal formula.

63. Daily Reset Idempotency

Multiple workers/retries for same:

account + broker trading day

produce one logical reset.

64. Offline at Midnight

Test:

Engine/process offline across broker midnight
→ restart
→ detect missing reset
→ reconstruct/reset deterministically

65. DST Reset

Test DST transitions for broker timezone where applicable.

No duplicate/missing broker day.

66. Daily Floating Loss

Floating Equity reaching floor breaches even if Balance is above floor.

67. Daily Floating Profit

Floating profit does not dynamically move current DailyReference intraday.

68. Challenge Trailing Max DD

Canonical:

4% trailing
reference = highest recorded Balance
breach when live Equity <= floor

69. Initial Trailing Reference

At account start:

highestBalance = StartingBalance

unless authoritative specialized implementation defines equivalent initialization.

70. Balance New High

Realized Balance high:

highestBalance increases
floor increases

71. Floating Profit Only

Floating profit does not increase:

highestBalance

because rule tracks Balance.

72. Trailing Floor Never Falls

After a new high, later loss does not lower reference/floor.

73. Multiple Executions Same Tick

Order of settled balance updates must produce deterministic final highest Balance.

74. Challenge Daily and Max DD Independent

Test crossing:

daily only
max only
both same event

One liquidation/failure workflow must remain idempotent.

75. Funded Static DD

Canonical:

2% static

76. Non-Scaling Funded Baseline

Reference:

original funded StartingBalance forever

77. Non-Scaling Profit Does Not Trail

Higher Balance/Equity does not raise static DD baseline.

78. Non-Scaling Payout Does Not Move Baseline

Payout changes balance, not static DD reference.

79. Admin Credit Does Not Move Funded Baseline

Credit does not change static reference.

80. Admin Debit Can Cause Breach

If Equity after adjustment:

<= static floor

breach.

81. Scaling Funded Baseline

Reference:

current approved scaled baseline

82. Scaling Approval Moves Baseline Once

Approved scale:

baseline doubles
static floor recalculates from new baseline

exactly once.

83. Challenge Position Limit

Canonical Challenge-only:

max 10 simultaneous OPEN positions

84. Position 9 → 10

Allowed.

85. Position 10 → 11

Hard rejected/logged.

Not automatic Challenge failure.

86. Pending Orders Do Not Count Yet

Unlimited pending orders do not count toward 10 until execution.

87. Pending Trigger at Limit

If 10 positions already open:

pending trigger attempts execution
→ rejected / cannot create 11th

according to Engine order semantics.

88. Concurrent Opens

From 9 open positions:

two simultaneous opens
→ at most one succeeds
→ final open count <=10

89. Funded Position Limit Isolation

Funded account must not inherit Challenge 10-open limit unless a future Funded rule explicitly adds it.

90. Hedging Restriction

Challenge:

hedging prohibited

Test direct open and pending-trigger paths.

91. EA/Bot Restriction

Challenge:

EA/bots prohibited

Behavior/evidence tests should follow actual detection/enforcement design.

Do not invent automated guilt mechanism.

92. Copy Trading Restriction

Challenge:

copy prohibited

Test detection signals/evidence once implementation exists.

Do not auto-ban from weak signal unless business rule states.

93. No Maximum Lot Rule

Do not add arbitrary product max lot.

Volume still must satisfy:

symbol specification
margin
provider constraints

94. Optional SL/TP

Order without SL/TP is valid where other constraints pass.

95. News Window

Challenge high-impact news restriction:

5 minutes before
through
5 minutes after

relevant event.

96. News Boundaries

Test:

just before T-5m
T-5m
inside before
event exact time
inside after
T+5m
just after T+5m

Use the canonical inclusive boundary semantics from Challenge rules.

97. News Prohibited Actions

Test:

open
manual close
modify SL/TP
place pending
cancel pending
pending execution

98. Automatic Pre-Existing SL

Pre-existing automatic SL may execute during window.

It counts as news-rule violation under current product rule.

99. Automatic Pre-Existing TP

Same:

execution allowed
violation counted

100. News First Violation

Expected:

warning
Challenge remains active if no other terminal rule

101. News Second Violation

Expected:

terminal Challenge failure

102. News Duplicate Event

Same underlying execution/action must not count twice.

103. News Symbol Relevance

Test:

Forex currency relevance
Metals configured mapping
Indices configured mapping
unrelated event

104. Economic Calendar Correction

If provider event changes:

preserve evidence
apply normalized correction policy

without silently rewriting already-recorded violation history incorrectly.

105. Consistency Rule

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

106. Consistency Positive Profit

Test multiple profitable/loss days.

107. Highest Profitable Day

Correctly identify maximum positive broker-day net profit.

108. Losing Days

Losing days affect total net profit but are not Highest Profitable Day.

109. Zero-Profit Days

Do not become Highest Profitable Day.

110. Target Reached + consistency >40%

Expected:

Challenge remains ACTIVE
not pass eligible
trader continues

111. Consistency Dilution

Additional profit may increase Total Net Profit enough to bring ratio to <=40% for v2.

Then completion gate may clear.

112. Required Total Profit Formula

Test:

Required Total Profit = Highest Profitable Day / 0.40 (v2; / 0.50 for purchased v1)

113. Consistency Broker Day

Aggregation uses broker trading day.

Not browser timezone.

114. Scalping Classification

Trade duration:

<5 minutes
→ scalping

115. Scalping Profit Contribution

Canonical:

Realized Scalping Profit / Total Net Profit × 100

116. Losing Scalps

Test how realized losing scalps contribute to the canonical realized-scalping-profit aggregation exactly as Business Rules define.

Do not invent alternate absolute-profit formula.

117. Zero Total Net Profit

Avoid division-by-zero.

Completion should not be treated as achieved merely because denominator is zero.

118. Negative Total Net Profit

No pass eligibility.

Scalping percentage handling must remain deterministic/safe.

119. Scalping >20 Before Target

Do not fail account.

Continue normal Challenge subject to other rules.

120. Target Reached + Scalping >20

Expected:

notify
remain ACTIVE
not pass eligible
continue trading

121. Scalping Returns <=20 (Historical completion contract)

Once ratio is:

<=20%

and all other completion gates pass:

numerical eligibility may enter PENDING_ADMIN_REVIEW

122. Scalping Crosses Above Again

If still ACTIVE and ratio later >20:

completion hold applies

No warning-counter failure.

123. No Scalping Warning→Breach Test

Delete/forbid obsolete scenario:

warning then breach

124. Challenge Completion

Numerical target alone is insufficient.

Completion requires:

target
risk active/not failed
consistency <=40%
scalping <=20
deadline valid
other completion gates

125. Challenge Review Transition

Eligible phase:

ACTIVE
→ PENDING_ADMIN_REVIEW

No automatic phase pass.

126. Review Lock

While review pending:

trading locked

according to Challenge specification.

127. Review Approve (Historical contracts only)

Admin approval only.

128. 1-Step Approval

Final approval:

KYC REQUIRED

then Funded only after KYC APPROVED.

129. 2-Step Phase 1 Approval (Historical contracts only)

Creates/activates fresh phase account/state according to lifecycle.

130. 2-Step Final Approval (Historical contracts only)

KYC gate.

131. 3-Step Progression (Historical contracts only)

Each approved phase starts fresh required phase state/timer.

132. Review Hold

HELD behavior remains locked/no progression.

133. Review Reject

Test configured rejection outcome/state without inventing alternate automatic pass.

134. Review Concurrency

Two Admin review requests:

one wins
other receives conflict/already reviewed

135. Challenge Expiry vs Review

Expired phase cannot become eligible afterward without explicit rule.

136. Deadline Collision

The exact same-timestamp final-trade/deadline precedence is unresolved.

Create:

pending/TODO test

linked to product decision.

Do not assert invented behavior.

137. Challenge Reset Eligibility

Reset:

failed phase only

138. Challenge Reset — Non-Positive P&L

Price:

base price

139. Positive P1 Reset

10 × base price

140. Positive P2 Reset

20 × base price

141. Positive P3 Reset

30 × base price

142. Reset Same Phase

Reset creates a new attempt for failed phase.

Does not overwrite historical attempt.

143. Reset Public ID

Example suffix:

-R1

and increment for additional resets.

144. Reset Fresh Risk State

New attempt gets fresh:

DailyReference
DailyFloor
drawdown state
consistency aggregates
scalping aggregate
news-warning state
timer

145. Free Reset

Admin free reset only for:

gift/promotion
verified technical compensation

with audit/reason.

146. Funded Reset — Non-Scaling

After breach only:

fee = 1.5% account size

147. Funded Reset — Scaling

Canonical:

no reset

Do not test a "scaling reject reset" flow.

148. Markets

Tradable categories:

Forex
Metals
Indices

149. No Crypto Trading Instruments

Market catalog/API/Engine test must reject or omit crypto trading symbols.

Crypto remains payment rail only.

150. Leverage

Canonical:

Forex 1:30
Metals 1:10
Indices 1:10

Exact margin math follows provider/spec implementation.

151. Margin Tests

For each category/provider spec:

sufficient
exact boundary
insufficient
missing/invalid spec

152. BUY Entry

Uses:

Ask

153. SELL Entry

Uses:

Bid

154. Long Mark / Close

Uses:

Bid

155. Short Mark / Close

Uses:

Ask

156. Spread Markup

Test:

no markup
configured markup
versioned override

157. Slippage Categories

Test distinct policies:

MARKET
STOP
SL
TP

per symbol/config.

158. Gap Crossing

Do not require price equality.

Test jumps through:

Limit/Stop trigger
SL
TP

159. Limit Price Improvement

Exact gap/price-improvement policy remains unresolved where specialized Engine doc leaves it TBD.

Do not invent assertion.

160. Commission

Test:

provider default
Admin symbol override
zero
config version
partial/full close timing where defined

161. Swap

Test:

provider default
Admin override
eligible rollover
restart around rollover
idempotent posting

Exact provider formula/timing remains provider-specific where unresolved.

162. Execution Evidence

Every execution integration test should verify expected immutable evidence where relevant:

provider bid/ask
effective bid/ask
spread markup
slippage
final execution price
commission
swap
gross/net P&L
timestamps
config/rule version

163. Partial Close

Test:

valid volume
remaining volume
realized P&L
position remains open
final later close
duplicate command

164. Full Close

Test:

settlement
execution
position CLOSED
balance
risk
account event

165. Close All

Test:

multiple positions
multiple symbols
one already closed
repeat same command
provider/feed issue
persistence failure

166. SL/TP Modification

Test:

valid
invalid
position already closed
news restriction on Challenge
race with trigger/close

167. Pending Order Types

Test:

Limit
Stop

for both sides as supported.

168. Pending Cancellation

Test:

success
already triggered
already cancelled
concurrent trigger

169. Pending Trigger Revalidation

At trigger, re-check:

account active
lock
feed
margin
position limit
news
symbol tradable

170. Trigger vs Cancel Race

Exactly one authoritative outcome.

No impossible:

cancelled and filled

final state.

171. SL vs Manual Close Race

At most the available position volume closes.

No double P&L.

172. TP vs Manual Close Race

Same guarantee.

173. Partial Close Concurrency

Two simultaneous partial closes must not exceed remaining volume.

174. Close-All Concurrency

Repeated/double-click Close All remains idempotent per command contract.

175. Feed Health

States:

CONNECTING
HEALTHY
DEGRADED
STALE
DISCONNECTED

176. Stale Feed Detection

Use injected clock.

No real waiting.

177. New Market Order on Stale Feed

Rejected:

FEED_UNAVAILABLE

or canonical Engine error mapping.

178. Pending Trigger on Stale Feed

Does not execute from stale quote.

179. Open Positions During Feed Outage

Positions remain durable.

Do not fabricate close/mark.

180. Risk During Feed Outage

No fake price = no fake breach.

When fresh data returns, valid risk evaluation resumes.

181. Recovery Gap

If fresh reconnect quote legitimately crosses:

SL
TP
risk floor
pending trigger
scaling target

Engine processes according to crossing rules.

182. Out-of-Order Tick

Late tick must not silently move current quote backward.

183. Duplicate Tick

Does not duplicate trigger/execution.

184. Invalid Bid/Ask

Quarantine/log according to adapter policy.

No execution on invalid quote.

185. Sequence Gap

Provider/adapter behavior tested with deterministic sequence fixture.

186. Market Provider Disconnect

State transitions:

HEALTHY
→ DEGRADED/STALE/DISCONNECTED

as appropriate.

187. Market Provider Reconnect

Before READY:

refresh specs if required
validate quote
rebuild subscriptions
reconcile provider state if execution-connected

188. MockMarketDataProvider Required

Deterministic scenarios:

monotonic rise
monotonic fall
gap
spread widening
SL crossing
TP crossing
pending trigger
stale feed
disconnect/reconnect
out-of-order ticks
invalid tick

189. Mock Scenario Replay

Same fixture seed/input produces same sequence/outcome.

190. Payment Lifecycle

States:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

191. Payment Confirmation

CONFIRMED creates Challenge exactly once.

192. Duplicate Payment Webhook

Same provider event:

no duplicate Challenge
no duplicate affiliate commission

193. Confirmation Count

Do not hardcode blockchain confirmation count in tests as product rule.

Use provider/configured confirmation semantics.

194. Underpayment

Goes to:

MISMATCH_REVIEW

No silent Challenge fulfillment.

195. Overpayment

Same manual review path.

196. Free Coupon Checkout

If final amount:

$0

payment becomes FREE/COMPLETED equivalent and Challenge creates immediately according to locked flow.

197. Payment Expiry

Expired unpaid session cannot later silently fulfill without provider/business resolution.

198. Payment Refund

Test:

full refund
provider confirmation
affiliate commission reversal
duplicate refund event

199. Payment Provider Timeout

Read/status timeout may retry safely as classified.

Money-moving/refund unknown outcome:

reconcile first

200. Payment Webhook Signature

Test:

valid
invalid
missing
replayed
wrong body

201. Payment Webhook Idempotency

Persist provider event identity.

Duplicate delivery is harmless.

202. Coupon Types

Test:

percentage
fixed

203. Coupon Applicability

Test:

model
size
active
expiry
minimum amount
usage

204. Fixed Coupon Clamp

Discount cannot make price negative.

Clamp:

$0

205. Coupon 100%

Can produce:

$0 checkout

206. One Coupon Per Purchase

Second coupon not combined.

207. Coupon + Affiliate

Mutually exclusive on one purchase.

208. Coupon Case Insensitivity

Globally unique code behavior should be tested case-insensitively if implemented as recommended canonical DB design.

209. Coupon Last Usage Race

Two concurrent checkouts competing for final usage:

at most one consumes final slot

210. Coupon Reuse

Test configurable:

reusable
one-time/per-user

without hardcoding one policy globally.

211. Affiliate Attribution

No affiliate code:

no commission

212. Affiliate Repeat Purchase

A user may use a code on multiple purchases according to current rules.

213. Affiliate Different Code Next Purchase

Attribution is per purchase, no cookie ownership lock.

214. Affiliate Self-Referral

Allowed.

Test it does not error solely because owner == buyer.

215. Affiliate Current Tier Boundaries

Canonical boundaries:
1
50
51
200
201
500
501

Expected tiers:
1–50    → 10%
51–200  → 15%
201–500 → 25%
501+    → 35%

216. Affiliate Override

Full replacement rate:
tier default (e.g. 15%)
+ admin override (e.g. 22%)
→ effective rate is exactly 22% (NOT 15% + 22%).

Test snapshot/version behavior and compensating reversal on refund.

217. Affiliate Recognition

Commission earned only after:

Payment CONFIRMED
+
Challenge created

218. Affiliate Duplicate Fulfillment

Duplicate payment event cannot earn commission twice.

219. Affiliate Refund Reversal

Refund reverses credited commission exactly once.

220. Affiliate Code Global Uniqueness

Generated/custom codes share platform-wide uniqueness.

221. Affiliate Code Availability Race

Two users request same custom code concurrently:

one succeeds
one gets unavailable

222. Affiliate Payout

BTC/USDT rail follows payout provider/idempotency safety.

Exact network provider remains configurable.

223. Payout General Eligibility

Before request:

no open positions
no pending orders
minimum profit
password re-entry
one active request

224. Non-Scaling Payout

Canonical:

100/0
anytime eligible
no expiry
minimum $50
no cooldown
full or partial realized profit above original principal

225. Non-Scaling Below Baseline

Not eligible.

226. Exact Baseline

No profit available.

227. Above Baseline but Below $50

Not eligible.

228. Exact $50

Eligible if all other gates pass.

229. Partial Payout

Settles requested part only.

Account continues.

Static DD reference unchanged.

230. Full Eligible Profit Payout

Principal/reference behavior remains correct.

231. Payout Destination

Per request:

asset
network
address

232. Destination Immutable

After submit:

Trader cannot edit
Admin cannot edit

233. Wrong Destination

Correct workflow:

reject/cancel according to current Admin flow
create new request

not edit existing.

234. One Active Payout

Parallel requests:

at most one active

enforced by DB/domain.

235. Trader Cannot Cancel

No Trader cancellation transition.

236. Admin Reduce

Allowed:

approved <= requested

237. Admin Increase

Forbidden.

238. Payout Reduction Forfeiture

Difference recorded via:

PAYOUT_FORFEITURE

239. Payout Rejected KEEP

Reservation released.

No forfeiture/debit.

240. Payout Rejected FORFEIT

Exactly one explicit forfeiture.

241. Payout Network Fee

Firm pays network fee.

Trader approved payout amount is not reduced by network fee.

242. Payout State Machine

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Alternative terminal:

REJECTED
CANCELLED

243. Payout PAID

Only from verified provider evidence/policy.

244. Duplicate PAID Event

Cannot:

debit twice
increment scaling counter twice
send duplicate notification

245. No Trader TXID

API/realtime/UI test ensures Trader DTO/event has no TXID.

246. Payout Certificate

PAID can generate certificate.

Certificate failure does not roll back payout.

247. Provider Send Timeout

If provider may have accepted transfer:

OUTCOME UNKNOWN
→ reconcile
→ no blind resend

248. Provider Reject

Map normalized rejection.

No accidental PAID.

249. Provider Duplicate Callback

Idempotent.

250. Scaling Mode Selection

Funded mode permanently:

NON_SCALING
or
SCALING

No switching.

251. Scaling Trigger Basis

Canonical:

live Equity

not Balance.

252. Scaling Target

target = approved baseline × 1.02

253. Scaling Below Target

No target claim.

254. Scaling Exact Target

Claim target once.

255. Scaling Cross Above Target

Claim target once.

256. Scaling Target Sequence

Must test:

claim target
→ cancel pending
→ market-close all open
→ lock trading
→ settle
→ remove overshoot explicitly
→ process exact qualifying gross = 2% baseline

257. Scaling Late Trading Command

In-flight command cannot reopen exposure after scaling lock wins.

258. Scaling Pending Cancellation

All pending orders cancelled.

259. Scaling Open Position Closure

All open positions closed at market according to Engine/provider rules.

260. Scaling New Command Lock

No new exposure after target operation claims lock.

261. Scaling Overshoot

If Equity above exact target, overshoot removed via explicit:

SCALING_OVERSHOOT_RESET

No silent Balance overwrite.

262. Scaling Qualifying Gross

Canonical exact amount:

2% of baseline

according to locked scaling cycle.

263. Scaling Shortfall

Known unresolved case:

Equity crosses target
forced close settles below target after spread/slippage/commission

Test should:

detect condition
preserve evidence
not invent money

until Product decides finer accounting treatment.

264. Scaling Profit Split Pre-Final

50 / 50

265. Scaling Final Level Split

90 / 10

266. Scaling Paid Counter

Only qualifying payout:

PAID

increments counter.

267. Scaling First Paid Payout

Counter:

0/2 → 1/2

268. Scaling Second Paid Payout

Counter:

1/2 → 2/2

then review eligibility.

269. Scaling APPROVED Does Not Count

Payout status APPROVED does not increment scaling counter.

270. Scaling PROCESSING Does Not Count

Same.

271. Scaling Duplicate PAID

No second increment.

272. Scaling Review

At:

2/2

account enters SCALING_REVIEW.

273. Scaling Approve

Admin approval:

baseline ×2
counter reset 0/2
new generation/cycle

274. Scaling Hold

Trading remains locked/held according to current model.

275. Scaling Reject Continue

Expected:

same size
same baseline
same static DD
counter reset 0/2
continue

276. Scaling Reject Breach

Terminal failure path.

277. Scaling Level Limit

Maximum:

5 doublings

278. Final Scaling Level

No further size increase.

+2% payout cycles continue at:

90/10

279. Scaling Reset

No reset for scaling-funded accounts.

280. Ledger Tests

Every financial workflow asserts ledger consistency.

281. Ledger Append-Only

Attempt to mutate/delete immutable ledger history should fail by application/DB policy.

282. Ledger Double Entry / Posting Model

Assert exact entry model defined in Ledger spec.

No money appears/disappears through direct balance overwrite.

283. Ledger Balance Projection

Given known sequence:

entries
→ exact projected Balance

284. Admin Balance Adjustment

Test:

credit
debit
before/after
reason
actor
idempotency
audit
risk re-evaluation

285. Admin Adjustment Correction

Historical transaction not silently edited.

Use compensating correction.

286. Payout No Double Debit

Across:

APPROVED
PROCESSING
PAID
duplicate PAID

one final debit only.

287. Payout Reservation

Test:

reserve
second request race
reject KEEP release
FORFEIT
PAID
provider unknown

288. Ledger Forfeiture

Reduction/rejected-forfeit create explicit entries.

289. Scaling Overshoot Ledger

Must contain explicit correction entry.

290. Affiliate Ledger

Earn/reverse/payout exactly once.

291. Refund Ledger

Refund effect and affiliate reversal reconcile.

292. Ledger Reconciliation

Deliberately create test-only mismatch and verify detection.

293. KYC Timing

KYC is not required at registration. `NOT_REQUIRED` is a derived absence/read-model state and no
physical KYC case exists before an authorized trigger.

294. KYC Required

After final Challenge approval or Competition REAL cash-prize entitlement:

REQUIRED

Challenge cases require an exact Challenge source. Competition cases require no Challenge source
and must not fabricate one.

295. KYC Submission

Test required:

government ID
selfie
proof address
DOB
address
country
phone

according to current manual portal.

296. KYC Upload Authorization

User can access own upload flow only.

297. KYC Object Privacy

No public object access.

298. KYC Review

Only SUPER_ADMIN:

Approve
Reject
Request Resubmission

The real PostgreSQL persistence suite verifies the exact four Day 11 tables, nine migrations, 40
application tables, seven NO ACTION foreign keys, ten physical indexes, physical status/trigger
checks, immutable version numbering structure, multiple documents of one type, and one review per
exact submission. It also verifies no UUID/timestamp defaults and no BYTEA KYC document columns.

299. KYC Resubmission

Creates new submission/version history.

Do not overwrite prior evidence silently.

300. KYC Approval

Funded activation permitted only after:

APPROVED

301. KYC Rejection

Funded remains blocked.

302. Duplicate Identity

Creates:

review signal/flag

not automatic ban.

303. KYC Cross-User Isolation

User A cannot access User B documents/case.

304. Support KYC Isolation

Support sees only permitted safe context.

Not raw KYC documents unless permission explicitly allows.

305. Fraud Signals

Test:

shared IP
shared device
shared wallet
duplicate identity

as signals.

306. Fraud Signal ≠ Guilt

A signal alone must not automatically ban/fail unless a business rule explicitly defines that behavior.

307. Fraud Case Lifecycle

Test manual:

open
review
note
resolve/escalate

according to Fraud/Admin implementation.

308. Auth Password Hash

Test password stored as strong hash according to Auth configuration.

Never assert plaintext.

309. Registration

Test:

valid
duplicate email
validation
verification state
rate limit

310. Login

Test:

correct
wrong password
unknown email
generic INVALID_CREDENTIALS
suspended
unverified policy
rate limit

311. Account Enumeration

Responses/timing should not trivially reveal whether arbitrary email exists where Auth policy requires generic behavior.

312. Access JWT

Test:

signature
issuer
audience
surface
subject
sid
jti
iat
exp
tokenVersion

as implemented.

313. Trader/Admin/Support JWT Isolation

Trader token cannot call:

Admin
Support-Agent

surfaces.

Admin token does not automatically impersonate Trader.

Support token cannot call Admin financial actions.

314. Refresh Session

Test:

valid refresh
rotation
old secret invalidated
new secret returned/used
session record updated

315. Refresh Reuse Detection

Reusing rotated credential:

revokes affected session/family
security event
requires re-login

316. Logout

Current session revoked.

Socket access invalidated/revalidated.

317. Logout All

All applicable Trader sessions revoked.

318. Password Change/Reset

Required sessions/tokenVersion invalidation tested.

319. Session Limit

Configured session limit.

Do not hardcode a different value than Auth spec.

320. Admin Login

Separate:

/admin/login

321. Admin TOTP

Password step alone cannot establish fully privileged Admin session.

Test:

password accepted
TOTP required
valid TOTP
invalid TOTP
replay/time handling
recovery code if supported

322. Admin Critical Re-Auth

Sensitive operation requires:

password
+
TOTP

as specified.

323. Support Authentication

Separate Support surface/session.

324. CSRF

Cookie-authenticated mutations:

valid token/origin
missing
invalid
cross-origin

325. CORS

Test allowed origins only.

No:

Access-Control-Allow-Origin: *

with credentialed private APIs.

326. Security Headers

E2E/deployment tests verify configured:

CSP
X-Content-Type-Options
Referrer-Policy
frame-ancestors
HSTS in verified production

as applicable.

327. Rate Limits

Test each critical limiter with:

below threshold
at threshold
above threshold
reset/window behavior
Retry-After

using configured values from Auth Security.

328. Rate-Limit Isolation

Test keys by intended:

IP
identity
session
account
endpoint

without cross-surface leakage.

329. Trusted Proxy

Test:

direct connection
trusted proxy
spoofed forwarded IP
multiple proxy chain

so rate-limit/security IP is trustworthy.

330. RBAC

Every permission is server-side tested.

331. Trader Permissions

Trader can only access own allowed:

accounts
trades
payouts
KYC
support tickets
notifications

332. Support Permissions

Support can:

work tickets
view permitted customer context

but cannot perform Admin financial/system operations.

333. SUPER_ADMIN

Launch only SUPER_ADMIN Admin role.

Do not test nonexistent Admin roles as production features.

334. Critical Admin Action Guards

Test:

confirmation
reason
fresh re-auth where required
audit

335. Admin Challenge Review E2E

Playwright:

open queue
view evidence
approve/hold/reject
verify updated state

336. Admin KYC Review E2E

Test:

view authorized docs
approve
reject
resubmission
audit

337. Admin Payout E2E

Test:

review
reduce
approve
provider processing status
cannot increase

338. Admin Scaling Review E2E

Test:

2/2 evidence
approve
hold
reject continue
reject fail

339. Admin Balance Adjustment E2E

Test:

preview
confirmation
reason
reauth
submit
ledger/audit result

340. Platform Mode E2E

Test durable server enforcement:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

where current mode set supports them.

341. Emergency Close E2E

Test:

fresh re-auth
2FA
confirmation
reason
durable request
caller/browser disconnect
operation continues
final status

342. Support Ticket E2E

Test:

create
claim
message
internal note
transfer
escalate
resolve
reopen

343. Support Claim Race

Two agents claim simultaneously:

one owner
one conflict/reload

344. Internal Note Privacy

Trader never receives internal Support note via:

API
realtime
browser DOM

345. Support No-Admin Boundary

Support cannot access:

balance adjustment
payout decision
Challenge Admin review
system modes
provider secrets

346. Trading Dispute Context

Support view shows correct allowed:

execution evidence
provider/effective bid/ask
fees
risk timeline
feed health

without sensitive Admin-only data.

347. API Contract Tests

Supertest covers:

auth
authorization
validation
status
stable error code
envelope
decimal strings
ownership
idempotency
pagination
sorting/filtering
optimistic version

348. Standard Success Envelope

Test shared shape where endpoint uses one.

349. Standard Error Envelope

Test:

error.code
error.message
safe details
meta.requestId

350. No Raw Zod Errors

Validation response is normalized.

351. Decimal Serialization

Money/price/percentage precision values use canonical strings.

352. Cursor Pagination

Test:

first page
next cursor
no duplicate row
no skipped row
invalid cursor
stable ordering

353. Sort Allowlist

Unknown sort field rejected.

No raw SQL injection via sort/filter.

354. Filter Grammar

Admin advanced filters:

valid
invalid field
invalid operator
invalid type
bounded complexity

355. Optimistic Version

Test:

current version success
stale version conflict
parallel updates

356. Idempotency Header

For required endpoints:

missing
same key same payload
same key different payload
parallel duplicate

357. OpenAPI

Validate generated OpenAPI:

build succeeds
schemas valid
no undocumented public routes where policy requires
shared error envelopes

Snapshot only stable intentional parts.

358. API Security Contract

Test:

cookie properties
CSRF
CORS
surface separation
rate-limit response
404 privacy

359. Realtime Handshake

Test valid authenticated session.

360. Realtime Surface Isolation

Trader token cannot join Admin/system namespace/room.

361. Room Authorization

Test:

own user
other user denied
own account
other account denied
allowed symbol
Support ticket authorized
unrelated ticket denied
Admin room

362. Realtime Quote Subscription

Only subscribed symbols delivered.

363. Quote UI Throttling

Target:

4–10 updates/sec per actively changing subscribed symbol

while Engine still processes every required tick.

364. No Global Quote Fanout

Unsubscribed client receives no quote.

365. Account Snapshot

Test:

coherent
authorized
bounded
sequence included
positions/pending correct

366. Sequence Ordering

Test:

in order
duplicate
gap
out-of-order
generation reset if used

367. Sequence Gap Recovery

Client:

detect gap
→ fetch snapshot
→ resume

368. Reconnect

Test:

brief disconnect
long disconnect
token expired
permission changed
account switched
snapshot race

369. Durable Notification

Persist first, emit second.

Lost Socket event does not lose notification.

370. Support Message Durability

Persist first.

Typing/presence may be lost.

371. Realtime Slow Client

Test:

quote coalescing
ephemeral drop
bounded buffer
disconnect
Engine unaffected

372. Redis Adapter Outage

Cross-node realtime may degrade.

Durable truth unchanged.

Reconnect snapshot restores state.

373. Provider Contract Tests

Every provider adapter must pass shared conformance suite.

374. Provider Categories

Test as applicable:

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
EconomicCalendarProvider

SMS only if later enabled.

KYC is not a provider conformance category. Test the permanent manual workflow through domain,
authorization, persistence, private StorageProvider access and real PostgreSQL integration tests.
There is no KYC adapter, provider status mapping or provider webhook to test.

375. Provider Normalization

Raw provider SDK types stop at adapter.

Tests assert normalized internal contract.

376. Provider Error Categories

Conformance covers:

AUTHENTICATION_FAILED
AUTHORIZATION_FAILED
INVALID_REQUEST
RATE_LIMITED
TIMEOUT
UNAVAILABLE
INVALID_RESPONSE
NOT_FOUND
CONFLICT
REJECTED
UNKNOWN

377. Provider Retryability

Test classification per operation.

A timeout is not universally safe to retry.

378. Provider Secrets

Error/log snapshots must not include credentials.

379. Mock Provider Parity

Mock provider implements the same internal interface.

Tests written against interface can run against mock and selected sandbox adapter where feasible.

380. Payment Provider Contract

Test:

create payment
read status
normalize confirmation
webhook verify
duplicate event
mismatch
timeout

Use MockPaymentProvider for all application-layer payment tests.

380A. PlisioPaymentProvider Conformance Suite

`PlisioPaymentProvider` requires its own official-shape adapter conformance suite.
Do not require live Plisio credentials for unit/integration tests.

Required test cases:

create invoice — success response
create invoice — provider timeout
create invoice — provider unavailable
create invoice — provider invalid response

callback: valid JSON verify_hash/HMAC-SHA1 → accepted and processed
callback: invalid or missing verify_hash → rejected, HTTP 4xx, no state mutation
callback: amount/status/order/body tampered after signature → rejected

pending internal → CONFIRMING → no Challenge created
completed → CONFIRMED → Challenge created exactly once
completed → second delivery → no duplicate Challenge

underpayment → MISMATCH_REVIEW → no Challenge
overpayment → MISMATCH_REVIEW → no Challenge

expired invoice → EXPIRED → no Challenge

duplicate webhook delivery → idempotent → exactly one state transition

missed webhook → reconciliation poll → CONFIRMED → Challenge created exactly once
database restart/restore → reconcile non-terminal payments → correct state

$0 coupon → no Plisio invoice created → Challenge created immediately

No Plisio raw types may appear in assertions or fixtures outside adapter/callback tests.

Test:

submit
idempotency
accepted
rejected
pending
unknown
status reconciliation
fee metadata

No blind resend after unknown.

382. Storage Provider Contract

Test:

upload
authorized read
signed URL
not found
temporary failure
delete where allowed
private object

383. Email Provider Contract

Test:

accepted
temporary fail
permanent fail
duplicate job idempotency

384. Economic Calendar Contract

Test:

high-impact event
timestamps
symbol mapping inputs
correction
provider unavailable

385. Database Integration

Use real PostgreSQL for:

transactions
locks
constraints
indexes
numeric types
migrations

Do not mock SQL for integrity tests.

386. Schema Migration Fresh Test

From empty database:

apply all migrations
→ success

387. Upgrade Migration Test

From latest previous schema:

apply new migration
→ data preserved
→ constraints valid

388. Migration Idempotency

Migration runner must not accidentally apply same migration twice.

389. FK Tests

Verify important foreign keys.

390. Delete Behavior Tests

Verify:

RESTRICT
CASCADE
SET NULL

only where DB design intentionally defines it.

391. Check Constraint Tests

Attempt invalid:

state
amount
owner/purpose combination

for important DB constraints.

392. Unique Constraint Tests

Test:

public display ID
affiliate code
coupon code
provider event ID
idempotency key scope

393. Partial Unique Tests

At minimum:

one active payout per funded account

394. Row Lock Tests

Use actual parallel transactions for:

payout
payment confirmation
phase review/progression
scaling
coupon use
balance adjustment

395. Deadlock Retry Tests

Where lock ordering/retry logic exists:

induce controlled deadlock
verify bounded retry/safe failure

396. Transaction Rollback

Crash/error before commit:

no partial durable effect

397. Crash After Commit

Retry:

finds existing result
does not duplicate

398. Outbox Atomicity

Test:

business mutation + outbox row

commit together.

399. Outbox Retry

Publisher failure:

row remains/retries
business state remains committed

400. Outbox Duplicate Delivery

Consumer idempotency prevents duplicate business effect.

401. Outbox Parallel Workers

Use:

FOR UPDATE SKIP LOCKED

or implemented equivalent.

No duplicate logical processing.

402. Audit Append-Only

Normal app/Admin cannot alter/delete historical audit records.

403. Execution Append-Only

Trade execution evidence is immutable.

Correction uses new correction record.

404. Ledger Append-Only

Historical ledger entries not silently changed.

405. Idempotency Strategy

For every critical mutation ask:

What happens if this runs twice?

406. Critical Idempotency Matrix

Must include:

payment confirmation
Challenge creation
Challenge reset
risk breach
payout request
payout send
refund
scaling target
scaling approval
balance adjustment
affiliate commission
competition prize
emergency close

407. Same Key Same Payload

Return/reuse prior logical outcome where safe.

408. Same Key Different Payload

Conflict:

IDEMPOTENCY_KEY_CONFLICT

409. Parallel Same Key

Exactly one logical operation.

410. Crash Retry

Retry after process failure produces same logical outcome.

411. Provider Event Idempotency

Same webhook identity:

exactly one business transition

412. Breach Idempotency

Two ticks detect same breach:

one breach claim
one liquidation workflow
one terminal failure

413. Scaling Claim Idempotency

Multiple ticks over target:

one target operation

414. Concurrency Testing Principle

Concurrency tests use:

real parallel promises
separate DB connections/transactions
barriers/latches
deterministic synchronization

not sequential calls pretending to be race tests.

415. Race Barrier

Recommended test helper:

prepare both operations
pause before critical write
release simultaneously

to reproduce races.

416. Position Limit Race

From 9 open:

two commands
→ final <=10

417. Coupon Last Usage Race

Final usage only consumed once.

418. Payout Request Race

Two requests:

one active
other conflict

419. Payout vs Trading Race

Test coordination so:

payout lock/request

cannot coexist with new exposure contrary to rules.

Exact API↔Engine coordination implementation may evolve; invariant must hold.

420. Payment Confirmation Race

Two workers/webhooks:

one CONFIRMED transition
one Challenge
one affiliate commission

421. Scaling Approval Race

Two Admin requests:

one new baseline
one new generation
counter reset once

422. Balance Adjustment Double Click

One adjustment.

No duplicate ledger effect.

423. Ticket Claim Race

One owner.

424. Pending Trigger vs Position Limit Race

Multiple pending triggers near 10-open boundary still produce at most 10.

425. SL/TP vs Close Race

No over-close/double P&L.

426. Refresh Rotation Race

Two simultaneous refresh attempts with same old credential:

one valid rotation
reuse detection/security behavior

according to Auth design.

427. Engine Hot-State Tests

Test:

hydrate
apply tick
command serialization
position indexes
pending trigger indexes
risk state
snapshot

without PostgreSQL per tick.

428. No DB Read Per Tick

Performance/instrumentation test asserts normal hot tick path does not query PostgreSQL.

429. Incremental Equity

Compare incremental Engine result against full recomputation oracle in test.

430. Incremental Risk

Compare critical risk metrics after sequences of:

ticks
opens
closes
partial closes
fees

against deterministic reference calculation.

431. Engine Scenario Tests

Use deterministic market scenario scripts.

432. Scenario Format

Recommended input:

initial account state
symbol specs
rule/config version
ordered ticks
commands
provider outcomes
clock advances
expected events/final state

433. Scenario Snapshot

Snapshot expected final:

Balance
Equity
positions
orders
risk state
Challenge/Funded state
ledger/execution IDs

Prefer explicit assertions over giant opaque text snapshots.

434. Scenario — Monotonic Rise

Long/short P&L and thresholds.

435. Scenario — Monotonic Fall

Same.

436. Scenario — Gap

Crossing semantics.

437. Scenario — Spread Widening

Mark/equity/risk responds to bid/ask.

438. Scenario — Feed Disconnect

No fake fills.

439. Scenario — Reconnect Gap

Process fresh authoritative quote.

440. Scenario — Breach

Inclusive threshold + liquidation.

441. Scenario — Scaling Target

Equity crossing + forced settlement.

442. Engine Restart Recovery

Persist initial state with:

open positions
pending orders
risk state

restart Engine.

443. Restart BREACH_PROCESSING

Crash during breach liquidation.

Restart must:

reconcile
finish exactly once

444. Restart Scaling Target

Crash after lock but before all closes/settlement.

Resume/reconcile safely.

445. Restart With Stale Feed

Engine remains:

not READY

until fresh/reconciled feed.

446. Restart With Pending Orders

Trigger index rebuilt exactly.

447. Restart With Open Positions

Equity/risk recalculates from fresh market data before READY.

448. Engine Ownership

Initial one-authoritative-Engine test.

449. Dual Owner Protection

If future fencing introduced:

stale owner cannot commit after new generation

450. Warm Standby

Standby cannot execute until promoted.

451. Failure Injection

Required categories:

PostgreSQL down
Redis down
market provider timeout/disconnect
payment provider timeout
payout provider unknown
storage down
Engine restart
worker crash
network timeout
duplicate event
out-of-order event
DB commit timeout

452. PostgreSQL Unavailable

Critical durable mutations:

fail closed

No fake success.

453. Redis Unavailable

Durable PostgreSQL truth survives.

Expected degradation may include:

queues
realtime fanout
cache
rate limiting/presence

according to service policy.

454. Worker Crash Before Provider Call

Retry safely.

455. Worker Crash After Provider Accepted

Reconciliation/idempotency prevents duplicate money movement.

456. Worker Crash After DB Commit

Outbox/job retry finds committed state.

457. Realtime Publish Failure

Business state remains durable.

Client resnapshot restores.

458. Email Provider Failure

Completed business transaction remains committed.

Email retries/fails independently.

459. Certificate Failure

Payout remains PAID.

460. Storage Temporary Failure

KYC upload action returns safe retryable failure without pretending document persisted.

461. Provider Invalid Response

Normalize.

No raw payload leaks to user.

462. Provider Authentication Failure

Operational alert.

No credentials in logs.

463. Provider Rate Limit

Backoff/retry policy tested.

464. Unknown Financial Outcome

Most important failure class:

do not blindly retry
preserve operation ID
reconcile

465. Error Handling Tests

Every stable public error should test:

trigger
HTTP/socket mapping
code
safe message
details schema
retryability where exposed/internal
logging/redaction
UI mapping

466. Trading Error Codes

At minimum cover:

ACCOUNT_NOT_ACTIVE
ACCOUNT_LOCKED
ACCOUNT_FAILED
TRADING_DISABLED
READ_ONLY_MODE
MAINTENANCE_MODE
FEED_UNAVAILABLE
SYMBOL_NOT_TRADABLE
MARKET_CLOSED
INVALID_VOLUME
INVALID_PRICE
INVALID_ORDER
INVALID_SL_TP
INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
HEDGING_RESTRICTED
NEWS_RESTRICTED
POSITION_NOT_OPEN
ORDER_NOT_PENDING
DUPLICATE_COMMAND
COMMAND_OUTCOME_UNKNOWN
ENGINE_UNAVAILABLE

467. Unexpected Error

External:

Something went wrong. Reference: <requestId>

Internal logs contain safe stack/context.

468. Error Redaction

Inject sentinel:

password
JWT
refresh token
cookie
TOTP secret
provider secret
private key
KYC document
wallet

and assert absent from general logs.

469. Frontend Component Tests

Use React Testing Library for behavior/accessibility.

470. Avoid Snapshot-Heavy UI Testing

Do not make visual markup snapshots the primary UI guarantee.

Prefer:

role
label
state
interaction
API result
accessibility

471. Dashboard Components

Test:

loading
empty
success
error
stale
reconnect

472. Account Selector

Test changing account refreshes appropriate:

header metrics
positions
risk
Challenge/Funded progress

473. Trading Ticket

Test:

Market/Limit/Stop
Buy/Sell
volume
optional SL/TP
validation
submit state
authoritative rejection
unknown outcome

474. Position Table

Test:

modify
partial close
close
close all
disabled states

475. Feed Status UI

Stale/disconnected visibly indicated.

Do not show stale value as live without warning.

476. Challenge Progress UI

Test server-driven:

target
Daily Loss
Max Loss
consistency
scalping completion
time
review state

477. Scalping UI (Historical completion contract)

At >20% target gate:

show completion hold/continue trading

not "second violation failure".

478. Funded Scaling UI

Test:

baseline
target Equity
current Equity
payout count
review status

479. Payout UI

Test:

eligibility
request
immutable destination
status
no cancel button for Trader
no TXID

480. KYC UI

Test:

upload validation
submit
review
resubmission
approved
rejected

481. Notifications UI

Top-right bell only.

Test:

unread badge
dropdown
mark read
mark all read
deep link

No standalone page required.

482. Support UI

Test:

ticket list
conversation
customer context
message
typing
internal note isolation
assignment changes

483. Admin Tables

Test:

filters
sorting
pagination
saved views
URL state
quick view
bulk actions where allowed

484. Accessibility

Automated + manual tests for critical flows.

485. Keyboard

Critical Trader/Admin/Support functionality usable by keyboard.

486. Focus

Modal/drawer:

focus enters
focus trapped where appropriate
returns on close

487. Labels

Forms have programmatic labels.

488. Error Accessibility

Field errors linked and announced.

489. Color

Profit/loss/status not communicated by color alone.

490. Reduced Motion

Respect user reduced-motion preference where design supports animation.

491. Responsive Tests

Playwright viewport matrix:

mobile
tablet
desktop
wide desktop

492. Mobile Terminal

Test bottom nav:

Terminal
Dashboard
Analytics
Trades
More

493. Mobile More

Contains:

Accounts
Challenge
Competitions
KYC
Payouts
Certificates
Support
Settings

494. Browser Matrix

At minimum current supported major browsers should be defined before launch.

Playwright can cover Chromium + additional engines selected by product support policy.

495. E2E Principle

E2E verifies integrated user journeys.

Do not duplicate every unit boundary in E2E.

496. Trader Registration E2E

Test registration → verification → login.

497. Challenge Purchase E2E

Use mock/sandbox payment:

select product
coupon/affiliate
payment confirm
Challenge created

498. Free Coupon E2E

$0 checkout creates Challenge without waiting for blockchain.

499. Trading E2E

Mock MarketDataProvider:

open
modify
partial close
close
history
metrics update

500. Challenge Completion E2E

Scenario:

target reached
all gates pass
PENDING_ADMIN_REVIEW
Admin approve
next phase/KYC

501. Consistency Hold E2E

Target reached but ratio >50:

remain active
show required profit
trade more
ratio <=50
review pending

502. Scalping Hold E2E (Historical completion contract)

Target reached but scalping >20:

remain active
notification
continue trading
ratio <=20
review pending

No terminal scalping failure.

503. News Failure E2E

First qualifying violation warning.

Second terminal fail.

504. Challenge Reset E2E

Failed Challenge:

pricing
payment/free Admin reset
new attempt
new risk/timer

505. Final Challenge → KYC E2E

Admin final approve:

KYC REQUIRED
submit
Admin approve
Funded activate

506. Non-Scaling Payout E2E

realized profit
eligibility
request
Admin review
mock provider
PAID
certificate
account continues

507. Scaling E2E

Equity +2%
lock
cancel pending
close positions
settle
qualifying payout
PAID
repeat
2/2
Admin scale
baseline doubles

508. Support E2E

Trader ticket ↔ Support Agent reply.

Internal note not visible to Trader.

509. Competition E2E

Test:

registration
trading/ranking
finalization
REAL prize eligibility
TEST exclusion

510. Competition Data Classes

Explicit:

REAL
TEST
DEMO
SIMULATION

511. TEST Participant Prize Block

TEST/DEMO/SIMULATION participant cannot receive real prize.

512. Competition Finalization

Ranking becomes official only after finalization process.

513. Competition Duplicate Prize

Exactly one prize fulfillment.

514. Security Tests

Run continuously in unit/integration/E2E layers.

515. IDOR

Attempt cross-user access for every resource family.

516. Role Escalation

Trader cannot forge Admin/Support role.

517. JWT Tampering

Test:

changed signature
wrong issuer
wrong audience
wrong surface
expired
revoked session

518. Cookie Security

Production config test:

HttpOnly
Secure
SameSite

according to Auth.

519. CSRF

All cookie-authenticated mutation routes covered.

520. SQL Injection

Test dynamic:

search
filter
sort
Admin advanced filters

use parameterized/allowlisted behavior.

521. XSS

Test:

Support message
Admin reason
user profile
notification

rendering/escaping.

522. File Upload Security

KYC/Support attachments:

invalid MIME
extension mismatch
oversize
malicious/suspicious content path
unauthorized access

according to owning file rules.

523. Path Traversal

Object/file keys cannot be manipulated into arbitrary server path access.

524. Rate-Limit Abuse

Test distributed/concurrent requests.

525. Realtime Room IDOR

Unauthorized room join rejected.

526. Webhook Replay

Duplicate signed webhook cannot duplicate effect.

527. Webhook Forgery

Invalid signature rejected before business transition.

528. Secret Leakage

Build frontend and scan for known sentinel secrets.

529. Log Leakage

Same for logs.

530. KYC Privacy

User/API/Support must not receive fields beyond permissions.

531. Fraud Privacy

Trader/Support must not see internal link graph unless explicitly allowed.

532. Admin Re-Auth Bypass

Critical actions fail without fresh required re-auth.

533. Platform Mode Enforcement

Client cannot bypass disabled/read-only mode by calling API directly.

534. Performance Test Principle

Performance claims must be measured.

535. Initial Capacity Target

Engineering target:

~1,000 concurrent/logged-in users
~10,000–25,000 open trades

536. Capacity Is Not Promise

Do not claim capacity until test environment demonstrates it under realistic workload.

537. Load Test Profiles

Include:

steady
ramp
spike
burst
reconnect storm
hot symbol
mixed workload

538. API Load

Test:

dashboard reads
account reads
trade history
analytics
Admin queues
Support queues

539. Auth Load

Test controlled:

login
refresh
session validation
rate-limit behavior

without weakening security.

540. WebSocket Load

Test:

1k connections
join rooms
subscribed quotes
account updates
reconnect

according to target.

541. Quote Fanout

Hot symbol:

many clients subscribe to same symbol

measure gateway/Redis/client performance.

542. Browser Quote Rate

UI target:

4–10/sec

not raw provider tick rate.

543. Engine Tick Load

Test realistic:

multi-symbol tick rates
hot symbol concentration

544. Engine Open Position Load

At:

10k
25k

open positions.

545. Engine Order Burst

Simulate sudden order commands.

546. Engine Risk Burst

Price gap causes many risk evaluations/breaches.

547. Engine Reconnect Gap Burst

Fresh price after outage crosses many thresholds.

548. Worker Load

Queue:

payments
payout reconciliation
notifications
email
certificates
analytics
maintenance

549. Critical Queue Isolation

Long analytics workload must not block:

critical-finance
reconciliation

550. Database Load

Measure:

CPU
connections
query latency
locks
deadlocks
pool wait
IO

551. Redis Load

Measure:

memory
latency
connections
BullMQ
Socket.IO fanout
rate limit

552. Load Pass Criteria

Define before each test:

target workload
acceptable latency
error budget
resource ceiling
integrity assertions

Exact latency numbers remain Performance/Scaling-owned.

553. Integrity During Load

After test reconcile:

open-position count
ledger
payouts
payment fulfillment
Challenge states
Engine/DB state

554. Soak Tests

Run hours-long scenarios to detect:

memory leak
index leak
socket leak
Redis connection leak
DB pool leak
job accumulation
timer leak
provider subscription leak
GC degradation

555. Engine Soak

Continuous:

ticks
opens
closes
pending
risk
reconnects

556. Realtime Soak

Repeated:

connect
subscribe
disconnect
reconnect

557. Worker Soak

Continuous queue traffic with retries.

558. DB Soak

Monitor:

long transactions
locks
bloat
connection stability

559. Memory Baseline

Compare heap after warm-up and later steady state.

Do not interpret normal GC fluctuation as leak without trend.

560. Failure Injection Under Load

Combine:

traffic
+
Redis restart
+
provider timeout
+
Engine restart

in staging/load environment.

561. Chaos Scope

Do not run destructive chaos against production until explicitly designed/approved.

562. Migration Testing

Every schema migration has:

fresh apply
upgrade apply
data preservation
constraint validation
rollback/forward plan
performance assessment

563. Expand/Contract Test

During rolling compatibility:

old code + expanded schema
new code + expanded schema

must work when deployment plan requires rollback.

564. Backfill Test

Use realistic row count sample.

Verify:

restartable
idempotent
bounded transactions
correct values

565. Destructive Migration

No direct contract/drop until compatibility window complete.

Tests enforce deployment order where possible.

566. Backup Test

Verify scheduled backup success through infrastructure integration/staging.

567. Restore Drill

Periodically:

restore into isolated environment
validate schema
run integrity suite
reconcile providers in safe/mock mode
measure recovery

568. Restore Data Integrity

Verify:

users
Challenges
trading accounts
executions
risk
payments
payouts
ledger
KYC metadata
audit
outbox

569. Provider Reconciliation After Restore

Test no blind resend of:

payout
refund

when restored DB may lag provider.

570. Engine Recovery After Restore

Rebuild:

accounts
positions
pending
risk
ownership
feed readiness

before READY.

571. Disaster Recovery Test

Follow Incident Runbook in staging/tabletop.

572. Observability Tests

Verify instrumentation itself.

573. Request Correlation

One action propagates:

requestId
correlationId
clientCommandId/job/provider IDs

as applicable.

574. Pino Redaction

Sentinel secrets removed.

575. Metric Cardinality

Load test confirms no:

userId
accountId
requestId
wallet

metric labels.

576. Engine Metrics

Check:

ticks/sec
latency
active accounts
positions
commands
risk
READY

during scenarios.

577. Feed Metrics

Check stale/reconnect/out-of-order signals.

578. Financial Metrics

Duplicate events must not double-count logical:

payments
payouts
scaling counter

579. Health Endpoints

Each backend:

/live
/ready
/version

580. Engine Readiness Test

Not READY during:

hydration
feed stale
ownership unresolved
reconciliation

581. Optional Dependency Degradation

Email down should not mark unrelated API/Engine process dead.

582. Alert Tests

In staging trigger safe:

Engine not ready
feed stale
queue backlog
provider unknown
backup failure signal

and verify routing/runbook.

583. CI Philosophy

Fast feedback on every branch.

Deep tests before release.

584. Pull Request Gate

Minimum:

format
lint
typecheck
unit
critical domain
integration subset
contract
build
selected E2E

585. Main Branch Gate

Recommended:

all PR tests
full integration
full contract
broader E2E
migration tests
security checks

586. Staging Gate

Before production:

deploy
migrations
smoke
E2E critical journeys
provider sandbox
Engine recovery
realtime
observability

587. Production Promotion Gate

Must have:

green required CI
staging verification
migration compatibility
backup/PITR verified
no unresolved critical test failure
release artifact identified

588. Critical Failure Blocks Merge

Any failing test for:

money
ledger
payout
payment idempotency
Engine execution
risk
auth
RBAC
KYC privacy
provider unknown outcome

blocks merge/deploy.

589. Flaky Tests

Flaky critical tests are defects.

Do not simply rerun until green indefinitely.

590. Flaky Test Policy

When identified:

record
isolate root cause
fix determinism/race

Quarantine only temporarily with owner/reason.

591. Test Retry in CI

Framework retries may be used for browser/network flakiness only with evidence.

Unit/domain tests should not need retries.

592. Quarantined Test

Must have:

ticket/issue
owner
reason
expiry/review

593. No skip Forever

Critical skipped tests should fail CI via policy/check.

594. TODO Test for Unresolved Product Rule

Use clear:

TODO / pending
linked decision

instead of invented expected value.

595. Known Unresolved — Scaling Shortfall

Maintain a pending/diagnostic scenario:

Equity reaches +2%
forced close settles below exact +2%

Do not assert fabricated financial completion.

596. Known Unresolved — Deadline Collision

Pending until exact same-timestamp precedence is product-defined.

597. Known Unresolved — Simultaneous SL/TP Ambiguity

If Trading Engine leaves a rare same-tick terminal conflict unresolved, keep explicit pending scenario.

Do not choose random ordering.

598. Known Unresolved — Limit Gap Price Improvement

Keep pending until execution policy finalized.

599. Known Unresolved — Margin Provider Details

Cross-asset provider-specific margin formulas tested only after symbol/provider spec defines them.

600. Coverage Metrics

Track:

line
branch
function

as health signals.

601. Coverage Is Not Quality

100% line coverage can still miss:

race
wrong formula
wrong boundary
wrong state transition
recovery bug

602. Critical Domain Coverage

Expect very high branch/boundary coverage for:

Money
Risk
Challenge lifecycle
Payout
Payment
Scaling
Ledger
Auth session rotation

Exact numeric coverage threshold may be set in CI later.

603. Mutation Testing

Optional future improvement for pure financial/risk modules.

Useful to prove tests catch:

< vs <=
+ vs -
20% boundary changes
wrong bid/ask

Not required at launch.

604. Property-Based Tests

Recommended for:

Decimal arithmetic
drawdown monotonicity
ID formatting
position-count invariant
ledger conservation
pagination

605. Property — Trailing Floor Monotonic

For any sequence of settled Balances:

highestBalance never decreases
trailing floor never decreases

606. Property — Position Limit

For any legal/concurrent Challenge command sequence:

openPositionCount <= 10

607. Property — Payout Approval

Always:

approvedAmount <= requestedAmount

608. Property — Scaling Level

Always:

0 <= level <= 5

609. Property — One Active Payout

For one Funded account:

activePayoutCount <=1

610. Property — Ledger Immutability

Historical entries never change after posting.

611. Property — Duplicate Event

Applying same idempotent provider/domain event twice gives same final business state as once.

612. Test Repository Layout

Recommended:

tests/
  fixtures/
  factories/
  helpers/
  contract/
  integration/
  e2e/
  load/
  failure/
  security/
  migration/

Application-local unit tests may live near source.

613. Package Unit Tests

Example:

packages/shared
packages/contracts
packages/database
packages/providers
packages/ui
packages/config

614. API Tests

Recommended:

apps/api/test/

or repository-wide integration structure.

615. Engine Tests

Recommended:

apps/engine/test/
  unit/
  scenarios/
  recovery/
  performance/

616. Worker Tests

Recommended:

apps/worker/test/
  jobs/
  retry/
  reconciliation/

617. Frontend Tests

Near components/features plus Playwright E2E.

618. Test Naming

Recommended suffix:

*.test.ts
*.test.tsx
*.spec.ts

Choose one convention per category and document it.

619. Scenario Files

If using declarative fixtures:

*.scenario.ts
or
*.scenario.json

with schema validation.

620. Test Helpers

Helpers must not hide important assertions.

621. Database Cleanup

Prefer:

transaction rollback per test
schema/database reset
factory cleanup

depending test type.

622. Redis Cleanup

Use unique prefix/DB/instance.

Avoid global FLUSHALL when parallel suites share Redis.

623. Queue Drain

Each test owns queue prefix and waits deterministically.

624. Fake Timers

Restore timers after each test.

625. Global State Cleanup

Reset:

mocks
timers
environment overrides
singleton caches

between tests.

626. Snapshot Testing

Use narrowly for stable:

OpenAPI fragments
generated contract schema
UI static presentation

Avoid snapshotting dynamic financial state as substitute for explicit assertions.

627. Approval Test Data

Expected fixtures are code-reviewed.

Do not blindly update snapshots after failures.

628. Test Review

Code review asks:

Does test prove behavior?
Does it assert wrong implementation detail?
Does it cover boundary?
Does it cover duplicate/retry?
Does it use real DB where concurrency matters?
Does it follow current docs?

629. Bug Fix Rule

Every confirmed bug should add:

failing regression test
→ fix
→ passing regression test

where practical.

630. Production Incident Rule

After incident:

reproduce in safe environment
add regression/failure-injection test

before closing root cause where feasible.

631. Security Bug Rule

Add:

authorization/security regression test

without preserving exploit secrets in public fixtures.

632. Financial Correction Bug Rule

Test:

original history preserved
compensating correction
ledger reconciles
audit exists

633. Documentation Change Rule

When business rule changes:

authoritative doc updated
specialized doc updated
tests updated
CHANGELOG

No code-only rule change.

634. Test-to-Rule Traceability

Critical tests should reference stable business rule ID when useful.

Example:

RISK-CH-DL-002
SCALP-005
SCALE-003
PAY-005

635. Traceability Benefit

Allows:

rule changed
→ find affected tests

636. Rule ID in Test Name

Optional:

it("[RISK-CH-DL-002] initializes Day-1 reference from StartingBalance", ...)

637. Test Matrix Ownership

Maintain a matrix:

Domain
Rule
Unit
Integration
E2E
Concurrency
Failure
Owner

for critical areas.

638. Production Smoke Tests

After deploy use non-destructive synthetic checks.

639. Production Smoke — Health

Verify:

web
admin
support
api
engine
worker
DB
Redis
market provider

high-level health.

640. Production Smoke — Auth

Use dedicated synthetic account where policy permits.

Do not brute force production.

641. Production Smoke — Trading

Do not place accidental real trade unless an explicitly isolated synthetic/controlled account/provider flow exists.

642. Production Smoke — Payout

Never send real payout as generic health check.

643. Provider Sandbox Before Production

Real provider adapter passes:

contract tests
sandbox integration
failure scenarios

before live credentials.

644. BiQuote Market-Data Test Stage

Mandatory CI path:

MockMarketDataProvider suite
→ BiQuote adapter with fake SignalR boundary
→ controlled staging
→ production

Mandatory tests never contact `biquote.io` and require no internet, MT5 terminal or DWX bridge.
An explicitly enabled live BiQuote smoke test may validate current staging connectivity separately.

645. Provider Recovery Test

Restart/reconnect the selected provider boundary.

Verify adapter/Engine reconciliation.

646. Market Provider Disconnect

SignalR/provider loss:

feed unhealthy
new market-dependent trading blocked
positions preserved

647. Optional MT5 Duplicate Execution Evidence

Provider reconciliation must detect duplicate/inconsistent external events.

648. Manual QA

Automation does not replace manual checks for:

visual polish
responsive layout
chart usability
Admin workflows
Support ergonomics
accessibility nuance

649. Design System QA

Verify:

light/dark
spacing
grid
typography
state colors
focus
motion
no fake data

650. Visual Regression

Optional for stable high-value pages.

Avoid brittle pixel tests for highly dynamic charts unless carefully masked.

651. Trading Chart QA

Manual + automated where possible:

resize
theme
symbol change
feed updates
disconnect
reconnect

652. Browser Console QA

Critical E2E must fail on unexpected:

console error
unhandled rejection

with allowlist for known benign browser noise if necessary.

653. Network Error QA

Playwright can simulate:

offline
slow network
API 503
Socket disconnect

654. Mobile Background QA

Simulate page visibility/background/foreground.

Refresh/resnapshot correctly.

655. Timezone QA

Display timezone changes do not change authoritative broker-day rules.

656. Locale QA

Number/date formatting must not change authoritative decimal payload.

657. Test Performance Budget

Unit suite should remain fast enough for frequent local runs.

Slow tests belong in named integration/E2E/load stages.

658. Local Developer Commands

Recommended root scripts:

pnpm format
pnpm lint
pnpm typecheck
pnpm test
pnpm test:unit
pnpm test:integration
pnpm test:e2e
pnpm test:security
pnpm test:load

Exact script names may evolve.

659. One CI Typecheck

Use monorepo-defined root typecheck command.

Do not let each AI invent incompatible typecheck invocation.

660. Pre-Commit

Keep lightweight:

format/lint affected files
optional fast unit

Do not put full E2E/load into pre-commit.

661. Pre-Push

May run:

typecheck
unit
critical integration

depending developer workflow.

662. CI Caching

Cache dependencies/build safely.

Tests must not depend on stale generated output.

663. Test Artifacts

CI stores:

JUnit/test report
coverage
Playwright screenshot/video/trace on failure
load summary
migration logs
security report

with retention.

664. Failure Diagnostics

A failed test should output:

scenario
seed
request/correlation ID
relevant state diff
provider fixture name

without secrets.

665. Random Seed

Property/random tests print reproducible seed on failure.

666. Time Diagnostics

Clock-based failure prints:

UTC instant
broker time
broker trading day

667. Engine Scenario Diagnostics

Print bounded:

last N ticks
last N commands/events
account snapshot

not entire millions-of-ticks trace.

668. Concurrency Diagnostics

Capture:

operation IDs
barrier phase
winner/loser
final DB state

669. Test Secrets

Only non-production test secrets.

Never embed production credentials.

670. Secret Scanner

CI should scan repo/builds as part of security pipeline where selected tooling supports.

671. Dependency Audit

Run dependency vulnerability checks.

Triage critical exploitable findings.

672. Static Analysis

Lint/typecheck catch:

unsafe types
unhandled promise patterns
dead code

according to coding standards.

673. DB Static Checks

Migration/schema tooling validates:

drift
pending migrations

where available.

674. Contract Drift

Server and frontend compile against shared packages/contracts.

CI fails incompatible change.

675. Provider Contract Drift

Adapter conformance suite runs for every implementation.

676. Error Registry Drift

Frontend cannot reference unknown error code.

Server cannot emit undocumented public code from critical paths.

677. Realtime Registry Drift

Event producer/consumer use shared schema/version.

678. Test Coverage of Feature Flags

Each flag:

default
enabled
disabled

where behavior differs.

679. Feature Flags Cannot Change Locked Formula

No tests should demonstrate a hidden flag changing:

Daily Loss %
Max DD %
scaling split
Challenge target

unless product/versioned rule changes.

680. Config Validation Tests

For each service:

valid config
missing required
invalid enum
invalid URL
empty secret
provider conditional requirement
production unsafe combination

681. Frontend Secret Bundle Test

Build frontends with sentinel server secrets.

Assert sentinel absent.

682. Environment Guard Test

APP_ENV=production + mock payout

fails where production mock is forbidden.

683. Test Environment Guard

Destructive reset outside test fails.

684. Backup/PITR Monitoring Test

Staging validates alerts/metadata.

685. Incident Runbook Drill

At least key runbooks should be exercised:

Market Feed Outage
Engine Crash
PostgreSQL Unavailable
Redis Unavailable
Payout Provider Unknown
Dual Engine Ownership when applicable

686. Tabletop Tests

For hard-to-trigger incidents, perform documented tabletop plus targeted automated fault injection.

687. Release Test Report

Before production, produce summary:

commit
environment
test suites
pass/fail
load results
known waived items
unresolved product TBDs
migration result
restore status

688. Waiver

A blocked/failed critical test requires explicit documented waiver.

Avoid waivers for:

financial integrity
auth bypass
KYC privacy
double execution
double payout
ledger mismatch

689. Test Ownership

Every critical suite has an owner/team area.

At small-team launch, ownership can map to AI/human workstream but human review remains required.

690. Backend / Finance Test Ownership

Primary areas:

DB
API
payments
payouts
ledger
KYC
affiliate
Admin backend

691. Engine / Risk Test Ownership

Primary:

market data
execution
risk
concurrency
restart
performance
failure injection

692. Frontend / Browser Test Ownership

Primary:

Trader
Admin
Support
responsive
accessibility
browser E2E

693. Cross-Review

Critical test changes should be reviewed by a second engineering perspective/AI/human.

694. AI Coding Agent Rule

AI must not delete/relax a failing critical test merely to make CI green.

695. AI Rule — No Snapshot Update Without Review

Do not run:

update all snapshots

and assume correctness.

696. AI Rule — No Mocking the Behavior Under Test

Example bad test:

mock RiskEngine.shouldBreach() to return true
then assert breach occurred

for Risk Engine correctness.

Test actual formula.

697. AI Rule — Mock Boundaries

Mock:

external provider
clock
network
email
object storage

when the external dependency is not the behavior under test.

698. AI Rule — Use Real PostgreSQL for Locks

Do not prove row-lock/concurrency behavior with in-memory fake repository.

699. AI Rule — Use Real Redis for BullMQ/Adapter Integration

Mock Redis only for pure unit tests.

Integration must test actual Redis behavior where relevant.

700. AI Rule — Exact Boundary Tests

For <, <=, >, >= business rule:

test exact equality

701. AI Rule — No Obsolete Scalping Rule

Never add test expecting:

first scalp warning
second scalp failure

702. AI Rule — Day-1 Risk

Always include:

DailyReference = StartingBalance

activation test.

703. AI Rule — Scaling Uses Equity

Do not write test using Balance as scaling target trigger.

704. AI Rule — Scaling Forced Settlement

Target test must cover:

cancel pending
close open
lock
settle
overshoot correction
qualifying payout

705. AI Rule — No Scaling Reset

Do not add funded reset test for SCALING mode.

706. AI Rule — PAID Counter

Scaling payout count only increments at:

PAID

707. AI Rule — Payout Unknown

Never write a test expecting automatic second provider send after timeout.

708. AI Rule — Affiliate Current Tiers

Use lifetime qualifying purchase boundaries:
1–50    → 10%
51–200  → 15%
201–500 → 25%
501+    → 35%

unless Business Rules explicitly change.

709. AI Rule — Self-Referral Allowed

Do not add self-referral rejection.

710. AI Rule — No Fake Transparency

Synthetic test/demo data must not count as public real data.

711. AI Rule — No V1 Expected Behavior

Do not use V1 code/tests as authority for V2.

712. AI Rule — Do Not Invent Unresolved Financial Outcomes

Keep test pending with explicit TODO when product behavior is unresolved.

713. Acceptance Criteria — General

Testing strategy is complete when:

fast deterministic unit/domain suites exist;

real PostgreSQL/Redis integration exists where needed;

API contracts are tested;

Engine/Risk scenarios cover boundaries;

security isolation is tested;

concurrency races are reproducible;

failure recovery is tested;

production claims are load-measured.

714. Acceptance — Challenge/Risk

Complete when tests prove:

Day-1 DailyReference = StartingBalance;

broker-midnight EOD closed balance (new one-step mode);

Daily Loss <= floor breach;

4% trailing highest Balance;

consistency <=40% completion gate;

Historical scalping contract only: scalping <5m and <=20% completion gate;

Historical scalping contract only: scalping >20% does not fail;

news first warning / second failure;

max 10 Challenge open positions;

target eligibility requires Admin review.

715. Acceptance — Trading

Complete when:

Buy uses Ask;

Sell uses Bid;

long close/mark uses Bid;

short close/mark uses Ask;

crossing handles gaps;

commands are idempotent;

races do not duplicate execution;

stale feed blocks unsafe trading;

restart reconstructs state.

716. Acceptance — Funded/Scaling

Complete when:

2% static DD is tested;

non-scaling baseline never trails;

non-scaling reset is 1.5%;

scaling-funded reset is absent;

scaling target uses Equity;

forced settlement sequence is tested;

explicit overshoot reset is tested;

PAID-only counter is tested;

2/2 review is tested;

5-level cap and final 90/10 cycles are tested.

717. Acceptance — Payments/Payouts/Ledger

Complete when:

duplicate payment confirmation is harmless;

Challenge fulfillment occurs once;

payout one-active invariant is concurrency-tested;

destination immutability is tested;

Admin cannot increase payout;

no double debit occurs;

provider UNKNOWN is reconciled before retry;

ledger remains append-only;

corrections use compensating entries.

718. Acceptance — Auth/Security

Complete when:

Trader/Admin/Support auth surfaces are isolated;

refresh rotation/reuse detection works;

Admin TOTP works;

CSRF/CORS/rate limits are tested;

IDOR tests cover protected resources;

no secrets/PII leak in logs/frontend.

719. Acceptance — Realtime

Complete when:

room joins are authorized;

quote subscriptions are scoped;

4–10 UI update target is measurable;

sequence gaps recover by snapshot;

reconnect works;

Redis outage does not lose durable truth;

slow clients cannot block Engine.

720. Acceptance — Database/Integrity

Complete when:

migrations run from empty and upgrade state;

constraints are tested;

row locks are tested with real concurrency;

outbox is atomic;

idempotency handles duplicates;

reconciliation detects injected drift;

immutable records resist mutation.

721. Acceptance — Providers

Complete when:

every adapter passes normalized contract suite;

errors normalize;

sandbox/mock behavior tested;

financial timeout/UNKNOWN does not blind retry;

secrets stay outside responses/logs.

722. Acceptance — Frontend

Complete when:

Trader/Admin/Support critical journeys pass;

error/loading/reconnect states are covered;

mobile layouts are verified;

accessibility basics pass;

no client-side authoritative risk/financial calculation exists.

723. Acceptance — Performance

Complete when:

~1k concurrent/logged-in users scenario is measured;

10k and 25k open-position Engine scenarios are measured;

hot-symbol fanout tested;

DB/Redis pools measured;

soak test detects no uncontrolled growth;

integrity reconciliation passes after load.

724. Acceptance — CI/CD

Complete when:

format
lint
typecheck
unit
integration
contract
build
selected E2E

are automated, and critical failure blocks release.

725. Explicit Non-Goals

Do not make launch dependent on:

100% line coverage
full browser E2E for every numeric boundary
full production chaos testing
a heavyweight proprietary test platform
Kubernetes test infrastructure
real-money payout tests in CI
real provider use in unit tests
V1 regression compatibility

726. Explicit TBDs

Remain to be finalized by owning docs/implementation:

exact CI coverage thresholds
exact test parallelism
exact browser support matrix
exact load latency thresholds
exact soak duration
exact provider sandbox credentials/endpoints
exact stale-feed threshold
exact DB pool sizing
exact retry/backoff timings
exact mutation-testing adoption
exact visual-regression adoption
same-timestamp deadline precedence
rare simultaneous SL/TP precedence
limit price-improvement behavior
scaling forced-close shortfall accounting
provider-specific margin formulas

727. Final Testing Principle

For every critical business rule:

formula
→ unit/boundary test

For every durable workflow:

state transition
→ integration test

For every race:

parallel deterministic concurrency test

For every provider side effect:

idempotency
+
timeout
+
UNKNOWN
+
reconciliation

For every Engine lifecycle:

normal
+
gap
+
failure
+
restart

For every privileged surface:

authentication
+
authorization
+
audit
+
re-auth where required

Never:

happy path only

Never:

mock the exact rule being tested

Never:

timeout
→ assume failure
→ repeat money movement

Never:

load assumption
→ production claim

PropFirm V2 testing is successful only when it provides credible evidence that the platform remains:

correct
deterministic
concurrency-safe
idempotent
recoverable
secure
observable
provider-safe
financially consistent

under both expected operation and failure.

## Multi-account and capacity coverage

Assert the 0013 checkpoint at 14 migrations/71 tables, the final chain at 15/73, the 10/10 seed,
accepted 1/10 and rejected 0/negative/11, and a true
populated 0012-to-0013 upgrade preserving refunded `completed_at`, amounts, Payment evidence and
Challenge lineage. Quantity-10 tests cover zero-dollar success, child-seven rollback, reusable-coupon
remaining-limit rejection, N AffiliateAttributions plus replay, paid fulfillment plus replay, and paid
child-seven rollback with confirmed Payment evidence retained. Corrupted child count, owner, product
and unit economics must fail before partial fulfillment. Real PostgreSQL tests prove one winner for
final Challenge/Funded slots and independence across Users. Day 14–18 remain regression gates; no
JavaScript mutex substitutes for database concurrency.

## Days 19–23 verification coverage

The migration suite now asserts a fresh 0000→0014 chain and a genuinely populated 0013→0014
upgrade at exactly 15 migrations/73 tables, while hashing every historical 0000–0013 SQL/snapshot
artifact. Token-table tests cover columns, nullability, unique hashes, `NO ACTION` FKs, required
fields, and concurrent single-use consumption. API tests cover the live prefix/OpenAPI route set,
request IDs, safe Zod errors, CORS, CSRF/Origin, domain policy boundaries, Argon2/JWT/TOTP primitives,
Trader auth lifecycle, Admin password-plus-2FA, Redis fail-closed behavior, recovery-code and refresh
races, expiry/revocation/token-version checks, and scope-bound reauth proofs. Existing Day 14–18,
multi-account, KYC, payout, Trader identity, and Admin identity PostgreSQL suites remain regressions.

## Day 31 Orders verification coverage

Deterministic domain/application tests cover MARKET/LIMIT/STOP structure, decimal failures,
canonical-symbol enforcement, requested-symbol quote absence/staleness/disconnect/degraded spread,
same-payload replay, conflicting command reuse, account serialization, independent accounts,
durable-before-hot failure behavior and idempotent pending cancellation. Queued commands recheck
runtime and requested-symbol readiness when they reach the front. Replay-safe serialized tests also
prove that stale/disconnected market data cannot block identical durable replay or conflict
detection, while a new command remains rejected.

The isolated PostgreSQL suite proves canonical initial rows, the account/client-command unique race,
single-version cancellation, rollback, zero Position/TradeExecution creation and restart hydration.
Restart coverage verifies distinct pending and accepted-MARKET recovery indexes, accepted-order Day
32 discovery, required-symbol market wait and same-row replay after explicit reconciliation returns
READY. Production-wired feed recovery coverage proves stale pending replay without a second row. No
test wires live tick triggering or fills in Day 31.
