# Historical contracts and design knowledge

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md). Current implemented rules: [evaluation rules](../01-product/evaluation-rules.md) and [funded rules](../01-product/funded-rules.md).

**Status:** HISTORICAL / PLANNED where stated. This consolidates unique relevant knowledge from superseded numbered design specifications. It is not a second current product specification.

DOCS-002 exact originals remain in preserved local Git at `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`; DOCS-001 also recorded its earlier `27ea7d8466d40cf6207bb75cc9687e4ee891eead` snapshot. The [migration matrix](documentation-inventory.md) records each old path, purpose, accuracy, unique knowledge, source/reference dependency and destination. Use `git show <base>:<old-path>` for an original draft; do not treat it as current authority.

## Contract lineage

Older One/Two/Three-Step catalogs and model-specific day/week/precision/idea-risk rules are historical. Migration 0020's definitions and subsequent purchased snapshots remain part of durable history. A current one-phase catalog does not justify dropping generic phase storage or rewriting old accounts.

The following describes earlier development decisions; [P0-BR-002](p0-br-002-implementation-report.md) supersedes their One-Step consistency and Universal payout values for the unlaunched platform.

0031 creates a separate One-Step model (stored as `PROP_VENTURAS_ONE_STEP` since migration 0057), retires old sale eligibility and introduces its v1 50% consistency contract. 0032 copies definitions to v2 at 40% and changes active sale-product pointers; it does not mutate v1 purchased values. Old paid orders awaiting fulfillment remain purchased contracts. Exact `model_rule_version_id` joins replace the old misleading “current active rule” language.

Legacy fixed consistency/scalping helper percentages and holding-duration categories may still exist for historical policies. They must not be applied to current One-Step permissions. Current evaluation target authority is settled equity/flatness plus net-profit consistency/provenance; the earlier realized-target-only checkpoint is superseded.

## Funded, resets and scaling

Historical NON_SCALING uses its own 100% trader payout policy and no universal rolling clock. SCALING retains approved baselines, target/review/generation records and historical split/doubling rules. Universal funded mode does not delete these records or make their historical settings active for new purchases.

Challenge/funded paid-reset and free-reset ideas existed in prior specifications. Reset tables/migrations preserve lineage, including public suffixes and immutable original events. Presence of storage is not proof that current One-Step/universal paid resets are offered. Current snapshots and reachable controllers decide availability.

## Providers and commerce

MT5/DWX was an earlier market-data proposal; BiQuote/SignalR and mock are current adapters. Retain the provider-neutral interface and explicit canonical aliases. Commercial display/redistribution/usage/rate/SLA approvals remain independent launch evidence.

BTCPay was the earlier incoming-payment choice. Plisio cutover keeps original provider IDs/transaction references readable but removes active BTCPay selection/calls/webhooks. Never relabel old payments Plisio.

Coupon applicability/redemption and affiliate attribution/tier policy are implemented foundations. Older full coupon/affiliate administration, withdrawal, fraud/notification and reporting promises are not all implemented product surfaces. One paid checkout can have item-level promotion/attribution facts; qualification never depends on affiliate data.

The older inventory/bundle drafts proposed mutable configuration ranges and scarcity badges. Current limits, windows and transactions override those descriptions. Migration-created products do not fabricate allocations. Late payment after released stock requires explicit review.

## Proposed certificates and notifications

Certificates were proposed as immutable artifacts of already-authoritative outcomes: CHALLENGE_PASSED, FUNDED_TRADER, PAYOUT and COMPETITION_ACHIEVEMENT. Generation would need event idempotency, private storage/download authorization, safe public metadata, template/version provenance and review of licensed assets. No current generation module is established; certificates must never decide a financial/lifecycle outcome.

Old multichannel notifications/templates/preferences are plans beyond the implemented durable authentication email Worker. Resend auth email, founder incoming email forwarding and Support tickets are three different mechanisms. Automated customer-support/coaching AI is planned.

## Architecture, security and operations intentions

Retained principles: durable PostgreSQL truth, exact Decimal/NUMERIC arithmetic, account serialization plus transactional protection, restart reconstruction, bounded feed/realtime backpressure, provider-neutral boundaries, least-privilege session surfaces, explicit audited privileged actions and historical-record preservation.

