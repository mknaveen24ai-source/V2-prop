ROADMAP.md

Current product/risk authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). New sales have one evaluation; retained multi-phase and scalping-hold examples describe historical contracts only.

Project: PropFirm V2
Status: Implementation roadmap
Purpose: Define the recommended build sequence for PropFirm V2 from clean repository foundation to production launch.

1. Roadmap Principles

PropFirm V2 should be built in dependency order.

Do not build the project as:

frontend first
→ random backend endpoints
→ trading later
→ patch risk bugs
→ patch finance bugs

Build instead as:

Foundation
→ Contracts
→ Database
→ Domain
→ Business Rules
→ Auth/Security
→ Mock Trading Engine
→ Risk Engine
→ Trading API
→ Ledger
→ Payments
→ Payouts
→ Funded/Scaling
→ KYC
→ Admin
→ Support
→ Realtime
→ Frontend
→ Providers
→ Testing
→ Staging
→ Production

Correctness comes before visual polish.

2. Development Strategy

Use incremental, deployable slices.

Every milestone should ideally finish with:

typecheck
lint
unit tests
integration tests
build
relevant E2E
documentation update

Do not wait until the end to add tests.

3. Phase 0 — Documentation Baseline

Goal

Lock the project rules before major implementation.

Required Docs

00-PROJECT-OVERVIEW.md
01-PRODUCT-REQUIREMENTS.md
02-ARCHITECTURE.md
03-DOMAIN-MODEL.md
04-BUSINESS-RULES.md
05-DATABASE-DESIGN.md
06-API-CONTRACTS.md
07-AUTH-SECURITY.md
08-RBAC-PERMISSIONS.md
09-TRADING-ENGINE.md
10-RISK-ENGINE.md
11-CHALLENGE-RULES.md
12-PAYMENTS-PAYOUTS.md
13-KYC-COMPLIANCE.md
14-ADMIN-PORTAL.md
15-SUPPORT-WORKSPACE.md
16-FRONTEND-UX.md
17-DESIGN-SYSTEM.md
18-CODING-STANDARDS.md
19-REPOSITORY-MAP.md
20-TESTING-STRATEGY.md
21-ERROR-HANDLING.md
22-OBSERVABILITY.md
23-DEPLOYMENT-INFRA.md
24-ENVIRONMENT-CONFIG.md
25-REALTIME-EVENTS.md
26-DATA-INTEGRITY.md
27-LEDGER-FINANCIAL-MODEL.md
28-MARKET-DATA.md
29-COMPETITIONS.md
30-NOTIFICATIONS.md
31-PROVIDER-INTEGRATIONS.md
32-PERFORMANCE-SCALING.md
33-INCIDENT-RUNBOOKS.md
34-ADR/README.md
AI-INSTRUCTIONS.md
BUSINESS-MODEL.md
CHANGELOG.md
ROADMAP.md

Exit Criteria

Docs are internally consistent.

AI/Codex hierarchy is explicit.

V1 reuse is forbidden by default.

Major financial/risk formulas are locked.

4. Phase 1 — Repository Foundation

Goal

Create the clean V2 monorepo and shared development tooling.

Build

apps/
  web
  admin
  support
  api
  engine
  worker

packages/
  database
  contracts
  shared
  ui
  config
  providers

infra/
docs/
tests/
.github/

Tooling

Set up:

pnpm
Turborepo
TypeScript strict mode
ESLint
Prettier
Vitest
environment validation
GitHub Actions

Important

Do not import anything from V1.

Exit Criteria

pnpm install
pnpm format
pnpm lint
pnpm typecheck
pnpm test
pnpm build

all pass.

5. Phase 2 — Shared Contracts and Core Primitives

Goal

Create the types/value objects used everywhere before feature code starts duplicating them.

Build

packages/contracts

IDs
API DTOs
Realtime events
Error codes
Provider contracts
State enums

