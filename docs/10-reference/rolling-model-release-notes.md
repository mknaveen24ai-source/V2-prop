# Rolling model release notes

**Status:** release notes for program PV-ROLLING-MODEL-002, written 2026-11-09 for the founder, operators and Support. Verified against HEAD `bbac167` plus the uncommitted Phase 10 working tree, re-checked against source after Phase 10. **This release is implemented in source and locally tested phase by phase. It is not deployed, has no CI result recorded for its final commit, and no live payment merchant, outgoing payout rail, hosting or legal approval is claimed.** The short dated entry is in the [changelog](changelog.md); the migration table is there too.

## Release identity

| Item            | Value                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------- |
| Program         | PV-ROLLING-MODEL-002                                                                                                |
| Branch          | `feature/pv-rolling-model-002` (local; merged to `main` phase by phase under founder rule X12 after green CI)       |
| Final merge SHA | recorded at merge by the coordinator                                                                                |
| Migrations      | 0059 to 0067 committed; 0068 `retire_legacy_billing_write_paths` in the working tree (uncommitted when checked); 69 migrations in total                     |
| Policy page     | [rolling model policy](../01-product/rolling-model-policy.md)                                                       |
| Decisions       | `DECISIONS.md` D-73 to D-78                                                                                         |
| Specification   | [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md) (wording W1 to W11 in section 23) |

## What changed for traders

- **Rolling 168-hour weeks.** A subscription runs in continuous 168-hour weeks from the moment confirmed payment is applied. You can buy or renew any day of the week, for 1 to 4 weeks at once. Renewing early adds time to your current expiry; renewing after expiry starts at your confirmed activation and does not charge the missed days.
- **Two plans, ten prices.** One-Step (12% target) and Two-Step (6% in each of two phases), each in five sizes. Weekly prices: One-Step $14.99, $29.99, $49.99, $69.99, $119.99 and Two-Step $11.99, $23.99, $39.99, $55.99, $95.99 for 10K, 25K, 50K, 100K and 200K.
- **Risk rules.** Daily limit 2% measured from your verified equity at 00:00 UTC, a 4% trailing maximum drawdown that never locks, and an inclusive 35% consistency rule. Funded accounts have one static floor at 98% of the original starting balance.
- **Two clocks.** Your subscription deadline and your trading-inactivity deadline (240 hours without an accepted order or a trade opening or closing) are shown as server UTC times; your browser only counts down. Letting a subscription expire blocks trading and closes positions at real prices; 240 hours unpaid after expiry, or 240 hours of inactivity, closes the account permanently and unused prepaid time is forfeited (no refund or credit is promised).
- **Qualification, then Funded.** You qualify as soon as realized balance and equity meet the target and the checks pass; positions are then closed at real prices. Funded is a separate purchase with its own subscription, plus approval, KYC and capacity checks. Evaluation time does not transfer.
- **Payouts every day.** Requests need an active subscription and a realized balance of at least 102% of the original principal. Your share is 60%, 70%, 80%, 90%, then 100% as payouts are PAID. The first five payouts settle all eligible profit and bring the balance back to the original principal; from the sixth, you can request a partial gross amount of at least 2% of the original principal. Accepting a payout locks trading until an Admin proceeds.
- **Affiliates.** First purchase pays 40% once per customer and affiliate; renewals pay by eight lifetime tiers (Bronze 5% up to Ultimate Partner 40%); withdrawals are available any day from $100.

## What changed for operators

Payout Proceed, boundary-day flat release, the evidence-only REVIEW_REQUIRED recheck, held-receipt release (API-only), rolling campaigns, affiliate discount, commission-override and category-policy editors, the affiliate withdrawal queue (decisions API-only), price versions, lifecycle inspection, and the new permissions and reauth scopes. Procedures: [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md). Support can read lifecycle state and explain it but holds no financial permission.

## Phase by phase

Evidence kinds: **merged, CI green** (recorded in the progress file); **committed locally** (a local commit exists; per-unit light checks are in the cited reports); **working tree** (uncommitted). A final cross-phase suite, CI on the final SHA and a fresh integrated review are the coordinator's final stage and are NOT VERIFIED here. Phase 12 (final verification) has no report yet.

