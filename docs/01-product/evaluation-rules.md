# Evaluation rules

**Status:** current approved policy for the rolling model (PV-ROLLING-MODEL-002), written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. Two plans exist in source: `PROP_VENTURAS_ONE_STEP` (model 25) and `PROP_VENTURAS_TWO_STEP` (model 26), both at rule version 4 with the `EOD_EQUITY` daily-reference mode. The Two-Step catalog is created INACTIVE by migration 0064 and becomes saleable only through the cutover **[RV]**. Rationale and wording: [rolling model policy](rolling-model-policy.md) (W4, W5). The platform is unlaunched; nothing here claims production operation.

Earlier purchased accounts keep their captured rule version (versions 1 to 3 used a closed-balance daily reference, a 30-day or unlimited duration and a single phase). Those records are history, not current policy: see [historical design notes](../10-reference/historical-design-notes.md) and the notices on the dated implementation reports.

## Current rule values

| Rule                                      | One-Step                                                                                      | Two-Step phase 1 | Two-Step phase 2             |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------- | ---------------------------- |
| Account sizes                             | $10,000, $25,000, $50,000, $100,000, $200,000                                                 | same             | same                         |
| Profit target                             | 12%                                                                                           | 6%               | 6% of the original principal |
| Consistency                               | at most 35%, inclusive                                                                        | same             | same                         |
| Daily loss allowance                      | 2% of original phase principal                                                                | same             | same                         |
| Daily reference                           | verified equity at 00:00 UTC                                                                  | same             | same                         |
| Daily floor                               | reference − 0.02 × principal                                                                  | same             | same                         |
| Intraday daily high-water mark            | none (prohibited)                                                                             | none             | none                         |
| Maximum loss allowance                    | 4% trailing                                                                                   | same             | same                         |
| Maximum floor                             | highest committed closed balance − 0.04 × principal                                           | same             | same                         |
| Trailing lock                             | none                                                                                          | none             | none                         |
| Minimum trading, profitable or green days | zero                                                                                          | zero             | zero                         |
| Duration                                  | continuous while subscribed and active (`durationDays = null`)                                | same             | same                         |
| Evaluation styles                         | EA/bots, scalping, swing, overnight, weekend and copy trading allowed by captured permissions | same             | same                         |
| Fixed open-position cap                   | none                                                                                          | none             | none                         |

Weekly prices for the ten plan and size combinations are in the [business model](business-model.md) and the [product catalog](../07-commerce/product-catalog.md). Permission flags are not proof of a released external bot integration or automatic abuse detection.

"Copy trading" here means copying an outside signal, strategy or EA into your own account (D-40). Mirroring or opposing another Prop Venturas trader's account is not allowed: hedging across your own accounts, hedging or opposite trading with other users, and copying between different people's accounts are banned (D-07). Detection flags these patterns and holds the payout for manual review; it never auto-fails an account. See [fraud detection](../09-security/fraud-detection.md).

## Subscription and inactivity

Trading needs active rolling coverage. A subscription week is 168 hours; one to four weeks may be bought on any day, and renewals add time. At expiry new entries stop, executable entry intents are cancelled and positions are closed at genuine executable prices; an account unpaid for 240 continuous hours after expiry closes permanently. Separately, an account with no qualifying accepted order, trade opening or trade closing for 240 continuous hours from first activation closes permanently, and unused prepaid time is forfeited without refund or credit. Phase transition does not reset either clock. See [rolling model policy](rolling-model-policy.md) sections 1 to 3.

## Drawdown formulas

Let S be the original phase starting principal, R the verified equity at 00:00 UTC and H the highest committed closed balance in the phase. The daily floor is `round_half_up_8dp(R − 0.02 × S)`; the maximum floor is `round_half_up_8dp(H − 0.04 × S)`. Current equity at or below either applicable stored floor breaches. No intraday quote moves the daily reference. H rises only when a genuine committed realized balance sets a new peak; it never decreases and never locks at the starting balance. For S = $100,000 and R = $105,000 the daily floor is $103,000; for H = $110,000 the maximum floor is $106,000.

If authoritative evidence for the 00:00 UTC boundary is unavailable, the affected account is restricted and recovered or reviewed with genuine evidence. A stale or synthetic price is never used, and the restriction does not pause the 240-hour deadlines. An Admin can release a blocked boundary day only when the account is flat and with genuine evidence (see [admin dashboard](../06-frontend/admin-dashboard.md)).

