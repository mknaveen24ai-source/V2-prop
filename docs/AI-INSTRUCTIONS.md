AI-INSTRUCTIONS.md

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

Project: PropFirm V2
Audience: Codex, ChatGPT, Gemini, Claude, IDE agents, coding assistants, automated reviewers
Purpose: Define non-negotiable rules for AI-assisted development of PropFirm V2.

1. Primary Rule

Before changing code:

READ THE RELEVANT DOCUMENTATION FIRST

Do not infer business rules from filenames, UI copy, old code, or general prop-firm assumptions.

2. Documentation Authority

When two sources conflict, use this order:

1. 01-PRODUCT-REQUIREMENTS.md
2. 04-BUSINESS-RULES.md
3. Specialized domain document
4. 02-ARCHITECTURE.md / 03-DOMAIN-MODEL.md
5. Accepted ADRs
6. Code

If the conflict cannot be resolved from these documents:

STOP
→ REPORT THE CONFLICT
→ DO NOT GUESS

3. V2 Is a New Project

PropFirm V2 is a clean implementation.

Do not inspect, copy, import, migrate, or reuse V1 code unless the user explicitly asks for it.

Forbidden by default:

reading V1 for implementation guidance
copying V1 components
copying V1 database schema
copying V1 business rules
copying V1 environment files
reusing V1 Docker volumes/databases
assuming V1 behavior is desired

V2 documentation is the source of truth.

4. Read Only What Is Relevant

Before implementing a feature, read:

01-PRODUCT-REQUIREMENTS.md
04-BUSINESS-RULES.md

plus the relevant specialized documents.

Examples:

Trading

09-TRADING-ENGINE.md
10-RISK-ENGINE.md
11-CHALLENGE-RULES.md
28-MARKET-DATA.md
25-REALTIME-EVENTS.md
26-DATA-INTEGRITY.md

Payouts

12-PAYMENTS-PAYOUTS.md
27-LEDGER-FINANCIAL-MODEL.md
05-DATABASE-DESIGN.md
06-API-CONTRACTS.md
26-DATA-INTEGRITY.md

Authentication

07-AUTH-SECURITY.md
08-RBAC-PERMISSIONS.md
05-DATABASE-DESIGN.md
06-API-CONTRACTS.md

Frontend

16-FRONTEND-UX.md
17-DESIGN-SYSTEM.md
06-API-CONTRACTS.md

5. Do Not Invent Business Rules

If a value is not defined:

DO NOT INVENT IT

Examples:

payout cooldown;

maximum lot size;

exact crypto confirmations;

exact USDT network;

external KYC verification provider (forbidden by the permanent manual KYC lock);

exact provider fee;

extra challenge restriction;

additional admin role;

withdrawal fee;

automatic fraud ban;

hidden inactivity rule.

Instead:

identify the missing decision
→ report it
→ use an explicitly documented configurable/default-safe behavior only where allowed

6. Current Architecture

The intended architecture is:

apps/web
apps/admin
apps/support
apps/api
apps/engine
apps/worker

packages/database
packages/contracts
packages/shared
packages/ui
packages/config
packages/providers

Do not collapse these into one application.

7. API Architecture

apps/api is a modular monolith.

Do not convert it into microservices unless an accepted ADR explicitly authorizes that change.

Preferred layers:

presentation
→ application
→ domain

infrastructure implements ports/interfaces

8. Domain Independence

Domain code must not import:

NestJS
Drizzle
PostgreSQL driver
Redis
Socket.IO
BullMQ
provider SDKs
frontend packages

Domain should remain framework-independent.

9. Trading Engine Boundary

Live trading execution belongs in:

apps/engine

Do not place authoritative trade execution or live risk calculations in:

frontend;

API controller;

React hook;

database trigger;

browser worker.

10. No PostgreSQL Query Per Tick

The Engine must process market ticks using hot in-memory state.

Forbidden:

tick
→ query DB for account
→ query DB for positions
→ calculate

Required model:

startup/reconciliation
→ preload active state
→ process ticks in memory
→ persist durable state changes

11. Trading Account Ownership

Exactly one Engine owner may process a TradingAccount at a time.

Initial architecture may use one Engine.

If adding Engine sharding/failover:

ADR REQUIRED

and the design must include:

account ownership;

lease/epoch;

fencing;

reconciliation;

prevention of dual execution.

12. Supported Markets

Launch trading instruments:

Forex
Metals
Indices

Do not add crypto trading instruments.

Crypto is used only for payments/payouts.

13. Leverage

Current launch leverage:

Forex   1:30
Metals  1:10
Indices 1:10

Do not change these silently.

14. Price Semantics

Use provider-normalized:

bid
ask

Current baseline:

BUY entry  → ask
SELL entry → bid

LONG mark/close  → bid
SHORT mark/close → ask

Never use midpoint as authoritative execution price.

15. Crossing Detection

SL, TP, pending-order triggers, and risk thresholds must use crossing logic.

Do not write:

if price === stopLoss

or equivalent exact-equality-only logic.

Market price may jump across thresholds.

16. Feed Outage Safety

When market feed is stale/disconnected:

reject new market-dependent orders
prevent pending-order execution
preserve existing positions
do not fabricate prices
do not execute from stale quotes

After recovery:

fresh quote
→ reconcile
→ mark positions
→ risk evaluation

17. Slippage

Slippage is configurable:

per symbol
+
per execution category

Minimum categories:

MARKET
STOP_TRIGGER
STOP_LOSS
TAKE_PROFIT

Do not hardcode zero slippage.

18. Spread

Use:

live provider bid/ask
+
optional admin spread markup

Do not replace provider spread with a universal fixed spread.

19. Commission

Use:

provider/broker commission

by default.

Allow:

admin override per symbol

Applied value/source must be auditable/snapshotted.

20. Swap

Use:

provider/broker swap

by default.

Allow admin override.

21. Margin

If available margin is insufficient:

REJECT THE ORDER

Do not auto-reduce lot size.

Do not allow temporary negative margin.

22. Challenge Models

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


23. Challenge Sizes

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


24. Challenge Pricing

Use the six fixed products and exact current rules in [P0-002A](P0-002A-BUSINESS-MODEL.md).


25. Challenge Targets

ONE STEP ONLY. One evaluation profit target = 12%. No funded qualification target. Preserve historical snapshots.

26. Challenge Duration

Each phase:

30 days

No minimum trading days.

No separate inactivity rule.

27. Challenge Daily Loss

New one-step challenge and funded daily DD = 2%. First-day reference = starting balance.
At 00:00 UTC, capture EOD closed balance as the broker-day reference R; dailyFloor = R × 0.98.
Keep this reference fixed until the next UTC rollover. Breach when live equity <= dailyFloor.
Historical daily-reference modes remain under their original model contract.

28. Challenge Maximum Drawdown

4% trailing

Reference:

Highest Recorded BALANCE

Floor:

Highest Balance × 96%

Breach:

LIVE EQUITY <= floor

Inclusive.

The trailing reference never decreases.

It does not stop trailing at starting balance.

29. Consistency

Threshold: 40% for current new One-Step sales (v2); purchased v1 retains 50%. Formula: best profitable broker day / total net profit × 100, using exact realized net P&L.
Equality passes. Above the purchased consistency limit holds completion; it does not itself breach or fail the account.

30. Challenge Review

Passing numerical requirements does not automatically progress the trader.

Required:

eligible
→ PENDING_ADMIN_REVIEW
→ APPROVE / HOLD / REJECT

Only approval progresses.

31. Challenge Restrictions

Challenge accounts:

Weekend holding allowed
Overnight holding allowed
SL optional
TP optional

EA/bots prohibited
Copy trading prohibited
Hedging prohibited

Funded accounts do not automatically inherit these restrictions.

