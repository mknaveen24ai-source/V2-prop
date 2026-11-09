# Admin-Only MT5 Trade Copier — Architecture and Implementation Specification

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md). Lifecycle reconciliation only: where this design refers to billing, expiry, inactivity or Evaluation/Funded carry-over, read the rolling model policy (subscription expiry and 240-hour closures end a source account; Funded needs a separately purchased subscription). This note grants no policy authority, authorizes no implementation and makes no copier availability claim; the design remains PROPOSED.

**Document status:** `PROPOSED` architecture for founder, CTO, security, and independent engineering review. It is not an implementation authorization or production-readiness claim.

**Repository evidence boundary:** inspected `/home/prime24/prop firm`, branch `main`, `HEAD 28abd53752b4d4b8e691591276450d7cd55752b2`, on 2026-10-27. The working tree already contained extensive modified and untracked Engine/API/risk work before this task. Those files were read as part of the current source snapshot and were not changed by this task. Graphify provenance returned `STALE OR DIFFERENT GRAPH: source_sha256`; all behavior claims below therefore use direct source inspection. No tests, services, migrations, broker sessions, MT5 terminals, orders, deployments, commits, pushes, or pull requests were run.

## Evidence labels used throughout

- **VERIFIED** — directly supported by inspected repository source at the cited path and lines. This proves source presence only.
- **PARTIAL** — a useful implementation pattern exists, but an essential copier boundary is absent or unsuitable.
- **MISSING** — no corresponding executable implementation was found after focused source inspection.
- **PROPOSED** — new design in this document; it does not exist in the repository.
- **REQUIRES FOUNDER DECISION** — business, risk, legal, or operational behavior that engineering must not silently choose.

## 1. Executive Summary

Prop Venturas has a strong simulated-trading core but no MT5 trade copier. The repository already provides exact decimal financial storage, durable orders/executions/positions, account-scoped command serialization, transactional close and protection events, idempotency records, PostgreSQL outbox patterns, Admin MFA/permissions/reauthentication/audit, and operational recovery examples. These are valuable patterns, not a ready-made external execution channel.

The recommended design is a **hybrid, one-way, admin-controlled system**:

1. The existing NestJS API remains the human control plane for Admin authentication, authorization, configuration, approvals, and audit.
2. A new TypeScript **Copier Orchestrator** consumes a new, versioned, transactional source-trade event stream, transforms eligible events, persists destination intent, serializes by destination account, and owns retry/reconciliation state.
3. Each MT5 destination runs in an isolated **Windows terminal worker** with one configured account and one active executor. A small MQL5 Expert Advisor handles execution and short `OnTradeTransaction` capture; a local bridge provides durable spooling, mTLS communication, health, and full order/deal/position reconciliation.
4. The official Python `MetaTrader5` package may accelerate a demo prototype or assist reconciliation, but it remains interprocess communication with a terminal—not a direct cloud broker API—and is not the recommended sole production event source.
5. An authorized broker/MetaTrader institutional API may later implement the same adapter contract, but only after the broker/vendor confirms entitlement, operations, event/replay behavior, licensing, and deployment constraints.

Internal delivery can be at-least-once with deterministic deduplication. **Exactly-once broker execution is not promised.** A submission timeout or process crash creates `ACK_UNKNOWN`; the system reconciles authoritative MT5 orders, deals, positions, and history before deciding whether any further submission is safe.

The safest first production-shaped scope is: demo accounts only; one source trading account to one destination; destination hedging mode; market executions copied after confirmed source fill; fixed-lot or multiplier sizing; normal direction; entry pause with exits still active; no pending-order placement copying; no shared destination account; no netting aggregation; and explicit Admin approval for every activation. Reverse mode, shared destinations, and live capital remain later gated phases.

## 2. Business Objective and Scope

### 2.1 Objective

**PROPOSED:** provide a privately accessible, Admin-only website that selects specific Prop Venturas evaluation or funded **trading accounts** and manages one-way copying of their confirmed simulated-trading activity into explicitly registered external MT5 destination accounts.

The selected source is always the immutable internal `trading_accounts.id`. A trader user, challenge, funded identity, public account ID, or email is display/search context—not the execution mapping key.

### 2.2 In scope

- Separate Evaluation and Funded copier workspaces and policies.
- One-to-one, one-to-many, many-to-one, and many-to-many mapping models, with phased safety restrictions.
- Normal and reverse copying.
- Market opens, partial/full closes, system closes, initial and modified SL/TP, and destination reconciliation.
- Feasibility and policy for pending orders.
- MT5 account registration, verification, health, credential rotation/revocation, pause, disconnect, and explicit close authority.
- Exact position sizing, broker-symbol translation, slippage/deviation controls, independent live-broker risk limits, audit, analytics, and incident recovery.
- Demo-first testing and staged rollout design.

### 2.3 Explicit non-goals

- No trader-facing copier controls.
- No MT5 credentials or execution authority in any browser.
- No change to current Prop Venturas evaluation/funded rules, risk formulas, settlement, qualification, or historical evidence.
- No claim that a source fill guarantees a destination fill, price, P&L, SL/TP, or close time.
- No direct use of the simulated Engine as a real broker adapter.
- No live-account connection, order, rollout, migration, dependency, or source implementation under this task.
- No bidirectional copying. Destination activity never re-enters the Prop Venturas source Engine as a new source trade.

### 2.4 Safety principles

- Fail closed for **new exposure** when identity, source sequence, symbol metadata, broker permissions, quote/session state, sizing, risk, or reconciliation evidence is incomplete.
- Continue or prioritize **risk-reducing obligations** when safe execution evidence is available; pausing entries must not silently pause exits. On shared netting accounts, classify risk from the real pre/post broker portfolio—a virtual source “close” can increase actual exposure and is not automatically granted an exit bypass.
- Persist intent before external action; persist every observation after it; reconcile `UNKNOWN` before retry.
- Treat source simulated rules and destination live-broker risk as separate authorities.
- Use exact decimal strings/`NUMERIC` for all central money, price, volume, ratio, and risk decisions. MT5 exposes terminal values through binary floating-point APIs; the adapter must perform the unavoidable boundary conversion only after exact tick/lot quantization, validate and normalize the returned value back to a canonical decimal, and preserve raw broker evidence. Browser floating-point never decides financial behavior.
- Preserve source history. Copier tables reference source facts; they never rewrite source orders, positions, executions, or account events.

## 3. Current Repository Architecture — Verified Findings

| Area                       | Classification                           | Current repository finding                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Copier consequence                                                                                                                             |
| -------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| API framework              | **VERIFIED**                             | NestJS API under `/api/v1`; modular Auth, Trading, Realtime, Admin, governance, health, risk, and commercial modules (`apps/api/src/application.ts:7-18`; `apps/api/src/app.module.ts:28-58`).                                                                                                                                                                                                                                                                               | Add an Admin copier control-plane module; do not expose worker commands publicly.                                                              |
| Service topology           | **VERIFIED**                             | Separate Node/TypeScript API, Engine, and Worker composition is visible in `apps/api/src/app.module.ts:28-58`, `apps/engine/src/main.ts:194-206,388-425`, and `apps/worker/src/main.ts:70-125`; PostgreSQL is durable authority and Redis is ephemeral coordination (`docs/02-architecture/system-overview.md:27-33`). Engine ownership is explicitly `SINGLE` (`packages/config/src/server.ts:1247-1254`).                                                                  | A copier needs its own execution ownership/fencing; current Engine ownership does not fence MT5 workers.                                       |
| Trader command path        | **VERIFIED**                             | API resolves owned public account IDs and sends internal commands containing internal account/user identity and stable command IDs (`apps/api/src/modules/trading/application/trading.service.ts:214-285,358-383`; `apps/api/src/modules/trading/infrastructure/engine-trading.client.ts:46-101`).                                                                                                                                                                           | Reuse ownership patterns for Admin source selection, but never impersonate the trader.                                                         |
| Account identity           | **VERIFIED**                             | `trading_accounts` has UUID identity, owner, unique public ID, purpose `CHALLENGE                                                                                                                                                                                                                                                                                                                                                                                            | FUNDED                                                                                                                                         | COMPETITION`, exact balances, rule snapshot, status, and versions (`packages/database/src/schema/trading/trading-accounts.ts:16-109`). | Mapping FK is `trading_accounts.id`; store public ID only as a denormalized display snapshot if needed. |
| Evaluation identity        | **VERIFIED**                             | A challenge phase attempt links uniquely to one trading account and public account (`packages/database/src/schema/challenges/challenge-phase-attempts.ts:29-65`).                                                                                                                                                                                                                                                                                                            | An evaluation mapping binds to the attempt's concrete account, not all accounts owned by the user.                                             |
| Funded identity            | **VERIFIED**                             | Funded identity is separate; funded instances link a funded account to unique trading-account instances (`packages/database/src/schema/funded/funded-accounts.ts:23-73`; `packages/database/src/schema/funded/funded-account-instances.ts:6-27`).                                                                                                                                                                                                                            | Evaluation-to-funded is not an in-place transition. Automatic mapping carry-over is a founder decision.                                        |
| Orders                     | **VERIFIED**                             | MARKET/LIMIT/STOP and PENDING/ACCEPTED/TRIGGERED/FILLED/CANCELLED/REJECTED/EXPIRED are modeled; client command is unique per account (`packages/database/src/schema/trading/orders.ts:15-94`).                                                                                                                                                                                                                                                                               | Source types are reusable, but external broker order/deal states need separate storage. Enum presence does not prove schedulers.               |
| Opening execution          | **PARTIAL**                              | A full requested volume creates one new position, one `OPEN` execution, and marks the order FILLED atomically (`apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts:194-250,370-387,464-519`).                                                                                                                                                                                                                                                   | Current source does not model partial opening fills or net aggregation. MT5 may; adapter/ledger must.                                          |
| Opening event feed         | **MISSING**                              | The inspected opening-fill transaction writes no `account_events` or `outbox_messages` row (`apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts:370-519`).                                                                                                                                                                                                                                                                                      | Add a versioned opening event in the same source transaction before any copier can be complete.                                                |
| Positions/reductions       | **VERIFIED**                             | Positions retain initial/open volume and version. Close persistence locks account then position, supports exact partial/full reduction, records execution/cost/P&L and updates balance (`packages/database/src/schema/trading/positions.ts:10-66`; `apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts:325-402,469-571`).                                                                                                                  | Copy confirmed execution deltas, not inferred status changes.                                                                                  |
| Close provenance           | **VERIFIED**                             | MANUAL, SL, TP, breach liquidation, news, competition, and Friday close provenance exists (`packages/database/src/schema/trading/trade-executions.ts:16-40`; current source also includes `FRIDAY_SESSION_CLOSE`).                                                                                                                                                                                                                                                           | Preserve reason and execution type separately in source event contracts.                                                                       |
| Close event feed           | **VERIFIED / PARTIAL**                   | Close settlement writes `PositionSettlementRecorded` account and outbox events in the same transaction (`apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts:607-635`). Payload lacks a directly embedded source account ID; outbox has single-consumer publication state.                                                                                                                                                                  | Version/extend a copier-specific contract; do not steal current rows from existing consumers.                                                  |
| SL/TP                      | **VERIFIED**                             | Orders/positions store nullable SL/TP; durable modification supports set/change/remove, fingerprints replay, versions the position, and writes old/new account/outbox evidence (`packages/database/src/schema/trading/orders.ts:45-60`; `packages/database/src/schema/trading/positions.ts:20-40`; `apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts:42-145`).                                                                              | A source protection event is usable once mapped and sequenced; destination conflicts remain new.                                               |
| Pending lifecycle          | **PARTIAL**                              | LIMIT/STOP trigger on executable ask/bid thresholds (`apps/engine/src/modules/orders/domain/pending-trigger.ts:62-91`), become TRIGGERED through `PendingTriggerService`, and then use opening execution; `OrderService` exposes placement/cancellation (`apps/engine/src/modules/orders/application/pending-trigger-service.ts:22-158`; `apps/engine/src/modules/orders/application/order-service.ts:90-110,180-204`). No source pending-order modification path was found. | Recommend copy-on-execution initially. Placement copying needs new source modification/expiry contracts.                                       |
| Idempotency                | **VERIFIED / PARTIAL**                   | Generic records store `(scope,key)`, fingerprint, state, result/response (`packages/database/src/schema/operations/idempotency-records.ts:13-34`).                                                                                                                                                                                                                                                                                                                           | Reuse pattern internally; it cannot atomically deduplicate a remote broker action.                                                             |
| Outbox/jobs                | **VERIFIED / PARTIAL**                   | PostgreSQL outbox supports leases/retry; workers use `FOR UPDATE SKIP LOCKED`, stale lease recovery, backoff, and publish-after-effect (`packages/database/src/schema/operations/outbox-messages.ts:4-24`; `apps/worker/src/challenge-completion-worker.ts:50-107`).                                                                                                                                                                                                         | Add per-consumer/per-mapping delivery state. One `published_at` is not a fan-out log.                                                          |
| Redis                      | **VERIFIED**                             | Redis supports security/rate limiting/one-use state, not durable trading authority (`apps/api/src/platform/security/redis-security.ts:63-118`).                                                                                                                                                                                                                                                                                                                              | Do not put copier truth, broker correlation, or retry authority only in Redis.                                                                 |
| Engine serialization       | **VERIFIED / PARTIAL**                   | Promise-tail account serializer is per process (`apps/engine/src/modules/runtime/application/account-command-serializer.ts:1-16`); PostgreSQL locks protect durable writes.                                                                                                                                                                                                                                                                                                  | Destination serialization must be durable and fenced by MT5 connection/symbol as appropriate.                                                  |
| Restart recovery           | **VERIFIED / PARTIAL**                   | Engine hydrates durable accounts/positions/working orders and drains accepted/triggered backlog (`apps/engine/src/modules/runtime/infrastructure/postgres-engine-hydration.ts:125-193`; `apps/engine/src/modules/orders/application/execution-recovery-service.ts:75-143`).                                                                                                                                                                                                  | Reuse recovery discipline; MT5 needs broker-authoritative snapshot/history recovery.                                                           |
| Friday closure             | **VERIFIED**                             | Durable planner/intent/attempt/lease flow cancels working entries and closes positions with stable versioned commands (`packages/database/src/operations/friday-close-queue.ts:13-176,206-245`; `apps/engine/src/modules/orders/application/friday-close-worker.ts:39-104`); it is started by Engine and Worker entrypoints (`apps/engine/src/main.ts:300-301`; `apps/worker/src/main.ts:124-125`).                                                                          | Source Friday closes become required destination reductions; a target failure must remain an explicit incident.                                |
| Restrictions/risk recovery | **VERIFIED**                             | Account status, billing, holds, funded identity, market session, news, and Friday gates are rechecked under transaction (`packages/database/src/operations/market-session-authority.ts:255-318`); breach recovery proves flatness before finalization.                                                                                                                                                                                                                       | Source eligibility and destination live risk are independent. Do not reuse source risk limits as broker limits.                                |
| Market/symbol metadata     | **VERIFIED / PARTIAL**                   | Canonical 30-symbol registry and provider alias map exist; internal specifications explicitly describe platform contracts (`packages/providers/src/market-data/symbol-registry.ts:12-120`; `packages/providers/src/market-data/biquote/biquote-symbol-map.ts:9-97`; `packages/shared/src/trading/symbol-specification.ts:1-10,76-113`).                                                                                                                                      | Reuse canonical source names only. Destination suffixes, contract sizes, ticks, lots, filling, stops, and sessions must come from each broker. |
| Market schedules           | **VERIFIED**                             | Durable, provenance-bearing explicit sessions distinguish open/closed/suspended/stale/weekend/Friday cutoff (`packages/database/src/operations/market-session-authority.ts:6-202`).                                                                                                                                                                                                                                                                                          | Useful source evidence, but broker session/trade-mode checks remain mandatory.                                                                 |
| Realtime                   | **VERIFIED / NOT REUSABLE AS-IS**        | Trader WebSocket tickets are explicitly `surface: TRADER`, one-use, and scoped to trader sessions; Admin host has no trader realtime route (`apps/api/src/modules/realtime/application/realtime-ticket.service.ts:20-26,45-157`; `deploy/Caddyfile:121-139,161-168`).                                                                                                                                                                                                        | Build Admin polling first or a separate Admin-authorized stream; never reuse trader tickets.                                                   |
| Admin auth                 | **VERIFIED**                             | Separate Admin surface, ADMIN/SUPER_ADMIN roles, durable permission rows, session/version/revocation checks, MFA, and one-use scoped reauth (`apps/api/src/modules/auth/admin/admin-permissions.ts:6-90`; `apps/api/src/modules/auth/admin/admin-auth.service.ts:522-584,634-733`).                                                                                                                                                                                          | Add closed copier permissions and reauth scopes. SUPER_ADMIN bypass of permission lookup must not bypass high-risk action controls.            |
| CSRF/audit                 | **VERIFIED / PARTIAL**                   | Browser mutation Origin+CSRF is enforced; audit interceptor/recorder and append-only audit table exist (`apps/api/src/platform/security/origin-csrf.ts:13-42`; `packages/database/src/schema/operations/admin-audit-events.ts:25-72`); migration triggers reject audit UPDATE/DELETE/TRUNCATE (`packages/database/src/migrations/0051_admin_audit_trail.sql:42-61`).                                                                                                         | High-risk copier mutations must write audit atomically; annotation fallback alone is insufficient.                                             |
| Admin frontend             | **VERIFIED**                             | Separate React/Vite Admin app, shared UI, loading/error hooks, analytics, health, audit, governance, and break-glass screens exist; no copier route (`apps/admin/src/app/app.tsx:45-121`; `apps/admin/src/components/ui.tsx:19-128`).                                                                                                                                                                                                                                        | Reuse UI package and interaction patterns in a private standalone copier app.                                                                  |
| Admin API client           | **PARTIAL**                              | Same-origin `/api/v1/admin/` client adds CSRF and permits only `x-admin-reauth-proof` as a custom header (`apps/admin/src/lib/api-client.ts:106-197`).                                                                                                                                                                                                                                                                                                                       | `Idempotency-Key` support must be deliberately added to the new client/contract.                                                               |
| Analytics                  | **VERIFIED / COPIER MISSING**            | Trader history/analytics and Admin read-only repeatable analytics exist (`apps/api/src/modules/trading/presentation/trading.controller.ts:172-201`; `apps/api/src/modules/admin-insights/admin-analytics.service.ts:467-540`).                                                                                                                                                                                                                                               | Reuse exact-string/chart conventions, not existing formulas, for copier metrics.                                                               |
| CI/deployment              | **VERIFIED SOURCE / RUNTIME UNVERIFIED** | CI defines frozen build, lint, typecheck, schema, unit/integration and terminal validation jobs; production Compose has migration/API/Engine/Worker/edge/observability, but no MT5/Windows/copier component (`.github/workflows/ci.yml`; `docker-compose.prod.yml`).                                                                                                                                                                                                         | Add independent Windows worker delivery, adapter compatibility, demo E2E, restore, and rollout gates.                                          |

