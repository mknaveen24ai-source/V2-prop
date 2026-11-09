# P0-004B — Automatic equity qualification to Admin Review

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../../01-product/rolling-model-policy.md). Specification: [implementation spec](../../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

> Retained historical contract text. Source and the immutable purchased rule/snapshot govern each account. For current new sales and permissions read [evaluation rules](../../01-product/evaluation-rules.md), [funded rules](../../01-product/funded-rules.md) and [payout policy by mode](../../07-commerce/payout-processing.md). Old proposals or checkpoints below are not current production proof.

Current new One-Step sales use rule version 2 from migration `0032_one_step_consistency_40.sql`:
12% target, inclusive 40% consistency, unchanged 2% daily DD, 4% trailing maximum DD without a
lock, and zero minimum trading days. Migration 0031 and purchased v1's inclusive 50% consistency
remain historical evidence. Existing One/Two/Three-Step challenges resolve their purchased
`model_rule_version_id`, including superseded rules, and retain phase/account JSON snapshots.
The migration changes current sale products only; it does not rewrite challenges or purchased snapshots.

Qualification uses exact Decimal/string values:

```text
requiredProfit = startingBalance * profitTargetPct / 100
targetEquity = startingBalance + requiredProfit
eligible = equity >= targetEquity
           AND settled consistency <= purchased limit
           AND openPositionCount == 0
           AND pendingOrderCount == 0
           AND all existing mandatory qualification safety gates pass
```

Consistency keeps the settled formula `highestProfitableDay / totalNetProfit * 100`. Undefined
consistency or nonpositive net profit cannot qualify. Telemetry remains rounded to its existing
database scale; authoritative completion compares the unrounded ratio. Above-limit consistency
leaves account, phase, attempt, and challenge ACTIVE with trading enabled and creates no review
request, lock, or review event. Later distributed profits automatically reevaluate the same path.

At flat settlement, persisted equity is normalized to settled balance and floating PnL is cleared.
Completion rejects a flat account whose persisted equity disagrees with its settled balance.
Live floating equity and market quotes never invoke qualification. Execution lineage is retained:
the realized target crossing when available, otherwise the latest authoritative closing execution
as provenance for an equity target. Existing deadline and simultaneous terminal-breach tie behavior
remains explicit; an absent closing execution cannot qualify.

Settlement updates daily profit, total profit, highest profitable day, consistency, account state,
and `ChallengeSettlementEvaluated` in one PostgreSQL transaction. The event contains only attempt,
account, execution identity, and occurrence time. It is a trigger, never financial authority.
Rollback removes both settlement effects and the event; replay emits no second trigger.

The Worker claims only these outbox events with `FOR UPDATE SKIP LOCKED`. It calls the established
authenticated internal API pattern:

```text
POST /api/v1/internal/challenges/attempts/:attemptId/evaluate-completion
Authorization: Bearer <configured internal service secret>
```

Browser Origin headers and invalid authentication are rejected. The endpoint invokes
`RequestChallengeCompletionReviewUseCase`; it returns only the evaluation result type. The Worker
contains no qualification formula or lifecycle SQL and imports no API application source.
Transport errors and unresolved boundaries retry with bounded backoff; a two-minute lease recovers
crashed claims. NOT_ELIGIBLE is a successful evaluation, and the next settlement creates a new
trigger. Existing durable retry and lease recovery make a separate reconciliation sweep redundant.

The lifecycle locks the trading account before reading settlement evidence and locking remaining
lifecycle rows. Review-request PK, state guards, versions, and stored evidence preserve one logical
transition under duplicate delivery, concurrent commands, worker races, and lost responses.
The frozen review snapshot retains starting balance, settled balance, equity, required profit,
net profit, consistency, flatness counts, source versions, and timestamps. Later mutable account
data cannot change it. P0-004A Admin decisions remain unchanged; Equity is already visibly rendered.

Trader progress exposes exact `currentEquity` and `targetEquity` strings alongside retained
realized-profit fields. Both target flags use equity. The dashboard renders server values and the
purchased consistency limit. Catalog/checkout continue reading current product metadata; new-sale
fixtures and Admin product copy use 40%.

The repository-level integration harness uses built application artifacts and an authenticated
HTTP command. Run after `pnpm build`, with an isolated local test database configuration:

```bash
pnpm exec vitest run tests/integration/p0-004b-auto-qualification.integration.test.ts --hookTimeout=30000
pnpm exec tsc -p tests/integration/tsconfig.json --noEmit
```

Database tests require `APP_ENV=test`, a dedicated local `DATABASE_URL` ending in `_test`,
`ALLOW_DESTRUCTIVE_TEST_DATABASE=true`, `MIGRATION_MODE=apply`, and
`MIGRATION_DEPLOYMENT_CONTEXT=test`. The helper creates and destroys independently named isolated
databases; ordinary development/production databases are not migrated or reset.
