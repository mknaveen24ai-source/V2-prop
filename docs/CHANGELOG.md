# Current product normalization — 2026-10-06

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
at 00:00 UTC, 4% TRAILING maximum DD with NO LOCK, and a 50% consistency completion gate.
Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.

Historical entries below record superseded releases; they do not define current sales.

CHANGELOG.md

Project: PropFirm V2
Purpose: Record meaningful changes to product behavior, architecture, database design, security, trading, risk, APIs, infrastructure, and documentation.

This changelog is for PropFirm V2 only.

Do not include unrelated V1 history unless an explicit V2 migration/import decision is made later.

1. Format

Use a Keep-a-Changelog-inspired structure:

Added
Changed
Deprecated
Removed
Fixed
Security
Documentation

Each release/version entry should have:

Version
Date
Summary
Detailed change categories
Related ADRs / migrations / major docs

2. Versioning

Recommended semantic versioning:

MAJOR.MINOR.PATCH

Example:

0.1.0
0.2.0
1.0.0
1.0.1

Interpretation:

MAJOR

Breaking product/API/data behavior.

Examples:

incompatible API contract;

fundamental funded model change;

major trading execution model change;

irreversible architecture/data migration.

MINOR

Backward-compatible feature addition.

Examples:

competition feature;

new analytics screen;

new provider adapter;

new admin workflow.

PATCH

Bug fix or low-impact compatible correction.

Examples:

validation fix;

UI bug;

retry bug;

performance fix;

documentation clarification.

3. Pre-1.0 Development

Before production launch:

0.x.y

may be used.

Breaking changes can still occur, but they must be documented.

Do not use "pre-1.0" as an excuse to make undocumented behavior changes.

4. Entry Template

## [0.2.0] - YYYY-MM-DD

### Added

- ...

### Changed

- ...

### Fixed

- ...

### Security

- ...

### Documentation

- ...

### Related

- ADR-XXXX
- Migration: ...
- Docs: ...

5. Documentation Baseline

[0.3.0-day18-funded-domain] - 2026-08-31

Summary:
Day 18 implemented the internal Funded business/domain layer and PostgreSQL transaction boundaries
without a migration or new table. The baseline remains 13 migrations and 69 application tables.

Added & Changed:
- Added authoritative Funded-root creation from one PASSED Challenge plus exactly one matching
  APPROVED manual Challenge KYC case, using the dedicated atomic `FUNDED` display-number namespace,
  natural Challenge replay and exactly-once `FundedAccountCreated` outbox persistence.
- Added permanent `NON_SCALING` / `SCALING` mode selection, same-mode replay, different-mode
  conflict, owner validation, root row locking and atomic `FundedModeSelected` history/state/outbox.
- Added an internal, composable activation primitive that atomically creates the FUNDED
  TradingAccount, initial active instance, immutable server-generated rule snapshot, one 2% STATIC
  drawdown state, zero daily-risk rows, optional Scaling bootstrap and `FundedAccountActivated`.
- Added pure Decimal policies for Funded static risk, Non-Scaling 100/0 split, $50 minimum, no
  cooldown, original-principal profit baseline and 1.5% failed-account reset pricing. Reset payment,
  replacement-instance creation and replacement public-ID semantics remain deferred.
- Added pure Scaling level, target, split, exact qualifying-gross, overshoot, PAID-counter,
  final-level cycle and target-operation-key policies. Live Equity target claim, order cancellation,
  position closing, settlement, payout workflow and overshoot ledger adjustment remain deferred.
- Added row-locked, append-only `APPROVE`, `HOLD`, `REJECT_CONTINUE` and `REJECT_BREACH` Scaling
  review transactions with same-lineage activation, generation/cycle history, static-floor movement,
  terminal failure, outbox facts, rollback proof and concurrent double-submit protection.
- Day 18 writes no payout requests, ledger transactions, ledger entries or balance adjustments and
  exposes no HTTP controller, Engine runtime, provider integration or external KYC boundary.

Related:
- Migration: none
- Docs: Domain Model, Business Rules, KYC Compliance, Payments/Payouts and Database Design

