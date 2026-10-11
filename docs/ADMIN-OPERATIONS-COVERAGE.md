# Pipzora Admin operations coverage

> GIT-UNIFY-001: metric evidence navigation is combined with main's existing six-domain AnalyticsDashboard. Current structured guidance: [Admin dashboard](06-frontend/admin-dashboard.md).

This document describes the implemented Admin control plane and its authority boundaries. It is a
runbook, not a product roadmap: only routes and controls backed by current server code are listed.

## Safety invariants

- Financial, trading, risk, inventory, and lifecycle decisions remain server-authoritative.
- The browser renders decimal strings returned by the API; it does not recompute money, P&L,
  eligibility, challenge outcomes, drawdown floors, or payout outcomes.
- Every protected module requires an Admin credential and a closed-catalog permission. Super Admin
  bypass is implemented by the authorization service; ordinary Admin access requires a durable
  `admin_permissions` row.
- Sensitive mutations keep their existing reason, CSRF, audit, reauthentication, typed-confirmation,
  and four-eyes controls. A UI control is not a substitute for those server gates.
- Failed analytics queries fail the response. Missing cohorts return a documented `NO_DATA` or
  `NOT_APPLICABLE` value rather than a fabricated zero.
- Unsupported operations are not exposed as active controls. In particular, trading-account
  deletion is a separately audited preview only; execution is explicitly unsupported.

## Admin surfaces

| Surface              | Route                                        | Permission                                      | Implemented operator work                                                                                                                                                                           |
| -------------------- | -------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command center       | `/`                                          | `ANALYTICS_READ` for operational measures       | Current queues, counts, settled sales, payouts, and direct module links                                                                                                                             |
| Business analytics   | `/analytics`, `/analytics/metrics/:metricId` | `ANALYTICS_READ`                                | 150 live-query measures, shareable mapped evidence views, UTC window filters, provenance ledger, daily series, symbol breakdown, spreadsheet-safe CSV                                               |
| Model analytics      | `/analytics/models`                          | `ANALYTICS_READ`                                | Purchases, settled revenue, challenge outcomes, pass rates, and funded conversion by product model and size                                                                                         |
| Traders / Trader 360 | `/traders`, `/traders/:id`                   | `TRADER_360_READ`                               | Search, filters, lifecycle history, suspend/reactivate, and session sign-out with reasons                                                                                                           |
| Trading accounts     | `/accounts`, `/accounts/:id`                 | `ACCOUNT_OPERATIONS_READ`                       | Exact account state, owner/lifecycle relations, orders, positions, executions, risk evidence, event history, audit, and audited deletion preview                                                    |
| Payment review       | `/payment-reviews`, `/payment-reviews/:id`   | `PAYMENTS_READ`, `PAYMENTS_REVIEW`              | Exception inspection and review decisions                                                                                                                                                           |
| Challenge products   | `/products`                                  | `PRODUCTS_READ`, `PRODUCTS_MANAGE`              | Product/rule inspection and controlled publication                                                                                                                                                  |
| Inventory            | `/inventory`                                 | `INVENTORY_READ`, `INVENTORY_MANAGE`            | Capacity windows, availability, low-stock/sold-out evidence, and supported window changes                                                                                                           |
| Bundle orders        | `/bundles`                                   | `BUNDLES_READ`                                  | Bundle composition and fulfillment evidence                                                                                                                                                         |
| KYC                  | `/kyc`, `/kyc/:id`                           | `KYC_READ`, `KYC_REVIEW`                        | Queue/detail review, document access, and supported review outcomes                                                                                                                                 |
| Funded accounts      | `/funded`                                    | `FUNDED_READ`, `FUNDED_MANAGE`                  | Activation/lifecycle queues and supported funded transitions                                                                                                                                        |
| Payouts              | `/payouts`                                   | `PAYOUTS_READ`, `PAYOUTS_MANAGE`                | Review, approve/reject, processing, and paid transitions under server policy                                                                                                                        |
| Competitions         | `/competitions`, `/competitions/:id`         | `COMPETITIONS_READ`, `COMPETITIONS_MANAGE`      | Draft/create, registration/start/end/finalize/cancel, ranking reconciliation, reward retry, and participant correction/disqualification; privileged transitions retain Super Admin reauthentication |
| System health        | `/system-health`                             | `SYSTEM_HEALTH_READ`                            | Direct API, PostgreSQL, Engine readiness, and exact durable-outbox evidence                                                                                                                         |
| Session security     | `/security`                                  | authenticated Admin                             | Session inspection and confirmed revocation/sign-out                                                                                                                                                |
| Audit                | `/audit`                                     | `AUDIT_READ`                                    | Actor/action/entity/date/request filters over immutable security events                                                                                                                             |
| Admin users          | `/admin-users`                               | Super Admin                                     | Invite, role/permission changes, disable/enable, and session revocation                                                                                                                             |
| Governance           | `/governance`                                | `GOVERNANCE_READ` plus privileged policy        | Four-eyes requests and independent decisions                                                                                                                                                        |
| Break glass          | `/operations/break-glass`                    | Super Admin + reauthentication                  | Time-bounded emergency activation and global order-halt controls                                                                                                                                    |
| Balance correction   | `/operations/break-glass/balance`            | Active break glass + reauthentication/four eyes | Preview, approval request, and typed-confirmation execution                                                                                                                                         |

