# Product compatibility pointer

**Status:** compatibility pointer, 2026-11-08. This path is retained only because `scripts/ci/classify.test.mjs` names it as a fixture and older documents link to it. It is not a product specification and holds no price table. The marketing test no longer reads it.

Current product policy lives in:

- [Rolling model policy](01-product/rolling-model-policy.md): the single current-policy page (subscriptions, prices, payouts, affiliates).
- [Evaluation rules](01-product/evaluation-rules.md) and [funded rules](01-product/funded-rules.md).
- [Business model](01-product/business-model.md), which carries the exact ten weekly prices.

The original full contracts are retained as dated historical records in [retained contracts](10-reference/retained-contracts/README.md) and [historical design notes](10-reference/historical-design-notes.md). They describe an earlier revision (calendar billing, 50-first payout split, closed-balance references) that PV-ROLLING-MODEL-002 superseded.

The only remaining caller of this path is the CI classification fixture `scripts/ci/classify.test.mjs`; do not delete this path without authorized updates to that fixture.
