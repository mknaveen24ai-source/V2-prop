# Business model

**Status:** the source contains paid simulated evaluation access, a current One-Step catalog, independent bundle fulfillment, manual review and KYC, universal funded accounts, and payout records. This is an implementation description; legal terms and paid-launch approval are separate.

## Current new-sale offer

| Simulated starting balance | Base price in USD |
| -------------------------- | ----------------: |
| $5,000                     |               $10 |
| $10,000                    |               $20 |
| $25,000                    |               $50 |
| $50,000                    |              $100 |
| $100,000                   |              $200 |
| $200,000                   |              $400 |

These are base prices from the [shared catalog](../../packages/shared/src/challenge-products/index.ts) and [migration 0031](../../packages/database/src/migrations/0031_one_step_business_model.sql). Backend catalog, eligible coupons, inventory, and checkout snapshots determine the actual payable amount. Marketing currently displays sizes and risk values, not a live price/stock API.

One-Step v2 uses 12% target, 2% daily drawdown, 4% trailing maximum drawdown without a lock, and inclusive 40% consistency. The [evaluation rules](evaluation-rules.md) specify reference formulas and completion gates. Source duration remains 30 days from the first closed trade; do not infer unlimited evaluation duration from the zero minimum-day counts.

## Commercial separation

A bundle pays for multiple independent challenge items. It does not combine balances, profit targets, risk floors, or qualification decisions. Confirmed payment authority precedes paid provisioning. Pending or ambiguous provider events cannot fabricate sales or accounts.

Universal funded accounts have their own rules, KYC/capacity gates, and per-account payout progression. Incoming Plisio payments do not implement outgoing payout transfers. Refund tables and historical statuses remain for compatibility; current incoming-payment runtime has no refund execution flow.

Coupon applicability and affiliate attribution/rate policies exist. A full affiliate withdrawal portal and certificate generation are not established by these policies or historical plans.

## Historical purchases and limitations

Migration 0031 retired sale eligibility for earlier models while retaining their rows and data. Migration 0032 added One-Step v2 instead of rewriting purchased v1. The purchased `model_rule_version_id` and order item snapshot must remain authoritative, including paid orders awaiting provisioning.

Validate prices and metadata through [catalog](../07-commerce/product-catalog.md) and [checkout](../07-commerce/checkout-bundles.md) coverage. DOCS-001 performed no real purchase or payout. See [no-refund behavior](../07-commerce/no-refund-policy.md) and [historical notes](../10-reference/historical-design-notes.md).
