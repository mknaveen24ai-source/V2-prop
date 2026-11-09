# Product overview

Prop Venturas sells evaluation access to simulated trading accounts. Account balances, order fills, positions, equity and trading results belong to a simulation. Challenge purchase payments and approved payout records are distinct commercial workflows; a simulated account balance is not a customer deposit or withdrawable principal.

**Status:** current approved policy for the rolling model (PV-ROLLING-MODEL-002), written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. Evaluation, trading, qualification, funded activation, rolling payments, payouts, affiliates, competitions and support have source implementations. Public availability and backend production operation are **UNKNOWN** in this source review; the public marketing copy identifies the platform as pre-launch. See the [rolling model policy](rolling-model-policy.md) for numbers and wording.

## Account journey

A trader buys a weekly rolling subscription (1 to 4 weeks, any day) for One-Step or Two-Step at one of five sizes. A confirmed paid checkout creates independent purchased challenge items; each provisions one challenge, one attempt per phase and one trading account under captured rules. Coverage runs in continuous 168-hour weeks from the committed payment, and renewals add time. If coverage lapses, new trading stops and positions are closed at genuine prices; 240 unpaid hours or 240 hours without a qualifying trade event close the account permanently.

Qualification happens immediately when realized balance and equity both reach the phase target and consistency and risk checks pass: the system snapshots, blocks conflicting trading, closes positions at genuine executable prices and reconciles before the phase passes. Two-Step phase 2 resets to the original principal and carries paid time and inactivity. After the final phase, Funded needs a separately purchased Funded subscription plus approval, KYC and capacity checks; evaluation time does not transfer. `HOLD` and `REJECT` are review outcomes, not browser-derived results. Breach handling uses a separate durable liquidation workflow.

Funded accounts have a static 98% floor, and trader payouts can be requested every day once the realized balance reaches 102% of principal, with a 60/70/80/90/100% share by PAID count and an Admin Proceed step to release the post-request trading hold.

The trader app shows account progress, server-UTC subscription and inactivity timers, the terminal, closed-trade history, analytics, KYC, funded accounts, payout requests, affiliate tiers and withdrawals, competition views and support tickets. Admin manages authorized operations; Support handles assigned tickets with a restricted, read-only lifecycle context.

## Boundaries

Only the current catalog defines new-sale products. Inventory and account capacity can prevent checkout even when a price exists. Profit target alone never guarantees passing. A public marketing page, a schema table or a polished screen does not prove a released feature, and rolling surfaces stay unavailable until the server capability read reports `LIVE` **[RV]**.

AI explanations and coaching are planned. Order execution, settlement, risk breaches, qualification and payouts remain deterministic and authorized.

## Sources and validation

Read the [approved prices](../../packages/shared/src/challenge-products/rolling-prices.ts), [shared catalog](../../packages/shared/src/challenge-products/index.ts), [challenge lifecycle](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts), [funded activation](../../apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts) and [marketing catalog](../../apps/marketing/src/data/evaluation-catalog.ts). Integration coverage exists in the owning modules; this documentation task did not execute it.

Related: [rolling model policy](rolling-model-policy.md), [business model](business-model.md), [evaluation rules](evaluation-rules.md), [funded rules](funded-rules.md), [competitions](competitions.md).
