# PV-PROD-READY-001 — Performance, system-design and structure evidence

Written 2026-11-11 against branch `feature/pv-prod-ready-001` at `d7b5627`. Read-only audit: source was read, nothing was run except searches. No code was changed.

**This file is evidence, not a plan.** It has no status, no board and no start prompt. All of those are in `PV-PROD-READY-001-PLAN.md` ("the plan"): the rows `PERF-0` to `PERF-6`, `SYS-1` to `SYS-3`, `ARCH-1` and `ARCH-2` are in Phase 5, and `ARCH-3` to `ARCH-5` are in Phase 8. A session that takes one of those rows reads that row's entry in section 6 here, plus the finding it points to. The plan's rules, including rule 11, apply.

## 1. Limits on the evidence

1. **No performance number was measured on 2026-11-11.** Every number below comes from the load runs of 2026-10-23 to 2026-10-25, recorded in `AUDIT_REPORT.md` (rows PF-01 to PF-07) and `FIX_PROGRESS.md`. Those runs were made on a 12-thread laptop with 14 GB of memory, with the load generator on the same machine, and are older than the rolling-model merge (`4d0e5de`). PERF-0 measures again before anything is optimized.
2. **Findings marked "to confirm" were found by search, not by reading every caller.** The package that takes them confirms them first.

## 2. The system today

| Part | What it is | Scales how |
|---|---|---|
| `apps/api` | NestJS HTTP API, 25 modules, about 60,000 lines. Stateless. PostgreSQL pool default 10 (`API_DATABASE_POOL_MAX`) | Add replicas; limited by database connections |
| `apps/engine` | Trading engine, no NestJS (enforced by `tests/boundaries`). Holds live risk state in memory, owns the trader WebSocket, and triggers stop-loss and take-profit on every accepted tick. Pool default 8 | Single instance (known single point of failure, audit R-01) |
| `apps/worker` | Background loops: reconciliation, emails, fraud, privacy, competitions, challenge completion. Pool default 2 | Replicas, once R-09 (per-replica heartbeat) is done |
| `apps/web`, `apps/admin`, `apps/support` | React 19 + Vite single-page apps. No data-fetching library: each screen fetches in `useEffect` | Static files behind Caddy |
| `apps/marketing` | Static site | Static files behind Caddy |
| `packages/database` | Schema, migrations, and 32 shared transactional operations (8,869 lines) used by API, Engine and Worker | — |
| PostgreSQL | The only source of truth for money, risk and payment state | Vertical; no connection pooler in front |
| Redis | Rate limits and security coordination only (`apps/api/src/platform/security/redis-security.ts`). Not used as a data cache | — |

Data flow for the three busiest paths:

- **Trader page load:** browser → Caddy → API → one session query to authenticate (`trader-auth.service.ts:740`) → the endpoint's own queries → JSON.
- **Live prices and risk:** market data → Engine memory → Engine WebSocket → browser store (`apps/web/src/lib/trading-realtime.ts`) → only the components subscribed to that symbol or account.
- **Order:** browser → API → Engine over HTTP (`engine-trading.client.ts`) → PostgreSQL → result back, plus an `ACCOUNT_RISK` frame on the socket.
- **Stop-loss and take-profit:** price tick → Engine (`apps/engine/src/modules/orders/application/position-protection-service.ts:190`, `onAcceptedTick`) → close written to PostgreSQL. The browser is not involved; it only sets the levels and shows the result.

## 3. Performance findings

Baseline from the October run (10,000 users, 20,000 accounts, 1,000,000 trades, production build): the API levels off at **141 to 155 requests per second**. At 500 virtual users, p95 was 9.3 s for the billing dashboard, 7.7 s for checkout, 5.7 s for trade history, 5.0 s for login. The target is p95 under 300 ms. CPU was idle (event-loop p99 about 17 ms); requests were waiting for one of the 10 database connections.

Each finding is named by the plan row that fixes it.

