# Checkout, bundles and fulfillment

**Status:** durable checkout/order/item/inventory reservation flows and trader bundle UI exist. Current catalog contains one evaluation model; historical mixed-model examples are not new purchasable offerings.

## Capacity and reservation

A browser cart is provisional and does not reserve stock. Checkout validates current products, prices, coupon/affiliate inputs, capacity and windows, then atomically creates purchased snapshots and inventory reservations. Multi-item failure must not reserve a partial silent cart.

[Capacity policy](../../apps/api/src/modules/commerce/domain/capacity-policy.ts) has an absolute quantity maximum of 10. Its purchasable-now calculation is the minimum of 10, available challenge slots after existing/open reservations, and funded slots after active funded accounts. Runtime [platform limits](../../packages/database/src/schema/operations/platform-limits.ts) and bundle configuration may further restrict a command; a draft “1..20” toggle must not override the code's absolute cap.

Reservation expiry releases available inventory through the implemented persistence workflow. Selecting a model/size in a UI is not a durable allocation.

## Commercial authority and independent items

A durable CONFIRMED payment with purpose CHALLENGE_PURCHASE and the correct checkout identity authorizes paid fulfillment. One checkout/payment may cover multiple independent items; order/items and challenge/account lineage must remain attributable.

For current One-Step items, each provisioned account has its own purchased balance, one phase, attempt, target, risk and review. Never aggregate bundle accounts into one trading challenge.

Late provider confirmation after expired/released inventory goes to explicit review/allocation policy; it must not silently oversell or reclaim another buyer's stock. Admin retry/manual inventory fulfillment preserves actor/reason, replay and allocation guards.

## Sources, configuration and validation

Read [create-order use case](../../apps/api/src/modules/commerce/application/create-challenge-order.ts), [paid-order policy](../../apps/api/src/modules/commerce/domain/paid-order-policy.ts), [fulfillment](../../apps/api/src/modules/commerce/application/fulfill-paid-challenge-order.ts), [manual bundle fulfillment](../../apps/api/src/modules/commerce/application/manual-bundle-fulfillment.ts), [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/) and [schema](../../packages/database/src/schema/commerce/).

Use isolated PostgreSQL tests for competing last stock, atomic mixed-size reservation, replay, expiry, paid-order binding and late-payment review. DOCS-001 created no checkout, invoice or reservation.

The [canonical fulfillment specification](order-fulfillment.md) distinguishes normal atomic payment settlement from the separate reservation, review-clearance and fulfillment transactions used by manual bundle recovery. It also documents zero-dollar orders and the SINGLE versus BUNDLE persisted shapes.

Related: [catalog](product-catalog.md), [Plisio](plisio-integration.md), [payment processing](payment-processing.md), [database](../04-backend/database.md).
