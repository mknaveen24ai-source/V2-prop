# Current product compatibility record

This path is retained because the unchanged marketing source/test references it. Canonical rules are [evaluation rules](01-product/evaluation-rules.md), [funded rules](01-product/funded-rules.md) and [business model](01-product/business-model.md). This is a compatibility projection, not a separate mutable product specification.

Current new sales: `PIPZORA_ONE_STEP` v2, exactly six base-price tiers. The exact table syntax is consumed by `apps/marketing/src/test/static-contracts.test.ts`.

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
4% TRAILING maximum DD with NO LOCK; 40% consistency completion gate for new v2 sales.

Target alone does not pass an account: settled equity, exact purchased consistency, flat positions/working orders, terminal-breach/deadline guards and Admin review apply. Purchased v1 retains 50%; historical multi-phase/funded contracts retain their captured rules.

Source: [shared catalog](../packages/shared/src/challenge-products/index.ts), [0031](../packages/database/src/migrations/0031_one_step_business_model.sql), [0032](../packages/database/src/migrations/0032_one_step_consistency_40.sql), [completion policy](../apps/api/src/modules/challenges/domain/completion-policy.ts).

Old policy/draft/permission/funded details were consolidated in the canonical documents and [historical notes](10-reference/historical-design-notes.md). Source/runtime/production status and limitations remain explicit there. Do not delete this path without separately authorized updates to its callers.