[0.3.0-day17-commerce-domain] - 2026-08-31

Summary:
Day 17 implemented the provider-independent Challenge Commerce domain, durable Coupon and Affiliate
attribution persistence, and atomic zero-dollar Challenge creation.

Added & Changed:
- Added migration `0012_commerce-promotions-foundation` with exactly eight tables, advancing the
  chain to 13 migrations and 69 application tables.
- Added canonical Challenge product validation, eight-decimal Decimal pricing, opaque UUID-style
  public order IDs, actor-scoped durable checkout idempotency and mutually exclusive Coupon or
  Affiliate attribution.
- Added Coupon row-locked consumption, immutable redemption snapshots, global-limit and
  one-time-per-user concurrency authority, plus `ChallengeOrderCreated` and `CouponRedeemed` facts.
- Added Affiliate profile/code/attribution persistence and the pure lifetime tier policy. Checkout
  does not update qualifying purchase count or create commission records; recognition remains
  deferred until confirmed payment and successful Challenge creation.
- Refactored Day 14 mechanically to expose its existing Challenge creation primitive through an
  opaque transaction capability. Zero-dollar Coupon order completion, redemption, usage update,
  Challenge/risk bootstrap and outbox facts now commit or roll back together without a Payment.
- Paid Day 17 orders begin in `CREATED`. A provider-independent internal handoff accepts only a
  matching durable `CONFIRMED` `CHALLENGE_PURCHASE` Payment; payment-provider runtime, commission
  recognition and ledger posting remain deferred.

Related:
- Migration: `0012_commerce-promotions-foundation`
- Docs: Domain Model, Database Design, Affiliates and Coupons

[0.3.0-day16-scalping-news-completion] - 2026-08-30

Summary:
Day 16 implemented settled Challenge profit/scalping/consistency projections, news warning and
terminal-claim persistence, and atomic completion eligibility handoff without a schema change or
live Engine runtime.

Added & Changed:
- Added execution-ID-idempotent, broker-calendar-aware projections with signed scalping P&L and
  full daily recomputation of total profit and highest profitable day. Completed projection replay
  remains valid after lifecycle transitions, while new operations still require ACTIVE state.
- Normalized Challenge percentages to PostgreSQL's eight-decimal persistence scale before
  compliance, completion-hold and persistence decisions.
- Added pure HIGH-impact inclusive news-window/relevance evaluation, explicit unavailable state,
  first-warning persistence and `ChallengeNewsWarningIssued`.
- Extended the terminal cause boundary with `NEWS-010` and reused the Day 15 transaction-bound
  lifecycle-wide claim through a validated discriminated cause for atomic second violations; Day 15
  floor behavior and breach key remain unchanged.
- Added API-owned completion revalidation and immutable evidence snapshot under Day 14 lifecycle
  locks, including required risk-state validation and an internal authoritative same-boundary breach
  fact. Open positions and pending orders are evidence, not flatness blockers.
- Preserved unresolved exact deadline, simultaneous completion/new-breach, Admin HighestBalance
  adjustment, and calendar-outage allow/deny rules.
- Added no migrations and no tables; the baseline remains 12 migrations and 61 application tables.

Related:
- Migration: none
- Docs: Challenge Rules, Risk Engine and Data Integrity

[0.3.0-day15-challenge-risk-rules] - 2026-08-30

Summary:
Day 15 implemented the Challenge risk domain and durable application boundaries without adding a
live Engine runtime or changing the database schema.

Added & Changed:
- Added transaction-bound Day-1 daily-risk and trailing-drawdown bootstrap for initial, next-phase
  and authorized-reset activation, using the immutable rule snapshot's Decimal string values.
- Added exact inclusive Daily Loss and maximum-drawdown evaluation, append-once authoritative
  broker-day rollover, and optimistic settled-trade high-water updates.
- Added lifecycle-wide terminal-risk claiming, `BREACH_PROCESSING` recovery, internal liquidation
  completion proof boundary, atomic Challenge failure finalization, and only the durable
  `RiskBreachClaimed` / `ChallengeFailed` outbox facts.