Implemented in source: `dailyReferenceMode` and the rule constants in [`challenge-products/index.ts`](../../packages/shared/src/challenge-products/index.ts), migrations 0059 and 0060, Engine risk under [`apps/engine/src/modules/risk/`](../../apps/engine/src/modules/risk/). The superseded formulas (reference × 0.98 from a closed-balance reference, peak × 0.96) apply only to purchased rule versions 1 to 3 **[RV]**. Live risk compares executable-side equity to both floors; stale or unreconciled price evidence suspends risk evaluation rather than certifying an account safe.

## Qualification, phases and Funded activation

Qualification runs immediately when realized balance and current equity both reach `principal × (1 + target / 100)`, consistency is within 35% (highest profitable UTC day divided by total net realized profit, compared without rounding; nonpositive total profit cannot qualify) and the independent risk and evidence checks pass. A risk breach wins over qualification. The system then records an immutable qualification snapshot, blocks conflicting trading, cancels orders, closes positions at genuine executable prices and reconciles before the phase passes. Slippage attributable to that mandatory close does not alone revoke established target attainment, and no independent risk breach or deadline is waived. Flatness is no longer a precondition for qualification.

Two-Step phase 2 starts as a new auditable attempt with balance, principal and risk initialization reset to the original account size and a fresh 6% target; phase 1 realized profit and peak do not carry. Remaining paid time and the inactivity deadline carry unchanged. Rolling evaluation resets stay disabled (FQ).

Passing the last phase makes the account eligible for Funded. Evaluation prepaid time does not transfer: Funded needs a separately purchased subscription plus approval, KYC and capacity checks (see [funded rules](funded-rules.md)). The Admin challenge review shows the exact phase, attempt and versions, and a final approval is a separate paid Funded activation. `HOLD` and `REJECT` remain review outcomes. Reviewing an unresolved qualification is evidence-only: a recheck reruns proof; there is no generic approve override.

Implemented in source: [`evaluation-qualifications.ts`](../../apps/api/src/modules/challenges/domain/evaluation-qualifications.ts), [`evaluation-lifecycle-authority.ts`](../../packages/database/src/operations/evaluation-lifecycle-authority.ts) and the completion Worker. The Phase 6 report records the owning unit's executed tests (`output/pv-rolling-model-002/phase6/reports/U3.md`); this documentation task did not rerun them.

## News and operational differences

NEWS-RULES-001 applies to evaluation accounts: high-impact news trading, including speeches, is allowed. Opening, closing, pending execution and holding through news create no news warning, strike, failure, forced closure or disqualification. Other risk, billing, session, quote, margin and account checks remain enforced. Historical purchased news terms and disciplinary evidence remain immutable and are not current restrictions. See [risk management](../05-trading-engine/risk-management.md). Evaluation `eaBotsAllowed: true` is separate from the Universal [funded snapshot](funded-rules.md), which captures `eaBotsAllowed: false`.

## Sources and validation

- [Shared rule definition](../../packages/shared/src/challenge-products/index.ts) and [approved prices](../../packages/shared/src/challenge-products/rolling-prices.ts)
- Migrations [0059](../../packages/database/src/migrations/0059_daily_reference_max_balance_equity.sql), [0060](../../packages/database/src/migrations/0060_boundary_day_admin_release.sql), [0063](../../packages/database/src/migrations/0063_rolling_billing_foundation.sql) and [0064](../../packages/database/src/migrations/0064_two_step_funded_activation_witness.sql); earlier migrations stay unchanged for checksum integrity.
- [Completion policy](../../apps/api/src/modules/challenges/domain/completion-policy.ts), [qualification](../../apps/api/src/modules/challenges/domain/evaluation-qualifications.ts) and [lifecycle persistence](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts)

Historical evidence: the P0-BR-002 and BR003 reports describe the earlier revision and are unchanged ([P0-BR-002](../10-reference/p0-br-002-implementation-report.md), [BR003](../10-reference/br003-implementation-report.md)). Related: [rolling model policy](rolling-model-policy.md), [funded rules](funded-rules.md), [current state](../11-roadmap/current-state.md).
