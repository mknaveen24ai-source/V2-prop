# Business model

**Status:** current approved policy for the rolling model (PV-ROLLING-MODEL-002), written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. The source contains paid simulated evaluation access on weekly rolling subscriptions, two plans, independent bundle fulfillment, manual review and KYC, universal funded accounts, affiliate accounting and payout records. This is an implementation description; legal terms and paid-launch approval are separate. Detail and rationale: [rolling model policy](rolling-model-policy.md).

## Current new-sale offer

Both plans offer five simulated starting balances. A subscription is sold per week (1, 2, 3 or 4 weeks at a time, any day, no multiweek discount), and the price is per week in USD. Two-Step is a separate price list, not One-Step × 0.8.

| Simulated starting balance | One-Step weekly price | Two-Step weekly price |
| -------------------------- | --------------------: | --------------------: |
| $10,000                    |                $14.99 |                $11.99 |
| $25,000                    |                $29.99 |                $23.99 |
| $50,000                    |                $49.99 |                $39.99 |
| $100,000                   |                $69.99 |                $55.99 |
| $200,000                   |               $119.99 |                $95.99 |

Source: `APPROVED_EVALUATION_PRICES` in the [approved price table](../../packages/shared/src/challenge-products/rolling-prices.ts) (exact 8-decimal strings such as `14.99000000`) and the ten seed rows of [migration 0063](../../packages/database/src/migrations/0063_rolling_billing_foundation.sql). The server determines the payable amount from the published price version, eligible discounts and the purchased duration; an issued invoice keeps its price snapshot. The Funded subscription fee follows the plan the account came from (D5). The earlier $9 to $99 and $10 to $400 price lists are retired and survive only in historical records. Marketing displays the same ten prices from a generated artifact, not a live price API.

There are two plans: One-Step (`PROP_VENTURAS_ONE_STEP`, 12% target) and Two-Step (`PROP_VENTURAS_TWO_STEP`, 6% then 6%). Both use a 2% daily drawdown from verified end-of-day equity, a 4% trailing maximum drawdown without a lock and inclusive 35% consistency. The [evaluation rules](evaluation-rules.md) give the formulas. The earlier "Unlimited" duration label is retired; there is no maximum duration: the account continues while the subscription is active and the 240-hour inactivity and unpaid windows are not reached. Subscription expiry, payment checks and risk failures remain authoritative. The Two-Step catalog is inactive until the cutover **[RV]**.

## Revenue and cost lines

| Line                    | Policy                                                                                                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Evaluation subscription | Weekly price above; unused prepaid time is forfeited with no refund or credit when an account closes for inactivity or non-payment (see [no-refund behavior](../07-commerce/no-refund-policy.md)). |
| Funded subscription     | Separate purchase after qualification; normal approved fee, the retired 3× unlock fee was removed; origin plan price (D5).                                                                         |
| Trader payouts          | 60%, 70%, 80%, 90%, then 100% of gross by PAID count; payouts 1 to 5 settle all eligible profit; payout 6 onward partial gross of at least 2% of principal.                                        |
| Affiliate commission    | 40% of net collected on a first purchase (once per customer–affiliate relationship), 10% on Funded reactivation, eight lifetime renewal tiers from 5% to 40%.                                      |
| Discounts               | The higher of the global and per-code discount wins; no stacking. Discount configuration (D10) is Admin-set and incomplete, with no defaults.                                                      |

## Commercial separation

A bundle pays for multiple independent challenge items. It does not combine balances, profit targets, risk floors or qualification decisions. Confirmed payment authority precedes paid provisioning, and pending or ambiguous provider events cannot fabricate sales or accounts. Funded accounts have their own rules, KYC and capacity gates and per-account payout progression. Incoming payments do not implement outgoing payout transfers; NOWPayments replaced Plisio as the incoming provider (step NP, merged in PR #90) and Plisio material is historical. Refund tables and historical statuses remain for compatibility; the incoming-payment runtime has no refund execution flow.

Affiliate attribution lasts 90 days, a commission is available when settlement completes, and withdrawals need at least $100.00. Coupon applicability and affiliate policy exist in source; a public affiliate page and certificate generation are not established.

## Historical purchases and limitations

The platform is unlaunched. Earlier migrations retain their checksums and earlier rule versions keep their captured snapshots; balances, trades, payments and ledger records are preserved. The rolling model is forward-only (migrations 0059 onward). Validate prices and metadata through the [catalog](../07-commerce/product-catalog.md) and [checkout](../07-commerce/checkout-bundles.md) coverage. No real purchase or payout was performed by this documentation work. See [no-refund behavior](../07-commerce/no-refund-policy.md) and [historical notes](../10-reference/historical-design-notes.md).

Related: [rolling model policy](rolling-model-policy.md), [product overview](product-overview.md), [funded rules](funded-rules.md).
