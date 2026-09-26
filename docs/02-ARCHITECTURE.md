02 — Architecture

Project: PropFirm V2
Document: 02-ARCHITECTURE.md
Status: Architecture baseline
Depends on: 01-PRODUCT-REQUIREMENTS.md
Architecture style: Modular monolith for business API + separately deployable realtime trading/risk engine + worker processes
Source-of-truth rule: This document defines technical boundaries. Business behavior remains governed by the product/business-rule documents.

1. Purpose

This document defines the system architecture for PropFirm V2.

It establishes:

application boundaries,

runtime responsibilities,

module ownership,

dependency direction,

data flow,

realtime flow,

provider boundaries,

persistence strategy,

queue/background processing,

scaling model,

failure/recovery behavior,

security boundaries,

deployment shape,

architectural non-goals.

The purpose is to prevent:

god services,

mixed responsibilities,

frontend-owned business logic,

database access from the market-data hot path,

accidental coupling to MT5/payment/KYC/email providers,

duplicate business rules across apps,

uncontrolled state mutation,

premature microservices.

2. Architectural Principles

PropFirm V2 follows these principles.

2.1 Business rules are centralized

Authoritative business rules must not be duplicated across:

web,

admin,

support,

API,

engine,

worker.

Frontend applications may render calculated values, but they must not make authoritative decisions about:

account breaches,

challenge pass/fail,

payout eligibility,

scaling eligibility,

consistency compliance,

position limits,

KYC state,

payment confirmation,

ledger mutations.

2.2 Domain logic is framework-independent

Core domain rules must not depend directly on:

NestJS,

Next.js,

PostgreSQL,

Redis,

Socket.IO,

BullMQ,

MT5,

crypto providers,

email providers.

Infrastructure adapters implement interfaces required by the domain/application layer.

2.3 Dependency direction

Preferred dependency direction:

Presentation
↓
Application / Use Cases
↓
Domain
↑
Infrastructure implements domain/application ports

The domain must never import presentation or infrastructure code.

2.4 Strong ownership

Every piece of state must have one authoritative owner.

Examples:

user/account/challenge durable state → API + PostgreSQL

live positions/orders/risk hot state → Engine

immutable financial ledger → API/financial domain + PostgreSQL

background delivery/reconciliation → Worker

UI state → frontend only

provider-specific protocol details → Provider adapters

2.5 Financial integrity over convenience

Any operation that changes authoritative money/account state must prefer:

database transaction,

row-level locking where appropriate,

idempotency key,

explicit state transition,

ledger entry,

audit record,

reconciliation support.

2.6 Real-time paths stay hot

Market ticks must not trigger a PostgreSQL read for every tick.

The Engine maintains the required active state in memory and performs incremental calculations.

2.7 Replaceable providers

External systems must sit behind provider interfaces.

A provider replacement must not require rewriting domain logic.

3. High-Level System

                         ┌───────────────────────┐
                         │      apps/web         │
                         │ Public + Trader UI    │
                         └──────────┬────────────┘
                                    │ HTTPS / WS
                         ┌──────────▼────────────┐
                         │      apps/api         │
                         │ Business API          │
                         │ NestJS                │
                         └───────┬───────┬───────┘
                                 │       │
                        SQL      │       │ Redis / Queue / Events
                                 │       │
                  ┌──────────────▼─┐   ┌─▼──────────────┐
                  │ PostgreSQL     │   │ Redis          │
                  │ Durable State  │   │ Cache/Queue/RT │
                  └────────────────┘   └──────┬─────────┘
                                               │
                         ┌─────────────────────▼────────┐
                         │       apps/engine            │
                         │ Trading + Risk Engine        │
                         │ In-memory hot state          │
                         └────────────┬─────────────────┘
                                      │
                         ┌────────────▼─────────────────┐
                         │ MarketDataProvider           │
                         │ Mock / BiQuote / future feed │
                         └──────────────────────────────┘

       ┌─────────────────────┐           ┌─────────────────────┐
       │ apps/admin          │           │ apps/support        │
       │ SUPER_ADMIN UI      │           │ Support Agent UI    │
       └──────────┬──────────┘           └──────────┬──────────┘
                  │ HTTPS / WS                        │ HTTPS / WS
                  └──────────────────┬────────────────┘
                                     ▼
                                  apps/api

                         ┌─────────────────────────────┐
                         │ apps/worker                 │
                         │ BullMQ/background jobs      │
                         └─────────────────────────────┘

4. Monorepo Shape

propfirm-v2/
├── apps/
│ ├── web/
│ ├── admin/
│ ├── support/
│ ├── api/
│ ├── engine/
│ └── worker/
│
├── packages/
│ ├── database/
│ ├── contracts/
│ ├── shared/
│ ├── ui/
│ ├── config/
│ └── providers/
│
├── infra/
├── docs/
├── tests/
└── .github/

Package manager:

pnpm

Monorepo orchestration:

Turborepo

Language:

Strict TypeScript

5. Application Responsibilities

5.1 apps/web

Purpose:

public marketing site,

trader authentication,

trader dashboard,

trading terminal,

accounts,

challenge progress,

analytics,

KYC,

payouts,

certificates,

competitions,

support entry,

settings.

May:

call API,

subscribe to realtime events,

maintain presentation state,

display local optimistic UI where safe.

Must not:

decide risk breaches,

calculate authoritative payout eligibility,

mutate financial state directly,

connect directly to PostgreSQL,

connect directly to MT5,

contain duplicate challenge/funded rule engines.

Recommended stack:

Next.js

React

TypeScript

Tailwind CSS

shadcn/ui / Radix primitives

Motion

TradingView Lightweight Charts

Recharts

Zod for boundary validation

5.2 apps/admin

Purpose:

Dedicated SUPER_ADMIN interface.

Responsibilities:

operational command center,

users/accounts/trades,

challenge review,

scaling review,