- Preserved no-stale-price-breach behavior. Admin adjustment treatment of Challenge HighestBalance
  remains unresolved, and pathological completion-vs-breach precedence remains deferred to Day 16.
- Added no migrations and no tables; the baseline remains 12 migrations and 61 application tables.

Related:
- Migration: none
- Docs: Challenge Rules and Risk Engine

[0.3.0-day11-permanent-manual-kyc] - 2026-08-30

Summary:
Day 11 added permanent manual KYC persistence and superseded all earlier KYC verification-provider
optionality. Historical entries below remain unchanged as history; any historical `KycProvider`
wording is not an active architecture recommendation.

Added & Changed:
- Added migration `0008_manual-kyc-foundation` with exactly `kyc_cases`, `kyc_submissions`,
  `kyc_documents` and `kyc_reviews`, advancing the chain to nine migrations and 40 application
  tables.
- Locked manual review to `SUPER_ADMIN`, private document objects to `StorageProvider`, and
  PostgreSQL to encrypted PII, metadata and private storage references.
- Locked `NOT_REQUIRED` as an absence/read-model state, Challenge-or-Competition trigger semantics,
  immutable finalized submissions, one review per exact submission, seven NO ACTION foreign keys
  and ten physical indexes.
- Removed active KYC verification-provider interfaces, selection variables, webhooks, polling,
  reconciliation and vendor persistence from current architecture.

Related:
- Migration: `0008_manual-kyc-foundation`
- Docs: Product Requirements, Domain Model, Database Design, API Contracts, KYC Compliance, Data
  Integrity, Provider Integrations and related canonical references

[0.3.0-documentation-remediation-pass-1] - 2026-08-29

Summary:
Completed Pass 1 documentation remediation across PropFirm V2 specifications to align all domain rules, contracts, databases, security, and provider integrations with final locked decisions.

Added & Changed:
- Affiliate Tiers locked to lifetime qualifying purchases: 1–50 (10%), 51–200 (15%), 201–500 (25%), 501+ (35%). Admin override established as FULL REPLACEMENT RATE.
- Certificates launched with public verification DISABLED. Number format CERT-00000001, CERT-00000002... Regenerate requires reason/audit (no fresh reauth); Revoke requires fresh Admin password + fresh TOTP + reason + audit.
- Real cash Competition prize payouts strictly gated behind KYC APPROVED status. DEMO/TEST/SIMULATION participants excluded from real cash prizes.
- EmailProvider locked to Resend (ResendEmailProvider) with payload validation, normalization, and internal contract encapsulation.
- Notification Preferences launch rule locked: NO user notification preference center at launch. Operational email suppressions maintained separately.
- TrustedDevice marked as FUTURE (not implemented at launch).
- Swap financial accounting locked with explicit immutable ledger types SWAP_CHARGE and SWAP_CREDIT.
- Challenge Reset P&L locked to net realized trading P&L of failed attempt after liquidation (realized trade P&L + commission + swap).
- Funded Accounts explicitly confirmed to have NO Daily Loss limit at launch, with 2% static max drawdown and zero challenge-rule inheritance.
- Coupons locked with PERCENTAGE/FIXED, mutual exclusion with affiliate codes, and immediate $0 challenge creation without crypto invoice.
- Public Transparency locked to REAL DATA ONLY with numeric reserve coverage disabled (formula TBD).

[0.2.0-btcpay-payment-provider-locked] - 2026-08-29

Summary

Locked BTCPay Server as the incoming Challenge PaymentProvider for PropFirm V2.
Created dedicated provider integration specification (BTCPAY-SERVER-INTEGRATION.md).

Added

