# PropFirm V2 — Project Overview

## 1. Project Name

**PropFirm V2**

PropFirm V2 is a brand-new prop trading platform being built from scratch.

This project must not depend on, copy from, or inherit architecture from the previous PropFirm V1 project unless explicitly requested for a specific reference.

---

## 2. Project Purpose

PropFirm V2 is designed to operate a complete proprietary trading platform including:

- Public landing website
- Trader registration and authentication
- Trader dashboard
- Trading terminal
- Trading accounts
- Challenge management
- Challenge progress tracking
- Trading analytics
- Trade history
- Competitions
- KYC workflow
- Payouts
- Certificates
- Customer support
- Admin operations
- Real-time trading and risk monitoring
- Market-data integration
- Financial records
- Audit logs
- Platform monitoring

The platform must be designed for long-term maintainability, security, scalability, correctness, and data integrity.

---

## 3. Core Platform Surfaces

PropFirm V2 contains three separate user-facing application surfaces.

### 3.1 Public + Trader Application

Application:

`apps/web`

Responsible for:

- Landing page
- Challenge information
- Transparency information
- FAQ
- Legal pages
- Trader registration
- Trader login
- Email verification
- 2FA verification
- Password recovery
- Trader dashboard
- Trading terminal
- Accounts
- Challenge progress
- Analytics
- Trade history
- Competitions
- KYC
- Payouts
- Certificates
- Trader support
- Settings

The Trading Terminal is the main trader workspace.

---

### 3.2 Admin Application

Application:

`apps/admin`

The Admin Portal is completely separate from the trader application.

It has its own authentication flow.

The primary platform owner uses the highest privileged role:

`SUPER_ADMIN`

The Super Admin has full platform access.

The Admin Portal includes:

- Dashboard
- Command Center
- Users
- Accounts
- Trades
- Risk
- Challenges
- KYC
- Payments
- Payouts
- Finance
- Competitions
- Analytics
- Support management
- Support-agent management
- Certificates
- Transparency
- Audit logs
- System monitoring
- Settings

The Admin Command Center is the main operating screen.

Most common administrative actions should eventually be accessible within one or two interactions from the Command Center.

Sensitive, destructive, financial, or system-wide actions must require additional confirmation and auditing.

---

### 3.3 Customer Support Application

Application:

`apps/support`

Customer support staff use a separate application and separate login.

Support agents must not automatically receive Admin Portal access.

Support agents are created and managed by authorized administrators.

The Support Portal includes:

- Support workspace
- Unassigned conversations
- My conversations
- Team conversations
- Live chat
- Tickets
- Escalated conversations
- Resolved conversations
- Support analytics
- Agent profile

Support follows a multi-agent claim workflow:

```text
New Request
    ↓
Unassigned Queue
    ↓
Agent Claims Conversation
    ↓
Conversation Assigned to Agent
    ↓
Agent Handles Conversation
    ↓
Resolve / Transfer / Escalate / Release
```

The system must prevent multiple agents from accidentally handling the same claimed conversation simultaneously.

---

## 4. Backend Applications

### 4.1 API

Application:

`apps/api`

The API is responsible for normal platform business operations.

It uses a modular architecture.

Major domains include:

- Authentication
- Users
- Staff authentication
- Staff management
- Permissions
- Accounts
- Challenges
- Trading API operations
- Risk information
- Analytics
- Competitions
- KYC
- Payments
- Payouts
- Finance
- Certificates
- Notifications
- Support
- Transparency
- Audit
- System operations

The API must not contain the core tick-driven trading or risk engine.

---

### 4.2 Trading Engine

Application:

`apps/engine`

The Trading Engine is isolated from the frontend applications and from normal API business logic.

It is responsible for:

- Market-data ingestion
- Price normalization
- Orders
- Positions
- Execution
- Stop Loss
- Take Profit
- Pending orders
- Floating P&L
- Equity
- Daily-loss monitoring
- Maximum-loss monitoring
- Risk violations
- Liquidation
- Trading state
- Reconciliation
- Real-time trading events
- Feed health

