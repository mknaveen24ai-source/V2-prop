# Product overview

Prop Venturas sells evaluation access to simulated trading accounts. Account balances, order fills, positions, equity, and trading results belong to a simulation. Challenge purchase payments and approved payout records are distinct commercial workflows; a simulated account balance is not a customer deposit or withdrawable principal.

**Status:** evaluation, trading, account review, funded activation, payments, payouts, competitions, and support have source implementations. Public availability and backend production operation are **UNKNOWN** in this source review. The public marketing copy identifies the platform as pre-launch.

## Account journey

A confirmed paid checkout creates independent purchased challenge items. Each current One-Step item provisions one challenge, one phase, one attempt, and one trading account. Trading starts under captured rules. Qualifying settled, flat accounts enter `PENDING_ADMIN_REVIEW`; the trading account locks while an authorized reviewer decides. Passing leads to a funded activation workflow gated by approved KYC and funded capacity.

`HOLD` and `REJECT` are review outcomes, not browser-derived pass/fail calculations. Breach handling uses a separate durable liquidation workflow. `ONE_STEP` is the only challenge type and `PROP_VENTURAS_ONE_STEP` ("Prop Venturas One-Step") the only model, so every account has exactly one phase. The database rejects any other challenge type from migration 0058.

The trader app offers account progress, terminal, closed-trade history, analytics, KYC, funded accounts, payout requests, competition views, and support tickets. Admin manages authorized operations; Support handles assigned tickets with a restricted credential surface.

## Boundaries

Only the current catalog defines new-sale products. Inventory and account capacity can prevent checkout even when a price exists. Profit target alone never guarantees passing. A public marketing page, a schema table, or a polished screen does not prove a released feature.

AI explanations and coaching are planned. Order execution, settlement, risk breaches, qualification, and payouts remain deterministic and authorized.

## Sources and validation

Read the [shared catalog](../../packages/shared/src/challenge-products/index.ts), [challenge lifecycle](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts), [funded activation](../../apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts), and [marketing catalog](../../apps/marketing/src/data/evaluation-catalog.ts). Lifecycle integration coverage exists under the API challenges module; it was not executed for DOCS-001.

Related: [business model](business-model.md), [evaluation rules](evaluation-rules.md), [funded rules](funded-rules.md), [competitions](competitions.md).