- Locked incoming PaymentProvider = BTCPay Server (Greenfield REST API).
- Created BTCPAY-SERVER-INTEGRATION.md defining adapter boundary, invoice lifecycle, BTCPay-Sig HMAC webhook verification, idempotency, and reconciliation.
- Added BtcpayServerPaymentProvider concrete adapter structure to packages/providers/src/payments/btcpay-server/.
- Added canonical webhook route POST /api/v1/webhooks/payments/btcpay.
- Added BTCPay operational metrics and incident response runbooks.
- Added environment variable definitions (PAYMENT_PROVIDER=BTCPAY_SERVER, BTCPAY_BASE_URL, BTCPAY_STORE_ID, BTCPAY_API_KEY, BTCPAY_WEBHOOK_SECRET).
- Clarified that BTCPay Server is NOT the outgoing PayoutProvider.
- Explicitly maintained USDT BTCPay network/plugin as TBD until staging validation.

[0.1.0-docs-baseline] - 2026-08-29

Summary

Established the first complete PropFirm V2 requirements and architecture documentation baseline.

This release is primarily a specification/documentation milestone and is not equivalent to a production software release.

Added

Product Definition

Defined PropFirm V2 as a clean new implementation.

Established the trader portal, admin portal, and support workspace.

Defined challenge, funded, payout, KYC, affiliate, coupon, competition, notification, and transparency workflows.

Established the product documentation hierarchy.

Challenge Products

Added 1-Step challenge.

Added 2-Step challenge.

Added 3-Step challenge.

Confirmed no Instant Funding product.

Defined account sizes from $1K through $512K.

Defined base challenge pricing as $1 per $1,000 account size.

Challenge Targets

Defined:

1-Step
P1 = 15%

2-Step
P1 = 7.5%
P2 = 7.5%

3-Step
P1 = 6%
P2 = 6%
P3 = 6%

Challenge Duration

Added 30-day duration per phase.

Confirmed no minimum trading days.

Confirmed no separate inactivity rule.

Challenge Daily Loss

Added:

Daily Loss = 2%

On Day 1 prior to first 00:00 broker reset:
Daily Reference = Starting Balance
Daily Floor = Starting Balance × 98%

Afterward at 00:00 broker reset:
Daily Reference
=
max(EOD Balance, EOD Equity)

Daily Floor
=
Daily Reference × 98%

Broker/MT5 server day is authoritative.

Breach occurs when live equity is equal to or below the floor.

Challenge Maximum Drawdown

Added:

4% trailing drawdown

Reference:

Highest recorded BALANCE

Floor trails upward.

Floor never decreases.

Floating equity can cause breach.

Inclusive breach boundary.

Challenge Consistency

Added:

20% consistency rule

Formula:

Highest Profitable Day
/
Total Net Profit
× 100

Pass requirement:

<= 20%

Challenge Review

Added mandatory admin review after automatic eligibility.

State concept:

ACTIVE
→ PENDING_ADMIN_REVIEW
→ APPROVE / HOLD / REJECT

Challenge progression is not automatic.

Challenge Restrictions

Added:

weekend holding allowed;

overnight holding allowed;

EA/bots prohibited;

copy trading prohibited;

hedging prohibited;

SL optional;

TP optional;

maximum 10 simultaneous open positions.

Pending orders do not count toward the 10-open-position limit until execution.

Scalping Rule

Defined:

holding time < 5 minutes
→ scalping (trades held >= 5:00 minutes are non-scalping)

Dilution Gate:

At phase target review and EOD accounting, if >20% of total net profit is from scalping, notify the trader and keep the phase active until diluted to <= 20% before phase advancement can be approved.

No scalping-only account failure.

News Rule

Added high-impact-news restriction.

Window:

5 minutes before
through
5 minutes after

Restricted challenge actions include:

opening;

manual closing;

SL/TP modification;

pending-order placement;

pending-order cancellation;

pending-order execution.

Existing SL/TP may still execute but counts as violation.

Enforcement:

1st violation → warning
2nd violation → fail

Challenge Reset

Added paid reset of the failed phase.

Pricing:

Overall P&L <= 0
→ base challenge price

Positive overall P&L:
Phase 1 → 10× base
Phase 2 → 20× base
Phase 3 → 30× base

Added audited SUPER_ADMIN free reset for:

gifts;

giveaways;

promotions;

verified technical compensation.

Funded Entry