packages/shared

Money
Decimal utilities
Percentage
Clock
Broker trading day
Result/Error types
Public ID formatting

Required Public IDs

User:
#000000001

One-step:
1S000001

Historical multi-phase display IDs remain readable.

Funded:
F0000001

Reset:
2S1P000001-R1

Exit Criteria

No duplicate money/ID/time logic across apps.

Decimal handling tested.

Public ID formatting tested.

6. Phase 3 — Database Foundation

Goal

Create the durable PostgreSQL model before implementing business workflows.

Build First

users
profiles
credentials
sessions
security_events
admin identity
support agents
display_id_counters
challenge_products
challenge_phase_templates

Then:

challenge_orders
challenges
challenge_phases
challenge_phase_attempts
trading_accounts
orders
positions
trade_executions
risk states
funded accounts
payments
payouts
ledger
KYC
fraud
competitions
notifications
support
audit
outbox
idempotency

Critical Requirements

Foreign keys.

Unique constraints.

Partial unique indexes.

Numeric/Decimal-safe fields.

Opaque PKs.

Separate display IDs.

Append-oriented ledger/audit.

No MAX(id)+1.

Exit Criteria

Migrations run cleanly from empty DB.

Integration tests validate constraints.

V2 database fully isolated from V1.

7. Phase 4 — Domain Model Implementation

Goal

Implement core state machines and invariants without infrastructure coupling.

Build

Identity

User
TraderProfile
Session

Challenge

Challenge
ChallengePhase
ChallengePhaseAttempt
ChallengeReview

Trading

TradingAccount
Order
Position
TradeExecution
AccountEvent

Risk

DailyLossState
TrailingDrawdownState
StaticDrawdownState
RuleViolation
RiskBreach

Funded

FundedAccount
FundedModeSelection
ScalingProgress
ScalingCycle
ScalingReview

Finance

Payment
PayoutRequest
LedgerEntry
BalanceAdjustment

Other

KycCase
Affiliate
Coupon
Competition
Notification
SupportTicket
AuditRecord

Exit Criteria

Domain unit tests pass.

Domain does not import NestJS/Drizzle/Redis/provider SDKs.

State transitions are explicit.

8. Phase 5 — Business Rules Engine

Goal

Implement all non-tick product rules as reusable domain/application policies.

Implement

Challenge

Pricing
Targets
30-day timer
Consistency
Reset pricing
Phase progression
Review eligibility

Funded

Mode selection
Payout eligibility
Funded reset eligibility
Scaling cycle
Scaling review

Commerce

Coupon eligibility
Affiliate attribution
Commission tiers

Required Tests

Include exact boundaries.

Example:

Consistency = 20.000% → pass
Consistency = 20.001% → fail

9. Phase 6 — Authentication and Security

Goal

Secure the platform before financial/trading interfaces become usable.

Trader Auth

Build:

Register
Email verification
Login
Logout
Refresh/session handling
Forgot password
Reset password
Session list
Logout one
Logout all

Admin Auth

Build:

/admin/login
mandatory 2FA
session expiry
critical-action re-auth
security logs
logout all

Support Auth

Separate account/session surface.

Fraud Logging

Capture:

IP
device/client ID
user-agent
session
login success/failure
timestamps
security events

Exit Criteria

Role isolation tests.

Session revocation tests.

Admin 2FA tests.

Suspended users blocked.

Secrets redacted.

10. Phase 7 — Provider Abstraction Layer

Goal

Build interfaces before real external providers.

Create

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
SmsProvider
EconomicCalendarProvider

First Implementations

MockMarketDataProvider
MockPaymentProvider
MockPayoutProvider
MockEmailProvider
Local/TestStorageProvider
MockEconomicCalendarProvider

Exit Criteria

Business code has zero direct dependency on real vendor SDKs.

11. Phase 8 — Mock Market Data

Goal

