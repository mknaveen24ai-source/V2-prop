14 — Admin Portal

> [!IMPORTANT]
> ## CANONICAL PRODUCT RESET — ADMIN PORTAL UPDATE
> **Status: ADMIN PORTAL BASELINE WITH CANONICAL PRODUCT RESET ADDITIONS**
> The admin architecture is updated to reflect the new Pipzora Labs product systems:
> - **Mutable Admin Rules:** Previous immutable rule snapshot enforcement is superseded; authorized administrators can dynamically adjust product rules, risk limits, pricing, and availability, with changes impacting active accounts.
> - **Challenge Inventory Dashboard:** Dedicated operational view (`/admin/inventory`) managing model and size allocations, sales windows, atomic reservations, and real stock indicators.
> - **Product Configuration & Audit Ledger:** Dedicated management surface (`/admin/products`) maintaining an immutable audit log for every rule and configuration change.
> - **Bundle Settings:** Admin controls governing "Build Your Bundle" checkout limits and item combinations.
>
> **Authoritative Canonical Authority:**
> - **[48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md](file:///home/prime24/prop firm/docs/48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md):** Defines mutable rules, audit history, and configuration scopes.
> - **[46-INVENTORY-AVAILABILITY-CONTRACT.md](file:///home/prime24/prop firm/docs/46-INVENTORY-AVAILABILITY-CONTRACT.md):** Defines inventory controls and sales windows.
> - **[47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md](file:///home/prime24/prop firm/docs/47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md):** Defines bundle settings and multi-item order inspection.
> - **[49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md](file:///home/prime24/prop firm/docs/49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md):** Documents admin interface migration requirements.

Application: apps/admin
Launch admin model: one SUPER_ADMIN
Authentication: separate admin login + mandatory 2FA
Design direction: Swiss/minimal operational console
Primary goal: Let the platform owner understand platform state, find any entity, investigate problems, and complete common daily operations in 1–2 clicks without bypassing domain rules.

1. Admin Portal Philosophy

The admin portal is not a generic CRUD dashboard.

It is the operational control plane for:

Users
Challenges
Funded accounts
Trading
Risk
KYC
Payments
Payouts
Finance
Affiliates
Coupons
Competitions
Fraud
Support oversight
Transparency
System health
Audit
Configuration
Emergency controls

The portal must optimize for:

Find quickly
Understand quickly
Filter quickly
Compare quickly
Act safely
Trace everything

The SUPER_ADMIN should not need to open five pages to answer a basic operational question.

2. Core UX Rules

Every major data page should use the same interaction model.

Page Header
↓
Primary Metrics
↓
Global/Local Filter Bar
↓
Saved Views
↓
Charts / Summary
↓
Operational Table
↓
Quick View Drawer
↓
Full Detail Page

This consistency is mandatory across:

Users
Accounts
Trades
Risk
Challenges
KYC
Payments
Payouts
Finance
Affiliates
Competitions
Fraud
Audit

3. Navigation

Recommended navigation groups:

Overview
├── Dashboard
├── Command Center
└── Activity

Customers
├── Users
├── KYC
├── Support Oversight
└── Security Sessions

Trading
├── Accounts
├── Trades
├── Risk
├── Challenges
└── Market / Exposure

Finance
├── Payments
├── Payouts
├── Ledger / Finance
├── Scaling Reviews
└── Refunds

Growth
├── Affiliates
├── Coupons
├── Competitions
├── Analytics
└── Certificates

Trust & Risk
├── Fraud Center
├── Transparency
└── Audit Logs

Platform
├── System Health
├── Providers
├── Platform Modes
├── Emergency Controls
└── Settings

Navigation labels may be refined during UI implementation, but the underlying capabilities must remain available.

4. Top Admin Shell

Persistent top bar:

Global Search
Command Palette
Current Platform Mode
Critical Alerts
Pending Reviews Count
System Health Summary
Admin Profile

Optional compact indicators:

Feed
Engine
Database
Redis
Payment Provider
Payout Provider

Do not show large decorative metrics in the top bar.

5. Global Search

Global search must be available from every admin page.

Search by:

User display ID
Name
Email
Phone
Challenge ID
Challenge order ID
Trading account display ID
Funded account ID
Order ID
Position ID
Trade / execution ID
Payment ID
Payout ID
Competition ID
Ticket ID
Affiliate code
Coupon code
Wallet address where permission permits
Provider reference
Correlation ID

Result groups must be typed.

Example:

USERS
#000000421 — Naveen MK

ACCOUNTS
2S1P000421 — ACTIVE

PAYOUTS
PO-0000132 — UNDER_REVIEW

Selecting a result deep-links to the entity detail.

6. Search Keyboard UX

Recommended shortcut:

Ctrl/Cmd + K

Search should support:

exact IDs
partial names
partial email
typed entity prefixes
recent searches
recently viewed entities

Examples:

user:#000000421
account:2S1P000421
payout:132
email:naveen@
symbol:XAUUSD

These are UI query conveniences, not new API/business rules.

7. Command Palette

The Command Palette is separate from Global Search.

Purpose:

navigate
open queues
open settings
open safe admin actions

Examples:

Open payout review queue
Open KYC pending
Open challenge reviews
Open fraud alerts
Open system health
Open audit logs
Switch to user search

High-risk actions must never execute immediately from the palette.

They may only navigate to the protected action flow.

8. Universal Filter System

Every list-heavy admin page should use one shared filter system.

Filter types:

Text
Single select
Multi-select
Boolean
Date range
Number range
Amount range
Percentage range
Status
Entity relation
Has/does not have
Relative time
Risk threshold

9. Universal Filter Bar

Recommended layout:

[Search this page] [Status ▼] [Date ▼] [More Filters +] [Saved View ▼]

                                            [Reset] [Save View]

Selected filters appear as removable chips.

Example:

Status: ACTIVE
Country: India
KYC: APPROVED
Created: Last 30 days
Funded allocation: > $100K

10. Quick Filters

Every page should provide 3–8 common one-click filters.

Examples for Users:

New Today
Suspended
KYC Pending
Has Funded Account
Has Fraud Flag
No Login 30d

Examples for Payouts:

Needs Review
SLA Risk
Fraud Flagged
Scaling
Non-Scaling
Today

Quick filters map to the same underlying filter model as advanced filters.

11. Advanced Filters

More Filters opens a filter builder.

Example:

Country IN [India, UAE]
AND
KYC = APPROVED
AND
Funded Allocation >= 100000
AND
Fraud Flag = false
AND
Created At >= Last 90 Days

Keep logical complexity bounded.

Initial UI should prioritize:

AND

conditions.

Complex nested boolean query builders are not required unless later proven necessary.

12. Filter Search

When a page has many possible filters, More Filters should itself be searchable.

Example:

Search filters: "fraud"
→ Fraud Flag
→ Fraud Risk
→ Shared Wallet

13. Saved Views

Admin may save:

View name
Filters
Sort
Visible columns
Column order
Chart/date period
Density preference

Examples:

High-Risk Funded Accounts
Payouts Near SLA
New KYC Submissions
Failed Challenges Today
Large Accounts
Open Fraud Cases

Saved views are admin preferences only.

They do not change business state.

14. Default Views

Useful pages should ship with predefined system views.

Examples:

Payouts

Needs Review
Processing
Paid Today
Rejected
SLA Risk
Fraud Flagged

Challenge Reviews

Ready for Review
Oldest First
Warnings Present
Fraud Flagged
Support Dispute

KYC

New Submissions
Oldest Pending
Resubmissions
Duplicate Identity Flags

15. Shareable URL State

Filters, sorting, pagination, and selected tab should be reflected in the URL where safe.

Example:

/admin/payouts?status=UNDER_REVIEW&fraud=true

Benefits:

browser back/forward works;

links can be reopened;

debugging is easier.

Do not place sensitive raw information in query strings.

16. Table System

All operational tables use one shared high-performance table component.

Features:

Server-side pagination
Sort
Multi-filter
Column visibility
Column reorder
Column resize where useful
Sticky header
Pinned key columns
Row selection where safe
Density modes
Quick View
Export where permitted

17. Table Density

Recommended:

Comfortable
Compact
Dense

Default:

Compact

For very operational tables:

Dense

Examples:

Trades

Audit

Security logs

18. Column Manager

Every large table should allow:

show/hide columns
reorder columns
reset to default

Optional saved view remembers column configuration.

Critical identifier columns should remain easy to restore.

19. Pinned Columns

Useful pinned columns:

ID
User
Status
Actions

depending on page.

Do not pin so many columns that horizontal table space becomes unusable.

20. Table Cell Navigation

Entity references should be clickable.

Example trade row:

User #000000142
Account 2S1P000142
Symbol XAUUSD
Execution TR-0009812

Each identifier opens either:

Quick View

or full detail.

Avoid forcing the admin to copy IDs into global search.

21. Quick View Drawer

Clicking a row opens a right-side Quick View drawer.

Purpose:

inspect without losing current filtered table

Drawer should contain:

Key identity
Status
Key metrics
Warnings / alerts
Related entities
Recent timeline
Primary safe actions
Open Full Detail

Closing the drawer returns to the exact list state.

22. Full Detail Pages

Detail pages should use:

Sticky identity header
Summary strip
Primary action area
Tabs
Timeline
Related entities

Example User header:

#000000421
Naveen MK
ACTIVE
KYC APPROVED
Fraud Risk: LOW
Created 2026-08-10

23. Cross-Entity Context

Every important entity detail must show linked entities.

Example payout:

Payout
→ User
→ Funded Account
→ Source trades
→ KYC
→ Fraud signals
→ Previous payouts
→ Ledger entries
→ Audit

This is a viewing/navigation improvement only.

It must not bypass domain authorization.

24. Timeline Component

Use one standard chronological timeline.

Possible events:

User registered
Challenge purchased
Payment confirmed
Challenge activated
Trade executed
Warning issued
Phase review submitted
Admin approved
KYC submitted
Funded activated
Payout requested
Payout approved
Payout paid

Timeline items deep-link to evidence where available.

25. Data Freshness

Every dashboard/chart/read model should show freshness.

Examples:

Live
Updated 5s ago
Updated 2m ago
Data through 14:30

Do not present stale read-model data as realtime.

26. Dashboard

The Dashboard answers:

How is the business doing?
How is trading behaving?
Is anything urgent?

It is analytical.

The Command Center is operational.

Do not merge the two into one overloaded screen.

27. Dashboard Date Range

Global dashboard range:

Today
Yesterday
7D
30D
90D
MTD
QTD
YTD
Custom

Optional comparison:

Previous period
Previous week
Previous month

Example:

Challenge Revenue
$48,210
+12.4% vs previous 30 days

Only show comparison when underlying data is complete.

28. Dashboard Metric Groups

Customers

New registrations
Active traders
KYC approved
Funded traders
Suspended users

Challenge

Purchases
Active challenges
Pending reviews
Pass rate
Failed
Expired
Reset purchases

Finance

Challenge revenue
Reset revenue
Payouts paid
Payouts pending
Refunds
Affiliate commissions
Network fees

Trading

Open positions
Pending orders
Trading accounts active
Realized P&L
Current exposure
Risk breaches

Operations

KYC queue
Payout queue
Challenge review queue
Scaling review queue
Fraud cases
Support escalations

29. Dashboard Chart Rules

Charts must answer a specific operational question.

Do not add charts merely to fill space.

Every chart should provide:

Title
Date range
Metric definition/help
Tooltip
Drill-down
Freshness

30. Recommended Dashboard Charts

Revenue Trend

Line chart:

Challenge purchases
Challenge resets
Funded resets

Payout Trend

Line/bar:

Requested
Approved
Paid
Forfeited

Challenge Funnel

Funnel or staged bar:

Purchased
Activated
Target Reached
Admin Approved
KYC Approved
Funded

Challenge Outcomes

Stacked bar:

Passed
Failed
Expired
Pending Review

Funded Mode Mix

Bar/donut:

Non-Scaling
Scaling

Risk Breaches

Line/bar:

Daily loss
Max drawdown
Funded static DD
Other configured causes

Payment Health

Bar:

Confirmed
Confirming
Mismatch
Expired
Failed

Payout SLA

Histogram/bar:

<24h
24–48h
48–72h
>72h

Use configured SLA rather than assuming fixed SLA categories when displaying compliance.

31. Chart Drill-Down

Selecting a chart series should open the underlying filtered data.

Example:

Click "Failed Challenges — Aug 28"
→ /admin/challenges
→ status = FAILED
→ date = Aug 28

This is a core admin UX requirement.

32. Command Center

Command Center answers:

What requires my action right now?

Include:

Challenge Review Queue
KYC Queue
Payment Mismatch Queue
Payout Queue
Scaling Review Queue
Urgent Support Escalations
Fraud Alerts
Feed/Engine/System Health
Emergency Status
Recent Admin Actions

The existing 1–2 click requirement remains mandatory.

33. Command Center Priority Model

Cards/queues should be ordered by urgency.

Example:

CRITICAL
Payout provider degraded

URGENT
3 payouts near SLA

REVIEW
12 challenge reviews

NORMAL
21 KYC submissions

System priority does not override domain rules.

It only changes presentation/order.

34. Queue Aging

Every review queue must show:

Created/Submitted At
Age
SLA/Target where defined
Oldest item
Median age where useful

Sort options:

Oldest
Newest
Highest Value
Highest Risk

35. Queue Preview Cards

Command Center queue card:

Payout Reviews
18 pending
3 near SLA
$27,420 requested

[Open Queue]

KYC:

KYC
26 submitted
4 duplicate identity flags
Oldest: 7h 21m

36. Users Page

Columns:

User ID
Name
Email
Country
Status
KYC
Active Challenges
Funded Accounts
Funded Allocation
Affiliate Status
Fraud Indicator
Created Date
Last Login

Optional columns:

Lifetime Challenge Purchases
Lifetime Payouts
Open Support Tickets
Active Sessions

37. User Filters

Quick:

New Today
Active
Suspended
KYC Pending
Funded
Fraud Flagged
Affiliate

Advanced:

Country
Status
KYC State
Registration Date
Last Login
Challenge Count
Funded Allocation Range
Lifetime Purchase Range
Lifetime Payout Range
Affiliate Status
Fraud Flag
Open Support Ticket
Active Session Count

38. User Detail

Tabs:

Overview
Accounts
Challenges
Funded
Trades
Payments
Payouts
KYC
Affiliate
Support
Fraud / Links
Security Sessions
Audit Timeline

Overview should summarize:

Identity
Account lifecycle
Financial summary
Risk summary
Security summary
Fraud indicators
Recent activity

39. User 360 Summary

Top summary blocks:

Total challenges purchased
Current active challenge
Funded allocation
Lifetime payout
KYC state
Fraud case count
Open support tickets
Last login

No aggregate may override underlying source records.

40. User Suspension

SUPER_ADMIN can suspend.

Requires:

confirmation
reason

Effect:

login blocked
sessions revoked
trading blocked
payouts blocked
history retained

Restore requires reason/audit.

41. Accounts Page

Filters:

Display account ID
User
Purpose
Challenge model
Phase
Funded mode
Status
Size
Risk state
Balance range
Equity range
P&L range
Daily loss utilization
Max DD utilization
Created date
Expiry/date
Has open positions
Has pending orders
Has warning
Has breach
Has fraud flag

42. Account Table Columns

Core:

Account ID
User
Purpose
Model / Phase
Size
Status
Balance
Equity
Floating P&L
Daily Loss %
Max DD %
Target %
Open Positions
Pending Orders
Risk Status
Created

Optional:

Days Remaining
Consistency
Funded Mode
Scaling Level
Last Trade

43. Account Quick View

Display:

Account rule snapshot
Balance / equity
Daily reference
Daily floor
Max/static floor
Target
Consistency
Open positions
Pending orders
Warnings
Recent executions
Recent account events
Related challenge/funded lifecycle

44. Account Risk Visualization

Use a horizontal risk bar.

Example:

Daily Loss
Reference: $100,000
Current Equity: $99,100
Floor: $98,000
Used: 45%

Max/static drawdown:

Reference
Floor
Current Equity
Remaining buffer

Do not use decorative speedometers.

45. Accounts Charts

Useful charts:

Active accounts by model
Active accounts by size
Accounts by lifecycle state
Balance distribution
Drawdown utilization distribution
Open positions by symbol

All charts drill down to account list filters.

46. Trades Page

Primary purpose:

trade surveillance
execution inspection
technical dispute investigation

Filters:

Account
User
Purpose
Challenge model
Funded mode
Symbol
Side
Order type
Execution type
Open/closed
Profit/loss
P&L range
Lot range
Entry price range
Exit price range
Duration
Scalping classification
News-window classification
Date/time
Corrected flag
Provider reference

47. Trades Table

Columns:

Execution ID
User
Account
Symbol
Side
Volume
Order Type
Entry
Exit / Current
SL
TP
Realized P&L
Commission
Swap
Duration
Opened At
Closed At
Status
Flags

Optional:

Slippage
Spread
News Event
Scalping
Correction

48. Trade Quick View

Include:

Order request
Execution timeline
Provider quote evidence
Entry/exit bid-ask
Applied spread
Applied slippage
Commission
Swap
SL/TP history
Risk state at execution
Related warning/breach
Correction history
Support dispute

49. Trade Correction

No raw edit.

Verified technical correction uses:

Create Correction

Requires:

Original execution
Before
Proposed corrected effect
Reason
Evidence
Re-auth if financially material
Audit

50. Trading Exposure Page

Dedicated Market / Exposure view is recommended.

Show:

Open positions
Gross exposure by symbol
Long/short split
Open volume by symbol
Accounts exposed
Floating P&L by symbol
Largest account exposures

This is an operational read model.

It does not change risk rules.

51. Exposure Filters

Symbol
Asset class
Account purpose
Challenge model
Funded mode
Account size
Country
Long/short
P&L positive/negative

52. Exposure Charts

Recommended:

Exposure by symbol — horizontal bar
Long vs short — stacked bar
Floating P&L by symbol — bar
Exposure over time — line
Top account exposures — ranked bar/table

53. Risk Page

Show:

Account risk snapshots
Daily loss utilization
Trailing/static DD utilization
Consistency state
Scalping metrics
News events
Open-position count
Recent breaches
Engine risk health

54. Risk Filters

Purpose
Challenge model
Phase
Funded mode
Risk status
Daily loss utilization
Max DD utilization
Consistency %
Scalping %
Warning count
Breach reason
Symbol exposure
Created/activated date

55. Risk Quick Filters

>75% Daily Loss Used
>90% Daily Loss Used
>75% Max DD Used
>90% Max DD Used
Target Reached
Consistency Hold
Scalping Dilution Hold
Warnings Present
Breached Today

Threshold names are visual/query helpers; authoritative values come from domain state.

56. Risk Charts

Recommended:

Risk utilization distribution
Breaches over time
Breaches by rule
Warnings over time
Accounts near daily floor
Accounts near max/static floor
Consistency distribution
Scalping contribution distribution

57. Challenge Reviews

Queue columns:

User
Account ID
Model / Phase
Size
Target
Achieved Profit
Consistency
Scalping %
Warnings
Deadline
Review Age
Fraud Flag
Support Dispute

58. Challenge Review Filters

Model
Phase
Size
Review age
Consistency state
Scalping dilution state
Warning present
News flag
Fraud flag
Support dispute
Country
Profit %

Quick:

Oldest
Clean
Needs Attention
Fraud Flagged
Support Dispute
Consistency Hold
Scalping Hold

59. Challenge Review Screen

Sections:

Eligibility Summary
Target / P&L
Consistency
Scalping
Risk Timeline
Trade Timeline
News Evidence
Warnings
Technical Incidents
Support Disputes
Fraud Signals
Admin Notes

Actions:

APPROVE
HOLD
REJECT

Reason required where current business rules require it.

60. Challenge Review Evidence Panel

Each rule should show:

Rule
Required
Actual
Status
Evidence

Example:

Profit Target
Required: 7.5%
Actual: 8.1%
PASS

This reduces manual interpretation errors.

61. KYC Page

Queues:

SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED

Also provide historical views:

APPROVED
REJECTED

62. KYC Filters

Status
Country
Submitted date
Age
Document completeness
Duplicate identity flag
Fraud case
Funded activation waiting
Resubmission count

Quick:

New Today
Oldest Pending
Duplicate Identity
Waiting Funded Activation
Resubmissions

63. KYC Table

Columns:

User
Country
Status
Submitted
Age
Documents
Duplicate Identity
Fraud Indicator
Final Challenge
Reviewer State

64. KYC Review Layout

Recommended desktop layout:

Identity summary
        |
Documents viewer
        |
Submission metadata
        |
Duplicate/fraud signals
        |
Review history
        |
Action panel

Document viewing should not require downloading files locally.

65. KYC Actions

APPROVE
REJECT
REQUEST_RESUBMISSION

Use defined reasons/notes.

Show consequence before confirmation.

66. Payments Page

Views:

Awaiting
Confirming
Confirmed
Mismatch Review
Expired
Failed
Refunded

67. Payment Filters

Status
Asset
Network
Provider
Expected amount range
Received amount range
Mismatch type
Date
User
Challenge model
Account size
Provider reference
Refunded

Quick:

Mismatch Review
Confirming > Expected Time
Failed Today
Refunded
Large Payments

68. Payment Table

Columns:

Payment ID
User
Order
Challenge
Expected
Received
Asset
Network
Provider
Status
Detected
Confirmed
Mismatch

69. Payment Analytics

Charts:

Payments by status
Confirmed volume over time
Mismatch count over time
Payment volume by asset
Payment volume by network
Provider failure trend

70. Payment Mismatch Detail

Display:

Expected amount
Received amount
Difference
Asset
Network
Provider
Provider reference
Timestamps
Challenge order
User
Related refund

Admin decides explicitly according to current payment rules.

71. Refunds

Refund list filters:

Status
Payment
User
Amount
Asset
Network
Reason
Date
Provider

Refund action requires:

Payment
Amount
Asset/network
Reason category
Notes
Confirmation
Re-auth where required

72. Payout Queue

Columns:

Payout ID
User
Account
Funded Mode
Scaling Level
Requested
Eligible
Approved
Asset
Network
Age
SLA
KYC
Fraud
Status

73. Payout Filters

Status
Funded mode
Scaling level
Requested amount range
Eligible amount range
Asset
Network
Age
SLA status
KYC state
Fraud flag
Country
User
Account
Date
Has prior payout

Quick:

Needs Review
Near SLA
SLA Breach
Fraud Flagged
Scaling
Non-Scaling
Large Amount
First Payout

74. Payout Queue Summary

Top strip:

Pending Count
Requested Total
Eligible Total
Oldest Request
Near SLA
Fraud Flagged

75. Payout Detail

Display:

Account baseline
Current balance
Current equity
Risk floor
Open positions
Pending orders
Eligibility snapshot
Requested amount
Eligible amount
Immutable wallet
Network
Prior payouts
Fraud signals
Support disputes
Split
Expected trader amount
Firm share
Processing SLA
Ledger preview

76. Payout Decision Panel

Actions depend on state.

Decision panel should show:

Requested
Maximum Eligible
Admin Approved
Forfeited
Trader Receives
Firm Share
Network Fee Responsibility
Post-action account balance
Post-action risk state

No hidden financial consequence.

77. Payout Reduction

Admin can reduce, never increase.

UI:

Requested
Approved
Forfeited Difference

Require:

reason
confirmation

Display current forfeiture consequence clearly.

78. Payout Charts

Useful:

Payouts requested vs paid
Paid amount over time
Processing-time distribution
Payouts by funded mode
Payouts by asset/network
Forfeiture over time
Rejection reasons

79. Scaling Reviews

Queue columns:

Funded Account
User
Current Level
Current Size
Baseline
Qualifying Payout 1
Qualifying Payout 2
Review Age
Risk History
Fraud Flag
Support Flag

80. Scaling Review Filters

Level
Size
Review age
Risk history
Fraud flag
Support dispute
Country
First/second qualifying payout dates

81. Scaling Review Actions

APPROVE SCALE
HOLD
REJECT — CONTINUE
REJECT — BREACH

Preview consequence before confirmation.

82. Scaling Approval Preview

Current Size
New Size
Current Baseline
New Baseline
Current Level
New Level
Counter Reset
Static DD New Reference

Application calculates the allowed scale transition.

No arbitrary scale-size field in the normal action.

83. Finance / Ledger Page

Purpose:

inspect money movement
reconcile balances
understand platform economics

Views:

Ledger
Revenue
Payouts
Refunds
Affiliate Expense
Fees
Adjustments
Reconciliation

84. Ledger Filters

Entry type
Scope
User
Account
Payment
Payout
Affiliate
Competition
Amount range
Date
Reference
Correction/reversal

85. Ledger Table

Columns:

Ledger ID
Timestamp
Type
Scope
User
Account
Debit/Credit Effect
Amount
Currency
Reference
Source
Correction

Ledger is read-only in normal admin UI.

86. Finance Charts

Recommended:

Revenue over time
Revenue source mix
Payout outflow over time
Affiliate commission expense
Refund trend
Network fee expense
Net platform cash-flow view where source data supports it

Do not present simulation trading balances as real corporate cash.

87. Reconciliation Dashboard

Show:

Trading balance mismatches
Payment reconciliation issues
Payout reconciliation issues
Affiliate reconciliation issues
Scaling reconciliation issues
Outbox issues

Each item has:

entity
expected
actual
difference
last checked
status
open detail

88. Affiliates Page

Columns:

Affiliate
Code
Tier
Attributed Purchases
Tier Rate
Individual Override
Earned
Reversed
Paid
Available
Last Purchase

89. Affiliate Filters

Tier
Code
Override active
Attributed purchases range
Earned range
Available range
Payout status
Created date
Last attributed purchase

Quick:

Has Available Balance
Override Active
High Volume
No Recent Activity

Affiliate tier thresholds are governed by authoritative business rules, not this UI document.

90. Affiliate Detail

Tabs:

Overview
Codes
Attributed Purchases
Commissions
Reversals
Payouts
Audit

Charts:

Attributed purchases over time
Commission earned over time
Conversion by challenge model/size where available

91. Coupons Page

Columns:

Code
Type
Value
Active
Used
Limit
Expiry
Minimum Purchase
Models
Sizes
Created

Filters:

Active
Expired
Type
Usage remaining
Model
Size
100% discount

92. Coupon Analytics

Useful:

Redemptions over time
Discount amount over time
Revenue after discount
Top coupons by usage

93. Competitions Page

Views:

Draft
Registration Open
Waiting Start
Active
Finalizing
Completed
Cancelled

94. Competition Filters

Status
Start mode
Date
Participants
Ranking model
Reward type
Test/demo participants present

95. Competition Detail

Tabs:

Overview
Participants
Leaderboard
Rules
Risk
Prizes
Corrections
Audit

Analytics:

Registrations over time
Active participants
Final completion rate
DQ count
Top performance
Challenge purchases after competition where attribution exists

96. Fraud Center

Dedicated SUPER_ADMIN area.

Views:

Cases
Signals
Linked Accounts
Shared IPs
Shared Devices
Shared Wallets
Duplicate Identity
Suspicious Logins
Affiliate Patterns

97. Fraud Case Filters

Case status
Risk level
Signal type
Country
User
Account
Shared wallet
Shared device
Shared IP
KYC duplicate
Created date
Last activity

Quick:

New
High Risk
Payout Related
KYC Related
Multi-Account
Shared Wallet

98. Fraud Case Detail

Show:

Risk score
Underlying signals
Related users
Related accounts
IP/device timeline
Wallets
KYC signals
Affiliate links
Trading synchronization signals where available
Support cases
Admin notes
Disposition

Risk score is evidence prioritization, not definitive guilt.

99. Fraud Link Visualization

A relationship graph may be used for exploration.

Nodes:

User
Account
Device
IP
Wallet
Identity signal
Affiliate

Edges represent observed relationships only.

The UI must not imply that a link proves fraud.

100. Security Sessions

Filters:

User
Active/revoked
Device
IP
Country/approx location where available
Login date
Last activity
Suspicious flag

Actions:

Revoke session
Revoke all user sessions

Audit security actions.

101. Support Oversight

Admin can view:

Open tickets
Urgent tickets
Escalations
Agent workload
SLA
Categories
Customer disputes

Support agents remain separate identities.

102. Support Oversight Charts

Recommended:

Tickets created/resolved
Open backlog
SLA age distribution
Tickets by category
Tickets by priority
Escalations over time
Agent workload

No need to duplicate full support-agent workflow inside admin.

103. Transparency Admin

Show:

Automatic calculated value
Current displayed value
Override state
Data freshness
Last correction

Status:

AUTO
OVERRIDDEN

Override requires:

new display value
reason
optional expiry

Admin can revert.

104. Certificates

Certificate Number format: CERT-00000001, CERT-00000002...

Filters:
- User
- Type (CHALLENGE_PASSED | FUNDED_TRADER | PAYOUT | COMPETITION_ACHIEVEMENT)
- Source
- Generated date
- Status (ACTIVE | REVOKED)

Actions:
- Regenerate: Requires reason + audit; does NOT require fresh password/TOTP.
- Revoke: Requires reason + confirmation + fresh Admin password + fresh TOTP + audit.

Public certificate verification management: DISABLED at launch (no public verification page, API, or QR).

105. System Health

Show:
- API
- Engine
- Worker
- PostgreSQL
- Redis
- Market Feed
- Payment Provider (Plisio; historical BTCPay rows are read-only)
- Payout Provider (Separate - TBD)
- Email Provider (Resend - delivery/suppression status)
- Storage
- Economic Calendar
- Queue Depths

106. System Health Layout

Top:

Overall State
Current Platform Mode
Critical Alert Count
Last Incident

Service cards:

Status
Latency
Last success
Error rate
Last restart

Detailed metrics only where they are actually collected.

107. System Charts

Useful:

API latency
Error rate
Engine tick processing latency
Feed delay
Socket connections
Queue depth
DB pool utilization
Redis latency
Provider error rate

Charts should support:

1h
6h
24h
7d

where observability retention supports it.

108. Provider Operations

Dedicated Providers page is recommended.

List:

Market Data
Payments
Payouts
KYC
Email
Storage
Economic Calendar

For each:

Active adapter
Environment
Health
Last success
Failure rate
Last error
Capabilities

Never display raw secrets.

109. Audit Logs

Filters:

Actor
Action
Target type
Target ID
Date
Correlation ID
IP
Severity/category

Table:

Timestamp
Actor
Action
Target
Reason
IP
Correlation ID

Detail:

Before
After
Reason
Metadata
Related incident

No ordinary edit/delete.

110. Audit Quick Filters

Financial Actions
Payout Decisions
KYC Decisions
Challenge Reviews
Balance Adjustments
Emergency Controls
Platform Settings
Security Actions
Today

111. Activity Feed

Overview → Activity provides a chronological admin/system event feed.

Filter:

Admin action
Security event
Risk event
Payment
Payout
KYC
Challenge
System
Provider

This is not a replacement for immutable audit logs.

112. Platform Settings

Grouped settings:

Account Limits
Funded Allocation
Payout SLA
Country Denylist
Session Limit
Security Log Retention
Symbol Trading
Execution Overrides
Provider Selection
News Mappings
Feature Flags

Never create one giant untyped JSON settings editor.

113. Settings Search

Settings page should have:

Search settings

Example:

"session"
→ Maximum Active Sessions
→ Security Session Expiry
→ Security Log Retention

114. Settings Change UX

For each setting:

Current
Proposed
Impact
Reason
Save

Sensitive changes require re-auth according to RBAC/security rules.

Every persisted platform setting change is audited.

115. Platform Modes

Admin controls:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

Mode panel always displays:

Current mode
Changed by
Changed at
Reason

Transition requires confirmation/reason.

Critical transitions require re-auth.

116. Emergency Trading Controls

Separate controls.

Disable New Trading

Effect:

No new market orders
No new pending orders
No pending-order execution

Emergency Close All Positions

Require:

Recent admin authentication
2FA
Typed confirmation
Reason
Idempotency key
Visible scope/count preview
Audit

Never merge both controls.

117. Emergency Preview

Before action:

Current Open Positions
Affected Accounts
Pending Orders
Estimated Operation Scope
Feed Status
Engine Status

Do not fabricate expected P&L impact unless the system can compute it safely.

118. Alerts Center

Unified alerts may include:

System degradation
Feed stale
Provider failure
Payout SLA risk
Reconciliation mismatch
Fraud case
Queue backlog
Backup failure

Alert has:

Severity
Source
Created
Status
Open Detail
Acknowledge

Acknowledging an alert does not resolve the underlying condition.

119. Notification Preferences — Admin

SUPER_ADMIN may configure operational notification preferences where supported.

Examples:

critical system alerts
payout SLA alerts
provider degradation
backup failure

Do not allow disabling mandatory security logging/audit.

120. Bulk Actions

Bulk actions are allowed only when business-safe.

Potential safe examples:

Export selected
Add internal tag/note where supported
Mark informational alerts acknowledged

Do not add bulk:

Payout approval
KYC approval
Challenge pass approval
Balance adjustment
Emergency close
Refund

unless a later authoritative requirement explicitly allows it.

121. Row Actions

Common row actions should remain compact.

Example:

View
Quick View
Open User
Open Account
Open Audit

Sensitive actions should live inside the full detail context, not hidden in an ambiguous three-dot menu.

122. Export

Allow CSV export for selected operational lists where privacy permits.

Export should preserve:

Current filters
Visible/selected columns where useful
Sort metadata
Generated by
Generated at

Large export:

background job
→ audited
→ downloadable when ready

123. Export Safety

Sensitive data should be minimized.

Examples requiring careful handling:

KYC
Wallet
IP
Device
Security logs
Fraud links

Exports must respect the same authorization as interactive views.

124. Charts — General Interaction

Every chart supports where appropriate:

Hover tooltip
Legend toggle
Date range
Compare period
Drill-down
Download image only if useful
View underlying table

The default action should be:

View Data

not decorative export.

125. Chart Accessibility

Charts require:

Text title
Text summary
Accessible tooltip/legend
Underlying data table path
No color-only meaning

Profit/loss/status colors follow the Design System.

126. Chart Performance

Do not load raw millions of rows into browser charts.

Use:

server-side aggregates
read models
bounded date ranges
pagination

The browser is presentation-only.

127. Data Comparison

Metrics may optionally show:

absolute value
change
percentage change
comparison period

Example:

Payouts Paid
$84,000
+8.2% vs previous 30 days

If previous period is incomplete/unavailable, do not show misleading comparison.

128. Empty States

Operational empty states must explain meaning.

Example:

No payout reviews.

There are currently no payouts in UNDER_REVIEW.

Avoid celebratory/confetti UI in operational workflows.

129. Error States

Page-level data failure should show:

what failed
whether cached/stale data is displayed
retry
correlation ID where useful

Do not silently display zero when a query failed.

130. Loading States

Tables:

row-shaped skeleton

Charts:

chart-shaped skeleton

Do not block an entire admin screen because one independent widget is loading.

131. Realtime Data

Realtime updates are useful for:

System health
Feed health
Open positions
Queue counts
Payout status
Fraud alerts
Support escalations

Realtime data must not reorder a table aggressively while the admin is reviewing a row.

Recommended:

"12 new updates"
[Refresh]

for high-churn lists.

132. Detail Page Sticky Header

For long entity detail pages:

ID
Status
Key metric
Primary action
Back to filtered list

remain sticky.

133. Breadcrumbs

Example:

Users / #000000421 / Payouts / PO-000132

Breadcrumbs should reflect entity hierarchy.

134. Back-to-List State

When admin opens a detail from a filtered list and returns:

filters preserved
sort preserved
page/cursor preserved
scroll position restored where practical

This is important for high-volume review work.

135. Notes

Where admin notes are supported:

timestamp
author
text
related entity

Do not allow notes to overwrite audit/evidence.

136. Tags

Optional operational tags may be used for organization if implemented.

Examples:

VIP SUPPORT
TECHNICAL REVIEW
FOLLOW UP

Tags are not business-state transitions.

Do not use tags as a substitute for canonical status.

137. Admin Analytics Page

Analytics is cross-platform exploration.

Recommended sections:

Acquisition
Challenge Funnel
Trading
Funded
Payouts
KYC
Affiliates
Competitions
Support
Fraud
Operations

138. Acquisition Analytics

Where source data exists:

Registrations over time
Challenge purchases over time
Country mix
Affiliate attributed purchases
Coupon-attributed purchases

Do not invent marketing attribution beyond recorded data.

139. Challenge Analytics

Purchase → activation → pass → funded funnel
Pass rate by model
Pass rate by size
Failure reason distribution
Average time to review
Reset rate
Consistency hold count
Scalping dilution hold count

140. Funded Analytics

Active funded accounts
Scaling vs non-scaling mix
Funded size distribution
Funded breach rate
Scaling level distribution
Payout eligibility cycles

141. Trading Analytics — Admin

Cross-platform metrics:

Trade count
Open positions
Volume by symbol
P&L distribution
Holding duration
Long/short
Symbol exposure
Execution corrections

These are administrative analytics, separate from trader personal analytics.

142. KYC Analytics

Submissions
Approval rate
Rejection rate
Resubmission rate
Median review age
Duplicate identity flags
Funded accounts waiting on KYC

143. Affiliate Analytics

Attributed purchases
Commission expense
Tier distribution
Top affiliates
Refund reversals
Affiliate payout volume

144. Competition Analytics

Registrations
Active participants
Completion
DQ
Prize cost
Challenge conversions where recorded

145. Fraud Analytics

Open cases
New signals
Cases by type
Cases by risk
Shared wallet counts
Duplicate identity flags
Disposition trend

Do not display “fraud rate” unless its definition is explicitly documented.

146. Operations Analytics

Review queue size over time
Review age
Payout SLA
KYC review age
Challenge review age
Support SLA
Provider incidents
Reconciliation issues

147. Date/Time Handling

Admin displays local-friendly time but preserves canonical timestamps.

For risk/trading events also show broker-server time where needed.

Example:

UTC
Admin local time
Broker time

when investigating a daily-loss/news/trading dispute.

148. Money Display

Use:

Decimal-safe values
Currency/asset labels
Thousands separators
Tabular numerals

Never visually round a financial value in a way that changes operational meaning.

149. Large Amounts

Dashboard may compact display:

$1.24M

Tooltip/detail must expose exact value:

$1,243,821.42

150. Public IDs

Always display human IDs prominently.

Examples:

#000000001
1S000001
2S1P000001
F0000001

Internal opaque IDs may appear in technical/audit areas only when useful.

151. Privacy

Sensitive fields require deliberate placement.

Examples:

KYC documents
IP
Device
Wallet
Fraud links
Security history

Do not show these in broad dashboards unless required.

152. PII Masking

Where practical, sensitive values may be partially masked in lists.

Full value can require intentional detail view.

Example:

Wallet:
TQ8...9AV

Exact visibility must follow authorization/security policy.

153. Admin Security

Maintain:

Separate admin identity
Mandatory 2FA
Session expiry
IP/device logging
Suspicious-login logging
Active sessions
Logout all
Generic auth errors
Critical re-auth

154. Sensitive Action Levels

Tier 1

Normal confirmation

Tier 2

Confirmation
+ mandatory reason

Tier 3

Confirmation
+ reason
+ password/2FA re-auth

Tier 4

Typed confirmation
+ reason
+ re-auth
+ idempotent emergency job

155. No Direct Database Editor

Never provide:

Edit raw user row
Edit raw account balance
Edit payout wallet
Edit historical execution
Edit ledger entry
Delete audit record

Use domain-specific actions only.

156. Mobile / Small Screen

Admin is desktop-first.

On smaller screens:

navigation collapses
tables become scroll containers
quick view becomes full-screen sheet
charts stack vertically
critical actions remain explicit

Do not remove critical context merely to fit mobile.

157. Desktop Layout

Recommended:

Sidebar 240–280px
Main content flexible
Optional quick-view drawer 400–520px

Large data pages may use full-width mode.

158. Design System Alignment

Use the PropFirm Swiss/minimal design system.

Prefer:

grid
typography
borders
spacing
dense tables
restrained semantic colors

Avoid:

glowing cards
neon risk indicators
excess rounded panels
decorative 3D charts

159. Performance Requirements

Large lists use:

server-side filtering
cursor pagination
indexed queries
virtualized rendering where beneficial

Charts use aggregates/read models.

Global search must be indexed.

160. URL/Query Limits

Admin filters must never create unbounded expensive database queries.

Server validates:

page size
date range where necessary
sort field allowlist
filter field allowlist
export limits

161. Observability

Admin API requests include correlation IDs.

Critical admin actions log:

actor
action
target
reason
time
IP/device/session context
correlation ID
result

162. Acceptance Criteria — Daily Operations

SUPER_ADMIN can reach in 1–2 clicks:

Challenge reviews
KYC reviews
Payment mismatches
Payout reviews
Scaling reviews
Fraud alerts
System health
Emergency controls

163. Acceptance Criteria — Data Exploration

Every major list supports:

search
filters
sort
saved views
column management
quick view
full detail
back-to-list state

164. Acceptance Criteria — Charts

Major dashboards provide:

date range
clear metric
freshness
drill-down
underlying data view

No chart is decorative-only.

165. Acceptance Criteria — Safety

no direct DB-edit UX;

financial effects previewed;

payout wallet immutable;

trade corrections use compensating records;

critical actions require appropriate confirmation/re-auth;

fraud signals are not presented as definitive guilt;

emergency controls remain separate;

privileged actions are auditable.

166. Acceptance Criteria — Operational Clarity

Admin can answer quickly:

Which payouts need attention?
Which challenges are waiting review?
Which KYC cases are oldest?
Which accounts are closest to breach?
What is current trading exposure?
What provider is unhealthy?
Which fraud cases are highest priority?
What financial action changed an account?

without manually joining data from multiple pages.

167. Final Rule

The Admin Portal should behave like an operational intelligence console.

It must make:

large amounts of data
+
complex financial/trading relationships
+
review queues
+
high-risk actions

easy to understand without making them easy to misuse.

Optimize for:

Visibility
Filtering
Drill-down
Speed
Traceability
Safety

not for generic dashboard appearance.