32. Open Position Limit

Challenge:

Maximum open positions = 10

Pending orders do not count until executed.

If execution would create position 11:

REJECT EXECUTION

Do not create the position and then repair it.

33. Scalping (Historical completion contract)

Classification:

holding time < 5 minutes (trades held >= 5:00 minutes are non-scalping)

Dilution Gate:

Evaluated when profit target is reached (Phase Completion Review) and during EOD accounting.

Historical scalping contract only: If scalping profit contribution > 20% of total net profit, notify the trader and keep the phase active, continuing to trade until the ratio is diluted to <= 20% before phase advancement can be approved.

There is NO scalping-only account failure.

34. News Trading

High-impact events only.

Restricted window:

5 minutes before
through
5 minutes after

Challenge restrictions include:

opening;

manual close;

SL/TP modification;

pending-order placement;

pending cancellation;

pending execution.

Pre-existing SL/TP may execute but still counts as a violation.

Enforcement:

1st violation → WARNING
2nd violation → FAIL

35. Breach Processing

Required sequence:

detect breach
→ claim breach idempotently
→ reject new trading
→ cancel pending
→ close open positions
→ settle
→ FAILED
→ notify
→ audit

Repeated ticks/events must not cause duplicate liquidation.

36. Challenge Reset

Failed challenge may:

buy new challenge
or
buy reset of same phase

Reset price:

overall P&L <= 0
→ base price

positive P&L:
Phase 1 → 10× base
Phase 2 → 20× base
Phase 3 → 30× base

37. Free Challenge Reset

Only SUPER_ADMIN for:

gift;

giveaway;

promotion;

verified technical compensation.

Must be audited.

38. Funded Entry

Required:

Final challenge approval
+
KYC APPROVED

Then trader chooses permanently:

NON_SCALING
or
SCALING

Do not allow switching later.

39. Funded Risk

Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.


40. Funded Payout — Non-Scaling

Trader 100%
Firm 0%

Minimum:

$50

No cooldown.

Payoutable:

realized profit above original funded baseline

Full or partial.

41. Funded Reset

Only:

NON_SCALING

after breach.

Price:

1.5% of account size

Scaling funded accounts cannot reset.

42. Scaling Program

Maximum:

5 doublings

Scaling +2% target uses EQUITY (Equity >= Baseline × 1.02).

When Equity reaches/crosses Baseline × 1.02:
→ Cancel pending orders
→ Market-close open positions
→ Lock trading immediately
→ Settle account
→ Remove overshoot via explicit ledger adjustment
→ Process exact gross qualifying payout = 2% baseline

Two PAID qualifying payouts:

→ SUPER_ADMIN scaling review

No automatic scaling.

43. Scaling Review

Admin may:

APPROVE
HOLD
REJECT_CONTINUE
REJECT_BREACH

APPROVE:

size ×2
new baseline
counter 0/2

REJECT_CONTINUE:

same size
same baseline
counter 0/2

44. Scaling Split

Before final level:

50% trader
50% firm

At final level:

90% trader
10% firm

45. Scaling Overshoot

If trader exceeds the +2% target before lock/settlement:

only exact 2% is qualifying gross profit
overshoot does not carry

Use explicit ledger/account adjustment.

Do not silently overwrite balance.

46. Payout Preconditions

Before payout request:

Open positions = 0
Pending orders = 0
Eligible profit exists
Password re-entry complete

One active payout per funded account.

47. Payout Destination

Trader submits:

asset
network
wallet
confirm wallet

After submission:

asset immutable
network immutable
wallet immutable

No admin edit.

Wrong destination:

reject/cancel
→ new request

48. Payout State Machine

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Alternatives:

REJECTED
CANCELLED

Trader cannot cancel.

No automatic expiry.

49. Payout Reduction

Admin may reduce.

Admin may not increase.

Difference:

PAYOUT_FORFEITURE

and cannot be requested later.

