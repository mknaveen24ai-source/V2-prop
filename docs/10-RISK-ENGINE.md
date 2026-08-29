10 — Risk Engine

Runtime: Within/alongside Trading Engine domain
Authority: Server-side live risk decisions
Primary inputs: hot account state + immutable rule snapshot + authoritative prices

1. Risk Profiles

Three independent profiles:

CHALLENGE
FUNDED
COMPETITION

Do not derive funded by inheriting challenge restrictions.

2. Challenge Daily Loss

On Day 1 of account creation/activation (prior to first 00:00 broker server reset):
DailyReference = StartingBalance
DailyFloor = StartingBalance × 0.98

This remains until the first broker-server 00:00; afterward at each 00:00 reset:
DailyReference = max(EOD Balance, EOD Equity)
DailyFloor = DailyReference × 0.98

Live:

if Equity <= DailyFloor
→ breach

Inclusive.

3. Daily Reset

At broker-server 00:00:

capture balance;

capture equity;

compute max;

compute floor;

persist DailyRiskState;

update Engine hot state;

emit account event.

Admin balance adjustments do not retroactively rewrite already captured reference.

4. Challenge Trailing Drawdown

State:

highestBalance
floor = highestBalance × 0.96

On settled balance increase:

highestBalance = max(oldHighest, newBalance)

Never decrease.

Breach:

Equity <= floor

5. Funded Static Drawdown

floor = referenceBaseline × 0.98

Non-scaling reference:

original funded starting balance

Scaling reference:

current approved level baseline

No trailing.

No reset after normal payout.

6. Balance Adjustment

Admin credit/debit changes live balance/equity.

Does not move static funded reference.

Immediately re-evaluate:

if equity <= floor
→ breach

7. Position Count

Challenge rule:

max 10 open

Enforced pre-execution, not by post-facto breach.

This is an execution rejection, not automatically a warning/breach.

Repeated attempts may feed surveillance.

8. Consistency

Use realized net P&L by broker trading day.

Maintain incremental aggregation:

dailyRealizedNetPnl[brokerDay]
totalNetProfit
highestProfitableDay

If totalNetProfit <= 0:

not compliant for pass determination;

do not divide by zero.

Else:

consistency = highestProfitableDay / totalNetProfit × 100

Pass condition:

<= 20%

9. Scalping Classification

For each closed trade/position realization segment, determine holding duration from authoritative execution timestamps.

< 5m → scalping
>= 5m → non-scalping

Maintain realized net profit attributable to scalping.

10. Scalping Enforcement & Dilution Gate

When total realized net profit > 0:

scalpingPct = scalpingNetProfit / totalNetProfit × 100

Evaluated when profit target is reached (Phase Completion Review) and during EOD accounting.

If profit target is reached but scalpingPct > 20%:
→ notify trader
→ keep phase active
→ trader must continue trading compliant trades (holding duration >= 5m) until scalpingPct is diluted to <= 20% before phase advancement can be approved.

There is NO scalping-only account failure or breach.

11. News Restrictions

Engine holds precomputed restricted windows.

On challenge command/execution, evaluate:

symbol
event currency/mapping
broker/provider timestamp
window
action type

Prohibited:

open;

manual close;

modify SL/TP;

place/cancel pending;

pending execution.

Pre-existing automatic SL/TP:

execute for market safety;

record news violation.

12. News Violation Counting

First occurrence:

WARNING

Second:

BREACH

A single logical prohibited action must produce one violation even if multiple internal handlers observe it.

Use idempotency/evidence key.

13. Risk Evaluation Order

Recommended per tick:

1. update quote
2. trigger required SL/TP/pending execution
3. settle execution
4. recalc affected floating P&L/equity
5. update trailing balance state if balance changed
6. evaluate daily loss
7. evaluate max/static drawdown
8. claim breach if threshold crossed

Challenge news/pre-trade rules are evaluated on commands/triggers at their relevant action boundary.

14. Threshold Crossing

Risk should not require equality.

For live equity:

previousEquity > floor
currentEquity <= floor

is a crossing.

If state hydrates already below floor after restart/fresh quote, breach must still be detected even without an observed previous-above value.

15. Breach Claim

Use unique breach key such as:

accountId + activeLifecycleVersion + terminalFailureCategory

or equivalent database uniqueness.

Only one process wins final breach claim.

16. Breach Evidence

Persist:

rule ID;

threshold;

reference;

balance;

equity;

relevant quote;

broker timestamp;

provider timestamp;

affected positions;

warning history if rule-based;

account/rule version.

This supports support/admin disputes.

17. Breach Finalization

claim
→ BREACH_PROCESSING
→ reject commands
→ cancel pending
→ close open
→ settle
→ risk breach record
→ lifecycle fail
→ account fail
→ audit/outbox

Crash halfway:

startup reconciliation sees BREACH_PROCESSING;

continues idempotently.

18. Challenge Phase Eligibility

Risk Engine provides calculation facts; application service decides phase-review transition.

Eligibility facts:

profit target;

consistency;

no terminal breach;

active validity;

deadline.

Then:

PENDING_ADMIN_REVIEW

No auto-approve.

19. Scaling Target Evaluation

Scaling +2% target evaluation uses EQUITY.

targetEquity = baseline × 1.02

When Equity reaches/crosses Baseline × 1.02:
→ cancel all pending orders
→ market-close all open positions
→ lock trading immediately (no further trading allowed)
→ settle the account balance
→ remove any overshoot through explicit ledger adjustment
→ process exactly 2% qualifying gross profit (qualifying payout becomes available)

20. Overshoot

If final market position closure causes balance > target balance:

exact qualifying gross amount = baseline × 2%;

overshoot identified separately;

payout/ledger workflow removes overshoot per product rule via explicit adjustment.

Risk Engine does not silently overwrite balance.

21. Platform/Feed Safety

If feed unhealthy:

do not evaluate price-dependent triggers from stale price;

mark risk price state stale;

do not invent equity from fictitious price;

preserve prior durable state;

evaluate immediately after fresh reconciled quotes return.

22. Competition Risk

Competition uses competition-specific snapshot.

Never reuse challenge percentages unless competition config explicitly chooses them.

Competition breach/disqualification outcome belongs to competition policy.

23. Rule Snapshot

Per account hot snapshot includes:

daily loss config
max/static drawdown config
position limit
consistency
scalping
news
symbol restrictions
funded mode/baseline
competition profile
version

No DB lookup per tick.

24. Testing Boundaries

For each numerical floor:

exactly at threshold → breach;

one minimal unit above → no breach;

below → breach.

Daily reference test:

balance > equity;

equity > balance;

equal.

Trailing test:

new balance high;

loss after high;

floor never decreases.

Static test:

profit does not move floor;

payout does not move floor;

admin adjustment does not move floor.

25. Risk Acceptance Criteria

all calculations decimal-safe;

broker day authoritative;

inclusive floors;

warning counting idempotent;

funded profile excludes challenge restrictions;

breach evidence complete;

restart below threshold fails safely;

no per-tick DB dependency.