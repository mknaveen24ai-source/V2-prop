20 — Testing Strategy

Goal: deterministic proof of financial/risk/state behavior, not just route coverage.

1. Test Pyramid

Unit
Integration
API/Contract
Engine Scenario
Frontend Component
E2E
Load/Soak
Security/Failure

Critical trading/risk rules should have more unit/scenario coverage than UI snapshot tests.

2. Tools

Vitest
Supertest
React Testing Library
Playwright
k6 or Artillery

PostgreSQL/Redis integration uses isolated test containers/services.

3. Unit Tests

Test:

Money;

Percentage;

daily floor;

trailing DD;

static DD;

consistency;

scalping;

news window;

payout eligibility;

payout split;

scaling target;

reset price;

affiliate tier;

coupon eligibility;

ID formatter;

state machines.

4. Boundary Tests

Every threshold:

below
exactly equal
above

Examples:

Daily DD

equity = floor + minimal unit → no breach
equity = floor → breach
equity < floor → breach

Scalping

4:59.999 → scalping
5:00.000 → non-scalping

Consistency

19.999% pass
20.000% pass
20.001% fail

5. Challenge Matrix

Test every challenge model:

1-Step
2-Step
3-Step

Across representative sizes.

No need to duplicate identical numeric engine test for every size when property/parameterized tests can prove formula generality, but include at least each ID/model lifecycle.

6. Daily Loss Scenarios

Day 1 pre-reset initialization (DailyReference = StartingBalance, DailyFloor = StartingBalance × 0.98);

balance > equity at reset;

equity > balance;

equal;

next-day reset;

broker timezone;

admin adjustment after reset;

floating loss breach;

exact threshold;

restart.

7. Trailing DD Scenarios

start;

balance new high;

floating profit only;

realized new high;

loss after high;

floor never decreases;

exact threshold;

multiple executions same tick.

8. Funded Static DD

non-scaling baseline;

profit does not trail;

payout does not move floor;

admin credit does not move;

admin debit causes breach;

scaling new level moves baseline exactly once.

9. Position Limit

9→10 allowed;

10→11 rejected;

10 positions + pending order trigger rejected;

two simultaneous opens from 9 produce at most 10;

funded account not accidentally limited by challenge rule unless later configured.

10. News

Test:

T-5:00 boundary
inside before
event exact time
inside after
T+5:00 boundary

Exact inclusive window semantics should be fixed in implementation; recommended restricted interval includes both boundaries.

Actions:

open;

close;

modify;

pending place;

pending cancel;

pending trigger;

automatic SL;

automatic TP.

First/second violation.

11. Scalping

4m59.999 (scalp);

5m00.000 (non-scalp);

profitable scalps;

losing scalps;

zero total net profit;

negative total;

crosses >20% at target eligibility;

dilution notification and phase remains active;

subsequent compliant trades dilute ratio <=20%;

phase completion approved after dilution;

verify NO scalping-only account breach/failure.

12. Execution

buy ask;

sell bid;

close sides;

spread markup;

MARKET slippage;

STOP slippage;

SL slippage;

TP slippage;

commission provider;

commission override;

swap provider;

swap override;

gap crossing.

13. Feed Failure

stale quote detected;

new order rejected;

pending not triggered by stale quote;

positions retained;

UI stale;

recovery;

recovery gap causing legitimate breach.

14. Challenge Review

target reached but consistency fails;

eligibility → pending review;

cannot auto-progress;

approve next phase;

hold;

reject;

final approve → KYC required.

15. Reset

Challenge:

negative P&L base price;

positive P1 10x;

P2 20x;

P3 30x;

same phase;

new attempt;

-R1.

Funded:

non-scaling 1.5%;

scaling reject reset.

16. Payment

pending;

confirm;

duplicate webhook;

underpay;

overpay;

expiry;

confirmed creates one challenge;

refund reverses affiliate commission.

17. Coupon

type;

model filter;

size filter;

min purchase;

one-time per user;

reusable;

global limit race;

expiry;

100%;

no max % discount cap;

coupon + affiliate rejected.

18. Affiliate

attribution per purchase;

no code;

different code next order;

self referral;

tiers 1/30/31/100/101/250/251;

override;

confirm+challenge earns;

refund reverses.

19. Payout

Non-scaling:

below baseline;

exact baseline;



baseline <$50;

eligible;

partial/full;

no cooldown.

General:

open position blocks;

pending blocks;

wallet mismatch;

immutable destination;

one active request;

no trader cancel;

admin cannot increase;

reduction;

KEEP;

FORFEIT;

fee not deducted from trader amount;

no TXID in trader DTO.

20. Scaling
equity reaches/crosses baseline × 1.02;
automatic pending order cancellation;
automatic market position liquidation;
trading lock immediate;
exact gross 2% qualifying profit;
overshoot ledger adjustment;
50/50 split before final;

first cycle reset;

second cycle;

review;

approve 2x;

hold;

reject continue 0/2;

reject breach;

level 5 no scale;

final 90/10 cycles.

21. KYC

not at registration;

required after final approve;

upload auth;

review;

resubmission version;

duplicate identity flag only;

funded blocked until approved.

22. Fraud

shared IP creates signal;

shared IP does not ban;

shared wallet creates signal;

device linkage;

duplicate KYC;

unrelated user isolation;

support cannot see link graph;

admin can review.

23. Auth

password hash;

verification;

login;

session limit config;

revoke;

logout all;

suspended login blocked;

admin 2FA;

support role isolation;

trusted proxy IP handling.

24. Admin

Playwright critical paths:

challenge approve;

KYC approve;

payout reduce/approve;

balance adjustment preview;

scaling approve;

platform mode;

emergency close confirmation;

fraud case review.

25. Support

claim race;

transfer;

internal note hidden from trader;

trade dispute context;

no admin mutation endpoints.

26. API Contract

Supertest:

auth;

validation;

status codes;

stable error codes;

decimal string serialization;

ownership;

idempotency header.

OpenAPI can be snapshot/contract-validated.

27. Database Integration

Test:

FK;

unique display sequence;

active payout partial unique index;

coupon usage lock;

affiliate uniqueness;

transaction rollback;

row locking.

28. Idempotency

Simulate repeated requests:

same idempotency key
same provider event
same breach detection
same payout send retry

Financial result exactly once.

29. Concurrency

Use parallel test requests.

Critical:

9→10 position;

coupon last usage;

payout request;

payment confirmation;

scale approval;

balance adjustment;

ticket claim.

30. Restart Recovery

Engine:

open positions;

pending orders;

risk state;

BREACH_PROCESSING;

feed stale;

resumes after reconciliation.

31. Load Tests

Targets:

~1,000 concurrent/logged-in users
~10k–25k open trades

Scenarios:

dashboard reads;

Socket connections;

subscribed quotes;

order burst;

tick processing;

admin queue reads.

32. Soak

Hours-long:

Engine memory growth;

WebSocket churn;

Redis connections;

queue retries;

DB pool.

33. Failure Injection

Test:

Redis down;

Postgres down;

provider timeout;

Engine restart;

worker crash;

duplicate provider webhook;

delayed market tick.

34. Test Data

Clearly label:

TEST
DEMO
SIMULATION

Do not let synthetic competition data leak into production real metrics/prizes.

35. CI Gates

Minimum:

format
lint
typecheck
unit
integration
build
selected E2E

Critical test failure blocks merge/deploy.

36. Acceptance Criteria

formulas have exact boundaries;

concurrency tested;

idempotency tested;

Engine restart tested;

security role isolation tested;

load assumptions measured, not asserted.