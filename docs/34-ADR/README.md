34 — Architecture Decision Records (ADR)

Folder: docs/34-ADR/
Purpose: Record important architectural decisions that affect PropFirm V2 so future developers, AI tools, and maintainers understand what was chosen, why it was chosen, and what alternatives were rejected.

1. Why ADRs Exist

PropFirm V2 contains several high-impact architectural decisions:

modular monolith API;

separate Trading Engine;

PostgreSQL as durable source of truth;

Redis as non-financial supporting infrastructure;

provider abstractions;

Engine hot state in memory;

one active Engine owner per TradingAccount;

no database query per tick;

Socket.IO for realtime;

BullMQ for background jobs;

MT5 isolated on separate host;

Docker/GCP deployment;

strict TypeScript;

no premature Kafka/Kubernetes/microservices.

These decisions should not be silently changed in code.

2. When an ADR Is Required

Create an ADR when changing or introducing a decision that affects:

System architecture
Service boundaries
Database ownership
Trading Engine architecture
Risk Engine architecture
Provider integration model
Realtime architecture
Financial/ledger architecture
Authentication architecture
Deployment topology
Scaling strategy
Data ownership
Cross-service communication
Major framework/runtime choice

3. ADR Is Not Required For

Usually no ADR for:

small bug fixes;

copy changes;

styling changes;

adding a normal endpoint;

adding a normal database column;

minor refactor within existing boundaries;

test improvements;

documentation typo;

ordinary dependency patch update.

4. ADR Naming

Format:

ADR-0001-short-title.md
ADR-0002-short-title.md
ADR-0003-short-title.md

Example:

ADR-0001-modular-monolith-api.md
ADR-0002-separate-trading-engine.md
ADR-0003-postgresql-durable-truth.md

5. ADR Status

Supported states:

PROPOSED
ACCEPTED
SUPERSEDED
REJECTED
DEPRECATED

6. ADR Template

# ADR-XXXX — Decision Title

**Status:** PROPOSED  
**Date:** YYYY-MM-DD  
**Decision Owners:**  
**Supersedes:** None  
**Superseded By:** None

---

## Context

What problem are we solving?

What constraints exist?

What existing architecture is affected?

---

## Decision

What exactly are we deciding?

Be precise.

---

## Alternatives Considered

### Option A

Description.

Pros:

- ...

Cons:

- ...

### Option B

Description.

Pros:

- ...

Cons:

- ...

---

## Rationale

Why was the selected option chosen?

---

## Consequences

### Positive

- ...

### Negative

- ...

### Operational

- ...

### Security

- ...

### Performance

- ...

---

## Migration / Rollout

How will the change be introduced safely?

---

## Rollback

How can it be reversed if required?

---

## Validation

How will we prove the decision works?

---

## Related Documents

- `02-ARCHITECTURE.md`
- `03-DOMAIN-MODEL.md`
- ...

7. ADR Authority

ADRs document architectural decisions.

They do not override the product/business hierarchy.

Current documentation authority:

01-PRODUCT-REQUIREMENTS.md
→ 04-BUSINESS-RULES.md
→ specialized domain document
→ 02-ARCHITECTURE.md / 03-DOMAIN-MODEL.md
→ accepted ADRs
→ code

If an ADR would contradict a higher-authority business rule:

STOP
→ update/resolve the authoritative business documentation first

Do not use an ADR to silently rewrite product behavior.

8. Existing Architecture Baseline

The following decisions are already considered part of the accepted baseline.

They may later be formalized into individual ADR files.

9. Baseline Decision — Modular Monolith API

Current direction:

apps/api
= modular monolith

Reason:

simpler deployment;

easier transactions;

lower operational overhead;

sufficient for initial scale;

avoids premature microservices.

Do not split business modules into independent services without ADR.

10. Baseline Decision — Separate Trading Engine

Trading/risk execution runs in:

apps/engine

not inside normal API request handlers.