Added funded activation after:

Final challenge approval
+
KYC approval

Trader permanently chooses:

NON_SCALING
or
SCALING

Non-Scaling Funded

Added:

Trader split = 100%
Firm split = 0%

No scaling.

No payout cooldown.

Minimum payout $50.

Full or partial realized profit payout.

Original payout baseline remains fixed.

Scaling Funded

Added:

+2% cycle target

At target:

account locks

Qualifying payout:

exact gross amount = 2% of baseline

Two PAID qualifying payouts lead to scaling review.

Added up to five doublings.

Before final level:

50% trader
50% firm

Final level:

90% trader
10% firm

Funded Drawdown

Added:

2% static max drawdown

Non-scaling reference:

original funded starting balance

Scaling reference:

current approved scaling baseline

Inclusive breach boundary.

Funded Reset

Added reset only for NON_SCALING funded account after breach.

Price:

1.5% of account size

Scaling funded accounts cannot reset.

Payout Workflow

Added payout states:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
PAID
REJECTED
CANCELLED

Added:

BTC/USDT payout rails;

admin-configurable networks;

one active payout per account;

password re-entry;

immutable payout destination after submission;

no trader cancellation;

admin reduction allowed;

admin increase forbidden;

KEEP/FORFEIT rejection model;

firm-paid network fee;

no trader-facing TXID;

payout certificate after paid;

admin-configurable payout SLA.

Challenge Payments

Added:

BTC/USDT challenge payments;

provider-normalized confirmation;

challenge creation only after confirmed payment;

mismatch review for under/overpayment;

case-by-case refund;

no hardcoded blockchain confirmation count.

Coupons

Added:

percentage coupons;

fixed coupons;

usage limits;

expiry;

minimum purchase;

size/model applicability;

one-time/reusable user policy;

100% discount support.

Confirmed:

Coupon
OR
Affiliate code

not both.

Affiliates

Added per-purchase attribution.

Commission tiers (lifetime qualifying purchases):
1–50    → 10%
51–200  → 15%
201–500 → 25%
501+    → 35%

Added:

custom affiliate code;

admin rate override;

self-referral allowed;

commission reversal on refund;

manual BTC/USDT affiliate payout;

configurable payout threshold.

KYC

Added manual in-platform KYC after final challenge approval.

Required:

government ID;

selfie;

proof of address;

DOB;

residential address;

country;

phone.

States:

NOT_REQUIRED
REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

Funded activation blocked until approved.

Fraud Intelligence

Added dedicated SUPER_ADMIN Fraud / Risk Intelligence area.

Signals include:

shared IP;

shared device/client ID;

shared payout wallet;

duplicate KYC identity signals;

suspicious login patterns;

linked accounts;

affiliate patterns.

Confirmed:

fraud signal
→ admin review

not automatic guilt.

Security Logging

Added:

login IP;

user-agent;

device/client ID;

session ID;

timestamps;

login success/failure;

fraud/security events.

Security log retention is admin-configurable.

Session Management

Added admin-configurable maximum active trader sessions/devices.

Trader Security page includes:

active sessions;

device/user-agent;

IP;

approximate location where available;

login time;

last active;

logout current session;

logout all sessions.

Account Suspension

Added suspension behavior:

login disabled;

trading disabled;

payouts disabled;

sessions revoked;

historical data retained.

Country Restrictions

Added:

allow all by default
+
admin denylist

subject to production legal/compliance review.

Public IDs

Added user display format:

#000000001

Added challenge account formats:

1S000001

2S1P000001
2S2P000001

3S1P000001
3S2P000001
3S3P000001

Added funded format:

F0000001

Added challenge reset suffix:

2S1P000001-R1

Internal database PKs remain opaque IDs.

Competitions

Added free competitions.

Added configurable:

start mode;

participant limit;

starting balance;

risk rules;

ranking;

prizes;

disqualification;

leaderboard.

Added TEST/DEMO/SIMULATION labeling and exclusion from real prizes.

Certificates

Added:

Challenge Passed;

Funded Trader;

Payout;