| Phase | Subject                                                                                                 | Evidence                                                                                                                                     |
| ----- | ------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Rebaseline, decision records, traceability                                                              | commit `be7c58d`; progress file                                                                                                              |
| 2     | Additive lifecycle schema and authority contracts (0061)                                                | commits `c976f57`, `be41ef8`; merged via PR #87, CI green (progress register)                                                                |
| 3     | Shared deadlines, activity and lifecycle transition owner                                               | commit `43e38d6`; merged via PR #88, CI green (progress register)                                                                            |
| 4     | Durable Engine cancellation and liquidation recovery (0062)                                             | commit `24d6fb4` plus CI fixes; merged via PR #89, CI green (progress register)                                                              |
| 5     | Rolling billing, coupons, affiliate accounting (0063)                                                   | commit `e8472ba`; reports `output/pv-rolling-model-002/phase5/`                                                                              |
| 6     | Immediate qualification, Two-Step catalog, paid Funded activation, EOD-equity floors (0059, 0060, 0064) | commit `b98de69`; `phase6/reports/`; some database suites were recorded as written and not run at report time                                |
| FD-1  | First purchase once per customer-affiliate relationship (0065)                                          | commit `9f259df`                                                                                                                             |
| 7     | Daily payouts, full and partial settlement, Admin Proceed                                               | commit `5dbb9c0`; `phase7/reports/`                                                                                                          |
| 8     | Trader, Admin and Support contracts, dual timers, editors                                               | commit `7a9456b`; `phase8/reports/`; runtime and browser proof is final stage                                                                |
| 9     | Populated adoption rehearsal and sole-owner cutover (0066)                                              | commit `dca5159`; `phase9/reports/`; rehearsed on a scratch copy and then on the development database, now at generation `LIVE` (local only) |
| NP    | NOWPayments replaces Plisio (0067), founder X15                                                         | commit `bbac167`; `nowpayments/reports/`; synthetic fixtures only                                                                            |
| 10    | Retire obsolete executable code and write paths (0068)                                                  | working tree, uncommitted when checked; `phase10/reports/`                                                                                                  |
| 11    | Replace policy documentation, public copy, runbooks                                                     | this documentation set; `phase11/reports/`                                                                                                   |
| 12    | Final integrated verification and review-only delivery                                                  | not started                                                                                                                                  |

## Retired

Retired in this release: calendar billing and the weekend purchase window; next-Monday starts; the 3x Funded unlock fee and free funded-unlock coupons; the Funded-only 30-day inactivity clock; the seven-day payout cycle and 50% first split; the flat 10% renewal rate and purchase-count affiliate tiers; evaluation-to-Funded subscription transfer; the closed-balance and max-of-balance-and-equity daily references for new rules; flatness before qualification; automatic unlock after a payout; Plisio as incoming provider. History stays readable; nothing is deleted from the database.

## Known limits and gated items

- **FD-2** expired-Funded reactivation, **FD-3** unattributed multiweek exception and **FD-4** same-code re-entry stay blocked; money received for those cases is held for review.
- **D18** category policy: the editor exists but no values are set, so the affected categories stay closed. **D10** discounts are Admin-configured; none is set by default.
- Rolling evaluation resets are disabled (FQ). Competitions are excluded from lifecycle adoption.
- **Quarantined legacy Funded accounts** have no supported payout or unlock path; resolving them needs a founder decision and a reviewed design.
- Uncovered approved payouts stay PROCESSING without a debit pending a reviewed resolution (FQ-P1).
- Held-receipt release and affiliate withdrawal decisions are API-only; no custody sender exists; the Admin price-publish control stays disabled until a separate policy exists.
- A fresh install (empty database) is activated automatically by the `migrate` job after migrations apply. A database that already holds data logs `ROLLING_CUTOVER_REQUIRED` and needs the reviewed cutover; on staging and production every cutover command except `bootstrap-empty` also requires `--confirm-environment <APP_ENV>`. Running a cutover on a live production database still needs founder authorization.
- No lifecycle or owner-generation metric, alert or dashboard exists yet.

