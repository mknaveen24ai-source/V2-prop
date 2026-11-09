# Rolling model policy

**Status:** current approved policy for PV-ROLLING-MODEL-002, written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on branch `feature/pv-rolling-model-002` on 2026-11-08. This is a consolidated reference, not a second source: the founder-approved wording is spec §23 (W1–W11) in the [implementation specification](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md), and [evaluation rules](evaluation-rules.md), [funded rules](funded-rules.md), [business model](business-model.md) and the [product catalog](../07-commerce/product-catalog.md) carry the same numbers. No production deployment, live payment-provider merchant operation, outgoing payout-rail operation, legal approval or public availability is claimed anywhere on this page.

## How to read this page

| Label                 | Meaning                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Approved policy       | The founder decision or spec text. It says what must be true, not that code enforces it.                                                                       |
| Implemented in source | A reachable source path was read on 2026-11-08 (file cited). Tests exist at the cited paths; this documentation task did not run them.                         |
| Gated                 | Approved policy whose runtime is intentionally blocked or unset (FD-2, FD-3, FD-4, D10 configuration, D18 values) or that is live only after cutover **[RV]**. |
| NOT VERIFIED          | No evidence was produced here (live provider, payout rail, legal review, production).                                                                          |

**[RV]** marks a statement that depends on Phase 9 cutover or Phase 10 legacy sealing, which had not finished when this page was written. Re-check it against source before relying on it. Earlier policy (calendar billing windows, 3× fees, 30-day Funded inactivity, seven-day payout cycles, the 50-first split, flat-before-qualification, evaluation-to-Funded transfer) is retired and survives only in dated historical records, each carrying the W10 notice.

## 1. Time and subscriptions (W1)

- A week is exactly 604,800 seconds (168 hours), independent of time zone, DST or calendar; the retired weekend payment window no longer exists. A purchase of 1, 2, 3 or 4 weeks grants 168, 336, 504 or 672 continuous hours. There is no multiweek discount and purchases and renewals are available every day, with no weekend window (`packages/shared/src/time/rolling-subscription.ts`: `SUBSCRIPTION_WEEK_HOURS = 168`, `subscriptionDurationHours`).
- Initial activation starts when the confirmed payment is committed, not at invoice creation, browser redirect or a next-Monday boundary. Authoritative decisions sample the database risk clock after the required locks are held, never browser time or a provider timestamp.
- An advance renewal adds the purchased duration to the existing expiry. A late renewal starts at confirmed activation; the missed interval is not charged. A terminal account cannot renew: the paid receipt is recorded and routed to financial review with no entitlement.
- Invoice expiry is independent of subscription expiry. Intervals are half-open: paid while `activation_at <= t < paid_through`, overdue at `t >= deadline`.
- Worked examples (spec §9): activation at 2026-10-28 14:37:00Z for one week expires 2026-11-04 14:37:00Z; that expiry plus two weeks becomes 2026-11-18 14:37Z; a late payment activated 2026-11-06 10:00Z for one week expires 2026-11-13 10:00Z with no charge for the gap.

Implemented in source: the shared time functions, `apps/api/src/modules/billing/rolling-billing-service.ts` and `rolling-fulfillment.ts` (one settlement transaction, held path versus grant), migration `0063_rolling_billing_foundation.sql`. Rolling sale is live only after the Phase 9 cutover phase reads `LIVE` through `GET /billing/capabilities` **[RV]**.

## 2. Expiry, liquidation and unpaid termination (W2)

- The retired 3× Funded unlock fee no longer exists. A Funded renewal uses the normal approved subscription fee.
- Subscription expiry blocks new entries and pending triggers at the command boundary, cancels executable entry intents and persists a mandatory close at genuine executable prices. A renewal does not cancel a liquidation that became required. Read, history, support and renewal access remain.
- An account unpaid for 240 continuous hours after expiry closes permanently (`TERMINAL_WINDOW_HOURS = 240`).