Old “no query per tick,” performance budgets, autoscaling, multi-Engine distribution, tracing/dashboard/alert recommendations and RPO/RTO targets were design goals. Current guards can query news/risk state; universal statements or unmeasured throughput numbers are not certified implementation.

Old ADR guidance emphasized context, decision, alternatives, consequences, migration/rollback and validation. No accepted numbered ADR decision ledger was established by a template README. Record future material decisions with source and acceptance evidence rather than inventing retroactive approvals.

UI source/license catalogs and external automation/install suggestions were planning material. Current shared tokens/primitives/brand and protected notices are authoritative for UI reuse. Obsolete agent instructions ranked Markdown above code and proposed broad tool actions; the new [skills/rules](../03-development/agent-skills.md) preserve user scope, source authority and explicit publication boundaries.

Legal/refund/KYC/security drafts are not approvals, certification or enforceable finalized commercial terms. Anti-abuse lists describe intended restrictions; current deterministic enforcement/detection scope must be verified before making public promises.

## Validation limits

The previous P0-004B report's test counts, old branch SHA, reproduced lint findings and retry notes are historical reports, not DOCS-001 checks. The protected [release CI audit](../../PropFirm-V2-Release-CI-Test-Reliability-Audit.docx) remains untouched for its exact evidence. Current source/release gaps live in [current state](../11-roadmap/current-state.md).

Related: [database](../04-backend/database.md), [changelog](changelog.md), [evaluation](../01-product/evaluation-rules.md), [funded](../01-product/funded-rules.md).

## DOCS-002 reconciliation of legacy detail

The original ingress contract's owned place/cancel/close/protection and one-use realtime ticket requirements live in the Engine order/realtime guides. Its private-service boundary remains distinct from browser authentication. The risk/qualification contract's closed-balance daily reference, unlocked trailing high water, inclusive equity breach and purchased-version flat-settlement gates live in evaluation/risk docs.

Inventory/bundle/Admin-product drafts retain their useful reservation/window, independent-item, immutable-price/rule, late-payment and audit principles through catalog/checkout/fulfillment docs. Draft quantity ranges or mutable-rule claims do not override the implemented ten-item cap or fixed One-Step core. Historical reset impact maps preserve lineage and pending paid orders without offering current Universal paid resets.

The detailed old Plisio guide was migrated into the canonical integration/security/fulfillment pages, including order-number recovery, JSON reserialization/HMAC, bounded invoice families, atomic normal settlement, manual stock review, strict-no-refund metadata, Admin health and unverified merchant setup intentions. DOCS-002 corrected its production-contract wording, validation ordering and manual-recovery atomicity claims. Historical setup ideas such as disabled underpayment tolerance, shop-paid commission, IP restrictions and white label remain unverified proposals rather than applied settings.

The legacy environment draft mentioned Stripe as unselected and instructed against adding its config without selection; it did not establish an active integration or a documented rejection reason. Legacy agent instructions also listed alternate processors, including CoinPayments, as replacements requiring product/architecture approval. NOWPayments has no established runtime or proposal evidence in this review. The [provider history](../07-commerce/payment-provider-history.md) distinguishes those mentions from implementations.

The P0-004B implementation report's original commands, integration counts, reproduced lint baseline and NOT VERIFIED verdict remain recoverable in the base. The final-pending-cancellation contract's `ChallengeOrderTerminalized` payload, account-before-order serialization, atomic outbox insertion, replay suppression and API-owned re-evaluation are preserved in [background jobs](../04-backend/background-jobs.md) and [order lifecycle](../05-trading-engine/order-lifecycle.md); REJECTED/EXPIRED remain future support boundaries, not an implemented generic scheduler.

The founder-reported removal of hosting while retaining the domain of the earlier brand is external context from the DOCS-002 brief (the Prop Venturas domain `propventuras.com` was selected later). It supersedes assumptions of current Pages operation without establishing a new DNS, hosting or domain fact. Source build architecture and old hosting records remain distinguishable.