Make the Engine completely testable before live provider integration.

Mock Scenarios

flat
uptrend
downtrend
spread widening
gap
disconnect
reconnect
out-of-order ticks
SL crossing
TP crossing
pending trigger
drawdown breach

Exit Criteria

Tests can deterministically reproduce trading/risk scenarios.

12. Phase 9 — Trading Engine Core

Goal

Implement the live execution core.

Build in Order

market-data normalization
quote state
account runtime state
orders
positions
pricing
margin
execution
SL/TP
partial close
close all
persistence
reconciliation

Execution Rules

Implement:

Buy at ask
Sell at bid
Long close at bid
Short close at ask
Provider spread + optional markup
Per-symbol slippage
Provider commission + override
Provider swap + override

Exit Criteria

Market buy/sell works.

Position creation works.

Partial close works.

Pending orders work.

Feed failure fails safe.

Restart restores state.

13. Phase 10 — Challenge Risk Engine

Goal

Implement live challenge risk enforcement.

Implement

Daily Loss

2%
Day 1 pre-reset = starting balance
afterward reference = EOD closed balance
00:00 UTC reset

Trailing DD

4%
highest balance

Position Limit

10 open positions

Consistency

40% for current v2 One-Step new sales; purchased v1 retains 50%.
Qualification uses persisted settled equity at a flat-account boundary; see
[P0-004B](P0-004B-AUTO-QUALIFICATION.md).

Scalping

<5 minutes
>20% profit contribution
phase review dilution gate (no scalping-only breach)

News

high impact
T-5m to T+5m
warning → fail

Exit Criteria

All threshold and concurrency tests pass.

14. Phase 11 — Breach Processing

Goal

Make account failure deterministic and crash-safe.

Required Flow

detect
→ claim breach
→ reject new
→ cancel pending
→ close positions
→ settle
→ FAILED
→ notify
→ audit

Critical Tests

same breach tick repeated
Engine crash during liquidation
restart during BREACH_PROCESSING
multiple risk triggers same account

Exactly one terminal failure.

15. Phase 12 — Challenge API

Goal

Expose challenge lifecycle to trader/admin apps.

Build

challenge catalog
challenge order
challenge list/detail
phase progress
phase attempt
reset order
admin review queue
approve
hold
reject

Exit Criteria

One-step evaluation completes through the separately authorized admin review lifecycle using mock payment/market data.

16. Phase 13 — Challenge Payments

Goal

Enable BTC/USDT challenge purchase workflow.

Build

payment creation
status normalization
webhook verification
confirmation
mismatch review
expiry
refund
challenge creation

Critical Rule

CONFIRMED
→ exactly one challenge

Exit Criteria

Duplicate webhooks cannot create duplicate challenge.

17. Phase 14 — Coupons

Goal

Implement promotional checkout safely.

Build

percentage
fixed
usage limit
expiry
min purchase
size/model applicability
one-time per user
reusable
100% discount

Critical Race Test

Two users attempting final remaining coupon usage.

Only valid configured count succeeds.

18. Phase 15 — Affiliates

Goal

Implement full per-purchase affiliate flow.

Build

affiliate profile
code
attribution
tier calculation
admin override
commission ledger
refund reversal
payout request

Tier Rules (Lifetime Qualifying Purchases)

1–50    10%
51–200  15%
201–500 25%
501+    35%

Admin override is a FULL REPLACEMENT RATE.

19. Phase 16 — KYC

Goal

Gate funded activation behind KYC.

Build

KYC case
submission
secure uploads
manual review
resubmission
approval/rejection
duplicate identity signal

Exit Criteria

Funded activation impossible without KYC APPROVED.

20. Phase 17 — Funded Account Lifecycle

Goal

Create funded account after challenge + KYC.

Build

funded creation
mode-selection screen/API
NON_SCALING
SCALING
static drawdown
funded breach

Critical Rule

Mode becomes immutable after activation.