## 4. Existing Reusable Infrastructure

### 4.1 Reuse directly

- Admin identity/session/TOTP flows and separate cookie audience.
- Closed permission catalog pattern and durable Admin permission rows.
- Origin/CSRF, safe envelopes, request IDs, rate limiting, reauth, reason dialogs, and session refresh.
- Append-only `admin_audit_events`, provided copier persistence writes required audit in the same transaction.
- UUID internal identities, public-ID separation, exact decimal utilities, PostgreSQL transactions, version columns, account-first lock order, and isolated database-test safeguards.
- Canonical internal symbol registry as the **source namespace**.
- Operational metrics, health-page patterns, worker heartbeats, alerts/runbook structure, and safe frontend loading/error/refresh behavior.
- Transactional intent-before-effect, lease, retry, stable command identity, and reconciliation patterns demonstrated by Friday close and challenge-completion workers.

### 4.2 Reuse by pattern, not by current data contract

- **Outbox:** use the atomic insert/lease pattern, but not the existing row's single `published_at` as a copier subscription.
- **Account events:** use monotonic per-account sequencing, but first create a complete typed trade event family. Existing events omit opening fills.
- **Engine serializer:** use the idea of serialized commands, but add database fencing and destination connection ownership.
- **Field encryption:** existing AES-256-GCM code proves a primitive, not complete broker-secret custody. Prefer a managed secret store and store only references in PostgreSQL.
- **Realtime:** use bounded/backpressure-aware design, but create an Admin-specific channel or polling resource.
- **Admin UI:** reuse `@propfirm/ui`, interaction states, exact strings, charts, and audit navigation; do not place the live-trading surface on trader routes.

### 4.3 Do not reuse as authority

- Internal simulated symbol contract/leverage values for MT5 sizing.
- `trade_executions.provider_reference` as an MT5 ticket; it is non-unique and currently stores command identity on closes.
- Trader realtime tickets for Admins.
- Redis as an execution ledger.
- Source trading account status as proof that a destination MT5 account may trade.
- A successful HTTP/EA/Python send as a confirmed broker fill.

## 5. Identified Technical Gaps

| Gap                                    | Classification                 | Required resolution before implementation                                                                                                                           |
| -------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete source trade event stream     | **MISSING**                    | Emit versioned opening, reduction/close, protection, and optionally pending lifecycle events atomically with source state.                                          |
| Multi-consumer delivery                | **MISSING**                    | Per-consumer/per-mapping inbox, delivery, checkpoint, and dead-letter state; no shared single `published_at`.                                                       |
| MT5 account/terminal adapter           | **MISSING**                    | Isolated worker, authenticated bridge, executor fencing, health, broker metadata, and reconciliation.                                                               |
| External credential custody            | **MISSING**                    | Managed secret references, scoped worker retrieval, rotation, revocation, access audit, and no browser/plaintext database exposure.                                 |
| Mapping and config history             | **MISSING**                    | Immutable config versions, lifecycle, activation approvals, duplicate/loop prevention, and evaluation/funded separation.                                            |
| Destination order/deal/position ledger | **MISSING**                    | Store account-qualified tickets/identifiers, requests, attempts, fills, costs, and authoritative snapshots.                                                         |
| Many-to-many attribution               | **MISSING**                    | Virtual allocation ledger, especially for shared netting positions.                                                                                                 |
| Destination idempotency                | **MISSING by broker contract** | Deterministic internal request identity plus reconcile-before-resend; no exactly-once claim.                                                                        |
| Destination risk policy                | **MISSING**                    | Founder-approved limits independent of Prop Venturas evaluation/funded rules.                                                                                       |
| Admin permissions/approvals            | **MISSING**                    | Copier read/manage/activate/emergency scopes, target-bound reauth, optional four-eyes governance.                                                                   |
| Admin UI and live updates              | **MISSING**                    | Separate private app and Admin-authorized status path.                                                                                                              |
| Copier analytics                       | **MISSING**                    | Exact definitions based on source events and broker-confirmed evidence.                                                                                             |
| Windows/terminal operations            | **MISSING**                    | Golden image, terminal pinning/update policy, process supervision, host isolation, backup/rebuild, and incident runbooks.                                           |
| Broker/legal authority                 | **UNVERIFIED**                 | Confirm broker terms, account ownership/authorization, copying and automation permissions, regional/legal/tax/compliance obligations, and institutional API access. |

## 6. Requirements and Feature Matrix

| Capability                               | Evaluation         | Funded             | Initial release recommendation                                         | Classification                |
| ---------------------------------------- | ------------------ | ------------------ | ---------------------------------------------------------------------- | ----------------------------- |
| Select exact source account              | Required           | Required           | Bind immutable `trading_accounts.id`; search by public ID/user context | **PROPOSED**                  |
| Separate policy/config                   | Required           | Required           | Independent mapping/config tables and filters; never infer parity      | **PROPOSED**                  |
| Destination account registration         | Required           | Required           | Demo-only first; verify login/server/mode/currency/permissions         | **PROPOSED**                  |
| One source → one destination             | Required           | Required           | First supported topology                                               | **PROPOSED**                  |
| One source → many destinations           | Desired            | Desired            | Fan out into independent requests and outcomes                         | **PROPOSED**                  |
| Many sources → one hedging destination   | Optional           | Optional           | Defer until allocation/ticket isolation is proven                      | **REQUIRES FOUNDER DECISION** |
| Many sources → one netting destination   | Optional/high risk | Optional/high risk | Prohibit initially                                                     | **REQUIRES FOUNDER DECISION** |
| Normal market copy                       | Required           | Required           | First execution mode                                                   | **PROPOSED**                  |
| Reverse market copy                      | Desired            | Desired            | Later gated phase after normal reconciliation                          | **PROPOSED**                  |
| Fixed lot / multiplier                   | Configurable       | Configurable       | First sizing modes                                                     | **PROPOSED**                  |
| Equity/balance proportional              | Configurable       | Configurable       | After reliable broker/account snapshots                                | **PROPOSED**                  |
| Risk-by-SL sizing                        | Configurable       | Configurable       | Fail closed without valid SL and broker tick/currency data             | **PROPOSED**                  |
| Initial and changed SL/TP                | Required           | Required           | Exclusive hedging positions first                                      | **PROPOSED**                  |
| Partial/full source closes               | Required           | Required           | Proportional allocation reduction with exact residual rules            | **PROPOSED**                  |
| Pending copy-on-execution                | Required           | Required           | Default initial policy                                                 | **PROPOSED**                  |
| Pending copy-on-placement                | Optional           | Optional           | Defer; source modification/expiry contracts are incomplete             | **REQUIRES FOUNDER DECISION** |
| Entry pause                              | Required           | Required           | Stop increases; continue required reductions/protection                | **PROPOSED**                  |
| Full freeze                              | Emergency only     | Emergency only     | Step-up/four-eyes with explicit residual-exposure warning              | **PROPOSED**                  |
| Disconnect without close                 | Required           | Required           | Default; preserve mapping and allocation history                       | **PROPOSED**                  |
| Explicit destination close               | Required           | Required           | Separate high-risk command, preview, reauth, audit, optional approval  | **PROPOSED**                  |
| Automatic close on source disable/expiry | Policy-specific    | Policy-specific    | No silent default                                                      | **REQUIRES FOUNDER DECISION** |
| Destination manual-change response       | Policy-specific    | Policy-specific    | Detect and quarantine by default                                       | **REQUIRES FOUNDER DECISION** |
| Live broker accounts                     | Potential          | Potential          | Blocked until demo, legal/broker, operational, and founder gates pass  | **REQUIRES FOUNDER DECISION** |

## 7. Recommended High-Level Architecture

### 7.1 Component model

```mermaid
flowchart LR
  subgraph Platform[Prop Venturas platform trust boundary: existing and proposed]
    SRC[Engine source transactions]
    API[NestJS API / Admin control plane]
    ADM[PROPOSED Private Copier Admin React app]
    PG[(PostgreSQL)]
    REDIS[(Redis: ephemeral security only)]
    SRC -->|PROPOSED atomic typed source event| PG
    ADM -->|Admin cookie + CSRF + reauth| API
    API --> PG
    API --> REDIS
  end

  subgraph Copier[Proposed copier execution domain]
    ORCH[Copier Orchestrator]
    RECON[Reconciliation and analytics]
    OBS[Metrics / alerts / incident queue]
    ORCH <--> PG
    RECON <--> PG
    ORCH --> OBS
    RECON --> OBS
  end

  subgraph WindowsPool[Isolated Windows MT5 worker pool]
    GW1[Gateway worker A\nlocal durable spool + mTLS]
    T1[MT5 terminal A + MQL5 EA]
    GW2[Gateway worker B\nlocal durable spool + mTLS]
    T2[MT5 terminal B + MQL5 EA]
    GW1 <--> T1
    GW2 <--> T2
  end

  B1[(Broker/server A)]
  B2[(Broker/server B)]
  PG -->|leased, fenced command| ORCH
  ORCH <-->|outbound authenticated session| GW1
  ORCH <-->|outbound authenticated session| GW2
  T1 <--> B1
  T2 <--> B2
  GW1 -->|events + snapshots + history| RECON
  GW2 -->|events + snapshots + history| RECON
```

### 7.2 Responsibility boundaries

| Component                  | Owns                                                                                                   | Must not own                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| Private Copier Admin app   | Navigation, validated forms, status views, explicit confirmations, exact display                       | Credentials, risk math, broker commands, permission decisions                            |
| Existing API copier module | Admin auth/permissions, configuration commands, approvals, audit, read APIs                            | Terminal sessions or direct broker calls                                                 |
| Source Engine persistence  | Atomic canonical source events with source state                                                       | Destination eligibility or broker outcomes                                               |
| Copier Orchestrator        | Mapping evaluation, transforms, risk checks, request state, destination serialization/fencing          | Secret display, fabricated broker success, source rule mutation                          |
| MT5 gateway worker         | Exactly one active executor per account, terminal identity verification, send/observe/snapshot/history | Business eligibility, cross-account sizing policy, silent retries after ambiguity        |
| MQL5 EA                    | Short event capture and terminal-native order operations                                               | Slow network calls inside `OnTradeTransaction`, central truth, long-term queue retention |
| Reconciler                 | Compare intended ledger with authoritative orders/deals/positions/history; resolve or raise incidents  | Guess that an API error means an empty account                                           |
| PostgreSQL                 | Durable source event, mapping, request, attempt, allocation, observation, audit, checkpoint truth      | Plaintext broker passwords                                                               |

### 7.3 Deployment recommendation

- **Control plane:** existing Linux/Node deployment domain, with a separately deployable `apps/copier-admin` and a new `apps/copier` orchestrator. The API remains the only browser-accessible backend.
- **Execution plane:** dedicated Windows VM/service pool. One MT5 terminal installation/data directory and one active executor per destination account. Do not switch accounts in a concurrent worker. A standby may trade only after the former worker's hard execution lease has expired, its process/host/broker egress is positively isolated, and broker state is reconciled; a database epoch alone cannot fence the old terminal.
- **Network:** worker initiates outbound mTLS to the orchestrator gateway; no public terminal management port. Private Admin access should require an identity-aware proxy/VPN plus the existing Admin login.
- **Storage:** same PostgreSQL cluster may be used initially so source event insertion remains atomic, but copier tables should have explicit least-privilege roles and retention. Windows workers do not receive database credentials.
- **Isolation:** demo and live use separate worker pools, secret namespaces, certificates, network policy, visible UI banners, and release approvals. A demo connection cannot be edited into `LIVE`.

### 7.4 Why not place MT5 in the API or Engine?

- The API owns human identity/business commands; terminal blocking, broker reconnects, and Windows lifecycle would expand its blast radius.
- The Engine owns simulated execution and `SINGLE` source account authority; external broker uncertainty and many destinations have different scaling and recovery semantics.
- Terminal workers need per-account isolation, OS-specific operations, credentials, and broker-authoritative reconciliation.
- A dedicated orchestrator can be paused or replaced without changing source settlement or trader access.

## 8. Alternative MT5 Integration Approaches

| Approach                                         | Infrastructure / compatibility                                                                                                              | Latency, events, and feedback                                                                                                                                                                                 | Scale / reliability / recovery                                                                                                      | Credential, broker, and license issues                                                                                                                 | Operational cost                                                                                        | Recommendation                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| MQL5 EA + secure bridge                          | Terminal-local EA; Windows native. Official Linux installation uses Wine. A bridge/spool is needed for service communication.               | Low-latency terminal event capture, but one request creates many events; arrival priority is not guaranteed; its queue has 1,024 entries and slow handlers can be superseded. Broker latency still dominates. | Isolate terminal/account. Keep handler short; reconcile snapshots/history independently after gaps/restart.                         | Terminal stores account context; broker must permit EAs/copying; EA trading permissions and allowed network endpoints must be controlled.              | Moderate-to-high per-account terminal/Windows operations and bridge maintenance.                        | **Preferred execution/event adapter** inside the hybrid.              |
| Official `MetaTrader5` Python package            | Official package communicates by IPC directly with an MT5 terminal and `initialize` targets a terminal executable. It is not terminal-free. | Send/query latency includes IPC; documented polling/query/send functions have no documented Python equivalent of `OnTradeTransaction`, so detection latency depends on polling/reconciliation.                | Good for prototypes, supervision, metadata, and reconciliation. Per-terminal isolation and restart/history recovery still required. | Broker must permit external API trading; login/password/server may reuse saved terminal state if omitted; explicit identity verification is mandatory. | Low prototype cost, but a production terminal fleet retains most Windows/operational cost.              | Prototype or reconciliation helper; not sole production event source. |
| Authorized Manager/Web/Gateway/Server API        | Broker/MetaTrader institutional infrastructure and commercial entitlement; exact OS/SDK constraints depend on granted package.              | Latency and feedback depend on the licensed API contract; public product material provides no usable execution SLO/replay guarantee for this account-holder use case.                                         | Could remove terminal fleet and improve scale/recovery if the granted API supports required operations and history.                 | Licensing, broker approval, SDK, permissions, audit, rate limits, data rights, and support terms must be confirmed in writing.                         | Potentially high license/integration cost but lower per-account terminal operations; currently unknown. | Adapter option only after written access and capability proof.        |
| Hybrid control plane + isolated terminal workers | Existing TypeScript/PostgreSQL control plane; Windows terminal pool; MQL5 EA plus local bridge; optional Python reconciliation.             | Fast terminal events plus authoritative periodic orders/deals/positions/history; central persistence adds deliberate correctness latency.                                                                     | Clear failure domains, durable central intent, local spool, replaceable adapter, and horizontal scale by destination account.       | Strongest secret isolation if workers retrieve scoped credentials and never return them; still subject to every broker's automation terms.             | Highest initial engineering/operations cost, justified by audit/recovery safety; measure before scale.  | **Recommended.**                                                      |

Primary MetaQuotes evidence:

- [`OnTradeTransaction`](https://www.mql5.com/en/docs/event_handlers/ontradetransaction) documents multi-stage events, non-guaranteed arrival priority, mutable state during handling, and the 1,024-entry queue.
- [`OrderSendAsync`](https://www.mql5.com/en/docs/trading/ordersendasync) states that `true`/`TRADE_RETCODE_PLACED` proves only sending, not server receipt or acceptance.
- [Python Integration](https://www.mql5.com/en/docs/python_metatrader5) states that the package uses interprocess communication with the terminal.
- [`initialize`](https://www.mql5.com/en/docs/python_metatrader5/mt5initialize_py) accepts a terminal executable path, login, password, server, timeout, and portable mode.
- [Account properties](https://www.mql5.com/en/docs/constants/environment_state/accountinformation) distinguish demo/real, trade permission, EA permission, leverage, FIFO, and netting/hedging margin modes.
- [Symbol properties](https://www.mql5.com/en/docs/constants/environment_state/marketinfoconstants) define trade/order/filling modes, stop/freeze levels, tick/contract data, and lot min/max/step/limit.
- [Trade server return codes](https://www.mql5.com/en/docs/constants/errorswarnings/enum_trade_return_codes) distinguish placed, done, partial, timeout, price, quote, stop, volume, market, money, throttling, and permission outcomes.
- [MetaTrader for Brokers](https://www.metatrader5.com/en/brokers) describes Manager, Web, Gateway, Server, and Report APIs and commercial license variants; it does not prove Prop Venturas is entitled to them.
- [Official Linux installation](https://www.metatrader5.com/en/terminal/help/start_advanced/install_linux) runs the Windows platform through Wine. Windows-first is therefore a conservative operational recommendation, not a claim that Wine is impossible.

## 9. Evaluation Copier Design

### 9.1 Source identity and eligibility

**PROPOSED:** an Evaluation mapping stores all of the following at activation:

- `source_trading_account_id` referencing `trading_accounts.id` with purpose `CHALLENGE`;
- challenge, phase, and phase-attempt IDs resolved by joins, not copied from a browser assertion;
- source public account ID for display;
- rule snapshot/version and mapping config version;
- exact activation eligibility evidence and approving Admin actor(s).

Activation must fail closed unless the concrete phase attempt and trading account are in founder-approved eligible states. Every new-exposure event rechecks the current source account and mapping state. A source reduction/close remains processable after the account leaves ACTIVE when it corresponds to an already copied allocation.

An evaluation reset creates a new phase attempt/trading account relationship. The old mapping remains historical and does not silently follow the user, public number, new attempt, or future funded account.

By default, first activation is **future-only**. In the same transaction that activates the mapping, lock the source trading account, capture `activation_after_source_sequence`, and snapshot currently open source positions as `PREEXISTING_UNCOPIED`. Only later source events are eligible. Protection/close events for pre-existing uncopied positions are visible no-ops. Copying already-open positions is a separate high-risk bootstrap workflow and founder decision, with an atomic snapshot/event boundary, freshness and price-deviation checks, per-position preview, and explicit approval.

### 9.2 Evaluation policy boundary

Current product text about “copy trading allowed” concerns a trader consuming outside signals in their own Prop Venturas account and expressly distinguishes cross-person internal copying (`docs/01-product/evaluation-rules.md:17-22`). It does **not** authorize Prop Venturas to route an evaluation trader’s activity to an external real-money account. Evaluation copier eligibility, trader terms/consent, proprietary strategy rights, fraud-monitoring implications, and whether copied performance affects any internal review are **REQUIRES FOUNDER DECISION** plus legal review.

### 9.3 Evaluation controls and analytics

- Dedicated Evaluation list/filter; never infer from user ownership alone.
- Per-mapping activation, `ENTRY_PAUSED`, `FULL_PAUSED`, resume, disconnect, and retire.
- Independent sizing, normal/reverse mode, symbol map, deviation, freshness, exposure, and concurrency controls.
- Source account terminal state, phase attempt status, pending review/reset, risk hold, and billing/session evidence shown separately from destination health.
- Metrics filtered by evaluation phase/attempt and mapping config version. Reset attempts are not merged unless the report explicitly groups them.

## 10. Funded Copier Design

### 10.1 Source identity and eligibility

**PROPOSED:** a Funded mapping references the concrete `FUNDED` trading account and current `funded_account_instances` row. It also snapshots the funded account ID, instance number, mode, and config version for audit. A passed evaluation is not a funded source; funded activation creates a new trading account/instance.

New destination exposure must recheck both trading-account and funded-instance/account states. Existing destination allocations need an explicit policy when the source becomes `PAYOUT_LOCKED`, `HELD`, `FAILED`, `RESET_PENDING`, `CLOSED`, or inactive; those states must not be collapsed into one behavior.

### 10.2 Funded-specific concerns

- Source news, Friday, breach, inactivity, payout, reset, and static-risk behavior stays authoritative only for the simulated source.
- Source system closures are copied as reductions with their provenance. If MT5 cannot close, the source still completes independently; the destination becomes a high-severity unresolved exposure incident.
- Destination leverage, stop-out, margin, loss, exposure, and capital policy are separate. A source account being within funded rules does not prove the external account is safe.
- Payout locks and review states do not automatically authorize or forbid external positions without a founder policy.
- A funded reset/new instance never inherits an old mapping automatically.

### 10.3 Evaluation/funded isolation

Use a common technical engine but enforce phase in data and policy:

- immutable `source_category` on each config version;
- category-specific activation validators;
- category-scoped permissions/views/metrics and default policies;
- no query that treats `user_id` as authorization to switch source accounts;
- a mismatch between stored category and current durable purpose quarantines the mapping.

## 11. Many-to-Many Account Mapping

### 11.1 Supported relationship model

`trade_copy_mappings` is the configuration edge between one source trading account and one MT5 connection. Multiple edges create all required topologies:

| Topology                                     | Model                                         | Correctness requirement                                                                                                           |
| -------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| One source → one destination                 | One mapping edge                              | Baseline; still needs allocation ledger and replay safety.                                                                        |
| One source → many destinations               | Multiple edges from source                    | Every destination has independent request/result state; one failure never rolls back another.                                     |
| Many sources → one hedging destination       | Multiple edges to connection                  | Each source allocation must resolve to an exact destination position identifier/ticket; close by position, never by symbol alone. |
| Many sources → one netting destination       | Multiple edges to connection+symbol portfolio | Maintain a virtual signed allocation ledger and reconcile aggregate desired vs actual net exposure.                               |
| Many-to-many                                 | Combination                                   | Partition, serialize, risk-check, reconcile, and report independently per destination.                                            |
| One source/destination with multiple configs | Multiple named mapping slots                  | Require distinct stable slot IDs and reject identical active configuration fingerprints.                                          |

### 11.2 Duplicate and loop prevention

- Give every mapping a stable UUID and immutable `mapping_slot`/display name.
- Compute a canonical config fingerprint over source, destination, mode, sizing, symbol set, pending policy, and active version. Reject an identical active fingerprint; allow intentionally different mappings only after an explicit warning/approval.
- Enforce one-way origin `PROP_VENTURAS`. MT5 observations are acknowledgments/reconciliation data, never new source events.
- Include `origin_system`, source event ID, mapping ID, request ID, and bounded origin chain in commands. Reject a command whose destination connection appears in its origin chain.
- Use an EA magic number plus compact correlation marker for discovery, but never rely on comments alone: brokers may truncate/change them.
- Prevent two active orchestrator owners or two active worker executors for the same destination connection with a monotonically increasing fencing epoch.

### 11.3 Hedging destination attribution

For hedging accounts, one source position/allocation should open a distinct destination position when the broker permits it. Persist both:

- `POSITION_IDENTIFIER`, the durable lifecycle identity; and
- current position ticket, which may change because of broker service operations.

Orders and deals remain separate evidence. A source close resolves its allocation to the exact destination position; symbol-only selection is forbidden because MetaQuotes documents that symbol selection on a hedging account may select the lowest-ticket position.

### 11.4 Netting destination attribution

For a destination connection and symbol, let each source allocation have signed desired volume `aᵢ` (`BUY > 0`, `SELL < 0`). Under a destination+symbol lock:

```text
desired_net = round_toward_zero_to_broker_step(sum(aᵢ))
actual_net  = signed broker-confirmed open position volume
delta       = desired_net - actual_net
```

Only `delta` is externally traded. A source BUY close can therefore require a destination SELL, no trade, a close, or a net reversal depending on other allocations. A broker deal is allocated back to virtual source legs using a founder-approved deterministic policy; the ledger never pretends one source position owns the consolidated broker position.

A virtual source **reduction can increase real broker exposure**. With allocations `+1.00` and `-0.40`, actual net exposure is `+0.60`; closing the `-0.40` source allocation requires buying `0.40`, increasing the broker position to `+1.00`. Therefore “source close” is not automatically risk-reducing at the net broker portfolio. Every delta is classified against actual pre/post gross/net exposure, margin, zero crossing, and reversal. An entry halt or risk cap may block that delta and create a founder-policy incident rather than grant an exit bypass.

```mermaid
flowchart LR
  S1[Source A allocation +1.00] --> V[Virtual allocation ledger]
  S2[Source B allocation -0.40] --> V
  S3[Source C allocation +0.25] --> V
  V --> N[Desired net +0.85]
  B[Broker actual +0.60] --> D[Delta +0.25]
  N --> D
  D --> O[One destination BUY 0.25 request]
  O --> L[Deal allocation and reconciliation]
```

**Critical limitation:** a netting account has one position-level SL/TP per symbol. Independent source protections conflict. Phase 1 should reject shared-source netting, and probably all netting destinations, until the founder chooses among:

1. prohibit multiple allocations per destination symbol;
2. maintain software-virtual stops and leave/derive one aggregate broker stop;
3. choose the most conservative aggregate stop; or
4. accept lossy protection semantics.

Options 2–4 materially change risk and require redundant price/session authority, incident behavior, and explicit approval.

### 11.5 Removal and disconnection

- Deleting an active mapping is prohibited. It may be `RETIRED` only after allocations are terminal or explicitly transferred to an unmanaged residual state.
- `DISCONNECT` never closes positions by itself. It stops command delivery and preserves ledger/audit history.
- Destination closure is a separate previewed command naming exact affected allocations/positions, expected versions, estimated exposure, actor, reason, and approval.
- A credential revocation does not erase the connection or its history.

## 12. Normal and Reverse Copying Logic

### 12.1 Canonical transformation order

For every eligible source event:

1. Resolve exact source account, event sequence, entity/version, and active mapping version.
2. Translate canonical source symbol to the verified destination symbol.
3. Choose destination side: same for `NORMAL`, opposite for `REVERSE`.
4. Calculate exact target volume from the configured sizing mode.
5. Round **toward lower absolute exposure** to broker volume step; never round up silently.
6. Calculate destination SL/TP from a declared transformation policy.
7. Validate account/terminal permissions, trade/order/filling mode, market session, quote freshness/deviation, stop/freeze levels, margin, and destination risk limits.
8. Persist a deterministic request and allocation revision before dispatch.

### 12.1.1 Configuration activation boundary

- Activating config version `N` records an atomic `effective_after_source_sequence` while holding the source account/mapping lock.
- Each source event selects exactly one config version by that watermark. A historical event cannot become a new open merely because a later config exists.
- Already planned/dispatched requests remain on their original config version.
- Existing allocations remain pinned to the config/spec/protection policy that opened them for reductions and protection changes. A new config governs new allocations only.
- Resizing, reversing, remapping, or migrating an existing allocation is a separate previewed operation with its own source event/action identity and approval; config activation alone never trades.
- Backlog recovery evaluates the config that was effective for each event, not the newest config.

### 12.2 Side and protection formulas

Let source side sign `s = +1` for BUY and `-1` for SELL. Destination sign is `d = s` for normal copy and `d = -s` for reverse copy.

For a same-instrument **signed point-offset** policy:

```text
source_sl_offset_ticks = s * (source_sl - source_entry) / source_tick_size
source_tp_offset_ticks = s * (source_tp - source_entry) / source_tick_size
destination_sl = destination_entry + d * source_sl_offset_ticks * destination_tick_size
destination_tp = destination_entry + d * source_tp_offset_ticks * destination_tick_size
```

For a conventional protective SL, `source_sl_offset_ticks` is negative; a breakeven SL is zero; a profitable trailing SL is positive. Preserving the sign keeps the same economic side of entry in both normal and reverse mode. Apply only when the source level is valid for its source side and declared policy. Missing source protection remains missing unless the independent destination risk policy requires a broker-side emergency stop. Normalize to destination tick size; then validate against current executable bid/ask, broker stop/freeze distances, and position side. If a signed transform is currently invalid or would loosen known destination protection, reject/quarantine it rather than taking an absolute value or silently moving the level.

Other allowable policies, each versioned and founder-selected, are:

- percentage distance from source entry applied to destination entry;
- fixed destination points;
- risk-multiple based on a destination cash-risk budget; or
- destination-independent fixed SL/TP rules.

Blindly copying source absolute SL/TP prices is forbidden, particularly in reverse mode or across broker symbol aliases/specifications.

### 12.3 Reverse example

Source EURUSD BUY fills at `1.10000`, with SL `1.09500` and TP `1.11000`. A reverse destination SELL fills at `1.10020`. With identical tick scale:

- adverse distance = `0.00500`, so destination SELL SL = `1.10520`;
- favorable distance = `0.01000`, so destination SELL TP = `1.09020`.

A later source partial close closes the same proportion of the reverse SELL allocation. A complete source close closes the exact remaining reverse allocation. A source SL fill is still a **source close reason**; it does not mean the destination SELL should use the source BUY SL price.

### 12.4 Protection changes

- Recompute the signed offset against source entry evidence and destination allocation entry policy. Use the current executable market only to validate whether the resulting protection is legal and non-loosening, unless the chosen policy explicitly defines a market-relative transform.
- A source removal generates a destination removal request only when the mapping exclusively controls that broker protection. Shared/netted conflicts become incidents or virtual-protection updates.
- Maintain monotonically increasing source position version and protection revision. A stale change cannot overwrite a newer destination intent.
- Coalesce only unsent superseded changes. Once a request might have reached MT5, reconcile before applying the newest revision.

### 12.5 Partial close rounding

For source volume before close `S_before`, closed volume `S_close`, and current destination allocation `D_before`:

```text
ratio = S_close / S_before
unrounded_destination_close = D_before * ratio
destination_close = round_down_to_step(unrounded_destination_close)
```

Persist cumulative intended and confirmed closed volume. Never let cumulative target close exceed confirmed allocation. On final source close, attempt to close all residual destination allocation; if residual is below broker minimum/step, apply the founder-approved dust policy and raise visibility rather than pretending it closed.

## 13. Complete Trade Lifecycle and SL/TP Synchronization

### 13.1 Source-to-destination lifecycle

| Source operation                    | Canonical event needed                                                                                   | Destination behavior                                                                                          | Important failure rule                                                                                                   |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| MARKET BUY/SELL fill                | `POSITION_OPENED` with account/order/execution/position IDs, full execution evidence, sequence, versions | Transform and create destination market request                                                               | Expired/stale entry never opens after reconnect without explicit catch-up policy.                                        |
| Additional source exposure          | `POSITION_OPENED` or future `POSITION_INCREASED`                                                         | New hedging allocation or net desired-volume change                                                           | Current source creates separate positions; do not invent an increase event today.                                        |
| Initial SL/TP                       | Included in opened event plus mapping policy version                                                     | Submit atomically with open when broker permits; otherwise tracked follow-up before mapping becomes healthy   | A filled unprotected position is a visible risk incident.                                                                |
| SL/TP set/change/remove             | `POSITION_PROTECTION_CHANGED` with old/new values and source position version                            | Versioned transform and modify exact destination position/allocation                                          | Reconcile `ACK_UNKNOWN`; stale revision cannot win.                                                                      |
| Source partial close                | `POSITION_REDUCED`/settlement with exact closed/remaining volume and reason                              | Proportional allocation reduction                                                                             | Use actual broker deals; never assume requested equals filled.                                                           |
| Source full close                   | `POSITION_CLOSED`/settlement                                                                             | Set target allocation to zero, cancel/reconcile any opening remainder, and close every confirmed or late fill | Exit obligation does not expire; allocation is not closed until opening lineage is terminal and broker exposure is flat. |
| Source SL/TP close                  | Settlement with source reason                                                                            | Same close mechanics; retain reason for analytics                                                             | Do not copy old protection price as the destination fill price.                                                          |
| System breach/news/Friday close     | Settlement with system reason                                                                            | Priority reduction; independent destination risk containment                                                  | Source completion cannot be rolled back by destination failure.                                                          |
| Source disable/expiry without close | Lifecycle event                                                                                          | Stop new entries; existing allocation behavior is founder policy                                              | Never silently close or abandon.                                                                                         |
| Destination manual trade/change     | MT5 transaction/snapshot discrepancy                                                                     | Restore, adopt, quarantine, or alert according to policy                                                      | Default recommendation: quarantine entries and require operator resolution.                                              |

### 13.2 Opening/close race barrier

A later source reduction/close supersedes destination exposure still being opened:

1. Atomically set the allocation's target volume to the new lower value (zero for a full close) and enter `REDUCTION_BARRIER`.
2. Cancel any never-dispatched opening request. For a submitted/placed order, request cancellation of the unfilled remainder when supported and reconcile it.
3. Keep the original open request, all attempts, and broker order nonterminal until definitive broker evidence says no further fill can occur.
4. Every fill observed after the source close is attached to the allocation and immediately creates/extends the durable reduction obligation; it is never ignored as “late.”
5. Mark the reduction complete only when all related opening attempts/orders are terminal, the full relevant history window is reconciled, and confirmed allocation exposure equals target.

This barrier applies to `ACK_UNKNOWN`, delayed, partial, cancellation/fill races, and terminal restart. A close of the currently known volume alone is insufficient.

### 13.3 Normal execution sequence

```mermaid
sequenceDiagram
  participant E as Source Engine transaction
  participant D as PostgreSQL
  participant C as Copier Orchestrator
  participant R as Gateway ingress / reconciler
  participant G as Fenced MT5 Gateway
  participant T as MT5 Terminal/EA
  participant B as Broker server

  E->>D: Persist fill + typed source event atomically
  C->>D: Claim event/mapping delivery
  C->>D: Persist transformed request + allocation revision
  C->>G: Signed command(commandId, epoch, expiry, payload hash)
  G->>G: Deduplicate and spool before send
  G->>T: Order check/send
  T->>B: Trade request
  T-->>G: immediate send/result observation
  G->>R: Upload attempt observation (PLACED is not fill)
  R->>D: Persist deduplicated observation
  B-->>T: order/deal/position transactions
  T-->>G: OnTradeTransaction events
  G->>R: Upload normalized broker observations
  R->>D: Persist deduplicated broker facts
  G->>T: Query orders/deals/positions/history
  T->>B: Read authoritative broker state/history
  G->>R: Upload complete reconciliation snapshot
  R->>D: Persist snapshot and discrepancies
  C->>D: Set FILLED/PARTIAL/FAILED/UNKNOWN and allocation actuals
```

### 13.4 Pending orders

**Recommended initial policy: copy on source execution.** A source LIMIT/STOP creates no MT5 pending order. When the source actually fills, the destination receives a market request subject to freshness, deviation, market, and risk checks. This avoids divergent trigger prices and unsupported source modification/expiry behavior but may increase slippage.

**Optional future copy-on-placement** requires all of the following before enablement:

- typed placement, modification, cancellation, expiration, trigger, and fill events;
- destination order ticket mapping and allowed order/filling/expiration modes;
- broker-specific stop/freeze validation;
- explicit source-vs-destination trigger divergence policy;
- cancellation racing a trigger, partial fills, and gap/reconnect recovery tests;
- decision whether a destination trigger before the source creates an unauthorized allocation and how it is contained.

Pending placement copying is **REQUIRES FOUNDER DECISION** and should be independently enabled per Evaluation/Funded config.

### 13.5 Destination-side independent activity

Every reconciliation classifies broker orders/deals/positions as:

- `MANAGED_MATCHED` — reconciles to a known request/allocation;
- `MANAGED_DIVERGED` — known origin but volume/protection/state differs;
- `UNMANAGED` — no copier origin evidence;
- `MISSING_EXPECTED` — ledger expects broker state that is absent; or
- `UNKNOWN_ORIGIN` — correlation is ambiguous.

No unmanaged activity is deleted or overwritten automatically by default. New copied exposure pauses on a material discrepancy; risk-reducing obligations and operator visibility remain active.

A destination SL/TP, broker stop-out, or other broker-side automatic close is not classified as manual interference. It produces `DESTINATION_EXITED_INDEPENDENT`, sets that allocation's effective target to zero, and prevents the desired-vs-actual controller from reopening it. The mapping pauses new entries by default and raises an incident while the source remains open. Later source protection changes are recorded no-ops and a later source close reconciles as already flat. Automatic re-entry after an independent destination exit is **REQUIRES FOUNDER DECISION** and is not recommended for the first release.

## 14. Execution Guarantees, Retry and Reconciliation

### 14.1 Achievable guarantees

| Boundary                    | Guarantee                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Source state + source event | Atomic in one PostgreSQL transaction after required source changes are implemented.                          |
| Event → mapping delivery    | At-least-once with unique `(source_event_id,mapping_id,config_version,action)` deduplication.                |
| Request planning            | Exactly one durable request identity per deterministic action; replays return the same record.               |
| Orchestrator → worker       | At-least-once transport, worker deduplication, lease/fencing epoch, expiration.                              |
| Worker → MT5/broker         | **Not exactly once.** Submission may be ambiguous; broker state is authoritative.                            |
| Observations                | Deduplicated by connection plus account-qualified order/deal/position identity and observation version/hash. |
| Recovery                    | Snapshot/history reconciliation plus source sequence gap detection before new exposure resumes.              |

### 14.2 Request state machine

```mermaid
stateDiagram-v2
  [*] --> PLANNED
  PLANNED --> DISPATCHABLE: validations pass
  PLANNED --> SKIPPED: ineligible/policy
  PLANNED --> FAILED_FINAL: invalid configuration
  DISPATCHABLE --> LEASED
  LEASED --> SUBMITTING
  SUBMITTING --> PLACED: broker accepted order, not necessarily filled
  SUBMITTING --> ACK_UNKNOWN: timeout/crash/connection loss
  SUBMITTING --> FAILED_RETRYABLE: definitive transient rejection
  SUBMITTING --> FAILED_FINAL: definitive non-retryable rejection
  PLACED --> PARTIALLY_FILLED
  PLACED --> FILLED
  PARTIALLY_FILLED --> PARTIALLY_FILLED
  PARTIALLY_FILLED --> FILLED
  PARTIALLY_FILLED --> CANCELLED_REMAINDER
  ACK_UNKNOWN --> RECONCILING
  FAILED_RETRYABLE --> RECONCILING
  RECONCILING --> PLACED: matching order found
  RECONCILING --> PARTIALLY_FILLED: matching deals found
  RECONCILING --> FILLED: complete evidence
  RECONCILING --> DISPATCHABLE: definitive no-effect/no-late-effect proof and retry allowed
  RECONCILING --> MANUAL_REVIEW: ambiguity persists
  MANUAL_REVIEW --> RECONCILING: operator requests refresh
```

`TRADE_RETCODE_PLACED`, `DONE`, and `DONE_PARTIAL` remain distinct observations. A return code is interpreted with current orders, deals, positions, request semantics, and terminal/broker state. “Retry every non-DONE result” is forbidden.

### 14.3 Ordering and concurrency

- Source events carry `source_account_sequence`, source entity ID, entity version, and occurred/committed time.
- A missing sequence pauses new exposure for that source and triggers source snapshot/event backfill. Later reductions may be applied only when allocation lineage makes them unambiguous.
- Serialize source transformation by mapping and external commands by destination connection; additionally serialize netting portfolios by `(connection,symbol)`.
- Before persisting a dispatchable request, atomically reserve its worst-case exposure/loss/margin across every applicable connection, symbol, mapping, source, category, and global scope. Working, partial, placed, and unknown requests retain reservations until authoritative terminal evidence releases or adjusts them.
- Store a database ownership row with lease, owner, and monotonic fencing epoch. The worker refuses commands with an older epoch, but epoch fencing alone cannot stop an isolated old terminal that still has broker connectivity.
- Give each worker a short-lived signed execution lease and require a local fail-stop when renewal is lost. Immediately before every MT5 send, the worker rechecks lease expiry, connection identity, command expiry, and epoch using a monotonic local deadline.
- Before a standby trades, positively isolate the old executor at the process/host/network egress boundary, wait through the old execution lease, and reconcile broker state. If old-executor isolation cannot be proven, **do not enable takeover trading**. Secret-reference revocation alone does not terminate an already authenticated terminal session.
- Use expected mapping/config/allocation versions on every transition.
- Lock in a documented order: destination connection → destination symbol portfolio → mapping/allocation → request/attempt. Never invert it.

### 14.4 Ambiguous submission protocol

1. Persist request and attempt before send.
2. Worker spools the exact command locally before calling MT5.
3. If process/transport outcome is uncertain, mark `ACK_UNKNOWN`; do not issue a new command ID.
4. Query active orders, positions, order history, and deal history over an overlapping time window. Deduplicate by account-qualified tickets/position identifier and correlate magic/comment/request evidence plus exact command parameters/time.
5. If a unique effect exists, attach it to the original request.
6. A single empty snapshot/history query is **not** proof of no effect: the original asynchronous request may still arrive or execute later. Automatic retry is allowed only when the adapter has definitive pre-send failure/nonexecution evidence or an authoritative terminal/broker terminal result that excludes any later effect for that request.
7. Otherwise keep `ACK_UNKNOWN`, retain worst-case risk reservation, halt conflicting new exposure, and require operator resolution. Even an operator retry is a new numbered attempt under the same logical request and must acknowledge late-effect risk.

MetaQuotes documents terminal `request_id` as correlation in terminal memory, not a durable broker idempotency key. It is useful evidence, not the sole identity.

### 14.5 Reconnect and stale-event policy

- Reconnect order: verify terminal/account identity → permissions/mode → load local spool → collect active orders/positions → overlap history → reconcile all `UNKNOWN`/open requests → close source sequence gaps → process reductions/protection → consider fresh entries.
- New opening events carry `latest_dispatch_at`. After that instant they become `SKIPPED_STALE` unless an operator explicitly authorizes catch-up.
- Close/cancel/risk-reducing obligations do not expire; they remain pending until executed, rendered impossible, or explicitly transferred to manual responsibility.
- Resume is prohibited while account identity, executor fencing, broker snapshot, unresolved unknowns, or material discrepancies are incomplete.

### 14.6 Reconciliation schedule and triggers

Run reconciliation on worker start/reconnect, after every ambiguous result, after any observed manual change, before resume, periodically while healthy, and on operator request. Faster checks may be event-driven; a slower full history overlap provides independent repair. Empty results accompanied by API errors are failures, not “no positions.”

## 15. Position Sizing and Risk Controls

### 15.1 Sizing modes

All inputs and results are canonical decimal strings. Configuration is immutable per version.

| Mode                 | Formula sketch                                                                                         | Required evidence                                                                          | Failure behavior                         |
| -------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Fixed lot            | `target = configured_lots`                                                                             | Broker lot min/max/step/limit                                                              | Reject/skip if invalid; never round up.  |
| Lot multiplier       | `target = source_volume × multiplier × contract_adjustment`                                            | Source/destination contract units and map                                                  | Fail closed if units cannot be compared. |
| Equity proportional  | `target = source_volume × destination_equity / source_reference_equity × multiplier × unit_adjustment` | Fresh authoritative equities and FX/unit data                                              | No stale/null/zero fallback.             |
| Balance proportional | Same using closed balances                                                                             | Fresh balances and FX/unit data                                                            | No stale/null/zero fallback.             |
| Risk by SL           | `target_cash_risk / cash_loss_per_lot_at_SL`                                                           | Valid SL, tick size/value, contract, currencies/conversions, commission/slippage allowance | Not available without complete evidence. |

`contract_adjustment` is not assumed to be 1 simply because symbols look the same. Destination metadata is read from MT5/broker and versioned.

### 15.2 Rounding and bounds

- Quantize volume toward zero to `SYMBOL_VOLUME_STEP`.
- If result is below `SYMBOL_VOLUME_MIN`, use the founder-selected policy: skip, accumulate dust, or explicit minimum-lot override. Minimum-lot override increases risk and is not recommended.
- If above request/account/symbol maximum, reject by default. Splitting requires explicit policy and cumulative fill tracking.
- Validate `SYMBOL_VOLUME_LIMIT`, maximum concurrent positions/orders, margin, free margin, filling/order mode, FIFO, and account hedging permission immediately before send.
- Never convert exact values through JavaScript `number` for a decision.

### 15.3 Durable risk reservations

Pretrade checks without reservations race across destinations and orchestrator instances. In one database transaction, acquire risk-scope locks in a fixed order, read broker-confirmed exposure plus all active reservations, evaluate limits, create the logical request, and insert a worst-case reservation. Reservation fields include exact volume/notional, margin, cash loss where knowable, direction, scope keys, request/config/spec versions, and state.

- `PLANNED`, `LEASED`, `SUBMITTING`, `PLACED`, `PARTIALLY_FILLED`, and `ACK_UNKNOWN` retain worst-case outstanding reservation, adjusted only by broker-confirmed fills/cancellations.
- A definitive rejection/no-effect terminal outcome releases it atomically with request transition.
- An unknown outcome never releases capacity merely because a lease expired.
- Global/category/source limits aggregate reservations across different destination connections; per-connection serialization alone is insufficient.
- For netting, classify the actual broker delta. A virtual allocation close that increases gross/net broker risk consumes reservation and can be blocked by entry halt/risk limits.

### 15.4 Independent destination risk envelope

**REQUIRES FOUNDER DECISION:** numerical limits. The architecture supports, but does not invent:

- max lots/notional per request, mapping, source trader, symbol, destination, category, and global system;
- max gross and net exposure;
- max concurrent managed positions/orders;
- max daily/rolling realized and unrealized loss;
- destination drawdown/circuit breakers;
- max spread, slippage/deviation, latency, backlog age, and stale entry age;
- permitted symbols, sessions, brokers/servers, account types, and normal/reverse modes;
- minimum protective-stop requirements;
- margin/free-margin/stop-out buffers;
- connection-error/reconciliation-mismatch thresholds.

Breaching a limit halts new exposure at the narrowest safe scope, keeps reduction/reconciliation active, records the exact evidence, alerts operators, and requires approved recovery.

### 15.5 Source rules remain separate

Evaluation/funded drawdown, news, Friday, billing, inactivity, qualification, payout, and breach rules continue to govern only the simulated Prop Venturas account. Copier risk controls neither weaken nor extend those rules. Conversely, a source action allowed by Prop Venturas is not automatically allowed by the broker, account, law, or destination risk envelope.

## 16. Proposed Database Schema

### 16.1 Schema rules

All entities below are **PROPOSED**. No migration is created by this document.

- Use UUID primary keys and `TIMESTAMPTZ` UTC instants.
- Use `NUMERIC(24,8)` or a wider reviewed exact type for money, price, lots, ratios, and P&L; TypeScript receives canonical strings.
- MT5 order/deal/position identifiers are unsigned terminal values. Use `NUMERIC(20,0)` or validated canonical decimal text, not PostgreSQL signed `BIGINT` without a proven bound.
- Use closed text checks/enums, nonnegative versions, explicit state transition services, and `ON DELETE NO ACTION` for financial/history evidence.
- Store broker observations relationally; use JSONB only for versioned immutable raw/sanitized snapshots and forward-compatible metadata.
- Never store plaintext passwords, investor/master credentials, private certificates, or secret values. Store a secret-manager reference and key/version metadata.
- Partition high-volume events, attempts, observations, and health samples by time when measurements justify it. Retention duration is a founder/legal/security decision; active allocation and financial lineage must outlive operational logs.
- Every Admin mutation carries expected resource version, actor, reason, request ID, idempotency key, and atomic audit evidence.

### 16.2 Connection and configuration entities

| Entity                       | Purpose and key columns                                                                                                                                                                                                                          | Keys, constraints, and indexes                                                                                                                                                                           | Lifecycle / retention / concurrency                                                                                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mt5_connections`            | One registered destination: `id UUID`, `environment DEMO                                                                                                                                                                                         | LIVE`, broker/server normalized names, account-login fingerprint/reference, currency, trade mode, margin mode, leverage string, capabilities snapshot, `status`, last health/reconcile times, `version`. | PK `id`; unique active `(environment, broker_fingerprint, server_fingerprint, account_login_fingerprint)`; indexes `(status,last_healthy_at)`, `(environment,status)`; checks prevent changing DEMO↔LIVE.                | `DRAFT→VERIFYING→READY/DEGRADED→ENTRY_PAUSED/FULL_PAUSED/DISCONNECTED→REVOKED`. Version lock for every mutation; never delete if referenced. |
| `mt5_credential_refs`        | Secret-store metadata: connection FK, secret provider/path identifier, key/version, purpose `TRADE                                                                                                                                               | OBSERVE`, created/rotated/revoked times, creator/rotator Admin IDs.                                                                                                                                      | PK; unique active credential per `(connection,purpose)`; no secret payload; index on rotation/revocation due state.                                                                                                      | Rotation creates a new row/version, verifies it, then revokes prior reference. History retained and redacted.                                |
| `mt5_terminal_assignments`   | Coordinates one worker/executor: connection FK, worker identity, terminal installation/profile ID, signed execution lease ID/not-after, monotonic `fencing_epoch`, build/version, last heartbeat, isolation state/proof, status.                 | PK connection; unique active terminal profile; check epoch > 0; index `(lease_not_after,status)`.                                                                                                        | Lease/epoch updated transactionally. Worker fail-stops on lease loss; standby cannot trade until old host/process/network isolation is positively proved and broker state reconciled. Epoch alone is not broker fencing. |
| `mt5_symbol_mappings`        | Canonical source symbol → broker symbol plus verified specification snapshot/version: digits, tick size/value, contract size, lot bounds/step/limit, trade/order/filling modes, stop/freeze levels, currencies, session metadata, verified time. | PK; FK connection; unique `(connection,canonical_symbol,version)`; only one active version; indexes on destination symbol and verification age.                                                          | Immutable version; mapping cannot activate until round-trip symbol and permissions verification succeeds. Refresh creates new version and may quarantine affected mappings.                                              |
| `trade_copy_mappings`        | Stable source→destination edge: source trading-account FK, source category, destination FK, named slot, status, active config-version FK, activation/config sequence watermarks, latest source sequence, timestamps, `version`.                  | PK; indexes `(source,status)`, `(destination,status)`, `(category,status)`; unique active canonical config fingerprint; category must match source purpose at creation and revalidation.                 | Configuration is not edited in place. Activation watermark is captured under the source lock. Optimistic version and ordered destination locks. Retire, never delete history.                                            |
| `trade_copy_config_versions` | Immutable mode/sizing/symbol/risk/pending/protection/freshness policy, `effective_after_source_sequence`, and canonical fingerprint; creator/approver evidence.                                                                                  | PK; unique `(mapping,version_number)` and `(mapping,fingerprint)`; FK mapping; schema version/checks; exact values as numeric/text, structured relationships normalized.                                 | `DRAFT→VALIDATED→APPROVED→ACTIVE→SUPERSEDED/REJECTED`. Active rows immutable; existing allocations stay pinned unless explicitly migrated.                                                                               |
| `copier_operation_approvals` | Target-bound high-risk approval: operation type, target IDs, expected versions, payload hash, requester, approver, expiry, consumed time/status.                                                                                                 | PK; requester ≠ approver when four-eyes required; unique unconsumed `(operation,payload_hash)`; index `(status,expires_at)`.                                                                             | One-use. Reauth proof alone is insufficient; approval binds exact intent and becomes atomic audit evidence.                                                                                                              |

### 16.3 Event, request, and broker evidence entities

| Entity                          | Purpose and key columns                                                                                                                                                                                                                                                                                            | Keys, constraints, and indexes                                                                                                                                                                         | Lifecycle / retention / concurrency                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `copier_source_events`          | Typed immutable source event: source account, per-account sequence, event/schema type/version, source entity IDs/versions, occurred/committed time, exact payload, checksum.                                                                                                                                       | PK event UUID; unique `(source_account_id,account_sequence)`; unique semantic key `(event_type,source_entity_type,source_entity_id,source_entity_version,action_revision)`; index `(committed_at,id)`. | Insert atomically with source mutation. Append-only; no publication flag. Long-lived lineage.                                                             |
| `copier_event_deliveries`       | One event evaluated exactly once against the mapping config selected by its sequence watermark: eligibility decision, reason, transformed action count, state, lease/retry/checkpoint data.                                                                                                                        | PK; unique `(source_event_id,mapping_id)` independent of config version; stored config-version FK; indexes `(state,available_at)`, `(mapping,source_sequence)`; FK all parents.                        | Lease with `SKIP LOCKED`; retry evaluation is deterministic. Config replacement cannot replay an old event. `SKIPPED` retains reason/evidence.            |
| `copy_execution_requests`       | Durable logical destination action: delivery/mapping/connection/allocation refs, action `OPEN                                                                                                                                                                                                                      | REDUCE                                                                                                                                                                                                 | CLOSE                                                                                                                                                     | SET_PROTECTION                                                                                                                          | REMOVE_PROTECTION                                                                                                                                                                                                   | PLACE_PENDING                                                                                                              | MODIFY_PENDING                                                                                                                                                                               | CANCEL_PENDING`, side/symbol/exact volume/prices, config/spec versions, deadline, state, risk evidence, `version`.                                            | PK; unique deterministic `action_key`; index `(connection,state,available_at)`, `(allocation,state)`, `(source_event_id)`; checks volume/side/action coherence; one active sequence per allocation revision. | Persist before dispatch. State machine in §14. Ordered connection/symbol lock and optimistic version. Financial lineage retained. |
| `copy_execution_attempts`       | Each physical submission attempt: request FK, attempt number, worker/epoch, started/sent/observed times, terminal request ID, sanitized request/result, retcodes, error class, state.                                                                                                                              | PK; unique `(request_id,attempt_number)`; partial unique one in-flight attempt per request; indexes `(state,started_at)`, `(worker_id,started_at)`.                                                    | Append observations; never overwrite earlier result. `ACK_UNKNOWN` forces reconciliation.                                                                 |
| `mt5_broker_observations`       | Append-only receipt of terminal transaction/snapshot/history facts: connection, observation type `ORDER                                                                                                                                                                                                            | DEAL                                                                                                                                                                                                   | POSITION`, action `ADD                                                                                                                                    | UPDATE                                                                                                                                  | DELETE                                                                                                                                                                                                              | SNAPSHOT`, broker identity, normalized payload, raw sanitized hash, source cursor/request, broker/terminal/received times. | PK observation UUID; unique stable observation fingerprint; indexes `(connection,received_at)`, `(object_type,broker_identity)`, `(command_id)`; unknown/out-of-order observations retained. | Immutable observations are the audit trail. They drive versioned effective projections and allow broker corrections/deletions without erasing prior evidence. |
| `mt5_orders`                    | Effective current broker order projection: connection, order ticket, position identifier, magic/comment correlation, side/type/state, requested/filled/remaining exact volume, prices, times, latest observation/version.                                                                                          | PK internal UUID; unique `(connection_id,order_ticket)`; indexes `(connection,state)`, `(position_identifier)`, `(correlation_marker)`; ticket `NUMERIC(20,0)`.                                        | Projection may change on ORDER_UPDATE/DELETE; prior facts remain in observations. Absence is not deletion until complete evidence proves it.              |
| `mt5_deals`                     | Effective versioned broker deal projection: connection, deal ticket, order ticket, position identifier, entry/exit/reversal classification, side, volume, price, commission/swap/fee/P&L, broker time, effective state `ACTIVE                                                                                     | CORRECTED                                                                                                                                                                                              | DELETED`, latest observation/version.                                                                                                                     | PK; unique `(connection_id,deal_ticket)`; indexes `(order_ticket)`, `(position_identifier,broker_time)`, `(broker_time)`; exact checks. | Broker DEAL_UPDATE/DELETE changes effective truth and triggers allocation/P&L/risk recomputation and discrepancy review. Prior observations remain append-only; do not discard a same-ticket update as a duplicate. |
| `mt5_positions`                 | Authoritative current/revisioned broker position: connection, durable position identifier, current ticket, symbol, side, exact volume/average price, SL/TP, update time, state, snapshot/run ID, version.                                                                                                          | PK internal; unique active `(connection,position_identifier)`; for netting enforce at most one active `(connection,symbol)`; indexes `(connection,state)`, `(symbol,state)`.                           | Reconciliation owns updates. Ticket may change while identifier remains. Preserve revisions or observation history.                                       |
| `copy_allocations`              | Virtual ownership from source position/mapping to destination position/portfolio: source IDs/version, destination identifier, side, nonnegative planned/confirmed/open/closed volume magnitudes, separately derived/stored signed net contribution, weighted entry, state, pinned config/spec versions, `version`. | PK; unique `(mapping_id,source_position_id,allocation_generation)`; indexes `(connection,destination_position_identifier)`, `(source_position_id,state)`; exact reconciliation checks.                 | Lock under connection/symbol. Never let closed > confirmed, magnitudes < 0, or side/sign disagree. Retain after terminal.                                 |
| `destination_risk_reservations` | Worst-case capacity held before dispatch: request, connection/symbol/mapping/source/category/global scope keys, direction, exact volume/notional/margin/cash-risk amounts, filled/released amounts, state and versions.                                                                                            | PK; unique request+scope; indexes `(scope_type,scope_id,state)`, `(request_id)`; exact nonnegative/conservation checks.                                                                                | Insert atomically with request after ordered scope locks. Placed/partial/unknown retain reservation; release/adjust only with definitive broker evidence. |
| `copier_protection_revisions`   | Source-to-destination SL/TP transformation evidence: allocation, source position/protection version, old/new source levels, policy/spec versions, calculated/unrounded/normalized destination levels, request and outcome.                                                                                         | PK; unique `(allocation_id,source_position_version)`; index `(state,created_at)`; checks prevent stale active revision.                                                                                | Append-only revision chain. Unknown outcome reconciles before newer submitted change.                                                                     |

### 16.4 Reconciliation, incidents, and operations

| Entity                          | Purpose and key columns                                                                                                                                                      | Keys, constraints, and indexes                                                                                                         | Lifecycle / retention / concurrency                                                                                           |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `copier_reconciliation_runs`    | Run scope/reason, connection, start/end, cursor/history window, snapshot completeness, counts, status, worker/epoch, sanitized evidence checksum.                            | PK; index `(connection,started_at desc)`, `(status,started_at)`; completion requires explicit source result state, not empty-on-error. | One full run per connection at a time; incremental runs may be serialized. Retain summaries and evidence references.          |
| `copier_discrepancies`          | Durable expected-vs-actual mismatch: type/severity, connection/mapping/allocation/request refs, expected/observed snapshots, first/last seen, state/resolution actor/reason. | PK; dedupe open discrepancy by canonical fingerprint; indexes `(state,severity,last_seen_at)`, `(connection,state)`.                   | `OPEN→ACKNOWLEDGED→RESOLVED/ACCEPTED_EXCEPTION`; no silent deletion. Material open discrepancies block entries.               |
| `copier_incidents`              | Dead-letter/operational incident for exhausted, ambiguous, security, secret, health, or risk failures; owner/escalation/resolution evidence.                                 | PK; stable incident code; optional unique open fingerprint; indexes `(status,severity,created_at)`.                                    | Retry exhaustion creates/updates incident, not data loss. Manual replay creates a new controlled action tied to the incident. |
| `mt5_connection_health_samples` | Time-series connection/terminal/broker/EA/queue/reconciliation observations without secrets.                                                                                 | Composite `(connection,observed_at)` or UUID; time index; checks for bounded enums and exact latency/backlog values.                   | Shorter operational retention/aggregation; not financial authority. Missing samples mean unknown, not healthy.                |

### 16.5 Existing table changes that would be required

1. Add a typed opening event insert to the same transaction as `positions`, `trade_executions`, and FILLED order persistence.
2. Version current settlement/protection event contracts to include source account, source sequence, entity versions, exact event kind, and stable schema version.
3. Do not change existing consumers to share one `outbox_messages.published_at`. Write the new `copier_source_events` event atomically or introduce a properly reviewed general event-log/per-consumer-delivery model.
4. Add Admin permission/reauth scopes through the existing closed catalogs.
5. Add database roles so API can manage config/audit, orchestrator can claim/transition copier work, reconciler can write observations, and workers have no direct database access.

## 17. Proposed API and Event Contracts

### 17.1 Admin permissions and command requirements

**PROPOSED closed permissions:**

- `COPIER_READ`
- `COPIER_CONFIGURE`
- `COPIER_ACTIVATE`
- `COPIER_OPERATE`
- `COPIER_FORCE_CLOSE`
- `COPIER_CREDENTIAL_ROTATE`
- `COPIER_AUDIT_READ`

All routes require Admin-surface authentication. Mutations additionally require Origin/CSRF, `Idempotency-Key`, body/resource fingerprinting, expected version, actor/reason, and atomic audit. Activation, LIVE credential change, resume after material discrepancy, global halt release, and destination force-close require scoped reauth; founder policy determines which also require a second operator.

### 17.2 Admin REST endpoints

All paths are **PROPOSED** under `/api/v1/admin/copier`.

| Method and path                                                | Purpose                                                                 | Required controls                                                                 |
| -------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `GET /overview`                                                | Health, mappings, exposures, backlog, incidents                         | `COPIER_READ`; exact as-of/source labels                                          |
| `GET /source-accounts?category=&query=`                        | Search eligible/ineligible exact trading accounts with reasons          | `COPIER_READ`; server-side filters/limits                                         |
| `GET /connections` / `GET /connections/:id`                    | List/detail without credentials                                         | `COPIER_READ`                                                                     |
| `POST /connections`                                            | Register metadata and one-time credential handoff to secret store       | `COPIER_CONFIGURE`; CSRF/idempotency/reauth; secret redaction                     |
| `POST /connections/:id/verify`                                 | Verify terminal account, mode, permissions, symbols, demo/live identity | `COPIER_OPERATE`; expected version; no trade                                      |
| `POST /connections/:id/credentials/rotate`                     | Create/verify new secret reference, revoke old                          | `COPIER_CREDENTIAL_ROTATE`; reauth; optional four-eyes for LIVE                   |
| `POST /connections/:id/pause-entry`                            | Stop new/increased exposure, preserve reductions                        | `COPIER_OPERATE`; reason/idempotency/version                                      |
| `POST /connections/:id/full-pause`                             | Stop dispatch after warning; does not close                             | `COPIER_OPERATE`; reauth and residual-exposure preview                            |
| `POST /connections/:id/resume`                                 | Reconcile then resume if gates pass                                     | `COPIER_OPERATE`; reauth/version; no open discrepancies                           |
| `POST /connections/:id/disconnect`                             | Stop session without closing positions                                  | `COPIER_OPERATE`; confirmation/reason                                             |
| `GET/POST /mappings`                                           | List/create DRAFT mapping                                               | Read/configure; source/destination binding server-resolved                        |
| `GET/PATCH /mappings/:id`                                      | Read/create next immutable config version                               | Read/configure; expected version; never mutate active config                      |
| `POST /mappings/:id/validate`                                  | Dry validation, no trade                                                | `COPIER_CONFIGURE`; returns blockers/warnings                                     |
| `POST /mappings/:id/request-activation`                        | Freeze payload hash and approval request                                | `COPIER_ACTIVATE`; reauth; demo/live visible                                      |
| `POST /mappings/:id/activate`                                  | Consume approval and activate                                           | `COPIER_ACTIVATE`; exact payload/version; optional second actor                   |
| `POST /mappings/:id/pause-entry                                | full-pause                                                              | resume                                                                            | retire` | Mapping lifecycle | `COPIER_OPERATE`; version/reason; resume reconciles first |
| `GET /requests` / `GET /requests/:id`                          | Trace source→plan→attempt→order/deal/allocation                         | `COPIER_READ`; redacted evidence                                                  |
| `GET /positions` / `GET /orders` / `GET /deals`                | Broker-confirmed monitoring                                             | `COPIER_READ`; connection/category/mapping/symbol/status filters                  |
| `POST /connections/:id/reconcile`                              | Request non-trading refresh/reconciliation                              | `COPIER_OPERATE`; idempotency/rate limit                                          |
| `GET /discrepancies` / `POST /discrepancies/:id/resolve`       | Incident workflow                                                       | Read/operate; resolution type, proof, reason, expected version                    |
| `POST /positions/:id/close-preview`                            | Calculate exact affected allocations/risks                              | `COPIER_FORCE_CLOSE`; read-only preview                                           |
| `POST /positions/:id/close`                                    | Explicit destination close                                              | `COPIER_FORCE_CLOSE`; reauth, approval, idempotency, expected snapshot            |
| `POST /halt/entries` / `POST /halt/all` / `POST /halt/release` | Emergency controls                                                      | operate/force-close policy; release requires reconciliation and stronger approval |
| `GET /analytics` / `GET /audit`                                | Exact defined metrics and action history                                | read/audit permission; UTC filters and provenance                                 |

The Admin client currently rejects custom headers other than `x-admin-reauth-proof`; implementation must explicitly allow and test `Idempotency-Key` rather than hiding it in an ad hoc body field.

### 17.3 Canonical source event

```json
{
  "schemaVersion": 1,
  "eventId": "<uuid>",
  "eventType": "POSITION_OPENED",
  "sourceAccountId": "<trading-account-uuid>",
  "sourceCategory": "EVALUATION",
  "sourceAccountSequence": "42",
  "occurredAt": "<utc-instant>",
  "committedAt": "<utc-instant>",
  "entity": {
    "orderId": "<uuid>",
    "orderVersion": "1",
    "executionId": "<uuid>",
    "positionId": "<uuid>",
    "positionVersion": "0"
  },
  "trade": {
    "symbol": "EURUSD",
    "side": "BUY",
    "executedVolume": "1.00000000",
    "executionPrice": "1.10000000",
    "stopLoss": "1.09500000",
    "takeProfit": "1.11000000",
    "provider": "<source-provider-id>",
    "providerTimestamp": "<utc-instant>"
  },
  "reason": "SOURCE_FILL"
}
```

The contract contains source facts only. It contains no destination decision and no customer secret. Schema versions are immutable; consumers reject unknown breaking versions to a dead-letter state.

### 17.4 Gateway command envelope

```json
{
  "protocolVersion": 1,
  "commandId": "<uuid>",
  "logicalRequestId": "<uuid>",
  "connectionId": "<uuid>",
  "fencingEpoch": "17",
  "attemptNumber": 1,
  "issuedAt": "<utc-instant>",
  "expiresAt": "<utc-instant>",
  "payloadHash": "<sha256>",
  "action": {
    "type": "OPEN_MARKET",
    "symbol": "EURUSD.<broker-suffix>",
    "side": "SELL",
    "volume": "0.25000000",
    "stopLoss": "1.10520000",
    "takeProfit": "1.09020000",
    "deviationPoints": "<approved-exact-value>",
    "magic": "<approved-copier-magic>",
    "correlationMarker": "<bounded-nonsecret-marker>"
  }
}
```

The mTLS identity must be authorized for the same connection. The worker validates protocol, hash, expiry, epoch, exact account/server identity, dedupe state, and action limits before touching MT5.

### 17.5 Gateway observation envelope

```json
{
  "protocolVersion": 1,
  "observationId": "<uuid>",
  "commandId": "<uuid-or-null>",
  "connectionId": "<uuid>",
  "fencingEpoch": "17",
  "observedAt": "<utc-instant>",
  "kind": "DEAL_ADDED",
  "terminalRequestId": "<terminal-correlation-or-null>",
  "retcode": "10010",
  "broker": {
    "orderTicket": "<canonical-uint64-text>",
    "dealTicket": "<canonical-uint64-text>",
    "positionIdentifier": "<canonical-uint64-text>",
    "filledVolume": "0.10000000",
    "price": "1.10018000",
    "brokerTime": "<utc-instant>"
  },
  "sanitizedEvidenceHash": "<sha256>"
}
```

Event delivery can be duplicated or out of order. Persistence deduplicates by account-qualified broker identity and reconciliation determines final state.

### 17.6 Internal service contract

- Prefer one authenticated outbound worker session for command leasing, acknowledgments, events, snapshots, and health.
- Use mTLS workload identity plus short-lived application authorization; rotate independently of broker credentials.
- Command leases are narrow to one connection and epoch. No generic internal secret grants all broker accounts.
- Bound payload size, event queue, inflight commands, and timestamps; reject unknown fields on commands.
- Do not return secret refs or credential material in health, errors, metrics, traces, audit payloads, or UI contracts.

## 18. Admin Website Information Architecture

### 18.1 Application decision

**PROPOSED:** create a separately built and privately deployed `apps/copier-admin` React/Vite application. Reuse `@propfirm/ui`, brand tokens, exact-string helpers, `useResource` behavior, and the existing Admin authentication/API surface. Do not create a second identity database.

Why a separate application rather than only new routes in `apps/admin`:

- live-broker execution has a materially higher blast radius and smaller operator audience;
- independent private network/identity-aware-proxy policy and deployment approval;
- prominent DEMO/LIVE environment separation;
- operational release can be stopped without changing the broader Admin control plane.

Tradeoff: the API/CORS/cookie origin and session flow must explicitly support the private origin, and shared components/contracts need import-boundary tests. Extending the current Admin app is the lower-cost alternative but offers weaker deployment/access segmentation.

### 18.2 Global shell wireframe

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ Prop Venturas Copier Admin   [DEMO/LIVE banner] [Global halt] [User]       │
├───────────────────┬──────────────────────────────────────────────────────────┤
│ Overview          │ Breadcrumb / as-of time / data authority badges         │
│ Evaluation        ├──────────────────────────────────────────────────────────┤
│ Funded            │ Alerts and unresolved exposure strip                    │
│ MT5 Accounts      ├──────────────────────────────────────────────────────────┤
│ Trade Monitoring  │ Filters / saved view / refresh or live-status indicator │
│ Analytics         ├──────────────────────────────────────────────────────────┤
│ Audit & Operations│ Primary content: cards + exact tables + side panel      │
│                   ├──────────────────────────────────────────────────────────┤
│                   │ Selected row evidence timeline / actions                │
└───────────────────┴──────────────────────────────────────────────────────────┘
```

Every screen needs loading, empty, partial/unavailable, stale, permission-denied, session-ended, pending mutation, ambiguous result, reconciliation-required, and retry states. Exact timestamps and source (`SOURCE`, `BROKER_CONFIRMED`, `ESTIMATED`, `STALE`) appear next to consequential values.

### 18.3 Page-by-page specification

| Page                    | Primary regions                                                                                                                                                | Filters / tables                                                                              | Actions and updates                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Copier Overview**     | Environment/halt banner; connection health; enabled mappings; source/destination exposure; backlog/latency; critical incidents; Evaluation vs Funded summaries | Category, environment, broker, health, severity; cards link to evidence                       | Entry halt/full halt with confirmation; no inline credential/action shortcuts; visibility-aware polling initially |
| **Evaluation Copier**   | Eligible/ineligible source search; mappings; active allocations; Evaluation analytics; source lifecycle evidence                                               | Public account, trader, attempt, status, mode, destination, symbol                            | Create draft, validate, request activation, pause/resume/retire; show why account is ineligible                   |
| **Funded Copier**       | Funded source search; mode/instance/status; mappings; active allocations; funded-specific incidents and analytics                                              | Public funded ID, instance, funded mode/status, destination, copy mode                        | Same lifecycle with distinct funded validation; no automatic evaluation carry-over                                |
| **MT5 Account Manager** | Connection inventory; verification/capabilities; terminal/EA/build; symbols; exposure; associated mappings; credential history metadata                        | Demo/live, broker/server, account mode, health, trade permission, reconciliation state        | Add, verify, rotate, entry pause, full pause, resume, disconnect; explicit position-close workflow elsewhere      |
| **Trade Monitoring**    | Source event → eligibility → transform → request → attempt → order/deal/position → allocation timeline                                                         | Source account/event, mapping, destination, command, symbol, action/state/reason, time window | Reconcile, acknowledge incident, retry only after proven no-effect, open raw sanitized evidence; no blind resend  |
| **Analytics**           | KPI definitions/as-of; latency/slippage; success/failure; source vs destination P&L; drawdown/exposure; phase/mode/broker breakdown                            | UTC range, Evaluation/Funded, normal/reverse, source, destination, symbol, config version     | CSV with definitions/provenance; charts never replace exact tables                                                |
| **Audit & Operations**  | Admin action timeline; mapping/config diff; approval queue; pause/resume; reconcile incidents; worker/terminal health; emergency controls                      | Actor, action, target, severity, request ID, date, unresolved only                            | Approve/reject target-bound operation; halt; resolve discrepancy; credential revoke; link to runbook              |

### 18.4 Key table columns

- Connections: environment, broker/server, masked login label, margin/account mode, trade/EA permission, terminal identity/build, heartbeat, last complete reconciliation, mappings, gross/net exposure, state.
- Mappings: category, source public ID/internal link, destination, slot, config version, mode, sizing, pending policy, state, latest source sequence, active allocations, discrepancy count.
- Monitoring: source event time/sequence/type, requested action, planned/executed volume, broker order/deal/position identifiers, state, retcode/error class, latency, slippage, retry/unknown count.
- Positions: source allocation(s), desired vs actual volume, entry, current SL/TP, broker-confirmed P&L/cost, manual-change flag, reconciliation time.
- Audit: actor, role, action, target, before/after diff, reason, request ID, approval actor, occurred/recorded times.

### 18.5 Component requirements

- Reuse shared buttons, inputs, tables, status badges, dialogs, sheets, theme/focus conventions, and brand.
- Add `AuthorityBadge`, `EnvironmentBanner`, `ExposureDelta`, `ExecutionTimeline`, `EvidenceDrawer`, `ConfigVersionDiff`, `ApprovalPanel`, `ReconciliationState`, and `EmergencyControl` components.
- Typed confirmation includes environment, broker/server, masked account label, affected mappings/allocations, and action verb. Never ask an operator to type or re-display a password.
- Disable duplicate submits while pending but preserve the idempotency key across an uncertain response and reconcile before enabling retry.
- Keyboard navigation, focus return, screen-reader live status, narrow-screen tables, reduced motion, and non-color status cues are mandatory.

### 18.6 Real-time updates

Initial implementation should use bounded, visibility-aware polling of materialized read models with `ETag`/version or `since` cursors. This fits existing Admin HTTP infrastructure and keeps authoritative refresh explicit. A later Server-Sent Events or WebSocket path must authenticate the Admin surface, filter by permission, bound queues, support reconnect cursors, and force REST reconciliation after gaps. Trader realtime tickets are not reusable.

## 19. Analytics and Reporting

### 19.1 Metric definitions

| Metric                                 | Exact definition                                                                                                                                                                   | Event/source                      | Authority                                         |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------- |
| Source trades                          | Count distinct canonical `POSITION_OPENED` source events in window                                                                                                                 | `copier_source_events`            | Verified source after event work exists           |
| Eligible source trades                 | Source opens with at least one mapping delivery classified eligible at its config version                                                                                          | deliveries                        | Policy-derived                                    |
| Copy action requests                   | Count durable logical requests, not physical attempts                                                                                                                              | requests                          | Verified internal                                 |
| Successful copy executions             | Requests whose intended action is completely reconciled to broker-confirmed deals/position state                                                                                   | requests + deals + reconciliation | Broker-confirmed                                  |
| Partial executions                     | Requests with broker-confirmed volume > 0 and < intended volume at as-of time                                                                                                      | deals/requests                    | Broker-confirmed                                  |
| Skipped copies                         | Eligible-looking source events intentionally not dispatched, grouped by stable skip reason such as stale, paused, below-minimum, unsupported symbol                                | deliveries/requests               | Internal policy evidence                          |
| Rejected/failed copies                 | Definitive `FAILED_FINAL` requests grouped by broker/policy/system code                                                                                                            | attempts/requests                 | Mixed, reason-labelled                            |
| Failure rate                           | `FAILED_FINAL / eligible logical action requests`; skips and still-pending unknowns reported separately                                                                            | requests                          | Derived                                           |
| Duplicate suppression                  | Count duplicate source deliveries, commands, observations, and broker facts safely deduped                                                                                         | delivery/worker persistence       | Internal                                          |
| Dispatch latency                       | Source committed time → first worker send time                                                                                                                                     | event + attempt                   | Internal                                          |
| First-fill latency                     | Source committed time → first broker deal time                                                                                                                                     | event + deal                      | Broker-confirmed endpoint                         |
| Complete-fill latency                  | Source committed time → reconciled completion time                                                                                                                                 | event + request                   | Broker-confirmed endpoint                         |
| Percentiles                            | p50/p95/p99 calculated over successful samples with population, window, and exclusions displayed                                                                                   | exact samples/histograms          | Derived                                           |
| Destination slippage                   | For destination side sign `d`, `d × (weighted destination deal price − destination reference executable price)`; positive is adverse. Also show points/bps and reference timestamp | broker quote snapshot + deals     | Verified if both broker facts exist               |
| Source-to-destination price difference | Destination weighted deal price versus source fill after declared normalization; not labelled slippage when venues/specs differ                                                    | source event + deal + specs       | Comparative/possibly estimated                    |
| Copy ratio                             | Broker-confirmed allocated volume / transformed planned volume, with partial/open requests separated                                                                               | allocations/deals                 | Broker-confirmed numerator                        |
| Source realized P&L                    | Existing simulated source settlement evidence, scoped to mapped allocations                                                                                                        | source executions                 | Verified source                                   |
| Destination realized P&L               | Broker deal profit − commission − fees + swap, converted with named FX evidence if reporting currency differs                                                                      | deals/FX evidence                 | Broker-confirmed or labelled estimated conversion |
| Unrealized destination P&L             | Current broker position snapshot at stated as-of time                                                                                                                              | broker snapshot                   | Broker-reported snapshot                          |
| Performance difference                 | Normalized destination net P&L − allocation-scaled source net P&L; methodology/version displayed                                                                                   | both ledgers                      | Derived                                           |
| Destination max drawdown               | Maximum peak-to-subsequent-trough decline in a defined broker equity series for the selected scope/window                                                                          | health/equity samples             | Derived; sampling limits disclosed                |
| Actual exposure                        | Broker-confirmed signed volume/notional by destination/symbol                                                                                                                      | positions/spec/FX                 | Broker-confirmed plus defined conversion          |
| Desired exposure                       | Sum of active virtual allocations after rounding policy                                                                                                                            | allocations                       | Internal intent                                   |
| Reconciliation mismatch                | Count/age/severity of open discrepancies, plus mismatched volume/notional                                                                                                          | discrepancies                     | Verified internal comparison                      |
| Connection uptime                      | Complete healthy observation duration / scheduled observation duration; maintenance and missing data shown separately                                                              | health samples                    | Derived                                           |
| Event backlog                          | Count and age from source commit to unterminal delivery/request states                                                                                                             | event/delivery/request            | Verified internal                                 |

### 19.2 Reporting rules

- Every card/table/chart states UTC window, as-of time, filters, config version behavior, definition link, and whether values are broker-confirmed, source-simulated, derived, estimated, stale, or unavailable.
- Do not convert missing broker data to zero. Do not merge unresolved requests into failures or successes.
- Report Evaluation and Funded separately by default. Aggregation requires an explicit combined filter.
- Report normal/reverse separately because price/P&L interpretation differs.
- Use volume-weighted deal prices; do not use the last deal for a partial fill aggregate.
- Preserve gross P&L, commission, swap, fees, FX conversion, and net P&L as separate exact fields.
- Broker deal/order history can be corrected or deleted. Analytics use the latest reconciled effective projection, retain prior observations, surface correction time/version, and recompute affected allocations/P&L rather than treating the first ticket observation as immutable.
- Analytics queries use a consistent database snapshot or declare per-source as-of differences.
- CSV exports repeat metric definitions and authority labels; no secret, raw credential, or unsafe broker payload is exported.

## 20. Security and Operational Controls

### 20.1 Human authorization

- Server-side Admin surface check and dedicated permission on every endpoint.
- MFA remains mandatory for Admin login. High-risk commands require fresh, one-use scoped reauth.
- Add target/version/payload-hash-bound approvals; existing reauth binding to actor/session/scope/version alone is not enough for a specific live order action.
- Use four-eyes governance for LIVE activation, LIVE credential rotation, global halt release, shared netting enablement, and forced destination closure unless the founder explicitly selects a stricter/different matrix.
- No trader/support credential can access copier reads or commands. Route hiding is not authorization.
- Private portal access requires a positively configured network/identity-aware-proxy policy. Existing Caddy source can allow all Admin clients when CIDRs are unset; that default is insufficient for this system.

### 20.2 Credential and worker security

- Accept credentials only over the authenticated API during an explicit operation; send directly to the approved secret manager; zero temporary buffers where practical; never echo in response/audit/log.
- Workers authenticate with workload certificates and retrieve only their assigned connection secret for a short interval. Central orchestrator does not broadcast credentials.
- Separate DEMO/LIVE secret namespaces, certificates, hosts, service accounts, and audit views.
- Rotate/revoke secret references and worker certificates independently. This blocks future retrieval/session establishment but does not prove an already authenticated MT5 terminal session ended. Revocation pauses entries, triggers host/network isolation plus identity reconciliation, and raises an incident; it does not destroy evidence or close positions automatically.
- Pin expected broker server/account/environment and verify after every terminal start/reconnect and immediately before command execution.
- Harden Windows hosts: dedicated service account, least privilege, controlled egress, disk encryption, endpoint monitoring, signed artifacts, locked interactive access, controlled terminal/EA updates, and rebuildable images.

### 20.3 Service and command security

- Outbound-only worker connectivity over mTLS; no public RDP/terminal gateway requirement.
- Short-lived worker execution authorization scoped to one connection, fencing epoch, and hard `notAfter`; worker fail-stops external sends when renewal is lost.
- Signed/hashed command envelope with stable command ID, expiry, nonce/attempt, expected connection, epoch, payload hash, and protocol version.
- Durable worker dedupe before MT5 send; reject replayed command with different payload, expired commands, stale epochs, or connection mismatch.
- Standby takeover requires positive old-executor process/host/network isolation and broker reconciliation. Database epoch/certificate/secret-reference changes alone do not fence an old terminal from its broker.
- Bound request/event size, inflight work, command frequency, and reconciliation requests. Rate limits never discard mandatory exits; they queue/escalate them safely.
- Validate all broker strings/retcodes as untrusted input; sanitize before log/audit/UI.
- Existing internal shared-secret patterns may protect API↔service calls, but external Windows workers should use per-workload identity rather than one fleet-wide bearer secret.

### 20.4 Emergency controls

Use explicit scopes rather than one ambiguous switch:

1. **Global entry halt** — prevents all new/increased destination exposure; reductions, cancels, protection, reconciliation continue.
2. **Connection/mapping entry pause** — same behavior at narrow scope.
3. **Full dispatch pause** — stops all new external commands; displays residual exposure and queued required exits; step-up required.
4. **Credential/worker revoke** — removes execution ability and raises unresolved exposure incidents.
5. **Explicit flatten command** — separate previewed and approved command; never implied by disconnect/pause.

Release from a halt requires healthy identity/permissions, complete reconciliation, zero blocking discrepancies, fresh config/specs, audit reason, and the selected approval policy.

### 20.5 Multi-operator concurrency and audit

- Optimistic `version`/`If-Match` on every mutable resource.
- Idempotency key plus request fingerprint for every mutation.
- Transactional audit contains actor, action, target, before/after safe state, reason, request ID, approval, environment, and result. Credential values and full terminal payloads are redacted.
- Competing pause/resume/activate/close actions resolve by version, not last-write-wins.
- An operator cannot approve their own four-eyes request.

### 20.6 Monitoring and incident response

- Alert on disconnected/read-only/wrong-account terminal, stale heartbeat, event sequence gap, backlog age, unknown outcome, partial fill, unresolved required close, protection failure, manual divergence, lease/fencing conflict, secret failure, risk limit, and reconciliation mismatch.
- Dashboards do not mark an account healthy merely because HTTP or a socket is connected. Health requires identity, permissions, terminal/EA/build, broker session, complete snapshot, cursor continuity, and no blocking incident.
- Incident runbook order: halt new exposure narrowly → preserve evidence → reconcile broker truth → contain/close only with authority → rotate/rebuild if compromised → approve resume.
- Never fabricate prices/times, edit broker tickets, rewrite event history, or mark exposure flat without broker-confirmed evidence.

### 20.7 Legal and broker gates

Before any live pilot, obtain written review of broker terms and automation/copying permissions; account ownership and delegated trading authority; treatment of evaluation-trader intellectual property/consent; conflicts, market-abuse, best-execution, regulatory, reporting, privacy, retention, tax, and regional restrictions; MetaTrader/API licensing; and incident/customer disclosure obligations. This document makes no legal or regulatory compliance claim.

## 21. Failure Scenarios and Recovery

| Scenario                                                              | Detection                                                                         | Immediate safety response                                                                                                                                            | Operator visibility                                                                                        | Reconciliation and recovery                                                                                                                               |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| MT5 disconnects during a live trade                                   | Worker/terminal heartbeat loss; submit lacks definitive result                    | Mark request `ACK_UNKNOWN`; halt new exposure on connection; do not create a new logical command                                                                     | Critical connection incident with command/source/allocation context and last evidence                      | Reconnect, verify identity, query active orders/positions and overlapping histories, attach any effect; retry only after proof of no effect and freshness |
| Source closes while destination is disconnected                       | Durable source reduction/close event creates undelivered exit obligation          | Queue high-priority exit; block new entries for mapping/connection; never expire it                                                                                  | Unresolved exposure amount/age and source reason on overview/alerts                                        | On reconnect reconcile actual allocation, then close exact remaining volume; record market/broker failures until terminal                                 |
| Source closes while destination open is unknown/partial/working       | Source target volume falls while open request/order is nonterminal                | Enter reduction barrier; cancel unsent/unfilled remainder; reserve for worst case; close every known and late fill                                                   | One timeline shows source close, open attempts, cancellations, fills, and remaining zero-target obligation | Complete only after all open lineage is terminal and broker-confirmed allocation is at target/flat                                                        |
| SL/TP update fails                                                    | Definitive retcode or desired/actual protection mismatch                          | Preserve known existing broker protection; pause new exposure if required protection is absent/weaker                                                                | Material protection discrepancy with old/new/requested values                                              | Refresh position; retry same logical revision only when safe or apply newer reconciled revision; operator decides irreconcilable conflict                 |
| Two traders generate opposite trades into one netting account         | Allocation ledger desired net changes while broker has one shared position        | Phase 1: reject unsupported topology. Later: serialize destination+symbol and trade only aggregate delta                                                             | Show each virtual allocation, desired net, actual net, deal attribution                                    | Reconcile deals and position identifier; apply approved allocation/P&L policy; quarantine on mismatch                                                     |
| Broker partially fills                                                | `DONE_PARTIAL`, deal volume, remaining order state                                | Record actual deal; do not mark success or resend full volume                                                                                                        | Planned/filled/remaining values, filling policy, deadline                                                  | Query order/deal history; continue/cancel/replan remainder only under configured policy and current risk                                                  |
| Broker rejects an order                                               | Definitive trade retcode/external code                                            | Classify final vs transient; halt affected entries for permission/spec/risk errors                                                                                   | Stable error code, sanitized broker context, affected source action                                        | Refresh account/symbol/market data; retry only if cause is transient and request remains safe/fresh                                                       |
| Destination position is manually modified                             | MT5 transaction or reconciliation differs from managed desired state              | Default: quarantine new exposure on connection/symbol; keep required reductions visible                                                                              | `MANAGED_DIVERGED` or `UNMANAGED` discrepancy with exact delta                                             | Founder policy chooses restore, adopt as new baseline, isolate as unmanaged, or flatten with approval                                                     |
| Destination SL/TP or broker stop-out closes before source             | Broker deal/position evidence shows an independent automatic exit                 | Set allocation effective target to zero; do not let reconciliation reopen; pause mapping entries by default                                                          | `DESTINATION_EXITED_INDEPENDENT` with source still-open exposure comparison                                | Reconcile terminal deal/cost; later source close is a no-op. Re-entry requires explicit approved policy                                                   |
| Server crashes after submit before confirmation                       | Attempt persisted as submitting; lease expires without terminal observation       | New owner fences old owner; request becomes `ACK_UNKNOWN`; no blind resend                                                                                           | Crash/unknown incident tied to worker epoch and attempt                                                    | Broker order/deal/position/history reconciliation decides effect; local worker spool is also replayed/deduped                                             |
| Old worker is partitioned from control plane but still reaches broker | Lease renewal/heartbeat lost while host broker egress remains                     | Old worker self-fail-stops at hard lease; isolate its host/network; standby cannot trade without proof                                                               | Critical split-executor incident with lease/epoch/host evidence                                            | Wait through lease, positively fence old executor, reconcile broker, then activate standby; otherwise remain halted                                       |
| Same source event delivered repeatedly                                | Unique source event/delivery/action keys conflict                                 | Return existing result; no new request                                                                                                                               | Duplicate-suppression metric, normally no incident                                                         | Verify payload checksum; differing payload for same identity is a security/data-integrity incident                                                        |
| Events arrive out of order                                            | Per-account sequence/version gap                                                  | Buffer later entries and halt new exposure for source; apply only unambiguous risk reduction if policy permits                                                       | Sequence-gap incident with missing range and backlog age                                                   | Re-read source snapshot/event log; replay from last checkpoint; resume only after continuity proof                                                        |
| Market closed when an exit is required                                | Broker/session mode and market-closed retcode; no executable quote                | Keep required close pending; halt entries; do not fabricate a price                                                                                                  | Critical residual exposure with next known session only if authoritative                                   | Retry when broker reports executable; continuously reconcile for manual/broker changes; escalate according to incident policy                             |
| Source account is disabled/failed/expired with copied trades open     | Source lifecycle event/status recheck                                             | Always stop new entries; existing allocation action follows founder policy                                                                                           | Source state and each residual destination allocation shown together                                       | If policy says follow source liquidation, process confirmed source closes. Otherwise maintain/close only via explicit authorized rule                     |
| Operator disconnects mapping with active positions                    | Preflight finds nonterminal allocations                                           | Disconnect does not close; mark allocations managed-but-offline or residual; block misleading deletion                                                               | Typed warning and exact affected positions/exposure                                                        | Reconnect/reconcile later, or run separate approved close/transfer-to-unmanaged workflow                                                                  |
| Source moves SL/TP repeatedly                                         | Protection revisions advance while earlier request is pending/unknown             | Coalesce only never-sent revisions; unknown request reconciles first                                                                                                 | Timeline shows superseded, sent, observed, and active revisions                                            | Refresh broker protection, then apply latest valid revision under expected source/destination versions                                                    |
| MT5 account becomes read-only or trading/EA/API is disabled           | Account/terminal permission flags, retcodes, identity verification                | Halt entries and external mutation; keep monitoring/reconciliation                                                                                                   | High-severity permission incident and credential mode                                                      | Correct permission/credential with approved rotation; full verification and reconciliation before resume                                                  |
| Destination risk limit is breached                                    | Pretrade/running exact risk calculation or broker snapshot                        | Halt at narrow safe scope; continue reductions; optionally issue only preauthorized containment action                                                               | Risk evidence, threshold/version, affected mappings/positions                                              | Reconcile, reduce with approved policy, investigate, and require explicit release; no automatic limit increase                                            |
| Destination execution differs from source                             | Filled side/volume/price/protection/position lineage differs from plan            | Persist actual result; never rewrite as intended; quarantine if material                                                                                             | Desired vs actual delta and broker facts                                                                   | Update allocation from actual deals, decide remainder/compensation using policy, and retain discrepancy history                                           |
| Broker updates or deletes a previously observed deal                  | DEAL_UPDATE/DELETE observation or history revision changes effective deal         | Preserve prior observation, mark effective projection corrected/deleted, pause affected calculations/actions if material                                             | Correction incident shows old/new deal, affected allocations/P&L/risk                                      | Recompute allocations, costs, P&L and reservations under controlled reconciliation; never treat same ticket as immutable duplicate                        |
| EA transaction queue overruns or event capture is incomplete          | Sequence/cursor discontinuity, local spool gap, reconciliation finds unseen deals | Halt new exposure for connection; preserve received facts                                                                                                            | Event-gap incident; note MetaQuotes 1,024 queue constraint                                                 | Full active-state and overlapping history reconciliation; dedupe recovered orders/deals; resume only after cursor proof                                   |
| Database/control plane is unavailable                                 | Failed durable claim/transition/observation writes                                | Orchestrator sends no new command without durable intent. Worker completes only already-spooled commands, stores observations locally, then stops accepting new work | Infrastructure incident with worker spool/backlog status                                                   | Restore database, ingest deduped spool, reconcile all connections before entry resume                                                                     |
| Wrong account/server loaded after restart                             | Expected vs actual account login/server/environment mismatch                      | Refuse all trading; revoke worker assignment/entry capability                                                                                                        | Critical identity/security incident                                                                        | Correct terminal profile/credential, rotate if needed, verify full snapshot and fencing before resume                                                     |
| Credential rotation fails midway                                      | New secret cannot verify or old revocation state uncertain                        | Keep prior verified credential only if still authorized; otherwise pause entries/disconnect safely                                                                   | Rotation transaction/verification steps without secret values                                              | Resolve secret-manager and terminal state, verify one active credential ref, reconcile before resuming                                                    |

## 22. Scalability, Reliability and Performance Considerations

### 22.1 Partitioning and capacity model

- Logical work grows approximately with `source events × active matching mappings`, plus broker observations and reconciliation scans. Measure each separately.
- Partition orchestration by destination connection so one slow broker/account cannot block another. Netting requires a narrower destination+symbol serialization lane within that owner.
- One active executor owns a destination account. Horizontal scale comes from more isolated terminal workers, not concurrent senders on the same account.
- Use bounded queues and backpressure from worker through orchestrator. When thresholds are exceeded, halt new entries before dropping durable events; reductions retain priority.
- Batch read/claim operations but transition each financial request with its own deterministic identity and expected version.
- Add the indexes in §16 before load tests; consider time partitions only from measured row counts/query plans.

### 22.2 Availability and failure domains

- Multiple orchestrator instances may run against PostgreSQL leases/fencing; only one owns a connection at an epoch. This coordinates the control plane but does not itself fence broker access.
- Spread terminal workers across hosts/failure domains. Each worker has a hard self-expiring execution lease. Standby takeover starts a separate terminal profile only after the old lease expires, old process/host/network egress is positively isolated, and broker truth is reconciled. If isolation cannot be proved, availability yields to safety and trading remains halted.
- PostgreSQL durability/restore is central. Backups must include mappings, source events, request/attempt state, broker evidence, allocations, discrepancies, approvals, and audit as one consistent recovery point.
- Redis loss may interrupt Admin/session coordination but must not lose broker/request truth.
- A worker local spool protects observations during a control-plane outage; it is encrypted, bounded, fsync-aware, deduplicated on upload, monitored, and not a second authority.
- Clock skew affects deadlines and latency. Use UTC, record source/terminal/broker/received instants separately, monitor skew, and never order broker facts solely by local arrival time.

### 22.3 Latency

Do not set a production latency promise before demo measurements. Define separate service-level objectives for source-event availability, orchestration, worker delivery, broker first fill, completion, required-exit backlog, and reconciliation. Percentiles need population/window and must not mix broker downtime, skipped events, or unresolved unknowns into a misleading success distribution.

Low latency never overrides persistence, fencing, pretrade checks, or reconcile-before-retry. `OrderSendAsync` can reduce call wait time but does not improve the execution guarantee.

### 22.4 Terminal and adapter lifecycle

- Pin and record terminal/EA/bridge versions; test broker-specific builds before rollout.
- Use rolling connection-by-connection upgrades: entry pause → reconcile → stop old worker → advance fencing epoch → start/verify new worker → reconcile → approved resume.
- Never update all terminals simultaneously without proven rollback.
- Maintain compatibility tests for protocol versions and reject unknown breaking versions.
- Define rebuild time, credential reprovisioning, and recovery-point/recovery-time objectives before live use.

### 22.5 Broker throttling and fairness

- Maintain per-connection and broker/server rate limits learned from contracts and demo evidence.
- Prioritize required closes/cancels/protection over new opens.
- Fair scheduling prevents one high-volume source from starving another, but shared-destination risk/order sequencing remains deterministic.
- `TOO_MANY_REQUESTS` is not permission to spin retry; back off, reconcile, and preserve deadlines/incident visibility.

## 23. Testing Strategy

No tests were run for this documentation task. All items below are **PROPOSED future evidence**.

### 23.1 Unit and property tests

- Normal/reverse side and signed SL/TP transformations across BUY/SELL, initial adverse stops, breakeven, profitable trailing stops, missing/remove, tick sizes, digits, invalid source levels, current bid/ask, and broker stop/freeze rules.
- Fixed, multiplier, balance/equity, and risk-by-SL sizing with canonical decimals, FX direction, contract differences, min/max/step/limit, and never-round-up properties.
- Partial-close cumulative rounding, final residual/dust behavior, and no over-close invariant.
- Source eligibility by Evaluation/Funded lifecycle and immutable config version.
- Event/action deterministic keys, fingerprints, sequence gaps, duplicate and out-of-order handling.
- Retcode classification and state-machine transition tests, including `PLACED`, `DONE_PARTIAL`, timeout, invalid stops/volume/filling, market closed, permissions, and throttling.
- Netting desired/actual delta and deal-allocation properties; opposing sources, zero crossing, reversal, and P&L allocation.
- Permission, reauth, target-bound approval, actor separation, redaction, and secret-free serialization.

### 23.2 PostgreSQL integration tests

- Atomic source opening event with opening position/execution/order transaction; forced event insert failure rolls back all.
- Close/protection versioned event contracts and monotonic per-account sequence under concurrency.
- Mapping/config immutability, duplicate fingerprint prevention, Evaluation/Funded mismatch rejection, and version races.
- `SKIP LOCKED` leases, stale owner recovery, fencing epochs, lock order, retry exhaustion, and dead-letter incident creation.
- Exactly one logical request under duplicate event/worker concurrency.
- Atomic worst-case risk reservations across simultaneous mappings/destinations; placed/partial/unknown capacity retention and definitive release.
- Activation watermark concurrent with a source fill, config replacement during backlog recovery, and existing-allocation config pinning without event replay.
- Crash points before/after request, attempt, observation, deal, allocation, audit, and approval transitions.
- Many-source netting allocation conservation and reconciliation against synthetic broker facts.
- Populated-database migration/rollback rehearsals preserving all existing trading/history data.

Use the repository's isolated `*_test` database safeguards. Never run against development/shared/staging/production data.

### 23.3 Adapter contract and simulator tests

Build a deterministic fake MT5 adapter implementing the production gateway contract with programmable:

- accept/reject/timeout/connection loss;
- placed-without-fill, delayed fill, multiple deals, partial fill and cancelled remainder;
- source full close during `ACK_UNKNOWN`, partial opening, and cancellation/fill races, proving the zero-target barrier closes every late fill;
- ticket change but stable position identifier;
- hedging and netting/reversal;
- manual position/protection/order mutation;
- destination SL/TP and stop-out exits while source remains open, proving no automatic reopen;
- ORDER/DEAL/POSITION update and delete corrections for the same broker identity;
- duplicate/out-of-order/lost events and 1,024-queue-gap simulation;
- market closed, no quotes, read-only/investor credential, EA/API disabled, FIFO, invalid filling, invalid stops, insufficient margin, and throttling;
- restart before/after broker effect and local-spool recovery.

Contract tests run unchanged against MQL5 EA gateway, optional Python adapter, and any future institutional adapter.

### 23.4 Security tests

- Trader/Support/cross-surface denial on every route; Admin missing permission; SUPER_ADMIN still subject to CSRF/reauth/approval.
- Origin/CSRF, session revocation, token-version, stale/consumed/wrong-scope proof, target/payload/version approval mismatch.
- Duplicate idempotency key same/different payload, optimistic concurrency, race between pause/resume/close.
- mTLS identity/connection mismatch, expired/replayed/tampered command, stale fencing epoch, unauthorized worker, certificate rotation/revocation.
- Secret redaction across HTTP, logs, audit, metrics, tracing, errors, exports, crash dumps, and UI.
- Abuse/rate-limit tests that prove required exits are queued rather than discarded.

### 23.5 Load, latency, and recovery tests

- Measured source-event fanout across realistic and worst-approved mapping counts.
- Per-destination ordering under concurrent sources; hot netting symbol contention.
- Broker throttling/backpressure and backlog recovery without stale opens.
- Long disconnect followed by history overlap, dedupe, and required-close prioritization.
- Orchestrator/worker/host/database/realtime restarts; network partitions; lease expiration; split-brain attempts.
- Partitioned old terminal that loses control-plane renewal but retains broker connectivity while a standby attempts takeover; prove fail-stop and no takeover without positive host/network isolation.
- Database query plans and partitions at projected retention volume.
- Latency p50/p95/p99 with exact timestamps and no dropped/unknown samples.

### 23.6 MT5 demo end-to-end matrix

Use only explicitly provisioned demo accounts. Cover at least two broker/server symbol conventions where contractually allowed, hedging and (later) netting, market BUY/SELL, normal/reverse, initial/change/remove SL/TP, partial/full/manual/system closes, pending policy, partial fills where broker/demo can produce them, terminal restart, host restart, credential rotation, read-only denial, market closure, and destination manual divergence.

Every test preserves source event, request, attempt, order, deal, position, allocation, reconciliation, audit, and metric evidence. No live-money test is implied.

### 23.7 Release gates

1. Founder decisions and legal/broker access recorded.
2. Architecture/security/database review approved.
3. Complete source-event and simulator evidence green.
4. Isolated Windows adapter prototype with no trading beyond designated demo.
5. Full demo E2E, crash/replay, reconciliation, authorization, secret, and load gates green at the exact SHA/artifacts.
6. Independent review and operational runbook/game-day acceptance.
7. Limited demo shadow → demo active pilot with narrow mappings and exposure.
8. Live pilot only under a new explicit authorization, written broker/legal clearance, approved numerical limits, rollback/flatten authority, on-call monitoring, and independently verified deployment.

## 24. Phased Implementation Roadmap

Each phase is a future task group, not implementation authorization.

| Phase                                        | Deliverables                                                                                                                                 | Prerequisites                                               | Acceptance criteria and tests                                                                               | Major risk                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 0. Decisions and access                      | Resolve §26; broker/API/terminal demo access; threat model; data/retention/consent review; success/SLO definitions                           | Founder, legal, security, operations                        | Signed decision record and demo-only credentials/terms; no production secret                                | Building behavior without authority                   |
| 1. Source event correctness                  | Versioned `copier_source_events`; atomic opening/close/protection contracts; sequence/backfill/read model                                    | Approved event vocabulary and migration design              | Forced-failure atomicity, concurrency, replay, populated migration, existing Engine regression gates        | Missing/duplicate event creates wrong real trade      |
| 2. MT5 connectivity prototype                | Isolated Windows image; one demo terminal/account; MQL5 EA event capture; bridge spool; identity/metadata/snapshot/history; adapter contract | Demo account, broker permission, secure lab                 | No secret leakage; order-free verification; event queue/restart/history tests; documented OS/build          | Terminal operational fragility                        |
| 3. Copier foundation and Admin authorization | Proposed core schema, orchestrator leases/fencing, closed permissions/reauth/approvals, API contracts, private Admin shell                   | Phases 0–2; security/database review                        | Allow/deny, audit atomicity, idempotency/version races, worker identity, mapping lifecycle tests            | Privilege or concurrency bypass                       |
| 4. Normal market copy on demo                | One-to-one hedging, copy-on-source-fill, fixed/multiplier sizing, symbol map, entry pause, exact monitoring                                  | Complete source event + verified adapter                    | BUY/SELL, duplicate, timeout/crash/reconcile, rejection, stale-open, exposure cap, demo E2E                 | Duplicate or stale exposure                           |
| 5. Close, partial fill/close, and protection | Allocation ledger, actual deal handling, source manual/system exits, SL/TP set/change/remove, unresolved-exit incidents                      | Phase 4 stable                                              | Partial fills/closes, SL/TP race/failure, disconnect/market closed, manual divergence, final residual tests | Destination remains exposed after source close        |
| 6. Reverse copy                              | Versioned reverse transform and independent risk/protection policies                                                                         | Normal lifecycle/reconciliation proven; founder decisions   | BUY↔SELL, distances, updates/removal, partial/full close, gap/slippage/stop restrictions                    | Invalid reversed protection or risk                   |
| 7. Optional pending placement                | Placement/modify/cancel/expire/trigger contracts and mappings                                                                                | Founder selects policy; source support completed            | Trigger race, modification, cancellation, early destination trigger, partial fill, reconnect                | Source/destination trigger divergence                 |
| 8. Shared destinations and netting           | Virtual signed allocations, aggregate desired/actual controller, P&L/protection conflict policy                                              | Explicit founder approval; hedging many-to-one proven first | Opposing sources, zero crossing, reversal, manual change, conservation/property/load tests                  | Attribution and close corruption                      |
| 9. Analytics and operational hardening       | Exact metrics/read models, alerts/runbooks, capacity/load, backups/restore, rolling upgrade, Admin live updates                              | Stable domain events and evidence                           | Definition tests, restore/game days, queue/backpressure, version compatibility, browser accessibility/QA    | Misleading health/metrics or unrecoverable ops        |
| 10. Controlled rollout                       | Demo shadow, demo active pilot, limited explicitly approved live pilot                                                                       | All prior gates; broker/legal/security/CTO/founder approval | Exact artifact/SHA, independent review, no open critical incident, tested halt/restore/flatten, on-call     | Real financial loss; separate authorization mandatory |

## 25. Dependencies, Risks and Blockers

### 25.1 Internal dependencies

- Complete source event vocabulary and atomic opening-event persistence.
- Current dirty Engine/API/risk work independently accepted before choosing an implementation base.
- Admin permission/reauth/audit catalog changes and separate private frontend origin/routing.
- PostgreSQL migration design, least-privilege roles, backup/restore, and populated upgrade evidence.
- Exact decimal/symbol/unit libraries and shared versioned contracts.
- Operational metrics/alerts/runbooks and CI artifact provenance extended to Windows/EA artifacts.

### 25.2 External dependencies

- Written broker permission for automation/copying, account ownership/delegation, rate limits, symbol specifications, demo/live environments, and support escalation.
- MT5 terminal/EA/bridge builds compatible with selected brokers.
- Approved Windows hosting, patching, signing, monitoring, private network, and secret-management services.
- Legal/privacy/compliance review and operator/trader terms/consent where required.
- Institutional API entitlement and SDK details if that path is pursued.

### 25.3 Five most serious engineering risks

1. **Ambiguous external execution causes duplicates.** A crash/timeout after broker acceptance cannot be solved by an internal unique key; reconcile-before-resend is mandatory.
2. **Shared netting destroys one-to-one attribution.** Opposing sources aggregate, reverse, and share one protection surface; a virtual ledger and explicit conflict policy are required.
3. **Incomplete or out-of-order source/terminal events create missed or stale trades.** Current opening fills lack an outbox event, and MT5 event delivery is bounded/non-ordered; independent snapshots/history and sequence gaps are mandatory.
4. **A source close can leave real destination exposure.** Disconnect, market closure, permission loss, invalid stops, or broker rejection must create durable unresolved obligations, alerts, and operational authority.
5. **Credential/terminal compromise or wrong-account execution has real financial impact.** Per-account isolation, managed secrets, mTLS, identity verification, fencing, least privilege, and demo/live separation are release blockers.

### 25.4 Current blockers

- Founder decisions in §26 are unresolved.
- No broker/demo account or institutional API entitlement was verified.
- No MT5 runtime, latency, multi-account, terminal-restart, or broker-specific behavior was tested.
- No source opening event/outbox exists.
- No copier schema, service, permissions, UI, adapter, observability, runbook, CI, or deployment exists.
- The audited working tree is dirty with unrelated in-progress work; implementation must select a reviewed base without overwriting it.
- Graphify provenance is stale, so a future implementation task should refresh locally or repeat direct-source discovery on its exact base.

## 26. Founder Decisions Required Before Implementation

|   # | Decision                                        | Options                                                                                               | Technical implications / risk                                                              | Architect recommendation                                                                       | Blocks               |
| --: | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | -------------------- |
|   1 | Is external copying authorized at all?          | No; demo research only; live allowed after gates                                                      | Determines legal/product scope and whether real execution may ever ship                    | Demo research first; no live work without written approval                                     | All execution phases |
|   2 | Eligible source categories/states               | Evaluation only; Funded only; both with separate matrices                                             | Activation/event validators and UI; wrong state can create unauthorized trades             | Both only if separately approved; exact account+state allowlists                               | Phase 3/4            |
|   3 | Trader strategy/consent treatment               | No notice; terms notice; explicit consent/opt-in; only house accounts                                 | IP/privacy/customer expectation and source selection                                       | Legal review; prefer explicitly authorized/house sources initially                             | Live rollout         |
|   4 | Evaluation→Funded/reset carry-over              | Never; operator-created successor; automatic                                                          | Identity and policy inheritance; automatic risks stale/wrong account                       | Never automatic; require new mapping/approval                                                  | Mapping lifecycle    |
|   5 | Destination environment                         | Demo only; demo then limited live; live                                                               | Infrastructure, controls, loss exposure                                                    | Demo-only until all gates, then separate live authorization                                    | Live rollout         |
|   6 | Approved brokers/servers and integration        | Terminal/EA; Python prototype; institutional API                                                      | OS, licensing, rate limits, capabilities, support                                          | Hybrid EA gateway; institutional adapter only with entitlement                                 | Phase 2              |
|   7 | Multiple sources per destination                | Prohibit; hedging only; hedging+netting                                                               | Attribution, risk, protection, performance                                                 | Prohibit initially; add hedging before any netting                                             | Phase 8              |
|   8 | Netting support                                 | Never; single source/symbol; full virtual aggregation                                                 | One position/symbol, reversal and shared SL/TP conflicts                                   | Hedging-only first; full netting is separate acceptance                                        | Phase 8              |
|   9 | Default sizing                                  | Fixed; multiplier; equity; balance; risk-by-SL                                                        | Metadata/freshness/FX complexity and risk                                                  | Fixed/multiplier demo first; others gated                                                      | Phase 4/5            |
|  10 | Numerical destination limits                    | Founder-defined limits by scope                                                                       | Without limits there is no safe pretrade/kill envelope                                     | Define before any active demo; stricter for live                                               | Phase 4/live         |
|  11 | Normal/reverse SL/TP and trailing policy        | Signed points; percentage; risk multiple; independent fixed; none; behavior when transform is invalid | Prices/digits/current quote/stop rules and breakeven/profit-lock semantics differ          | Signed destination-entry offset; reject/quarantine an invalid or protection-loosening result   | Phase 5/6            |
|  12 | Pending-order policy                            | Copy on execution; copy placement; disable source events                                              | Slippage vs divergent triggering/modification complexity                                   | Copy on execution initially                                                                    | Phase 4/7            |
|  13 | Pause semantics                                 | Entries only; all commands; selectable modes                                                          | Pausing exits can strand risk                                                              | Separate entry pause and full pause; default entry pause                                       | Phase 3/4            |
|  14 | Disconnect behavior                             | Leave positions; close all; per-operation choice                                                      | Automatic close can create loss; leaving creates residual risk                             | Leave by default; close is separate approved command                                           | Phase 3/5            |
|  15 | Source disabled/expired/disqualified            | Stop entries only; mirror confirmed closes; immediately flatten target; manual                        | Source lifecycle does not guarantee broker action/price                                    | Stop entries; mirror confirmed source reductions; other flatten explicit                       | Phase 5              |
|  16 | Reconnect catch-up                              | Never open missed entries; age window; all missed                                                     | Stale exposure after price/regime change                                                   | Never by default; short explicit freshness window if approved                                  | Phase 4              |
|  17 | Partial-fill remainder                          | Cancel; continue; reprice; wait until deadline                                                        | Exposure drift, throttling, price/risk changes                                             | Broker/order-policy-specific; reconcile then bounded rule                                      | Phase 4/5            |
|  18 | Sub-minimum residual/dust                       | Leave/alert; accumulate; round up; flatten broader position                                           | Round-up/over-close increases risk; shared netting attribution                             | Never round up silently; alert and resolve by approved policy                                  | Phase 5              |
|  19 | Shared/netting SL/TP conflict                   | Prohibit; virtual stops; conservative aggregate; last writer                                          | Single broker protection surface cannot represent many sources                             | Prohibit initially                                                                             | Phase 8              |
|  20 | Destination manual changes                      | Restore desired; adopt; quarantine; ignore                                                            | Automation may fight operator or conceal unmanaged risk                                    | Quarantine entries, alert, explicit adopt/restore/flatten                                      | Phase 5              |
|  21 | P&L/deal attribution in netting                 | FIFO; proportional; source-time priority; configurable                                                | Analytics, limits, closure and audit differ                                                | One immutable deterministic policy; proportional only if reviewed                              | Phase 8              |
|  22 | High-risk approval matrix                       | Reauth only; four-eyes; founder-only                                                                  | Operator error/compromise vs operational latency                                           | Four-eyes for LIVE activation/force-close/halt release/netting                                 | Phase 3/live         |
|  23 | Credential custody                              | Managed secret service; self-hosted vault; DB envelope encryption                                     | Access, rotation, audit, disaster recovery                                                 | Managed/Vault reference; no plaintext DB; DB encryption only reviewed fallback                 | Phase 2/3            |
|  24 | Retention and privacy                           | Durations by data class and jurisdiction                                                              | Storage cost vs financial/legal evidence and erasure boundaries                            | Legal/security schedule; long-lived lineage, shorter health telemetry                          | Phase 1/3            |
|  25 | Emergency flatten authority                     | None; one Admin; reauth; two-person; automated risk trigger                                           | Delay vs catastrophic unauthorized trading                                                 | Predefined narrow risk automation plus two-person manual LIVE flatten                          | Phase 5/live         |
|  26 | Live rollout exposure                           | Account count/capital/symbol/mode limits                                                              | Defines blast radius and support load                                                      | One broker, hedging, tiny approved scope, normal mode first                                    | Live pilot           |
|  27 | First-activation existing positions             | Future-only; preview/bootstrap selected positions; copy all                                           | Requires atomic activation watermark; bootstrap can open stale exposure and race events    | Future-only default; bootstrap is a later explicit operation                                   | Phase 3/4            |
|  28 | Destination automatic SL/TP/stop-out exit       | Terminalize allocation; auto-reopen; operator choice                                                  | Reopening can defeat broker protection/stop-out and create repeated loss                   | Terminalize, pause entries, never auto-reopen by default                                       | Phase 5              |
|  29 | Netting virtual exit that increases broker risk | Block under entry halt/cap; override as mandatory exit; flatten all                                   | A source close can require a real BUY/SELL that increases gross/net exposure               | Block and escalate unless a separately approved portfolio containment policy applies           | Phase 8              |
|  30 | Retry after ambiguous MT5 send                  | Never automatic; broker-specific definitive no-late proof; operator retry                             | Absence in one snapshot does not exclude a later broker effect; duplicate financial action | Keep `ACK_UNKNOWN`; automate only on a proven adapter-specific definitive nonexecution outcome | Phase 4/live         |

## 27. Evidence Appendix — File Paths and Source References

### 27.1 Repository snapshot and limitations

- Root: `/home/prime24/prop firm`
- Branch: `main`
- HEAD: `28abd53752b4d4b8e691591276450d7cd55752b2`
- Working tree: pre-existing modified/untracked work across API, Engine, risk, docs, database migration metadata, performance, and tests. This task adds only this uncommitted document.
- Graphify: `STALE OR DIFFERENT GRAPH: source_sha256`; not used as current-behavior evidence.
- Runtime evidence: **NOT RUN / NOT VERIFIED**. Source and test presence are not CI, deployment, provider, broker, or production proof.

### 27.2 Current source evidence index

| Finding                                                    | Classification                                   | Source and symbols                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NestJS `/api/v1`, CORS/security headers                    | **VERIFIED**                                     | `apps/api/src/application.ts:7-72`, `configureApiApplication`                                                                                                                                                                                                                                         |
| API module composition; no copier module                   | **VERIFIED / MISSING**                           | `apps/api/src/app.module.ts:28-58`, `AppModule`                                                                                                                                                                                                                                                       |
| Engine/API/Worker/PostgreSQL/Redis boundary                | **VERIFIED**                                     | `docs/02-architecture/system-overview.md:3-37`; `docs/02-architecture/service-boundaries.md:5-29`; `apps/api/src/app.module.ts:28-58`; `apps/engine/src/main.ts:194-206,388-425`; `apps/worker/src/main.ts:70-125`                                                                                    |
| Admin permissions                                          | **VERIFIED; copier missing**                     | `apps/api/src/modules/auth/admin/admin-permissions.ts:6-90`, `ADMIN_PERMISSIONS`, `authorizeAdminPermission`                                                                                                                                                                                          |
| Admin session authentication                               | **VERIFIED**                                     | `apps/api/src/modules/auth/admin/admin-auth.service.ts:522-584`, `authenticate`, `authorize`                                                                                                                                                                                                          |
| One-use scoped Admin reauth                                | **VERIFIED / PARTIAL**                           | `apps/api/src/modules/auth/admin/admin-auth.service.ts:634-733`, `reauthenticate`, `consumeReauthProof`; not target/payload bound                                                                                                                                                                     |
| CSRF/Origin                                                | **VERIFIED**                                     | `apps/api/src/platform/security/origin-csrf.ts:13-42`                                                                                                                                                                                                                                                 |
| Append-only Admin audit schema                             | **VERIFIED**                                     | `packages/database/src/schema/operations/admin-audit-events.ts:25-72`, `adminAuditEvents`; enforcement triggers in `packages/database/src/migrations/0051_admin_audit_trail.sql:42-61`                                                                                                                |
| Admin audit interceptor/recorder                           | **VERIFIED / PARTIAL**                           | `apps/api/src/platform/audit/admin-audit.recorder.ts:29-85`; `apps/api/src/platform/audit/admin-audit.interceptor.ts:49-115`                                                                                                                                                                          |
| Field encryption primitive                                 | **PARTIAL**                                      | `apps/api/src/platform/security/field-encryption.ts:4-95`, `FieldCipher`; no MT5 secret lifecycle                                                                                                                                                                                                     |
| Trading account identity/purpose/status/exact numbers      | **VERIFIED**                                     | `packages/database/src/schema/trading/trading-accounts.ts:16-109`, `tradingAccounts`                                                                                                                                                                                                                  |
| Evaluation attempt→trading account                         | **VERIFIED**                                     | `packages/database/src/schema/challenges/challenge-phase-attempts.ts:29-65`                                                                                                                                                                                                                           |
| Funded identity/instances                                  | **VERIFIED**                                     | `packages/database/src/schema/funded/funded-accounts.ts:23-73`; `packages/database/src/schema/funded/funded-account-instances.ts:6-27`                                                                                                                                                                |
| Evaluation copy-trading wording and limits                 | **VERIFIED PRODUCT TEXT / NOT COPIER AUTHORITY** | `docs/01-product/evaluation-rules.md:17-22`; external-signal use is distinguished from cross-person internal copying                                                                                                                                                                                  |
| Orders/types/status/idempotent client command              | **VERIFIED**                                     | `packages/database/src/schema/trading/orders.ts:15-94`, `orders`                                                                                                                                                                                                                                      |
| Position exact volume/protection/version                   | **VERIFIED**                                     | `packages/database/src/schema/trading/positions.ts:10-66`, `positions`                                                                                                                                                                                                                                |
| Execution evidence and indexes                             | **VERIFIED**                                     | `packages/database/src/schema/trading/trade-executions.ts:16-168`, `tradeExecutions`                                                                                                                                                                                                                  |
| Full opening transaction; no opening event                 | **VERIFIED / MISSING**                           | `apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts:194-250,370-519`, `persistOpeningExecution`                                                                                                                                                                          |
| Close/reduction/idempotency/financial settlement           | **VERIFIED**                                     | `apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts:325-402,469-571`                                                                                                                                                                                                |
| Close account event and outbox                             | **VERIFIED**                                     | `apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts:607-635`                                                                                                                                                                                                        |
| SL/TP modification event/outbox/replay                     | **VERIFIED**                                     | `apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts:42-145`, `modify`                                                                                                                                                                                                  |
| Account sequence unique                                    | **VERIFIED / INCOMPLETE FEED**                   | `packages/database/src/schema/trading/account-events.ts:5-20`                                                                                                                                                                                                                                         |
| Single-publication outbox                                  | **VERIFIED / NOT FAN-OUT**                       | `packages/database/src/schema/operations/outbox-messages.ts:4-24`                                                                                                                                                                                                                                     |
| Generic idempotency records                                | **VERIFIED / REMOTE LIMIT**                      | `packages/database/src/schema/operations/idempotency-records.ts:13-34`                                                                                                                                                                                                                                |
| Durable Worker lease/retry pattern                         | **VERIFIED**                                     | `apps/worker/src/challenge-completion-worker.ts:50-107`, `runOnce`, `claim`                                                                                                                                                                                                                           |
| In-process account serializer                              | **VERIFIED / LOCAL ONLY**                        | `apps/engine/src/modules/runtime/application/account-command-serializer.ts:1-16`                                                                                                                                                                                                                      |
| Engine ownership/hydration/recovery                        | **VERIFIED**                                     | `apps/engine/src/modules/runtime/infrastructure/postgres-engine-ownership.ts:21-80,113-139`; `apps/engine/src/modules/runtime/infrastructure/postgres-engine-hydration.ts:125-193`; `apps/engine/src/modules/orders/application/execution-recovery-service.ts:75-143`                                 |
| Friday durable closure                                     | **VERIFIED**                                     | `packages/database/src/schema/trading/friday-close-intents.ts:19-73`; `packages/database/src/operations/friday-close-queue.ts:13-245`; `apps/engine/src/modules/orders/application/friday-close-worker.ts:39-104`; startup at `apps/engine/src/main.ts:300-301` and `apps/worker/src/main.ts:124-125` |
| Market schedule/fail-closed exposure                       | **VERIFIED**                                     | `packages/database/src/operations/market-session-authority.ts:6-202,255-318`                                                                                                                                                                                                                          |
| Canonical source symbols and provider aliases              | **VERIFIED**                                     | `packages/providers/src/market-data/symbol-registry.ts:12-120`; `packages/providers/src/market-data/biquote/biquote-symbol-map.ts:9-97`                                                                                                                                                               |
| Internal specs are provider-independent platform contracts | **VERIFIED**                                     | `packages/shared/src/trading/symbol-specification.ts:1-10,76-113`                                                                                                                                                                                                                                     |
| Trader-only realtime tickets                               | **VERIFIED / ADMIN MISSING**                     | `apps/api/src/modules/realtime/application/realtime-ticket.service.ts:20-26,45-157`                                                                                                                                                                                                                   |
| React/Vite Admin routes and shell; no copier route         | **VERIFIED / MISSING**                           | `apps/admin/package.json`; `apps/admin/src/app/app.tsx:45-121`; `apps/admin/src/components/admin-shell.tsx:38-224`                                                                                                                                                                                    |
| Admin client path/header/CSRF behavior                     | **VERIFIED / IDEMPOTENCY HEADER GAP**            | `apps/admin/src/lib/api-client.ts:106-225`, especially `147-159`                                                                                                                                                                                                                                      |
| Trader and Admin analytics surfaces                        | **VERIFIED / COPIER MISSING**                    | `apps/api/src/modules/trading/presentation/trading.controller.ts:172-201`; `apps/api/src/modules/admin-insights/admin-analytics.service.ts:467-540`                                                                                                                                                   |
| CI source and no MT5 deployment component                  | **VERIFIED SOURCE / RUNTIME UNVERIFIED**         | `.github/workflows/ci.yml`; `docker-compose.prod.yml`; `deploy/Caddyfile:54-80,121-168`                                                                                                                                                                                                               |

### 27.3 Official MT5 evidence index

| Topic                         | Primary source                                                                                                                                                                                                                                                                                                                                                       | Supported conclusion                                                                                                                                                                               |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Terminal transaction events   | [OnTradeTransaction](https://www.mql5.com/en/docs/event_handlers/ontradetransaction)                                                                                                                                                                                                                                                                                 | Multiple non-prioritized ORDER/DEAL/POSITION events, including order/deal update/delete, changing state during handler, and a bounded 1,024 queue; preserve revisions and reconcile independently. |
| Async submission              | [OrderSendAsync](https://www.mql5.com/en/docs/trading/ordersendasync)                                                                                                                                                                                                                                                                                                | Successful return/`PLACED` proves send only, not receipt/acceptance/fill.                                                                                                                          |
| Synchronous submission        | [OrderSend](https://www.mql5.com/en/docs/trading/ordersend)                                                                                                                                                                                                                                                                                                          | Passing structural checks/return does not by itself prove completed execution; inspect events/state.                                                                                               |
| Return states/errors          | [Trade server return codes](https://www.mql5.com/en/docs/constants/errorswarnings/enum_trade_return_codes)                                                                                                                                                                                                                                                           | Partial, timeout, quote/price, volume/stops/filling, permission, market, money, throttling must be distinct.                                                                                       |
| Python topology               | [Python Integration](https://www.mql5.com/en/docs/python_metatrader5), [`initialize`](https://www.mql5.com/en/docs/python_metatrader5/mt5initialize_py)                                                                                                                                                                                                              | Python uses IPC with a terminal and can target its executable/account; it is not a direct cloud API.                                                                                               |
| Account mode/permissions      | [Account properties](https://www.mql5.com/en/docs/constants/environment_state/accountinformation)                                                                                                                                                                                                                                                                    | Verify demo/real, login/server, trade/EA permission, leverage, FIFO, and netting/hedging mode.                                                                                                     |
| Position identity             | [Position properties](https://www.mql5.com/en/docs/constants/tradingconstants/positionproperties)                                                                                                                                                                                                                                                                    | Ticket may change; position identifier links lifecycle; netting reversal differs from hedging.                                                                                                     |
| Broker symbol constraints     | [Symbol properties](https://www.mql5.com/en/docs/constants/environment_state/marketinfoconstants)                                                                                                                                                                                                                                                                    | Read contract/tick/volume/order/filling/stop/freeze/session constraints per connection.                                                                                                            |
| Orders vs deals               | [Deal properties](https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties)                                                                                                                                                                                                                                                                            | Deals are actual executions and link order/position; use account-qualified deal identity.                                                                                                          |
| Active/history reconciliation | [`positions_get`](https://www.mql5.com/en/docs/python_metatrader5/mt5positionsget_py), [`orders_get`](https://www.mql5.com/en/docs/python_metatrader5/mt5ordersget_py), [`history_orders_get`](https://www.mql5.com/en/docs/python_metatrader5/mt5historyordersget_py), [`history_deals_get`](https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py) | Query active and overlapping histories; API errors must not be treated as empty state.                                                                                                             |
| Linux compatibility           | [Official Linux installation](https://www.metatrader5.com/en/terminal/help/start_advanced/install_linux)                                                                                                                                                                                                                                                             | Platform runs through Wine; native Windows is the conservative initial worker target.                                                                                                              |
| Institutional APIs            | [MetaTrader 5 for Brokers](https://www.metatrader5.com/en/brokers)                                                                                                                                                                                                                                                                                                   | APIs exist for licensed broker environments; access/capabilities must be contractually verified.                                                                                                   |

## 28. Documentation Review Checklist

### Repository grounding

- [x] Exact repository root, branch, HEAD, dirty-tree boundary, and stale Graphify state recorded.
- [x] Existing architecture and proposed design are explicitly separated with evidence labels.
- [x] API, Engine, database, lifecycle, events, positions, pending orders, protection, workers, Redis, realtime, Admin auth/UI/audit, symbols/sessions, Friday/recovery, analytics, tests/CI/deployment were inspected and referenced.
- [x] Missing opening event and single-consumer outbox limitations are visible.
- [x] Source/test presence is not described as runtime, CI, deployment, provider, or production proof.

### Product and execution completeness

- [x] Evaluation and Funded designs are separate.
- [x] One-to-one, one-to-many, many-to-one, many-to-many, multiple mappings, duplicate and loop prevention are covered.
- [x] Hedging and netting, durable position identity, virtual allocations, consolidated close behavior, and protection conflicts are covered.
- [x] BUY/SELL, normal/reverse, volume modes, symbol mapping, slippage/deviation, rejection, partial fill, increase/reduction/full close, manual/system/SL/TP closure, and destination manual changes are covered.
- [x] Pending placement vs execution is an explicit founder decision.
- [x] Reverse SL/TP uses directional distance transformation, not blind price copying.
- [x] Achievable guarantees, ambiguity, duplicate/out-of-order events, stale reconnect policy, retries, dead letters, and reconciliation are explicit.
- [x] Activation/config sequence watermarks, existing-allocation config pinning, and future-only default activation are explicit.
- [x] Source-close versus unknown/partial/late opening fills has a durable zero-target barrier; destination automatic exits do not silently reopen.

### Database, API, UI, analytics, and security

- [x] Proposed entities include purpose, types, keys, constraints, indexes, lifecycle, retention, and concurrency notes.
- [x] Admin and gateway endpoints/contracts are proposed without presenting them as implemented.
- [x] Page-by-page UI, navigation, wireframe, filters, tables, states, components, and update strategy are included.
- [x] Metrics define numerator/denominator/times/source and authority; estimated and broker-confirmed values are distinguished.
- [x] Admin-only auth, permissions, MFA/reauth, target-bound approval, credential secrecy/rotation, mTLS, replay protection, rate limiting, emergency controls, concurrency, audit, demo/live isolation, and incidents are covered.
- [x] Worker execution leases, positive old-host isolation before takeover, atomic risk reservations, and broker deal correction/revision handling are covered.
- [x] Broker/legal/compliance questions are gates, not asserted compliance.

### Delivery and authorization

- [x] Failure matrix covers every scenario requested in the brief plus event/database/identity failures.
- [x] Unit, database, adapter, broker-failure, ordering, netting/hedging, reverse, partial, protection, crash, reconciliation, security, load/latency, and demo E2E tests are proposed.
- [x] Roadmap has deliverables, prerequisites, acceptance evidence, and risks per phase.
- [x] Founder decisions are numbered, options/implications/recommendation/blocking status are visible, and no numerical risk limit is invented.
- [x] No application source, configuration, schema, migration, business/risk rule, live account, order, deployment, dependency, Git stage/commit/push/PR, or external system was changed by this task.
- [ ] Independent Antigravity/founder/CTO/security review completed.
- [ ] Founder decisions recorded.
- [ ] Implementation separately authorized.