## 3. Trading inactivity (W3)

- Evaluation and Funded accounts close permanently after 240 continuous hours without a qualifying event, measured from first activation. Qualifying: an accepted market or pending order, a trade opening, a trade closing (a genuine partial close counts). Not qualifying: login, viewing, holding, payment, rejected or duplicate commands, system liquidation or cancellation, and cancellation or amendment alone.
- The clock continues through subscription expiry, payout processing, freezes, weekends and market closures. Phase transition, renewal, payout settlement, Proceed and admin adjustment do not reset it. Unused prepaid time is forfeited with no refund or credit (see [no-refund behavior](../07-commerce/no-refund-policy.md)).

## 4. Plans, prices and targets (W4)

Both plans offer five sizes. Two-Step is a separate price list, not One-Step × 0.8. Prices are per subscription week in USD; source: `APPROVED_EVALUATION_PRICES` in `packages/shared/src/challenge-products/rolling-prices.ts` (8-decimal strings such as `14.99000000`), and migration 0063 seeds the same ten rows.

| Account size | One-Step weekly | Two-Step weekly |
| ------------ | --------------: | --------------: |
| $10,000      |          $14.99 |          $11.99 |
| $25,000      |          $29.99 |          $23.99 |
| $50,000      |          $49.99 |          $39.99 |
| $100,000     |          $69.99 |          $55.99 |
| $200,000     |         $119.99 |          $95.99 |

| Rule             | One-Step                                       | Two-Step phase 1 and phase 2                                 |
| ---------------- | ---------------------------------------------- | ------------------------------------------------------------ |
| Profit target    | 12%                                            | 6% in each phase                                             |
| Consistency      | at most 35%, inclusive                         | same                                                         |
| Daily drawdown   | 2% of original phase principal                 | same                                                         |
| Daily reference  | verified EOD equity at 00:00 UTC               | same; no intraday ratchet                                    |
| Daily floor      | R − 0.02 × S                                   | same                                                         |
| Maximum drawdown | 4% trailing, no lock                           | same                                                         |
| Maximum floor    | H − 0.04 × S (committed closed-balance peak H) | same                                                         |
| Phase 2          | not applicable                                 | resets to original principal; paid time and inactivity carry |

S is the original phase principal, R the verified equity at 00:00 UTC, H the highest committed closed balance in the phase. Example: S = $100,000 and R = $105,000 give a daily floor of $103,000; H = $110,000 gives a maximum floor of $106,000. Equity at or below an applicable floor breaches. Issued invoices keep their price snapshot, and a Funded subscription is priced from its origin plan (D5). New price versions need separate approval ([product catalog](../07-commerce/product-catalog.md)).

Implemented in source: the two models, rule version 4 and the `EOD_EQUITY` daily-reference mode (`packages/shared/src/challenge-products/index.ts`), migrations 0059 and 0064. The Two-Step catalog is created INACTIVE by migration 0064 and `twoStepSale` is true only after cutover, when an active Two-Step catalog row exists **[RV]**.

## 5. Qualification and Funded activation (W5)

- Qualification is evaluated immediately when realized balance and current equity both meet the phase target and the consistency and risk checks pass. The system records an immutable qualification, blocks conflicting trading, cancels orders and closes positions at genuine executable prices; completion waits for execution reconciliation. Attributable close slippage does not alone revoke established target attainment. No independent risk breach or terminal deadline is waived.
- Evaluation prepaid time never transfers to Funded (the retired transfer rule was removed). Funded activation needs a separately purchased subscription (purpose `FUNDED_ACTIVATION`) plus approval, KYC and capacity checks, applied at sale and again at confirmation (D17). Money received without eligibility is held for review and consumes no time.
- Expired-Funded reactivation (FD-2) is **gated**: the path stays refused.

## 6. Funded risk (W6)

