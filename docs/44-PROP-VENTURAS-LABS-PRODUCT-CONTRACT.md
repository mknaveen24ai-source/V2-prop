# Current product compatibility record

This path is retained because the unchanged marketing source/test references it. Canonical rules are [evaluation rules](01-product/evaluation-rules.md), [funded rules](01-product/funded-rules.md) and [business model](01-product/business-model.md). This is a compatibility projection, not a separate mutable product specification.

Current new sales: `PROP_VENTURAS_ONE_STEP` v2, exactly six base-price tiers. The exact table syntax is consumed by `apps/marketing/src/test/static-contracts.test.ts`.

<!-- prettier-ignore -->
| Account size | Price (USD) |
| --- | ---: |
| $5,000 | $10 |
| $10,000 | $20 |
| $25,000 | $50 |
| $50,000 | $100 |
| $100,000 | $200 |
| $200,000 | $400 |

12% profit target, 2% daily DD from the captured closed-balance reference at 00:00 UTC;
4% TRAILING maximum DD with NO LOCK; 35% consistency completion gate for all development One-Step accounts.

Target alone does not pass an account: settled equity, exact consistency, flat positions/working orders, terminal-breach/deadline guards and Admin review apply. Above 35% blocks qualification and leaves the account ACTIVE and tradable. Universal payout tiers are 50%, 60%, 70%, 80%, 90%, then 100%, advancing only on PAID; minimum eligible/requested gross is 2% of original funded size.

Source: [shared catalog](../packages/shared/src/challenge-products/index.ts), [0034](../packages/database/src/migrations/0034_development_business_rules.sql), [completion policy](../apps/api/src/modules/challenges/domain/completion-policy.ts), [P0-BR-002 report](10-reference/p0-br-002-implementation-report.md).

Old policy/draft/permission/funded details were consolidated in the canonical documents and [historical notes](10-reference/historical-design-notes.md). Source/runtime/production status and limitations remain explicit there. Do not delete this path without separately authorized updates to its callers.
