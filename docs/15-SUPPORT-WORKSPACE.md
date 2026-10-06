15 — Support Workspace

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current product/risk authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). New sales have one evaluation; retained multi-phase and scalping-hold examples describe historical contracts only.

Application: apps/support
Audience: Support Agents and authorized Support Supervisors
Authentication: Separate Support authentication/session surface
Authorization: Support permissions only — no SUPER_ADMIN powers
Primary layout: Three-pane operational workspace
Primary goal: Resolve customer issues quickly from one permission-safe workspace while preserving ownership, evidence, privacy, SLA visibility and escalation boundaries.

1. Support Workspace Mission

The Support Workspace is not an admin portal.

It exists to help authorized support staff:

Find the customer
Understand the issue
See relevant account context
See evidence
Reply accurately
Own the conversation
Escalate when authority is required
Resolve the case
Preserve history

Support must not need access to unrestricted Admin controls to answer normal customer questions.

2. Core Principles

The workspace must optimize for:

Fast triage
One-screen context
Clear ownership
Low duplicate-reply risk
Easy filtering
Easy search
Evidence-first investigation
Privacy
Escalation instead of unauthorized action
Durable conversation history
SLA visibility

3. Support Is a Separate Security Surface

Support uses:

apps/support

with a separate login/session/JWT trust domain defined in 07-AUTH-SECURITY.md.

Support credentials must not authorize:

/admin/*

or privileged financial/system operations.

4. Support Is Not SUPER_ADMIN

Support cannot:

approve/reject KYC
approve/reject challenge phases
approve/reject payouts
mark payouts paid
change funded mode
approve scaling
change balances
correct executions
change platform mode
run emergency close-all
change provider settings
change risk rules
change financial ledger
suspend users unless later explicitly permitted

When authority is required:

Escalate
→ SUPER_ADMIN

5. Support Roles / Permission Model

Launch support identity:

SUPPORT_AGENT

Optional permission bundle:

SUPPORT_SUPERVISOR

may allow operational overrides such as:

reassign ticket
override ownership lock
manage queues
manage canned replies
view team workload

This does not create Admin financial authority.

6. Primary Routes

Recommended:

/support-agent/login

/workspace
/tickets
/live-chat
/analytics
/agents
/settings

Exact URL prefix may differ by app routing.

7. Navigation

Recommended primary navigation:

Workspace
Tickets
Live Chat
Analytics
Agents
Settings

Optional compact items:

Search
My Work
Escalations

8. Workspace Philosophy

/workspace is the main daily operating screen.

An agent should be able to complete most cases without leaving it.

The screen combines:

Queue navigation
Ticket list
Conversation
Customer context
Issue evidence
Actions

9. Three-Pane Layout

Desktop:

┌──────────────────┬──────────────────────────────┬─────────────────────────┐
│ Queue / Tickets  │ Conversation                 │ Customer / Issue Context│
│                  │                              │                         │
│ Search           │ Thread                       │ Identity                │
│ Filters          │ Attachments                  │ Accounts                │
│ Saved Views      │ Internal Notes               │ Challenge / Funded      │
│ Ticket List      │ Reply Composer               │ Trades / Risk           │
│                  │                              │ Payment / Payout        │
│                  │                              │ KYC / Competition       │
│                  │                              │ Prior Tickets           │
└──────────────────┴──────────────────────────────┴─────────────────────────┘

10. Pane Resizing

Desktop may allow:

resize left pane
resize right pane
collapse context pane

Remember preference per support user.

Do not allow layout customization to hide critical ticket identity/ownership permanently.

11. Compact Laptop Layout

At narrower desktop/laptop widths:

Left queue pane collapsible
Center conversation primary
Right context as toggleable drawer

No full-page horizontal overflow.

12. Tablet / Small Screen

Support is desktop-first.

For tablet/small screens:

Queue → ticket list
Ticket → full conversation
Context → drawer/sheet

Critical ownership/status remains visible.

13. Global Support Header

Persistent top bar:

Global Search
Current Queue
My Open Ticket Count
Urgent Count
Escalated Count
Presence
Profile

Optional:

SLA at risk count

14. Global Search

Support should search across permission-safe support resources by:

Ticket ID
User display ID
Name
Email
Phone
Trading account display ID
Challenge ID
Trade / execution ID
Order ID
Payment ID
Payout ID
Competition ID

15. Search Results

Return typed results.

Example:

TICKETS
TK-001245 — Trading dispute

USERS
#000000421 — Naveen MK

ACCOUNTS
2S1P000421 — ACTIVE

PAYOUTS
PO-000132 — UNDER_REVIEW

Selecting a non-ticket entity should open related tickets/customer context, not unrestricted Admin detail.

16. Search Permission Scope

Search must never reveal:

other-user fraud links
private KYC documents
provider secrets
Admin-only notes
raw wallet linkage
Admin audit details

unless explicitly permitted for the support role.

17. Keyboard Search

Recommended shortcut:

Ctrl/Cmd + K

Search suggestions may include:

recent tickets
recent customers
recent searches

18. Queue System

Default queues:

Unassigned
My
Team
Waiting
Escalated
Urgent
Resolved

19. Recommended Additional System Views

Useful system views:

New
SLA At Risk
Overdue
Trading Disputes
Payout Issues
Payment Issues
KYC Resubmission
High Priority
Recently Reopened

These are views over ticket data, not new ticket states.

20. Queue Counts

Each queue should show live/near-live count.

Example:

Unassigned      24
My              11
Urgent           3
SLA At Risk      5
Escalated        4

21. Queue Aging

Queue header should expose:

ticket count
oldest age
median age where useful
SLA at risk count
overdue count

22. Queue Sort

Support:

Oldest
Newest
Highest Priority
Nearest SLA
Recently Updated

Optional:

Oldest Customer Reply

23. Queue Filters

Common filters:

Status
Priority
Category
Owner
Team
SLA State
Created Date
Last Updated
Waiting State
Has Attachment
Has Internal Note
Escalated
Reopened
User
Account
Country

24. Issue-Specific Filters

Trading:

Symbol
Challenge/Funded
Has Trade Link
Has Risk Event

Payout:

Payout Status
SLA State
Funded Mode
Asset
Network

Payment:

Payment Status
Asset
Network
Mismatch

KYC:

KYC Status
Resubmission Required

25. Quick Filters

One-click examples:

Unread Customer Reply
Unassigned
Urgent
SLA < 1h
Overdue
Escalated
Waiting on Customer
Waiting on Internal Team
Reopened

26. Advanced Filters

More Filters may combine bounded conditions.

Example:

Category = PAYOUT
AND
Status != RESOLVED
AND
SLA State IN [AT_RISK, OVERDUE]
AND
Owner = ME

Initial implementation should prioritize simple AND logic.

27. Filter Chips

Active filters appear as removable chips.

Example:

Category: Trading
Priority: Urgent
Owner: Me
SLA: At Risk

28. Saved Views

Agents may save personal views:

My Urgent Trading Cases
Payout Follow-Ups
Waiting on Customers
KYC Resubmissions

Saved view may contain:

filters
sort
queue
visible ticket columns
density

29. Team Saved Views

Authorized Support Supervisor may create shared team views.

Example:

Trading Ops — SLA Risk
Payments — Mismatch Cases
Payouts — Older Than 12h

30. URL State

Queue/filter state should be reflected in URL where safe.

Example:

/workspace?queue=my&category=TRADING&priority=URGENT

Do not place customer-sensitive free text in URL unnecessarily.

31. Ticket List

Ticket-list row should make triage easy.

Show:

Ticket ID
Customer
Subject
Category
Priority
Status
Owner
Last Message Preview
Last Updated
Age
SLA State
Unread

32. Ticket Row Indicators

Compact indicators:

Attachment
Internal Note
Escalated
Reopened
Customer Waiting
Agent Waiting
Fraud/Admin Review

Do not overload with icons without labels/tooltips.

33. Ticket Density

Offer:

Comfortable
Compact
Dense

Default:

Compact

34. Ticket Preview

Hover/click may show preview:

customer identity
latest message
related account
current owner
priority
SLA

Avoid loading large context until ticket selected.

35. Ticket Categories

Canonical:

Trading
Challenge
Account
KYC
Payout
Payment
Competition
Technical
General

36. Ticket Priorities

Canonical:

Low
Normal
High
Urgent

Priority affects:

queue ordering
SLA presentation
alerts

It does not grant extra business authority.

37. Ticket Status Model

Canonical durable lifecycle states:

NEW
OPEN
WAITING_ON_CUSTOMER
WAITING_INTERNAL
ESCALATED
RESOLVED
CLOSED

Exact canonical enum must remain aligned with Domain/API contracts.

There is no durable `REOPENED`, `UNASSIGNED`, `CLAIMED` or `IN_PROGRESS` ticket status. Those
concepts are workflow/ownership projections. Claim changes only `NEW` to `OPEN`; release, transfer,
reassign and override preserve status. Escalation changes status to `ESCALATED` without changing
ownership, resolve changes status to `RESOLVED`, and reopen changes `RESOLVED` or `CLOSED` to
`OPEN`.

38. Ownership State

Ownership is separate from ticket status.

Conceptual:

UNASSIGNED
OWNED

Claim creates ownership.

Release removes ownership.

39. Ownership Flow

NEW
→ UNASSIGNED
→ CLAIM
→ OWNED / IN_PROGRESS

Actions:

Claim
Release
Transfer
Reassign
Escalate
Resolve
Reopen

40. Claim Concurrency

Claim must be atomic.

If two agents attempt claim simultaneously:

exactly one succeeds

Loser receives:

TICKET_ALREADY_CLAIMED

with current owner.

41. Ownership Lock

Only current owner may send normal customer-facing reply unless authorized supervisor override exists.

Non-owner may:

view
add internal note if permission allows
request transfer
escalate according to permission

42. Ownership Override

Authorized supervisor override must:

show current owner
require explicit reassign/override action
record actor
record timestamp
record reason where appropriate
audit

No silent steal.

43. Simultaneous Reply Protection

UI should show:

Owner: Agent A
Agent B viewing
Agent A typing

When possible.

Prevent duplicate customer-facing replies.

44. Composer Lock

If ownership changes while another agent has composer open:

disable Send
show ownership changed
preserve draft locally if safe

Do not send under stale ownership.

45. Agent Presence

Ephemeral states:

ONLINE
AWAY
OFFLINE

Presence is not durable ticket history.

46. Agent Ticket Presence

Per selected ticket, show optional:

Agent A viewing
Agent B viewing
Agent C typing

These signals are ephemeral.

47. Center Conversation Pane

Include:

Ticket header
Ownership
Status
Priority
SLA
Conversation thread
Attachments
Internal notes
System events
Reply composer
Canned replies
Actions

48. Ticket Header

Persistent:

Ticket ID
Subject
Category
Priority
Status
Owner
Customer
SLA
Created

49. Conversation Timeline

Timeline item types:

Customer Message
Agent Reply
Internal Note
System Event
Ownership Change
Status Change
Escalation
Attachment

50. Message Rendering

Each message:

Sender
Role
Timestamp
Content
Attachments
Delivery state where supported
Read state where supported

51. Message Ordering

Use durable server timestamp/sequence.

Do not rely solely on browser arrival order.

52. Message Pagination

Long threads use:

cursor pagination

Load recent messages first.

Load older history upward.

53. New Message While Viewing

If ticket is at latest message:

append normally

If agent is reading old history:

show "New messages"

Do not forcibly jump scroll.

54. Customer Read State

Where supported, show:

Sent
Delivered
Read

Do not fabricate delivery/read state if transport does not support it.

55. Internal Notes

Internal notes are never visible to customer.

Store:

author
timestamp
content
related entity where useful

56. Internal Note Styling

Use clearly distinct treatment:

INTERNAL NOTE

Never rely on subtle color alone.

57. Internal Note Safety

Before posting:

composer mode must clearly say Internal Note

Switching from note to customer reply must be obvious.

This prevents accidental disclosure.

58. Reply Composer

Features:

plain/structured text
attachments
canned reply insertion
entity deep-link helper where appropriate
draft
send

Do not automatically include sensitive context in customer message.

59. Draft Autosave

Optional:

local/server draft

Draft must be scoped to:

agent
ticket

and should not be customer-visible.

60. Draft and Ownership Change

If ticket is transferred:

do not expose previous agent's unsent private draft automatically

unless team policy explicitly supports shared drafts.

61. Canned Replies

Organize by:

Category
Team
Language if localization added

Examples:

Payment pending
Payout under review
KYC resubmission
Challenge rule explanation
Trade dispute received
Account access
Competition result
Technical troubleshooting

62. Canned Reply Variables

Optional safe placeholders:

{{customerFirstName}}
{{ticketId}}
{{accountDisplayId}}
{{payoutStatus}}

Only use permission-safe live fields.

63. Canned Reply Preview

Before insertion/send:

render actual resolved text

Never send unresolved template placeholders.

64. Canned Reply Truth Rule

Canned replies cannot override live facts.

Example forbidden:

"Your payout will be paid within 24 hours."

when current configured SLA/status does not guarantee it.

65. Canned Reply Management

Authorized supervisor may:

create
edit
archive
organize

templates.

Changes should be auditable where operationally important.

66. Attachments

Support attachments require:

safe content-type allowlist
size limits
private object storage
authorization
malware scanning when available
generated safe object key

67. Never Execute Attachments

Never:

execute
render active script
trust file extension
serve executable content inline

68. Attachment Preview

Safe previews may exist for:

images
PDF
plain text

according to storage/security policy.

Unsupported files require safe download.

69. Attachment Metadata

Show:

filename
type
size
uploaded by
uploaded at
scan state where available

70. Right Customer Context Panel

The right pane must answer:

Who is this?
Which account?
What is happening?
What recent event matters?
What can support safely see?
Where can I drill down?

71. Customer Identity Card

Show:

User display ID
Name
Email
Country
Account status
KYC status
Created date

Optional:

last login

if permission allows and relevant.

72. Customer Status Indicators

Possible:

ACTIVE
SUSPENDED
ADMIN REVIEW
KYC REQUIRED
FUNDED

Use text + semantic styling.

73. Customer Quick Actions

Safe actions only:

Copy User ID
Open Accounts
Open Prior Tickets
Create Linked Ticket
Escalate

No hidden Admin actions.

74. Account Context

Show related accounts:

Public Account ID
Purpose
Model / Phase
Size
Status
Balance
Equity
P&L
Risk summary

Support visibility must be permission-safe.

75. Account Selector in Context

If customer has multiple accounts:

search
filter active/funded/challenge/competition
select account

Issue-linked account should be selected automatically.

76. Account Risk Summary

Support may see:

Daily Reference
Daily Floor
Current Equity
Maximum/Static Floor
Remaining Buffer
Warnings
Breach state

for issue explanation.

Support cannot change values.

77. Account Timeline

Useful chronological items:

Challenge activated
Trade opened
Warning
Target reached
Admin review
Failed
Reset
Funded activated
Payout requested
Payout paid
Scaling review

78. Related Entities

Context panel may link:

Challenge
Funded Account
Trade
Order
Payment
Payout
KYC Case
Competition
Certificate
Prior Ticket

79. Deep Links

Deep links should remain within support-authorized surfaces.

If a link points into Admin application, only users with separate Admin authentication should be able to access it.

Support token must not become Admin token.

80. Data Minimization

Support should not see by default:

full KYC documents
password/security secrets
JWT/session secrets
other users linked by fraud analysis
shared-wallet identities
provider secrets
Admin-only financial controls
full Admin audit metadata
TOTP information

81. Masked Sensitive Values

Examples:

Wallet: TQ8...9AV
Phone: +91 ******1234 where policy requires

Do not over-mask fields necessary to perform support duties.

82. Fraud-Sensitive Context

Support may see only high-level state such as:

Administrative review in progress

when needed.

Do not expose:

fraud score
linked users
shared devices
shared wallet owner identities
investigation strategy

83. Fraud Escalation

If case appears fraud/security related:

add internal note
→ escalate
→ SUPER_ADMIN / appropriate review

Support should not tell customer internal fraud-detection details.

84. Trading Dispute Workspace

Trading disputes require a dedicated evidence view.

Primary goal:

reconstruct what happened
without manually searching multiple systems

85. Trading Dispute Summary

Show:

Account ID
Order ID
Trade/Execution ID
Symbol
Side
Volume
Order Type
Position ID
Entry
Exit / Current Mark
SL
TP
Gross P&L
Commission
Swap
Net P&L
Opened At
Closed At
Duration

86. Execution Evidence

Permission-safe support evidence may include:

Provider Bid
Provider Ask
Effective Bid
Effective Ask
Spread Markup
Slippage Category
Applied Slippage
Fill Price
Execution Timestamp
Provider/Feed Timestamp

87. Trading Timeline

Render:

Market Tick / Feed
→ Command / Order
→ Trigger
→ Execution
→ Position State
→ P&L
→ Risk Evaluation
→ Account Event

with timestamps.

88. Trading Timeline Time Modes

Where relevant, allow:

UTC
Broker Time
Support Agent Local Time

Broker time is important for:

daily reset
news restriction
trade timing

89. Quote Evidence

For disputed execution, show only bounded relevant quote evidence around the event.

Do not dump millions of ticks.

Example:

T-2s
T-1s
Execution tick
T+1s
T+2s

where data retention supports it.

90. Feed Health Evidence

Show:

Feed State
Last Fresh Tick
Stale/Disconnect interval
Recovery timestamp

when dispute overlaps a feed incident.

91. Order Request Evidence

Show normalized authoritative request:

Order Type
Side
Requested Volume
Requested Trigger
Requested SL/TP
Command Timestamp
Client Command ID

Do not expose secret transport headers.

92. Execution Cost Breakdown

Show:

Base executable side
Spread/markup
Slippage
Commission
Swap
Final fill

This should help explain why chart visual price may differ from fill.

93. Risk-at-Execution Panel

At disputed time show:

Balance
Equity
Daily Reference
Daily Floor
Trailing/Static Reference
Trailing/Static Floor
Open Position Count
Warning state

where evidence exists.

94. Breach Evidence

If dispute caused/overlapped breach, show:

Breach type
Threshold
Equity
Timestamp
Related quote
Positions closed
Pending orders cancelled
Final account state

Support cannot reverse it.

95. Trading Technical Incident Link

If there was a known platform incident:

Incident reference
Affected interval
Current resolution status

may be visible to support.

Do not expose internal security-sensitive incident data unnecessarily.

96. Trading Dispute Actions

Support may:

Reply
Add Internal Note
Tag
Escalate
Link Trade
Link Incident
Resolve after explanation

Support may not:

edit fill
edit P&L
change risk floor
restore account
apply compensation

97. Escalating Trading Correction Request

When evidence suggests a verified technical issue:

Create/attach escalation
→ include trade IDs
→ include evidence
→ explain customer claim
→ SUPER_ADMIN review

Any correction uses Admin/domain compensating workflow.

98. Challenge Support View

Show:

Challenge model
Size
Phase
Phase status
Start
Deadline
Profit Target
Current Net Profit
Consistency
Scalping Contribution
Daily Loss
Trailing Max DD
Warnings
News events
Review state
Reset eligibility/price where customer-safe

99. Challenge Completion Holds

Support must distinguish:

Target not reached
Consistency hold
Scalping dilution hold
Pending Admin Review
Failed
Expired

Do not tell a customer that a scalping dilution hold is a failure.

100. Consistency Explanation

Show:

Highest Profitable Day
Total Net Profit
Current %
Required <= purchased limit (40% v2; 50% v1)
Required Total Profit

Support should use server values, not recalculate manually.

101. Scalping Explanation

Current rule:

<5 minutes = scalping

At target eligibility:

Historical scalping contract only: scalping profit contribution >20%
→ completion hold
→ trader continues
→ no automatic scalping-only failure

Support should see:

current contribution %
threshold
hold state

102. Challenge Daily Loss Support

Show:

Daily Reference
Daily Floor
Current/Relevant Equity
Broker Day
Reference Source
Reset Time

For Day 1, source may be:

STARTING_BALANCE

103. Challenge Review

Show:

Eligibility summary
Submitted for review
Admin decision
Reason safe for support/customer
Held/rejected status

Support cannot approve/hold/reject.

104. Challenge Reset Support

Show:

Reset eligibility
Current failed phase
Reset count
Calculated reset price
Prior reset history

Support cannot arbitrarily change/reset price.

Free compensation reset requires Admin authority.

105. Funded Support View

Show:

Funded Account ID
Mode
Size
Status
Balance
Equity
Static DD Reference
Static DD Floor
Payoutable Profit
Scaling Level if applicable
Payout status

106. Funded Mode Support

Display:

NON_SCALING
or
SCALING

Support must not offer mode switching after immutable selection.

107. Non-Scaling Funded Support

Show:

Original baseline
Static DD floor
Payoutable profit
Last payout
Reset eligibility after failure

Normal payout does not reset static DD reference.

108. Scaling Funded Support

Show:

Current level
Current size
Baseline
Target Equity
Current Equity
Qualifying payout cycle count
Lock state
Scaling review state

109. Scaling Target Support

Current target:

Equity >= Baseline × 1.02

When reached, support may see:

Target reached
Trading locked
Pending orders cancelled
Position settlement state
Qualifying gross
Payout state

110. Scaling Payout Explanation

Show customer-safe split:

Qualifying Gross
Trader Share
Firm Share
Scaling Level
Cycle Count

according to current authoritative funded rules.

111. Payout Support View

Show:

Payout ID
Funded Account
Requested Amount
Approved Amount where available
Status
Age
Configured SLA
SLA State
Asset
Network
Masked Wallet
Review State
Paid Date
Certificate

112. Payout State Timeline

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Alternative terminal:

REJECTED
CANCELLED

Show timestamps.

113. Payout SLA

Support SLA and Payout SLA are different.

Payout support view uses configured product payout SLA.

Do not promise:

24h
48h
72h

unless current platform configuration says so.

114. Payout Destination

Support sees:

asset
network
masked wallet

Full wallet only if support permission/business need explicitly allows it.

Never allow Support to edit destination.

115. Payout TXID

Trader-facing product does not expose payout TXID.

Support should also not see/display it unless a specific operational permission later requires it.

116. Payout Decision Authority

Support cannot:

Approve
Reject
Reduce
Cancel
Mark Processing
Mark Paid
Send Provider Transfer

Escalate when customer disputes a decision.

117. Payout Rejection Support

Show trader-safe:

status
reason
profit treatment where customer-facing
next allowed step

Do not expose internal fraud notes.

118. Payment Support View

Show:

Payment ID
Challenge Order
Expected Amount
Received Amount
Asset
Network
Status
Detected At
Confirmed At
Mismatch State
Provider-safe reference where permitted

119. Payment Statuses

Support normalized states:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

120. Payment Confirmation Support

Do not tell customer a universal required blockchain confirmation count.

Provider finality is provider-defined.

Show current normalized state.

121. Payment Mismatch Support

For under/overpayment:

Expected
Received
Difference
MISMATCH_REVIEW

Support cannot auto-credit/refund/accept.

Escalate to Admin review.

122. Refund Support

Show:

Refund status
Amount
Asset/network
Reason safe for customer
Created
Completed

Support cannot initiate arbitrary refund unless later permission explicitly exists.

123. KYC Support View

Show:

NOT_REQUIRED
REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

124. KYC Resubmission Support

If resubmission required:

show customer-safe reason
show affected document/field
show next action

125. KYC Data Minimization

Support should normally see:

status
submission date
review state
resubmission reason
document-type completion

not:

full ID image
full selfie
full proof-of-address image
identity-match signals
duplicate-identity linked users

126. KYC Decision Authority

Support cannot:

Approve
Reject
Request Resubmission

unless product/security model is explicitly changed.

127. KYC Escalation

For unresolved case:

Add internal note
→ Escalate
→ SUPER_ADMIN KYC review

128. Account Access / Security Support

Support may view limited session/security facts only if permission allows.

Examples:

Account active/suspended
Email verified
Active session count
Recent security notification exists

Do not expose:

JWT
refresh token
password hash
TOTP secret
raw fraud device graph

129. Account Suspension Support

If user is suspended, support may see:

Account Suspended

plus trader-safe reason if defined.

Support cannot unsuspend unless explicitly granted in future policy.

130. Affiliate Support View

Where needed, show:

Affiliate active
Affiliate code
Current tier/rate
Attributed purchases
Commission status
Affiliate payout status

131. Affiliate Self-Referral

Self-referral is allowed under current rules.

Support must not tell a trader that use of their own affiliate code is inherently prohibited.

132. Affiliate Code Issues

Support may help with:

code not accepted
code availability
attribution missing
commission pending
payout status

Any manual attribution/commission correction requires Admin/finance workflow.

133. Coupon Support

Show:

Code
Validity at order time where recorded
Applied discount
Final paid amount
Usage outcome

Support cannot retroactively mutate consumed coupon history.

134. Competition Support View

Show:

Competition
Status
Registration
Competition account
Rank
Performance metric
Risk state
Prize state
Disqualification state

135. Competition Test Participants

Support must recognize:

TEST
DEMO
SIMULATION

participants are non-real and excluded from real prizes.

Do not present them as genuine trader activity.

136. Competition Dispute

Provide:

ranking metric
relevant trades
risk events
DQ reason
correction history
finalization status

Support cannot manually alter leaderboard.

137. Certificate Support

Show:

Certificate Type
Source
Generated At
Availability

Support may guide download.

No public verification workflow at launch.

138. Technical Support View

For technical issues show permission-safe:

Browser/app context
Recent API request IDs supplied by customer/app
Feed state
Known platform incident
Relevant client error code
Recent failed operation

139. Correlation / Request ID

Support should be able to search a safe request/correlation ID when available.

This reduces dependence on screenshots.

140. Error Code Knowledge

Support UI may map stable API error codes to:

customer-safe explanation
recommended troubleshooting
escalation requirement

Examples:

FEED_UNAVAILABLE
INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
PAYOUT_NOT_ELIGIBLE
SESSION_REVOKED

141. Error Explanation Safety

Knowledge text must not imply a different business rule than current server behavior.

Use versioned/manageable support knowledge.

142. Live Chat

Live Chat may share the ticket backend.

A live chat session should either:

create a ticket
or
attach to existing ticket

so durable history is preserved.

143. Live Chat Queue

Possible views:

Waiting Chats
My Chats
Active Chats
Ended Chats

144. Live Chat Claim

Same concurrency-safe ownership rules as tickets.

145. Live Chat Transfer

Agent may transfer to:

team
specific agent
supervisor

according to permissions.

Conversation history moves with the ticket/chat.

146. Live Chat End

Ending chat does not necessarily resolve the support ticket.

Agent chooses:

Resolve
Keep Open
Waiting on Customer
Escalate

147. Realtime Support Model

Socket rooms per ticket.

Realtime:

new message
typing
ownership
presence
read state
ticket status
priority
escalation

148. Durable vs Ephemeral

Durable:

messages
internal notes
ownership history
status
priority
category
escalation
resolution

Ephemeral:

typing
presence
viewing

149. Realtime Reconnect

On reconnect:

load latest ticket snapshot/messages
→ establish sequence
→ resume events

Do not assume every socket event was received.

150. New Ticket Notification

When relevant:

queue count updates
new-ticket indicator
sound only if preference/priority allows

Avoid constant disruptive sound.

151. Ticket SLA Model

Track:

First Response SLA
Next Response SLA
Resolution SLA
Waiting Time

152. Waiting-State SLA

When ticket waits on customer or internal team, whether SLA pauses or continues must be explicitly configurable.

Do not invent pause behavior in frontend.

153. SLA States

Recommended presentation:

ON_TRACK
AT_RISK
OVERDUE
PAUSED
NOT_APPLICABLE

Exact canonical enum may differ.

154. SLA Countdown

Show:

2h 14m remaining

or:

Overdue by 43m

based on server-calculated SLA.

155. SLA At-Risk Threshold

Operational threshold may be configurable.

Example:

remaining time <= 20%

but do not hardcode this as product rule without configuration.

156. Payout SLA Separation

Never mix:

Support ticket response SLA

with:

Payout processing SLA

They are different metrics.

157. Escalation

Escalation is used when:

Support lacks authority
Technical correction may be needed
Payout decision disputed
KYC decision disputed
Challenge review disputed
Fraud/security review required
Provider/system incident suspected
SLA risk needs supervisor attention

158. Escalation Target

Possible:

SUPER_ADMIN
Support Supervisor
Trading Ops
Payments
Payouts
KYC
Technical
Competition Ops

Teams are operational groups, not Admin roles.

159. Escalation Request

Require:

reason
summary
related entities
evidence links
priority

160. Escalation Handoff Template

Recommended fields:

Customer issue
What support verified
Relevant IDs
Relevant timeline
Expected vs actual
Evidence
What authority/action is required

161. Escalation State

Ticket remains:

ESCALATED

with visible:

target
created by
created at
status

162. Escalation Resolution

When internal escalation completes:

result recorded
→ agent notified
→ ticket returns to owned/open or resolves

depending workflow.

163. Teams

Possible launch teams:

General
Trading Ops
Payments
Payouts
KYC
Technical
Competitions

164. Teams Are Operational

Team membership does not automatically grant:

Admin
financial approval
KYC decision
risk override

165. Agent Directory

/agents may show:

Agent
Team
Presence
Assigned Open
Urgent
Waiting
SLA Risk
Average Response

based on permission.

166. Agent Workload

Useful measures:

Assigned Open
Unassigned claimed today
Urgent open
Waiting
Escalated
First-response SLA attainment

Do not reduce performance evaluation to one opaque score.

167. Supervisor Workload View

Authorized supervisor may:

filter by team
sort by open workload
see SLA risk
reassign operationally

No Admin business authority.

168. Ticket Tags

Operational tags may help organization.

Examples:

FOLLOW_UP
TECHNICAL_REVIEW
PAYMENT_PROVIDER
TRADING_DISPUTE
VIP_SUPPORT

Tags are not ticket status.

169. Tags vs Fraud Labels

Do not let support create tags that imply confirmed fraud without appropriate authority.

170. Ticket Merge

Optional future/advanced feature:

merge duplicate support tickets

If implemented:

preserve all messages;

preserve original ticket IDs;

create merge audit event;

avoid losing attachments/notes.

Do not implement silently unless API/domain supports it.

171. Related Tickets

Right panel should show:

Open tickets
Recent resolved tickets
Same issue category

for the same user.

Do not show unrelated users.

172. Duplicate Issue Detection

UI may suggest:

Possible duplicate ticket

based on same user/entity/topic.

Agent decides.

No automatic merge by default.

173. Customer History Summary

Useful summary:

Total Tickets
Open
Resolved
Last Ticket
Most Common Category

No “difficult customer” scoring.

174. Resolution

Resolve action should require:

resolution category
optional/required note based on policy

175. Resolution Categories

Examples:

Answered
Issue Resolved
Customer Action Required
Escalation Completed
Duplicate
No Further Action

Exact categories configurable.

176. Resolution Summary

Before resolve, agent should be able to enter:

customer-facing final message
internal resolution summary

These are separate.

177. Reopen

Ticket may reopen when:

customer replies
agent/supervisor manually reopens

according to workflow.

178. Reopen Audit

Record:

previous resolved timestamp
reopened by
reason/event
reopened at

179. Waiting on Customer

When waiting:

status = WAITING_ON_CUSTOMER

UI should clearly identify:

last agent reply
time waiting
SLA behavior

180. Waiting Internal

For internal dependency:

WAITING_INTERNAL

Show:

team/escalation
age
owner

181. Auto-Close

Do not introduce automatic ticket closure after inactivity unless explicitly configured and documented.

182. Bulk Actions

Keep bulk support actions limited.

Potential:

assign queue/team
add safe tag
change priority where permission allows

Do not bulk:

send customer replies
resolve sensitive disputes
escalate financial decisions

without explicit later approval.

183. Ticket Export

Support export is not required by default.

If later enabled:

permission-scoped
PII-minimized
audited

184. Support Analytics

/analytics should include:

Ticket volume
New vs resolved
Open backlog
First-response time
Next-response time
Resolution time
SLA attainment
Category
Priority
Escalations
Reopens
Agent workload
Team workload
Live-chat volume

CSAT only if later enabled.

185. Analytics Date Range

Support:

Today
Yesterday
7D
30D
90D
MTD
Custom

186. Analytics Filters

Team
Agent
Category
Priority
Channel
Status
Escalated

187. Ticket Volume Chart

Line/bar:

Created
Resolved
Reopened

188. Backlog Chart

Show:

Open ticket count over time

Optionally split by:

priority
category
team

189. SLA Chart

Useful:

On Track
At Risk
Overdue

or attainment percentage by period.

190. Response-Time Distribution

Prefer distribution/buckets over only average.

Example:

<15m
15–30m
30–60m
1–4h
4h+

Exact buckets configurable.

191. Category Analytics

Show:

Trading
Challenge
Account
KYC
Payout
Payment
Competition
Technical
General

with:

volume
resolution time
escalation rate

192. Escalation Analytics

Show:

Escalations over time
By category
By target team
Average time waiting

193. Agent Analytics Safety

Analytics should support operations and staffing.

Avoid opaque “agent quality scores” without clearly defined measures.

194. Charts Drill-Down

Click chart segment:

→ open Tickets
→ matching filters applied

Example:

Payout tickets overdue today

195. Underlying Data

Every critical chart should provide:

View Tickets

for exact underlying cases.

196. Data Freshness

Analytics should show:

Updated 1m ago
Data through ...

when read model is delayed.

197. Support Settings

Possible sections:

Profile
Notifications
Workspace Preferences
Canned Replies
Teams/Queues — supervisor only
SLA Configuration — if delegated

198. Agent Preferences

Potential:

ticket density
default queue
sound notifications
theme
time display
context pane state

Preferences never alter business facts.

199. Support Agent Notification Settings

Agent may control non-critical in-app audio/desktop indicators.
Critical urgent/escalation alerts remain mandatory per operations policy.
Platform launch rule: NO user/trader notification preference center exists.

200. Theme

Use PropFirm V2 design system.

Support workspace should feel:

structured
dense
quiet
operational

Avoid:

neon
large decorative cards
excess glassmorphism
3D charts

201. Time Display

Support should default to local-friendly time.

For trading/risk disputes provide explicit toggle/display for:

UTC
Broker Time
Agent Local

202. Numeric Formatting

Use:

decimal-safe money strings
tabular numerals
clear currency
symbol-specific price precision

203. Loading States

Use:

ticket-list skeleton
conversation skeleton
context skeleton
attachment progress

Do not block whole workspace because one context panel request is slow.

204. Partial Failure

Example:

Conversation loaded
Trading evidence unavailable

Show targeted error in evidence panel.

Do not turn entire ticket unusable.

205. Error States

Show:

what failed
safe retry
request/correlation ID where useful

Do not display raw stack/provider errors.

206. Stale Data

If context snapshot is stale:

show stale indicator
last updated
refresh

Do not present stale Balance/Equity/Payout status as live.

207. Realtime Ticket Updates

If ticket changes while agent is working:

message append
ownership update
status update
SLA update

must reconcile with current view.

208. High-Churn Queue Updates

Do not reorder queue aggressively while agent is selecting ticket.

Recommended:

"8 queue updates"
[Refresh]

where live reorder would disrupt work.

209. Accessibility

Target:

WCAG 2.1/2.2 AA minimum

Requirements:

keyboard navigation
focus visibility
semantic controls
screen-reader labels
non-color status
accessible dialogs
accessible tables
reduced motion

210. Keyboard Workflow

Support common shortcuts where safe:

Search
Next ticket
Previous ticket
Focus reply composer
Insert canned reply

Do not create a shortcut that sends customer message accidentally without clear action.

211. Screen Reader Realtime

Do not announce:

every typing event
every presence change

Announce important:

new customer message
ownership changed
ticket escalated
send failed

212. Privacy

Support must follow least privilege.

Only show data required to resolve the current case.

213. PII Copy Controls

Copy buttons may exist for:

User ID
Account ID
Ticket ID
Trade ID
Payment/Payout ID

Avoid one-click copying of unnecessary sensitive values.

214. Support Audit

Preserve durable ticket events:

creation
claim
release
transfer
reassign
priority change
category change
status change
escalation
resolution
reopen
internal note
attachment
canned reply send where useful
supervisor override

215. Audit Actor

Each durable event records:

actor
timestamp
ticket
action
before/after where applicable

216. Message Immutability

Sent customer/agent messages should not be silently rewritten.

If edit/delete is later supported, it requires explicit version/history semantics.

Launch recommendation:

no destructive message editing

217. Internal Note Immutability

Prefer append-only internal notes.

If correction is required:

add corrected note

rather than silently rewriting prior reasoning.

218. Attachment Audit

Record:

uploader
ticket
object reference
timestamp
scan state

219. Support Security Logs

Authentication/session actions follow 07-AUTH-SECURITY.md.

Support app must not invent a weaker session model.

220. Rate Limits

Support-sensitive operations follow Auth/API security limits.

Examples:

login
refresh
message send
attachment upload
search
socket reconnect

Rate limits do not replace ownership locks.

221. Message Send Idempotency

Customer-facing message send should include a client/message idempotency identifier.

Retry after network timeout should not duplicate message.

222. Attachment Upload Idempotency

Retry should not create unnecessary duplicate attachment records when upload already completed.

223. Claim Idempotency

Retrying claim by current owner should return current owned state safely.

224. Transfer Concurrency

Transfer/reassign must validate current ticket owner/version.

Avoid:

Agent A transfers to B
Agent C simultaneously transfers to D

without deterministic result.

225. Optimistic Version

Ticket mutation may use:

version
If-Match

in addition to transactional ownership checks.

226. Ticket API Boundary

Support UI uses /support-agent/* API.

It does not directly query:

PostgreSQL
Engine memory
Provider SDK
Admin database models

227. Context Aggregation

Support API may aggregate permission-safe read models from:

Users
Accounts
Challenges
Trades
Risk
Payments
Payouts
KYC state
Competitions

for one-screen support.

228. Context Read Models Are Read-Only

Context aggregation cannot become a hidden path to mutate those domains.

229. Support Search Performance

Search must be indexed.

Do not full-scan:

users
trades
payments
payouts
tickets

on every query.

230. Conversation Performance

Long tickets:

cursor pagination
virtualized message rendering where beneficial
bounded attachment previews

231. Customer Context Performance

Lazy-load expensive tabs/panels.

Initial context should prioritize:

identity
selected account
ticket-related entity
current status
recent history

232. Support Workspace State

Separate:

server state
realtime state
local UI state
draft state

Do not place everything in one global mutable store.

233. Optimistic UI

Safe candidates:

mark queue item read
presence
personal UI preference

Do not optimistically assume:

claim succeeded
message sent
ticket resolved
ownership transferred

until authoritative result is known.

234. Knowledge Hints

Support workspace may show context-sensitive helper content.

Example:

Why is this challenge on scalping hold?

Helper must be generated from current documented rule version.

235. No AI-Auto-Send

If AI assistance is later added for support:

suggest draft
summarize thread
surface relevant docs

but do not auto-send customer messages without explicit agent action.

236. AI Support Guardrails

AI must not:

invent payout status
invent risk reason
invent KYC outcome
promise refund
promise compensation
expose fraud details
change account state

It may summarize only data it is allowed to see.

237. Customer-Safe Explanations

Support should use exact server facts and product terminology.

Example:

Historical scalping contract only: "Your phase is still active because the scalping-profit contribution is above the 20% completion limit."

not:

"You failed the scalping rule."

under the current dilution model.

238. Trading Dispute Customer Response

Support should distinguish:

explanation
investigation pending
verified technical issue
Admin decision

Do not admit platform fault before evidence supports it.

239. Incident Banner

When platform incident affects many users, support workspace may show:

Active Incident
Affected Service
Start Time
Current Status
Approved Customer Message

This prevents agents giving conflicting information.

240. Incident-Linked Tickets

Allow:

link ticket to incident

for analytics and coordinated updates.

Support cannot modify technical incident root cause unless permitted.

241. Incident Bulk Update

If later implemented, only approved incident communication may be sent to linked tickets.

Do not build arbitrary bulk messaging without review.

242. Platform Mode Context

Support may view current:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

to explain customer errors.

Support cannot change mode.

243. Feed Status Context

Support may see:

LIVE
STALE
DISCONNECTED
RECOVERING

for relevant trading investigations.

244. Provider Status Context

Support may see normalized operational status:

Payment Provider degraded
Email delayed
Market Feed healthy

without provider secrets.

245. Customer Communication During Provider Incident

Use approved/current status wording.

Do not invent completion times.

246. Resolution Quality Checklist

Before resolving sensitive cases:

Issue understood
Relevant entity linked
Customer question answered
Evidence checked
No unauthorized action required
Escalation complete if needed
Final message sent
Internal summary present where useful

247. Trading Dispute Checklist

Correct account
Correct trade/order
Bid/ask evidence checked
Spread/slippage checked
Timestamp checked
Feed health checked
Risk state checked
Known incident checked
Escalate if technical correction suspected

248. Payout Checklist

Correct payout
Status checked
SLA checked
Wallet/network shown only safely
Open/pending block explained if relevant
Admin decision state checked
No TXID promised
Escalate decision dispute

249. Payment Checklist

Order identified
Expected amount
Received amount
Asset/network
Provider status
Mismatch state
Confirmation state
Refund state

250. KYC Checklist

Current status
Latest submission
Resubmission reason
Customer-safe next step
No full KYC document access unless authorized
Escalate decision dispute

251. Challenge Checklist

Model/phase
Target
Daily risk
Max DD
Consistency
Scalping hold
News warning
Deadline
Review status
Failure/expiry reason
Reset options

252. Ticket Creation — Trader

Trader-created ticket should capture:

Category
Subject
Description
Related account
Related trade/payment/payout if applicable
Attachments

253. Automatic Context Linking

When ticket is created from a specific frontend page:

Trade
Payout
Payment
Challenge
KYC

the app may pre-link that entity with user confirmation.

254. Context Link Validation

Server verifies linked entity belongs to customer.

Client-supplied IDs are not trusted.

255. Internal Ticket Creation

Support may create ticket on behalf of customer if permission allows.

Must record:

createdBy = SUPPORT
customer
reason/source

256. Ticket Number

Use human-friendly ticket display ID in UI.

Internal opaque ID may remain API/database key.

257. Priority Change

Authorized agent/supervisor may change priority.

Record:

before
after
actor
time

258. Category Change

Allow correction when issue was misclassified.

Audit before/after.

259. Team Transfer

Transfer to team should preserve current ticket history.

Ownership may become:

UNASSIGNED in destination team

or assigned directly, according to transfer action.

260. Agent Transfer

Direct transfer should name target owner.

Target agent notification recommended.

261. Transfer Reason

For sensitive/high-priority transfers, reason may be required.

Configurable by operations policy.

262. Escalation vs Transfer

Transfer:

moves operational ownership

Escalation:

requests higher/different authority while preserving case context

Do not use them interchangeably.

263. Ticket Linking

Tickets may link to:

User
Account
Trade
Order
Challenge
Payment
Payout
KYC Case
Competition
Incident

264. Primary Related Entity

One ticket may designate:

primary context entity

to optimize workspace loading.

265. Multiple Related Entities

Allow multiple relevant links for complex disputes.

Example:

Challenge
Trade
Risk breach
Payout

266. Customer Context Freshness

Context panel should show:

Live
Updated X ago

where appropriate.

267. Account Realtime Context

For active trading account, Balance/Equity may update realtime.

Do not distract support with every tick.

Throttle/coalesce display updates.

268. Queue Realtime Counts

Queue counts may update realtime.

Use stable list behavior.

269. Support Notifications

Examples:

Ticket assigned to you
Customer replied
Urgent ticket assigned
Escalation returned
Ticket nearing SLA
Ownership changed

270. Notification Deep Links

Open exact ticket and preserve context.

271. Notifications Are Not Ticket History

Notification can expire/read.

Ticket events remain durable.

272. Data Retention

Support ticket/message/attachment retention follows:

support policy
privacy/legal requirements
financial/dispute evidence requirements

Do not delete trading/financial evidence merely because ticket closes.

273. Ticket Deletion

Launch recommendation:

no normal destructive ticket deletion

Privacy deletion/anonymization follows legal data policy.

274. Customer Deletion

If customer identity is anonymized:

ticket history may retain required operational/legal evidence

using anonymized identity references as appropriate.

275. Support Data Export / Privacy Requests

Support may guide customer.

Actual data export/deletion execution should use approved privacy/Admin workflow.

276. Support Analytics Privacy

Do not expose customer PII in broad analytics charts.

277. Agent Authentication

Support authentication follows:

short-lived JWT
rotating refresh session
HttpOnly cookies
rate limits
session revocation

from 07-AUTH-SECURITY.md.

278. Support Session Security

Agent can view:

their active sessions

and revoke them according to Auth policy.

279. Suspicious Support Login

Security logs/flags unusual login.

Do not invent automatic privilege escalation or Admin access.

280. Support Permissions

Recommended granular permissions may include:

ticket.read
ticket.reply
ticket.note
ticket.claim
ticket.release
ticket.transfer
ticket.escalate
ticket.resolve
ticket.reopen
ticket.priority
ticket.category

context.account.read
context.trade.read
context.payment.read
context.payout.read
context.kyc_status.read
context.competition.read

support.supervisor.override_owner
support.supervisor.manage_queue
support.supervisor.manage_templates
support.analytics.read

Exact permission names belong in RBAC document/code.

281. Permission Denial UX

If action unavailable:

hide if irrelevant
or
show disabled with permission explanation where useful

Server still returns authorization error if called directly.

282. No Hidden Privilege Through Context API

Support context endpoints must return DTOs designed for Support.

Do not reuse unrestricted Admin DTOs and hide fields only in frontend.

283. Support Audit Access

Support agents may see ticket operational history.

They should not automatically see unrelated platform-wide Admin audit logs.

284. Sensitive Admin Notes

Only notes explicitly marked as support-visible should appear in support context.

Do not expose all Admin notes.

285. Customer Notes

Do not create hidden subjective profiles such as:

annoying customer
difficult trader

Internal notes should remain factual and work-related.

286. Abuse / Harassment Cases

If customer communication violates support policy, allow:

flag conversation
escalate

Any suspension/ban authority remains separate unless explicitly granted.

287. Localization

If multilingual support is later added:

customer language preference
localized canned replies
localized UI

Business states/error codes remain canonical.

288. Translation Assistance

AI/manual translation may assist message understanding.

Do not translate IDs, money, status codes or technical evidence inaccurately.

289. Search Acceptance Criteria

Complete when Support can find case by:

ticket ID
user ID
email
account ID
trade/order ID
payment ID
payout ID

without access to unrelated data.

290. Queue Acceptance Criteria

Complete when:

default queues exist;

quick filters exist;

advanced filters work;

saved views work;

SLA aging visible;

sorting works;

unread state clear;

queue state survives navigation.

291. Ownership Acceptance Criteria

Complete when:

claim is atomic;

one normal owner exists;

non-owner reply blocked;

supervisor override is explicit/audited;

transfer/reassign works;

stale composer cannot send after ownership change.

292. Conversation Acceptance Criteria

Complete when:

durable messages ordered correctly;

attachments work safely;

internal notes are clearly separate;

canned replies cannot silently override facts;

send retry does not duplicate message;

long conversations paginate.

293. Context Acceptance Criteria

Complete when one screen provides enough information for:

Account
Challenge
Funded
Trade/Risk
Payment
Payout
KYC state
Competition
Prior tickets

while respecting data minimization.

294. Trading Dispute Acceptance Criteria

Complete when Support can inspect:

IDs
symbol
side/volume
entry/exit
SL/TP
bid/ask
spread markup
slippage
commission
swap
P&L
execution/feed timestamps
risk state
warning/breach
timeline
feed incident

without changing execution history.

295. Challenge Acceptance Criteria

Support must correctly distinguish:

Active
Consistency Hold
Scalping Dilution Hold
Pending Review
Failed
Expired

and cannot approve/reject.

296. Payout Acceptance Criteria

Complete when:

request/status/age/SLA visible;

asset/network visible;

wallet appropriately masked;

trader-facing TXID not exposed;

Admin review state visible;

support cannot approve/reject/cancel/send;

decision disputes can escalate.

297. KYC Acceptance Criteria

Complete when:

status visible;

resubmission reason customer-safe;

full private documents hidden by default;

duplicate/fraud links hidden;

support cannot decide KYC;

escalation works.

298. SLA Acceptance Criteria

Complete when:

first-response tracked;

next-response tracked;

resolution tracked;

waiting state tracked;

at-risk/overdue visible;

support SLA and payout SLA remain separate.

299. Realtime Acceptance Criteria

Complete when:

ticket rooms authorized;

messages durable;

typing/presence ephemeral;

reconnect resyncs state;

ownership updates promptly;

no cross-ticket room leakage.

300. Analytics Acceptance Criteria

Complete when:

date filters available;

ticket volume visible;

backlog visible;

response/resolution time visible;

SLA attainment visible;

category/priority/escalation visible;

agent/team workload visible;

charts drill into matching tickets.

301. Security Acceptance Criteria

Complete when:

separate Support auth surface;

Support token cannot call Admin API;

context is permission-minimized;

attachments private;

internal notes never customer-visible;

fraud/KYC sensitive data minimized;

message/claim actions authorized server-side.

302. Explicit Non-Goals at Launch

Unless later approved:

Support approving payouts
Support approving KYC
Support changing challenge review outcome
Support changing balances
Support editing trades
Support changing risk rules
Support changing funded mode
Support approving scaling
Support changing platform mode
Support viewing full fraud graph
Support viewing raw KYC documents by default
Automatic AI replies to customers
Automatic ticket merge
Automatic customer suspension

303. Final Support Rule

The Support Workspace should behave like:

a permission-safe operational investigation console
+
a conversation workspace
+
an evidence viewer

not:

a watered-down Admin portal

When choosing between:

giving support more destructive power

and:

giving support better context + escalation

choose better context + escalation.

When customer-facing status conflicts with a support assumption:

trust authoritative server state

When evidence is insufficient:

do not guess
add a clear internal note
escalate with relevant IDs/evidence

The best Support Workspace allows agents to resolve most questions quickly while making unauthorized financial, risk, KYC and Admin actions impossible.