The Funded maximum drawdown is static at 98% of the original starting principal, tested against equity, and equality breaches. A $100,000 account keeps a $98,000 floor. There is no Funded daily or trailing drawdown, and profit, payouts, renewals and holds never move the floor (`apps/api/src/modules/funded/domain/funded-static-risk-policy.ts`: `fundedStaticFloor`, `FUNDED_STATIC_DRAWDOWN_PCT = "2.00000000"`).

## 7. Payouts and Proceed (W7, W8)

- A request is available every day with an active subscription, a realized balance of at least 102% of original principal, positions closed manually by the trader, a system-cancelled pending order set and the usual risk, status and compliance checks (`ROLLING_PAYOUT_BALANCE_PERCENT = "102.00000000"` in `payout-policy.ts`).
- Trader share advances only on PAID payouts: 60%, 70%, 80%, 90%, then 100%. Rejected and cancelled payouts never count.
- Payouts 1 to 5 settle all eligible realized profit and restore the balance to original principal by the exact gross debit. From payout 6 a partial gross request of at least 2% of original principal is allowed; the remaining balance may fall below 102% but never below principal (`ROLLING_FULL_SETTLEMENT_COUNT = 5`, `UNIVERSAL_PAYOUT_MINIMUM_PERCENT = "2.00000000"`).
- Accepting a request locks trading while the subscription and inactivity clocks continue. PAID, REJECTED and CANCELLED do not unlock; only an authorized Admin Proceed (`POST /api/v1/admin/payouts/:payoutId/proceed`, permission `PAYOUTS_PROCEED`) after the subscription, nonterminal, risk, liquidation and reconciliation guards.
- Permanent closure does not erase an already approved payable obligation. An approved payout not covered by the account balance stays PROCESSING with no debit until a reviewed resolution (FQ-P1); historical PAID payouts count toward the tier on adoption (FQ-P2).

Implemented in source: `payout-policy.ts` rolling section and `payout-proceed-policy.ts`. Phase 10 removed the retired seven-day cycle exports (`UNIVERSAL_PAYOUT_CYCLE_DAYS` and the availability helpers) from `payout-policy.ts`; `payout-policy.test.ts` asserts they are gone. The outgoing payout rail is NOT VERIFIED; see [payout processing](../07-commerce/payout-processing.md).

## 8. Affiliates (W11)

- First purchase earns 40% of net collected after discounts, once per customer–affiliate relationship (FD-1, source `affiliate-first-purchase-authority.ts`). Funded reactivation earns 10%. Both rates are protected.
- Ordinary renewals use eight permanent lifetime tiers (`affiliate-policy.ts`). An N-week renewal uses the one tier in force before the payment for all N weeks, then adds N to the count; there is no reset or downgrade.

| Tier             | Lifetime renewals | Rate |
| ---------------- | ----------------: | ---: |
| Bronze           |              0–49 |   5% |
| Silver           |             50–99 |  10% |
| Gold             |           100–199 |  15% |
| Diamond          |           200–499 |  20% |
| Elite            |           500–999 |  25% |
| Platinum         |       1,000–1,999 |  30% |
| Legend           |       2,000–4,999 |  35% |
| Ultimate Partner |            5,000+ |  40% |

- A code renewal override (0–100%) applies to newly issued invoices only. The higher of the global and per-code USD discount wins; discounts never stack and never combine with another coupon (D9). Attribution lasts 90 days (2,160 hours) from a valid code, a valid replacement restarts it, and expiry needs a new code (D13).
- Commission is available when settlement completes, with no vesting or forfeiture. Withdrawals may be requested any day for at least $100.00 from the affiliate's own unreserved balance; exactly $100.00 is valid and $99.99 is not. They are independent of trading payouts and remain payable after customer closure.
- D10 discount configuration is Admin-set and **incomplete, with no defaults (gated)**. The D18 category policy editor exists but no value is set, so affected categories stay closed (**gated**). Unattributed multiweek purchase exceptions (FD-3) and same-code re-entry (FD-4) stay blocked (**gated**). No outgoing affiliate payment sender exists; payment evidence is recorded manually.