## Analytics catalog

The canonical machine-readable catalog is
`apps/api/src/modules/admin-insights/admin-analytics.catalog.ts`. Every item carries a stable ID,
business question, exact formula, durable source, date basis, filters, exclusions, freshness,
permission, drill-down mapping, explicit `UTC` timezone metadata, and explicit empty-state
semantics.

| Domain                | Measures |
| --------------------- | -------: |
| Executive             |       12 |
| Challenge             |       12 |
| Trading               |       22 |
| Risk                  |       13 |
| Axis model            |        8 |
| News rules            |        4 |
| Inventory and bundles |       12 |
| Payments              |       10 |
| KYC                   |       11 |
| Funded                |        8 |
| Payouts               |        9 |
| Competitions          |        7 |
| Support               |        8 |
| Admin security        |        8 |
| Operations            |        6 |
| **Total**             |  **150** |

Windowed measures use UTC `[fromInclusive, toExclusive)` boundaries. The default window is 30 UTC
calendar days and the maximum is 366 days. Current-state measures say so in their `dateBasis` and do
not pretend to be windowed. Settled revenue requires a completed purchase order with a confirmed
challenge payment. Trading outcomes pre-aggregate closing executions into one position lifecycle so
partial closes cannot inflate trade counts. Test/demo competition participants are excluded where the
catalog identifies real-participant measures.

One analytics response is read inside one read-only `REPEATABLE READ` transaction. Its five fixed
query families (core, trading, operations, daily trend, and symbol breakdown) execute sequentially
against that same database snapshot; daily output is bounded by the validated 366-day maximum and
the symbol breakdown is capped at 25 rows. A failed statement fails the response instead of mixing
timestamps or substituting zero.

## System-health interpretation

- Admin API health is established only by completion of the authenticated request.
- PostgreSQL health comes from a dedicated one-connection probe pool with bounded acquisition,
  PostgreSQL statement, and driver query timeouts. Its direct query also returns exact outbox counts,
  oldest-pending age, the top 10 pending event types, and an explicit truncation flag when more event
  types exist.
- Engine health comes from the Engine's existing `/ready` contract with a bounded timeout.
- Outbox-publisher liveness is `UNKNOWN` because there is no durable worker heartbeat in the current
  schema. Queue depth is evidence only; without a configured SLO it is not colored synthetic green or
  red. When the critical probes are healthy, this unobservable named dependency makes overall status
  `UNKNOWN`; a critical `UNAVAILABLE` result takes precedence.
- Any failed critical probe becomes `UNAVAILABLE`; a valid Engine `not-ready` response is also
  `UNAVAILABLE`, because authoritative command processing is not ready.

## Deliberate limitations

- Every analytics catalog entry opens a shareable mapped evidence view that preserves its exact UTC
  cohort, server value, source, formula, exclusions, and configured drill-down path. When the
  configured operational module exists, that evidence view also offers a vetted source-module link;
  unregistered module paths remain audit metadata and are never emitted as dead navigation.
- Account creation, status changes, forced position closure, order cancellation, archival, and
  deletion are not exposed because no audited Admin-to-Engine command contract currently exists for
  them. The deletion endpoint and UI remain an audited, read-only dependency preview and cannot be
  promoted into an execution command.
- Account list/detail histories are deliberately bounded and state their limits. They are operational
  snapshots, not an unbounded data export.
- No bulk financial or lifecycle mutation was added. Such a tool would need idempotency, per-record
  authorization, deterministic partial-failure semantics, and an immutable batch audit contract.
- Provider fee, refund loss, and cash-profit measures remain absent where the durable schema does not
  contain authoritative cost attribution; gross challenge sales are not labelled profit.
