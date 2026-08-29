11 — Challenge Rules

This document is the challenge-specific operational specification.
For canonical formulas, rule IDs live in 04-BUSINESS-RULES.md.

1. Models

1-Step
2-Step
3-Step

No Instant Funding.

2. Sizes / Pricing

Size

Price

$1K

$1

$2K

$2

$4K

$4

$8K

$8

$16K

$16

$32K

$32

$64K

$64

$128K

$128

$256K

$256

$512K

$512

Same base pricing for all models.

3. Targets

Model

P1

P2

P3

1-Step

15%

—

—

2-Step

7.5%

7.5%

—

3-Step

6%

6%

6%

4. Risk

Daily loss: 2%
Max drawdown: 4% trailing highest balance
Consistency: 20%
Duration: 30 days/phase
Max open positions: 10

5. Public Account IDs

1S000001

2S1P000001
2S2P000001

3S1P000001
3S2P000001
3S3P000001

Each phase is a distinct account ID.

6. Phase Attempt / Reset IDs

Base attempt:

2S1P000001

First reset:

2S1P000001-R1

Second:

2S1P000001-R2

Prior attempt remains read-only historical data.

7. Creation Flow

Paid:

order
→ payment pending
→ CONFIRMED
→ challenge
→ Phase 1 account created/activated

Free coupon:

order
→ server validates coupon
→ $0 final
→ coupon consumed
→ completed
→ Phase 1 created/activated

8. Phase Timer

At activation:

startedAt = current authoritative server time
deadlineAt = startedAt + 30 days

Deadline comparison should be exact timestamp-based.

No minimum days.

9. Daily Loss

On Day 1 of account activation (prior to first 00:00 broker server reset):
Reference = Starting Balance
Floor = Starting Balance × 98%

This remains until the first broker-server 00:00; afterward at each broker 00:00:
Reference = max(EOD balance, EOD equity)
Floor = Reference × 98%

Live breach:

equity <= floor

10. Trailing DD

HighestBalance = running settled balance high
Floor = HighestBalance × 96%

Live breach:

equity <= floor

Floating profit does not raise HighestBalance until reflected in balance through realization.

11. Consistency

highest profitable broker day / total net profit <= 20%

If target hit first:

continue

until consistency passes or deadline/breach occurs.

12. Restrictions

Allowed:

weekend hold;

overnight hold;

optional SL;

optional TP.

Not allowed:

EA/bots;

copy trading;

hedging.

13. Open Positions

Maximum 10 open.

Pending orders unlimited in count under current product rule.

If pending order triggers while 10 positions already open:

reject trigger/execution

and record reason.

If within prohibited news window, apply news violation logic as well according to action/evidence semantics.

14. Scalping

Trade duration:

< 5 minutes (trades held >= 5:00 minutes are non-scalping)

Profit-based threshold:

>20% of total net profit

Enforcement & Dilution Gate:

Evaluated when profit target is reached (Phase Completion Review) and during EOD accounting.

If profit target is reached but scalping profit contribution > 20%, the trader receives a notification and keeps the phase active, continuing to trade until the ratio is diluted to <= 20% before phase advancement can be approved.

There is NO scalping-only account failure or breach.

Admin review also receives scalping evidence.

15. News

High-impact only.

Restricted:

T-5m through T+5m

Actions prohibited per business rule catalog.

Admin can correct calendar data with audit.

16. Eligibility Snapshot

When system believes phase is complete, capture:

current balance
current equity
net profit
target
consistency
highest profitable day
daily floor/state
trailing floor/state
warning counts
phase start/deadline
active positions/orders
fraud/surveillance references if relevant

This snapshot supports review.

17. Admin Review

Admin sees:

eligibility snapshot;

trades;

rule violations;

news evidence;

scalping;

copy/hedging/bot signals where available;

support disputes;

technical incidents;

fraud indicators;

prior warnings.

Decisions:

APPROVE
HOLD
REJECT

18. Approve

If not final phase:

mark attempt passed
→ activate next phase
→ create new phase account ID
→ start fresh 30-day timer

If final:

challenge passed
→ KYC REQUIRED

19. Hold

Account remains non-progressed.

Recommended:

trading remains locked while review is held unless admin explicitly resumes;

reason visible internally and appropriate trader status shown.

No timer continuation after the phase was legitimately submitted for review unless business rules later explicitly define otherwise.

20. Reject

Challenge fails unless the specialized rejection reason explicitly returns it to active reviewable state in a future rule change.

Current safe launch interpretation:

REJECT → FAILED

with reset/new challenge options.

21. Automatic Deadline Failure

Scheduler/worker + defensive API/Engine check.

At deadline:

if phase not successfully completed/submitted under valid state
→ FAIL

Do not wait indefinitely for a browser action.

22. Failed Account UI

Read-only:

status;

breach/failure reason;

trade history;

account history;

challenge details;

reset price/eligibility;

buy-new CTA.

23. Reset Price

If overall P&L <= 0 at qualifying failure:

base price

If positive:

P1 10×
P2 20×
P3 30×

Use account/phase settled P&L snapshot at failure.

24. Reset Application

Paid reset:

payment confirmed
→ create new attempt for same phase
→ new TradingAccount
→ display ID suffix Rn
→ fresh starting balance
→ fresh 30-day timer
→ rules reset for new attempt

Do not delete old attempt.

25. Free Reset

Admin only for allowed promotional/compensation reasons.

Required:

reason category;

free-reset reference;

admin;

timestamp;

audit.

26. Multiple Challenges

User may hold multiple active challenges subject to admin-configured account/count limits.

Creation transaction validates current active count.

27. Transition Table

Current

Event

Next

PENDING

activate

ACTIVE

ACTIVE

breach

FAILED

ACTIVE

deadline

FAILED

ACTIVE

eligibility satisfied

PENDING_ADMIN_REVIEW

PENDING_ADMIN_REVIEW

approve non-final

PASSED → next phase ACTIVE

PENDING_ADMIN_REVIEW

approve final

PASSED → KYC

PENDING_ADMIN_REVIEW

hold

HELD

HELD

approve

PASSED

HELD

reject

FAILED

PENDING_ADMIN_REVIEW

reject

FAILED

FAILED

paid reset

new attempt ACTIVE

28. Challenge Acceptance Tests

For each model/size:

correct target;

correct public ID;

phase count;

deadline;

daily loss boundary;

trailing DD boundary;

consistency;

news warning 1/2;

scalping dilution gate;

11th-position rejection;

admin review required;

reset price negative/positive P&L;

reset suffix.