## 9. Timers and display (W9)

Subscription and inactivity countdowns show server UTC deadlines. The browser only renders elapsed time; every trading, renewal, closure and payout permission is enforced by the server. Stale or unavailable data is labelled, and terminal accounts cannot be reactivated. Source: `GET /api/v1/trading/accounts/:accountId/lifecycle`, `GET /api/v1/trading/account-lifecycles`, and the trader panel `apps/web/src/components/account-lifecycle-panel.tsx` ([trader dashboard](../06-frontend/trader-dashboard.md)).

## 10. Precedence of trading permission

Terminal closure, then independent risk and compliance restrictions, then unresolved mandatory liquidation, then qualification, review and payout restrictions, then subscription entitlement, then session, quote, news and margin checks. Payment and Proceed cannot clear an unrelated hold.

## 11. Payment provider

NOWPayments replaces Plisio as the incoming payment provider (program step NP, in progress on this branch); Plisio documentation is historical. The mechanics above are provider-neutral: a confirmed, exact-amount-bound payment produces a receipt, entitlement and source lineage. See [NOWPayments integration](../07-commerce/nowpayments-integration.md) and [provider history](../07-commerce/payment-provider-history.md).

## 12. What is not claimed

Live merchant operation of any payment provider, outgoing payout-rail operation, legal approval of any public term (see [no-refund behavior](../07-commerce/no-refund-policy.md) and `LEGAL_REVIEW.md`), production deployment and public availability are NOT VERIFIED. The development database `propfirm_v2` was cut over locally only (progress file S9 and S10); no staging or production database was touched. The cutover tooling is Phase 9 (committed) and the legacy-code removal is Phase 10 (working tree, uncommitted when checked).

## 13. Source of wording

| W-ID | Topic                      | Section here | Primary source checked                                                |
| ---- | -------------------------- | ------------ | --------------------------------------------------------------------- |
| W1   | Rolling coverage           | 1            | `rolling-subscription.ts`, `rolling-billing-service.ts`               |
| W2   | Expiry and fee             | 2            | `rolling-subscription.ts` (`TERMINAL_WINDOW_HOURS`)                   |
| W3   | Inactivity                 | 3            | `rolling-subscription.ts` (`inactivityDeadline`)                      |
| W4   | Evaluation                 | 4            | `rolling-prices.ts`, `challenge-products/index.ts`                    |
| W5   | Qualification and transfer | 5            | spec §4.4; `billing-port.ts` (`FUNDED_ACTIVATION`)                    |
| W6   | Funded risk                | 6            | `funded-static-risk-policy.ts`                                        |
| W7   | Payout                     | 7            | `payout-policy.ts`                                                    |
| W8   | Proceed and payable        | 7            | `payout-proceed-policy.ts`, `payout-api.controller.ts`                |
| W9   | Timers                     | 9            | `account-lifecycle-read.controller.ts`, `account-lifecycle-panel.tsx` |
| W10  | Historical notice          | 1 (intro)    | historical records under `docs/10-reference/`                         |
| W11  | Affiliate                  | 8            | `affiliate-policy.ts`, `affiliate-first-purchase-authority.ts`        |

Founder decisions in force: D1–D17 resolved, D10 Admin-configured with no defaults, D18 deferred, FD-1 once per relationship, FD-2/FD-3/FD-4 blocked, FQ-1 to FQ-4, FQ-P1, FQ-P2 (see [progress record](../engineering/PV-ROLLING-MODEL-002-PROGRESS.md) and DECISIONS D-73 to D-77).

Related: [evaluation rules](evaluation-rules.md), [funded rules](funded-rules.md), [business model](business-model.md), [product overview](product-overview.md), [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md), [release runbook](../08-infrastructure/rolling-model-release-runbook.md), [release notes](../10-reference/rolling-model-release-notes.md), [specification](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).
