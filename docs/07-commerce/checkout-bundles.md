# Checkout, bundles and fulfillment

**Status:** durable checkout/order/item/inventory reservation flows and trader bundle UI exist. The catalog contains exactly one evaluation model, `PROP_VENTURAS_ONE_STEP` ("Prop Venturas One-Step"); mixed-model examples in historical reports are not offerings.

## Capacity and reservation

A browser cart is provisional and does not reserve stock. Checkout validates current products, prices, coupon/affiliate inputs, capacity and windows, then atomically creates purchased snapshots and inventory reservations. Multi-item failure must not reserve a partial silent cart.

[Capacity policy](../../apps/api/src/modules/commerce/domain/capacity-policy.ts) has an absolute quantity maximum of 10. Its purchasable-now calculation is the minimum of 10, available challenge slots after existing/open reservations, and funded slots after active funded accounts. Runtime [platform limits](../../packages/database/src/schema/operations/platform-limits.ts) and bundle configuration may further restrict a command; a draft “1..20” toggle must not override the code's absolute cap.

Reservation expiry releases available inventory through the implemented persistence workflow. Selecting a size in a UI is not a durable allocation.

## Commercial authority and independent items

A durable CONFIRMED payment with purpose CHALLENGE_PURCHASE and the correct checkout identity authorizes paid fulfillment. One checkout/payment may cover multiple independent items; order/items and challenge/account lineage must remain attributable.

For current One-Step items, each provisioned account has its own purchased balance, one phase, attempt, target, risk and review. Never aggregate bundle accounts into one trading challenge.

Late provider confirmation after expired/released inventory goes to explicit review/allocation policy; it must not silently oversell or reclaim another buyer's stock. Admin retry/manual inventory fulfillment preserves actor/reason, replay and allocation guards.

## Checkout consent and country check (L-03, F-03)

The weekly purchase `POST /billing/subscriptions` needs `acceptCheckoutPolicies: true` (D-49: one checkbox for the Terms, the Refund Policy and the Risk Disclosure); otherwise it answers `POLICY_CHECKOUT_ACCEPTANCE_REQUIRED` (400) and nothing runs. The flag is evidence only and is not passed to the order domain. After the country check (`JURISDICTION_RESTRICTED`, 403, from the profile, the latest KYC submission and the IP country when a source exists), the current published version and hash of each document are recorded as `CHECKOUT` acceptances with IP and user agent, then the purchase runs. Paying an obligation (`POST /billing/obligations/:id/payments`) repeats the country check. KYC is still not required before purchase. See [policy documents](../04-backend/policy-documents.md) and [compliance gates](../04-backend/compliance-kyc.md#compliance-gates-f-03).

## Sources, configuration and validation

Read [create-order use case](../../apps/api/src/modules/commerce/application/create-challenge-order.ts), [paid-order policy](../../apps/api/src/modules/commerce/domain/paid-order-policy.ts), [fulfillment](../../apps/api/src/modules/commerce/application/fulfill-paid-challenge-order.ts), [manual bundle fulfillment](../../apps/api/src/modules/commerce/application/manual-bundle-fulfillment.ts), [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/) and [schema](../../packages/database/src/schema/commerce/).

Use isolated PostgreSQL tests for competing last stock, atomic mixed-size reservation, replay, expiry, paid-order binding and late-payment review. DOCS-001 created no checkout, invoice or reservation.

The [canonical fulfillment specification](order-fulfillment.md) distinguishes normal atomic payment settlement from the separate reservation, review-clearance and fulfillment transactions used by manual bundle recovery. It also documents zero-dollar orders and the SINGLE versus BUNDLE persisted shapes.

Related: [catalog](product-catalog.md), [Plisio](plisio-integration.md), [payment processing](payment-processing.md), [database](../04-backend/database.md).