21. Phase 18 — Non-Scaling Payouts

Goal

Implement 100/0 funded payout flow.

Build

eligibility
minimum $50
full/partial request
flat-account requirement
wallet confirmation
password re-entry
admin review
approve/reduce
reject KEEP/FORFEIT
processing
paid
certificate event

Exit Criteria

Original payout/DD baseline remains unchanged after payouts.

22. Phase 19 — Non-Scaling Funded Reset

Goal

Allow failed non-scaling funded reset.

Rule

reset price = 1.5% account size

Build

reset order
payment
fresh funded trading account/state
historical retention

Scaling accounts must reject reset.

23. Phase 20 — Scaling Program

Goal

Implement full scaling lifecycle.

Build

+2% equity target
market-close open positions & cancel pending orders
account lock
exact gross qualifying payout
50/50 split
2 paid payouts
admin scaling review
approve 2×
hold
reject continue
reject breach
5 levels
final 90/10
overshoot ledger adjustment

Critical Tests

exact 2%;

overshoot;

duplicate payout;

counter increment only after PAID;

duplicate scale approval;

final level behavior.

24. Phase 21 — Ledger / Finance

Goal

Make every financial movement auditable and reconcilable.

Implement

trade realized P&L
commission
swap
challenge purchase
resets
admin adjustment
payout debit
forfeiture
scaling split
network fee
affiliate commission
refund
corrections

Exit Criteria

Account balances can be reconciled to durable source events.

25. Phase 22 — Notifications

Goal

Deliver lifecycle/security information without coupling it to transactions.

Build

In-app:

bell
unread badge
mark read
mark all
deep links

Email:

verification
security
challenge
KYC
payout
competition
support

Use outbox/worker.

26. Phase 23 — Realtime

Goal

Make trading/account state live.

Build

Socket auth
user rooms
account rooms
symbol rooms
quote events
order events
position events
risk events
payout events
notification events
support ticket rooms

Reconnect

snapshot
→ sequence
→ live events

27. Phase 24 — Trader Portal Core UI

Goal

Build trader-facing product after core APIs are stable.

Route Priority

1. Auth
2. Dashboard
3. Trading Terminal
4. Accounts
5. Challenge Progress
6. Trades
7. Analytics
8. KYC
9. Payouts
10. Competitions
11. Certificates
12. Support
13. Settings

28. Phase 25 — Trading Terminal UI

Build

watchlist
chart
market/limit/stop
buy/sell
lot
SL/TP
margin estimate
positions
pending
history
account events
partial close
close
close all
feed status

Frontend is not authoritative.

29. Phase 26 — Trader Dashboard / Challenge UX

Build

account selector
balance
equity
P&L
daily loss
max loss
target
phase deadline
consistency
warnings
recent trades
equity chart
payout status

Use human account IDs.

30. Phase 27 — Analytics

Build

summary
equity curve
P&L heatmap
calendar
drawdown
symbol
session
day
time
long/short
risk
duration
streak
consistency

Add worker aggregates where queries become expensive.

31. Phase 28 — SUPER_ADMIN Portal

Build Order

login/2FA
dashboard
command center
global search
users
accounts
trades
risk
challenge reviews
KYC
payments
payouts
finance
fraud
affiliates
coupons
competitions
support oversight
certificates
transparency
audit
system
settings

32. Phase 29 — Fraud Center

Build

shared IP
shared device
shared wallet
duplicate KYC signals
suspicious login
linked accounts
affiliate patterns
fraud cases
risk score/signals
notes
admin disposition

Do not auto-ban solely from correlation.

33. Phase 30 — Support Workspace

Build

separate login
three-pane layout
queues
claim
transfer
escalate
resolve
reopen
live chat
internal notes
trader context
trade dispute timeline
analytics

Support permissions remain isolated from SUPER_ADMIN.

34. Phase 31 — Competitions

Build

