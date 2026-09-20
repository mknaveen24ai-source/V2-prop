16 — Frontend UX

> [!IMPORTANT]
> ## CANONICAL PRODUCT RESET — FRONTEND UX UPDATE
> **Status: FRONTEND UX BASELINE WITH CANONICAL PRODUCT RESET ADDITIONS**
> The trader frontend specifications are updated to reflect the Pipzora Labs canonical product reset:
> - **24-Model Challenge Catalogue:** Replaces legacy 3-card selector; models are grouped into 1-Step, 2-Step, and 3-Step; customer selects Model, Account Size ($5K or $10K), and Quantity. All models are Trailing Drawdown (zero static evaluation options).
> - **Build Your Bundle UX:** Multi-item cart and checkout interface allowing combinations of up to 10 accounts with atomic reservations and a 10-minute timer.
> - **Strict Scarcity Badges:** Real inventory badging ("Accounts Available", "Only X Left", "Limited Availability", "Sold Out", "Coming Soon", "Drop Ended") driven purely by actual backend allocation.
> - **Universal Funded Dashboard:** Displays the 2% static breach floor ($4,900 for 5K, $9,800 for 10K) and weekly payout tier progression (70% &rarr; 80% &rarr; 90% &rarr; 100%).
>
> **Authoritative Canonical Authority:**
> - **[44-PIPZORA-LABS-PRODUCT-CONTRACT.md](file:///home/prime24/prop firm/docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md):** Defines the 24 models and universal funded standard.
> - **[46-INVENTORY-AVAILABILITY-CONTRACT.md](file:///home/prime24/prop firm/docs/46-INVENTORY-AVAILABILITY-CONTRACT.md):** Defines real inventory badging rules.
> - **[47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md](file:///home/prime24/prop firm/docs/47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md):** Defines the Build Your Bundle interface.
> - **[49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md](file:///home/prime24/prop firm/docs/49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md):** Documents web application migration requirements.

Application: apps/web
Primary surface: Public site + Trader Portal
Design direction: PropFirm V2 Swiss / Minimal operational-fintech system
Primary trader goal: Make account status, risk, trading, performance, payouts and progression immediately understandable without moving authoritative business logic into the browser.

1. Frontend UX Principles

The frontend must optimize for:

Clarity
Speed
Account awareness
Risk awareness
Trading confidence
Easy filtering
Easy comparison
Safe actions
Responsive behavior
Accessible data

The trader should always be able to answer:

Which account am I viewing?
What is my current balance/equity?
How close am I to a risk limit?
What do I need to do next?
Can I trade right now?
What happened recently?
Why was an action rejected?
Am I eligible for payout/progression?

without opening multiple unrelated pages.

2. Browser Authority Rule

The browser is presentation-only for authoritative business decisions.

The frontend may calculate/display estimates for:

margin
potential P&L
risk/reward
lot impact
chart annotations
visual progress

but the server/Engine remains authoritative for:

fills
balance
equity
risk breach
position count
challenge pass eligibility
consistency
scalping eligibility
payout eligibility
scaling eligibility
payment state
KYC state

Never duplicate the authoritative Risk Engine in React.

3. Trader Routes

Canonical routes:

/
 /register
 /verify-email
 /login
 /forgot-password
 /reset-password

/dashboard
/terminal
/accounts
/challenge-progress
/analytics
/trades
/competitions
/kyc
/payouts
/certificates
/support
/settings

No standalone Trading Journal page.

No standalone Notifications page.

Notifications remain in the top-right bell.

4. Application Shell

Authenticated trader shell contains:

Primary navigation
Account selector
Account metrics
Feed state
Notification bell
Profile menu
Page content

Desktop navigation should remain visible at normal laptop/desktop widths.

Mobile navigation follows the dedicated mobile model later in this document.

5. Global Trader Header

Desktop global header includes:

Account selector
Balance
Equity
Floating P&L
Daily Loss
Max Loss
Profit Target / Funded Target where applicable
Feed Health
Notification Bell
Profile

The header should remain compact.

Do not turn each metric into a large card.

6. Header Context Awareness

Header metrics change based on account type.

Challenge Account

Show:

Balance
Equity
P&L
Daily Loss
Max DD
Target
Phase
Time Remaining

Non-Scaling Funded

Show:

Balance
Equity
P&L
Static DD
Payoutable Profit
Payout Status

Scaling Funded

Show:

Balance
Equity
P&L
Static DD
Scaling Target
Cycle
Scaling Level
Lock/Review State

Competition

Show:

Balance
Equity
P&L
Rank
Competition Risk
Time Remaining

Do not show irrelevant metrics.

7. Account Selector

Account selector must be available throughout authenticated trader pages.

Display:

Public Account ID
Account Type
Model / Phase
Size
Status

Example:

2S1P000421
2-Step · Phase 1 · $100K · ACTIVE

8. Account Selector Search

When trader has many accounts, support:

Search by public account ID
Filter by account type
Filter by status
Filter by model

Suggested groups:

Active
Funded
Challenges
Competitions
Failed / Completed

The most recently active account may be remembered as a preference.

9. Account Switching

Switching account:

updates page account context
updates header metrics
updates account-scoped charts
updates terminal orders/positions
updates challenge/risk context

Do not mix data from two accounts accidentally.

If the current route does not apply to the selected account, show the closest valid experience.

10. Account Identity

Every account-specific page should prominently show:

Public account ID
Purpose
Model/phase or funded mode
Size
Status

Do not rely on a hidden selector alone for context.

11. Landing Page Order

Canonical public landing order:

Navbar
Hero
Live Transparency
Challenge Plans
How It Works
Platform Preview
Why Choose Us
Trading Conditions
Rules
Payouts
Security / Trust
Real Testimonials
FAQ
CTA
Footer

Never fabricate testimonials, payouts, trader counts or performance statistics.

12. Landing Navbar

Desktop:

Logo
Challenge Plans
How It Works
Rules
Payouts
FAQ
Login
Start Challenge

Exact labels may be refined, but page sections remain aligned with product requirements.

Mobile uses a compact menu.

13. Landing Hero

Hero should communicate quickly:

What the platform is
How challenge progression works
Primary CTA
Secondary CTA
Actual product preview / meaningful visual

Avoid generic copy such as:

Unleash your potential
Next-gen trading
Elevate your journey

Use direct product language.

14. Landing Transparency

REAL DATA ONLY.
Never publish fake payouts, fake users, fake trader count, fake recent activity, fake testimonials, or fake reserve numbers. Test/demo records are strictly excluded.

Display metrics:
- Total Payouts
- Payouts This Month
- Funded Traders
- Challenges Purchased
- Pass Rate
- Funded Rate
- Average Payout Processing Time
- Recent Activity Feed

Reserve coverage: Formula TBD. Public numeric reserve coverage remains disabled until Finance/Legal approval.

Each metric should show freshness where appropriate.

15. Landing Challenge Plans

Challenge plan selection should make comparison easy.

Controls:

Model selector
Account-size selector
Price
Target
Daily Loss
Max DD
Duration
Phases

Avoid forcing users to open modal after modal to compare plans.

16. Plan Comparison

Recommended optional comparison table:

1-Step
2-Step
3-Step

Rows:

Phases
Targets
Daily Loss
Max DD
Duration per phase
Price
Trading restrictions summary

Business values come from authoritative product configuration.

17. Authentication UX

Registration flow:

/register
→ /verify-email
→ /login
→ /dashboard

Registration fields are defined by Product Requirements.

KYC is not part of registration.

18. Login UX

Login should show:

Email
Password
Forgot Password
Login

Security errors remain generic where required.

Do not expose:

user exists
2FA enabled
account suspended reason

through unauthenticated error messages beyond approved behavior.

19. Email Verification UX

Show:

email address partially masked if appropriate
resend verification
cooldown
success state
expired-link recovery

Do not trap the user in a dead end.

20. Dashboard Purpose

Dashboard answers:

How is this account doing right now?
What is my progress?
What is my current risk?
What happened today?
What is my next important action?

It is not a duplicate of the full Analytics page.

21. Dashboard Information Priority

Priority order:

1. Account identity / status
2. Balance / Equity / Floating P&L
3. Challenge or Funded Progress
4. Risk Limits
5. Today Metrics
6. Time Remaining / Lock State
7. Equity Mini Chart
8. Analytics Snapshot
9. Recent Trades
10. Payout / Review Status

22. Dashboard Layout

Desktop recommendation:

12-column grid

Top:
Account identity + status

Next:
Balance / Equity / P&L metrics

Main:
Large progress / equity area

Side:
Risk limits + next action

Bottom:
Today stats
Recent trades
Analytics snapshot
Payout/review state

Use asymmetric Swiss layout rather than a generic 4-card grid everywhere.

23. Dashboard Quick Metrics

Possible account-scoped metrics:

Balance
Equity
Floating P&L
Realized P&L Today
Trades Today
Win Rate Today
Daily Loss Used
Max DD Used
Profit Target Progress

Only show metrics that are meaningful for the selected account.

24. Dashboard Next Action

A clear Next Action block is recommended.

Examples:

Continue trading — target not reached

Target reached — consistency must be <=20%

Target reached — scalping contribution must be <=20%

Phase pending admin review

KYC required before funded activation

Scaling payout in review

Payout available

This should be derived from server state.

25. Dashboard Risk Summary

Use precise visual bars.

Example:

DAILY LOSS
Used: 45%
Current Equity: $99,100
Floor: $98,000
Remaining Buffer: $1,100

and:

MAX DRAWDOWN
Used: 61%
Current Equity: ...
Floor: ...
Remaining Buffer: ...

Do not use decorative speedometers.

26. Dashboard Progress

Challenge progress:

Target required
Current net profit
Progress %
Consistency
Scalping contribution
Phase deadline
Review state

Funded scaling:

Current baseline
Current equity
+2% target
Cycle 0/2, 1/2 or 2/2
Scaling level
Lock/review status

27. Dashboard Equity Mini Chart

Show:

Balance
Equity

Optional date presets:

Today
7D
30D
Phase
All

This chart is summarized.

Full analytical controls remain on Analytics.

28. Dashboard Recent Trades

Show recent 5–10 trades.

Columns:

Symbol
Side
Volume
Result
P&L
Time

Click opens Trade Quick View or the full Trades page with that trade selected.

29. Dashboard Analytics Snapshot

Suggested:

Win Rate
Average Win
Average Loss
Best Symbol
Worst Symbol
Average Duration
Long vs Short

Use only data available for the selected account.

30. Dashboard Customization

Allow limited trader preference:

collapse/expand secondary blocks
choose compact/comfortable density
remember selected account
remember chart range

Do not allow hiding critical risk/status information.

31. Dashboard Data Freshness

Realtime metrics:

Balance
Equity
Floating P&L
Risk

should indicate connection state.

Historical analytics may show:

Updated just now
Updated 2m ago
Data through 14:30

Do not show stale values as live.

32. Trading Terminal Purpose

Terminal is the primary trading surface.

It must optimize for:

speed
clarity
price visibility
account risk awareness
low navigation cost
immediate command feedback

33. Terminal Desktop Layout

Recommended:

Left:
Watchlist

Center:
Chart

Right:
Order Ticket

Bottom:
Positions
Pending Orders
History
Account Events

Must remain usable at laptop widths.

34. Terminal Wide Layout

On wide screens:

Watchlist
Chart
Order Ticket
Optional account/risk mini panel
Bottom execution workspace

Do not fill extra width with decorative content.

35. Terminal Laptop Layout

At narrower laptop widths:

Watchlist collapsible
Chart remains primary
Order ticket narrower
Bottom tables remain tabbed

Core actions stay visible.

36. Terminal Mobile Layout

Priority:

Symbol / price
Chart
Buy/Sell
Order form
Positions
Pending
History

Secondary watchlist may become a sheet/drawer.

No horizontal page overflow.

37. Watchlist

Show:

Symbol
Bid
Ask
Change
Optional spread

Interactions:

search symbols
filter asset class
favorite symbols
reorder favorites
select symbol

Tradable symbol list remains server-controlled.

38. Watchlist Search

Search should be instant over currently authorized symbol metadata.

Examples:

EUR
XAU
NAS

Groups:

Favorites
Forex
Metals
Indices

39. Watchlist Price State

If quote stale:

mark stale
stop animation
show stale timestamp if useful

Do not continue fake tick movement.

40. Chart

Use TradingView Lightweight Charts.

Minimum:

Candlestick/line as supported
Timeframe selector
Crosshair
Current bid/ask
Position markers
Entry markers
SL/TP lines
Pending-order levels

Do not let chart drawing become authoritative trading state.

41. Chart Timeframes

Supported timeframes depend on available market data.

UI should not show unsupported periods.

Remember selected timeframe per device/user if desired.

42. Chart Data Loading

Historical candles:

initial bounded window
lazy load older data

Do not request huge history by default.

43. Chart Realtime

Realtime chart updates use throttled browser rendering.

The Engine still processes every valid provider tick.

Frontend target remains approximately:

4–10 visual quote updates/sec

where appropriate.

44. Order Ticket

Fields:

Market / Limit / Stop
Buy / Sell
Symbol
Lot / Volume
Entry price when applicable
SL optional
TP optional
Estimated margin
Estimated potential loss/profit

45. Order-Type Switching

Changing order type should:

show relevant fields
hide irrelevant fields
preserve safe shared inputs where reasonable

Do not silently submit stale hidden values.

46. Buy / Sell Controls

Buy and Sell must be immediately distinguishable.

Use semantic color sparingly.

Price shown near each control:

BUY — Ask
SELL — Bid

This reinforces bid/ask semantics.

47. Volume Input

Support:

direct numeric entry
step controls if useful
min/max/step feedback

Server remains authoritative for volume validation.

48. SL / TP Input

Allow:

price input
optional distance/pips helper
potential P&L helper

These helpers are estimates only.

No SL/TP requirement should be implied when the business rule says optional.

49. Estimated Trade Summary

Before submit, display compact summary:

Order Type
Side
Volume
Estimated Margin
Estimated Entry
SL/TP
Potential Loss
Potential Profit

Server result may differ because of spread/slippage/provider price.

50. Order Submit Feedback

State:

Ready
→ Submitting
→ Accepted / Filled / Pending

or deterministic rejection.

Never allow repeated clicks to appear as separate intended orders when submission is already in progress.

51. Trading Rejection UX

Map domain codes to clear messages.

Examples:

INSUFFICIENT_MARGIN
"Available margin is insufficient for this order."

OPEN_POSITION_LIMIT_REACHED
"You already have 10 open positions on this challenge account."

FEED_UNAVAILABLE
"Trading is temporarily unavailable because live market pricing is unavailable."

ACCOUNT_LOCKED
"This account is currently locked from new trading."

NEWS_RESTRICTED
"This action is restricted during the current high-impact news window."

Keep server error code available in technical support context if useful.

52. Feed Status

Canonical states:

LIVE
STALE
DISCONNECTED
RECOVERING

When not LIVE:

show visible state
disable affected trading controls
explain why
show reconnect state

No fake price animation.

53. Positions Table

Columns:

Symbol
Side
Volume
Entry
Current Mark
SL
TP
Floating P&L
Open Time
Duration
Actions

Optional columns:

Margin
Swap
Commission estimate

where source data supports it.

54. Position Filters

When many positions exist:

Symbol
Side
Profitable / Losing
Has SL
Has TP

Challenge accounts are limited to 10 open positions, but funded/competition or future models may differ.

55. Position Row Actions

Actions:

Modify SL/TP
Partial Close
Close

High-frequency actions should not be hidden behind excessive navigation.

56. Position Quick View

Click row to inspect:

Position ID
Account
Symbol
Side
Volume
Entry
Current
P&L
SL
TP
Opened At
Execution history

Quick View must not block realtime table updates.

57. Partial Close UX

Flow:

Select position
→ Enter close volume
→ Preview remaining volume
→ Confirm
→ Submit

Server validates minimum/step/remaining volume.

58. Close Position UX

Normal single close may use lightweight confirmation depending product preference.

Display:

Symbol
Side
Volume
Current mark
Current P&L

59. Close All Positions

High-risk trader action.

Require explicit confirmation.

Preview:

Open position count
Affected symbols
Current floating P&L

Final execution price remains market-dependent.

60. Pending Orders

Columns:

Order ID
Symbol
Side
Type
Volume
Trigger Price
SL
TP
Created
Status
Actions

Actions:

Cancel
Modify where supported by current product contracts

Challenge news rules may restrict these actions.

61. Trade History Page

/trades is a full operational history page, not just a table dump.

Top summary:

Total Trades
Net P&L
Win Rate
Average Win
Average Loss
Average Duration

for the active filters.

62. Trade History Filters

Required filters:

Account
Date range
Symbol
Side
Result
Order type
Duration range
Scalping classification
News classification
P&L range
Volume range

Quick filters:

Today
7D
30D
Winners
Losers
Scalping
News Window

63. Trade Search

Search by:

Trade ID
Order ID
Symbol

Do not rely only on free-text if a structured filter is available.

64. Trade History Table

Columns:

Trade / Execution ID
Symbol
Side
Volume
Entry
Exit
SL
TP
Net P&L
Commission
Swap
Opened
Closed
Duration
Flags

Use right-aligned tabular numerals.

65. Trade History Sorting

Allow:

Newest
Oldest
Highest P&L
Lowest P&L
Longest Duration
Shortest Duration

Pagination remains server-side.

66. Trade Quick View

Show:

Trade identifiers
Account
Symbol
Side
Volume
Entry/exit
Gross P&L
Commission
Swap
Net P&L
Duration
SL/TP
Related account event
News/scalping classification

Where support disputes are later integrated, the trader may see dispute linkage through Support rather than technical admin evidence.

67. Trade History Export

Optional trader export:

CSV

only if product decides to expose it.

If provided, export current filters and account scope.

This is not required by the existing product baseline.

68. Accounts Page

Purpose:

See all challenge, funded and competition accounts
Understand status
Open the right account quickly

69. Accounts Views

Suggested groups:

Active
Funded
Challenges
Competitions
Completed
Failed / Expired

70. Accounts Filters

Purpose
Model
Phase
Funded mode
Status
Size
Created date

Search:

Public Account ID

71. Account Cards vs Table

Few accounts:

structured cards/list

Many accounts:

table/list with filters

Allow user preference if useful.

Avoid giant cards that make 20 accounts difficult to scan.

72. Account List Columns

Account ID
Type
Model / Phase
Size
Status
Balance
Equity
P&L
Target / Payoutable
Risk
Created

73. Account Detail

Account detail should summarize:

Identity
Lifecycle
Balance/equity
Risk
Rules snapshot
Progress
Recent trades
Account events
Payout/review state where relevant

This can be a page or drawer depending navigation model.

74. Account Timeline

Timeline examples:

Purchased
Activated
Phase started
Warning
Target reached
Review submitted
Approved
Failed
Reset
Funded activated
Payout requested
Scaled

Use human-readable timestamps and deep links.

75. Challenge Progress Page

Display:

Model
Phase
Public Account ID
Account size
Target
Current Net Profit
Consistency
Scalping contribution
Daily Loss
Max DD
Warnings
Phase Start
Deadline
Review Status

76. Challenge Progress Layout

Recommended:

Top:
Phase + account status

Main:
Target progress

Side:
Risk limits

Below:
Consistency
Scalping dilution
Warnings
Timeline
Rules

77. Profit Target Visualization

Use:

Required target
Current net profit
Remaining amount
Progress %

If target exceeded, do not visually imply automatic pass.

Show review/consistency/scalping state.

78. Consistency UX

Explain formula:

Highest Profitable Day / Total Net Profit

Show:

Current %
Required <=20%
Highest profitable day
Current total net profit
Required total profit to become compliant

Avoid mysterious score labels.

79. Scalping Dilution UX

Scalping classification:

Holding duration < 5 minutes

At target eligibility, when contribution exceeds 20%:

Do not show FAILED

Show:

Target reached
Scalping contribution: 24.3%
Required: <=20%
Continue trading with compliant trades to dilute the percentage.

This is a completion gate, not a live second-violation failure.

80. Daily Loss UX

Show:

Daily Reference
Daily Floor
Current Equity
Used %
Remaining Buffer
Broker reset time

On Day 1, display the currently authoritative seeded daily reference from the server.

Do not calculate the authoritative reference in the browser.

81. Maximum Drawdown UX

Challenge:

Highest Balance Reference
Current Floor
Current Equity
Remaining Buffer

Funded:

Static Reference
Current Floor
Current Equity
Remaining Buffer

Make difference between trailing and static clearly understandable.

82. Warnings UX

Warning item shows:

Type
Timestamp
Reason
Rule
Related trade/event where available

Never display only a generic red warning dot.

83. Phase Deadline UX

Show:

Deadline date/time
Days/hours remaining
Broker/server-time basis where relevant

Avoid browser-local-only interpretation for authoritative deadline.

84. Review Pending UX

When phase is pending admin review:

Trading state based on server state
Review submitted
Submitted time
Current review status
Relevant next step

Do not imply automatic approval.

85. Failed Challenge

Read-only.

Show:

FAILED
Failure reason
Failed time
Rule/evidence summary
Trade history
Reset price
Reset CTA
Buy New Challenge CTA

Do not hide history.

86. Expired Challenge

Show:

EXPIRED
Expiry time
Phase
Progress at expiry
Trade history
Buy New Challenge / available actions

Reset availability follows business rules/server state.

87. Funded Mode Choice

Dedicated irreversible decision screen.

Two options:

Non-Scaling

No scaling
100% trader payout
Eligible reset after breach
Static DD

Scaling

Five doublings
+2% cycles
50/50 until final
90/10 final
No reset
Static DD

88. Funded Mode Comparison

Use a side-by-side comparison table before final selection.

Rows:

Scaling
Profit split
Reset availability
Scaling target
Maximum scale levels
Drawdown model

89. Funded Mode Confirmation

Require:

selection
→ acknowledgement checkbox
→ final review
→ confirmation

After success:

mode immutable

Frontend must not offer a later switch control.

90. Scaling UX

Display:

Current size
Scaling level n/5
Baseline
Equity
+2% target
Remaining amount
Cycle 0/2 / 1/2 / 2/2
Lock state
Payout state
Next proposed size
Review status

91. Scaling Target UX

The +2% trigger uses server-authoritative Equity.

When target is reached/crossed and the server begins the locked sequence:

show target reached
show account locked
show position/pending cleanup status if exposed
show qualifying gross amount
show payout/review state

Do not continue offering new trading controls.

92. Scaling Cycle Visualization

Example:

CURRENT LEVEL
$100K

QUALIFYING PAYOUTS
● Paid
○ Not yet paid

NEXT SCALE
$200K

Do not gamify with excessive animation.

93. Scaling Review States

Show clearly:

Not Eligible
Eligible After 2 Paid Payouts
Pending Review
Held
Approved
Continue At Same Level
Failed

Use actual server state.

94. Payouts Page

Views:

Eligibility / Available
Active Request
History

No need for multiple confusing subpages.

95. Payout Eligibility Summary

Display:

Funded account
Mode
Payoutable amount
Minimum
Open positions count
Pending orders count
Eligibility status
Blocking reason

96. Payout Request Flow

Canonical flow:

Eligibility
→ Amount
→ Asset / Network
→ Wallet
→ Confirm Wallet
→ Review
→ Password
→ Submit

Scaling payout amount is fixed according to business rules.

Non-scaling trader may choose eligible amount up to maximum.

97. Payout Amount UX

Non-scaling:

Available
Minimum
Amount input
Remaining payoutable profit after request

Scaling:

Qualifying gross
Trader share
Firm share
Amount fixed

Do not let UI increase a scaling payout beyond server eligibility.

98. Asset / Network UX

Show only currently allowed combinations from server configuration.

Example:

BTC
USDT — configured networks

No network should be hardcoded into frontend business logic.

99. Wallet UX

Fields:

Wallet
Confirm Wallet

Features:

paste
clear
address-format hint
network warning

Server performs final validation.

100. Payout Review Screen

Prominently show:

Amount
Asset
Network
Full Wallet
Account
Irreversible warning

Require deliberate final confirmation.

101. Payout Submission

After submission:

No edit wallet CTA
No edit asset CTA
No edit network CTA

Show request state.

If data is wrong, the allowed server/admin flow handles rejection/cancellation and a new request later.

102. Payout Active Request

Show:

Payout ID
Requested Amount
Approved Amount where available
Asset
Network
Wallet masked after confirmation screen
Status
Requested At
Processing target/SLA where exposed

Do not show trader-facing TXID.

103. Payout History

Columns/cards:

Payout ID
Account
Amount
Asset / Network
Status
Requested
Paid Date
Certificate

Filters:

Account
Status
Date
Asset

104. Payout Status Timeline

Example:

REQUESTED
→ UNDER REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Alternative terminal state:

REJECTED
CANCELLED

Show timestamps when available.

105. KYC Page

State-aware.

Possible screens:

Not Required Yet
Required
Draft / Uploading
Submitted
Under Review
Resubmission Required
Approved
Rejected

106. KYC Step Flow

Personal Details
→ Government ID
→ Selfie
→ Proof of Address
→ Review
→ Submit

107. KYC Progress

Show stepper:

1 Personal Details
2 ID
3 Selfie
4 Address
5 Review

Do not imply approval immediately after submit.

108. KYC Upload UX

For each required document:

Accepted formats
Max size
Upload progress
Preview
Replace before submission
Error state

After submission, versions follow server workflow.

109. KYC Privacy Messaging

Explain:

documents are used for identity verification
uploads are private
review is restricted

Do not expose internal storage URLs.

110. KYC Resubmission

Clearly show:

What must be corrected
Reviewer reason
Affected document/field
Previous submission state
Resubmit CTA

Avoid generic:

KYC failed

when a specific correction is requested.

111. Analytics Page

Analytics is the trader's deep performance exploration workspace.

Primary requirement:

easy filtering
easy comparison
easy drill-down
clear charts

112. Analytics Global Filter Bar

Recommended:

Account
Date Range
Symbol
Side
Session
Duration
Result

Account defaults to selected global account.

113. Analytics Date Presets

Today
7D
30D
90D
Phase
All
Custom

For challenge accounts, Phase is especially useful.

114. Analytics Compare Mode

Optional comparison:

Previous period
Previous phase where semantically valid

Do not compare periods with incompatible account rules without clear labeling.

115. Analytics Summary

Core:

Net P&L
Trade Count
Win Rate
Average Win
Average Loss
Profit Factor where defined
Average Duration
Best Trade
Worst Trade
Best Day
Worst Day

Only include metrics with an explicitly defined calculation.

116. Equity / Balance Chart

Show:

Balance
Equity

Interactions:

hover
zoom
date range
legend toggle
reset zoom

Optional annotations:

phase start
payout
reset
breach/warning

117. Drawdown Chart

Show:

Equity
Risk floor/reference where useful
Drawdown %

The chart is explanatory.

Authoritative risk state comes from server snapshots/events.

118. Daily P&L Heatmap

Calendar/heatmap:

positive
negative
neutral
no-trade

Click day for detailed breakdown.

119. Day Detail Drawer

When selecting a day:

Net P&L
Gross P&L
Commission
Swap
Trade Count
Win/Loss
Best Trade
Worst Trade
Scalping Contribution
Trades

120. Calendar View

Monthly calendar may show:

daily net P&L
trade count
warnings/events

Do not overfill each date cell.

121. Symbol Performance

Table/bar:

Symbol
Trades
Net P&L
Win Rate
Average Trade
Average Duration

Filters inherit Analytics global filters.

Click symbol drills to Trades page filtered to that symbol/date range.

122. Session Performance

Possible sessions:

Asia
London
New York
custom/broker sessions if defined

Session definitions must be explicit in analytics implementation.

Do not invent ambiguous session boundaries.

123. Day-of-Week Performance

Show:

Monday
Tuesday
Wednesday
Thursday
Friday

with:

Net P&L
Trade Count
Win Rate

Weekend if trades exist and the instrument/session permits.

124. Time-of-Day Performance

Use bins defined by analytics implementation.

Example:

00–04
04–08
08–12
12–16
16–20
20–24

Broker/UTC/local basis must be labeled.

125. Long vs Short

Compare:

Trade count
Net P&L
Win rate
Average trade

Avoid a decorative donut when a comparison bar/table is clearer.

126. Duration Analytics

Buckets may include:

<5m
5–15m
15–60m
1–4h
4h+

These are analytical buckets.

The <5m bucket also corresponds to scalping classification where business rules apply.

127. Streaks

Show:

Current win/loss streak
Longest win streak
Longest loss streak

No gamified confetti.

128. Consistency Analytics

Show:

Highest profitable day
Total net profit
Current consistency %
Required <=20%
Required total profit to become compliant

129. Scalping Analytics

Show:

Scalping trade count
Scalping realized profit
Total net profit
Scalping contribution %
Required <=20% for completion eligibility

Never show second violation → fail if canonical business rules use dilution gate.

130. Risk Analytics

Show:

Daily loss usage over time
Max DD usage over time
Closest approach to daily floor
Closest approach to max/static floor
Warnings
Breach events

131. Analytics Drill-Down

Every major chart should support:

View Trades

Example:

Click XAUUSD loss bar
→ /trades
→ symbol = XAUUSD
→ selected date range
→ losers

This is a core UX pattern.

132. Analytics Data Table

Charts should have an underlying table path for:

accessibility
exact values
easy inspection

133. Analytics Empty State

Example:

No trades match these filters.

Try a wider date range or remove one of the filters.

Do not show zero charts that imply real zero data when there is simply no matching data.

134. Competitions Page

Views:

Available
Registered
Active
Completed

135. Competition Cards/List

Show:

Name
Status
Registration state
Start/end/countdown
Starting balance
Ranking method
Participant count
Top prize

136. Competition Filters

Status
Registration
Start date
Reward type

Do not overcomplicate initial filter system.

137. Competition Detail

Tabs:

Overview
Rules
Leaderboard
My Performance
Prizes

138. Competition Leaderboard

Columns:

Rank
Trader display identity according to privacy rules
Performance score
P&L / metric
Status

Highlight trader's own row.

Non-real test/demo/simulation entries visibly labeled and excluded from real-prize allocation.

139. Competition My Performance

Show:

Current Rank
Score
Balance
Equity
P&L
Risk
Trade count
Time remaining

140. Certificates Page

Filters:

Type
Date
Source

Display:

Certificate type
Source account/event
Generated date
Download

No public verification/share-verification workflow at launch.

141. Support Page

Trader support experience should make issue submission easy.

Views:

Open Tickets
Resolved
New Ticket
Live Chat where available

142. Support Ticket Creation

Fields:

Category
Related account
Related trade/payment/payout where applicable
Subject
Description
Attachments

Category options follow Support Workspace rules.

143. Support Context Selection

For Trading issue:

choose account
choose trade/order

For Payout:

choose payout

For Payment:

choose payment

This reduces back-and-forth with support.

144. Support Ticket Detail

Show:

Status
Priority where shown to trader
Thread
Attachments
Related entity
Created
Updated
Resolution

Internal support notes remain hidden.

145. Notifications Bell

Top-right bell.

Features:

Unread badge
Latest notifications
Mark read
Mark all
Deep links

No full Notifications route.

146. Notification Dropdown

Group:

Today
Earlier

Each item:

Icon
Title
Short message
Time
Unread state

Click deep-links to the relevant page/entity.

147. Notification Categories

Examples:

Challenge
Risk
KYC
Payout
Payment
Security
Competition
Support
Platform

Do not allow purely decorative notifications to overwhelm important lifecycle events.

148. Notification Empty State

You're all caught up.

No need for excessive animation.

149. Settings Page

Sections:

Profile
Security
Sessions
Preferences
Legal / Consents

150. Profile Settings

Editable according to backend rules:

Name
Phone
Country/address where allowed

Sensitive verified identity fields may be restricted after KYC.

The frontend must follow server permissions.

151. Security Settings

Show:

Password
Active Sessions
Recent Security Activity where exposed

Do not expose full fraud linkage information.

152. Sessions

Each session:

Device / User Agent
IP
Approximate Location
Login Time
Last Active
Current Session marker
Logout

Actions:

Logout This Session
Logout All Other Sessions
Logout All

according to server contracts.

153. Preferences

Potential:

Theme
Table density
Chart preference
Timezone display preference
Default account

These preferences must not change authoritative broker/risk time calculations.

154. Dark / Light Mode

Full support.

Use Design System semantic tokens.

Do not store business meaning in colors that fail across themes.

155. Public IDs

Prefer human-facing IDs:

#000000001
1S000001
2S1P000001
3S1P000001
F0000001

Reset suffix examples:

2S1P000001-R1

Opaque internal IDs may remain in routes/API internals where needed.

156. Global Filtering Pattern

Trader-facing data-heavy pages should use a consistent compact filter bar.

Applies to:

Accounts
Trades
Analytics
Payout History
Competitions
Certificates
Support

Pattern:

Search
Quick filters
More filters
Reset

Saved complex views are not necessary for trader UX unless later proven useful.

157. Filter Chips

Active filters appear as removable chips.

Example:

Symbol: XAUUSD
Result: Loss
Date: 30D

Reset all available in one action.

158. URL State

Where safe, filters and tabs should be reflected in URL state.

Benefits:

back/forward works
deep links work
support can guide user precisely

Do not put sensitive values in URLs.

159. Quick View Drawer

Recommended on desktop for:

Trade
Account
Payout
Competition result
Support ticket

Purpose:

inspect without losing table/filter state

On mobile, use a full-screen sheet.

160. Back-to-List State

When opening detail from a filtered page and returning:

filters preserved
sort preserved
page/cursor preserved
scroll position restored where practical

161. Tables

Trader tables use:

Server pagination
Sort
Responsive overflow
Sticky header where useful
Right-aligned numerics
Tabular numerals

Do not render thousands of history rows at once.

162. Mobile Table Behavior

For narrow screens:

priority columns remain
secondary columns hidden behind details
horizontal scroll only within intentional table container
row opens sheet/detail

Do not create whole-page horizontal overflow.

163. Chart Interaction Standard

Charts support where useful:

Hover/tap tooltip
Legend toggle
Date range
Zoom/reset
Drill-down
Underlying table

Do not add interactions that imply trading authority.

164. Data Freshness

Live:

LIVE

Stale:

Updated 42s ago

Historical:

Data through 14:30

Always differentiate.

165. Realtime Reconnect

When socket disconnects:

show reconnecting
freeze/mark stale live values
reconnect
load fresh snapshot
resume events

Do not assume missed events were received.

166. Loading UX

Use:

page skeleton
table skeleton
chart skeleton
button progress
upload progress
reconnect state

Avoid indefinite generic spinners.

167. Partial Page Loading

Independent widgets should load independently where possible.

Example:

Dashboard account metrics loaded
Analytics snapshot still loading

Do not block the whole page unnecessarily.

168. Error UX

Map domain errors to actionable language.

Error presentation should identify:

what failed
what user can do
whether retry is safe

Where useful, expose:

support reference / correlation ID

without leaking internals.

169. Offline / Network Failure

If browser connectivity is lost:

mark realtime data stale
disable new trading
preserve read-only last-known data visually as stale
show reconnect

Never allow locally queued trading commands to fire unexpectedly after reconnect.

170. Empty States

Every major empty state should be explanatory.

Examples:

No open positions.
No payout history yet.
No trades match these filters.
No active competition.
No certificates yet.

Offer one relevant next action when appropriate.

171. Confirmation UX

High-risk trader confirmations include:

Funded mode choice
Payout destination
Close all positions

Do not put unnecessary confirmation on every normal action.

172. Destructive Action Copy

Use direct language.

Example:

Close all 6 open positions?

These positions will be submitted for market close using current available prices.

Avoid vague:

Are you sure?

173. Toasts

Use for short acknowledgment:

Order submitted
SL/TP updated
Notification marked read
Settings saved

Do not rely on toast alone for critical state.

Critical outcome should remain visible in page state.

174. Status Labels

Use text + semantic styling.

Examples:

ACTIVE
PENDING REVIEW
FAILED
PAID
STALE FEED

Never communicate only through color.

175. Accessibility

Target:

WCAG 2.1/2.2 AA minimum
AAA where practical for critical financial text

Requirements:

Keyboard navigation
Visible focus
Semantic controls
Labels
Contrast
Screen-reader support
No color-only status
Chart data alternatives
Reduced motion

176. Keyboard UX

Support standard navigation for:

forms
dialogs
tables where practical
tabs
menus

Do not create hidden trading hotkeys at launch unless explicitly specified and safety-reviewed.

177. Screen Reader Realtime

Do not announce every tick.

Announce important state changes:

Order accepted
Order rejected
Payout submitted
KYC submitted
Feed disconnected

178. Responsive Targets

Design for:

mobile
tablet
laptop
desktop
wide trading display

179. Mobile Navigation

Primary:

Terminal
Dashboard
Analytics
Trades
More

More:

Accounts
Challenge Progress
Competitions
KYC
Payouts
Certificates
Support
Settings

180. Mobile Account Context

Mobile header should still show:

Account selector
Critical status
Feed
Notifications

Full Balance/Equity/Risk metrics may move into a compact expandable strip.

181. Tablet UX

Tablet may use:

collapsible sidebar
two-column dashboard
terminal with drawer watchlist/order ticket

Core actions remain reachable without hover.

182. Desktop UX

Desktop should optimize for:

persistent navigation
dense financial information
quick account switching
multi-column analytics
terminal workspace

183. Wide Display

On wide screens:

increase useful data density
not decorative whitespace

Trading terminal can expose additional columns/panels.

Dashboard can expand charts and supporting tables.

184. Performance UX

Realtime UI should:

update active quotes roughly 4–10/sec
avoid whole-page rerender per tick
virtualize large lists
paginate history
lazy-load heavy analytics
cache safe metadata

185. Frontend State Boundaries

Separate:

server state
realtime state
local UI state
form state

Do not place everything into one global store.

186. Server State

Examples:

accounts
trade history
payouts
KYC
analytics
competitions

Use request caching/invalidation appropriate to framework.

187. Realtime State

Examples:

quotes
equity
positions
orders
feed status
notification count

Must merge safely with snapshots.

188. Local UI State

Examples:

open drawer
selected tab
watchlist favorites
chart range
filter chips

Do not persist sensitive data unnecessarily.

189. Optimistic Updates

Use only where failure is harmless/recoverable.

Suitable:

mark notification read
UI preference

Avoid optimistic authoritative state for:

trade fill
balance
payout approval
KYC approval
risk state

190. Data Formatting

Centralize:

Money
Price
Percent
Date/time
Duration
Account IDs
P&L

Do not implement formatting independently across screens.

191. Numeric Precision

Display:

symbol-specific price precision
currency precision
tabular numerals
signed P&L

Do not round authoritative values misleadingly.

192. Time Display

Trader can see local-friendly timestamps.

For rule-sensitive events also expose:

broker/server time

where needed.

Examples:

daily reset
news event
phase deadline
trade execution

193. Theme / Design Alignment

Use DESIGN-SYSTEM.md.

Frontend should feel:

Swiss
structured
minimal
precise
data-first

Avoid:

neon trading UI
excessive glass
oversized rounded cards
3D charts
AI-generated dashboard clutter

194. Landing vs Application Density

Landing:

airy
editorial

Dashboard:

moderate

Terminal:

dense

Analytics:

moderate-dense

Same design language, different spacing density.

195. Icons

Use one icon family.

Recommended:

Lucide

No emojis in UI.

196. Copywriting

Use specific product language.

Preferred:

Daily loss remaining
Payout under review
Target reached
Feed unavailable

Avoid:

Elevate
Unleash
Next-gen
Seamless

197. Privacy

Do not expose:

fraud links
other users
internal provider references
internal audit detail
KYC storage paths
payout TXID

unless explicitly required by trader product rules.

198. Security UX

Sensitive account actions should revalidate server authorization.

Frontend visibility is not authorization.

Hidden button != permission check.

199. Supportability

Important error/detail screens should expose user-safe identifiers support can request.

Examples:

Account ID
Trade ID
Payment ID
Payout ID
Ticket ID

This reduces support friction.

200. Accessibility of Financial Charts

Every critical chart must have:

clear title
legend
tooltip
exact values on interaction
text/table alternative where important

Do not use color alone to distinguish Balance vs Equity or Profit vs Loss.

201. Chart Color Semantics

Use:

positive = restrained green
negative = restrained red
risk/warning = amber
informational = neutral/blue where defined

Do not assign random colors per chart.

202. No Fake Data Rule

Production UI must never present fake:

payouts
performance
reviews/testimonials
trader counts
reserve metrics
competition results

Demo/test data must be explicitly labeled.

203. Trader Dashboard Acceptance Criteria

Dashboard is complete when:

account identity is obvious;

Balance/Equity/P&L are easy to scan;

risk remaining is understandable;

next action is clear;

progress does not imply automatic pass;

account switching is reliable;

realtime freshness is visible.

204. Terminal Acceptance Criteria

Terminal is complete when:

watchlist searchable;

chart usable;

order type/side/volume clear;

optional SL/TP supported;

bid/ask semantics visible;

margin/risk estimates labeled estimates;

domain rejections are actionable;

positions/pending/history accessible;

feed outage disables unsafe actions;

mobile/laptop layouts remain usable.

205. Trade History Acceptance Criteria

Trade History is complete when:

filters work;

search works;

pagination works;

exact trade detail accessible;

filtering state survives navigation;

numeric values align clearly;

chart/analytics drill-down can open matching trades.

206. Challenge Progress Acceptance Criteria

Complete when trader understands:

target
current profit
daily risk
max risk
consistency
scalping contribution
deadline
warnings
review state

without needing support to explain the basic rules.

207. Payout UX Acceptance Criteria

Complete when:

eligibility is clear;

blocking reason is clear;

amount rules match funded mode;

asset/network choices come from server;

wallet confirmation is explicit;

submitted destination cannot be edited;

status timeline is understandable;

no TXID is exposed.

208. Analytics Acceptance Criteria

Complete when:

date/account filters are clear;

summary metrics are defined;

equity/balance visible;

heatmap/calendar usable;

drawdown analysis available;

symbol/session/day/time views available;

long/short/risk/duration/streak/consistency available;

scalping contribution visible;

charts drill to underlying trades where useful;

no invented analytics metric appears without definition.

209. KYC Acceptance Criteria

Complete when:

steps are obvious;

upload progress/errors are visible;

secure-use messaging is present;

submission state is explicit;

resubmission explains exactly what needs correction;

approved/rejected state is clear.

210. Responsive Acceptance Criteria

Complete when:

no page-level horizontal overflow;

primary mobile nav matches requirements;

terminal core actions work on mobile;

quick views become mobile sheets;

tables retain critical fields;

charts remain readable;

touch targets are usable.

211. Error/Loading Acceptance Criteria

Complete when:

no indefinite unexplained spinner;

failed request is not displayed as zero data;

realtime disconnect is visible;

retry behavior is clear;

critical server state remains visible after toast disappears.

212. Final Frontend Rule

The trader frontend should feel like:

a precise trading workspace
+
a clear risk dashboard
+
a transparent account lifecycle

not:

a marketing site with trading widgets

Every screen should reduce uncertainty.

When deciding between:

more decoration

and:

clearer account/risk information

choose clarity.

When deciding between:

more frontend logic

and:

server-authoritative behavior

choose server authority.

## Multi-account presentation

Canonical copy is "Buy up to 10 accounts in one checkout." The one-product selector offers 1–10 but
authenticated capacity may lower/block it. Show unit price, quantity, subtotal, discount, and total.
One positive total proceeds to one invoice; zero completes without payment. Documentation only.
