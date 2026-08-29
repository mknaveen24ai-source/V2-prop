29 — Competitions

Project: PropFirm V2
Application Scope: Trader Portal + SUPER_ADMIN + permission-safe Support context
Entry Model: FREE at launch
Trading Model: Isolated COMPETITION TradingAccount
Ranking Authority: Server-side only
Primary Principle: Competition rules never silently inherit Challenge or Funded rules unless explicitly configured
Business Rule Authority: 04-BUSINESS-RULES.md (COMP-*)
Trading Authority: 09-TRADING-ENGINE.md
Risk Authority: 10-RISK-ENGINE.md
Market Data: 28-MARKET-DATA.md
Notifications: 30-NOTIFICATIONS.md
RBAC: 08-RBAC-PERMISSIONS.md

1. Purpose

Competitions are a free acquisition, engagement and retention feature.

They are designed to:

attract new traders
increase trader activity
create leaderboard engagement
reward performance
promote the platform
create challenge-conversion opportunities
create social/community engagement

Competitions are not a paid-entry revenue stream at launch.

2. Launch Business Rules

Canonical launch rules:

Entry Cost                     FREE
Trading Account                Isolated COMPETITION account
Ranking                        Server-authoritative
Competition Risk               Configurable per competition
Challenge Rules                Not inherited automatically
Funded Rules                   Not inherited automatically
Start Modes                    FIXED_SCHEDULE / PARTICIPANT_THRESHOLD
Real Rewards                   REAL participants only
Test/Demo Participants         Allowed but clearly labeled
Admin                          SUPER_ADMIN
Support                        Read/investigate only

3. Entry Cost

All launch competitions are:

FREE

No:

entry fee
hidden fee
challenge balance deduction
funded balance deduction
competition purchase

Rule:

COMP-001

4. Competition Account Isolation

Every real participant trades through a separate:

TradingAccount
purpose = COMPETITION

Rule:

COMP-002

5. Isolation Boundaries

Competition state must not change:

Challenge Balance
Challenge Equity
Challenge Daily Loss
Challenge Max DD
Challenge Profit Target
Challenge Consistency
Challenge Scalping Contribution
Challenge Warnings
Challenge Review
Funded Balance
Funded Equity
Funded Static DD
Funded Payout Eligibility
Funded Scaling
Affiliate Commission
Challenge Purchase State

6. Competition Capital

Competition starting Balance is:

simulated competition capital

It is not:

real cash
Funded principal
Challenge principal
payoutable Funded profit

7. Competition Account Lifecycle

Recommended participant account states:

REGISTERED
READY
ACTIVE
ENDED
FINALIZING
COMPLETED
DISQUALIFIED
WITHDRAWN
CANCELLED

Exact canonical enum must remain aligned with Domain/API contracts.

8. Competition Lifecycle

Recommended competition states:

DRAFT
REGISTRATION_OPEN
WAITING_FOR_START
ACTIVE
ENDED
FINALIZING
COMPLETED
CANCELLED

9. State Principle

State changes must occur through explicit transitions.

Do not expose:

status = arbitrary value

through generic Admin mutation.

10. DRAFT

Admin may:

build
edit
preview
clone
delete/archive if unused

according to Admin Portal design.

No Trader registration.

11. REGISTRATION_OPEN

Trader registration is allowed when all eligibility/capacity checks pass.

Critical competition trading configuration should already be complete enough to preview to Traders.

12. WAITING_FOR_START

Registration may:

remain open
or
be closed

according to configured registration policy.

No competition trading unless state transitions to ACTIVE.

13. ACTIVE

Competition trading is enabled for eligible active entries.

Critical rules are locked.

Leaderboard becomes live.

14. ENDED

Competition trading is frozen.

System begins:

position handling
pending-order handling
settlement
reconciliation

15. FINALIZING

No new competition trading.

System/Admin validates:

final balances
DQ state
corrections
ranking
reward eligibility

16. COMPLETED

Final ranking is approved/frozen.

Prize-award workflow may execute idempotently.

Competition becomes historical/read-only except controlled corrections.

17. CANCELLED

Competition is terminated.

Cancellation behavior must be explicit and audited.

18. Admin Competition Builder

SUPER_ADMIN should be able to:

Create Draft
Clone Competition
Edit Draft
Configure Registration
Configure Start
Configure End
Configure Eligibility
Configure Starting Balance
Configure Leverage
Configure Tradable Symbols
Configure Risk
Configure Ranking
Configure Tie-Breakers
Configure DQ Rules
Configure Leaderboard
Configure Rewards
Preview Trader Rules
Preview Leaderboard
Open Registration
Start
End
Cancel
Finalize

19. Competition Builder Sections

Recommended stepper/tabs:

1. Basics
2. Schedule
3. Eligibility
4. Trading
5. Risk
6. Ranking
7. Leaderboard
8. Rewards
9. Notifications
10. Review & Publish

20. Basics

Fields may include:

Name
Short Description
Long Description
Banner/Image Reference
Terms Summary
Status
Internal Notes

Do not allow arbitrary untrusted HTML.

21. Schedule Configuration

Support:

Registration Opens
Registration Closes
Start Mode
Start Time
Participant Threshold
End Time
Competition Duration
Timezone Display

Canonical instants remain UTC/server-authoritative.

22. Start Modes

Supported launch modes:

FIXED_SCHEDULE
PARTICIPANT_THRESHOLD

Rule:

COMP-006

23. Fixed Schedule Start

Competition starts at configured authoritative timestamp.

Conceptual:

REGISTRATION_OPEN / WAITING_FOR_START
→ configured start reached
→ idempotent start claim
→ ACTIVE

24. Participant Threshold Start

Competition becomes start-eligible when:

Valid Participant Count >= Configured Threshold

25. Threshold Race Safety

When the final threshold participant registers:

registration transaction
→ count/constraint validated
→ start eligibility claimed once

Do not start the competition twice.

26. Recommended Threshold Start Workflow

threshold reached
→ transition WAITING_FOR_START
→ worker/system performs idempotent start
→ activate competition accounts
→ ACTIVE

This avoids a long registration transaction.

27. Competition End

Every competition requires an explicit end policy.

Recommended launch:

fixed end timestamp

28. End Idempotency

Repeated end job/request must not:

close the same position twice
cancel pending twice
change rank twice
create duplicate finalization job

29. Registration Eligibility

Trader may register only when:

Competition = REGISTRATION_OPEN
AND
Trader satisfies competition eligibility
AND
Global country/security restrictions allow
AND
Capacity remains
AND
Trader is not already registered

30. One Real Entry Per Trader

Recommended launch default:

one REAL entry
per User
per Competition

This remains a recommendation from the prior competition specification unless Product Requirements promote it to canonical.

31. Multi-Entry

