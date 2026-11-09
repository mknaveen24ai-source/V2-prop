# Prop Venturas — P0-BIZ-001-TASK-02 implementation report

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

Date: 2026-10-13. Scope: Trading entitlement, instrument sessions, Friday closing, workers and complete weekly billing interfaces. Review-only work; CTO-accepted Task 01 remains uncommitted.

## 1. Task summary

Task 02 integrates the accepted weekly subscription/payment domain at API and Engine exposure boundaries, introduces immutable authorized session documents and durable Friday close intents, and updates Trader, Admin and static marketing interfaces. The existing closing, ledger, daily-risk fencing and payment settlement infrastructure remains authoritative.

| Area                                                                 | Status                             | Evidence boundary                                                                                                        |
| -------------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| API and Engine billing/session enforcement                           | COMPLETE AND VERIFIED              | Local unit/HTTP and real isolated PostgreSQL tests                                                                       |
| Durable Friday intents, retries, closing and reducing-action safety  | COMPLETE AND VERIFIED              | Local persistence, concurrent financial effects and processor recreation; synthetic test sessions only                   |
| Trader, checkout, affiliate, payout, Admin and marketing integration | COMPLETE AND VERIFIED              | Local automated suites and bounded browser fixture checks                                                                |
| Production CFD calendar enablement                                   | BLOCKED BY EXTERNAL DEPENDENCY     | No authorized live per-instrument calendar supplied                                                                      |
| Live Friday operation and merchant payment lifecycle                 | IMPLEMENTED BUT NOT FULLY VERIFIED | Runtime wiring exists; no production, live-feed or merchant settlement run                                               |
| Automated broker calendar ingestion                                  | NOT IMPLEMENTED                    | Available contract does not establish an authoritative calendar feed; validated configuration is the authorized fallback |

The code is submitted for independent Antigravity review. This report does not declare production-ready Friday auto-close, enable instruments with invented hours, or proceed to Task 03.

## 2. Branch and worktree verification

Implementation worktree: `/home/prime24/prop-venturas-p0-biz-001`. Branch: `task/p0-biz-001-weekly-subscriptions`. The mandatory initial preflight matched the expected 47 modified tracked files, 15 new untracked Task 01 files, empty index and requested HEAD. A read-only content snapshot was captured before editing at `/tmp/prop-venturas-task02-baseline/` (`manifest.json`, `files/`, `task01.patch`, `status.txt`).

The protected main worktree `/home/prime24/prop firm` and documentation worktree `/home/prime24/prop-venturas-docs-002` were inspected read-only. Final statuses and HEADs are recorded in section 22. No branch or worktree was created.

## 3. Baseline SHA

Task branch baseline and final HEAD: `0ed2eda3a701a76a122bd271b1c28d01d70d6856`.

Accepted Task 01 is an uncommitted overlay on that SHA. Task 02 changes are identified against its captured file bytes, rather than attributing the entire HEAD diff to Task 02.

## 4. Actual Task 02 changed/new file manifest

The snapshot comparison identifies **23 Task 01 integration changes**, **65 existing files changed specifically by Task 02** (2 deletions), and **29 new Task 02 files**, including this report. All 62 original Task 01 paths still exist; 39 are byte-identical to the accepted overlay.

### Accepted Task 01 files necessarily changed during integration

- apps/api/package.json
- apps/api/src/api-foundation.integration.test.ts
- apps/api/src/modules/commerce/commerce.module.ts
- apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts
- apps/api/src/platform/http/api-error.filter.ts
- packages/database/src/admin-identity.integration.test.ts
- packages/database/src/auth-token-foundation.integration.test.ts
- packages/database/src/challenge-reset-orders.integration.test.ts
- packages/database/src/challenge-review-request-evidence.integration.test.ts
- packages/database/src/challenge-reviews-internal-identity.integration.test.ts
- packages/database/src/commerce-promotions-foundation.integration.test.ts
- packages/database/src/database.integration.test.ts
- packages/database/src/financial-persistence.integration.test.ts
- packages/database/src/funded-scaling-foundation.integration.test.ts
- packages/database/src/manual-kyc-foundation.integration.test.ts
- packages/database/src/migrations/meta/_journal.json
- packages/database/src/multi-account-checkout-capacity.integration.test.ts
- packages/database/src/operations/index.ts
- packages/database/src/support-workspace-foundation.integration.test.ts
- packages/database/src/trading.integration.test.ts
- apps/api/src/modules/billing/initiate-billing-payment.ts
- apps/api/src/modules/billing/weekly-billing-service.ts
- apps/api/src/modules/billing/weekly-billing.integration.test.ts

### Existing repository files changed by Task 02

- M — apps/admin/package.json
- M — apps/admin/src/app/app.tsx
- M — apps/admin/src/components/admin-shell.tsx
- M — apps/admin/src/routes/inventory-route.tsx
- M — apps/api/src/modules/trading/application/trading.service.test.ts
- M — apps/api/src/modules/trading/application/trading.service.ts
- M — apps/api/src/modules/trading/infrastructure/trade-history-read.persistence.ts
- M — apps/api/src/modules/trading/presentation/trading.controller.ts
- M — apps/engine/package.json
- M — apps/engine/src/main.ts
- M — apps/engine/src/modules/market-data/application/engine-market-data.test.ts
- M — apps/engine/src/modules/market-data/application/engine-market-data.ts
- M — apps/engine/src/modules/orders/application/execution-service.ts
- M — apps/engine/src/modules/orders/application/order-service.ts
- M — apps/engine/src/modules/orders/application/pending-trigger-service.ts
- M — apps/engine/src/modules/orders/application/ports.ts
- M — apps/engine/src/modules/orders/application/position-close-service.ts
- M — apps/engine/src/modules/orders/domain/protection-modification.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.integration.test.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.integration.test.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.integration.test.ts
- M — apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts
- M — apps/engine/src/modules/orders/presentation/engine-trading-ingress-handler.ts
- M — apps/marketing/package.json
- M — apps/marketing/src/components/evaluation-cards.tsx
- M — apps/marketing/src/data/evaluation-catalog.ts
- M — apps/marketing/src/data/site.ts
- M — apps/marketing/src/routes/evaluation-route.tsx
- M — apps/marketing/src/routes/home-route.tsx
- M — apps/marketing/src/test/marketing-site.test.tsx
- M — apps/marketing/src/test/static-contracts.test.ts
- M — apps/web/package.json
- M — apps/web/src/app/app.tsx
- M — apps/web/src/components/app-shell.tsx
- M — apps/web/src/components/challenge-products.tsx
- M — apps/web/src/components/trading/order-ticket.tsx
- M — apps/web/src/components/trading/trade-history-panel.tsx
- M — apps/web/src/lib/account-operations-api.ts
- M — apps/web/src/lib/date-display.ts
- M — apps/web/src/lib/trading-api.ts
- D — apps/web/src/routes/bundle-builder-route.tsx
- M — apps/web/src/routes/challenge-catalog-route.tsx
- D — apps/web/src/routes/challenge-checkout-route.tsx
- M — apps/web/src/routes/funded-route.tsx
- M — apps/web/src/routes/payouts-route.tsx
- M — apps/web/src/routes/trading-terminal-route.tsx
- M — apps/web/src/test/challenge-commerce.test.tsx
- M — apps/web/src/test/commerce-test-fixtures.tsx
- M — apps/web/src/test/funded-route.test.tsx
- M — apps/web/src/test/landing.test.tsx
- M — apps/web/src/test/trading-terminal.test.tsx
- M — apps/worker/src/main.ts
- M — packages/contracts/src/trading/index.ts
- M — packages/database/src/schema/operations/index.ts
- M — packages/database/src/schema/trading/index.ts
- M — packages/database/src/schema/trading/trade-executions.ts
- M — packages/database/src/test-utils/index.ts
- M — packages/database/src/test-utils/isolated-test-database.ts
- M — packages/providers/src/market-data/biquote/biquote-mapper.ts
- M — packages/providers/src/market-data/biquote/biquote-market-data-provider.test.ts
- M — packages/providers/src/market-data/biquote/biquote-schemas.ts
- M — packages/providers/src/market-data/normalized-tick.ts

### New Task 02 files