KYC review,

payments,

payouts,

balance adjustments,

coupons,

affiliates,

competitions,

transparency,

certificates,

support oversight,

system controls,

audit logs.

Security characteristics:

separate login,

mandatory 2FA,

elevated session rules,

privileged-action confirmation,

privileged-action reason,

re-authentication for selected critical operations.

Must never share trader authentication UI/state implicitly.

Admin requests still pass through apps/api; the UI never writes directly to the database.

5.3 apps/support

Purpose:

Dedicated support-agent workspace.

Responsibilities:

ticket queues,

live chat,

ticket ownership,

customer context,

support notes,

attachments,

ticket categorization,

SLA/workload,

escalation,

support analytics.

Support agents are not administrators.

Support permissions must be enforced server-side.

Must not expose:

unrestricted financial mutations,

admin balance adjustment,

payout approval,

KYC approval unless explicitly added as a support permission later,

system-wide configuration.

5.4 apps/api

Purpose:

Primary business/application API.

Framework:

NestJS

Responsibilities:

authentication,

authorization,

users,

trader profiles,

accounts,

challenges,

phase lifecycle,

products/plans,

payments,

payouts,

KYC,

affiliates,

coupons,

competitions,

certificates,

notifications,

support,

audit,

ledger,

admin operations,

transparency,

provider orchestration,

persistent state transitions,

REST/OpenAPI endpoints,

non-tick realtime commands/events.

The API should be mostly stateless so multiple instances can run behind a load balancer.

The API must not become the market-tick processing engine.

5.5 apps/engine

Purpose:

Dedicated live trading and risk runtime.

Responsibilities:

receive normalized market ticks,

maintain hot market/account/order/position state,

process market/limit/stop execution logic,

calculate incremental floating P&L,

maintain balance/equity state,

evaluate challenge/funded risk rules,

enforce open-position limits,

detect SL/TP trigger crossings,

detect drawdown threshold crossings,

trigger breach workflow,

cancel pending orders on breach,

liquidate positions on breach,

publish realtime state changes,

persist durable state through controlled repository/event boundaries,

recover/reconcile after restart.

The Engine must remain separately deployable from the API.

It must not:

contain landing-page logic,

process KYC uploads,

send marketing emails,

implement coupon checkout,

become the general application backend.

5.6 apps/worker

Purpose:

Asynchronous/background processing.

Framework/runtime:

Node.js/TypeScript

BullMQ

Responsibilities may include:

email delivery,

notification fanout,

certificate generation,

scheduled reconciliation,

payment polling when provider requires polling,

payout reconciliation,

affiliate commission reconciliation,

transparency aggregation,

analytics aggregation,

cleanup jobs,

stale-session cleanup,

news-calendar synchronization,

maintenance jobs.

Worker jobs must be:

retry-safe,

idempotent,

observable,

bounded by retry policies,

sent to dead-letter/failure handling when appropriate.

The Worker must not become an alternate place to hide business rules.

6. Shared Packages

6.1 packages/contracts

Type-only or serialization-safe shared contracts.

Contains:

request DTO contracts,

response DTO contracts,

shared error contracts,

realtime event contracts,

command/event payloads,

enums intended to cross process/app boundaries.

Must not:

depend on frontend frameworks,

depend on NestJS decorators where avoidable,

contain database queries,

contain provider implementations.

Preferred:

TypeScript types/interfaces,

Zod schemas where runtime validation is needed.

6.2 packages/database

Purpose:

Database schema and database infrastructure.

Contains:

Drizzle schema,

migrations,

database connection helpers,

repository infrastructure,

transaction helpers,

row-lock helpers,

query primitives.

Database:

PostgreSQL

ORM/query approach:

Drizzle +
pg/raw SQL for critical transaction/locking paths

Do not force every critical financial/trading query through ORM abstractions if explicit SQL provides safer locking/atomic behavior.

6.3 packages/providers

Provider interfaces + implementations.

Provider categories:

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
SmsProvider
EconomicCalendarProvider

Initial examples:

MarketDataProvider
├── MockMarketDataProvider
├── BiQuoteMarketDataProvider [selected live]
├── CommercialFeedProvider [future]
└── Mt5DwxMarketDataProvider [optional future]

PaymentProvider
├── MockPaymentProvider
└── PlisioPaymentProvider [SELECTED — incoming payments only — production config PENDING]

PayoutProvider [separate from PaymentProvider — outgoing payouts — provider TBD]
└── MockPayoutProvider

EmailProvider
├── MockEmailProvider
└── ResendEmailProvider [SELECTED — production credentials PENDING]

External provider payloads must be normalized before entering domain/application logic.

Provider-specific types (Plisio, Resend) stop at their respective adapter boundaries.
They must not leak into domain entities, API DTOs, or frontend code.
Raw Resend payload is normalized from unknown -> validated -> internal EmailProvider contract.

KYC is not an external provider category. The API/application/domain workflow owns permanent
manual KYC review, with `SUPER_ADMIN` as the only reviewer. `StorageProvider` remains an
infrastructure boundary for private KYC document objects; PostgreSQL holds only encrypted PII,
metadata and private object references. Do not introduce KYC vendor SDKs, adapters, webhooks,
polling, provider reconciliation, provider secrets or provider fields.

6.4 packages/shared

Only truly cross-cutting, framework-independent utilities.

Examples:

money helpers,

decimal helpers,

date/time primitives,

result/error primitives,

IDs,

invariant helpers,

safe serialization utilities.

Avoid dumping grounds such as:

utils.ts
helpers.ts
common.ts
misc.ts

Prefer focused modules.

6.5 packages/ui

Reusable visual components shared across frontend applications where appropriate.

Must not contain:

API business rules,

role-specific authorization decisions,

risk logic.

6.6 packages/config

Central typed configuration.

Includes:

environment parsing,

service URLs,

feature/config flags,