Do not support multiple REAL entries at launch unless explicitly enabled by a future product decision.

Test/demo entries are separate.

32. Registration Idempotency

Repeated registration request by same Trader for same competition should:

return existing entry
or
return stable already-registered result

not create duplicates.

33. Registration Capacity

Maximum participants may be:

UNLIMITED

or:

positive configured integer

34. Final Slot Concurrency

If one slot remains and multiple users register:

exactly one succeeds

Capacity cannot be exceeded.

35. Eligibility Configuration

Possible eligibility filters:

Email Verified
Country Allowed
User Not Suspended
KYC Status
Challenge Ownership
Challenge Status
Funded Status
Affiliate Qualification
Community/Promotion Qualification
Invite Code
Registration Date Window

Do not hardcode all of these globally.

They are competition configuration.

36. Global Restrictions Take Precedence

Competition-specific eligibility cannot weaken global:

country restriction
user suspension
security restriction
legal restriction

37. Country Rules

Global country denylist always applies.

Competition may add extra exclusions.

38. KYC Requirement

Competition may optionally require a configured KYC state if Product/Admin enables it.

Do not force KYC for every competition unless requirements change.

39. Invite-Only Competition

A competition may be configured:

PUBLIC
INVITE_ONLY

only if the API/domain model supports this explicitly.

If not implemented, keep launch competitions public.

40. Competition Account Creation

Recommended:

registration accepted
→ CompetitionEntry created
→ COMPETITION TradingAccount created
→ public competition account ID allocated
→ rule snapshot attached
→ starting Balance initialized
→ READY

41. Deferred Account Creation

For very large registration volumes, account creation may instead occur at activation.

If used:

CompetitionEntry first
→ account created idempotently at start

This is an implementation optimization, not business-rule change.

42. Public Competition Account ID

A dedicated namespace is recommended.

Example:

C0000001
C0000002

This format is recommended, not currently locked canonical.

Internal PK remains opaque.

43. Starting Balance

Each competition configures:

startingBalance

Example:

$100,000

44. Starting Balance Validation

Must be:

> 0

and decimal-safe.

45. Competition Currency

Recommended launch base:

USD

if aligned with TradingAccount platform base.

If multi-currency competition is later introduced, define explicitly.

46. Leverage

Competition leverage is configurable.

If Admin chooses standard platform leverage:

Forex   1:30
Metals  1:10
Indices 1:10

47. Custom Leverage

Competition may define a different explicit leverage profile if supported.

It must be:

visible in rules
snapshotted
used consistently by Engine

48. Tradable Markets

Competition may allow:

Forex
Metals
Indices
selected symbols

No crypto trading instruments under current platform rules.

49. Symbol Configuration

Admin should be able to select:

All allowed Forex
All allowed Metals
All allowed Indices
Specific Symbols

subject to global symbol availability/provider configuration.

50. Global Symbol Deny

Competition cannot enable a symbol that platform has globally disabled for safety/provider reasons.

51. Market Data

Competition uses the same authoritative normalized market-data pipeline as other TradingAccounts.

Do not create:

fake competition prices
different undisclosed price feed
frontend-computed market prices

for REAL participants.

52. Execution Semantics

Unless competition explicitly configures different supported execution parameters, use normal Trading Engine behavior for:

Bid/Ask
Spread
Slippage
Commission
Swap
Margin
Order Types
Crossing Detection
Feed Outage

53. Competition Risk Is Independent

Competition risk is configurable per competition.

Rule:

COMP-005

Do not silently reuse Challenge:

2% Daily Loss
4% trailing DD
10 open positions
Scalping dilution
News warning/fail
EA restriction
Copy restriction
Hedging restriction
30-day timer

unless competition explicitly configures equivalent rules.

54. Risk Configuration

Possible competition settings:

Daily Drawdown
Maximum Drawdown
Drawdown Type
Maximum Open Positions
Maximum Lot Size
Symbol Restrictions
Trading Session Restrictions
News Rules
Scalping Rules
Hedging Rules
EA/Bot Rules
Copy-Trading Rules

55. Risk Rule Visibility

Every active competition risk rule must be visible to the Trader before registration/start.

No hidden DQ rules.

56. Drawdown Types

Possible supported types:

STATIC
TRAILING_BALANCE
DAILY_REFERENCE
CUSTOM

57. Custom Risk Formula

CUSTOM is allowed only when the formula is:

deterministic
documented
versioned
server-side
testable
visible in Admin configuration
explainable to Trader

58. Risk Snapshot

Each CompetitionEntry/account receives the applicable immutable rule snapshot.

Include:

starting balance
leverage
symbols
risk formula
position limits
lot limits
session restrictions
news policy
EA/Bot policy
copy policy
hedging policy
scalping policy
ranking method
tie-breakers
end policy

59. Rule Changes Before Start

In DRAFT/registration period, Admin may edit according to product policy.

Material changes after Traders register should be:

clearly surfaced
versioned
notified if necessary

60. Configuration Lock After Start

After:

ACTIVE

critical fairness rules are immutable.

Examples:

starting balance
leverage profile
ranking method
risk formula
tradable symbols
major eligibility
prize placements
tie-break hierarchy
competition end policy

61. Emergency Rule Correction

A post-start rule correction that changes fairness is exceptional.

Require:

reason
before
after
impact assessment
audit
Trader communication if material

Do not silently change active rules.

62. Ranking Authority

Leaderboard is server-authoritative.

Rule:

COMP-004

The browser may render/sort already-authorized data but cannot decide official rank.

63. Ranking Methods

Supported/configurable methods may include:

PROFIT_PERCENT
NET_PNL
RISK_ADJUSTED
CUSTOM

64. Ranking Method Snapshot

Competition stores:

rankingMethod
rankingVersion
rankingFormula/config
tieBreakers

65. Profit Percentage

Conceptual:

Profit %
=
(Result Value - Starting Balance)
/
Starting Balance
× 100

66. Live Profit Percentage Basis

Competition must explicitly define whether live score uses:

Equity
or
Settled Balance

Do not guess.

67. Final Profit Percentage Basis

Recommended final basis:

final settled Balance / realized result

after end-of-competition positions are handled.

68. Net P&L

Conceptual:

Net P&L
=
Final Settled Balance
-
Starting Balance

Include applicable:

commission
swap
competition execution costs

according to configured execution model.

69. Risk-Adjusted Ranking

Only valid when exact formula is configured.

Possible factors:

Return
Maximum Drawdown
Consistency
Volatility
Risk Usage

70. No Hidden Risk Score

Do not invent:

secret quality score
AI score
manual score
undefined risk factor

for official rank.

71. Custom Ranking

Custom algorithm must be:

deterministic
documented
server-side
testable
versioned
snapshotted

No frontend-only ranking.

72. Tie-Breakers

Recommended hierarchy:

1. Primary ranking score
2. Lower maximum drawdown
3. Earlier time reaching final qualifying score
4. Earlier valid registration

This hierarchy remains configurable unless promoted to a canonical rule.

73. Exact Tie Equality

If every configured tie-break remains equal:

use a deterministic final tie-break

such as:

entry public ID / immutable registration sequence

Only if documented in competition configuration.

Do not rely on unstable database row order.

74. Live Leaderboard

During ACTIVE competition, leaderboard may show:

Rank
Trader Alias/Display Name
Competition Account ID if allowed
Profit %
Net P&L
Drawdown
Status
Last Update

75. Trader Privacy

Leaderboard must not expose:

email
phone
KYC identity
wallet
IP
device
fraud data

76. Display Identity

Prefer a competition-safe:

public alias
display name
or masked public user identifier

depending privacy policy.

77. Leaderboard Columns

Admin builder should preview enabled columns.

Possible:

Rank
Alias
Profit %
Net P&L
Drawdown
Trade Count
Win Rate
Status
Last Update

Only server-calculated values.

78. Own Rank

Trader should be able to retrieve:

own current rank
own score
own P&L
own drawdown
distance to nearby ranks if allowed

without scanning the full leaderboard.

79. Leaderboard Pagination

Support:

Top N
Cursor Pagination
Own Rank Lookup
Around-Me View

for large competitions.

80. Around-Me View

Recommended:

2–5 participants above
self
2–5 participants below

This is a read optimization.

81. Live Update Frequency

UI does not require every Engine tick.

Recommended:

1–5 second

leaderboard refresh/event throttling.

82. Engine Separation

Engine processes all valid price/risk events.

Leaderboard ranking should not perform full participant sort on every tick.

83. Recommended Ranking Architecture

Engine
→ competition account result events
→ worker/read-model updater
→ ranking projection
→ Redis/cache
→ API/Socket.IO

84. PostgreSQL Truth

Leaderboard cache/read model is rebuildable.

Durable truth remains:

competition account results
ranking rule snapshot
valid correction records
DQ state

85. Ranking Snapshot

Materialized current ranking may store:

competitionId
entryId
rank
score
profitPct
netPnl
drawdown
status
calculatedAt
rankingVersion

86. Rank Rebuild

Rank can be recomputed from authoritative account results.

If cached rank conflicts with rebuilt truth:

rebuild/correct projection

not account history.

87. Top-N Cache

Redis may cache:

Top 10
Top 50
Top 100

for low-latency leaderboard rendering.

Cache is not financial truth.

88. Competition End Policy

Recommended launch behavior:

End reached
→ block new orders
→ cancel pending orders
→ close open positions using authoritative executable prices
→ settle
→ reconcile
→ calculate final score

89. End Lock

At competition end:

new trading = blocked

before finalization.

90. Pending Orders at End

Recommended:

cancel all pending orders

idempotently.

91. Open Positions at End

Recommended:

market-close all open positions

using normal Trading Engine execution semantics.

92. Final Settled Result

Official final ranking should avoid unresolved floating exposure.

After close:

final Balance
final realized result
final applicable costs

are settled.

93. End Feed Outage

If authoritative feed is unavailable at end:

do not invent/fake closing price

Competition enters a safe finalization hold until valid settlement is possible according to Incident/Trading rules.

94. Finalization Flow

ACTIVE
→ ENDED
→ trading frozen
→ positions/pending handled
→ reconciliation
→ DQ validation
→ correction application
→ final ranking calculation
→ FINALIZING
→ SUPER_ADMIN finalize
→ COMPLETED

95. Finalization Requires Reconciliation

Before final ranking:

all entry accounts reconciled
no unresolved duplicate executions
no incomplete close operations
no unresolved ranking projection mismatch

or competition remains FINALIZING.

96. Finalization Idempotency

Repeated finalization must not:

award prize twice
generate duplicate certificate
create duplicate free challenge
create duplicate cash payout
change final rank nondeterministically

97. Final Ranking Freeze

Once COMPLETED:

final rank
final score
winner list
reward mapping

become immutable under ordinary workflow.

98. Disqualification

Competition may define DQ conditions.

Examples:

competition risk breach
prohibited trading behavior
multiple-entry abuse
verified technical manipulation
explicit competition policy breach
verified fraud/identity abuse

99. DQ Rule Must Be Explicit

Every automatic DQ rule must exist in competition configuration/rule snapshot.

No hidden Admin-only DQ policy for ordinary competition behavior.

100. DQ Evidence

Every DQ stores:

reason
rule
evidence
timestamp
source
actor
related account/trade/event

101. Automatic DQ

Automatic DQ is allowed only when:

competition config explicitly defines deterministic automatic consequence

102. Manual DQ

SUPER_ADMIN may apply manual DQ where an authorized review rule exists.

Requires:

reason
evidence
confirmation
audit

103. Fraud Signals

Fraud correlation alone:

FLAG FOR REVIEW

not automatic guilt.

Rule aligns with platform fraud policy.

104. Shared IP

Shared IP alone cannot automatically DQ.

105. Shared Device

Shared device/client ID may flag review.

Not automatic DQ by itself.

106. Duplicate KYC

Duplicate identity may flag review.

Not automatic DQ solely from signal.

107. Multiple Real Entries

If one-entry rule is enabled and duplicate real participation is verified:

competition policy decides DQ/correction

Evidence required.

108. DQ Ranking Behavior

DISQUALIFIED entry:

removed from prize-eligible real ranking

Whether it remains visibly listed as DQ is a leaderboard presentation setting.

109. DQ Does Not Rewrite Trades

Trades remain historical.

DQ changes:

eligibility/status

not historical execution evidence.

110. Test / Demo / Simulation Participants

Allowed participant types:

REAL
TEST
DEMO
SIMULATION

Rule:

COMP-007

111. Test Participant Purpose

May support:

QA
demo
leaderboard testing
Admin preview
load testing

112. Explicit Label

Every non-real participant is clearly labeled internally and wherever visible.

Never infer test state from:

username
email domain
name

113. No Real Prize

TEST
DEMO
SIMULATION
→ NO REAL PRIZE

114. Prize Ranking Exclusion

Non-real participants must not displace real Traders in prize allocation.

115. Public Leaderboard Test Visibility

Preferred production behavior:

exclude test/demo/simulation from real public leaderboard

unless an explicit Admin preview mode is active and clearly marked.

116. No Fabricated Social Proof

Do not use simulation/test participants as if they are real traders.

117. Real Participant Ranking

REAL participants use:

real competition executions
real account results
real configured rules
real server-calculated score

No fabricated score.

118. Score Correction

Manual correction is allowed only for verified:

Technical Error
Calculation Error
Data Error
Execution Error

119. No Manual Marketing Score