## Not verified

Live NOWPayments merchant, signature format and coin codes; the outgoing payout rail (F2, F4, F5); staging and production deployment, hosting and DNS; production backups for this schema; legal review of public terms; load at real volume; CI and Graphify state of the final SHA. Same table as the [release runbook](../08-infrastructure/rolling-model-release-runbook.md#9-what-is-not-verified).

## Migration and upgrade notes

Forward-only, in order, no down migrations; 0000 to 0066 are byte-pinned. Applying migrations leaves the database in `PREPARING`; the new software refuses to start until the guarded cutover reaches `LIVE`. The development database `propfirm_v2` was backed up, migrated to 0067 and cut over locally (progress file S9 and S10); nothing was applied to a staging or production database. Migration 0068 only refuses new legacy-shaped rows (coupons also on UPDATE); no table or column is dropped. Apply it under a short session `lock_timeout` and retry on a populated database. Details: [migrations](../08-infrastructure/migrations.md#pv-rolling-model-002-migrations-0059-to-0068), [database](../04-backend/database.md#rolling-model-schema-migrations-0059-to-0068), [release runbook](../08-infrastructure/rolling-model-release-runbook.md).

## Breaking changes for integrators

Observed in source on 2026-11-09:

| Change                     | Detail                                                                                                                                                                                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payment provider route     | `POST /api/v1/webhooks/payments/plisio` is gone; the incoming route is `POST /api/v1/webhooks/payments/nowpayments` with header `x-nowpayments-sig`                                                                   |
| Provider configuration     | `PAYMENT_PROVIDER=plisio` is refused; every `PLISIO_*` variable and `PAYMENT_RECONCILIATION_MAX_ATTEMPTS` is removed; `NOWPAYMENTS_*` variables are added                                                             |
| Removed billing routes     | `billing/coupons/preview`, `billing/subscriptions/:id/eligibility`, `billing/subscriptions/:id/obligations` and the legacy billing controller file (`billing-api.controller.ts`, deleted)                                                         |
| Standalone purchase        | At `LIVE` a standalone `CHALLENGE_PURCHASE` can no longer start an invoice or be fulfilled; it is refused with `LEGACY_PURCHASE_RETIRED` before any write. Rolling purchases use `POST /api/v1/billing/subscriptions` |
| Funded activation          | `POST /api/v1/admin/funded/:id/activate` always refuses (`FUNDED_ACTIVATION_NOT_ALLOWED`)                                                                                                                             |
| New routes and permissions | Billing, lifecycle, Proceed, boundary-day, price, campaign and affiliate routes, five new permissions and nine new reauth scopes ([authorization](../04-backend/authorization.md))                                    |
| Contracts                  | `packages/contracts` is additive against `main` (15 files, 4,089 insertions, 9 deletions in the working-tree diff); new schema modules for account lifecycle, rolling billing and capabilities                        |
| Readiness                  | API `ready`, the Worker and the Engine require the `LIVE` owner generation                                                                                                                                            |

## Links

[Rolling model policy](../01-product/rolling-model-policy.md), [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md), [release runbook](../08-infrastructure/rolling-model-release-runbook.md), [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md), [progress file](../engineering/PV-ROLLING-MODEL-002-PROGRESS.md), [changelog](changelog.md), [error codes](error-codes.md).

## Verified against

| Source                                                                        | What was checked                                                   |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `git log` on the branch                                                       | phase commit SHAs                                                  |
| `docs/engineering/PV-ROLLING-MODEL-002-PROGRESS.md`                           | phase register (merged PRs for phases 2 to 4), decisions S5 to S10 |
| `output/pv-rolling-model-002/phase*/reports/*.md`, `nowpayments/reports/*.md` | per-unit evidence                                                  |
| `packages/database/src/migrations/meta/_journal.json`                         | migration tail                                                     |
| `git diff main --stat -- packages/contracts/src`                              | contract change size                                               |