provider selection,

Redis/Postgres config,

security config,

public runtime config.

Configuration must be validated at startup.

Do not scatter direct process.env.* reads throughout business modules.

7. API Modular Monolith

apps/api is organized by business capability.

Recommended module set:

src/
├── auth/
├── users/
├── sessions/
├── accounts/
├── products/
├── challenges/
├── trading/
├── risk/
├── payments/
├── payouts/
├── ledger/
├── kyc/
├── affiliates/
├── coupons/
├── competitions/
├── certificates/
├── notifications/
├── support/
├── transparency/
├── audit/
├── admin/
├── providers/
├── realtime/
├── health/
└── app/

The exact folder count is less important than capability ownership.

8. Internal Module Layering

A substantial module should prefer:

<module>/
├── presentation/
│ ├── controllers/
│ ├── dto/
│ └── presenters/
├── application/
│ ├── commands/
│ ├── queries/
│ ├── use-cases/
│ └── ports/
├── domain/
│ ├── entities/
│ ├── value-objects/
│ ├── services/
│ ├── policies/
│ ├── events/
│ └── repositories/
└── infrastructure/
├── persistence/
├── providers/
├── mappers/
└── adapters/

Small modules do not need empty folders just to satisfy a pattern.

Use structure where it improves ownership and reviewability.

9. File-Size / Complexity Guidance

Preferred focused-file range:

~50–250 lines

Review carefully:

250–400 lines

Usually split:

> 400 lines

This is guidance, not an automatic rule.

Split by responsibility, not arbitrary line count.

Avoid:

2,000-line service classes,

giant controllers,

god repositories,

giant DTO files,

single global event handler containing all domains.

10. Database Architecture

Primary durable database:

PostgreSQL

Use one primary relational database at launch.

Do not create separate databases per module prematurely.

Recommended schemas/tables are specified later in:

05-DATABASE-DESIGN.md
27-LEDGER-FINANCIAL-MODEL.md

10.1 PostgreSQL owns durable truth for

users,

identities,

accounts,

challenge phases,

funded state,

orders/trades,

settled balances,

payments,

payouts,

ledger,

KYC metadata,

affiliates,

coupons,

competitions,

tickets,

certificates,

audit,

configuration requiring durability.

10.2 Constraints are part of application correctness

Use:

primary keys,

foreign keys,

unique constraints,

check constraints where appropriate,

indexes,

version/state guards.

Do not rely solely on TypeScript validation for relational integrity.

11. Redis Architecture

Redis is supporting infrastructure, not the system of record.

Use Redis for:

BullMQ,

distributed cache where justified,

rate-limit coordination,

Socket.IO scaling adapter,

ephemeral presence,

realtime fanout,

temporary locks where database locking is not appropriate,

short-lived session/revocation metadata if required,

Engine/API ephemeral coordination.

Do not store the only copy of:

financial ledger,

challenge outcome,

payout status,

KYC result,

authoritative settled trade history.

12. Trading Engine Architecture

Recommended internal Engine layout:

src/
├── market-data/
├── execution/
├── orders/
├── positions/
├── pricing/
├── pnl/
├── accounts/
├── risk/
├── state/
├── reconciliation/
├── realtime/
├── persistence/
├── providers/
├── health/
└── app/

Core event flow:

Provider Tick
↓
MarketDataAdapter
↓
PriceNormalizer
↓
Symbol State Update
↓
Trigger / Order Evaluation
↓
Position Valuation
↓
Incremental P&L / Equity
↓
Risk Evaluation
↓
State Transitions
↓
Persist durable events/state
↓
Realtime publish

13. Market Tick Hot Path

The hot path must avoid per-tick database queries.

Preferred state model:

In-memory:

- current symbol quotes
- open positions
- pending orders
- account hot balances/equity
- risk thresholds
- open-position counts
- SL/TP indexes
- pending-order trigger indexes
- challenge/funded rule snapshot

PostgreSQL is used for:

durable settlement,

checkpoints,

state transitions,

event records,

restart recovery,

reconciliation.

Redis may assist with:

cross-process messaging,

fanout,

transient checkpoints,

distributed coordination.

14. Market Data Provider Boundary

Domain-facing market-data shape must be provider-neutral.

Example concept:

interface MarketDataProvider {
connect(): Promise<void>;
disconnect(): Promise<void>;
subscribe(canonicalSymbols: readonly string[]): Promise<void>;
unsubscribe(canonicalSymbols: readonly string[]): Promise<void>;
onTick(handler: (tick: NormalizedTick) => void): void;
getSymbolSpecs(symbol: string): Promise<SymbolSpecs>;
}

The exact interface belongs in provider/contracts code. Desired and active subscription status also
uses canonical V2 symbols. Provider-native aliases are translated only inside each concrete adapter;
the Engine and MockMarketDataProvider never subscribe with BiQuote aliases.

Normalized tick should include enough information for deterministic execution, e.g.:

symbol
bid
ask
providerTimestamp
receivedTimestamp
sequence/provider-id if available

Do not pass raw BiQuote/SignalR payload structures throughout the Engine. The adapter validates and
maps them to provider-neutral NormalizedTick values first.

15. Development Market Data

During normal local development:

MockMarketDataProvider

Use deterministic scenarios for:

rising/falling price,

gap moves,

SL crossing,

TP crossing,

pending order activation,

drawdown crossing,

disconnected feed,

delayed/out-of-order tick testing.

MT5 is not required on the developer workstation for normal application development.

16. Selected Live BiQuote Integration

Initial live integration:

BiQuote
→ SignalR
→ BiQuoteMarketDataProvider
→ normalized market events
→ Engine

The Engine owns the outbound server-side connection, canonical desired subscriptions, freshness and
recovery. BiQuoteMarketDataProvider alone maps those canonical subscriptions to and from BiQuote wire
aliases. No browser-direct provider access is allowed. A CommercialFeedProvider or isolated MT5/DWX
adapter may be added later behind the same MarketDataProvider contract with its own mapping.