Admin cannot increase score because:

participant is VIP
competition needs excitement
marketing wants a different winner

120. Correction Record

Every correction stores:

competitionId
entryId
previous value
corrected value
reason
supporting evidence
SUPER_ADMIN actor
timestamp
correction type

121. Correction Audit

Correction creates:

competition correction record
audit record
ranking recalculation
notification if materially trader-facing

122. Original Score Preservation

Original calculated result remains auditable.

Do not silently overwrite history.

123. Correction Timing

May occur:

ACTIVE
FINALIZING

After COMPLETED:

only through controlled reopening/correction procedure

124. Post-Completion Correction

Highly protected.

Should require:

explicit reason
evidence
impact on winner/prizes
confirmation
audit
re-finalization

125. Prize Types

Admin-configurable:

CASH
FREE_CHALLENGE
CERTIFICATE
BADGE
COMBINATION

Rule:

COMP-003

126. Reward Placement

Configure per placement/range.

Example:

1st
2nd
3rd
Top 10
Top 100
Participation

127. Example Reward Plan

Illustrative only:

1st → Cash + Free Challenge + Certificate
2nd → Cash + Free Challenge
3rd → Cash + Certificate
Top 10 → Certificate

Amounts/products are Admin competition configuration.

128. Cash Prize

Cash prize is a real financial payout.

It must use:

PrizeAward
+
Payout
+
Ledger

not a fake Balance adjustment.

129. Competition Prize Payout Type

Recommended explicit type:

COMPETITION_PRIZE

Do not merge its eligibility rules with Funded payout rules.

130. Prize Payout Assets

If competition cash prize uses platform crypto rail:

BTC
USDT

with configurable network/provider.

131. Prize Payout Destination

Trader provides:

asset
network
wallet
wallet confirmation

according to prize payout flow.

132. Destination Immutability

After competition prize payout submission:

asset/network/wallet immutable

same safety principle as other payout rails.

133. Competition Prize Admin Review

Real cash prize payout requires manual SUPER_ADMIN review and KYC validation.
Do not auto-send real funds merely because final rank exists.

134. Prize KYC Gate (Mandatory for Cash Rewards)

Real cash Competition prize lifecycle:
Competition FINALIZED
→ REAL participant/winner
→ prize entitlement
→ KYC REQUIRED
→ KYC APPROVED
→ COMPETITION_PRIZE payout
→ PayoutProvider
→ PAID

Strict rule: No real cash payout before KYC approval (KYC status must be APPROVED).

TEST / DEMO / SIMULATION participants never receive real cash prizes.
Non-cash rewards (e.g. badges, certificates, free challenges) do not automatically require KYC unless their specific competition rules require it.

135. Prize Eligibility

Before cash award:
- Competition = COMPLETED
- Final Ranking Validated
- Participant = REAL
- Not Disqualified
- KYC = APPROVED

136. Free Challenge Prize

Recommended flow:

PrizeAward
→ zero-cost promotional ChallengeOrder
→ source = COMPETITION
→ Challenge created

No coupon required.

137. Free Challenge Product

Reward configuration explicitly identifies:

Challenge Model
Account Size

Do not create an undefined free account size.

138. Free Challenge Prize Idempotency

One award creates:

one promotional order
one challenge lineage

Retry must not duplicate it.

139. Certificate Prize

Competition Achievement certificate may be awarded to configured placements.

Examples:

Winner
Top 3
Top 10
Participant

140. Certificate Truth

Certificate must reflect real result.

TEST/DEMO/SIMULATION should never receive a real-public achievement artifact masquerading as real.

141. Badge Prize

Badge is a profile/community achievement.

No direct financial value unless product later defines one.

142. Prize Award Record

Recommended fields:

competitionId
entryId
placement
rewardType
configuredValue
status
sourceConfigVersion
createdAt
fulfilledAt

143. Prize Award Idempotency

Unique logical award:

competition
+
entry
+
reward definition

144. Prize Changes After Registration

Prize configuration is a fairness-sensitive field.

Material reduction after registration/opening should not be silent.

After ACTIVE:

locked

except controlled correction.

145. Trader Competition Routes

Recommended:

/competitions
/competitions/:competitionId
/competitions/:competitionId/leaderboard
/competitions/:competitionId/rules

Existing Trader portal navigation remains:

Competitions

146. Competition List Page

Show:

Upcoming
Registration Open
Active
Completed
My Competitions

147. Competition Cards

Each card may show:

Name
Status
Registration State
Start / Countdown
End / Duration
Participant Count
Starting Balance
Top Reward
Ranking Method
Join / View button

148. Competition Filters — Trader

Useful filters:

Status
Joined / Not Joined
Starting Soon
Active
Completed
Reward Type

Keep filters simple.

149. Competition Detail — Overview

Show:

Name
Description
Status
Registration
Countdown
Start
End
Starting Balance
Leverage
Markets/Symbols
Ranking Method
Risk Summary
Participant Count
Rewards

150. Rules Tab

Clearly display:

Trading Rules
Risk Rules
Ranking Formula
Tie-Breakers
DQ Rules
End Policy
Reward Eligibility

151. Join CTA

Before registration:

Join Competition

Server validates eligibility.

Frontend result must not assume success.

152. Join Confirmation

Optional summary before join:

Free Entry
Starting Balance
Competition Dates
Major Risk Rules
Ranking Method
Reward Summary

153. Registration Success

After success:

show Competition Account
show current state
show countdown
show rules

154. Competition Trading Account Link

Once READY/ACTIVE, Trader can open the isolated account through the normal Trading Terminal/account selector if supported.

UI must clearly label:

COMPETITION

155. Competition Account Header

Show:

Competition Name
Competition Account ID
Rank
Balance
Equity
P&L
Risk Status
Time Remaining

where applicable.

156. Leaderboard Page

Recommended layout:

Competition header
Top 3 highlight
Leaderboard table
Own rank sticky card
Filters/search where allowed
Last updated

157. Leaderboard Table

Columns should be server-defined/configured.

Typical:

Rank
Trader
Profit %
Net P&L
Drawdown
Status
Last Updated

158. Top 3 Presentation

Top 3 may receive stronger visual emphasis.

Avoid fake medals/achievements before finalization if rank is still live.

Label:

Live Rank

159. Live vs Final Rank

UI must distinguish:

LIVE
FINAL

160. Own Rank Card

Show:

Rank
Score
Profit %
Net P&L
Drawdown
Trade Count where useful
Distance to next rank if deterministically calculable

161. Ranking Formula Tooltip

Trader should be able to understand:

how score is calculated

No hidden algorithm.

162. Competition History

Trader may see past competitions:

Name
Date
Final Rank
Final Score
Prize
Certificate
DQ state/reason if applicable

163. Admin Competition List

Admin table should expose:

Competition
Status
Registration Window
Start
End
Participants
Start Mode
Ranking
Reward Value
DQ Count
Support Issues
Updated

164. Admin Competition Filters

One-click/advanced filters:

Status
Start Mode
Registration Open
Starting Soon
Active
Finalizing
Completed
Cancelled
Participant Range
Reward Type
Ranking Method
Has DQ
Has Correction
Has Incident
Needs Finalization

165. Admin Quick Views

Recommended:

Registration Open
Starting <24h
Active Now
Ending <24h
Needs Finalization
Has DQ Review
Has Corrections
Cancelled

166. Saved Views

Admin may save:

filters
sort
visible columns
date range
density

167. Competition Admin Detail

Tabs:

Overview
Participants
Leaderboard
Trading
Risk
Disqualifications
Corrections
Rewards
Analytics
Notifications
Audit
Settings

168. Overview KPIs

Show:

Registered
Active
Disqualified
Completed
Current Top Score
Average Return
Median Return
Average Drawdown
Total Reward Value
Time Remaining

Only real/configured data.

169. Participant Table

Columns:

Entry
Trader
Participant Type
Status
Registered At
Account ID
Balance
Equity
Profit %
Rank
Max Drawdown
Trade Count
DQ Flag
Prize Eligibility

170. Participant Filters

REAL / TEST / DEMO / SIMULATION
Status
Rank Range
Profit Range
Drawdown Range
DQ
Fraud Review
Prize Eligible
Country
Registration Date

171. Participant Search

Search by permission-safe:

User public ID
Name
Email
Competition Account ID
Entry ID

SUPER_ADMIN only.

172. Leaderboard Admin View

Admin may view:

live calculated score
raw ranking inputs
tie-break inputs
DQ state
correction state
rank version
last calculated

173. Admin Rank Drill-Down

Selecting participant shows:

ranking formula
inputs
raw account result
risk metrics
tie-break values
corrections
DQ
trade history

174. Risk Admin View

Show per competition:

Rule
Configured Value
Accounts Near Limit
Breaches
DQ Consequence

175. Risk Filters

Rule Type
Breached
Near Threshold
Participant Type
Symbol
Time Range

If proactive "near threshold" is displayed, threshold must be configured/derived, not a hidden product rule.

176. DQ Queue

Dedicated Admin queue:

Pending Review
Auto-DQ
Manual DQ
Appealed/Support Dispute
Corrected
Cleared

Only include states actually supported by domain implementation.

177. DQ Review Card

Show:

Trader
Entry
Rule
Event Time
Evidence
Relevant Trades
Risk State
Fraud Signals if authorized
Support Ticket
Recommended/System State

Admin decides according to configured rules.

178. Correction Queue

Show:

Entry
Correction Type
Current Score
Proposed Corrected Score
Reason
Evidence
Impact on Rank
Impact on Prizes
Status

179. Correction Preview

Before applying, show:

Before Rank
After Rank
Affected Participants
Affected Reward Placements

No hidden changes.

180. Reward Admin View

Show:

Placement
Reward
Winner
Eligibility
KYC/Compliance
Award Status
Payout Status
Challenge Prize Status
Certificate Status

181. Reward Filters

Reward Type
Award Status
Payout Status
Compliance Pending
Fulfilled
Failed
Manual Review

182. Finalization Dashboard

Before Admin finalize:

Participant Count
Settled Accounts
Unsettled Accounts
DQ Pending
Correction Pending
Reconciliation Issues
Top Winners
Reward Preview
Non-Real Excluded Count

Finalize disabled if blocking issues exist.

183. Finalization Confirmation

Require:

explicit confirmation
reason/notes where appropriate
final ranking preview

Audit.

184. Cancellation Admin Flow

Before cancelling, preview:

current state
participants
open positions
pending orders
reward consequences
notification consequences

Reason required.

185. Cancellation Trading Behavior

Recommended:

block new orders
cancel pending
close positions safely
settle
mark entries CANCELLED
notify

unless competition's cancellation policy explicitly differs.

186. Competition Analytics

Admin analytics may include:

Registrations
Active Participants
Participation Funnel
Return Distribution
P&L Distribution
Drawdown Distribution
DQ Rate
Rule Breaches
Top Symbols
Trading Activity
New Users Acquired
Challenge Purchases After Competition
Reward Cost
Affiliate Source
Support Volume

187. Analytics Date Scope

Competition analytics primarily scopes to one competition.

Cross-competition dashboard may support:

7D
30D
90D
MTD
Custom

188. Registration Funnel

Possible funnel:

Viewed
Registration Started
Registered
Account Ready
Activated
Traded
Completed
Prize Eligible

Only track stages actually implemented.

189. Registration Chart

Display registrations over time.

Drill-down:

View Participants

190. Participation Chart

Show:

Registered
Active
Completed
DQ

191. Return Distribution

Use histogram/buckets.

Example:

<-10%
-10% to -5%
-5% to 0%
0% to 5%
5% to 10%
10%+

Buckets may be dynamically chosen.

192. Drawdown Distribution

Show risk usage distribution.

Do not invent a Challenge 4% comparison unless competition uses that rule.

193. Ranking Movement Chart

Optional:

rank over time

for selected participants/top N.

Not required for authoritative finalization.

194. Top Symbols Chart

Show real competition execution volume or trade count by symbol.

195. Trading Activity Chart

Examples:

Trades per hour
Active Traders over time
Executed Volume
Open Position Count

196. DQ Analytics

Show:

DQ count
DQ rate
DQ reason distribution
Auto vs Manual
Time of DQ

197. Conversion Analytics

If tracking exists:

competition participants
→ challenge purchase

must use real attribution.

Do not imply causal impact from correlation without analysis.

198. Reward Cost Analytics

Show:

Cash Awarded
Free Challenge Retail/Base Value
Certificates
Other Reward Cost

Company accounting treatment follows Ledger/Finance rules.

199. Support Volume

Measure support tickets associated with competition.

Categories/issues may include:

Registration
Trading
Ranking
DQ
Prize
Technical

200. Analytics Drill-Down

Every operational chart should offer:

View Participants
View Trades
View DQs
View Rewards

where useful.

201. Data Freshness

Charts/read models show:

Updated ...

if not realtime.

202. No Fake Competition Analytics

Never present TEST/DEMO/SIMULATION as REAL in public business metrics unless explicitly separated.

203. Trader Realtime Events

Potential events:

competition.started
competition.ended
competition.leaderboard.updated
competition.rank.updated
competition.entry.updated
competition.warning
competition.disqualified
competition.finalized
competition.prize_awarded

Exact names follow 25-REALTIME-EVENTS.md.

204. Realtime Recovery

After reconnect:

reload competition snapshot
reload own entry
reload leaderboard page/rank

Socket events are not durable truth.