Competition Achievement.

No public QR/verification system at launch.

Notifications

Added in-app notification bell.

Features:

unread badge;

mark read;

mark all;

deep links;

lifecycle/security notifications.

No standalone notification page required at launch.

Transparency

Added real-data public transparency metrics.

No fake values/testimonials/activity.

Admin corrections require audit.

Platform Modes

Added:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

Emergency Controls

Added separate protected controls for:

Disable new trading / pending execution
Emergency close all positions

Trading Execution

Added provider-normalized bid/ask model.

Added:

admin-configurable slippage per symbol and execution category;

live provider spread + optional admin markup;

provider commission with admin per-symbol override;

provider swap with admin override;

immediate insufficient-margin rejection;

crossing-based triggers;

feed outage safety.

Market Feed Outage

Added rule:

reject new orders
preserve existing positions
do not execute on stale/fabricated prices
wait for feed recovery

Manual Trade Correction

Added correction model:

original record
+
correction/compensating record
+
before/after
+
reason
+
actor
+
audit

Historical executions must never be silently edited.

Architecture Added

Monorepo

Established:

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

Backend

Selected:

NestJS

for API.

Trading Engine

Selected separate plain-TypeScript Node Engine.

Database

Selected:

PostgreSQL
Drizzle
pg/raw SQL for critical transactions

Realtime

Selected:

Socket.IO

Queue

Selected:

BullMQ

Cache / Coordination

Selected:

Redis

Validation

Selected:

Zod

Decimal Arithmetic

Selected:

Decimal.js

Frontend

Selected:

Next.js
React
Tailwind
shadcn/ui
Radix
Motion

Charts

Selected:

TradingView Lightweight Charts
Recharts

Logging

Selected:

Pino

API Docs

Selected:

Swagger / OpenAPI

Testing

Selected:

Vitest
Supertest
React Testing Library
Playwright
k6 / Artillery

Infrastructure

Selected:

Docker
Docker Compose
Nginx
GitHub Actions
GCP

Provider Architecture

Added provider boundaries:

MarketDataProvider
PaymentProvider
PayoutProvider
KycProvider
EmailProvider
StorageProvider
SmsProvider
EconomicCalendarProvider

Market Development

Added deterministic mock market-data provider for development.

Future MT5 path:

MT5
→ DWX/bridge
→ provider adapter
→ Engine

MT5 hosted separately from application containers.

Data Integrity

Added:

database constraints;

transactions;

row locks;

idempotency;

immutable ledger;

immutable audit;

transactional outbox;

reconciliation;

Decimal money.

Engine State

Added in-memory hot Engine state.

Confirmed:

No PostgreSQL read per tick

Engine Ownership

Added:

one authoritative Engine owner per TradingAccount

Future sharding requires fencing.

Initial Capacity Target

Added engineering target:

~1,000 concurrent/logged-in users
~10,000–25,000 open trades

Requires load testing before production claims.

Deployment

Added V2-isolated Docker environment.

Recommended local ports:

web      3000
admin    3001
support  3002
api      4000
engine   4100
postgres 5433
redis    6380

Database Backup

Added:

automated backups
+
point-in-time recovery where supported

Restore procedures must be tested.

Security Added

Mandatory SUPER_ADMIN 2FA.

Separate trader/admin/support auth surfaces.

Password hashing guidance.

Session revocation.

IP/device security logs.

Rate limiting.

secret management.

provider webhook validation.

KYC private object storage.

payout destination immutability.

security-event logging.

fraud link analysis.

admin critical-action re-authentication.

Documentation Added

The documentation set now includes:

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

Some files may still be pending physical creation depending on the current documentation workflow, but the document architecture is now defined.

6. Changelog Rules for Future AI/Codex Work

When AI changes behavior, it should determine whether the change belongs in this file.

Add changelog entry when change affects:

business rule;

API;

schema;

security;

permissions;

payout/payment;

challenge lifecycle;

funded lifecycle;

trading execution;

risk logic;

provider integration;

deployment;

operational behavior;

user-visible feature.

