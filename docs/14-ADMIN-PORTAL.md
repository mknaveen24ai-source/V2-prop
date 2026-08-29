14 — Admin Portal

Application: apps/admin
Launch admin model: one SUPER_ADMIN
Authentication: separate admin login + mandatory 2FA
Goal: Make the platform owner capable of running daily operations safely in 1–2 clicks without bypassing domain rules.

1. Navigation

Recommended groups:

Overview
├── Dashboard
└── Command Center

Trading
├── Accounts
├── Trades
├── Risk
└── Challenges

Customers
├── Users
├── KYC
└── Support

Finance
├── Payments
├── Payouts
└── Finance

Growth
├── Affiliates
├── Coupons
├── Competitions
├── Analytics
└── Certificates

Platform
├── Fraud Center
├── Transparency
├── Audit Logs
├── System
└── Settings

2. Command Center

Command Center is the primary operational page.

Include:

global search;

realtime platform summary;

challenge-review queue;

KYC queue;

payment mismatch queue;

payout queue;

scaling-review queue;

urgent support/escalations;

fraud alerts;

feed/Engine/system health;

emergency controls;

recent admin actions.

Avoid requiring navigation through multiple nested pages for common decisions.

3. Global Search

Search by:

User display ID
Name
Email
Phone
Challenge ID
Trading account display ID
Funded account ID
Order ID
Trade/execution ID
Payment ID
Payout ID
Competition ID
Ticket ID
Affiliate code

Result is typed and deep-links to relevant admin entity.

4. Dashboard

Suggested cards:

active traders;

active challenges;

funded accounts;

open positions;

pending orders;

today's challenge purchases;

payments pending/review;

payouts pending/review;

KYC pending;

challenge reviews;

scaling reviews;

risk breaches today;

support open/urgent;

fraud cases open;

feed health;

API/Engine/worker health.

5. Users

List columns:

User ID;

name;

email;

country;

status;

KYC;

active challenges;

funded allocation;

fraud indicator;

created date;

last login.

User detail tabs:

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
Fraud/Links
Security Sessions
Audit Timeline

6. User Suspension

SUPER_ADMIN can suspend.

Requires:

confirmation;

reason.

Effect:

login blocked;

sessions revoked;

trading blocked;

payouts blocked;

history retained.

Restore requires reason/audit.

7. Accounts

Search/filter:

display account ID;

purpose;

model;

phase;

status;

size;

user;

risk state;

balance/equity;

created date.

Detail shows:

account rule snapshot;

balance/equity;

daily floor;

max/static floor;

positions;

pending;

executions;

violations;

breaches;

account events;

related challenge/funded lifecycle.

8. Trades

Read-heavy operational view.

Filters:

account;

user;

symbol;

side;

date;

execution type;

result;

corrected flag.

Do not provide direct raw row-edit fields.

Verified technical correction:

Create Correction

requires:

selected original execution;

before;

proposed corrected effect;

reason;

re-auth if financially material;

audit.

9. Risk

Show:

account risk snapshot;

daily loss references;

trailing/static DD;

warning counts;

news events;

scalping metrics;

current open-position count;

recent breaches;

Engine risk health.

Risk configuration pages must distinguish:

challenge fixed product rules;

funded rules;

competition-configurable rules;

symbol/execution parameters.

10. Challenge Reviews

Queue columns:

user;

account ID;

model/phase;

size;

target;

achieved profit;

consistency;

warnings;

deadline;

submitted/review age;

fraud/support flags.

Review screen:

automatic eligibility;

risk timeline;

trades;

news evidence;

scalping;

hedging/copy/bot signals where available;

technical incidents;

support disputes;

fraud signals;

notes.

Actions:

APPROVE
HOLD
REJECT

Reason required for hold/reject.

11. KYC

Queue:

SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED

Detail:

user identity;

documents;

submission history;

KYC review history;

duplicate identity signals;

fraud links.

Actions:

APPROVE
REJECT
REQUEST_RESUBMISSION

12. Payments

Queues:

Awaiting
Confirming
Confirmed
Mismatch Review
Expired
Failed
Refunded

Mismatch view:

expected;

received;

asset/network;

provider;

provider reference;

timestamps;

challenge order;

user.

Admin decides explicitly.

13. Refunds

Admin can initiate case-by-case refund.

Required:

payment;

amount;

asset/network;

reason category;

notes;

confirmation;

re-auth when required.

Never silently change order/payment balance without refund record.

14. Payout Queue

Columns:

payout ID;

user;

account;

funded mode;

requested amount;

eligible amount;

asset/network;

age vs SLA;

KYC;

fraud flag;

status.

15. Payout Detail

Display:

baseline;

current balance/equity;