free registration
competition account
configurable risk
configurable ranking
fixed/threshold start
leaderboard
DQ
audited corrections
rewards
certificates
test/demo participant labels

No real prize for non-real participants.

35. Phase 32 — Transparency

Build

Real metrics only:

total payouts
monthly payouts
funded traders
challenge purchases
pass/funded rates
average payout processing time
reserve coverage
recent activity

Admin overrides are audited.

36. Phase 33 — Certificates

Build

Challenge Passed
Funded
Payout
Competition Achievement

Generate asynchronously.

Store in object storage.

No public QR verification at launch.

37. Phase 34 — Economic Calendar Integration

Goal

Replace mock calendar with production provider.

Build

provider adapter
sync worker
HIGH-impact normalization
currency mapping
symbol mapping
admin correction
freshness monitoring

Test news restrictions again against real normalized data.

38. Phase 35 — Real Payment/Payout Provider

Goal

Implement locked `PlisioPaymentProvider` for incoming payments, and keep `PayoutProvider` separate for outgoing payouts.

Incoming Payment (Plisio):
1. Plisio hosted-invoice adapter and official-shape conformance suite
2. HMAC-SHA1 JSON callback verification and durable replay protection
3. Currency-switch invoice-family persistence
4. Worker reconciliation, `CREATE_UNKNOWN` order search, and confirmed-fulfillment recovery
5. Trader/Admin payment surfaces, analytics, and evidence-based provider health
6. Production shop/dashboard, supported-currency, static-egress, secret-rotation, and high-risk approval checklist
7. Historical BTCPay rows retained as read-only legacy history only

Outgoing Payouts (PayoutProvider):
1. Separate PayoutProvider interface implementation
2. Payout idempotency and SUPER_ADMIN approval flow
3. Payout status reconciliation and uncertainty handling

Validate:
- business-approved currencies returned/enabled by Plisio
- JSON callback signature security
- Under/overpayment to MISMATCH_REVIEW
- Exactly-once Challenge fulfillment on CONFIRMED

Do not hardcode unsupported networks.

39. Phase 36 — Real Storage / Email

Storage

Move to production object storage.

Validate:

private objects;

signed URLs;

KYC restrictions;

retention.

Email

Connect production provider.

Validate:

SPF/DKIM/DMARC at domain level;

delivery;

bounce handling;

rate limits.

40. Phase 37 — BiQuote Live Market Data Integration

Goal

Add the selected BiQuoteMarketDataProvider while retaining the deterministic mock provider and the
generic MarketDataProvider boundary.

Host

Engine server-side outbound SignalR connection

Flow

BiQuote
→ SignalR
→ BiQuote adapter
→ normalized market data
→ Engine

Validate Before Production

bid/ask;

symbol mapping;

digits;

point/tick size;

sessions;

commission;

swap;

No browser-direct provider connection. MT5/DWX remains an optional future adapter and is not launch
infrastructure.

timestamps;

broker day;

spread;

reconnect;

duplicate events;

gaps.

41. Phase 38 — Reconciliation Layer

Build and Validate

Engine startup reconciliation
trading reconciliation
payment reconciliation
payout reconciliation
affiliate reconciliation
scaling reconciliation
certificate reconciliation
outbox reconciliation

Admin should see unresolved reconciliation issues.

42. Phase 39 — Observability

Build

Pino logs
correlation IDs
health endpoints
metrics
dashboards
alerts
queue visibility
provider health
Engine metrics
DB metrics
Redis metrics
payout SLA metrics

43. Phase 40 — Incident Controls

Build

platform modes
disable new trading
emergency close all
incident audit
critical confirmation
re-auth
durable emergency job

Test only in controlled non-production first.

44. Phase 41 — Performance Testing

Required Target

Prove:

~1,000 concurrent/logged-in users
~10k–25k open trades

Test