- apps/admin/src/routes/billing-route.tsx
- apps/api/src/modules/billing/admin-billing.controller.ts
- apps/api/src/modules/billing/billing-read-service.ts
- apps/api/src/modules/billing/billing-views-http.integration.test.ts
- apps/api/src/modules/billing/billing-views.controller.ts
- apps/engine/src/modules/orders/application/friday-close-worker.ts
- apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts
- apps/marketing/scripts/weekly-catalog.mjs
- apps/marketing/src/data/weekly-products.json
- apps/web/src/hooks/use-trading-entitlement.ts
- apps/web/src/lib/billing-api.ts
- apps/web/src/routes/affiliate-route.tsx
- apps/web/src/routes/billing-payment-route.tsx
- apps/web/src/routes/subscriptions-route.tsx
- apps/web/src/routes/weekly-checkout-route.tsx
- apps/web/src/test/weekly-billing-ui.test.tsx
- apps/worker/src/friday-session-worker.ts
- docs/10-reference/p0-biz-001-task-02-implementation-report.md
- packages/database/src/market-session-authority.test.ts
- packages/database/src/migrations/0038_market_sessions_friday_closure.sql
- packages/database/src/migrations/0039_billing_worker_observability.sql
- packages/database/src/migrations/meta/0038_snapshot.json
- packages/database/src/migrations/meta/0039_snapshot.json
- packages/database/src/operations/friday-close-queue.ts
- packages/database/src/operations/market-session-authority.ts
- packages/database/src/operations/worker-heartbeat.ts
- packages/database/src/schema/operations/worker-heartbeats.ts
- packages/database/src/schema/trading/friday-close-intents.ts
- packages/database/src/schema/trading/instrument-session-schedules.ts

### Accepted Task 01 files preserved byte-for-byte

- apps/api/src/modules/api-read-surfaces.integration.test.ts
- apps/api/src/modules/commerce/application/commerce-api-use-cases.ts
- apps/api/src/modules/commerce/application/payment-ports.ts
- apps/api/src/modules/commerce/application/payment-settlement.ts
- apps/api/src/modules/commerce/domain/commerce-domain.ts
- apps/api/src/modules/commerce/domain/paid-order-policy.ts
- apps/api/src/modules/commerce/domain/product-snapshot.ts
- apps/api/src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts
- apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts
- apps/api/src/modules/commerce/infrastructure/drizzle-commerce-read-persistence.ts
- apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts
- apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts
- apps/api/src/modules/funded/domain/funded-domain.test.ts
- apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.integration.test.ts
- apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts
- apps/api/src/modules/payouts/domain/payout-policy.test.ts
- apps/api/src/modules/payouts/domain/payout-policy.ts
- apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts
- apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts
- packages/database/src/prop-venturas-legacy-upgrade.integration.test.ts
- packages/database/src/schema/challenges/challenge-products.ts
- packages/database/src/schema/commerce/payments.ts
- packages/database/src/schema/index.ts
- packages/providers/src/payments/mock/mock-payment-provider.ts
- packages/shared/src/challenge-products/challenge-products.test.ts
- packages/shared/src/challenge-products/index.ts
- packages/shared/src/time/index.ts
- apps/api/src/modules/billing/billing-api.controller.ts
- apps/api/src/modules/billing/billing-http.integration.test.ts
- docs/10-reference/p0-biz-001-legacy-deletion-inventory.sql
- docs/10-reference/p0-biz-001-task-01-implementation-report.md
- packages/database/src/migrations/0037_weekly_subscriptions.sql
- packages/database/src/migrations/meta/0037_snapshot.json
- packages/database/src/operations/subscription-authority.ts
- packages/database/src/schema/billing/billing-periods.ts
- packages/database/src/schema/billing/index.ts
- packages/database/src/schema/billing/subscriptions.ts
- packages/shared/src/time/weekly-billing.test.ts
- packages/shared/src/time/weekly-billing.ts

The combined Git manifest in section 22 also includes accepted Task 01 changes. The new-file lists come from expanded `git ls-files --others --exclude-standard`; directory-collapsed `git status` alone is insufficient.

## 5. Explanation of Task 01 integration changes

Changes are limited to integration needs:

| Accepted interface                       | Essential change                                                                                                                                                         | Regression evidence                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Commerce module and API test script      | Register billing read/Admin controllers and read service; include new HTTP suite                                                                                         | Full API unit/integration and published-route inventory                                          |
| API foundation route inventory           | Add five actual routes while retaining exact route equality                                                                                                              | API foundation integration                                                                       |
| WeeklyBillingService                     | Export the existing 40/10 constants for views; bounded expiry batch, durable expiry outbox and worker heartbeat; sample eligibility clock after owned-subscription locks | All original billing cases retained, real late-settlement/funded entitlement assertions appended |
| InitiateBillingPayment status            | Return the existing safe checkout link for provider instructions                                                                                                         | Original billing HTTP cases and new payment UI states                                            |
| Universal payout eligibility read        | Expose accepted billing authorization, UTC payment window and progression metadata                                                                                       | Existing funded/payout/lock-order integration tests and UI tests                                 |
| API error filter                         | Preserve billing/session/cutoff rejection codes                                                                                                                          | Trading unit and billing HTTP boundaries                                                         |
| Database integration metadata assertions | Expect 40 migrations and 127 public tables, including four new operational tables                                                                                        | All database integration suites; financial assertions retained                                   |
| Migration journal and operations exports | Append 0038/0039 and export new operational helpers                                                                                                                      | Drizzle check, isolated migration application and unchanged 0037 comparison                      |

The original subscription authority, financial settlement, immutable obligations, paid-period guards, carryover, fees, commission basis and payout progression are reused. No second payment or billing writer was introduced. The exact accepted migration 0037, snapshot 0037, Task 01 report and legacy deletion inventory remain byte-identical.

