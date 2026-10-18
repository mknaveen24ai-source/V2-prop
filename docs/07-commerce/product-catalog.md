# Product catalog and inventory

**Status:** active source catalog uses One-Step v2 rules with five weekly product sizes. Six retired One-Step one-time products remain historical. Runtime sale availability depends on durable inventory windows and account capacity, not this documentation.

[Shared catalog](../../packages/shared/src/challenge-products/index.ts) and [0037](../../packages/database/src/migrations/0037_weekly_subscriptions.sql) define the current five weekly sizes and fees. [0031](../../packages/database/src/migrations/0031_one_step_business_model.sql)/[0032](../../packages/database/src/migrations/0032_one_step_consistency_40.sql) preserve the historical one-time catalog; [0034](../../packages/database/src/migrations/0034_development_business_rules.sql) defines current 35% consistency for all One-Step development accounts. See [business model](../01-product/business-model.md) for the single price table.

## Availability and versioning

API catalog responses carry backend product/rule and inventory metadata. Windows are scoped to model/size with schedule/status/allocation. Limited availability uses durable reservation and sold counters; unlimited windows remain a separate mode. A documentation example or migration-created SKU does not create stock.

Checkout locks/rechecks current sale eligibility and snapshots purchased product/rule/price terms. Source supports a fixed current model; Admin publication of mutable core One-Step rules is rejected. Legacy mutable-rule infrastructure remains historical and is not permission to reinterpret old purchases.

P0-BR-002 aligns existing One-Step development accounts and checkout/order-item rule snapshots with current policy. Earlier model rows remain stored; no old 40%/50% policy is retained for One-Step development accounts. Price/payment data and unrelated multi-phase rules remain intact.

## Promotions and attribution

[Coupon policy](../../apps/api/src/modules/commerce/domain/coupon-policy.ts) checks active dates, type/size applicability, minimum purchase, usage limits and per-user reuse. Preview validation does not consume a paid redemption.

[Affiliate policy](../../apps/api/src/modules/commerce/domain/affiliate-tier-policy.ts) defines recognized purchase-count tiers: 1–50 → 10%, 51–200 → 15%, 201–500 → 25%, 501+ → 35%, with configured override support. This policy is not a complete affiliate payout portal. Keep attribution separate from customer prices and challenge risk.

## Sources and validation

Read [product/inventory controllers](../../apps/api/src/modules/commerce/presentation/), [inventory persistence](../../apps/api/src/modules/commerce/infrastructure/), [product snapshot](../../apps/api/src/modules/commerce/domain/product-snapshot.ts) and [commerce schema](../../packages/database/src/schema/commerce/).

Catalog/inventory/coupon/checkout tests exist, including PostgreSQL reservation races. Test presence does not prove a current pass; see the [DOCS-002 handoff](../10-reference/docs-002-implementation-report.md). Related: [checkout](checkout-bundles.md), [fulfillment](order-fulfillment.md), [payments](payment-processing.md), [evaluation](../01-product/evaluation-rules.md).