API load
Socket load
order burst
tick rate
risk burst
DB load
Redis load
queue load
reconnect storm
Engine soak

45. Phase 42 — Security Testing

Validate

auth
RBAC
session revocation
2FA
rate limiting
CSRF/CORS
webhook signature
SQL injection protections
XSS
file uploads
KYC access
fraud privacy
secret redaction
admin critical actions

46. Phase 43 — Failure / Recovery Testing

Run:

Engine crash
market feed outage
Redis restart
PostgreSQL outage
provider timeout
duplicate webhook
uncertain payout send
queue failure
bad deploy
backup restore

Use INCIDENT-RUNBOOKS.md.

47. Phase 44 — Backup / Disaster Recovery

Before production:

automated backup
PITR where supported
restore drill
documented RPO
documented RTO

A backup that has never been restored is not considered fully validated.

48. Phase 45 — Staging

Staging should closely resemble production.

Use:

separate DB
separate Redis
separate provider sandbox
separate storage
separate secrets

Do not use production payout credentials in staging.

49. Phase 46 — Full End-to-End Staging Test

Run complete journey:

Register
→ Verify Email
→ Login
→ Buy Challenge
→ Confirm Payment
→ Trade
→ Hit Target
→ Admin Review
→ Next Phase
→ Final Pass
→ KYC
→ Funded Mode
→ Funded Trading
→ Payout
→ Admin Review
→ PAID
→ Certificate

Run for both:

NON_SCALING
SCALING

50. Phase 47 — Production Compliance Gate

Before launch, confirm:

18+ requirement
country availability
Terms
Privacy Policy
Risk Disclosure
KYC obligations
AML/sanctions obligations
crypto payment/payout provider approval
data retention
reserve transparency definition

Do not treat technical readiness as legal approval.

51. Phase 48 — Production Infrastructure

Deploy:

web
admin
support
api
engine
worker
PostgreSQL
Redis
object storage
reverse proxy/load balancer
monitoring
secrets

Provider connectivity:

Engine outbound HTTPS/SignalR to BiQuote

52. Phase 49 — Production Migration / Seed

Seed only required initial data:

SUPER_ADMIN
challenge product catalog
challenge phase templates
symbol definitions
platform leverage
platform defaults
supported providers
initial country policy

Do not seed fake public transparency data.

53. Phase 50 — Pre-Launch Smoke Test

Validate:

registration;

email;

login;

admin 2FA;

payment;

challenge creation;

quotes;

order execution;

risk;

phase review;

KYC upload;

funded activation;

payout;

notifications;

support;

audit;

backups.

54. Phase 51 — Controlled Launch

Recommended:

small user cohort
→ monitor
→ increase

Track:

errors;

Engine CPU;

feed health;

payout issues;

support volume;

fraud signals;

DB/Redis load.

Do not immediately market to maximum load before stability is proven.

55. Phase 52 — Post-Launch Stabilization

Focus on:

bugs
support issues
performance
provider reconciliation
fraud patterns
user UX friction
payment conversion
payout timing

Avoid large architecture rewrites during the first stabilization period unless required for safety.

56. Phase 53 — Product Optimization

After stable launch, optimize:

checkout conversion;

challenge dashboard;

trading terminal speed;

analytics;

support workflows;

KYC completion;

payout review time;

affiliate conversion;

competition engagement.

Use real data.

57. Phase 54 — Financial Analytics

Build business dashboards for:

challenge revenue
reset revenue
funded reset revenue
affiliate expense
scaling firm share
payout network fees
refunds
competition cost
CAC
LTV
gross margin
reserve coverage

58. Phase 55 — Capacity Review

When growth requires, review:

Engine load
DB load
Socket load
queue load
cost

Do not prematurely shard.

59. Phase 56 — Engine Scale-Up

First attempt:

profile
optimize
increase CPU/memory
improve indexes/data structures

before distributed sharding.

60. Phase 57 — Engine Sharding