risk floor;

open/pending count;

eligibility snapshot;

request amount;

immutable wallet/network;

prior payouts;

fraud signals;

support disputes;

split;

expected trader amount;

firm share;

processing SLA.

Actions according to state.

16. Payout Reduction

Admin can reduce, never increase.

UI automatically shows:

Requested
Approved
Forfeited difference

Require explicit confirmation:

The forfeited amount will be removed from the trading balance.

Reason mandatory.

17. Scaling Reviews

Queue:

funded account;

current level;

size;

two qualifying payouts;

timestamps;

risk history;

fraud/support flags.

Actions:

APPROVE SCALE
HOLD
REJECT — CONTINUE
REJECT — BREACH

Every action shows consequence before confirmation.

18. Scale Approval

Confirmation screen:

Current size
New size
Current baseline
New baseline
Current scale level
New level
Counter reset 0/2
Static DD new reference

Admin cannot enter arbitrary scaled size in normal action; application calculates 2×.

19. Balance Adjustment

Highly sensitive.

Form:

account;

credit/debit;

amount;

reason;

optional reference.

Preview:

Before balance
After balance
Static DD reference (unchanged)
Static floor
Projected equity
Would this cause breach? YES/NO

Requires re-auth + confirmation.

20. Affiliates

List:

affiliate;

code;

tier;

attributed purchases;

tier rate;

individual override;

earned;

paid;

available.

Admin can set/clear individual commission override with reason/audit.

21. Coupons

Create/edit:

code;

percentage/fixed;

value;

active;

expiry;

global use limit;

one-time/reusable per user;

minimum purchase;

challenge models;

account sizes.

Preview eligible products.

100% discount allowed.

22. Competitions

Admin builder:

name;

description;

registration;

start/end policy;

participant threshold;

max participants;

starting balance;

risk;

ranking formula;

leaderboard visibility;

violations;

rewards.

Operations:

open;

start;

end;

finalize;

correct verified score;

create labeled test/demo participants.

23. Fraud Center

Dedicated.

Views:

Cases
Signals
Link Graph / Linked Accounts
Shared IPs
Shared Devices
Shared Wallets
Duplicate Identity
Suspicious Logins
Affiliate Patterns

Case detail:

risk score;

underlying signals;

related user display IDs;

linked accounts;

IP/device timeline;

wallets;

KYC signals;

notes;

admin disposition.

Do not present risk score as definitive guilt.

24. Security Sessions

For a user:

active sessions;

IP;

device/user-agent;

approximate location;

first/login time;

last activity;

revoke.

Admin may revoke sessions as a security action.

25. Transparency

Show automatic real-data value + override state.

Override requires:

new display value;

reason;

optional expiry.

Clearly show:

AUTO
OVERRIDDEN

Admin can revert.

26. Certificates

Search by:

user;

type;

source;

generated date;

status.

Admin actions:

regenerate;

revoke where supported.

No public verification management at launch.

27. Support Oversight

Admin can inspect:

urgent tickets;

escalations;

agent workload;

SLA;

categories;

customer disputes.

Support agents remain separate identities.

28. Platform Settings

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

Avoid one giant untyped JSON settings form.

29. Platform Modes

Admin control:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

Transition requires confirmation/reason.

Critical transitions require re-auth.

30. Emergency Trading Controls

Separate controls:

Disable New Trading

no new market/pending orders;

no pending-order execution.

Emergency Close All Positions

Very high-risk.

Require:

recent admin authentication;

2FA;

typed confirmation phrase;

reason;

idempotency key;

visible scope/count preview;

audit.

31. System Health

Show:

API;

Engine;

Worker;

PostgreSQL;

Redis;

Market feed;

payment provider;

email;

storage;

economic calendar;

queue depths.

Health is observational; do not automatically mask failures.

32. Audit Logs

Filters:

actor;

action;

target;

date;

correlation ID;

IP.

View before/after/reason.

No ordinary edit/delete.

33. Saved Filters

Useful list pages may save:

name;

filters;

sort.

Saved filter is user preference only.

34. Exports

Allow CSV export for selected operational lists only where privacy permits.

Large exports should be background jobs and audited.

35. UX Safety

Destructive/sensitive action tiers:

Tier 1

Normal confirmation.

Tier 2

Confirmation + mandatory reason.

Tier 3

Confirmation + reason + password/2FA re-auth.

Tier 4

Typed confirmation + reason + re-auth + idempotent emergency job.

36. Acceptance Criteria

common tasks 1–2 clicks from command center;

no direct DB-edit UX;

financial effects previewed;

fraud center dedicated;

emergency controls separate;

audit everywhere privileged;

admin never edits payout wallet;

support role remains separate.