Do not:

install MT5 inside web containers,

install MT5 inside API containers,

expose MT5 protocol details to browser clients.

17. Order and Execution Boundary

Trading commands originate from trusted authenticated API/realtime boundaries.

Conceptual flow:

Trader UI
→ authenticated command
→ API authorization/account-state check
→ Engine command
→ execution validation
→ order/position mutation
→ persistence
→ realtime result

The Engine is authoritative for execution-state validity.

Never trust client-supplied:

balance,

equity,

P&L,

margin,

position count,

breach state,

entry price,

fill price.

18. Price and Trigger Semantics

Market prices can jump.

Therefore trigger detection must use crossing logic, not equality.

Example:

Wrong:
price == stopLoss

Correct:
detect that the authoritative executable price crossed the stop threshold

SL/TP, pending orders and drawdown logic must remain correct when:

ticks skip prices,

spread changes,

quote gaps occur.

Execution/valuation convention:

long positions close/mark against bid,

short positions close/mark against ask,

unless a later broker/execution specification explicitly defines another model.

Final execution details belong in:

09-TRADING-ENGINE.md
28-MARKET-DATA.md

19. Risk Engine Boundary

Risk rules belong in Engine/domain policies.

Examples:

challenge daily loss,

challenge trailing max drawdown,

funded static max drawdown,

open-position limit,

challenge news restriction,

challenge scalping classification/evaluation,

challenge EA/copy/hedging enforcement where technically detectable.

The Engine should consume a preloaded rule snapshot for the account rather than repeatedly asking the API/database for rules during ticks.

20. Breach Transaction

A qualifying breach must execute as a guarded state transition.

Conceptual flow:

Risk threshold crossed
→ atomically claim breach transition
→ account enters BREACH_PROCESSING / equivalent internal guard
→ reject new orders
→ cancel pending orders
→ liquidate open positions
→ calculate final state
→ persist breach
→ mark account FAILED
→ emit domain/audit events
→ notify API/realtime/worker

Requirements:

idempotent,

safe if two ticks detect the same breach,

safe if process crashes mid-breach,

recoverable during reconciliation.

Do not rely on only an in-memory boolean for final breach truth.

21. Persistence from Engine

The Engine may persist through:

dedicated Engine repositories using PostgreSQL; and/or

durable command/event handoff to API/worker.

Whichever implementation is chosen must preserve:

one authoritative transaction boundary,

no duplicate fills,

no duplicate breach,

no double balance mutation,

durable recovery.

For initial V2, a direct controlled PostgreSQL persistence layer inside Engine is acceptable if it uses shared database primitives and strict module ownership.

Avoid synchronous HTTP calls to the API for every tick/fill if this introduces unnecessary latency or coupling.

22. Reconciliation

Reconciliation is mandatory.

On Engine startup/restart:

Load active trading accounts
→ load open positions
→ load pending orders
→ load rule snapshots
→ rebuild indexes
→ load last durable balances/state
→ compare provider/open-state where applicable
→ resume subscriptions
→ mark Engine ready

Until reconciliation is complete:

Engine health should not report fully ready,

new trade commands should be rejected or queued according to explicit policy,

stale in-memory assumptions must not be used.

Periodic reconciliation should detect:

orphaned positions,

mismatched balances,

missing durable events,

duplicate execution references,

provider/account inconsistencies.

23. Realtime Architecture

Transport:

Socket.IO

Use realtime for:

quotes,

account balance/equity/P&L,

position/order updates,

risk status,

challenge progress,

account-status changes,

notification updates,

support live chat,

system/feed status.

23.1 Browser tick throttling

Engine may process every valid tick.

Browser should receive throttled/coalesced updates.

Recommended starting target:

4–10 UI quote updates/sec per subscribed symbol when actively changing

Do not broadcast every provider tick to every connected user.

23.2 Subscription scope

Client receives only:

symbols it subscribed to,

accounts user is authorized to see,

rooms relevant to that session.

Example Socket.IO rooms:

user:<userId>
account:<accountId>
symbol:<symbol>
admin
support:ticket:<ticketId>

Server authorization controls room joins.

24. API-to-Engine Communication

Initial architecture should prefer a simple, reliable mechanism.

Recommended options in priority order:

Redis Streams / reliable Redis-backed command/event pattern where needed,

BullMQ for non-latency-sensitive commands/jobs,

internal service transport if operationally simpler.

Do not use Kafka at launch.

Trading order placement requires low-latency request/result semantics and should not be treated like an ordinary email background job.

The exact protocol is finalized in 09-TRADING-ENGINE.md and 25-REALTIME-EVENTS.md.

25. Domain Events

Use domain events to decouple follow-up work.

Examples:

UserRegistered
PaymentConfirmed
ChallengeCreated
ChallengePhasePassed
ChallengeFailed
KycApproved
FundedAccountActivated
RiskBreachDetected
PayoutRequested
PayoutPaid
ScalingEligible
ScalingApproved
CertificateRequested
SupportTicketCreated

Events must not become an excuse for eventual inconsistency in operations that require one database transaction.

26. Transactional Outbox

Use a transactional outbox where a database mutation and external/asynchronous event must not diverge.

Example:

Transaction:

- mark payout PAID
- write ledger entry
- insert PayoutPaid outbox event
  COMMIT

Worker:

- reads outbox
- sends notification
- generates certificate
- marks outbox delivered

Good candidates:

payment confirmed,

payout paid,

challenge pass/fail,

KYC approved,

breach,

scaling approval,

certificate generation.

27. Financial Ledger Architecture

Balances must never be mutated invisibly.

Use explicit ledger entries for financial actions.

Examples:

CHALLENGE_PURCHASE
CHALLENGE_RESET
FUNDED_RESET
TRADE_REALIZED_PNL
ADMIN_BALANCE_ADJUSTMENT
PAYOUT_DEBIT
PAYOUT_FORFEITURE
PAYOUT_FEE
AFFILIATE_COMMISSION
AFFILIATE_PAYOUT
REFUND
SCALING_ADJUSTMENT

Ledger design details belong in:

27-LEDGER-FINANCIAL-MODEL.md

The architecture requires:

immutable entries,

decimal-safe amounts,

references to source operation,

idempotency,

reconciliation.

28. Decimal / Money Handling

Use:

Decimal.js

for application/domain calculations where decimal arithmetic is required.

Database money/numeric fields use appropriate PostgreSQL NUMERIC/DECIMAL.

Never use JavaScript floating point as authoritative financial storage/calculation.

Convert provider floats/strings at the boundary.

29. Payment Provider Boundary

Incoming PaymentProvider: `PlisioPaymentProvider` (SELECTED)
API: Plisio hosted-invoice and operations APIs
Production shop/credentials/high-risk approval: PENDING

Payment domain sees normalized concepts such as:

payment id
asset
network
expected amount
received amount
status
expiry
provider reference

Provider adapter handles:

raw blockchain/provider API,

confirmation count,

polling/webhooks,

provider signatures (Plisio JSON `verify_hash`, HMAC-SHA1),

provider-specific status mapping.

Plisio state mapping includes `new` → AWAITING_PAYMENT, `pending` → DETECTED,
`pending internal` → CONFIRMING, and `completed` → CONFIRMED.

`pending internal` != CONFIRMED.
Fulfillment only on CONFIRMED.

Domain must not hardcode:

BTC confirmation count,

currency/network support not confirmed through current Plisio configuration,

provider webhook payload fields.

30. Permanent Manual KYC Boundary

KYC is a permanent in-platform manual application/domain workflow. There is no KYC verification
provider abstraction and no future provider optionality.

KYC file storage must not be stored as giant blobs in normal relational rows.

Use a StorageProvider abstraction for document objects.

Persist:

metadata,

secure object reference,

review status,

audit events.

Only `SUPER_ADMIN` may review. StorageProvider is not a KYC verification provider.

31. Storage Provider

Use provider abstraction for:

KYC files,

support attachments,

certificate files,

potentially exported reports.

Interface should support:

upload,

read/download authorization,

deletion/retention workflow,

metadata.

Production storage can later map to GCP object storage.

32. Email / Notification Architecture

Email sending is asynchronous via ResendEmailProvider.

Business transaction
→ outbox/domain event
→ Worker job
→ EmailProvider (ResendEmailProvider)

Do not block financial state transitions waiting for email delivery.

Launch rule: NO user notification preference center.
Do NOT create user_notification_preferences, notification preference API, or preferences page.
Operational email suppression (hard bounce, spam complaint, provider suppression) is maintained in an operational suppression table.

In-app notifications:
persist notification record where appropriate,
push via Socket.IO,
worker/retry handles secondary delivery.

33. Economic Calendar Architecture

Provider:

EconomicCalendarProvider

Worker periodically syncs external high-impact events.

Persist normalized events so trading-rule evaluation does not depend on a live external API call at execution time.

Flow:

External Calendar API
→ Provider Adapter
→ Normalize
→ Persist
→ Apply admin corrections/mappings
→ Publish active restriction schedule
→ Engine loads/refreshes schedule

Admin corrections must be auditable.

34. Authentication Architecture

Authentication details are finalized in 07-AUTH-SECURITY.md.

Architecture requirements:

trader auth isolated logically from admin auth,

support auth isolated logically from admin auth,

server-side authorization on every protected request,

short-lived/session-safe credentials,

refresh/session revocation support,

admin mandatory 2FA,

rate limiting,

audit security events.

Never rely on hiding frontend routes as authorization.

35. Authorization

Authorization occurs server-side.

At launch:

Trader

SUPER_ADMIN

Support Agent

Support permissions may use granular permission flags.

SUPER_ADMIN is the sole admin account, but code should not hardcode a specific email address as authorization logic.

Use role/permission claims backed by durable identity state.

36. Audit Architecture

Audit logs are append-oriented.

Audit sensitive actions such as:

admin login/security events,

admin balance adjustments,

challenge approval/rejection/hold,

KYC decisions,

payout decisions,

payout reductions/forfeitures,

refund decisions,

free resets,

scaling decisions,

competition corrections,

transparency overrides,

coupon changes,

affiliate overrides,

news-calendar corrections,

system controls.

Audit record should capture:

actor
action
target type
target id
before
after
reason
request/correlation id
IP/device context where appropriate
timestamp

Audit records should not be casually editable.

37. Observability

Use:

Pino

for structured application logs.

Every service should expose:

liveness,

readiness,

version/build metadata.

Use correlation/request IDs across:

API request,

queue job,

provider call,

engine command,

audit record where possible.

Track metrics including:

API latency/error rate,

WebSocket connections,

engine tick rate,

tick lag,

command latency,

open positions,

risk breaches,

queue depth,

job failures,

database pool usage,

Redis latency,

provider status.

Detailed policy belongs in 22-OBSERVABILITY.md.

38. Error Architecture

Errors should be typed/categorized.

Recommended categories:

ValidationError
AuthenticationError
AuthorizationError
NotFoundError
ConflictError
InvalidStateTransitionError
RiskRuleViolationError
ProviderError
InfrastructureError
RateLimitError

Do not leak:

stack traces,

database internals,

provider secrets,

auth existence details.

Error contracts belong in packages/contracts.

39. Idempotency

Required for operations such as:

challenge order creation,

payment confirmation,

challenge creation after payment,

reset purchase/application,

payout request creation,

payout admin processing,

payout provider send,

payout paid transition,

admin balance adjustment,

scaling action,

refund,

affiliate commission credit/reversal,

breach processing.