50. Payout Reject

Admin explicitly chooses:

KEEP
or
FORFEIT

with reason.

51. Payout Fee

Firm pays network/provider fee.

Do not subtract it from approved trader payout.

52. Payout TXID

Do not expose blockchain transaction hash/TXID to trader.

It may be stored internally for reconciliation.

53. Payout SLA

Processing target is admin-configurable.

Do not hardcode 24/48/72h as permanent business logic.

54. Challenge Payments

Challenge payment rails:

BTC
USDT

Challenge created only after:

PaymentProvider → CONFIRMED

Do not hardcode blockchain confirmation count.

55. Underpayment / Overpayment

→ MISMATCH_REVIEW

No automatic refund/credit/failure.

56. Coupons

Coupon types:

percentage
fixed

May reduce purchase to:

$0

Coupon and affiliate code cannot be combined.

57. Affiliates

Attribution:
per purchase code

No permanent cookie ownership.

Self-referral is currently allowed.

Tier count window:
LIFETIME qualifying confirmed Affiliate purchases

Tier rates:
1–50    10%
51–200  15%
201–500 25%
501+    35%

Admin override:
FULL REPLACEMENT RATE (e.g. tier 15%, override 22% -> effective 22%, NOT 15%+22%).

Commission recognition:
Payment CONFIRMED + Challenge successfully created.

Historical commission rate is snapshotted at creation.

Refund reverses commission using immutable compensating reversal.

Unresolved items preserved as TBD:
- Does a refunded purchase reduce lifetime tier count? (TBD)
- Recovery treatment when commission was already PAID before source refund? (TBD)

58. KYC

KYC occurs:

after final challenge approval

Funded activation blocked until:

APPROVED

Current KYC is manual in-platform.

59. Duplicate Identity

Suspected duplicate verified identity:

FLAG FOR REVIEW

Do not automatically ban.

60. Fraud Signals

Fraud system may correlate:

IP;

application device/client ID;

sessions;

user-agent;

payout wallet;

KYC signals;

account links;

login patterns;

affiliate patterns.

Correlation alone is not proof.

61. IP Logging

Log security-relevant IP/device/session activity.

Do not rely on IP alone as proof of fraud.

Browser device ID is an application identifier, not guaranteed hardware CID.

62. Sessions

Maximum active trader sessions/devices is admin-configurable.

Trader Security page shows:

sessions;

device/user-agent;

IP;

approximate location where available;

login time;

last active;

logout;

logout all.

63. User Suspension

Suspended user:

login disabled
trading disabled
payout disabled
sessions revoked
history retained

64. User Deletion

Do not hard-delete required financial/trading/audit/compliance history.

Deactivate/anonymize personal data where legally appropriate.

65. Country Restrictions

Default:

allow

unless country is in admin denylist.

Production availability still requires legal/compliance review.

66. Human Display IDs (Historical contracts only)

Canonical formats:

User:
#000000001

1-Step:
1S000001

2-Step:
2S1P000001
2S2P000001

3-Step:
3S1P000001
3S2P000001
3S3P000001

Funded:
F0000001

Challenge reset:

2S1P000001-R1

Internal database PK must remain opaque.

67. Display ID Sequences (Historical contracts only)

Use separate number sequences for:

users;

1-Step;

2-Step;

3-Step;

funded.

Do not use MAX(id)+1.

Use transactional/sequence allocation.

68. Challenge Phase Accounts (Historical contracts only)

Each challenge phase gets a separate TradingAccount/public account ID.

Do not reuse Phase 1 trading history inside Phase 2.

69. Competition Accounts

Competition uses isolated TradingAccount.

Never mix challenge/funded balances or rules.

Free entry at launch.

70. Notifications

Trader notifications primarily use:

top-right bell

No dedicated notifications page required.

Support:

unread badge;

mark read;

mark all;

deep links.

71. Admin

Launch has:

one SUPER_ADMIN