| Fixed by | Finding | Evidence | Status of the evidence |
|---|---|---|---|
| PERF-1 | The billing dashboard holds one database connection for about 8 round trips per request: `BEGIN`, `SET TRANSACTION`, a clock read, four queries one after another, `COMMIT`. This is the slowest endpoint in the load run. | `apps/api/src/modules/billing/billing-read-service.ts:294-302` and `:317-360` | Confirmed in source |
| PERF-2 | The admin billing page sends 11 queries at the same time on a pool of 10. One admin opening that page can take every API database connection for the length of the slowest query. | `billing-read-service.ts:600-660` | Confirmed in source |
| PERF-3 | An open trading terminal calls three API endpoints every 5 seconds (risk snapshot, orders, positions) even while the WebSocket is healthy and already delivering account updates. That is 0.6 requests per second per open terminal. About 250 open terminals alone produce the request rate at which the API saturated. Each request also costs one session query. | `apps/web/src/routes/trading-terminal-route.tsx:175-250` (timer at `:239`) | Confirmed in source |
| PERF-4 | Caddy serves the app files with no `Cache-Control`. The browser re-checks every hashed JavaScript and CSS file on every visit. | `deploy/Caddyfile:104-112` (`(spa)` block) | Confirmed in source |
| PERF-5 | The browser store notifies React on every quote message, with no per-frame batching. With many symbols ticking, each message can cause its own render pass. | `apps/web/src/lib/trading-realtime.ts:369`, `:391-393` | To confirm by measurement |
| PERF-6 | The trader app has no shared request cache or de-duplication. There are 57 `useEffect` blocks and 5 separate `request` helpers; two components that need the same data each fetch it. | `apps/web/src` (count by search) | To confirm by measurement |
| SYS-3 | Trade history pages by `limit` and `offset`. With 1,000,000 trades, deep pages get slower with depth. | `perf/api-load.js:126`; p95 5.7 s in the load run | To confirm with `EXPLAIN` |
| Plan Phase 1 and PF-06 | Not re-planned here: PF-03 (boundary recovery is linear in accounts), PF-05 (funded-news function runs per account each second), PF-06 (outbox drains at about 9 jobs per second), PF-07 (60% of orders refused at concurrency 32), R-07 (full reconciliation re-runs every 5 seconds). | Plan rows of the same names | Open on the plan |

PERF-1, PERF-2 and PERF-3 reduce load on the database pool, which is the measured bottleneck, and none of them touches a money or risk calculation.

## 4. System design

### 4.1 Connection budget (the real capacity limit) — SYS-1

There is no written budget for PostgreSQL connections. Defaults today: API 10 per replica, Engine 8, Worker 2 per replica. Nothing in the repo states the PostgreSQL `max_connections` these must fit under, and there is no pooler. Raising `API_DATABASE_POOL_MAX` without that budget only moves the queue.

Decided default: write the budget into `docs/08-infrastructure/` as a table (replicas × pool per service, plus migrations and admin headroom, must stay under 80% of `max_connections`). Raise the API pool only after PERF-1 to PERF-3 are re-measured. A pooler (PgBouncer) is an infrastructure change and waits for the founder.

### 4.2 Caching strategy