Critical trading and risk calculations must not live inside:

- frontend code
- API controllers
- admin code
- support code

---

### 4.3 Worker

Application:

`apps/worker`

The Worker handles asynchronous and background work.

Examples include:

- Emails
- Notifications
- Analytics processing
- Certificates
- Payout-related background work
- Competition jobs
- Transparency aggregation
- Scheduled cleanup
- Queue processing

Long-running or asynchronous tasks should not unnecessarily block API requests.

---

## 5. Market Data

Initial market-data architecture:

```text
BiQuote
 ↓ SignalR
BiQuoteMarketDataProvider
 ↓
MarketDataProvider
 ↓
Price Normalization
 ↓
Trading Engine
```

Development and CI use the deterministic MockMarketDataProvider. The selected initial live provider
is BiQuote, connected server-side from the Engine over SignalR.

The market-data system must use provider abstractions.

The Trading Engine must not depend directly on BiQuote/SignalR implementation details.

This allows a CommercialFeedProvider or optional future Mt5DwxMarketDataProvider to replace BiQuote
without changing Engine domain behavior. Browser applications never connect directly to BiQuote.

---

## 6. Technology Direction

PropFirm V2 uses TypeScript throughout the application codebase.

Primary technology direction:

- TypeScript
- Node.js
- pnpm
- Turborepo
- Next.js
- React
- NestJS
- PostgreSQL
- Drizzle ORM
- Redis
- BullMQ
- Socket.IO
- Zod
- Decimal.js
- Docker
- Docker Compose
- Nginx
- Google Cloud
- GitHub Actions

Frontend technologies may include:

- Tailwind CSS
- shadcn/ui / Radix primitives
- Motion
- TradingView Lightweight Charts
- Recharts

Testing includes:

- Unit tests
- Integration tests
- E2E tests
- Security tests
- Load tests

---

## 7. Repository Architecture

Top-level architecture:

```text
propfirm-v2/
├── apps/
│   ├── web/
│   ├── admin/
│   ├── support/
│   ├── api/
│   ├── engine/
│   └── worker/
│
├── packages/
│   ├── database/
│   ├── contracts/
│   ├── shared/
│   ├── ui/
│   ├── config/
│   └── providers/
│
├── tests/
├── infra/
├── docs/
└── .github/
```

Detailed repository structure is documented in:

`19-REPOSITORY-MAP.md`

---

## 8. Architecture Philosophy

PropFirm V2 must follow a modular enterprise architecture.

The project must avoid both:

1. A giant tightly coupled monolith.
2. Premature microservice complexity.

The preferred architecture is:

- Separate deployable applications where separation is justified.
- Modular business domains inside the backend.
- Strong module boundaries.
- Small focused files.
- Clear dependency direction.
- Swappable provider interfaces.
- Shared typed contracts.
- Strict TypeScript.
- Testable domain logic.

---

## 9. Core Engineering Rules

The project must avoid:

- God files
- Giant services
- Giant controllers
- Random helper dumping grounds
- Duplicated business logic
- Frontend-owned trading logic
- Frontend-owned risk calculations
- Direct provider coupling
- Unvalidated external input
- Unsafe financial mutations
- Hidden admin actions
- Hard-coded credentials
- Hard-coded infrastructure secrets

Prefer:

- One clear responsibility per file
- Feature/domain modules
- Explicit interfaces
- Strong typing
- Domain-level validation
- Transactions
- Idempotency
- Audit trails
- Database constraints
- Provider adapters
- Controlled state transitions
- Automated tests

---

## 10. Data Integrity

Financial and trading data must be treated as critical.

Important operations must use appropriate:

- PostgreSQL transactions
- Foreign-key constraints
- Unique constraints
- Idempotency
- Row locking where required
- State validation
- Decimal-safe monetary calculations
- Reconciliation
- Audit records

Financial balances must not be mutated casually from unrelated services.

Financial flows should use an auditable ledger model.

Detailed rules are documented in:

`26-DATA-INTEGRITY.md`

and:

`27-LEDGER-FINANCIAL-MODEL.md`

