15 — Support Workspace

Application: apps/support
Audience: customer-support agents
Security: separate login, no admin access

1. Main Layout

Three-pane workspace.

Left

Queues and filters.

Center

Conversation/ticket.

Right

Customer context.

2. Queues

Unassigned
My
Team
Waiting
Escalated
Urgent
Resolved

Optional saved filters.

3. Ticket Categories

Trading
Challenge
Account
KYC
Payout
Payment
Competition
Technical
General

Priorities:

Low
Normal
High
Urgent

4. Ticket Ownership

Flow:

NEW
→ UNASSIGNED
→ CLAIMED
→ IN_PROGRESS

Actions:

claim;

release;

transfer;

reassign;

escalate;

resolve;

reopen.

Claim must be concurrency-safe.

5. Simultaneous Reply Protection

Only owning agent can send normal support reply unless permitted override.

UI shows:

current owner;

presence;

another agent viewing/typing when available.

Prevent duplicate replies.

6. Center Conversation

Include:

customer messages;

agent messages;

timestamps;

delivery/read state where supported;

attachments;

internal notes;

canned replies;

reply composer;

resolve/escalate actions.

Internal notes are never customer-visible.

7. Right Context Panel

Show:

User ID;

name/email;

account IDs/status;

active challenge;

funded status;

KYC status;

recent trades;

payment state;

payout state;

competition entries;

prior tickets;

relevant admin notes;

fraud review indicator if permission permits;

deep links.

8. Data Minimization

Support should not see by default:

full KYC documents;

password/security secrets;

other users linked by fraud analysis;

provider secrets;

admin-only financial controls.

9. Trading Dispute View

For trade complaint, load:

Account ID
Order ID
Trade/execution ID
Symbol
Side
Volume
Entry/exit
SL/TP
Provider quote evidence
Spread markup
Slippage
Commission
Swap
P&L
Execution timestamp
Feed timestamp
Account risk state
Related warning/breach

Timeline:

tick/feed
→ command/order
→ trigger
→ execution
→ P&L
→ risk evaluation
→ account event

10. Challenge Dispute

Show:

phase;

deadline;

target;

consistency;

daily loss;

trailing floor;

warnings;

news/scalping evidence;

admin review decision.

Support cannot override.

Escalate to SUPER_ADMIN.

11. Payout Support

Show:

requested amount;

status;

age;

configured SLA;

asset/network;

masked destination;

admin review state;

paid date.

Do not show TXID to trader or support if not operationally needed.

Support cannot approve/reject.

12. KYC Support

Show status:

Required
Submitted
Under Review
Resubmission Required
Approved
Rejected

If resubmission requested, show trader-safe instructions/reason.

No KYC decision authority.

13. Fraud-Sensitive Cases

Support may see:

Account under administrative review

if needed.

Do not reveal:

linked users;

shared wallet account identities;

fraud score details.

Escalate.

14. Canned Replies

Organize by category.

Examples:

payment pending;

payout under review;

KYC resubmission;

challenge rule explanation;

trade dispute received.

Canned reply must not override live account facts.

15. Attachments

Support:

safe content-type allowlist;

size limits;

private storage;

malware scanning when available;

authorization.

Never execute uploaded files.

16. SLA

Track:

first response;

next response;

resolution;

waiting state.

Payout SLA is separate product/finance SLA.

Support SLA values can be admin-configurable later.

17. Teams

Possible launch teams:

General
Trading Ops
Payments
Payouts
KYC
Technical
Competitions

Teams are operational grouping, not admin roles.

18. Agent Presence

Ephemeral:

ONLINE
AWAY
OFFLINE

Workload:

assigned open;

urgent;

waiting;

average response.

19. Support Analytics

Include:

ticket volume;

open/resolved;

first-response time;

resolution time;

SLA attainment;

category;

priority;

escalation;

agent workload;

CSAT if later enabled.

20. Internal Notes

Must record:

author;

timestamp;

content.

Do not expose to trader.

21. Ticket Audit

Preserve:

creation;

claims;

transfers;

priority changes;

category changes;

escalation;

resolution;

reopen.

22. Realtime

Socket rooms per ticket.

Realtime:

new messages;

typing;

ownership;

presence;

read state.

Messages durable; typing/presence ephemeral.

23. Search

Search:

ticket ID;

user ID;

email;

account ID;

payment/payout ID.

Permission-scoped.

24. Acceptance Criteria

three-pane workspace;

claim prevents collision;

no admin powers;

customer context rich enough for 1-screen support;

trade disputes have execution/risk evidence;

sensitive fraud/KYC data minimized;

ticket history durable.