Reason:

lower latency;

hot in-memory state;

tick processing isolation;

clear ownership;

restart reconciliation.

11. Baseline Decision — Separate Worker

Background tasks run in:

apps/worker

Examples:

emails;

certificates;

provider reconciliation;

analytics aggregation;

transparency updates;

retention cleanup;

calendar sync.

12. Baseline Decision — PostgreSQL as Durable Truth

PostgreSQL is authoritative for:

users;

accounts;

orders;

executions;

challenge lifecycle;

funded lifecycle;

payments;

payouts;

KYC;

ledger;

audit;

configuration;

idempotency;

outbox.

Redis must not become the only source of financial truth.

13. Baseline Decision — Redis Role

Redis is used for:

BullMQ
cache
rate limiting
Socket.IO adapter
presence
ephemeral coordination
fanout

Redis loss must not destroy financial/business truth.

14. Baseline Decision — Engine Hot State

Engine stores live runtime state in memory.

Examples:

quotes;

positions;

pending orders;

balance/equity snapshot;

risk thresholds;

trigger indexes.

No PostgreSQL read per tick.

15. Baseline Decision — Engine Ownership

At any moment:

One TradingAccount
→ One authoritative Engine owner

Initial deployment may use one active Engine.

Future sharding requires:

account ownership;

fencing;

safe failover;

reconciliation.

16. Baseline Decision — REST + Socket.IO

Use:

REST
+
Socket.IO

REST for normal CRUD/use-case commands and snapshots.

Socket.IO for:

quotes;

account updates;

order/position events;

risk events;

notifications;

support realtime.

No GraphQL requirement.

17. Baseline Decision — Provider Abstractions

External systems must implement internal interfaces.

Examples:

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
EconomicCalendarProvider

Do not bind business logic directly to provider SDK.

The KYC-provider portion of the earlier provider-abstraction baseline is superseded by the permanent
manual KYC product decision. KYC verification is an authenticated application/domain workflow
reviewed only by `SUPER_ADMIN`; no KYC verification-provider interface, adapter, SDK, webhook,
polling, reconciliation or provider configuration is authorized. `StorageProvider` remains an
accepted boundary for private KYC document objects.

18. Baseline Decision — Plain TypeScript Trading Engine

Trading Engine should remain:

plain TypeScript / Node

It should not depend on NestJS just because API uses NestJS.

Reason:

reduced framework overhead;

clearer hot-loop architecture;

easier runtime control.

19. Baseline Decision — Strict TypeScript

All new authored V2 code should use strict TypeScript.

No JavaScript-first architecture.

No broad any.

20. Baseline Decision — Drizzle + pg

Use:

Drizzle ORM

for normal database access.

Use:

pg / raw parameterized SQL

when needed for:

row locking;

complex critical transactions;

performance-sensitive queries.

21. Baseline Decision — Decimal.js

All authoritative money/price/risk calculations use decimal-safe arithmetic.

Do not use JS floating-point arithmetic for financial truth.

22. Baseline Decision — Immutable Financial History

Use:

immutable/append-oriented ledger;

immutable executions;

correction records;

compensating entries;

audit history.

Do not silently overwrite financial history.

23. Baseline Decision — Transactional Outbox

Critical business transaction + event intent should commit together.

Pattern:

database transaction
→ business mutation
→ outbox row
→ commit
→ worker publishes

24. Baseline Decision — Provider-Neutral Market Data

Internal trading logic consumes normalized:

bid
ask
symbol
timestamp
specification

not raw MT5/vendor formats.

25. Baseline Decision — MT5 Isolation (SUPERSEDED as launch selection)

Future MT5 environment:

separate VM/VPS

not inside application containers.

Expected flow:

MT5
→ DWX/bridge
→ adapter
→ Engine

This remains an optional future adapter architecture. Day 30 supersedes MT5/DWX as the selected
initial live market-data provider; the historical isolation requirement still applies if that
alternative is ever implemented.