Only after measured need.

Requires ADR.

Must include:

account → shard mapping
lease
epoch/fencing
safe handoff
reconciliation
warm standby
load balancing

61. Phase 58 — Read Scaling

If DB read load grows:

Consider:

read models
analytics aggregates
cache
read replica
partitioning

Do not use replica for critical payout/trading decisions.

62. Phase 59 — Additional Providers

Possible future additions:

secondary market provider
secondary payout provider
SMS provider
backup email provider

Provider interfaces already prepare for this.

KYC is intentionally excluded from provider expansion. Its permanent architecture is the
in-platform manual workflow reviewed only by `SUPER_ADMIN`; `StorageProvider` continues to hold
private document objects.

63. Phase 60 — Additional Admin Roles

Current launch:

SUPER_ADMIN only

If team grows, later consider:

Risk Admin
Finance Admin
KYC Admin
Operations Admin
Read-Only Admin

This is a future product/RBAC decision and must not be added silently.

64. Phase 61 — Mobile / PWA Optimization

After desktop product is stable:

responsive terminal refinement;

installable PWA if useful;

push notifications if later approved;

mobile account-management improvements.

Do not sacrifice trading clarity for mobile visual effects.

65. Phase 62 — Advanced Analytics

Possible future:

expectancy
R-multiple
MAE/MFE
risk-of-ruin
trade clustering
behavioral patterns
benchmark comparison

Only after core analytics is correct.

66. Phase 63 — Advanced Fraud Intelligence

Possible future:

stronger device intelligence;

graph-based link analysis;

behavioral models;

velocity rules;

payout-risk scoring.

Maintain:

signal != proof

unless deterministic violation exists.

67. Phase 64 — Public Trust Features

Possible future:

public certificate verification;

payout verification page;

proof-of-reserves integration;

public system status;

more transparency metrics.

Requires business/security review.

68. Features Explicitly Deferred

Do not implement unless roadmap/product is updated:

Instant Funding
Crypto trading instruments
Paid competitions
Public certificate verification
Public payout TXID
Additional admin roles
Kubernetes
Kafka
Elasticsearch
Graph database
Native mobile app
External KYC verification provider (forbidden by the permanent manual KYC decision)
Automatic fraud bans

69. Suggested Milestone Groups

For easier project management:

Milestone A — Foundation

Phases 0–7

Milestone B — Trading Core

Phases 8–15

Milestone C — Funded / Finance

Phases 16–24

Milestone D — Product Interfaces

Phases 25–33

Milestone E — Real Providers / Operations

Phases 34–43

Milestone F — Production

Phases 44–52

Milestone G — Growth

Phases 53+

70. Recommended First Development Sprint

Start with:

1. Verify monorepo
2. Lock TS/config/lint/test
3. Build contracts
4. Build Money/Decimal/Clock/Public IDs
5. Build PostgreSQL schema
6. Build migrations
7. Build repositories
8. Build challenge product domain
9. Build challenge account lifecycle
10. Build auth/session foundation

Do not start a live provider in the first development sprint.

71. Recommended Second Development Sprint

1. Mock market provider
2. Engine account state
3. Orders
4. Positions
5. Bid/ask execution
6. Margin
7. SL/TP
8. Risk daily loss
9. Trailing DD
10. Engine persistence/reconciliation

72. Recommended Third Development Sprint

1. Challenge restriction rules
2. Consistency
3. Scalping
4. News
5. Breach flow
6. Challenge review
7. Reset
8. Challenge API
9. Realtime account events
10. Trading terminal first functional version

73. Recommended Fourth Development Sprint

1. Payment mock/provider
2. Challenge checkout
3. Coupons
4. Affiliates
5. KYC
6. Funded creation
7. Funded mode
8. Funded risk
9. Payout eligibility
10. Ledger

74. Recommended Fifth Development Sprint