Idempotency storage must be durable for financial operations.

40. Concurrency Control

Use PostgreSQL transactions and row locks for state that must serialize.

Examples:

payout eligibility + request creation,

payout approval/forfeiture,

account balance adjustment,

challenge phase transition,

funded reset,

scaling approval,

coupon usage decrement,

affiliate commission credit,

payment confirmation → challenge creation.

Do not solve every concurrency problem with Redis locks when PostgreSQL owns the truth.

41. Cache Policy

Cache only when:

data is read frequently,

invalidation is understood,

stale reads are acceptable.

Good candidates:

plan/catalog data,

symbol metadata,

public transparency aggregates,

feature/config snapshots.

Avoid caching authoritative mutable financial state if stale data could permit an invalid action.

42. Analytics Architecture

Operational/account analytics should not execute expensive full-history aggregation on every dashboard request.

Use:

indexed PostgreSQL queries initially,

worker-generated aggregates/materialized summaries when load requires,

Redis cache for non-critical summary reads where appropriate.

Do not introduce Elasticsearch at launch.

43. Scalability Target

Initial design target:

~1,000 concurrent/logged-in users
~10,000–25,000 open trades

This is a capacity target, not a guarantee.

Required validation:

load test,

soak test,

realtime connection test,

Engine benchmark,

database query profiling,

failure/recovery test.

Tools:

k6 or Artillery.

44. Horizontal Scaling

44.1 Web/Admin/Support

Stateless frontend deployments can scale horizontally.

44.2 API

API instances scale horizontally behind a load balancer.

Shared state is in:

PostgreSQL,

Redis,

durable session/revocation store as configured.

44.3 Worker

Workers scale independently by queue type.

Separate high-priority and low-priority queues if required.

44.4 Engine

Do not blindly run multiple Engine instances against the same active account set.

Before horizontal Engine scaling, define deterministic ownership/sharding.

Recommended future key:

accountId → engine shard

Only one active owner should process a trading account's authoritative command/risk state at a time.

Failover ownership requires lease/epoch/fencing semantics.

For initial launch, one Engine instance with a warm standby/restart strategy is simpler and safer until load testing proves sharding is needed.

45. Engine Sharding — Future Design

When necessary:

Shard 0: accounts hash range A
Shard 1: accounts hash range B
Shard 2: accounts hash range C

Requirements:

deterministic account ownership,

no dual active owners,

fencing token/epoch,

subscription reassignment,

state hydration,

restart reconciliation.

Do not implement distributed Engine sharding before it is needed.

46. Deployment Model

Initial deployment target:

Google Cloud Platform

Use Docker containers for application services.

Suggested logical deployment:

Public Load Balancer / HTTPS
├── web
├── admin
├── support
└── api

Private services
├── worker
├── engine
├── PostgreSQL
└── Redis

Outbound provider connection
└── engine → HTTPS/SignalR → biquote.io

Exact managed GCP services may change based on cost/credits and operational simplicity.

Architecture must not require Kubernetes.

47. Local Development

Use Docker Compose.

V2 must be isolated from V1.

Recommended:

docker compose -p propfirm-v2 up -d

V2 must use its own:

Compose project,

container names,

Docker network,

PostgreSQL volume,

Redis instance/namespace,

ports.

Never reuse V1 PostgreSQL volumes for V2.

48. Suggested Local Service Ports

These are recommended defaults and may be changed if conflicts exist.

web 3000
admin 3001
support 3002
api 4000
engine 4100 / internal only if HTTP health endpoint needed
Postgres 5433 host → 5432 container
Redis 6380 host → 6379 container

Production should avoid exposing database/Redis publicly.

49. Network Boundaries

Publicly reachable:

web,

admin,

support,

API gateway/load balancer.

Private/internal:

PostgreSQL,

Redis,

Engine control endpoints,

Worker,

provider credentials,

optional future MT5/DWX bridge.

Admin UI may be public over HTTPS but protected by strong authentication and rate limiting.

50. Secrets

Secrets must not be committed to Git.

Examples:

database passwords,

JWT/session secrets,

encryption keys,

payment provider secrets,

SMTP/API keys,

storage credentials,

MT5 credentials,

economic-calendar API keys.

Production secrets should use a managed secret mechanism where available.

51. Environment Separation

Minimum environments:

local
test
staging
production

Never point automated tests at production providers/database.

Use:

mock market provider,

provider sandboxes where available,

dedicated test database,

dedicated Redis namespace/instance.

52. CI/CD

GitHub Actions.

Required pipeline stages:

install
→ format check
→ lint
→ typecheck
→ unit tests
→ integration tests
→ build
→ selected E2E

Deployment pipeline should later add:

migration checks,

container build,

security scan where practical,

staging deployment,

production promotion.

A failed typecheck/test/build must block deployment.

53. Database Migrations

Migrations are versioned and committed.

Rules:

do not modify already-applied production migrations casually,

prefer additive/backward-compatible rollout where possible,

review destructive migrations,

back up before dangerous production changes,

application and schema rollout order must be compatible.

54. Testing Architecture

Tools:

Vitest
Supertest
React Testing Library
Playwright
k6 / Artillery

Layers:

Unit

domain policies,

calculations,

state machines,

risk formulas,

money logic.

Integration

repositories,

PostgreSQL transactions,

Redis,

queue jobs,

provider adapters.

API

route/auth/validation/state transitions.

Engine

deterministic tick streams,

order execution,

P&L,

SL/TP crossing,

breaches,

restart recovery.

E2E

register → payment → challenge,

phase completion/review,

KYC → funded,

payout,

scaling,

support critical paths,

admin critical actions.

Load

API,

Socket.IO,

Engine,

database,

queue.

55. Realtime Failure Behavior

If the browser WebSocket disconnects:

trading/risk Engine continues,

account state remains authoritative server-side,

client reconnects and requests/synchronizes latest snapshot,

