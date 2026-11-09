# Product catalog and inventory

**Status:** current approved policy for the rolling model (PV-ROLLING-MODEL-002), written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. The catalog has two evaluation models, `PROP_VENTURAS_ONE_STEP` ("Prop Venturas One-Step") and `PROP_VENTURAS_TWO_STEP`, each with five sizes sold as weekly rolling subscriptions. Availability and prices are enforced by the server. Migration 0064 creates the Two-Step catalog INACTIVE and unsaleable; it becomes saleable only when the cutover flips it **[RV]**. Detail: [rolling model policy](../01-product/rolling-model-policy.md).

## Approved weekly prices

Price per subscription week in USD. One to four weeks may be bought at a time, any day, with no multiweek discount, so the payable amount is the weekly price times the purchased weeks less any eligible discount. Two-Step is a separate list, not One-Step × 0.8.

| Account size USD | One-Step weekly USD | Two-Step weekly USD |
| ---------------- | ------------------: | ------------------: |
| 10000            |               14.99 |               11.99 |
| 25000            |               29.99 |               23.99 |
| 50000            |               49.99 |               39.99 |
| 100000           |               69.99 |               55.99 |
| 200000           |              119.99 |               95.99 |

The [approved price table](../../packages/shared/src/challenge-products/rolling-prices.ts) (`APPROVED_EVALUATION_PRICES`, exact strings such as `14.99000000`) and the versioned `subscription_price_versions` rows of [migration 0063](../../packages/database/src/migrations/0063_rolling_billing_foundation.sql) define current prices; the [shared catalog](../../packages/shared/src/challenge-products/index.ts) defines the models and rule version 4. An issued invoice keeps its price snapshot. A new price version needs separate approved policy, permission, re-authentication, a reason and an audit record; Admin shows the ten prices read-only and the publish action stays gated. The Funded subscription uses the origin plan column (D5). The older five-tier ($9 to $99) and six-tier ($10 to $400) lists are retired; their migrations remain unchanged as history.

Current evaluation rules: One-Step 12% target; Two-Step 6% then 6%; 2% daily loss from verified end-of-day equity, 4% trailing maximum loss without a lock and inclusive 35% consistency ([evaluation rules](../01-product/evaluation-rules.md)). There is no maximum duration; the subscription must remain active.

## Availability and versioning

Weekly catalog availability remains unlimited, with server-enforced account capacity and subscription eligibility. Inventory administration retains its transactional reservation and allocation safeguards for supported workflows.

Checkout rechecks current sale eligibility and snapshots canonical product, model, rule and price identities. New snapshots reject missing model authority, one-time billing, retired models and noncanonical prices. Legacy Admin product management and rule publication have been removed. Admin analytics reports weekly tiers; settled discounted purchase amounts remain exact strings and free coupon grants contribute zero cash revenue. Free Funded activation is prohibited.

[Migration 0045](../../packages/database/src/migrations/0045_legacy_catalog_purge.sql) supports fresh local, test, staging and production initialization. It removes only the complete exact retired seed manifest (24 models, 54 obsolete SKUs, 24 model rule versions and 48 phase rules); partial or inconsistent manifests fail closed, and failures roll back atomically. Historical migrations 0020, 0031 and 0037 remain unchanged. This source change does not establish that any persistent development or production database was cleaned.

## Promotions and attribution

Rolling coupons are created through the Admin rolling-coupon routes (`POST /api/v1/admin/coupons/rolling`, `PATCH /api/v1/admin/coupons/rolling/:id`) and carry no calendar period. [Coupon policy](../../apps/api/src/modules/commerce/domain/coupon-policy.ts) checks active dates, applicability, usage limits and per-user reuse. Preview validation does not consume a paid redemption.

Affiliate economics follow [`affiliate-policy.ts`](../../apps/api/src/modules/affiliates/affiliate-policy.ts). First purchase pays 40% and Funded reactivation 10% of net collected after discounts, both fixed. Ordinary renewals use eight lifetime tiers: Bronze 0 to 49 renewals = 5%, Silver 50 to 99 = 10%, Gold 100 to 199 = 15%, Diamond 200 to 499 = 20%, Elite 500 to 999 = 25%, Platinum 1,000 to 1,999 = 30%, Legend 2,000 to 4,999 = 35%, Ultimate Partner 5,000+ = 40%. A code override of 0 to 100% applies to newly issued renewal invoices only. First purchase pays once per customer–affiliate relationship (FD-1).

- **One owner per purchase:** a coupon and an affiliate code are mutually exclusive (`COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE`); between the global and per-code affiliate discounts the higher actual USD discount wins; discounts never stack. One commission owner is recognized per settled payment.
- **Attribution** lasts 90 days (2,160 hours) from a valid code; a valid replacement code restarts it and expiry needs a new code (D13).
- **D10 discount configuration** (global and per code) is Admin-set and incomplete with no defaults: an incomplete draft cannot be activated.
- **D18 category policy** has an Admin editor but no value is set, so affected categories stay closed. FD-3 (unattributed multiweek exception) and FD-4 (same-code re-entry) stay blocked.

The earlier purchase-count tier file [`affiliate-tier-policy.ts`](../../apps/api/src/modules/commerce/domain/affiliate-tier-policy.ts) (1 to 50 at 10% up to 501+ at 35%) is retired policy. Phase 10 did not remove it: it is still exported from `commerce/domain/index.ts` and imported by `drizzle-commerce-persistence.ts` (challenge-order, that is standalone, commission recognition; an open Phase 10 item).

## Sources and validation

Read [product/inventory controllers](../../apps/api/src/modules/commerce/presentation/), [inventory persistence](../../apps/api/src/modules/commerce/infrastructure/), [product snapshot](../../apps/api/src/modules/commerce/domain/product-snapshot.ts), [commerce schema](../../packages/database/src/schema/commerce/) and the [affiliate module](../../apps/api/src/modules/affiliates/).

Catalog, inventory, coupon, checkout and affiliate tests exist, including PostgreSQL reservation races. Test presence does not prove a current pass; this documentation task ran none. Related: [checkout](checkout-bundles.md), [fulfillment](order-fulfillment.md), [payments](payment-processing.md), [evaluation](../01-product/evaluation-rules.md), [rolling model policy](../01-product/rolling-model-policy.md).