Source: apps/api/src/modules/billing/weekly-billing-service.ts:47 (deleted source file `apps/api/src/modules/billing/weekly-billing-service.ts`); apps/api/src/modules/billing/weekly-billing-service.ts:671 (deleted source file `apps/api/src/modules/billing/weekly-billing-service.ts`); apps/api/src/modules/billing/weekly-billing-service.ts:688 (deleted source file `apps/api/src/modules/billing/weekly-billing-service.ts`); [apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts:283](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts#L283).

## 6. Trading API entitlement implementation

`TradingService.place` resolves owned accounts, preserves independent account authorization, then calls the shared transactional database entitlement helper before forwarding MARKET/LIMIT/STOP requests. Stop-loss removal or loosening requires that same authority in protection modification. Close and cancel requests continue through their existing safety paths.

The helper requires exactly one canonical subscription mapping, `billing_state='PAID'`, an immutable paid period satisfying `period_start <= now < period_end`, current latest funded instance/account authority where applicable, an approved executable instrument session and pre-cutoff weekday UTC eligibility. It samples `public.prop_venturas_risk_now()` after account/session lock waits. It does not rely on reconciliation projections alone or a client timestamp. Competition entries preserve their existing independent membership authority and billing exemption, while receiving the same session/weekend gate.

New owned read route: `GET /api/v1/trading/accounts/:accountId/entitlement?symbol=...`. It returns a current reason, independent account risk status, session/cutoff details, unresolved Friday intents, `asOf` and a bounded `validUntil`. The Engine independently rechecks writes. HTTP quote validity remains the Engine's responsibility; the API does not price orders.

Repository inspection found no separate reversal, position-size-increase or pending-order-modification route. Exposure creation proceeds through opening executions; closing takes a positive volume bounded by remaining position volume. Existing exposure-increasing protection changes are covered. History, charts and read APIs remain available.

Source: [apps/api/src/modules/trading/application/trading.service.ts:216](../../apps/api/src/modules/trading/application/trading.service.ts#L216); [apps/api/src/modules/trading/application/trading.service.ts:258](../../apps/api/src/modules/trading/application/trading.service.ts#L258); [apps/api/src/modules/trading/application/trading.service.ts:161](../../apps/api/src/modules/trading/application/trading.service.ts#L161); [packages/database/src/operations/market-session-authority.ts:220](../../packages/database/src/operations/market-session-authority.ts#L220).

## 7. Trading Engine entitlement implementation

Authoritative checks run in PostgreSQL transactions at order creation, pending activation and the actual opening-execution insertion boundary. An accepted order cannot rely on authorization sampled before paid-period expiry or Friday cutoff. Existing durable replays are recognized before new-effect authorization inside Engine persistence.

Production callers pass a current-quote validator that executes after transactional lock waits. Opening and closing services also carry the captured quote deadline; a newer quote cannot make an old captured execution price valid beyond its expiry. Provider `CLOSED`/`SUSPENDED` states are retained and block pricing. A trusted duplicate last-price closure signal is recorded before duplicate/queue rejection, preventing stale cached prices from reopening exposure.

Risk-increasing stop-loss changes (removal/loosening) require billing/session authority; protective tightening and TP changes preserve their existing validation. The pre-existing daily-risk account-day fence, account version, current risk state, order/position versions and execution journals remain in force. Billing state does not reset them.

Source: [apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.ts:158](../../apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.ts#L158); [apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts:344](../../apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts#L344); [apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts:92](../../apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts#L92); [apps/engine/src/modules/market-data/application/engine-market-data.ts:114](../../apps/engine/src/modules/market-data/application/engine-market-data.ts#L114); [apps/engine/src/modules/market-data/application/engine-market-data.ts:179](../../apps/engine/src/modules/market-data/application/engine-market-data.ts#L179).

## 8. Authoritative instrument session sources and evidence

**BLOCKED BY EXTERNAL DEPENDENCY for live calendar enablement.** Existing symbol specifications establish the 30 launch CFD symbols and pricing conventions, not their future broker hours. `ConfiguredBrokerCalendar` is a risk/account-day calendar, not an authoritative instrument trading-hours source.

The configured provider is BiQuote. Its [official API reference](https://biquote.io/docs/), inspected 2026-10-13, documents quotes, symbols, market statistics, news, economic events, candles and SignalR, with quote market-state/freshness metadata. Those published interfaces and the configured adapter do not establish dated per-instrument Friday closing times, IANA zones, DST/holiday exceptions and calendar provenance. This is an evidence limitation, not a claim about unavailable private broker capabilities.

The fallback is an immutable, validated authorized configuration contract: supported symbol, IANA `timeZone`, `authority`, `reference`, server-derived `approvedBy`, `verifiedAt`, half-open validity range, suspension state and explicit dated sessions with timezone offsets. Sessions are ordered/nonoverlapping, bounded to 250 over at most 35 days. The final supplied Friday session must identify the weekly close. An explicit `exceptionReason` supports an earlier Mon–Thu terminal session during a Friday holiday. Omitted sessions represent closures. Dated offset instants avoid ambiguous DST wall times.

Trading requires usable current validity and a known weekly close. Missing, malformed, stale or suspended evidence fails closed. No production schedule defaults or seed hours were added. All 30 symbols need authorized schedules before new trading is operational. Synthetic schedules appear only in factory-created test databases. Admin publication serializes versions, rejects unsupported/crypto symbols, validates freshness, derives the operator identity and appends an audit record.

Source: [packages/database/src/operations/market-session-authority.ts:4](../../packages/database/src/operations/market-session-authority.ts#L4); [packages/database/src/operations/market-session-authority.ts:30](../../packages/database/src/operations/market-session-authority.ts#L30); [packages/database/src/operations/market-session-authority.ts:120](../../packages/database/src/operations/market-session-authority.ts#L120); [apps/api/src/modules/billing/admin-billing.controller.ts:19](../../apps/api/src/modules/billing/admin-billing.controller.ts#L19); [packages/providers/src/market-data/biquote/biquote-schemas.ts:5](../../packages/providers/src/market-data/biquote/biquote-schemas.ts#L5).

## 9. Friday automatic closing implementation

The cutoff is exactly `authoritative weekly market close - 15 minutes`. At cutoff, both opening and pending activation reject new exposure. Discovery creates durable intents for remaining OPEN/CLOSING positions, with unique `(position_id, mandatory_close_at)` identity and an immutable source schedule reference. Already closed-market positions become UNRESOLVED rather than synthetic fills.

The Engine owns execution. It captures immutable command/volume identity per `(intent, position version)` before dispatch through the existing `PositionCloseService`. The existing execution-pricing, position version, financial lock order, close ledger, balance mutation journal and account-day fencing apply. A partial manual fill changes the position version and only the remaining volume is closed. Replays use the same captured command and volume, including after the deadline if the financial effect already exists.

Before a new Friday close effect, persistence verifies the intent, position/account, immutable request volume, original deadline, latest executable schedule and latest mandatory cutoff. This prevents using a stale intent to close early after an authorized schedule revision. It requires a valid current quote and captured quote deadline. Once the market is closed, new Friday effects stop; unresolved state remains visible. Durable execution evidence repairs a lost-response attempt projection.

`FRIDAY_SESSION_CLOSE` is present in shared contracts, application reason unions, PostgreSQL CHECK constraints, history validation and the Trader history label.

Source: [packages/database/src/operations/friday-close-queue.ts:11](../../packages/database/src/operations/friday-close-queue.ts#L11); [apps/engine/src/modules/orders/application/friday-close-worker.ts:39](../../apps/engine/src/modules/orders/application/friday-close-worker.ts#L39); [apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts:261](../../apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts#L261); [packages/contracts/src/trading/index.ts:112](../../packages/contracts/src/trading/index.ts#L112); [packages/database/src/migrations/0038_market_sessions_friday_closure.sql:41](../../packages/database/src/migrations/0038_market_sessions_friday_closure.sql#L41).

## 10. Worker scheduling and retry architecture

Existing payment reconciliation remains the scheduling entry point for Task 01 invoice reconciliation and `expireDueSubscriptions`. Expiry scans at most 250 due subscriptions per pass, locks through the accepted subscription authority, writes only the billing projection, emits an expiry outbox message once for that transition and records processing/completion heartbeat evidence.

Friday Worker planning runs every 5 seconds; Engine execution runs every 1 second and processes at most 100 claims per pass. Planning also runs inside the Engine so closing does not depend on the separate Worker being up. A transaction advisory gate deduplicates planners. Discovery is globally bounded to 500 position/intent candidates per pass and prioritizes executable deadlines. All discovered trading-account parents are locked in UUID order before implicit foreign-key locks; candidates are revalidated after locking.

Claims use PostgreSQL `FOR UPDATE SKIP LOCKED`, a random lease token and 30-second lease. Failed execution returns the intent to PENDING with a 5-second delay, while expired leases are reclaimable after restart. Finish updates require the same lease token. Actual execution/position state resolves duplicate processors; intent leasing is not a substitute for financial idempotency. Market-close expiry marks remaining work UNRESOLVED. No worker changes account balances or invents execution prices itself.

New workers clear their timers and await their active pass during shutdown before closing database resources. Existing payment reconciliation lifecycle is reused. Heartbeats are operational observations: a PROCESSING heartbeat that stops advancing must be treated as stale; it is not proof that all positions closed. Live scheduling and multi-process availability still require deployment validation.

Source: [apps/worker/src/payment-reconciliation-worker.ts:30](../../apps/worker/src/payment-reconciliation-worker.ts#L30); [apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts:30](../../apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts#L30); [apps/worker/src/friday-session-worker.ts:2](../../apps/worker/src/friday-session-worker.ts#L2); [apps/engine/src/modules/orders/application/friday-close-worker.ts:13](../../apps/engine/src/modules/orders/application/friday-close-worker.ts#L13); [packages/database/src/operations/friday-close-queue.ts:122](../../packages/database/src/operations/friday-close-queue.ts#L122); [apps/engine/src/main.ts:175](../../apps/engine/src/main.ts#L175); [apps/worker/src/main.ts:63](../../apps/worker/src/main.ts#L63).

## 11. Pending-order and liquidation protections

Pending activation rechecks durable subscription/session authority and current quote after account-lock waits. The actual opening execution repeats authority, so a delayed accepted/triggered order cannot bypass expiry or cutoff. Closed/suspended provider ticks cannot activate pending exposure. Blocked pending orders remain safely pending under existing behavior; cancellation remains available.

Manual reduction/close, SL, TP, breach liquidation and Friday safety closing are not gated by ordinary billing locks or UTC weekend new-trading restrictions. They retain independent runtime, position, quote and financial safety checks. Friday-specific session checks apply only to the new Friday reason. New close pricing does not use an expired captured quote.

Concurrency tests cover Friday versus MANUAL, STOP_LOSS, TAKE_PROFIT and BREACH_LIQUIDATION, requiring one settlement effect, one closing execution, one TRADE_SETTLEMENT balance mutation and exact resulting balance. A PostgreSQL lock-wait barrier also starts pending activation before cutoff, observes it waiting on the account lock, advances the trusted DB clock to cutoff, queues the Friday planner on that same lock and proves the pending order stays untriggered after both resume. Quote outage cannot fabricate a journal; market-close retry remains unresolved. Planner versus manual close also tests the parent/foreign-key lock ordering.

Source: [apps/engine/src/modules/orders/application/pending-trigger-service.ts:24](../../apps/engine/src/modules/orders/application/pending-trigger-service.ts#L24); [apps/engine/src/modules/orders/application/pending-trigger-service.ts:129](../../apps/engine/src/modules/orders/application/pending-trigger-service.ts#L129); [apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts:220](../../apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts#L220); [apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts:605](../../apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts#L605).

## 12. Trader subscription dashboard

`/app/subscriptions` displays backend-owned account size, evaluation/funded linkage, immutable weekly/unlock fees, billing state, current paid-period entitlement, independent risk status, paid-through/activation times, next per-subscription renewal deadline/window, upcoming week, payment obligations and pending invoices. All dates are labeled UTC. History uses bounded server pagination; old subscriptions and payment evidence remain accessible.

Confirmed future coverage is not presented as current trading entitlement. Billing and risk states are separate. Query failures clear authoritative data; mutation errors remain visible and retries preserve their durable identity. Invoice/history links use existing provider evidence and safe HTTPS URL validation.

The existing terminal fetches the owned backend entitlement for the selected account/symbol, aborts stale selection responses and invalidates the snapshot at its server deadline. New-order controls require that valid snapshot as well as existing runtime/quote readiness. Billing rejection, instrument session/cutoff and unresolved Friday closure alerts are visible. Existing position-closing controls, charts, analytics, quotes and history remain available under their original safety checks; the browser never authorizes execution.

Source: [apps/web/src/routes/subscriptions-route.tsx:20](../../apps/web/src/routes/subscriptions-route.tsx#L20); [apps/api/src/modules/billing/billing-read-service.ts:9](../../apps/api/src/modules/billing/billing-read-service.ts#L9); [apps/web/src/lib/billing-api.ts:144](../../apps/web/src/lib/billing-api.ts#L144); [apps/web/src/hooks/use-trading-entitlement.ts:3](../../apps/web/src/hooks/use-trading-entitlement.ts#L3); [apps/web/src/routes/trading-terminal-route.tsx:131](../../apps/web/src/routes/trading-terminal-route.tsx#L131).

## 13. Checkout and renewal interfaces

Weekly checkout uses actual product and billing read APIs. Only the five active One-Step weekly products are saleable. The UTC payment window comes from the backend. The UI explains next-Monday activation, approved weekday sessions and instrument-specific Friday closure, accepts an affiliate code, confirms invoice creation and routes to provider payment instructions/status.

Purchase/obligation/invoice requests reuse Task 01 endpoints. Stable sessionStorage retry keys are scoped to product/code/upcoming week and immutable obligation identity; rapid repeats are guarded. An uncertain invoice error reuses the same command on retry. A confirmed purchase releases its browser purchase scope for a future intentional purchase. The backend remains the final idempotency and deadline authority.

Payment status handles pending verification, CONFIRMED, MISMATCH_REVIEW, MANUAL_REVIEW, FAILED, EXPIRED and REFUNDED. Pending invoices poll every 10 seconds; terminal states provide explicit refresh. Expiry copy explains that only verified qualifying delayed settlement may restore coverage. Raw provider credentials, callback signatures and provider metadata are not displayed.

Source: [apps/web/src/routes/weekly-checkout-route.tsx:18](../../apps/web/src/routes/weekly-checkout-route.tsx#L18); [apps/web/src/routes/billing-payment-route.tsx:16](../../apps/web/src/routes/billing-payment-route.tsx#L16); [apps/web/src/lib/billing-api.ts:132](../../apps/web/src/lib/billing-api.ts#L132); [apps/api/src/modules/billing/initiate-billing-payment.ts:21](../../apps/api/src/modules/billing/initiate-billing-payment.ts#L21).

## 14. Funded unlocking UI

Billing-locked funded cards explain recoverability, normal weekly price, exact backend flat 3× amount, upcoming window/deadline/week, waiver of missed weeks and preservation of balances/history. Unlock uses the existing `FUNDED_UNLOCK` obligation and invoice lifecycle. The frontend does not multiply prices or calculate a new penalty. A funded link leads from the existing funded screen to subscriptions.

Independent risk/compliance restrictions remain explicit. The UI does not promise that paying a billing obligation removes them or that an invoice/confirmed future week makes closed-session trading available.

Source: [apps/web/src/routes/subscriptions-route.tsx:185](../../apps/web/src/routes/subscriptions-route.tsx#L185); [apps/web/src/routes/funded-route.tsx:94](../../apps/web/src/routes/funded-route.tsx#L94); [apps/api/src/modules/billing/billing-read-service.ts:24](../../apps/api/src/modules/billing/billing-read-service.ts#L24).

## 15. Affiliate and payout interfaces

Affiliate views bind to the authenticated customer or affiliate owner. They show owned codes, sticky attached referral code, accepted 40%/10% constants, actual recorded commissions, original payment references and stored commission basis. History is paginated. Funded unlock copy identifies NORMAL_WEEKLY_FEE as its commission basis; no unrecorded affiliate payout is invented.

Existing payout UI/profit/history components remain. Current eligibility includes backend `paymentWindowOpen` and `billingAllowed`; new requests are disabled outside the UTC weekend window or under billing lock. Copy shows 60%, 70%, 80%, 90%, 100%, then 100%. Historical and pending requests stay visible. The existing payout mutation path independently enforces ownership, billing, risk, KYC, open-position/order and financial fences.

Source: [apps/web/src/routes/affiliate-route.tsx:10](../../apps/web/src/routes/affiliate-route.tsx#L10); [apps/api/src/modules/billing/billing-read-service.ts:58](../../apps/api/src/modules/billing/billing-read-service.ts#L58); [apps/web/src/routes/payouts-route.tsx:177](../../apps/web/src/routes/payouts-route.tsx#L177); [apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts:283](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts#L283).

## 16. Admin billing and operations dashboard

Existing Admin shell adds `/billing`. `GET /api/v1/admin/billing` requires PAYMENTS_READ, PRODUCTS_READ and ACCOUNT_OPERATIONS_READ. It shows the five active weekly products, subscriptions/locks, renewal anchors and paid periods, purchase/renew/unlock obligations, invoices and settlement/provider evidence, review states, waived periods, recorded revenue/commission liability, immutable ledger entries, sticky attribution, per-payment recorded code evidence, schedules/provenance, attempts/intents and worker heartbeats. History views paginate in bounded pages; existing payout/payment-review routes are linked.

Accepted records retain obligation and commission code IDs, allowing payment-level code-change evidence to be reviewed. No new standalone affiliate-switch history or affiliate payout writer was introduced.

`POST /api/v1/admin/billing/schedules` requires PRODUCTS_MANAGE, Origin/CSRF, supported launch CFD symbol and the strict validated configuration contract. The server derives the approving principal, serializes per-symbol publication, rejects stale/version conflicts, and writes an immutable schedule with existing `rule_audit_history` evidence. The existing Admin client enforces credentialed admin-only routes and response envelopes. The form requires confirmation before publication. No unrestricted subscription override or risk-reset action was added.

Browser admin fixtures demonstrate rendering only; real HTTP tests exercise credentials, ownership, read permissions, manage permission, CSRF, unsupported symbols and validation rejection. The publication test uses a mocked DB transaction; production broker provenance is still external.

Source: [apps/admin/src/routes/billing-route.tsx:78](../../apps/admin/src/routes/billing-route.tsx#L78); [apps/api/src/modules/billing/admin-billing.controller.ts:63](../../apps/api/src/modules/billing/admin-billing.controller.ts#L63); [apps/api/src/modules/billing/admin-billing.controller.ts:77](../../apps/api/src/modules/billing/admin-billing.controller.ts#L77); [apps/api/src/modules/billing/billing-read-service.ts:82](../../apps/api/src/modules/billing/billing-read-service.ts#L82); [apps/api/src/modules/billing/billing-views-http.integration.test.ts:151](../../apps/api/src/modules/billing/billing-views-http.integration.test.ts#L151).

## 17. Marketing and obsolete UI cleanup

Trader catalog filters new sales to One-Step and removes the $5K tier. Product cards label weekly prices and show frozen activity permissions. Static marketing uses a generated display-only JSON catalog derived at build time from accepted shared `PROP_VENTURAS_PRICES`; build/lint verifies exact equality. Marketing retains its original restricted runtime dependencies and does not import backend authority. All five sizes/prices are represented, with UTC billing, unlocking and 60–100 progression copy.

The obsolete Trader one-time checkout and bundle-builder source/routes are removed; `/app/bundles` redirects to the current catalog. Their coupon/bundle-sale interaction tests were replaced by weekly behavior tests. Exact large-money display coverage was retained in the new billing UI tests. Historical payment-status parsing, account records, old model types, analytics filters and existing Admin bundle-order evidence remain necessary and are preserved. The Admin inventory creation form removes the obsolete $5K sale option; historical inventory rows still render.

A source scan across Web, Marketing and Admin was recorded at `/tmp/prop-venturas-task02-frontend-reference-scan.txt`. Remaining two/three-step references are historical record readers/analytics, remaining old account-size fixtures exercise history, and remaining weekend rule fields are existing operational/purchased-rule interfaces; the authoritative Engine UTC gate applies regardless. No database rows or financial dependencies were deleted.

Source: [apps/web/src/routes/challenge-catalog-route.tsx:47](../../apps/web/src/routes/challenge-catalog-route.tsx#L47); [apps/web/src/components/challenge-products.tsx:1](../../apps/web/src/components/challenge-products.tsx#L1); [apps/web/src/app/app.tsx:143](../../apps/web/src/app/app.tsx#L143); [apps/admin/src/routes/inventory-route.tsx:204](../../apps/admin/src/routes/inventory-route.tsx#L204); [apps/marketing/scripts/weekly-catalog.mjs:6](../../apps/marketing/scripts/weekly-catalog.mjs#L6); [apps/marketing/src/routes/evaluation-route.tsx:44](../../apps/marketing/src/routes/evaluation-route.tsx#L44).

## 18. Security and financial safeguards

Ownership remains cookie/principal based. Trader views cannot select another user's identity; Admin reads/actions enforce existing permissions. Schedule publication enforces strict JSON, Origin/CSRF and audit identity. Provider links reject non-HTTPS/userinfo URLs; views expose selected safe fields rather than raw provider metadata or secrets.

New-effect authority uses current DB time after financial/session lock waits and immutable paid periods. Schedule publication and order/close readers coordinate with exclusive/shared per-symbol advisory locks. Friday planning discovers without child locks, locks all financial account parents in deterministic order, then inserts/revalidates. Existing funded/account-day fencing remains intact. Ordinary billing failure cannot write canonical risk ACTIVE/FAILED, clear daily authority, deduct subscription money from simulated balances, or remove histories.

Close requests reuse durable financial idempotency, account/position versions, current quotes, balance journals and metrics. Duplicate/restarted Friday claims are projections of those effects, not new financial authority. Factory-only fixture helpers create complete funded parents and synthetic session evidence without changing balances, principal, rules or journal assertions. No production use of test clocks or synthetic session schedules is wired.

Source: [packages/database/src/operations/market-session-authority.ts:220](../../packages/database/src/operations/market-session-authority.ts#L220); [packages/database/src/operations/friday-close-queue.ts:60](../../packages/database/src/operations/friday-close-queue.ts#L60); [packages/database/src/test-utils/isolated-test-database.ts:398](../../packages/database/src/test-utils/isolated-test-database.ts#L398); [packages/database/src/test-utils/isolated-test-database.ts:557](../../packages/database/src/test-utils/isolated-test-database.ts#L557).

## 19. Database migrations

Forward-only 0038 adds `instrument_session_schedules`, `friday_close_intents`, `friday_close_attempts`, lookup/work-queue indexes, unique request identities and the FRIDAY_SESSION_CLOSE execution constraint. It protects schedule rows against update/delete and protects close attempt request identity while permitting outcome/evidence updates.

0039 adds `worker_heartbeats` for processing/completion observations. Matching Drizzle snapshots and journal append accompany both. The journal's accepted first 38 entries compare structurally equal; 0037 SQL and snapshot compare byte-for-byte equal. Total migration count is 40; tests enumerate 127 public application tables including the existing SQL-only operational table.

Migrations were applied only through factory-created isolated PostgreSQL databases with explicit test/destructive authorization. Test database cleanup is factory-scoped. No `pnpm db:migrate` was run against ordinary development/production data. No schedule seed migration, destructive legacy cleanup, ledger reset or applied-history rewrite was performed.

Source: [packages/database/src/migrations/0038_market_sessions_friday_closure.sql:1](../../packages/database/src/migrations/0038_market_sessions_friday_closure.sql#L1); [packages/database/src/migrations/0039_billing_worker_observability.sql:1](../../packages/database/src/migrations/0039_billing_worker_observability.sql#L1); [packages/database/src/schema/trading/friday-close-intents.ts:1](../../packages/database/src/schema/trading/friday-close-intents.ts#L1); [packages/database/src/schema/trading/instrument-session-schedules.ts:1](../../packages/database/src/schema/trading/instrument-session-schedules.ts#L1); [packages/database/src/schema/operations/worker-heartbeats.ts:1](../../packages/database/src/schema/operations/worker-heartbeats.ts#L1).

## 20. All tests and command results

Final commands completed successfully against the implementation worktree. Counts below are terminal results; Turbo cache reuse is identified separately. The integration command completed all four sequential stages rather than stopping after a partial pass.

| Command                                                                        | Exit/result | Actual completed evidence                                                                                                                                       | Preserved log                                                                                   |
| ------------------------------------------------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `pnpm test`                                                                    | 0 / PASS    | 158 files, 2,020 tests; 18/18 Turbo tasks (17 cached). The prior full uncached frontend run also passed all 518 Web and 113 Admin tests after bounding workers. | `/tmp/prop-venturas-task02-unit-final-verified.log`; `/tmp/prop-venturas-task02-unit-final.log` |
| `pnpm db:test:integration`                                                     | 0 / PASS    | 60 files, 884 tests: Database 242, API 376, Engine 259, Worker 7. No skipped or failed tests in the completed full run.                                         | `/tmp/prop-venturas-task02-integration-final-verified.log`                                      |
| `pnpm lint`                                                                    | 0 / PASS    | 19/19 tasks, zero reported lint warnings/errors (18 cached)                                                                                                     | `/tmp/prop-venturas-task02-lint-terminal-pass.log`                                              |
| `pnpm typecheck`                                                               | 0 / PASS    | 19/19 tasks (18 cached)                                                                                                                                         | `/tmp/prop-venturas-task02-typecheck-terminal-pass.log`                                         |
| `pnpm build`                                                                   | 0 / PASS    | 13/13 tasks (12 cached); includes static marketing catalog verification and production frontend bundles                                                         | `/tmp/prop-venturas-task02-build-terminal-pass.log`                                             |
| `pnpm db:check`                                                                | 0 / PASS    | Drizzle metadata consistency                                                                                                                                    | `/tmp/prop-venturas-task02-db-check-final-verified.log`                                         |
| `pnpm audit --audit-level moderate`                                            | 0 / PASS    | No known vulnerabilities reported                                                                                                                               | `/tmp/prop-venturas-task02-audit-final.log`                                                     |
| `pnpm format:check`                                                            | 0 / PASS    | Repository's matched files; docs are ignored by the root configuration                                                                                          | `/tmp/prop-venturas-task02-format-final-verified.log`                                           |
| Explicit report Prettier check with `--ignore-path /dev/null`                  | 0 / PASS    | This report only; accepted documentation untouched                                                                                                              | `/tmp/prop-venturas-task02-report-format-check.log`                                             |
| `git diff --check` and new-file `git diff --no-index --check /dev/null <path>` | 0 / PASS    | Tracked changes plus every new Task 02 untracked file                                                                                                           | Final checks recorded in section 22 and `/tmp/prop-venturas-task02-final-preservation.json`     |

Integration environment: `APP_ENV=test`, `NODE_ENV=test`, `ALLOW_DESTRUCTIVE_TEST_DATABASE=true`, `MIGRATION_MODE=apply`, `MIGRATION_DEPLOYMENT_CONTEXT=test`; local PostgreSQL on port 5433 with dedicated `propfirm_v2_test` factory connection and Redis on port 6380. Each database suite creates its own branded `_test_vitest_…` database, applies the forward migrations there and destroys only that factory database. No ordinary database migration command was executed. CI configuration was inspected at `.github/workflows/ci.yml`; it invokes these same gates with service-backed test isolation. No remote CI run exists for this uncommitted overlay.

### Test coverage and limits

| Required behavior                                                                                                                                         | Executable evidence                                                                                                                                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current paid evaluation, pre-Monday activation, half-open period expiry, billing locks, risk failure after payment                                        | `weekly-trading-entitlement.integration.test.ts`; accepted `weekly-billing.integration.test.ts` with real Engine authority added to late-restoration and funded-unlock cases |
| API rejects unpaid commands before forwarding; ownership                                                                                                  | `trading.service.test.ts`; billing credential/ownership HTTP suites                                                                                                          |
| Pending activation/execution after billing expiry or cutoff                                                                                               | Real order/opening persistence tests; lock-wait race observes two queued account-lock operations and rejects stale activation after DB clock advances                        |
| UTC weekends, instrument cutoff, distinct early closes, DST instants, holiday omission/earlier weekly terminal session, missing/stale/suspended schedules | `market-session-authority.test.ts`; real PostgreSQL entitlement suite                                                                                                        |
| No crypto trading instrument                                                                                                                              | Launch symbol registry, PostgreSQL schedule symbol CHECK and Admin HTTP unsupported-symbol rejection; crypto invoice methods retained                                        |
| Billing-locked manual, SL, TP and liquidation safety                                                                                                      | Reducing settlement cases, concurrent MANUAL/STOP_LOSS/TAKE_PROFIT/BREACH_LIQUIDATION races, existing close/risk suites                                                      |
| Duplicate planning/claims, stale lease and restart, financial idempotency                                                                                 | Durable queue claim/reclaim tests, existing close replay tests and Engine processor recreation test using real PostgreSQL settlement                                         |
| Friday full/remainder close, partial manual fill, quote outage/recovery, market-close retry                                                               | Immutable command/volume tests; valid remaining volume, one real journal/execution effect, no invented evidence on outage, UNRESOLVED after deadline                         |
| Planner versus manual close                                                                                                                               | Real account-parent/foreign-key concurrency case with exact balance and one execution                                                                                        |
| Provider CLOSED/SUSPENDED and duplicate closure signal                                                                                                    | BiQuote mapper tests and EngineMarketData tests; live provider behavior is not established by these fixtures                                                                 |
| Five weekly products and amounts, 3× immutable unlock, exact large-money strings                                                                          | Shared catalog tests, generated marketing contract checks, Trader catalog and 14-case weekly billing UI suite                                                                |
| Payment statuses, stable failed-invoice retry, weekend entry, billing versus risk restrictions                                                            | Weekly UI suite and existing checkout/history/terminal/funded/payout tests                                                                                                   |
| Affiliate 40/10, unlock basis, real recorded commissions and owner-safe read views                                                                        | Accepted real billing integration plus new read views and affiliate UI test                                                                                                  |
| Admin credential/read/manage boundaries, CSRF, strict schedules, audit insert                                                                             | Billing views HTTP suite; actual billing read SQL is exercised against isolated PostgreSQL; schedule publication HTTP transaction is mocked                                  |
| Financial/principal/daily-risk regressions                                                                                                                | Full database/API/Engine/Worker stages, C1 payout/lock-order cases and original 52-case UTC risk boundary suite                                                              |

The Friday processor recreation test uses a simulated runtime ownership flag and a dispatch adapter connected to real PostgreSQL close persistence. It verifies the worker's captured durable request, retry state, one settlement effect and heartbeat; it is not a live broker or full application-process restart test. The separate existing service/runtime suites cover pricing/readiness and recovery behavior.

### Browser checks

The Browser plugin was unavailable. Per the frontend testing skill, Playwright CLI was used as the fallback with the task-owned session `prop-venturas-task02` and local Trader/Admin servers on ports 5176/5177. Network routes were explicit **UI fixtures**, not live backend financial evidence. No real payment or schedule-publication action was submitted.

Visually inspected screenshots:

- Subscription dashboard desktop dark, 1440×1100: `/tmp/.playwright-cli/page-2026-10-13T14-25-57-729Z.png`.
- Subscription dashboard mobile dark, 390×844: `/tmp/.playwright-cli/page-2026-10-13T14-29-01-574Z.png`.
- Updated subscription dashboard mobile light with reduced motion: `/tmp/.playwright-cli/page-2026-10-13T15-24-56-150Z.png`.
- Weekly checkout mobile light: `/tmp/.playwright-cli/page-2026-10-13T15-27-28-475Z.png`.
- Affiliate history mobile light: `/tmp/.playwright-cli/page-2026-10-13T15-27-50-108Z.png`.
- Payment review mobile light: `/tmp/.playwright-cli/page-2026-10-13T15-29-00-963Z.png`.
- Admin billing desktop dark: `/tmp/.playwright-cli/page-2026-10-13T15-30-04-929Z.png`.
- Admin billing mobile dark: `/tmp/.playwright-cli/page-2026-10-13T15-31-00-164Z.png`.

Checked theme switching and billing refresh, status/amount wrapping and existing semantic tokens. Admin tables scroll within their containers; mobile document width measured 390 for a 390-pixel viewport, and reduced-motion emulation was confirmed. The final Admin fixture console reported 0 errors and 0 warnings. Initial missing-backend fixtures and one incorrect diagnostic navigation were corrected during QA; this is not a claim that a real authenticated live session ran. Browser/server processes created for this task were stopped.

### Earlier attempts and corrections

Earlier logs remain at `/tmp/prop-venturas-task02-*.log`; failures are not counted as successful verification. Implementational iterations included strict optional-property typing, API column/envelope corrections found by real reads, market close reason propagation, static-marketing dependency-boundary enforcement, and current session/quote checks after transactional waits. No mandatory financial assertion was removed to get a passing gate.

| Earlier failed attempt                                           | Correction and final evidence                                                                                                                   |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial typecheck/lint/metadata attempts                         | Fixed actual contracts, allowed imports and 40-migration/127-table inventory; final typecheck/lint/Drizzle gates PASS                           |
| Engine invocation without required test env                      | Safe configuration rejected it; reran with explicit isolated test authorization, not against ordinary data                                      |
| Overlapping/unbounded suites caused setup or UI loading timeouts | Engine integration bounded to 2 workers; Web/Admin unit suites bounded to 4 each; final regression run PASS without timeout/assertion weakening |
| API foundation omitted the five new routes                       | Extended exact route inventory; all 376 API integration tests PASS                                                                              |
| Affiliate HTTP fixture omitted new pagination argument           | Updated the interface expectation; owner/permission rejection assertions retained                                                               |
| Legacy funded fixtures lacked funded parent/instance records     | Added factory-only durable funded carryover fixture; original hedging/cancellation and financial expectations retained                          |
| New concurrency observation counted only direct blocker PIDs     | Corrected observation to the queued account-lock waits; final lock-wait case and all 259 Engine tests PASS                                      |

A one-case filtered diagnostic run (`-t 'samples Friday authority'`) passed with the other 24 cases deselected; the final full integration run subsequently executed every case with no skips. The implementation report and accepted-source manifest were reviewed separately from executable financial evidence.

## 21. External dependencies and operational blockers

| Dependency                                                    | Status                               | Exact remaining evidence                                                                                                                                                     |
| ------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approved broker/provider schedules for each launch CFD symbol | BLOCKED BY EXTERNAL DEPENDENCY       | Authorized dated session document, provenance, IANA zone, DST/holiday/early-close evidence and refresh ownership; each unsupported symbol remains unavailable                |
| Production Friday scheduler/Engine/quotes                     | IMPLEMENTED BUT NOT FULLY VERIFIED   | Live process startup/shutdown, authoritative schedule population, valid real quote/pricing, operational throughput, outage/restart/alert response and final closing evidence |
| Live merchant invoices/callback settlement                    | IMPLEMENTED BUT NOT FULLY VERIFIED   | Existing provider configuration and verified external invoice/callback lifecycle; no live payment was created during this task                                               |
| Remote CI for new code                                        | NOT IMPLEMENTED in this review stage | No new commit/push is authorized; local checks do not substitute for new-SHA CI                                                                                              |
| Automated trading-hours feed import                           | NOT IMPLEMENTED                      | No verified provider contract for the required calendar established; manual validated configuration is implemented                                                           |

No external blocker was bypassed with invented schedules, prices, executions or payment evidence. Code presence, isolated tests and fixture browser screens are distinct from live operational proof.

## 22. Exact Git status and diff summary

Captured with the user-requested final commands. The tracked diff is the **combined accepted Task 01 + Task 02 overlay**; untracked additions are separate. No staged paths are present. Expanded untracked listing includes all accepted Task 01 additions and new Task 02 files.

```text
$ git branch --show-current
task/p0-biz-001-weekly-subscriptions
$ git rev-parse HEAD
0ed2eda3a701a76a122bd271b1c28d01d70d6856
$ git diff --cached --name-status
(no output)
$ git diff --check
(no output)
```

### Exact status

```text
 M apps/admin/package.json
 M apps/admin/src/app/app.tsx
 M apps/admin/src/components/admin-shell.tsx
 M apps/admin/src/routes/inventory-route.tsx
 M apps/api/package.json
 M apps/api/src/api-foundation.integration.test.ts
 M apps/api/src/modules/api-read-surfaces.integration.test.ts
 M apps/api/src/modules/commerce/application/commerce-api-use-cases.ts
 M apps/api/src/modules/commerce/application/payment-ports.ts
 M apps/api/src/modules/commerce/application/payment-settlement.ts
 M apps/api/src/modules/commerce/commerce.module.ts
 M apps/api/src/modules/commerce/domain/commerce-domain.ts
 M apps/api/src/modules/commerce/domain/paid-order-policy.ts
 M apps/api/src/modules/commerce/domain/product-snapshot.ts
 M apps/api/src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts
 M apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts
 M apps/api/src/modules/commerce/infrastructure/drizzle-commerce-read-persistence.ts
 M apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts
 M apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts
 M apps/api/src/modules/funded/domain/funded-domain.test.ts
 M apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.integration.test.ts
 M apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts
 M apps/api/src/modules/payouts/domain/payout-policy.test.ts
 M apps/api/src/modules/payouts/domain/payout-policy.ts
 M apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts
 M apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts
 M apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts
 M apps/api/src/modules/trading/application/trading.service.test.ts
 M apps/api/src/modules/trading/application/trading.service.ts
 M apps/api/src/modules/trading/infrastructure/trade-history-read.persistence.ts
 M apps/api/src/modules/trading/presentation/trading.controller.ts
 M apps/api/src/platform/http/api-error.filter.ts
 M apps/engine/package.json
 M apps/engine/src/main.ts
 M apps/engine/src/modules/market-data/application/engine-market-data.test.ts
 M apps/engine/src/modules/market-data/application/engine-market-data.ts
 M apps/engine/src/modules/orders/application/execution-service.ts
 M apps/engine/src/modules/orders/application/order-service.ts
 M apps/engine/src/modules/orders/application/pending-trigger-service.ts
 M apps/engine/src/modules/orders/application/ports.ts
 M apps/engine/src/modules/orders/application/position-close-service.ts
 M apps/engine/src/modules/orders/domain/protection-modification.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.integration.test.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.integration.test.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.integration.test.ts
 M apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts
 M apps/engine/src/modules/orders/presentation/engine-trading-ingress-handler.ts
 M apps/marketing/package.json
 M apps/marketing/src/components/evaluation-cards.tsx
 M apps/marketing/src/data/evaluation-catalog.ts
 M apps/marketing/src/data/site.ts
 M apps/marketing/src/routes/evaluation-route.tsx
 M apps/marketing/src/routes/home-route.tsx
 M apps/marketing/src/test/marketing-site.test.tsx
 M apps/marketing/src/test/static-contracts.test.ts
 M apps/web/package.json
 M apps/web/src/app/app.tsx
 M apps/web/src/components/app-shell.tsx
 M apps/web/src/components/challenge-products.tsx
 M apps/web/src/components/trading/order-ticket.tsx
 M apps/web/src/components/trading/trade-history-panel.tsx
 M apps/web/src/lib/account-operations-api.ts
 M apps/web/src/lib/date-display.ts
 M apps/web/src/lib/trading-api.ts
 D apps/web/src/routes/bundle-builder-route.tsx
 M apps/web/src/routes/challenge-catalog-route.tsx
 D apps/web/src/routes/challenge-checkout-route.tsx
 M apps/web/src/routes/funded-route.tsx
 M apps/web/src/routes/payouts-route.tsx
 M apps/web/src/routes/trading-terminal-route.tsx
 M apps/web/src/test/challenge-commerce.test.tsx
 M apps/web/src/test/commerce-test-fixtures.tsx
 M apps/web/src/test/funded-route.test.tsx
 M apps/web/src/test/landing.test.tsx
 M apps/web/src/test/trading-terminal.test.tsx
 M apps/worker/src/main.ts
 M packages/contracts/src/trading/index.ts
 M packages/database/src/admin-identity.integration.test.ts
 M packages/database/src/auth-token-foundation.integration.test.ts
 M packages/database/src/challenge-reset-orders.integration.test.ts
 M packages/database/src/challenge-review-request-evidence.integration.test.ts
 M packages/database/src/challenge-reviews-internal-identity.integration.test.ts
 M packages/database/src/commerce-promotions-foundation.integration.test.ts
 M packages/database/src/database.integration.test.ts
 M packages/database/src/financial-persistence.integration.test.ts
 M packages/database/src/funded-scaling-foundation.integration.test.ts
 M packages/database/src/manual-kyc-foundation.integration.test.ts
 M packages/database/src/migrations/meta/_journal.json
 M packages/database/src/multi-account-checkout-capacity.integration.test.ts
 M packages/database/src/operations/index.ts
 M packages/database/src/prop-venturas-legacy-upgrade.integration.test.ts
 M packages/database/src/schema/challenges/challenge-products.ts
 M packages/database/src/schema/commerce/payments.ts
 M packages/database/src/schema/index.ts
 M packages/database/src/schema/operations/index.ts
 M packages/database/src/schema/trading/index.ts
 M packages/database/src/schema/trading/trade-executions.ts
 M packages/database/src/support-workspace-foundation.integration.test.ts
 M packages/database/src/test-utils/index.ts
 M packages/database/src/test-utils/isolated-test-database.ts
 M packages/database/src/trading.integration.test.ts
 M packages/providers/src/market-data/biquote/biquote-mapper.ts
 M packages/providers/src/market-data/biquote/biquote-market-data-provider.test.ts
 M packages/providers/src/market-data/biquote/biquote-schemas.ts
 M packages/providers/src/market-data/normalized-tick.ts
 M packages/providers/src/payments/mock/mock-payment-provider.ts
 M packages/shared/src/challenge-products/challenge-products.test.ts
 M packages/shared/src/challenge-products/index.ts
 M packages/shared/src/time/index.ts
?? apps/admin/src/routes/billing-route.tsx
?? apps/api/src/modules/billing/
?? apps/engine/src/modules/orders/application/friday-close-worker.ts
?? apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts
?? apps/marketing/scripts/weekly-catalog.mjs
?? apps/marketing/src/data/weekly-products.json
?? apps/web/src/hooks/use-trading-entitlement.ts
?? apps/web/src/lib/billing-api.ts
?? apps/web/src/routes/affiliate-route.tsx
?? apps/web/src/routes/billing-payment-route.tsx
?? apps/web/src/routes/subscriptions-route.tsx
?? apps/web/src/routes/weekly-checkout-route.tsx
?? apps/web/src/test/weekly-billing-ui.test.tsx
?? apps/worker/src/friday-session-worker.ts
?? docs/10-reference/p0-biz-001-legacy-deletion-inventory.sql
?? docs/10-reference/p0-biz-001-task-01-implementation-report.md
?? docs/10-reference/p0-biz-001-task-02-implementation-report.md
?? packages/database/src/market-session-authority.test.ts
?? packages/database/src/migrations/0037_weekly_subscriptions.sql
?? packages/database/src/migrations/0038_market_sessions_friday_closure.sql
?? packages/database/src/migrations/0039_billing_worker_observability.sql
?? packages/database/src/migrations/meta/0037_snapshot.json
?? packages/database/src/migrations/meta/0038_snapshot.json
?? packages/database/src/migrations/meta/0039_snapshot.json
?? packages/database/src/operations/friday-close-queue.ts
?? packages/database/src/operations/market-session-authority.ts
?? packages/database/src/operations/subscription-authority.ts
?? packages/database/src/operations/worker-heartbeat.ts
?? packages/database/src/schema/billing/
?? packages/database/src/schema/operations/worker-heartbeats.ts
?? packages/database/src/schema/trading/friday-close-intents.ts
?? packages/database/src/schema/trading/instrument-session-schedules.ts
?? packages/shared/src/time/weekly-billing.test.ts
?? packages/shared/src/time/weekly-billing.ts
```

### Exact tracked diff stat

```text
 apps/admin/package.json                            |   2 +-
 apps/admin/src/app/app.tsx                         |   2 +
 apps/admin/src/components/admin-shell.tsx          |   1 +
 apps/admin/src/routes/inventory-route.tsx          |   1 -
 apps/api/package.json                              |   2 +-
 apps/api/src/api-foundation.integration.test.ts    |  10 +
 .../modules/api-read-surfaces.integration.test.ts  |  10 +-
 .../commerce/application/commerce-api-use-cases.ts |   7 +-
 .../modules/commerce/application/payment-ports.ts  |   4 +
 .../commerce/application/payment-settlement.ts     |  48 +-
 apps/api/src/modules/commerce/commerce.module.ts   |  89 ++-
 .../src/modules/commerce/domain/commerce-domain.ts |   9 +-
 .../modules/commerce/domain/paid-order-policy.ts   |   2 +-
 .../modules/commerce/domain/product-snapshot.ts    |  14 +-
 .../drizzle-bundle-commerce.integration.test.ts    |  19 +-
 .../infrastructure/drizzle-commerce-persistence.ts |  20 +-
 .../drizzle-commerce-read-persistence.ts           |  37 +-
 .../infrastructure/drizzle-payment-persistence.ts  | 509 +++++++++--------
 .../internal-payment-reconciliation.controller.ts  |   7 +-
 .../modules/funded/domain/funded-domain.test.ts    |   1 -
 ...le-universal-funded-service.integration.test.ts |   2 +-
 .../drizzle-universal-funded-service.ts            | 238 +++++---
 .../modules/payouts/domain/payout-policy.test.ts   |  18 +-
 .../src/modules/payouts/domain/payout-policy.ts    |   1 -
 ...le-universal-payout-service.integration.test.ts |  28 +-
 .../drizzle-universal-payout-service.ts            |  15 +
 .../p0-risk-002c1-lock-order.integration.test.ts   |   2 +-
 .../trading/application/trading.service.test.ts    |  36 ++
 .../modules/trading/application/trading.service.ts |  73 ++-
 .../trade-history-read.persistence.ts              |   1 +
 .../trading/presentation/trading.controller.ts     |  10 +
 apps/api/src/platform/http/api-error.filter.ts     |  12 +
 apps/engine/package.json                           |   2 +-
 apps/engine/src/main.ts                            |   5 +
 .../application/engine-market-data.test.ts         |  44 ++
 .../market-data/application/engine-market-data.ts  |  16 +
 .../orders/application/execution-service.ts        |  17 +-
 .../modules/orders/application/order-service.ts    |  15 +-
 .../orders/application/pending-trigger-service.ts  |  18 +-
 .../engine/src/modules/orders/application/ports.ts |   7 +
 .../orders/application/position-close-service.ts   |   9 +
 .../orders/domain/protection-modification.ts       |  10 +
 ...tgres-execution-persistence.integration.test.ts |  17 +-
 .../postgres-execution-persistence.ts              |  21 +-
 .../postgres-order-persistence.integration.test.ts |  30 +-
 .../infrastructure/postgres-order-persistence.ts   |  23 +-
 .../postgres-position-close-persistence.ts         |  55 ++
 ...res-protection-modification.integration.test.ts |   4 +
 .../postgres-protection-modification.ts            |   4 +
 .../presentation/engine-trading-ingress-handler.ts |   5 +
 apps/marketing/package.json                        |   4 +-
 apps/marketing/src/components/evaluation-cards.tsx |   3 +-
 apps/marketing/src/data/evaluation-catalog.ts      |  10 +-
 apps/marketing/src/data/site.ts                    |   2 +-
 apps/marketing/src/routes/evaluation-route.tsx     |  20 +-
 apps/marketing/src/routes/home-route.tsx           |   2 +-
 apps/marketing/src/test/marketing-site.test.tsx    |   8 +-
 apps/marketing/src/test/static-contracts.test.ts   |  13 +-
 apps/web/package.json                              |   2 +-
 apps/web/src/app/app.tsx                           |  26 +-
 apps/web/src/components/app-shell.tsx              |  48 +-
 apps/web/src/components/challenge-products.tsx     |  13 +-
 apps/web/src/components/trading/order-ticket.tsx   |   5 +-
 .../src/components/trading/trade-history-panel.tsx |   1 +
 apps/web/src/lib/account-operations-api.ts         |  12 +
 apps/web/src/lib/date-display.ts                   |   8 +
 apps/web/src/lib/trading-api.ts                    |   1 +
 apps/web/src/routes/bundle-builder-route.tsx       | 348 ------------
 apps/web/src/routes/challenge-catalog-route.tsx    |  12 +-
 apps/web/src/routes/challenge-checkout-route.tsx   | 622 ---------------------
 apps/web/src/routes/funded-route.tsx               |   3 +
 apps/web/src/routes/payouts-route.tsx              |  12 +-
 apps/web/src/routes/trading-terminal-route.tsx     |  56 +-
 apps/web/src/test/challenge-commerce.test.tsx      | 240 +-------
 apps/web/src/test/commerce-test-fixtures.tsx       |  12 +-
 apps/web/src/test/funded-route.test.tsx            |   7 +-
 apps/web/src/test/landing.test.tsx                 |  14 +-
 apps/web/src/test/trading-terminal.test.tsx        |  15 +
 apps/worker/src/main.ts                            |   5 +-
 packages/contracts/src/trading/index.ts            |   8 +-
 .../src/admin-identity.integration.test.ts         |   4 +-
 .../src/auth-token-foundation.integration.test.ts  |   6 +-
 .../src/challenge-reset-orders.integration.test.ts |   4 +-
 ...nge-review-request-evidence.integration.test.ts |   6 +-
 ...e-reviews-internal-identity.integration.test.ts |   4 +-
 ...merce-promotions-foundation.integration.test.ts |   6 +-
 packages/database/src/database.integration.test.ts |  11 +-
 .../src/financial-persistence.integration.test.ts  |  18 +-
 .../funded-scaling-foundation.integration.test.ts  |   4 +-
 .../src/manual-kyc-foundation.integration.test.ts  |   4 +-
 .../database/src/migrations/meta/_journal.json     |  21 +
 ...i-account-checkout-capacity.integration.test.ts |   8 +-
 packages/database/src/operations/index.ts          |   4 +
 .../src/prop-venturas-legacy-upgrade.integration.test.ts | 106 +++-
 .../src/schema/challenges/challenge-products.ts    |   5 +
 packages/database/src/schema/commerce/payments.ts  |  18 +-
 packages/database/src/schema/index.ts              |   1 +
 packages/database/src/schema/operations/index.ts   |   2 +
 packages/database/src/schema/trading/index.ts      |   2 +
 .../src/schema/trading/trade-executions.ts         |   3 +-
 ...upport-workspace-foundation.integration.test.ts |   8 +-
 packages/database/src/test-utils/index.ts          |   2 +
 .../src/test-utils/isolated-test-database.ts       | 180 ++++++
 packages/database/src/trading.integration.test.ts  |   4 +-
 .../src/market-data/biquote/biquote-mapper.ts      |   3 +
 .../biquote/biquote-market-data-provider.test.ts   |  21 +
 .../src/market-data/biquote/biquote-schemas.ts     |   1 +
 .../providers/src/market-data/normalized-tick.ts   |   1 +
 .../src/payments/mock/mock-payment-provider.ts     |  10 +-
 .../challenge-products/challenge-products.test.ts  |  26 +-
 packages/shared/src/challenge-products/index.ts    |  29 +-
 packages/shared/src/time/index.ts                  |   2 +
 112 files changed, 1819 insertions(+), 1769 deletions(-)
```

### Expanded untracked file list

```text
apps/admin/src/routes/billing-route.tsx
apps/api/src/modules/billing/admin-billing.controller.ts
apps/api/src/modules/billing/billing-api.controller.ts
apps/api/src/modules/billing/billing-http.integration.test.ts
apps/api/src/modules/billing/billing-read-service.ts
apps/api/src/modules/billing/billing-views-http.integration.test.ts
apps/api/src/modules/billing/billing-views.controller.ts
apps/api/src/modules/billing/initiate-billing-payment.ts
apps/api/src/modules/billing/weekly-billing-service.ts
apps/api/src/modules/billing/weekly-billing.integration.test.ts
apps/engine/src/modules/orders/application/friday-close-worker.ts
apps/engine/src/modules/orders/infrastructure/weekly-trading-entitlement.integration.test.ts
apps/marketing/scripts/weekly-catalog.mjs
apps/marketing/src/data/weekly-products.json
apps/web/src/hooks/use-trading-entitlement.ts
apps/web/src/lib/billing-api.ts
apps/web/src/routes/affiliate-route.tsx
apps/web/src/routes/billing-payment-route.tsx
apps/web/src/routes/subscriptions-route.tsx
apps/web/src/routes/weekly-checkout-route.tsx
apps/web/src/test/weekly-billing-ui.test.tsx
apps/worker/src/friday-session-worker.ts
docs/10-reference/p0-biz-001-legacy-deletion-inventory.sql
docs/10-reference/p0-biz-001-task-01-implementation-report.md
docs/10-reference/p0-biz-001-task-02-implementation-report.md
packages/database/src/market-session-authority.test.ts
packages/database/src/migrations/0037_weekly_subscriptions.sql
packages/database/src/migrations/0038_market_sessions_friday_closure.sql
packages/database/src/migrations/0039_billing_worker_observability.sql
packages/database/src/migrations/meta/0037_snapshot.json
packages/database/src/migrations/meta/0038_snapshot.json
packages/database/src/migrations/meta/0039_snapshot.json
packages/database/src/operations/friday-close-queue.ts
packages/database/src/operations/market-session-authority.ts
packages/database/src/operations/subscription-authority.ts
packages/database/src/operations/worker-heartbeat.ts
packages/database/src/schema/billing/billing-periods.ts
packages/database/src/schema/billing/index.ts
packages/database/src/schema/billing/subscriptions.ts
packages/database/src/schema/operations/worker-heartbeats.ts
packages/database/src/schema/trading/friday-close-intents.ts
packages/database/src/schema/trading/instrument-session-schedules.ts
packages/shared/src/time/weekly-billing.test.ts
packages/shared/src/time/weekly-billing.ts
```

### Protected worktrees

- `/home/prime24/prop firm`: HEAD `0ed2eda3a701a76a122bd271b1c28d01d70d6856`; `git status --short` has no output, matching the initial clean state.
- `/home/prime24/prop-venturas-docs-002`: HEAD `105600b4c1a1f34e93d40ba474e1194620f25cf2`; `git status --short` has no output, matching the initial clean state.

## 23. Task 01 preservation confirmation

All original **62 Task 01 paths remain present**. **39 are byte-identical** to the captured accepted overlay; **23 received the explicit integration additions listed in sections 4–5**. No accepted file was discarded or replaced with its HEAD version. The initial patch and all accepted bytes remain available in `/tmp/prop-venturas-task02-baseline/` for independent diff review.

Verified immutable accepted artifacts:

| Artifact                      | SHA-256                                                            | Result                          |
| ----------------------------- | ------------------------------------------------------------------ | ------------------------------- |
| 0037 weekly subscriptions SQL | `3c86f1659594de61a6ca10a170213495807c2a45b290529ef5b3029377fb2e30` | Byte-identical                  |
| 0037 snapshot                 | `2a41044940cc7821587156ad497a9efc8f705951f6b323f585ad054b9985bc60` | Byte-identical                  |
| Task 01 implementation report | `d4033cf6669910cd901246b26202a51928b14fda6bee4fbcdc7f7bdfbc2bd679` | Byte-identical                  |
| Legacy deletion inventory     | `a7909f1415ee8d8380e1e3957bbc98311ebb362fa8b3f86f52aad39820c0864f` | Byte-identical and not executed |

All original billing test assertions remain, with real Engine entitlement/late-restoration/funded-carryover evidence added. Migration inventory counts changed only to reflect 0038/0039 and their tables. Existing financial/principal/journal assertions and the original 52-case P0-RISK-002D source suite remain intact. Protected main/documentation worktrees end clean at their original HEADs.

## 24. No delivery or destructive data action

No staging, commit, push, merge, deployment, branch/worktree cleanup, reset, stash, ordinary database migration or destructive ordinary-data deletion occurred. All changes remain unstaged and uncommitted at the requested base SHA. Only isolated factory-created test databases were migrated/reset/destroyed for authorized validation. Task-owned browser/dev-server processes were stopped after QA.

**STOP FOR ANTIGRAVITY INDEPENDENT REVIEW.** Task 03 requires CTO acceptance and remains unauthorized.