205. Notifications

Competition notifications may include:

Registration Confirmed
Starting Soon
Started
Ending Soon
Warning
Disqualification
Ended
Final Result
Prize Awarded
Certificate Ready

206. Notification Truth

Do not send:

"You won"

while competition is only ACTIVE or FINALIZING.

Official winner notification only after finalization.

207. Starting Soon

Timing is configurable/not canonically locked.

Do not hardcode:

24h
1h
10m

without notification configuration.

208. Rank Notifications

Avoid notifying on every rank change.

Optional milestone examples:

Entered Top 10
Entered Prize Zone

only if product chooses to enable.

209. DQ Notification

Trader receives:

status
customer-safe reason
competition
time
support/deep link if dispute flow exists

Do not expose fraud intelligence.

210. Prize Notification

After official award:

placement
reward type
next action

Cash prize should direct to payout/compliance process.

211. Support Competition Context

Support may read:

Competition
Status
Registration
Entry
Competition Account
Rank
Score
Performance
Risk
DQ State
Prize State
Finalization State

212. Support Cannot Correct Rank

Support cannot:

edit leaderboard
remove DQ
award prize
create test participant
finalize competition

Escalate to SUPER_ADMIN.

213. Competition Dispute Support

Support should see:

ranking formula
relevant trades
risk events
DQ reason
correction history
finalization state
known incident

214. Admin RBAC

SUPER_ADMIN may:

create
configure
open registration
start
end
cancel
finalize
correct
DQ/review
manage prizes
create test participants

according to 08-RBAC-PERMISSIONS.md.

215. Trader RBAC

TRADER may:

list
read
join if eligible
read leaderboard
read own entry/account
trade own active competition account

216. Test Participant Creation

Only SUPER_ADMIN/system test workflows.

Normal Trader cannot choose:

participantType = TEST

217. Browser Cannot Submit Score

Forbidden:

POST score=123
POST rank=1
POST pnl=...

Official score is derived server-side.

218. Browser Cannot Award Prize

Prize is server/Admin workflow.

219. Competition API — List

Recommended:

GET /competitions

Filters:

status
joined
cursor
limit

220. Competition API — Detail

GET /competitions/:competitionId

Returns public/trader-safe configuration.

221. Competition API — Register

POST /competitions/:competitionId/register

Requires:

TRADER
Idempotency-Key recommended
eligibility
capacity
not already registered

222. Competition API — My Entry

GET /competitions/:competitionId/my-entry

223. Competition API — Leaderboard

GET /competitions/:competitionId/leaderboard

Supports cursor/top/around-me according to contract.

224. Competition API — Rules

GET /competitions/:competitionId/rules

Returns the applicable visible competition rule set.

225. Admin API — Competitions

Recommended:

GET    /admin/competitions
POST   /admin/competitions
GET    /admin/competitions/:id
PATCH  /admin/competitions/:id

Draft/config changes only where state permits.

226. Admin API — Lifecycle Actions

Named actions:

POST /admin/competitions/:id/open-registration
POST /admin/competitions/:id/start
POST /admin/competitions/:id/end
POST /admin/competitions/:id/cancel
POST /admin/competitions/:id/finalize

No generic status endpoint.

227. Admin API — Participants

GET /admin/competitions/:id/participants
GET /admin/competitions/:id/participants/:entryId

228. Admin API — DQ

POST /admin/competitions/:id/participants/:entryId/disqualify

Reason/evidence required.

229. Admin API — Correction

POST /admin/competitions/:id/participants/:entryId/corrections

Explicit correction payload + reason.

230. Admin API — Rewards

GET  /admin/competitions/:id/rewards
POST /admin/competitions/:id/rewards/finalize

Exact contract follows API doc.

231. Admin API — Test Participant

If enabled:

POST /admin/competitions/:id/test-participants

Requires explicit:

TEST
DEMO
SIMULATION

type.

232. Competition Database Entities

Core:

competitions
competition_entries
competition_rank_snapshots/read model
competition_corrections
competition_disqualifications
competition_rewards
competition_prize_awards

Exact schema belongs in Database Design.

233. Competition Record

Should preserve:

configuration snapshot/version
schedule
ranking policy
eligibility policy
risk policy
leaderboard policy
reward policy

234. Competition Entry

Each entry links:

competition
user if REAL
participant type
TradingAccount
status
registeredAt
finalRank
finalScore

235. Real Entry Uniqueness

Where one entry per Trader is enabled:

unique competition + user for REAL participants

Database-enforced.

236. Rank Projection

Current rank read model is:

rebuildable

Do not use it as execution/ledger authority.

237. DQ Record

Append-oriented:

entry
rule
reason
evidence
actor
time

238. Correction Record

Append-oriented.

Never delete original score evidence.

239. Prize Award Record

Financial/non-financial reward fulfillment is tracked separately from rank.

240. Transactional Outbox

Use outbox for:

registration confirmed
competition started
competition ended
DQ
finalization
prize awarded
certificate generation
leaderboard material events

241. Start Transaction

Conceptually:

BEGIN
→ lock competition
→ verify state/start condition
→ transition ACTIVE
→ activate/create entry accounts idempotently
→ outbox
→ COMMIT

Large account activation may be chunked through durable jobs.

242. Registration Transaction

BEGIN
→ lock/validate competition registration state
→ validate user eligibility
→ enforce one-entry rule
→ enforce capacity
→ create entry
→ create/reserve account
→ outbox
→ COMMIT

243. Final Slot

Use database uniqueness/locking.

Do not rely on UI participant count.

244. End Claim

Only one logical competition-end operation.

245. End Operations

Per entry:

lock trading
cancel pending
close positions
settle
mark ended

must be idempotent.

246. Finalization Transaction

After all entries settled/reconciled:

lock competition
verify no blocking issues
calculate/freeze final ranking
create prize-award records
mark COMPLETED
outbox

Prize fulfillment may occur asynchronously.

247. Prize Fulfillment

Cash/free-challenge/certificate jobs must be:

idempotent
retriable
auditable

248. Concurrency — Registration

Test:

same Trader double-click
same Trader parallel tabs
final capacity slot
participant threshold

249. Concurrency — Start

Two schedulers/Admin/system signals must yield:

one ACTIVE transition

250. Concurrency — End

Two end jobs must not double-close positions.

251. Concurrency — Finalize

Two Admin clicks/jobs must not duplicate:

winner records
payouts
free challenges
certificates

252. Concurrency — Correction

Correction while finalization runs must be serialized.

Finalization must not freeze rank using half-applied correction.

253. Feed Outage

Competition uses normal feed safety.

During stale/disconnected market data:

no fake execution
no stale-price new order
preserve positions

254. Feed Recovery

On fresh data:

re-mark
process valid triggers
update score/risk

according to competition rule snapshot.