No additional admin roles unless requirements change.

Admin uses separate login + mandatory 2FA.

72. Support

Support Agent is a separate identity/application.

Support must not have SUPER_ADMIN powers.

Permission checks are server-side.

73. Critical Admin Actions

Sensitive actions require:

confirmation;

reason;

audit.

Critical financial/system actions may additionally require:

password re-entry;

2FA re-auth.

74. Emergency Controls

Separate controls:

Disable new trading/pending execution
Emergency close all positions

Emergency close is highly protected.

Do not merge these into one ambiguous button.

75. Platform Modes

Supported:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

Must be durable and server-enforced.

76. Manual Trade Correction

Never silently edit historical trade execution.

Verified technical correction:

original execution
+ correction/compensating record
+ before/after
+ reason
+ actor
+ timestamp
+ audit

77. PostgreSQL

PostgreSQL is durable business/financial truth.

Use:

foreign keys;

unique constraints;

transactions;

row locks;

idempotency;

explicit states.

78. Drizzle / Raw SQL

Use Drizzle normally.

Raw pg/SQL is acceptable for:

locking;

complex transactions;

performance-critical query.

Always parameterize.

79. Redis

Redis may support:

BullMQ;

Socket.IO;

cache;

rate limit;

presence;

coordination.

Redis is not sole financial truth.

80. Transactional Outbox

When a durable state change must trigger async work:

state mutation
+
outbox row

in the same DB transaction.

81. Idempotency

Financial/critical mutation must answer:

What happens if this runs twice?

Required for:

payment confirmation;

challenge creation;

reset;

payout;

refund;

scaling;

balance adjustment;

affiliate commission;

breach.

82. Row Locks

Use DB row locking/atomic constraints for:

payout;

phase progression;

scaling;

coupon usage;

payment confirmation;

balance adjustment.

Do not use Redis as sole DB consistency lock.

83. Ledger

Financial history is append-oriented.

Do not update/delete historical ledger entries to fix a mistake.

Use compensating entries.

84. Audit

Privileged action history is append-oriented.

Do not provide normal admin UI to edit/delete audit entries.

85. Decimal Safety

Use Decimal.js/value objects.

Do not use native floating-point for authoritative:

money;

P&L;

balance;

equity;

payout;

commission;

percentages where precision matters.

86. Time

Store absolute timestamps in UTC.

Use explicit broker/MT5 server-time conversion for:

daily loss reset;

consistency day;

broker-day rules.

Do not use browser timezone for risk calculations.

87. External Providers

Provider boundaries:

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
SmsProvider
EconomicCalendarProvider

Raw provider types stop at adapter boundary.

KYC is permanently implemented as the in-platform manual workflow. Do not create a KYC
verification-provider interface, adapter, webhook, polling/reconciliation path, provider selection
variable or provider-specific persistence. This prohibition does not apply to `StorageProvider`,
which stores private KYC document objects while PostgreSQL stores encrypted PII, metadata and
private object references.

87A. Locked Provider Rule — Incoming PaymentProvider

Incoming PaymentProvider = Plisio (`PlisioPaymentProvider`, hosted invoice API).
Status: SELECTED (production shop/credentials/high-risk approval PENDING).

Non-negotiable rules:
- Do not replace Plisio with BTCPay Server, Stripe, CoinPayments, Coinbase, or another provider unless Product/Architecture documentation is formally updated.
- Do not assume Plisio is the outgoing PayoutProvider. Incoming payments and outgoing payouts use separate provider boundaries.
- Enable only business-approved Plisio currency/network identifiers confirmed through the shop and supported-currencies API; do not invent network support.
- A client redirect is never payment authority. Only a verified `completed` callback or authenticated reconciliation result can confirm payment.
- There is no automatic/Admin crypto refund or Plisio withdrawal workflow in the incoming-payment integration.
- Follow `PLISIO-INTEGRATION.md` for the technical, dashboard, cutover, and recovery contract. `BTCPAY-SERVER-INTEGRATION.md` is a historical tombstone only.