1. Non-scaling payouts
2. Funded resets
3. Scaling cycles
4. Scaling reviews
5. Admin finance
6. Fraud Center
7. Notifications
8. Certificates
9. Support
10. Competitions

75. Recommended Sixth Development Sprint

1. Real crypto payment provider
2. Real payout provider
3. Real storage
4. Real email
5. Economic calendar
6. BiQuote live market-data integration
7. Observability
8. Performance testing
9. Incident drills
10. Staging

76. Definition of Milestone Complete

A milestone is not complete because the UI exists.

A milestone is complete when:

business rule implemented
API contract correct
DB state correct
security enforced
tests pass
idempotency considered
errors handled
observability present
documentation updated

77. AI / Codex Execution Rule

AI should work one bounded task at a time.

Example:

Implement Challenge Daily Loss

not:

Build entire prop firm backend

Large broad prompts increase regression risk.

78. Recommended AI Workflow

For each task:

Read docs
→ inspect relevant files
→ state expected behavior
→ implement smallest slice
→ test
→ report
→ next slice

79. Code Review Gates

Critical changes require extra review:

Trading Engine
Risk Engine
Payments
Payouts
Ledger
KYC
Authentication
Admin financial controls
Database migrations
Provider webhooks
Emergency controls

80. Production Launch Gate

Do not launch until all are true:

Core challenge lifecycle tested
Funded lifecycle tested
Payout duplicate prevention tested
KYC protected
Admin 2FA enabled
Fraud/security logs working
Market feed fail-safe tested
Engine restart reconciliation tested
Backup restore tested
PITR configured where supported
Load target tested
Incident runbooks exercised
Legal/compliance reviewed
Real transparency only

81. Final Build Order Summary

DOCS
↓
MONOREPO
↓
CONTRACTS
↓
DATABASE
↓
DOMAIN
↓
BUSINESS RULES
↓
AUTH / SECURITY
↓
PROVIDER INTERFACES
↓
MOCK MARKET DATA
↓
TRADING ENGINE
↓
RISK ENGINE
↓
CHALLENGES
↓
PAYMENTS
↓
COUPONS / AFFILIATES
↓
KYC
↓
FUNDED
↓
LEDGER / PAYOUTS / SCALING
↓
REALTIME / NOTIFICATIONS
↓
TRADER UI
↓
ADMIN
↓
SUPPORT
↓
COMPETITIONS
↓
REAL PROVIDERS
↓
OPTIONAL FUTURE MT5/DWX ADAPTER
↓
OBSERVABILITY
↓
LOAD / SECURITY / FAILURE TESTING
↓
STAGING
↓
PRODUCTION
↓
STABILIZATION
↓
SCALE

82. Final Rule

Do not skip foundational work to make the website look finished.

For PropFirm V2:

Correct trading
+
correct risk
+
correct finance
+
correct security
+
correct data

must exist before the platform can be considered production-ready.

The frontend can be polished continuously, but it must never become the source of truth for business behavior.

## Day 31 implementation checkpoint — Orders only

The Engine now owns internal MARKET/LIMIT/STOP command validation, per-account serialized durable
order creation, exact `clientCommandId` replay/conflict behavior, requested-canonical-symbol quote
safety, pending account/symbol indexes, cancellation and restart reconstruction. Durable replay is
served inside the account serializer even when market data is unavailable; new commands remain
fully gated. MARKET ends at `ACCEPTED` and its outstanding intent is restart-reconstructed in
separate accepted-order indexes for Day 32 discovery; LIMIT and STOP end at `PENDING`. All active
position/pending/accepted symbol references participate in readiness. The existing
18-migration/80-table schema is unchanged.

Day 32 remains responsible for accepted/pending execution, Position and TradeExecution creation,
bid/ask pricing, spread/slippage/commission/margin and final fill-time risk checks. Days 33–34 live
risk, realtime and frontend work are also not part of this checkpoint.