255. Platform Trading Disabled

Competition account obeys platform-level:

TRADING_DISABLED

even if Competition = ACTIVE.

256. Emergency Close All

Platform emergency close-all includes competition accounts if the emergency operation scope is platform-wide.

Result remains auditable.

257. Engine Restart

On startup:

hydrate ACTIVE competition accounts
load rule snapshots
load positions/pending
reconcile
resume

258. Ranking Restart

Ranking projection can rebuild from durable competition results.

259. Finalization Restart

If process crashes during FINALIZING:

resume from durable operation state

Do not reset competition to ACTIVE.

260. Cancellation Restart

Cancellation operations must resume idempotently.

261. Observability

Metrics:

competition_registrations_total
competition_active_entries
competition_dq_total
competition_rank_update_latency
competition_leaderboard_lag
competition_finalization_duration
competition_finalization_failures
competition_prize_awards_total
competition_prize_failures

262. Metric Labels

Safe labels:

competition status
ranking method
participant type
reward type
DQ reason category

Avoid high-cardinality user IDs.

263. Logs

Structured logs include:

competitionId
entryId
accountId
operation
state
correlationId

No unnecessary PII.

264. Alerts

Alert on:

start job failure
end job failure
leaderboard lag
finalization stuck
unsettled accounts
rank rebuild mismatch
prize fulfillment failure
unexpected REAL/TEST mixing

265. Reconciliation

Competition reconciliation compares:

entry
TradingAccount
orders
executions
positions
settled Balance
risk state
DQ state
rank projection
final score
prize award

266. Ranking Reconciliation

For sample/all entries:

recalculate score from authoritative result
compare read model

Mismatch:

rebuild projection

267. Prize Reconciliation

Compare:

final winner list
reward config
prize-award records
payout/free-challenge/certificate outcomes

268. Test/Real Reconciliation

Must detect:

non-REAL participant accidentally prize eligible

as high-severity integrity issue.

269. Security

Competition endpoints enforce:

authentication
ownership
RBAC
state
CSRF
rate limits
idempotency where needed

270. Score Security

No client-provided official score/rank.

271. Reward Security

No Trader-provided:

prize amount
reward type
winner placement

authority.

272. Admin Security

Sensitive competition actions require:

confirmation
reason where applicable
audit

Critical financial payout uses payout re-auth requirements.

273. Support Security

Support context returns purpose-built safe DTO.

Do not reuse unrestricted Admin competition DTO.

274. PII

Public leaderboard exposes only approved public identity.

275. Fraud Intelligence

Only SUPER_ADMIN sees:

cross-user device/IP/wallet/KYC graph

Support does not.

276. Test Participant Security

Normal production user cannot create test/demo participants through request tampering.

Server assigns participant type.

277. Anti-Abuse

Registration endpoints require rate limiting.

Capacity protection remains database-backed.

278. Fairness Principle

All REAL participants in the same competition version must be evaluated under the same intended rules unless the competition explicitly supports segmented classes.

279. No Hidden Segmentation

Do not secretly apply better:

spread
slippage
leverage
risk
score

to selected REAL participants.

280. Competition Classes

Multiple classes/divisions are not a launch requirement.

If introduced:

explicit class
separate rules/ranking
visible to participant

281. Withdrawal

If participant withdrawal is supported:

WITHDRAWN

must have explicit behavior for:

open positions
ranking
reward eligibility

Do not infer automatically.

282. Appeal

A dedicated formal DQ appeal workflow is not currently locked.

Trader may use Support.

Admin correction/review remains authoritative.

283. Competition Support Ticket Link

Ticket may link:

competitionId
entryId
TradingAccountId
relevant Trade
DQ record
Prize record

284. Public Transparency

Competition public statistics must exclude test/demo/simulation unless explicitly separated.

No fake participant count.

285. Participant Count

Public participant count should count:

REAL valid registrations

unless UI explicitly labels separate test count in Admin preview.

286. Live Rank Stability

Avoid visually reordering the entire table on every tick.

Use throttled updates.

287. Tie Handling UX

If scores tie:

rank follows configured tie-breakers

Do not show both as rank 1 unless ranking policy explicitly uses shared ranks.

288. Shared Rank Policy

Not currently locked.

If desired, define:

DENSE
COMPETITION
ORDINAL

ranking style explicitly.

Default should remain deterministic ordinal ranking if not otherwise specified.

289. Timezone

Trader UI may display local timezone.

Competition start/end authority remains server UTC timestamp.

290. Countdown

Countdown is display-only.

When it reaches zero:

frontend waits for authoritative competition state

291. Competition Trading UI

Use normal terminal components but label:

Competition

and show competition-specific:

Rank
Time Remaining
Competition Risk

292. Do Not Show Funded Payout CTA

Competition account does not expose normal Funded payout actions.

Prize is a separate workflow.

293. Do Not Show Challenge Progress

Competition account does not show Challenge:

Profit Target
Consistency
Scalping dilution
Phase Progress

unless competition intentionally configures analogous rules, and then label them Competition rules—not Challenge progress.

294. Competition Analytics for Trader

Optional participant analytics:

P&L
Equity Curve
Symbol Performance
Trade History
Drawdown
Rank Trend

Only own data.

295. Rank Trend

Rank history may be stored as sampled read model.

Not required for final correctness.

296. Performance

Large competitions require:

pagination
Top-N cache
own-rank direct lookup
throttled realtime
async ranking projection

297. No Full Sort Per Tick

Forbidden hot-path design:

for every tick
→ calculate every participant
→ sort full leaderboard

298. Initial Scale

Competition implementation should be tested within overall platform target:

~1,000 concurrent/logged-in users
10k–25k open trades platform-wide

plus realistic competition concentration.

299. Hot Competition Scenario

Load test:

large percentage of users
in one competition
trading same popular symbols

300. Leaderboard Lag Target

Exact SLA is not locked.

System should expose measurable:

calculatedAt
last update
projection lag

301. Accessibility

Competition UI follows Design System and WCAG target.

Leaderboard must support:

keyboard
screen readers
non-color status
responsive horizontal handling

302. Mobile Leaderboard

Prefer:

Rank
Trader
Primary Score

as sticky/primary columns.

Secondary metrics in expandable row/details.

303. Status Colors

Use text/icons + semantic styling.

Do not rely solely on color for:

DQ
ACTIVE
FINAL
PRIZE ELIGIBLE

304. Test Label Accessibility

TEST, DEMO, SIMULATION labels must be explicit text.

305. Testing — Registration

Mandatory:

free entry
valid registration
duplicate registration
parallel duplicate
capacity
final slot race
threshold start
ineligible user
country deny
suspended user

306. Testing — Account Isolation

Verify competition trades do not change:

Challenge state
Funded state
Payout eligibility
Scaling
Affiliate commission