87B. Locked Provider Rule — EmailProvider

EmailProvider = Resend (ResendEmailProvider).
Status: SELECTED (production account/domain/API credentials PENDING).

Non-negotiable rules:
- Raw Resend payloads stop at the ResendEmailProvider adapter boundary (unknown → provider validation → normalization → internal EmailProvider contract).
- Provider-specific webhook signature/authenticity verification belongs inside the Resend adapter.
- Never log or expose Resend API keys, webhook secrets, or credentials.
- Retain operational email suppression (hard bounce, spam complaint, provider suppression); this is NOT a user preference center.
- Do NOT create a user notification preference center, user_notification_preferences table, or notification preferences API/page at launch.

87C. Locked Launch Rules — Domain Specifics

- Certificates: Launch public verification is DISABLED (no public page, API, public_hash, or QR). Numbers formatted CERT-00000001, CERT-00000002... Regenerate requires reason/audit (no fresh reauth); Revoke requires fresh Admin password + fresh TOTP + reason + audit. Retention duration is TBD.
- Competition Cash Prizes: Real cash prize payout strictly requires KYC APPROVED. DEMO/TEST/SIMULATION never receive real cash prizes. Non-cash rewards do not automatically require KYC unless specified.
- Funded Risk: New one-step funded accounts have 2% daily DD at 00:00 UTC. Funded does not inherit challenge restrictions (10 open positions, scalping, news, EA/bots, copy trading, hedging, consistency, 30-day timer). Uses canonical 2% static max drawdown.
- Swap: Uses explicit immutable ledger event types SWAP_CHARGE and SWAP_CREDIT. Alters balance, participates in net realized trading P&L, appears in dispute evidence. No silent overwrites.
- Challenge Reset: ResetPnl = net realized trading P&L of the failed ChallengePhaseAttempt after mandatory liquidation/settlement (includes trade P&L, commission, swap). Pricing: ResetPnl <= 0 → base; ResetPnl > 0 → P1: 10× base, P2: 20× base, P3: 30× base.
- Coupons: PERCENTAGE or FIXED; one per purchase; coupon OR affiliate code, never both; $0 checkout creates challenge immediately with no Plisio invoice / blockchain transaction.
- Transparency: REAL DATA ONLY. Never publish fake payouts, users, trader counts, recent activity, testimonials, or reserve coverage. Numeric reserve coverage remains disabled (formula TBD).
- TrustedDevice: FUTURE — NOT IMPLEMENTED AT LAUNCH. No DB table, API, or frontend at launch.
- Market Data: Zero synthetic/fake production ticks during feed outage. Reconnect, validate fresh quotes, reconcile, then READY.

88. Provider Failure

Map raw provider errors to internal provider errors.

Set explicit timeout.

Retry only when safe.

Never blindly retry uncertain payout send.

89. Webhooks

Verify:

provider signature;

event identity;

replay/idempotency;

schema.

Do not trust unsigned webhook payloads.

90. Secrets

Never commit or log:

passwords;

JWT/session secrets;

provider API keys;

DB credentials;

Redis credentials;

2FA secrets;

encryption keys;

MT5 credentials.

91. File Uploads

KYC/support files:

private object storage;

safe generated object key;

size limits;

content-type validation;

authorized temporary access.

Do not trust filename/extension alone.

92. API Rules

API routes should represent use cases.

Do not create generic endpoints like:

PATCH /admin/table/:table/:id

for unrestricted mutation.

93. Error Contracts

Use typed stable codes.

Do not expose:

stack traces;

SQL;

provider secrets;

internal DB errors.

94. Realtime

Socket.IO rooms must be server-authorized.

Do not allow a client to subscribe to another user's account simply by knowing an ID.

95. Reconnect

Realtime is not durable truth.

After reconnect:

load latest snapshot
→ process new events

Do not assume every socket event was received.

