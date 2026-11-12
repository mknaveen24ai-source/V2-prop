# System overview

**Status:** source-reviewed modular platform. Trading services have independent processes; the API is a NestJS modular monolith. There is no evidence here of a deployed distributed production cluster.

```mermaid
flowchart LR
  Public[Public visitor] --> Marketing[Static marketing artifact, hosting unverified]
  Trader[Trader browser] --> Proxy[Same-origin reverse proxy]
  Admin[Admin browser] --> Proxy
  Support[Support browser] --> Proxy
  Proxy --> API[NestJS API]
  Proxy -->|Trader realtime| Engine[Trading Engine]
  API -->|Authenticated commands| Engine
  Engine -->|Ticket consumption| API
  API --> PG[(PostgreSQL)]
  API --> Redis[(Redis)]
  Engine --> PG
  Engine --> Feed[BiQuote or mock]
  Worker[Worker] --> PG
  Worker -->|Internal commands| API
  API --> NOWPayments[NOWPayments incoming payments]
  Worker --> Resend[Resend auth email]
```

Marketing makes no operational API/realtime request and shares only public UI dependencies. The diagram is a source topology, not deployment evidence.

## Responsibilities and trust

PostgreSQL stores durable account, order, execution, risk, purchase, review, payout, ledger and outbox evidence. Redis supports security/rate-limit and ephemeral coordination paths; it is not the durable ledger.

The Engine reconstructs owned accounts, indexes quotes/exposure, serializes account commands, and owns fills, positions, liquidation and live risk. Its supported ownership mode is `SINGLE`; database ownership guards do not prove arbitrary multi-Engine sharding.

The API authenticates humans/services, verifies resource ownership/permissions, coordinates commercial and account lifecycles, and serves exact financial reads. Workers claim durable jobs and either invoke authoritative API commands or perform the specific transactional work assigned to their source module.

## Sources and validation

[Workspace](../../pnpm-workspace.yaml), [task graph](../../turbo.json), [API composition](../../apps/api/src/app.module.ts), [Engine entry](../../apps/engine/src/main.ts), [Worker entry](../../apps/worker/src/main.ts), and [routing](../../deploy/Caddyfile) define this topology.

Import-boundary tests exist in [tests/boundaries](../../tests/boundaries/). Browser, deployment, failover and load proof were not run for DOCS-001. Related: [monorepo](monorepo-structure.md), [service boundaries](service-boundaries.md), [data flow](data-flow.md).