26. Baseline Decision — Mock Market Data First

Development begins with deterministic mock provider.

Reason:

test risk logic;

test Engine;

no dependency on MT5 during core development;

easier CI.

26.1 Day 30 Decision — BiQuote Selected for Initial Live Market Data

Status: ACCEPTED. Supersedes MT5/DWX as the planned launch market-data provider.

Selected flow:

BiQuote
→ SignalR
→ BiQuoteMarketDataProvider
→ MarketDataProvider
→ NormalizedTick
→ Engine

Reasons: server-side streaming, TypeScript-compatible integration, no required MT5 terminal, no
Wine runtime, no separate Windows feed host, lower launch operating complexity and replacement
behind the existing MarketDataProvider abstraction. MockMarketDataProvider remains deterministic
for local/CI. CommercialFeedProvider and Mt5DwxMarketDataProvider remain future alternatives.

Consequences: the Engine requires outbound HTTPS/SignalR access to `biquote.io`; provider aliases and
payloads terminate in `packages/providers`; browser-direct BiQuote access is forbidden. Commercial
prop-firm use, trader display/redistribution terms, rate/subscription policy, pricing and SLA/support
must be verified contractually before production readiness is claimed.

27. Baseline Decision — GCP Deployment

Initial production target:

Google Cloud Platform

Architecture should remain portable where practical.

28. Baseline Decision — Docker

Local and deployment packaging use Docker.

V2 must have independent:

project name;

network;

database;

volumes;

ports.

Never reuse V1 database/volume.

29. Baseline Decision — No Kubernetes Initially

Do not introduce Kubernetes unless measured operational/scale requirements justify it.

Initial target does not require it.

30. Baseline Decision — No Kafka Initially

Do not introduce Kafka for initial scale.

Use:

PostgreSQL outbox;

Redis;

BullMQ;

controlled internal transport.

Kafka requires ADR if future throughput/use cases justify it.

31. Baseline Decision — No Elasticsearch Initially

Use PostgreSQL indexes/search/read models first.

Elasticsearch/OpenSearch should only be added after a demonstrated search/analytics need.

32. Baseline Decision — No Premature Microservices

Do not split every domain into separate deployable service.

Current:

API modular monolith
+
Engine
+
Worker

is intentional.

33. Baseline Decision — Separate Frontends

Separate applications:

apps/web
apps/admin
apps/support

Reason:

separate security surfaces;

independent UX;

clearer role boundaries.

34. Baseline Decision — One SUPER_ADMIN At Launch

Admin model:

One SUPER_ADMIN

Support is separate.

Additional admin roles require product/RBAC change and potentially ADR if authorization architecture changes significantly.

35. Baseline Decision — One Database Initially

Use one primary PostgreSQL system.

Do not create separate databases per module initially.

36. Baseline Decision — Reconciliation Mandatory

Any architecture involving in-memory Engine state or external providers must include reconciliation.

Examples:

Engine startup
Market feed recovery
Payment reconciliation
Payout reconciliation
Affiliate reconciliation

37. Baseline Decision — Browser Is Never Trading Authority

Frontend may estimate:

margin;

profit;

risk.

Server/Engine decides:

fill;

balance;

equity;

breach;

payout eligibility;

challenge state.

38. Baseline Decision — Human Display IDs Separate From DB PK

Examples:

#000000001
1S000001
2S1P000001
3S3P000001
F0000001

Internal IDs remain opaque.

39. Baseline Decision — Account Phase Isolation

Each challenge phase uses an isolated TradingAccount.

Reason:

clean audit;

clean risk lifecycle;

simpler history;

prevents accidental cross-phase state leakage.

40. Baseline Decision — Challenge/Funded/Competition Separate Lifecycles

They may all reference TradingAccount, but:

Challenge
Funded
Competition

remain independent business aggregates.