Rule that does not bend: **balances, equity, drawdown, risk state, payout eligibility, payment status, sessions and the billing dashboard are never served from a cache.** They are read from PostgreSQL (or the Engine's own memory for live risk) every time.

| What | Where | For how long | What clears it | Today | Decision |
|---|---|---|---|---|---|
| Hashed app files (`/assets/*`) | Browser | 1 year, `immutable` | A new build changes the file name | No header | Add (PERF-4) |
| `index.html` of each app | Browser | `no-cache` (always re-check) | — | No header | Add (PERF-4) |
| Public challenge catalog (`GET /api/v1/challenge-products`) | API process memory | 15 seconds, with in-flight de-duplication | Admin edit of a product or inventory window in the same process; other replicas catch up within 15 seconds | Not cached (p95 355 ms at 200 users, PF-01) | Add only if still slow after SYS-1 (SYS-2). Display only: checkout always re-reads the database |
| Completed trade-history pages | API process memory | 5 seconds | Expiry; size cap | Exists (`trading-history.service.ts:25-84`) | Keep |
| Challenge rules per product | API process memory | Off (TTL 0) | `invalidate()` exists | Exists, switched off (`drizzle-active-challenge-rule-resolver.ts:178-208`) | Keep off: rules decide price and limits |
| Public policy documents | Browser | `no-cache` | — | Exists | Keep |
| Everything in Redis | — | — | — | Rate limits only | Keep. No Redis data cache while there are one or two API replicas; process memory with a short TTL is simpler and cannot serve stale money |

### 4.3 Live updates instead of polling — PERF-3

The WebSocket already carries `ACCOUNT_RISK` and `ACCOUNT_STATUS` frames per account (`trading-realtime.ts:172`, `:186`). The terminal should treat the socket as the signal and the 5-second poll as the fallback:

- Socket connected: refresh orders and positions when an account frame arrives that shows a change, after the trader's own order action (already done through `revalidate`), on reconnect, and on a slow safety poll every 30 seconds.
- Socket down or reconnecting: keep the current 5-second poll.

This changes only how soon the screen shows a change. Stop-loss and take-profit triggering is in the Engine and is not touched.

If the account frame carries nothing that shows an order or position changed, the package stops and escalates; adding a field to the frame is an Engine protocol change and is a separate, Tier A package.

### 4.4 API design — SYS-3

No change to existing endpoints. One additive change: trade history accepts an optional `cursor` (keyset on the existing sort columns) next to `limit` and `offset`; `offset` keeps working.

### 4.5 Database schema

No schema change is proposed. If the PERF-0 measurement shows a sequential scan on a hot query, the fix is an index in a new forward-only migration using `CREATE INDEX CONCURRENTLY`. Migration numbers `0069` and `0070` are reserved by the plan (CERT-1, NOTIF-1); the coordinator assigns the next one.

## 5. Structure (clean architecture)

| Fixed by | Finding | Evidence |
|---|---|---|
| ARCH-3 | The API has two structures. Nine modules are layered (`domain`, `application`, `infrastructure`, `presentation`): challenges, commerce, compliance, funded, payouts, policies, and partly privacy, trading, users. Thirteen are flat, with business rules and raw SQL in one service file. | `competitions/competition.service.ts` 2,044 lines and 56 SQL calls; `account-operations.service.ts` 1,076 lines and 28; `admin-governance.service.ts` 923 lines and 35; `apps/worker/src/competition-worker.ts` 1,149 lines and 51 |
| ARCH-1 | Inside the layered modules, 11 `domain` or `application` files import the database package directly, among them `payouts/domain/payout-proceed-policy.ts` and `policies/domain/policy-types.ts`. Some may be type-only imports; to confirm. | Search of `modules/*/domain` and `modules/*/application` |
| ARCH-1 | About 25 files reach into another module's `infrastructure` folder instead of its public entry, mostly billing reaching into challenges and commerce. `account-operations.service.ts` imports a helper from `admin-governance.service.ts`. | `billing/rolling-billing-service.ts`, `billing/rolling-billing.module.ts`, `competitions/competition-free-challenge.service.ts` and others |
| ARCH-1 | Nothing enforces layering inside a module. `tests/boundaries/import-boundaries.test.ts` has five cases, all at workspace level (frontend to API, Engine to NestJS). New violations can be added without any test failing. | `tests/boundaries/`, `eslint.config.mjs:61-151` |
| ARCH-2 | `packages/config/src/server.ts` is one 1,717-line file holding API, Engine and Worker configuration. | File size; covered by `packages/config/src/config.test.ts` and `tests/boundaries/config-boundary.test.ts` |
| ARCH-4 | The three apps each maintain their own API client (session refresh, CSRF, error mapping). The web and admin clients share 19 of about 150 distinct lines. A fix in one does not reach the others. | `apps/web/src/lib/api-client.ts`, `apps/admin/src/lib/api-client.ts`, `apps/support/src/lib/api-client.ts` |
| ARCH-5 | Several route components mix fetching, state and markup in one very large file. | `apps/admin/src/routes/competition-detail-route.tsx` 1,433 lines; `apps/web/src/routes/payment-status-route.tsx` 1,002; `apps/admin/src/routes/coupons-route.tsx` 963; `apps/web/src/components/trader-dashboard.tsx` 890 |

Judgement: the layered modules are the house style and are sound. The goal is to stop the drift (ARCH-1) and bring the worst flat module in line (ARCH-3), not to rebuild the API. A structure package covers only a module the founder has named, never as a side effect of another package.

Target shape for a module, already used by `challenges` and `commerce`:

```text
modules/<name>/
  domain/           rules and types; imports nothing from NestJS, the database package or other layers
  application/      use cases; depends on domain and on ports (interfaces)
  infrastructure/   SQL and provider adapters that implement the ports
  presentation/     controllers and request schemas
  <name>.module.ts  wiring only
  index.ts          the only file other modules may import
```

## 6. Package details (files allowed and proof)

The plan row says what to do and when. This section adds, per row, the files the brief may allow and what counts as proof. Status is recorded only in the plan.

| Row | Files allowed | Proof |
|---|---|---|
| PERF-0 | None in product code. Results under `perf/results/`; numbers into section 8 of this file | The summary files and the filled-in Baseline section |
| PERF-1 | `apps/api/src/modules/billing/billing-read-service.ts`. If the transaction helper in `packages/database` lacks an option, the coordinator makes that one edit | `billing-read-rolling.integration.test.ts`, `billing-read-legacy-history.integration.test.ts` and `billing-views-http.integration.test.ts` pass unchanged; a new test counts statements per dashboard call; dashboard p95 before and after |
| PERF-2 | `billing-read-service.ts` and the files found by searching for `Promise.all` of pool-level queries in `admin-insights`, `admin-system-health` and `support`. List what the search found in the plan row; fix only those with more than 3 at once | Those modules' existing tests pass unchanged; a new test proves one call never holds more than 3 connections |
| PERF-3 | `apps/web/src/routes/trading-terminal-route.tsx`, `apps/web/src/hooks/use-trading-realtime.ts` | `apps/web/src/test/trading-terminal.test.tsx` and `trading-realtime.test.ts` pass; new tests: connected means no 5-second requests, disconnected restores them, an own order still refreshes at once; Playwright network log of an idle terminal for 60 seconds before and after |
| PERF-3B | `apps/engine/src/modules/realtime/application/realtime-broadcaster.ts` and its test, `apps/engine/src/modules/orders/application/position-close-service.ts` and its test, `postgres-protection-trigger-persistence.integration.test.ts`, one wiring line in `apps/engine/src/main.ts`, `apps/web/src/routes/trading-terminal-route.tsx`, `apps/web/src/components/trading/account-strip.tsx`, `apps/web/src/test/trading-terminal.test.tsx`. No protocol shape change, no migration (design `output/pv-prod-ready-001/pf03b-pf07b-perf3b-engclose-design.md` section 1) | Close-service callers' tests pass unchanged (`position-protection-service.test.ts`, `challenge-breach-recovery-service.test.ts`, `postgres-position-close-flat-breach.integration.test.ts`, `crash-restart-gate.integration.test.ts`, `breach-latency.integration.test.ts`, `accepted-tick-pipeline.test.ts`, `trader-realtime-server.test.ts`, web `trading-realtime.test.ts`). Measured the same way before and after: `ACCOUNT_RISK` frames delivered to a subscribed client after a lone stop-loss close in the integration test (before 0, target 1); terminal order GETs per minute with fake timers as PERF-3 counted them (position only 6 to 2, nothing open 2 to 2, live order 6 to 6); worst-case balance staleness after a lone close (before up to 10 s, target one frame) |
| PERF-4 | `deploy/Caddyfile`. Confirm the asset folder name from the Vite build output first | `caddy validate` on the file; the header visible with `curl -I` against the local rehearsal stack. No deployment |
| SYS-1 | A new or existing page under `docs/08-infrastructure/`; the compose and example env files | Same measurement method as PERF-0; the budget table; `packages/config/src/env-example.test.ts` passes |
| SYS-2 | The catalog read service in `apps/api/src/modules/commerce` and its admin write path | New tests: the second call inside the TTL sends no query; an admin edit clears it; checkout is unaffected; p95 before and after |
| SYS-3 | The trade-history read in `apps/api/src/modules/trading`, the matching contract in `packages/contracts/src/trading`, `apps/web/src/lib/trading-api.ts` | Existing trade-history tests pass unchanged; new tests for cursor paging; p95 before and after |
| PERF-5 | `apps/web/src/lib/trading-realtime.ts` | `trading-realtime.test.ts` passes; a new test proves many quotes in one frame cause one notification per symbol; render count before and after |
| PERF-6 | `apps/web/src/lib/api-client.ts` | `apps/web/src/test/api-client.test.ts` passes; duplicate request count before and after |
| ARCH-1 | `eslint.config.mjs`, `tests/boundaries/` | `pnpm exec vitest run tests/boundaries` and `pnpm lint` pass; a deliberately added violation fails; the allow-list equals today's violations |
| ARCH-2 | `packages/config/src/` only. No value, default or validation changes | `packages/config` tests and `tests/boundaries/config-boundary.test.ts` pass unchanged; the public exports are identical |
| ARCH-3 | `apps/api/src/modules/competitions/` only | `competition.integration.test.ts`, `admin-competitions.controller.test.ts` and `apps/worker/src/competition-worker.integration.test.ts` pass unchanged before and after every step |
| ARCH-4 | The three `api-client.ts` files and one shared location chosen by the coordinator | The three apps' `api-client` tests pass unchanged against the shared client; each app builds |
| ARCH-5 | One route component file per package, plus the new hook and parts next to it | That screen's existing tests pass unchanged; Playwright screenshots at desktop and phone width before and after are the same |

## 7. Checked and sound: leave alone

- **Stop-loss and take-profit triggering.** It runs in the Engine on every accepted tick and is durable (captured before dispatch). No row in this file changes it. Its speed is measured in the plan's ENG-GATE row.
- **Engine quote fan-out.** Each quote is serialized once and reused for every subscriber, with a per-socket backpressure limit and lossy replacement (`apps/engine/src/modules/realtime/application/realtime-broadcaster.ts:168-180`, `:315-339`).
- **Browser quote subscriptions.** Components subscribe per symbol and per account through `useSyncExternalStore`, so a tick on one symbol does not re-render the others (`apps/web/src/hooks/use-trading-realtime.ts`).
- **One session query per request.** It is what makes logout and suspension immediate. Do not cache it; that would change a security rule.
- **Loops that query inside a transaction** in `commerce`, `challenge-inventory`, `coupons` and `packages/database/src/operations/friday-close-queue.ts`. They are bounded (cart lines, 50 positions) and take row locks in a fixed order on purpose. They are not N+1 defects.
- **Business operations in `packages/database/src/operations`.** They sit there because API, Engine and Worker must share the same transactional code. Moving them is high risk for no gain.
- **`apps/engine/src/main.ts` (691 lines).** It is the wiring file. R-07 edits its scheduler; do not restructure it in parallel.
- **Controllers.** None contains SQL.

## 8. Baseline

Empty until PERF-0 runs. PERF-0 writes here: date, commit, machine (CPU and RAM), per-endpoint p95 and requests per second, the ten statements with the most total time, statements per request for the four named endpoints, and the two `EXPLAIN` results. SYS-1 adds the "after" numbers under it, measured the same way.