UI must not assume missed events equal missing state.

Use snapshot + event sequence where necessary.

56. Market Feed Failure Behavior

Engine tracks feed health.

If feed becomes stale/disconnected:

Recommended safety behavior:

mark feed unhealthy
→ stop accepting new market-dependent orders
→ preserve existing state
→ notify clients/admin
→ resume only after provider data is healthy/reconciled

Exact stale thresholds and liquidation policy belong in 28-MARKET-DATA.md.

Do not fabricate prices when provider feed is unavailable.

57. Database Failure Behavior

If PostgreSQL becomes unavailable:

do not continue performing financial operations that cannot be durably committed,

reject/hold commands requiring persistence,

report unhealthy/degraded status,

avoid creating in-memory-only financial truth that cannot reconcile.

Engine may continue ingesting quotes temporarily, but durable trading mutations require a defined safe persistence policy.

58. Redis Failure Behavior

Redis failure should degrade:

realtime fanout,

queue delivery,

cache,

distributed coordination.

It must not erase durable financial truth.

Services should:

reconnect,

expose degraded health,

avoid unsafe duplicate background processing.

59. Provider Failure Isolation

Provider adapters implement:

timeout,

bounded retry,

circuit/open-failure handling where justified,

normalized errors,

provider health state.

Do not let one provider's raw exception shape spread through business modules.

60. Security Boundaries

Security is layered:

Edge
→ authentication
→ authorization
→ input validation
→ business-state validation
→ transaction/locking
→ audit

Sensitive endpoints require:

rate limits,

authorization,

CSRF/session protections as appropriate,

reason fields,

re-auth for selected actions.

Detailed controls belong in 07-AUTH-SECURITY.md.

61. Data Privacy

Minimize exposure of:

passwords,

KYC documents,

personal addresses,

phone numbers,

wallet addresses,

provider credentials.

Use least-privilege access.

Support UI should show only customer data needed for the support task.

KYC objects require stricter access than ordinary profile data.

62. API Style

Primary API:

REST

Document with:

Swagger / OpenAPI

Do not add a parallel GraphQL API at launch.

Resource endpoints should expose business actions explicitly when simple CRUD would hide important state transitions.

Example:

POST /payouts/:id/review
POST /funded-accounts/:id/scale
POST /challenge-phases/:id/approve

rather than arbitrary field patching.

63. Command vs Query Separation

Use conceptual CQRS separation without requiring a CQRS framework everywhere.

Commands:

mutate state,

validate business transition,

transaction + audit.

Queries:

read optimized views,

no hidden state mutation.

This improves reviewability for financial/admin operations.

64. State Machines

Stateful domains must define legal transitions explicitly.

Examples:

challenge,

phase,

funded account,

payment,

payout,

KYC,

support ticket,

scaling review.

Do not permit generic:

status = arbitraryString

State-transition rules belong close to domain logic and are tested.

65. Public Transparency Architecture

Public transparency must be derived from real platform data.

Recommended flow:

Durable platform data
→ scheduled/transactional aggregates
→ transparency read model
→ optional audited admin override
→ public API
→ landing page

Never compute expensive totals by scanning full financial history on every landing-page request.

66. Certificate Architecture

Certificate generation is asynchronous.

Flow:

Eligible event
→ outbox/event
→ worker
→ certificate renderer
→ StorageProvider
→ certificate metadata persisted
→ user notified

Certificate download requires authorization.

No public verification service at launch.

67. Support Realtime Architecture

Support chat can reuse Socket.IO infrastructure with separate authorization/rooms.

Requirements:

ticket ownership,

presence,

typing state,

read state,

message persistence,

attachment references.

Critical ticket messages must be durable; presence/typing can be ephemeral.

68. News Restriction Distribution

High-impact event schedule should be precomputed and distributed to Engine.

Do not make an external economic-calendar API call during an order execution.

Engine should have:

active restricted windows by currency/symbol
version/timestamp of schedule
admin override data

Updates propagate from API/Worker to Engine.

69. Configuration Ownership

Configuration categories:

Product configuration

Examples:

active challenge plans,

coupon configuration,

competition rules,

symbol allowlist.

Persisted in database/admin-managed.

Infrastructure configuration

Examples:

database URL,

Redis URL,

provider endpoints,

secrets.

Environment/secret management.

Engine runtime configuration

Examples:

provider selection,

shard id,

browser broadcast throttle.

Typed config with safe defaults.

Do not mix all configuration into a single giant settings table.

70. Feature Flags

Use feature flags sparingly for controlled rollout.

Good examples:

new payment provider,

new chart feed,

experimental analytics page.

Do not use feature flags to create multiple conflicting definitions of core financial rules.

71. Data Ownership Summary

Domain

Authoritative Owner

Durable Store

Users/Auth

API

PostgreSQL

Challenge lifecycle

API/domain

PostgreSQL

Live market state

Engine

Memory + checkpoints

Live positions/orders

Engine

Memory + PostgreSQL durable state

Risk state

Engine

Memory + PostgreSQL breach/state

Payments

API/provider

PostgreSQL

Payouts

API

PostgreSQL

Ledger

Financial domain

PostgreSQL

KYC

API

PostgreSQL + object storage

Affiliates/Coupons

API

PostgreSQL

Competitions

API + Engine for trading

PostgreSQL + Engine hot state

Notifications

API/Worker

PostgreSQL + Redis

Support

API

PostgreSQL

Realtime fanout

API/Engine

Redis + Socket.IO

Background jobs

Worker

Redis/BullMQ

Audit

API/domain

PostgreSQL

72. Critical Write Ownership

To prevent duplicate mutation paths:

Only trading Engine settles authoritative trades.

Only payout application service transitions payout business state.

Only ledger service/repository writes financial ledger entries.

Only challenge application/domain transitions challenge phase state.

Only KYC application service transitions KYC state.

