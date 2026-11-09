# Qualification compatibility pointer

**Status:** compatibility pointer, 2026-11-08. This path is retained only because `scripts/ci/classify.test.mjs` names it as a fixture and older documents link to it. It is not a specification.

Current qualification and lifecycle authority:

- [Rolling model policy](01-product/rolling-model-policy.md) section 5 (qualification and Funded activation) and the [evaluation rules](01-product/evaluation-rules.md): qualification runs immediately when realized balance and equity meet the phase target with consistency and risk checks, records an immutable snapshot, closes positions at genuine executable prices and reconciles before the phase passes; the retired evaluation-to-Funded transfer was removed.
- [Risk management](05-trading-engine/risk-management.md) and [background jobs](04-backend/background-jobs.md) for the Worker and Engine paths.

The earlier automatic-qualification contract (flat-before-qualification, `PENDING_ADMIN_REVIEW` as the first gate, 35% hold while trading continues) is preserved as a dated historical record in [retained contracts](10-reference/retained-contracts/README.md) and the [historical design notes](10-reference/historical-design-notes.md). Coverage in `tests/integration/p0-004b-auto-qualification.integration.test.ts` is test presence, not a current passing run or production proof.

The only remaining caller of this path is the CI classification fixture `scripts/ci/classify.test.mjs`; do not delete this path without authorized updates to that fixture.
