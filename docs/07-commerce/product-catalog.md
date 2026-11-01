# Product catalog and inventory

**Status:** current sales offer only PROP_VENTURAS_ONE_STEP ("Prop Venturas One-Step") with five WEEKLY tiers. It is the only model and `ONE_STEP` the only challenge type; migration 0058 enforces this in the database. Availability and prices are enforced by the server.

| Account size USD | Weekly price USD |
| ---------------- | ---------------- |
| 10000            | 9                |
| 25000            | 19               |
| 50000            | 29               |
| 100000           | 49               |
| 200000           | 99               |

[Shared catalog](../../packages/shared/src/challenge-products/index.ts) and [weekly migration 0037](../../packages/database/src/migrations/0037_weekly_subscriptions.sql) define current sizes and prices. Current evaluation rules remain 12% target, 2% daily loss, 4% overall loss and 35% consistency. Evaluation duration is unlimited (`durationDays = null`) under [BR003](../01-product/evaluation-rules.md#br003-duration-policy); the weekly subscription must remain active.

## Availability and versioning

Weekly catalog availability remains unlimited, with server-enforced account capacity and subscription eligibility. Inventory administration retains its transactional reservation and allocation safeguards for supported workflows and accepts only current weekly tiers.

Checkout rechecks current sale eligibility and snapshots canonical product, model, rule and price identities. New snapshots reject missing model authority, one-time billing, retired models and noncanonical prices. Legacy Admin product management and rule publication have been removed. Admin analytics reports the five current weekly tiers; settled discounted purchase amounts remain exact strings and free coupon grants contribute zero cash revenue.

[Migration 0045](../../packages/database/src/migrations/0045_legacy_catalog_purge.sql) supports fresh local, test, staging and production initialization. It removes only the complete exact retired seed manifest: 24 models, 54 obsolete SKUs, 24 model rule versions and 48 phase rules. Partial or inconsistent manifests fail closed. Both complete-seed and already-clean states validate dependencies, the five canonical weekly products and their active rules. Foreign-key references across schemas and public logical references block deletion; failures roll back atomically. Historical migrations 0020/0031/0037 remain unchanged. Shared purchased-rule interpretation and immutable financial protections remain in place. This source change does not establish that any persistent development or production database was cleaned.

## Promotions and attribution

[Coupon policy](../../apps/api/src/modules/commerce/domain/coupon-policy.ts) checks active dates, type/size applicability, minimum purchase, usage limits and per-user reuse. Preview validation does not consume a paid redemption.

[Affiliate policy](../../apps/api/src/modules/commerce/domain/affiliate-tier-policy.ts) defines recognized purchase-count tiers: 1–50 → 10%, 51–200 → 15%, 201–500 → 25%, 501+ → 35%, with configured override support. This policy is not a complete affiliate payout portal. Keep attribution separate from customer prices and challenge risk.

## Sources and validation

Read [product/inventory controllers](../../apps/api/src/modules/commerce/presentation/), [inventory persistence](../../apps/api/src/modules/commerce/infrastructure/), [product snapshot](../../apps/api/src/modules/commerce/domain/product-snapshot.ts) and [commerce schema](../../packages/database/src/schema/commerce/).

Catalog/inventory/coupon/checkout tests exist, including PostgreSQL reservation races. Test presence does not prove a current pass; see the [DOCS-002 handoff](../10-reference/docs-002-implementation-report.md). Related: [checkout](checkout-bundles.md), [fulfillment](order-fulfillment.md), [payments](payment-processing.md), [evaluation](../01-product/evaluation-rules.md).