---

## 11. Security

Security must be part of the architecture from the beginning.

Important areas include:

- Separate trader/staff authentication boundaries
- Password hashing using Argon2id
- Access and refresh token security
- Session management
- 2FA
- RBAC
- Fine-grained permissions
- Rate limiting
- Input validation
- Secure cookies where applicable
- Secure HTTP headers
- CORS policy
- CSRF protection where applicable
- Secret management
- Audit logging
- Admin-action auditing
- Support-agent access isolation

Detailed authentication and security requirements are documented in:

`07-AUTH-SECURITY.md`

Permissions are documented in:

`08-RBAC-PERMISSIONS.md`

---

## 12. Real-Time Architecture

Real-time communication is required for:

- Trading prices
- Position updates
- P&L
- Equity
- Risk events
- Drawdown warnings
- Admin Command Center
- Support conversations
- Competition leaderboards
- Platform alerts

The architecture may use:

- Socket.IO
- Redis Pub/Sub
- Redis-backed scaling where required

Real-time transport must not become the permanent source of financial truth.

PostgreSQL remains the durable source of persistent platform data.

Detailed events are documented in:

`25-REALTIME-EVENTS.md`

---

## 13. Scalability

The system should be designed so components can scale independently when needed.

Examples:

```text
Multiple API instances
Multiple workers
Multiple realtime instances
Indexed trading-engine structures
Symbol-specific processing
Cached analytics
Redis Pub/Sub
Background queues
```

The trading engine must avoid querying PostgreSQL for every market tick.

Live trading state required for tick-driven calculations should be maintained efficiently by the engine.

Persistence should focus on meaningful durable state changes.

Performance claims must be validated through load testing.

Detailed scaling strategy is documented in:

`32-PERFORMANCE-SCALING.md`

---

## 14. Deployment Direction

Development environment:

- Fedora Linux
- Docker
- Docker Compose

Initial production target:

- Google Cloud

General deployment direction:

```text
Internet
   ↓
Reverse Proxy / Nginx
   ↓
Web / Admin / Support / API
   ↓
PostgreSQL / Redis / Workers
```

Selected live market-data connectivity is kept server-side:

```text
Trading Engine
    ↓ outbound HTTPS / SignalR
BiQuote
```

No MT5 terminal, Wine runtime, DWX bridge or separate Windows feed host is required for the selected
launch path. An isolated MT5/DWX host remains only an optional future adapter deployment.

Detailed deployment requirements are documented in:

`23-DEPLOYMENT-INFRA.md`

---

## 15. Source of Truth

The `/docs` directory is the primary project documentation and architectural source of truth.

AI tools and developers must read relevant documentation before making changes.

If documentation and implementation conflict:

**Do not guess.**

The conflict must be identified and resolved explicitly.

Business rules must not be invented by AI or developers.

---

## 16. Current Project Stage

Current stage:

**Foundation / Architecture**

The initial repository scaffold has been created.

Current priorities are:

1. Finalize project documentation.
2. Define business requirements.
3. Define domain models.
4. Define architecture rules.
5. Define security and integrity requirements.
6. Implement the platform module by module.

Feature development must proceed incrementally rather than attempting to build the entire platform in one large implementation.

---

## 17. Development Workflow

Preferred module workflow:

```text
Business Requirement
        ↓
Specification
        ↓
Architecture
        ↓
Contracts
        ↓
Database / Data Model
        ↓
Domain Logic
        ↓
Application Logic
        ↓
API / Realtime
        ↓
Frontend
        ↓
Tests
        ↓
Security + Integrity Review
        ↓
Documentation
```

Each completed module should be understandable, testable, maintainable, and independently reviewable before moving to the next major module.

---

## 18. Project Goal

The goal of PropFirm V2 is not simply to produce working code.

The goal is to build a platform that is:

- Correct
- Secure
- Modular
- Scalable
- Auditable
- Maintainable
- Testable
- Observable
- Replaceable where external providers are involved
- Safe for financial and trading operations

Architecture quality and data integrity take priority over shortcuts.
