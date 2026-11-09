# P0-BIZ-001 TASK 01 implementation report

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

Date: 2026-10-13. Repository: `mknaveen24ai-source/V2-prop`.

Worktree: `/home/prime24/prop-venturas-p0-biz-001`. Task branch: `task/p0-biz-001-weekly-subscriptions`. Base and unchanged HEAD: `0ed2eda3a701a76a122bd271b1c28d01d70d6856`.

## 1. Scope and review state

TASK 01 implements the weekly subscription and financial backend foundation. All changes are unstaged, uncommitted and unpushed for independent Antigravity review and CTO acceptance. TASK 02 and TASK 03 have not been started. This partial implementation must not be deployed.

Preflight found clean original `main`, empty index, matching advertised remote main, the required completed risk baseline, and no requested branch/worktree collision. The authorized fetch and worktree creation used `origin/main`. GitHub independently reports [baseline CI run 38361525793](https://github.com/mknaveen24ai-source/V2-prop/actions/runs/38361525793) completed successfully for that exact baseline SHA. This is baseline evidence; it does not certify this uncommitted implementation.

The original main worktree and separate documentation worktree are preserved. No ordinary development/production database was migrated, reset, deleted, or queried for inventory. Migration application and destructive test fixtures ran only in factory-created isolated PostgreSQL databases.

## 2. Catalog and UTC calendar

[Shared catalog](../../packages/shared/src/challenge-products/index.ts) supplies the five weekly fees and computes flat 3× unlock fees with Decimal:

| Account size | Weekly fee | Funded unlock |
| ------------ | ---------: | ------------: |
| $10,000      |         $9 |           $27 |
| $25,000      |        $19 |           $57 |
| $50,000      |        $29 |           $87 |
| $100,000     |        $49 |          $147 |
| $200,000     |        $99 |          $297 |

Only the active One-Step weekly products are saleable. The migration retires old one-time catalog rows without deleting them, then inserts five new weekly product versions. Public catalog reads select weekly entries. New-sale 5K, obsolete models, arbitrary client prices/sizes, coupons, quantities and provider settlement fields cannot enter the weekly purchase command. The old public order command rejects new purchases with `WEEKLY_SUBSCRIPTION_PURCHASE_REQUIRED`. Legacy fulfillment machinery and historical prices remain for already purchased records and regression evidence; they are not another selectable new-sale catalog. Weekly checkout payments also have a SQL guard preventing the old challenge-purchase purpose, including a crash between checkout creation and subscription registration.

WeeklyBillingCalendar (deleted source file `packages/shared/src/time/weekly-billing.ts`) owns UTC calendar calculations with an injectable clock. The payment window is Saturday 00:00 UTC inclusive to Monday 00:00 UTC exclusive. A new subscription covers the next Monday 00:00 through the following Monday 00:00, with no billing entitlement before activation. Normal renewal selects that subscription's next unpaid week. SQL checks use 168 hours, so UTC weeks remain exact even when a PostgreSQL session uses a timezone crossing DST.

## 3. Schema and forward-only migration

[0037_weekly_subscriptions.sql](../../packages/database/src/migrations/0037_weekly_subscriptions.sql) follows the actual journal's 0036 entry. The generated [snapshot](../../packages/database/src/migrations/meta/0037_snapshot.json) and journal append accompany it. Migrations and metadata 0000–0036 are preserved. There are 38 migrations, 122 Drizzle table definitions and 123 public application tables, including the existing SQL-only operational table.

Five tables are added:

- `weekly_subscriptions`: user, original checkout, evaluation/funded associations, immutable size/fee/3× snapshots and original Monday anchor, paid-through projection, separate billing state, timestamps/version.
- `billing_obligations`: intended UTC week/deadline, purpose, immutable fee and commission basis, optional purchase code, original invoice issuance/validity, settled provider identity, waiver range, state and replay identity.
- `billing_periods`: immutable, uniquely paid subscription/week with unique payment and obligation associations.
- `affiliate_customer_links`: current attached affiliate/code and monotonic first-ever qualifying-purchase classification under customer serialization.
- `weekly_affiliate_commissions`: immutable payment/obligation, existing affiliate/code identities, rate/basis/exact amount.

Existing products gain `billing_kind`; payments gain `billing_obligation_id` and three purpose branches. Purpose/owner/checkout linkage is checked in SQL. Immutable snapshot/evidence triggers, unique settlement/payment/week identities and original-validity fencing supplement application transactions. PUBLIC access to the new tables is revoked. Reviewed runtime grants are required before any eventual deployment; owners/superusers remain outside ordinary DML enforcement.

The new populated 0036→0037 upgrade test compares complete account, mutation journal, account-day authority, checkout snapshot and payment evidence, verifies five approved active prices, retirement without deletion, absence of invented legacy subscriptions and migration replay stability. Existing populated-upgrade financial assertions are retained.

## 4. Evaluation subscription lifecycle

WeeklyBillingService (deleted source file `apps/api/src/modules/billing/weekly-billing-service.ts`) validates the weekly product and weekend, reserves the existing checkout/order lineage, then registers the subscription and original purchase obligation. Replays reuse that lineage; confirmed settlement calls the existing transaction-bound challenge creation and risk bootstrap exactly once.

Renewal creates a durable obligation for the intended next Monday week at the subscription's snapshotted 1× fee. Deadline processing persists `EVALUATION_EXPIRED` separately from challenge/trading status. The existing internal payment reconciliation entry point invokes expiration, and eligibility/renewal commands also reconcile the billing projection. Expired evaluations cannot use funded unlocking or a newly created late ordinary renewal.

A pre-deadline invoice with a completion verified within its original provider validity can restore the original paid period and original evaluation, preserving progress and account identity. Renewal does not create another evaluation. Billing restoration never changes a failed/breached risk account back to ACTIVE. Eligibility exposes billing entitlement and independent risk status separately; it is not Engine trading authorization.

## 5. Crypto settlement and recovery

The implementation reuses Plisio provider creation, raw-body callback authentication, delivery fingerprints, invoice-family checks, exact USD binding, payment events, scheduled reconciliation and transaction-bound fulfillment. New purposes are `SUBSCRIPTION_PURCHASE`, `SUBSCRIPTION_RENEWAL` and `FUNDED_UNLOCK`.

Invoice calls remain outside PostgreSQL transactions. Ambiguous/lost creation uses the original public payment order number and the existing invoice lookup; it never blindly creates a replacement invoice. Binding stores the original invoice issuance/expiry once. Scheduled recovery preserves its claim while binding recovered original metadata, then settles and releases that claim transactionally. A callback arriving before metadata binding remains unprocessed/retriable; it cannot grant entitlement without validity. A timely authenticated callback receipt can remain evidence when processing is delayed beyond expiry. Its original receipt time, fingerprint and authenticated transaction/order/status identity reject UPDATE/DELETE in SQL; ordinary redelivery and processing metadata can still advance.

No fixed production invoice lifetime is invented. The business service uses the provider's actual invoice-specific expiry. The mock provider's injectable clock supplies controlled mock validity only. Plisio documents [invoice expiry](https://plisio.net/documentation/endpoints/create-an-invoice) and [transaction creation/expiry fields](https://plisio.net/documentation/endpoints/transaction-details); no undocumented provider completion timestamp is assumed. A completion first observed after original validity, with no timely authenticated receipt, remains `PAYMENT_REVIEW` because historical timing is unproven. Missing original binding is retried; conflicting/unprovable evidence cannot fabricate access.

Payment confirmation, paid period, account association/provisioning, affiliate classification/switch/commission, balanced receipt ledger, obligation settlement, billing projection and outbox commit together. Duplicate callbacks and independent concurrent settlements create one committed effect. Unexpected verified provider reversals/corrections produce one balanced correction entry and billing review containment while preserving original records and commission evidence for review. No voluntary refund operation or provider refund call is introduced.

**PLISIO — ACTIVE SOURCE IMPLEMENTATION / PRODUCTION OPERATION NOT VERIFIED.**

## 6. Funded carryover and flat unlocking

The existing Universal funded workflow links the same subscription after successful qualification and KYC. Remaining paid time and original Monday anchor carry over; no second weekly fee, parallel provisioning service, new principal policy or duplicate funded account is created.

Missed funded billing persists `FUNDED_LOCKED` in the subscription. Canonical funded/trading risk status, balances, principal and accrued profits are not changed for nonpayment. Saturday/Sunday unlock uses the immutable 3× snapshot, regardless of missed-week count. Settlement records coverage only for the upcoming Monday week, waives prior outstanding obligations through that start and records the previous paid-through date as the waiver range. It does not invent paid coverage for missed weeks or add 1× for the same upcoming period.

All billing settlements use separate external receipt accounting; no unlock debit touches the simulated trading balance. Risk, compliance, capacity, inactivity and other independent lifecycle restrictions remain authoritative. Paying billing does not clear them.

## 7. Affiliate program

Existing unique codes and affiliate profiles are reused. The weekly program does not use legacy volume tiers or override percentages. The first-ever successful qualifying customer purchase receives 40% when a valid affiliate applies; later purchases/renewals receive 10%. An unlock receives 10% of normal weekly fee: a $27 unlock on the $10K plan pays $0.90, not $2.70.

Customer locking serializes first-purchase classification across independent checkouts. Historical confirmed purchase payments seed classification so switching or purchasing without a code cannot reset it. The first valid purchase code attaches the affiliate, later payments use the current attachment, and a successful new purchase with a different valid code credits that purchase and switches future attribution atomically. No applicable affiliate creates no commission. Self-referrals and invalid/inactive codes are rejected or cannot receive new recognition. Each payment/obligation can have one immutable commission; Decimal/NUMERIC preserve eight-place USD precision.

## 8. Existing payout backend

New Universal payout requests use PAID-count progression 60%, 70%, 80%, 90%, then 100% for every later payout. Existing pending requests and historical records retain their saved amounts/splits and replay result. Seven-day cycle, original-size 2% gross minimum, gross debit accounting, starting principal, independent risk/compliance checks, payout sequence and existing provider replay remain intact.

New request submission is weekend-only and rejects a subscription lacking current paid coverage or having billing review containment. It does not cancel legitimate pending requests. Replay precedes new-request eligibility checks. Tests cover a pending replay after the deadline, denied weekday/new locked requests, principal/profit preservation and all approved progression tiers.

## 9. API and financial/security boundaries

New Trader routes under `/api/v1`:

| Route                                         | Backend command/read                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `POST /billing/subscriptions`                 | `{ productId, affiliateCode? }` plus bounded idempotency header                                         |
| `POST /billing/subscriptions/:id/obligations` | `{ purpose: SUBSCRIPTION_RENEWAL or FUNDED_UNLOCK }`                                                    |
| `POST /billing/obligations/:id/payments`      | Empty body; trusted invoice creation                                                                    |
| `GET /billing/payments/:id`                   | Owned status and immutable amount/expiry                                                                |
| `GET /billing/subscriptions/:id/eligibility`  | Paid coverage/state, original anchor, fees, weekend/renewal/unlock eligibility, independent risk status |

Browser mutations use existing Trader authentication and Origin/CSRF checks. Strict schemas reject price, size, account owner and provider status injection. New billing ownership is checked before subscription/account locks and reread under financial authority. Existing internal reconciliation rejects browser Origin and requires service authentication. Provider secrets/raw callbacks are not logged or placed in report artifacts.

Locking discovers associations without locks, then acquires trading account → funded account → funded instance → customer/subscription/obligation → payment/domain rows as applicable. Each financial lock is a separate statement. Discovery retains the latest durable funded instance even after it ends, so terminal billing/replay cannot skip its trading-account root. Provisioning/funded transitions revalidate authority and retry bounded whole transactions when membership changed; no subscription lock is followed by acquisition of a newly discovered existing financial parent. Finite independent-connection barriers verify observed account waits with subscription/obligation children still NOWAIT-lockable. Existing C1 negative-control deadlock and all prior payout/risk journal assertions remain included.

## 10. Validation

The commands below passed to terminal completion. Logs are local `/tmp/p0-biz-001-*.log` artifacts, not repository files. All PostgreSQL integration targets are factory-created isolated databases; provider fixtures are controlled inputs, not live merchant proof.

| Command                    | Terminal result                                                              |
| -------------------------- | ---------------------------------------------------------------------------- |
| `pnpm db:check`            | PASS: migration metadata                                                     |
| `pnpm db:test:integration` | PASS: 58 files / **841 tests** — Database 242, API 358, Engine 234, Worker 7 |
| `pnpm test`                | PASS: **1985 unit/boundary tests**, 18/18 package tasks                      |
| `pnpm lint`                | PASS: 19/19 tasks, zero warnings                                             |
| `pnpm typecheck`           | PASS: 19/19 tasks                                                            |
| `pnpm build`               | PASS: 13/13 tasks; existing non-failing Vite size advisories                 |
| `pnpm format:check`        | PASS; explicit report/snapshot formatting checked separately                 |
| `git diff --check`         | PASS; untracked whitespace and exact manifest checked separately             |

The 37 additional integration cases comprise 26 real PostgreSQL billing tests, 10 HTTP trust-boundary tests and one populated 0036→0037 upgrade test. The final focused lock regression passed 41/41 tests across billing, funded lifecycle and C1/payout suites, including an ended funded instance's durable trading-account root. All 13 C1/payout cases (including the original expected `40P01` negative control and the delivered payout fence case), the 52-case UTC boundary suite, existing journal suites and financial/principal assertions remain included. Exact baseline migration SQL/snapshot hashes and journal prefix were compared and preserved. No Engine, Worker or UI source tree changed.

Remote CI for this implementation is NOT RUN because no new commit/push is authorized. Baseline CI success does not replace new-SHA verification. Deployment/live-provider proof is NOT VERIFIED.

Initial failures were retained in local logs: stale catalog/schema cardinalities; missing fixture display-ID counters; the new-purpose lookup; a provisioning membership race; Nest provider registration; new route inventory; and an import-boundary timeout under simultaneous heavy checks. Each implementation defect was corrected and affected boundaries rerun. Catalog/fee/progression assertions changed to the approved business rules. Schema tests retain complete original field/FK/index/history checks plus the new entries. Historical bundle regression uses retained one-time products only in its isolated fixture; the public old purchase path stays disabled. No skip/only marker, monetary/principal/journal assertion weakening or production risk bypass is introduced.

## 11. TASK 02 and operational dependencies

TASK 02 must integrate billing entitlement with Engine admission, Friday position closure, Trader/Admin UI and complete release testing. No Engine/Worker trading enforcement or Friday closure is added here. Existing UI still needs TASK 02 adaptation; successful builds do not make this partial release deployable. TASK 03 is not started.

No production migration, role/grant verification, provider account operation, live settlement timing/continuity, clock-health, load/failover/restore or deployment evidence is claimed. Historical accounts receive no fabricated subscription or paid period. A separately approved legacy transition/deletion process must resolve them. Existing purchased risk rules/deadlines and independent restrictions remain intact. Unproven provider settlement timing and real-world corrections require reviewed reconciliation rather than an automatic entitlement override.

Independent Antigravity review, targeted corrections if required, and explicit CTO acceptance precede any staging or Git delivery. Later exact-new-SHA CI and TASK 02 release acceptance remain separate requirements.

## 12. Read-only legacy deletion inventory

[Prepared read-only SQL inventory](p0-biz-001-legacy-deletion-inventory.sql) lists old models/products, 5K and one-time candidates, purchase/payment/subscription dependents, live FK relationships and historical affiliate classification dependencies. It was not executed against ordinary development or production data; their actual row counts are UNKNOWN.

Potential future review candidates include retired two/three-step/one-time product versions and their old inventory configuration. Retirement is not deletion eligibility. Checkout/order/item snapshots, payments/provider identities/events, affiliate commissions/attributions, challenges/phases/attempts, trading/risk journals, funded identities/payouts, compliance evidence and receipts must remain until every dependent contract and retention/repair requirement is reviewed. Historical confirmed purchases still affect first-ever affiliate classification. Generic reset/scaling/refund storage and legacy affiliate volume fields remain; deleting them is not authorized by TASK 01. No deletion plan or destructive development SQL is delivered.

## 13. Exact changed-file manifest and diff summary

`M` means tracked modification; `??` means untracked addition. No staged path or deletion is included. The manifest includes this report and the inventory.

```text
M  apps/api/package.json
M  apps/api/src/api-foundation.integration.test.ts
M  apps/api/src/modules/api-read-surfaces.integration.test.ts
M  apps/api/src/modules/commerce/application/commerce-api-use-cases.ts
M  apps/api/src/modules/commerce/application/payment-ports.ts
M  apps/api/src/modules/commerce/application/payment-settlement.ts
M  apps/api/src/modules/commerce/commerce.module.ts
M  apps/api/src/modules/commerce/domain/commerce-domain.ts
M  apps/api/src/modules/commerce/domain/paid-order-policy.ts
M  apps/api/src/modules/commerce/domain/product-snapshot.ts
M  apps/api/src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts
M  apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts
M  apps/api/src/modules/commerce/infrastructure/drizzle-commerce-read-persistence.ts
M  apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts
M  apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts
M  apps/api/src/modules/funded/domain/funded-domain.test.ts
M  apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.integration.test.ts
M  apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts
M  apps/api/src/modules/payouts/domain/payout-policy.test.ts
M  apps/api/src/modules/payouts/domain/payout-policy.ts
M  apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts
M  apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts
M  apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts
M  apps/api/src/platform/http/api-error.filter.ts
M  packages/database/src/admin-identity.integration.test.ts
M  packages/database/src/auth-token-foundation.integration.test.ts
M  packages/database/src/challenge-reset-orders.integration.test.ts
M  packages/database/src/challenge-review-request-evidence.integration.test.ts
M  packages/database/src/challenge-reviews-internal-identity.integration.test.ts
M  packages/database/src/commerce-promotions-foundation.integration.test.ts
M  packages/database/src/database.integration.test.ts
M  packages/database/src/financial-persistence.integration.test.ts
M  packages/database/src/funded-scaling-foundation.integration.test.ts
M  packages/database/src/manual-kyc-foundation.integration.test.ts
M  packages/database/src/migrations/meta/_journal.json
M  packages/database/src/multi-account-checkout-capacity.integration.test.ts
M  packages/database/src/operations/index.ts
M  packages/database/src/prop-venturas-legacy-upgrade.integration.test.ts
M  packages/database/src/schema/challenges/challenge-products.ts
M  packages/database/src/schema/commerce/payments.ts
M  packages/database/src/schema/index.ts
M  packages/database/src/support-workspace-foundation.integration.test.ts
M  packages/database/src/trading.integration.test.ts
M  packages/providers/src/payments/mock/mock-payment-provider.ts
M  packages/shared/src/challenge-products/challenge-products.test.ts
M  packages/shared/src/challenge-products/index.ts
M  packages/shared/src/time/index.ts
?? apps/api/src/modules/billing/billing-api.controller.ts
?? apps/api/src/modules/billing/billing-http.integration.test.ts
?? apps/api/src/modules/billing/initiate-billing-payment.ts
?? apps/api/src/modules/billing/weekly-billing-service.ts
?? apps/api/src/modules/billing/weekly-billing.integration.test.ts
?? docs/10-reference/p0-biz-001-legacy-deletion-inventory.sql
?? docs/10-reference/p0-biz-001-task-01-implementation-report.md
?? packages/database/src/migrations/0037_weekly_subscriptions.sql
?? packages/database/src/migrations/meta/0037_snapshot.json
?? packages/database/src/operations/subscription-authority.ts
?? packages/database/src/schema/billing/billing-periods.ts
?? packages/database/src/schema/billing/index.ts
?? packages/database/src/schema/billing/subscriptions.ts
?? packages/shared/src/time/weekly-billing.test.ts
?? packages/shared/src/time/weekly-billing.ts
```

Complete manifest: **62 paths — 47 tracked modifications and 15 untracked additions**. Tracked diff summary: `47 files changed, 898 insertions(+), 458 deletions(-)`. That Git shortstat excludes the untracked additions, which are included in the manifest above. The generated snapshot contains the complete schema and accounts for most new-file volume. All changes remain unstaged; no files were deleted.

## 14. Git preservation and handoff

HEAD remains the verified baseline SHA on the requested task branch. The index is empty. No commit, push, merge, branch cleanup or deployment was performed. The original main worktree remains clean at the baseline; the preserved documentation worktree remains at `105600b4c1a1f34e93d40ba474e1194620f25cf2`. The full TASK 01 diff stays in the isolated worktree as the reviewable checkpoint.

**TASK 01 READY FOR INDEPENDENT ANTIGRAVITY REVIEW.** Backend implementation and required local validation are complete. CTO acceptance, Git delivery, new-SHA remote CI, TASK 02 integration and production release remain pending and unauthorized. The overall P0-BIZ-001 project is not declared complete.