Only scaling application service performs scale-level transition after admin approval.

Other modules invoke these owners; they do not update their tables directly.

73. Cross-Module Interaction

Preferred:

Use Case
→ explicit port/service
→ domain event for follow-up

Avoid:

direct table writes into another module,

importing another module's infrastructure repository,

reaching into private folders,

circular imports.

74. Repository Rules

Repositories should represent domain persistence needs.

Avoid generic mega-repository methods such as:

findAnything()
updateAnyTable()
rawQueryForEverything()

A shared BaseRepository may contain only minimal mechanical helpers.

Business-specific queries belong in business repositories/read models.

75. API Contracts and Versioning

External/frontend-facing contract changes should be intentional.

Use:

additive fields when possible,

clear deprecation,

contract tests,

OpenAPI updates.

Realtime event contracts are versioned/controlled similarly.

Do not silently rename fields used by active clients.

76. Architecture Decision Records

Material architecture changes require ADRs under:

docs/34-ADR/

Create ADR for decisions such as:

Engine transport,

Engine sharding,

payment provider selection,

storage provider selection,

session strategy,

deployment platform shift,

adopting a new major infrastructure dependency.

An ADR contains:

context,

decision,

alternatives,

consequences,

status.

77. Explicit Architecture Non-Goals

At launch do not introduce without demonstrated need:

Kubernetes,

Kafka,

Elasticsearch,

service mesh,

dozens of microservices,

separate database per domain,

GraphQL + REST duplication,

event sourcing for the entire platform,

per-tick PostgreSQL queries,

browser-owned risk logic,

MT5 inside frontend/API containers.

78. Architecture Evolution Path

Stage 1 — Local / Early Development

web/admin/support/api/engine/worker
PostgreSQL
Redis
Mock market provider
Docker Compose

Stage 2 — Staging

separate containers/services
managed/isolated Postgres
Redis
provider sandboxes
load tests

Stage 3 — Initial Production

GCP application services
PostgreSQL
Redis
separate Engine
separate Worker
real payment providers
economic calendar provider
outbound BiQuote SignalR connectivity from Engine

Stage 4 — Scale Only When Proven Necessary

Possible additions:

multiple API replicas,

queue specialization,

Engine sharding,

read replicas,

materialized analytics pipeline,

additional market-data providers.

No scaling technology should be added solely because it is fashionable.

79. Architecture Acceptance Criteria

The architecture is acceptable when all of the following are true:

V1 is not required to build V2.

All applications compile under strict TypeScript.

Business API is modular.

Engine can run separately from API.

Engine processes ticks without DB reads per tick.

Frontends cannot perform authoritative financial/risk decisions.

PostgreSQL is durable source of truth.

Redis is not used as sole financial storage.

Critical financial writes are transactional/idempotent.

Provider-specific code is behind adapters.

Challenge/funded business rules can be tested without frontend.

Risk formulas can be unit tested without MT5.

Failed processes can reconcile from durable state.

Admin/support/trader access boundaries are server-enforced.

audit records exist for privileged mutations.

local V2 infrastructure does not collide with V1.

production can scale API/worker independently.

no premature Kubernetes/Kafka/Elasticsearch dependency exists.

80. Implementation Order

Use this order after architecture approval:

1. Contracts and shared primitives
2. Database schema + migrations
3. Domain models/state machines
4. Business rules
5. Application use cases
6. Provider interfaces
7. Auth/security foundation
8. Trading Engine core with MockMarketDataProvider
9. Risk Engine
10. API endpoints
11. Realtime layer
12. Worker/outbox jobs
13. Trader frontend
14. Admin frontend
15. Support frontend
16. Integration/E2E/load tests
17. Real provider integrations
18. Production deployment/reconciliation hardening

Do not start live provider integration before the Mock provider + Engine/Risk rule suite is deterministic.

81. Relationship to Later Documents

This architecture intentionally leaves detailed decisions to specialized documents.

Document

Owns

03-DOMAIN-MODEL.md

entities, aggregates, domain relationships

04-BUSINESS-RULES.md

rule catalog and precedence

05-DATABASE-DESIGN.md

tables, indexes, constraints

06-API-CONTRACTS.md

REST/realtime public contracts

07-AUTH-SECURITY.md

auth, sessions, 2FA, security controls

08-RBAC-PERMISSIONS.md

roles and permissions

09-TRADING-ENGINE.md

execution engine internals

10-RISK-ENGINE.md

risk evaluation internals

12-PAYMENTS-PAYOUTS.md

payment/payout flows

22-OBSERVABILITY.md

logs, metrics, alerts

23-DEPLOYMENT-INFRA.md

concrete GCP/Docker topology

25-REALTIME-EVENTS.md

event/Socket.IO contract

26-DATA-INTEGRITY.md

transactions/idempotency/reconciliation

27-LEDGER-FINANCIAL-MODEL.md

ledger and financial accounting

28-MARKET-DATA.md

provider/feed semantics

31-PROVIDER-INTEGRATIONS.md

external provider contracts

32-PERFORMANCE-SCALING.md

benchmarks/load/scaling thresholds

82. Architecture Rule for AI/Codex

Before adding a new service, queue, table, cache or provider dependency, answer:

Which domain owns it?

Why is the current boundary insufficient?

Is it authoritative or derived state?

What is its failure behavior?

How is it reconciled?

Does it introduce duplicate business logic?

Does it require an ADR?

If those questions cannot be answered, do not add the dependency yet.

83. Final Architecture Statement

PropFirm V2 is intentionally designed as:

Modular business API +
Dedicated realtime trading/risk Engine +
Background Worker +
Three isolated frontend surfaces +
PostgreSQL durable truth +
Redis for realtime/queue/ephemeral coordination +
Replaceable provider adapters

This architecture is chosen to keep the initial system understandable and deployable while preserving strong enough boundaries to scale the trading engine, API and workers independently later.