96. Frontend

Frontend is a presentation layer.

It may display estimates, but authoritative rules belong server-side.

Do not duplicate risk engine logic in React.

97. Design System

Use shared UI primitives/tokens.

Avoid random hardcoded design values across pages.

Keep:

web
admin
support

visually related but purpose-appropriate.

98. Testing

Every business rule needs automated test coverage at appropriate layer.

Critical formula tests include:

below threshold
exact threshold
above threshold

Concurrency/idempotency tests are mandatory for critical mutations.

99. Trading Tests

Must cover:

market buy/sell;

bid/ask;

margin rejection;

10-position limit;

simultaneous position race;

SL crossing;

TP crossing;

pending trigger;

spread markup;

slippage;

feed outage;

Engine restart;

breach idempotency.

100. Financial Tests

Must cover:

duplicate webhook;

challenge creation exactly once;

payout one-active constraint;

reduction forfeiture;

KEEP/FORFEIT;

scaling 2%;

50/50;

90/10;

overshoot;

affiliate reversal;

duplicate payout send prevention.

101. Security Tests

Must cover:

ownership;

role isolation;

admin 2FA;

session revoke;

support restrictions;

suspicious-login logging;

fraud signal behavior;

webhook validation;

secret redaction.

102. Repository Boundaries

Do not create god files.

Preferred source file size:

50–250 lines

Review:

250–400

Usually split:

>400

Large files are allowed only when responsibility genuinely requires it and must be reviewed.

103. No Generic utils.ts

Avoid dumping unrelated helpers into:

utils.ts
helpers.ts
common.ts
misc.ts

Use focused modules.

104. No Giant Services

Avoid:

TradingService
AdminService
PlatformService

containing hundreds of unrelated methods.

Prefer focused:

use cases;

policies;

repositories;

adapters.

105. Controllers

Controller responsibility:

authenticate
validate
call use case
map response

Do not implement large business workflows inside controller.

106. Strict TypeScript

No broad:

any

Use:

unknown
→ validate
→ typed value

107. Tests Before Refactors

When touching critical existing behavior:

identify current documented behavior;

add/confirm tests;

refactor;

re-run;

compare.

Do not rewrite trading/risk logic without deterministic regression tests.

108. Performance

Initial capacity target:

~1,000 concurrent/logged-in users
~10k–25k open trades

Do not claim support until load-tested.

109. No Premature Infrastructure

Do not introduce by default:

Kubernetes
Kafka
Elasticsearch
multiple primary databases
graph database
service mesh
large microservice fleet

Use existing architecture unless metrics justify change.

110. Engine Scaling

If single Engine reaches measured limit:

measure
→ profile
→ optimize
→ ADR
→ design sharding/fencing

Do not simply run multiple active Engine replicas against same accounts.

111. Observability

Critical paths should have:

structured logs;

correlation ID;

metrics;

health;

audit where appropriate.

Do not log every market tick at INFO.

112. Incident Safety

When uncertain during a production incident:

fail safe
preserve evidence
avoid duplicate financial action
reconcile before retry

Read:

33-INCIDENT-RUNBOOKS.md

before improvising dangerous recovery logic.

113. Architecture Changes

Examples requiring ADR:

converting API to microservices;

splitting DB;

adding Kafka;

Engine sharding;

moving risk logic out of Engine;

introducing new durable event store;

changing provider architecture;

changing auth architecture;

changing execution ownership.

Create/update ADR before implementation.

114. Documentation Changes

If code behavior changes intentionally:

update code
+
update tests
+
update relevant docs

Do not leave documentation knowingly stale.

115. Documentation Is Not Optional

An AI agent must not say:

"code is source of truth"

for this project.

The locked documentation hierarchy is intentional.

116. Do Not Silently Correct Product Decisions

Even if an AI believes another prop-firm rule is more common, it must not replace the documented rule.

Example:

Current funded non-scaling split is:

100/0