307. Testing — Rule Snapshot

entry before config change
entry after allowed pre-start version change
ACTIVE config lock
restart preserves rule version

308. Testing — Ranking

Profit %
Net P&L
Risk-adjusted configured formula
Custom deterministic formula
tie-breaks
equal scores
negative score
zero score
large score
decimal boundaries

309. Testing — Live Leaderboard

rank updates
Top N
pagination
around-me
own rank
cache miss
rebuild
realtime reconnect
lag indicator

310. Testing — Competition End

exact end time
open positions
pending orders
no positions
feed available
feed unavailable
duplicate end job
restart during closing

311. Testing — DQ

automatic configured DQ
manual Admin DQ
fraud signal only = review
shared IP not automatic
duplicate DQ request
DQ removes prize eligibility
history preserved

312. Testing — Test Participants

REAL
TEST
DEMO
SIMULATION
public count excludes non-real
real leaderboard excludes non-real
prize allocation excludes non-real
Admin preview can show labels

313. Testing — Correction

technical correction
calculation correction
invalid manual score change rejected
before/after stored
ranking recalculated
prize impact shown
post-completion correction controlled

314. Testing — Finalization

all settled
one unsettled blocks
DQ pending blocks if policy says
correction pending blocks
duplicate finalize
restart during finalize
final rank frozen

315. Testing — Rewards

cash
free challenge
certificate
badge
combination
duplicate award
REAL participant
TEST participant rejection
compliance pending
provider payout retry

316. Testing — RBAC

Trader create competition denied
Trader submit score denied
Support correct rank denied
Support award prize denied
SUPER_ADMIN allowed
test participant endpoint Admin only

317. Testing — Security

cross-user entry access
CSRF
rate limit
mass assignment participantType
rank tampering
reward tampering
untrusted HTML

318. Testing — Reconciliation

Corrupt rank projection and verify:

detect
rebuild
final score unchanged

319. Testing — Load

many simultaneous registrations
threshold crossing
1k active users
hot symbol
leaderboard updates
end-of-competition close burst
finalization

320. Acceptance Criteria — Product

Complete when:

entry is free;

Competition account is isolated;

Challenge/Funded balances are unaffected;

Admin configures competition;

fixed and threshold start are supported;

server-authoritative ranking exists;

real rewards are supported;

non-real participants are clearly separated.

321. Acceptance Criteria — Registration

Complete when:

registration eligibility is server-side;

duplicate registration is prevented;

final capacity slot is concurrency-safe;

global country/suspension restrictions win;

registration is idempotent.

322. Acceptance Criteria — Trading

Complete when:

each participant receives isolated TradingAccount;

execution uses authoritative feed;

competition leverage/symbol config applies;

feed outage is safe;

no DB query per tick is introduced for competition logic.

323. Acceptance Criteria — Risk

Complete when:

risk rules are explicit per competition;

Challenge rules are not inherited silently;

rules are snapshotted;

deterministic automatic DQ is configuration-backed;

fraud correlation alone does not auto-DQ.

324. Acceptance Criteria — Ranking

Complete when:

rank is calculated server-side;

ranking method/version is explicit;

tie-breakers deterministic;

public leaderboard contains only safe fields;

cache/read model is rebuildable;

browser cannot submit score.

325. Acceptance Criteria — Test Participants

Complete when:

participant type is explicit;

REAL is distinguishable from TEST/DEMO/SIMULATION;

non-real cannot receive real prize;

non-real cannot displace real prize winner;

public real metrics do not present non-real as real.

326. Acceptance Criteria — Finalization

Complete when:

trading freezes;

pending orders handled;

positions settled;

reconciliation completes;

DQ/corrections applied;

final ranking frozen;

Admin finalizes;

retries do not duplicate finalization.

327. Acceptance Criteria — Rewards

Complete when:

per-placement reward config works;

cash prize has financial records;

free challenge is zero-cost competition reward flow;

certificates reflect real results;

fulfillment is idempotent;

competition prize payout does not reuse Funded eligibility logic.

328. Acceptance Criteria — Admin UX

Complete when Admin can:

create/clone Draft;

configure schedule/eligibility/trading/risk/ranking/rewards;

preview rules;

filter competitions quickly;

inspect participants;

inspect ranking inputs;

review DQ/corrections;

see analytics/charts;

finalize safely;

inspect audit.

329. Acceptance Criteria — Trader UX

Complete when Trader can:

browse competitions;

filter by status/joined;

read rules/rewards;

join free competition;

open Competition TradingAccount;

view live leaderboard;

view own rank/P&L/risk;

view final history/prize.

330. Acceptance Criteria — Support

Complete when Support can:

find participant/competition;

inspect permission-safe entry/rank/risk/DQ/prize context;

inspect relevant trade evidence;

open related support ticket;

escalate;

not modify ranking/DQ/rewards.

331. Acceptance Criteria — Security

Complete when:

browser cannot set score/rank;

browser cannot create prizes;

participant type cannot be mass-assigned;

cross-user access denied;

Admin actions audited;

sensitive public identity minimized;

non-real prize exclusion database/domain enforced.

332. Explicit Non-Goals

Do not introduce without Product approval:

paid competition entry
crypto trading instruments
participant-submitted score
client-authoritative rank
automatic real prizes to test/demo accounts
hidden ranking score
silent post-start rule changes
competition affecting Challenge/Funded balance
competition using Funded payout eligibility rules
multiple REAL entries by default
public display of Trader email/phone

333. Explicit Configurable / Not Yet Canonical Items

The following remain competition configuration/recommendations unless promoted:

starting balance
competition leverage
specific symbols
risk formula
ranking method
live score uses Balance vs Equity
tie-break hierarchy
maximum participant count
participant threshold
DQ rules
leaderboard columns
leaderboard refresh interval
competition public account ID format
reward placements/amounts
KYC requirement for competition
starting-soon notification timing

334. Explicit Unresolved Edge Cases

Do not guess if implementation needs a rule for:

shared-rank ranking style
exact end-time trade-vs-close precedence
finalization during prolonged market closure/feed outage
prize handling after post-completion correction already paid
competition-specific formal appeal lifecycle
multi-division/class competitions
multi-entry real competitions

Resolve requirements first.

335. Final Competition Rule

A REAL competition result must come from:

real eligible participant
+
isolated Competition TradingAccount
+
authoritative market data
+
configured competition rules
+
server-calculated score
+
valid DQ/correction state
+
settled final account
+
Admin finalization

Never:

fake participant
+
frontend score
+
manual arbitrary rank

The competition system may be promotional and highly engaging, but its results must remain:

fair
deterministic
auditable
isolated
server-authoritative
rebuildable

Non-real participants must always remain explicitly non-real, and Competition activity must never silently change Challenge or Funded financial/risk state.