This prevents challenge restrictions from accidentally applying to funded/competition accounts.

41. Baseline Decision — Worker for Non-Critical Async Work

Examples:

email
notification
certificate
analytics
calendar sync
maintenance

Financial core mutation should not depend on immediate email success.

42. Baseline Decision — Realtime Is Not Durable Truth

Socket events may be missed.

Client reconnect strategy:

snapshot
→ sequence
→ subsequent events

43. Baseline Decision — Security/Fraud Signals Are Evidence

Shared:

IP;

device;

wallet;

KYC signal

do not automatically prove fraud.

Fraud system:

signal
→ risk case
→ admin review

44. Baseline Decision — Critical Admin Actions Audited

Examples:

balance adjustment;

payout decision;

KYC decision;

challenge review;

platform mode;

emergency close;

provider configuration;

fraud action.

45. Baseline Decision — Architecture Changes Must Update Docs

If an ADR is accepted:

create ADR;

update 02-ARCHITECTURE.md if architecture changes;

update relevant specialized docs;

update REPOSITORY-MAP.md if repository ownership changes;

update tests/operational docs if needed.

ADR alone is not enough if canonical docs become stale.

46. ADR Review Questions

Before accepting an ADR, answer:

What problem does this solve?
Why now?
What simpler option exists?
Does it affect financial correctness?
Does it affect Engine ownership?
Does it affect data ownership?
Does it create a new provider dependency?
Does it create a new database?
Does it introduce distributed consistency?
How is it tested?
How is it rolled back?
How is it monitored?
What does it cost operationally?

47. AI / Codex Rule

AI tools must not independently make architecture changes.

If implementation requires changing a locked architectural decision:

STOP
→ explain why current architecture blocks request
→ propose ADR
→ wait for architectural decision

unless user explicitly authorizes the architectural change.

48. ADR Example — Proposal

# ADR-0012 — Introduce Engine Sharding

**Status:** PROPOSED

## Context

Single Engine reaches measured CPU/tick-latency limit.

## Decision

Shard TradingAccounts by consistent account ownership.

## Requirements

- one owner/account;
- fencing;
- recovery;
- rebalance;
- metrics;
- load testing.

## Alternatives

- larger VM;
- Engine optimization;
- multiple independent symbol Engines.

## Rationale

Measured load shows single Engine no longer meets target.

## Consequences

Higher operational complexity.

## Rollback

Return all ownership to shard 0 after reconciliation.

49. ADR Superseding

Never rewrite old accepted ADR to pretend decision never existed.

Instead:

ADR-0005 ACCEPTED
ADR-0017 supersedes ADR-0005

Update old ADR:

Status: SUPERSEDED
Superseded By: ADR-0017

50. Rejected ADRs

Rejected proposals may remain in repository when useful.

Reason:

records why an option was not chosen;

prevents repeated debate;

helps future review when constraints change.

51. ADR Index

Maintain this section as ADRs are added.

ADR

Title

Status

—

No standalone ADR files created yet

—

52. Recommended First ADRs

If formalizing the current baseline, create:

ADR-0001-modular-monolith-api.md
ADR-0002-separate-trading-engine.md
ADR-0003-postgresql-durable-source-of-truth.md
ADR-0004-engine-hot-state-no-db-per-tick.md
ADR-0005-provider-abstraction-layer.md
ADR-0006-rest-and-socketio.md
ADR-0007-transactional-outbox.md
ADR-0008-single-engine-owner-per-account.md
ADR-0009-mt5-separate-host.md
ADR-0010-no-kubernetes-kafka-initially.md

These are recommended documentation formalizations of already accepted architecture, not new decisions.

53. Acceptance Criteria

ADR process is working when:

architecture changes are explicit;

rejected alternatives are recorded;

future AI/developers understand why decisions exist;

accepted ADRs do not contradict higher-authority business docs;

superseded decisions remain historically traceable;

major distributed-system complexity cannot be introduced silently.