Do not silently change to:

80/20
90/10

because it appears more typical.

117. Do Not Add Hidden Restrictions

Forbidden without documented requirement:

mandatory stop loss;

maximum lot size;

minimum trading days;

inactivity failure;

payout cooldown;

weekend close rule;

overnight restriction;

crypto instruments;

auto KYC at registration;

auto fraud ban.

118. Do Not Build Fake Transparency

Public transparency metrics must be real.

Never insert:

fake payouts;

fake traders;

fake testimonials;

fake reserve numbers;

fake recent activity

into production UI.

Demo/test data must be visibly labeled.

119. Competition Test Data

Entries of type:

TEST
DEMO
SIMULATION

must never receive real competition prizes.

Do not include them in real public prize ranking.

120. Support Privacy

Support agents must not automatically see:

full KYC documents;

unrelated fraud-linked users;

secrets;

admin financial controls.

Respect support permission scope.

121. Fraud Privacy

Fraud link data is SUPER_ADMIN-sensitive.

Do not expose cross-account relationship data to traders.

122. Database Migration Rules

commit migrations;

do not edit already-applied production migrations;

use expand/migrate/contract for risky changes;

destructive changes require backup/recovery consideration.

123. Backup

Production PostgreSQL:

automated backups
+
PITR where supported

Do not call backup complete until restore procedure has been tested.

124. Local V2 Isolation

V2 development environment must not use V1 database or volumes.

Recommended local ports:

web      3000
admin    3001
support  3002
api      4000
engine   4100
postgres 5433
redis    6380

125. CI

Minimum:

format
lint
typecheck
unit
integration
build
selected E2E

Critical failures block merge.

126. Git Changes

Keep commits coherent.

Do not combine:

mass formatting
+
schema migration
+
business-rule change
+
UI redesign

in one unreviewable commit.

127. AI Task Workflow

For every non-trivial coding task:

1. Read required docs
2. Identify affected bounded context
3. Inspect only relevant V2 code
4. State documented behavior
5. Identify required files
6. Implement smallest coherent change
7. Add/update tests
8. Run formatting/lint/typecheck/tests
9. Report changes
10. Report unresolved conflicts

128. AI Review Workflow

When reviewing code:

Do not assume unseen code
Do not invent bugs
Separate confirmed defects from suspicious items
Reference exact file/function
Explain impact
Give fix direction
Request missing files when necessary

129. Security Review Workflow

When code handles:

auth
payment
payout
ledger
KYC
fraud
admin
webhook
trade execution
risk

review additionally for:

authorization;

race condition;

idempotency;

secret leakage;

logging;

audit;

input validation;

transaction boundary.

130. Completion Rule

Do not declare a feature complete merely because:

it compiles

A feature is complete when:

documented behavior implemented;

data integrity addressed;

errors handled;

security enforced;

tests pass;

observability added where needed;

docs updated if behavior changed.

131. Stop Conditions

An AI agent must stop and report instead of guessing when:

authoritative docs conflict;

requested behavior contradicts higher-authority rule;

required architecture change lacks approval/ADR;

financial behavior is ambiguous;

security requirement is unsafe/unclear;

unseen code is required to prove a defect;

provider behavior cannot be confirmed.

132. Safe Defaults

When implementation detail is not a business decision, prefer:

explicit validation
fail closed
idempotency
transactions
least privilege
immutable history
provider abstraction
bounded retry
structured logging
reconciliation

133. Final Reminder

PropFirm V2 is not a generic trading demo.

It contains:

real financial workflows
live trading simulation/execution
challenge risk rules
funded payouts
crypto payment rails
KYC data
fraud signals
privileged admin actions

Every AI-assisted implementation must prioritize:

Correctness
Security
Auditability
Data integrity
Determinism
Maintainability

over speed of code generation.

If unsure:

READ THE DOCS
DO NOT INVENT
DO NOT TOUCH V1
REPORT THE CONFLICT