Do not add changelog entry for every formatting-only edit.

7. Changelog + ADR

If a change has an ADR:

ADR records WHY
CHANGELOG records WHAT CHANGED

Both may be required.

8. Changelog + Migration

If schema changes:

CHANGELOG
+
database migration
+
database documentation update

9. Changelog + API

If API contract changes:

CHANGELOG
+
06-API-CONTRACTS.md
+
OpenAPI
+
tests

10. Changelog + Business Rule

If product behavior changes:

CHANGELOG
+
01-PRODUCT-REQUIREMENTS.md
or
04-BUSINESS-RULES.md
+
specialized document
+
tests

Do not update code only.

11. Changelog + Security

Security-relevant changes should use:

### Security

Examples:

session hardening;

2FA;

permission fix;

secret handling;

webhook verification;

fraud detection;

KYC access control.

12. Example Future Entry

## [0.2.0] - 2026-09-15

### Added

- Added mock market-data provider scenario for feed disconnect/recovery.
- Added account-level command serialization in Trading Engine.

### Fixed

- Fixed challenge position race that could allow two simultaneous commands to exceed 10 open positions.

### Security

- Added trusted-proxy validation for client IP extraction.

### Documentation

- Updated `09-TRADING-ENGINE.md`.
- Updated `20-TESTING-STRATEGY.md`.

### Related

- ADR-0004
- Migration: none

13. Unreleased Section

Maintain at top for work not yet released:

## [Unreleased]

### Added

### Changed

### Fixed

### Security

### Documentation

Move entries into a version/date when released.

14. Current Unreleased

[Unreleased]

Added

Initial PropFirm V2 implementation work pending.

Changed

None yet.

Fixed

None yet.

Security

None yet.

Documentation

Documentation baseline established.

Individual Markdown specifications being finalized one by one.

15. Final Rule

Never use the changelog to hide an incompatible change.

If behavior changes materially:

document it clearly
update authoritative docs
update tests
update migration/API if needed

The changelog should allow a developer or operator to understand how PropFirm V2 evolved over time without reverse-engineering Git history.

## 2026-08-31 — Multi-account checkout and capacity foundation

- Added migration 0013 with physical `platform_limits` and `challenge_checkouts` (14/71 baseline).
- Added 1–10 same-product bundles, Decimal totals, User-row locks, reservations, and Funded recheck.
- Added one-time historical backfill with preserved timestamps/evidence, explicit post-0013 checkout
  FKs, checkout-only Payment authority, and no permanent compatibility triggers.
- Added one Payment/invoice, zero-dollar no-Payment, N coupon/affiliate facts, plus quantity-10,
  child-seven rollback, true upgrade, concurrency, cardinality, and Day 14–18 regression gates.

## 2026-08-31 — Days 19–23 KYC, payout, API, and authentication foundation

- Added pure manual-KYC and non-scaling payout lifecycle/eligibility/decision policies with immutable
  evidence/destination boundaries and Decimal-safe future-ledger effects.
- Added the `/api/v1` Nest foundation with request IDs, safe errors, Zod, allowlisted credentialed
  CORS, CSRF/Origin protection, trusted proxy handling, graceful shutdown, and OpenAPI.
- Added migration `0014_auth-token-foundation` with exactly two hashed-token tables, resulting in 15
  migrations and 73 application tables; historical migrations 0000–0013 remain immutable.
- Added complete Trader registration, verification, login, rotating refresh, logout/session, and
  password-reset routes using Argon2id, cookie JWTs, durable revocation, security events, and outbox
  notification boundaries.
- Added separate SUPER_ADMIN password→one-time Redis preauth→TOTP/recovery authentication, strict
  Admin sessions, rotating refresh, logout/session management, and scope-bound reauth proofs.
- Added fresh/populated migration, concurrency, replay, fail-closed, cross-surface, HTTP-foundation,
  and Day 14–18 regression coverage.

## 2026-09-03 — Day 30 market data and BiQuote provider selection

- Changed the selected initial live market-data provider from the planned MT5/DWX path to BiQuote
  over SignalR while retaining the provider-neutral MarketDataProvider abstraction.
- Added BiQuoteMarketDataProvider, deterministic MockMarketDataProvider, strict provider-boundary
  normalization, desired-subscription recovery, an in-memory QuoteStore and Day 29 readiness/shutdown
  integration. MT5/DWX is now an optional future adapter.
- Locked the launch trading universe to 30 canonical symbols: 20 Forex, 2 Metals and 8 Indices, with
  explicit BiQuote aliases for NAS100/USTEC, GER40/DE30 and FRA40/FR40.
- Added no migration and no raw-tick persistence. Normal tick processing uses neither PostgreSQL nor
  Redis. Broker trading-day and `BROKER_TIME_ZONE` semantics are unchanged by provider timestamps.
- Added a pre-production gate for commercial prop-firm usage, authenticated-trader display,
  redistribution, provider rate/subscription policy, permanent pricing and SLA/support verification.

## 2026-09-05 — Day 31 Engine orders

- Added the internal Engine orders domain/application/PostgreSQL boundary for canonical
  MARKET/LIMIT/STOP intake, Decimal-safe validation, per-account serialization and exact
  `clientCommandId` replay/conflict behavior.
- Added requested-symbol current-feed quote enforcement even when global Engine readiness does not
  require that symbol; provider aliases remain confined to the adapter boundary.
- Added durable pending-order creation/cancellation with account/symbol hot indexes, version-safe
  idempotent cancellation, dynamic required-symbol coordination and restart reconstruction tests.
- Made durable replay/conflict lookup market-data-independent inside the existing per-account
  serializer, while preserving full readiness checks for new commands and shutdown drain safety.
- Added restart-reconstructable accepted-MARKET ID/account/symbol indexes and a Day 32 discovery
  seam; accepted symbols now participate in required-market-data readiness without executing fills.
- MARKET stops at `ACCEPTED`; LIMIT/STOP stop at `PENDING`. No Position, TradeExecution, fill,
  live-risk, realtime or frontend behavior was added. No migration was added.

## F1 — Exact system close provenance

New position settlements retain the immutable business close reason separately from execution type. Trader history prefers the final settlement reason; legacy rows use execution-type fallbacks. Migration 0033 adds a nullable constrained column without historical backfill. Settlement amounts and idempotent replay are unchanged.

## P2-001 — Admin analytics dashboard

Six operational domains now pair exact server metrics with Recharts visualizations and accessible exact-value tables. The existing metric ledger and CSV export remain available. Small dashboard projections extend the same repeatable-read query, including settled sales by purchased size and current payout stages. CONFIRMED is the repository settlement status; pending, failed, and unconfirmed payments do not contribute to revenue.

### P2-002 — Admin account access

Added audited, CSRF-protected ACCOUNT_OPERATIONS_MANAGE lock/unlock operations with transaction-scoped idempotency and Engine outbox reload. Unlock releases only an Admin-origin lock, subject to durable lifecycle/breach guards. Positions, orders and monetary snapshots are preserved. Account detail displays captured purchased rules and a reason dialog with stable retry keys.

### P2-003 — Funded activation dialog

Replaced the browser prompt with an accessible reason dialog, 3–500 character validation, pending prevention and visible API errors. Existing funded activation, KYC/capacity validation and authoritative refresh semantics remain in use.

### P2-004 — Position protection modification

Added trader-owned PATCH protection commands through authenticated Engine ingress. Open ACTIVE positions support set, modify and removal, with exact executable bid/ask mark and symbol tick validation. Account/position locks, durable command replay, immutable old/new provenance and hot-state refresh preserve settlement authority. Terminal Edit protection uses a shadcn dialog, exact strings, symbol steps, visible errors and stable uncertain retry commands.

### P2-005 — Competition coverage

Added Admin permission/CSRF/reauth boundary tests, participant filter and action-window UI checks, PostgreSQL lifecycle/DQ/correction replay coverage, and concurrent scheduled START/END deduplication. Existing competition governance, ranking, finalization and reward implementations remain in use.
