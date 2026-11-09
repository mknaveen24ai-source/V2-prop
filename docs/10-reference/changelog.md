# Changelog and migration history

## 2026-11-09 — PV-ROLLING-MODEL-002, rolling 168-hour subscription model (implemented in source; not deployed)

Program branch `feature/pv-rolling-model-002`; the final merge SHA is recorded at merge by the coordinator. Founder-approved policy W1 to W11 (spec section 23) replaces calendar billing and the earlier payout and risk rules; the single policy page is [rolling model policy](../01-product/rolling-model-policy.md), the release notes are [rolling model release notes](rolling-model-release-notes.md), the plan is the [release runbook](../08-infrastructure/rolling-model-release-runbook.md) and operator procedures are in the [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md).

- **Subscriptions (W1, W2):** continuous 168-hour weeks, purchases and renewals every day for 1 to 4 weeks; activation at confirmed payment; advance renewal adds to the expiry, late renewal starts at activation. Expiry blocks trading and liquidates at genuine executable prices; an account unpaid 240 hours after expiry closes permanently. The 3x Funded unlock fee is retired.
- **Inactivity (W3):** one 240-hour trading-inactivity clock for evaluation and Funded accounts, replacing the Funded-only 30-day clock; unused prepaid time is forfeited with no refund or credit promised.
- **Plans and risk (W4 to W6):** One-Step (12% target) and Two-Step (6% then 6%); 2% daily floor from verified EOD equity at 00:00 UTC without an intraday ratchet, 4% trailing maximum without lock, inclusive 35% consistency; ten approved weekly prices (migration 0063 seed); immediate qualification then a separately purchased Funded subscription; Funded static 98% floor.
- **Payouts (W7, W8):** requests every day at 102% of original principal, trader shares 60/70/80/90/100% by PAID count, payouts 1 to 5 settle all eligible profit and restore principal, partial gross of at least 2% from payout 6, Admin Proceed after acceptance.
- **Affiliates (W11, FD-1):** first purchase 40% once per customer-affiliate relationship, eight lifetime renewal tiers, withdrawals of at least $100.
- **Schema:** forward-only migrations 0059 to 0067 (0068, the legacy-write seal, is in the working tree and was uncommitted when checked); see [database](../04-backend/database.md#rolling-model-schema-migrations-0059-to-0068).
- **Cutover:** the API, Worker and Engine refuse to run until the database owner generation is `LIVE`; the `migrate` job activates an empty database automatically; a database with data needs the reviewed cutover (`--confirm-environment <APP_ENV>` on staging and production).
- **Retired (source):** calendar billing, weekend purchase window, next-Monday start, 3x unlock fee, Funded 30-day inactivity, seven-day payout cycle and 50% first tier, flat 10% renewal, purchase-count tiers, evaluation-to-Funded transfer, flatness before qualification, auto-unlock.
- **Not verified:** live NOWPayments merchant, outgoing payout rail, legal review, hosting and DNS, any production deployment, CI state of the final SHA.

## 2026-11-09 — PV-ROLLING-MODEL-002, NOWPayments replaces Plisio (founder decision X15)

Founder decision X15 (2026-11-08) made NOWPayments the incoming crypto payment provider and retired Plisio. Implemented in source and tested locally with synthetic fixtures: hosted invoice creation behind `NOWPAYMENTS_CREATE_ENABLED` (default `false`), a lossless provider JSON parser and client, the IPN route `POST /api/v1/webhooks/payments/nowpayments` with HMAC-SHA512 verification over every known canonicalization profile and an optional `NOWPAYMENTS_IPN_SIGNATURE_PROFILE` pin (NP-R1), a durable `payment_provider_inbox` processed by authenticated retrieval, a pure fail-closed settlement evidence policy, reconciliation with consecutive-failure counters and optional JWT payment listing for missed-IPN recovery, a fake NOWPayments (`MOCK`) for local and test, and an Admin health component `payment-provider`. The IPN is a trigger only and never evidence. A merchant account, the exact signed byte string, the live payment-status shape and a real-money checkout are **NOT VERIFIED**; see [NOWPayments integration](../07-commerce/nowpayments-integration.md) and [payment security](../09-security/payment-security.md).

Forward migration 0067 (additive, no DML, no earlier migration edited) adds the payment deadline columns (`checkout_deadline_at`, `provider_expires_at`, `quote_expires_at`), `intent_fingerprint` with a per-provider partial unique index, reconciliation success and failure counters, evidence columns on `payment_provider_invoices`, provider checks widened to `PLISIO`, `NOWPAYMENTS` and `MOCK`, identity and fingerprint guard triggers, and the `payment_provider_inbox` table. The fresh chain has 68 migrations and 180 application tables (NP-U1 report, `output/pv-rolling-model-002/nowpayments/reports/U1.md`).

Plisio retirement: `PAYMENT_PROVIDER=plisio` is refused at configuration with a message naming NOWPayments, the Plisio callback route and controller are gone, leftover `PLISIO_*` variables are ignored, and historical `PLISIO` rows, identifiers and the 0030 migration stay readable and are never polled. The retired adapter files under `packages/providers/src/payments/plisio/` still exist at the time of writing and are pending deletion. History: [Plisio integration (retired)](../07-commerce/plisio-integration.md), [provider history](../07-commerce/payment-provider-history.md). Earlier entries below describe the Plisio-era baseline and are kept unchanged.

## 2026-10-18 — LEGACY-PURGE-002, weekly catalog correction and delivery

Removed obsolete Admin product management and model-rule publication, retired-model analytics and current-sale fallbacks. Current sales expose exactly one `PROP_VENTURAS_ONE_STEP` model and five weekly USD tiers: 10K/$9, 25K/$19, 50K/$29, 100K/$49 and 200K/$99. Admin inventory uses current model authority; weekly-tier analytics counts confirmed settled initial purchases and coupon grants with exact revenue. Competition award replay uses the actual attempt phase key. Historical purchased-rule parsing, two/three-step account reads, ownership, CSRF, permissions, financial immutability, affiliate accounting, funded fixed 2% drawdown and 60/70/80/90/100% payout progression remain protected.

Forward migration 0045 accepts the complete exact unreferenced retired seed manifest (24 models, 54 products, 24 rule versions and 48 phase rules), or a fully clean state after complete invariant validation. It supports fresh local/test/staging/production sequences without development-only connection settings. Partial or inconsistent identities/statuses, public logical references, cross-schema foreign keys on UUID, numeric or composite keys and invalid current products/rules cause atomic rollback. Migrations 0000–0044 and all 87 historical SQL/snapshot assets remain unchanged. Current weekly identities, active rule versions and account/financial records are not deletion targets. The Engine fixture uses the current model; coupon migration selection is deterministic; current-chain regression assertions expect 46 migrations while historical boundaries remain fixed.

Validation and delivery evidence is recorded separately for the exact candidate based on `041174d4634aabe23486e8546e51baef6e9463ad`. Local unit/boundary execution: 2,195 passed, zero failures or skips. Final focused migration execution: 22 passed, including UUID/numeric/composite cascade rollback. Corrected Engine persistence and coupon upgrade checks passed 18 and one respectively. Required schema, formatting, lint, typecheck, build, dependency audit and five CI verifier checks passed. All 1,185 mandatory integration tests passed with zero failures or skips; independent aggregation verified 245 unique files and all 23 shard records. Independent final source/security review accepted all 91 changed paths after correcting the alternate-key FK cascade finding. Exact-candidate PR and main CI remain separate delivery gates recorded with the final evidence. All database execution uses verified task-owned disposable PostgreSQL/Redis; persistent database deletion count is zero. No production/staging migration or deployment is authorized or performed by this change. See [catalog](../07-commerce/product-catalog.md) and [testing](../03-development/testing-guide.md).

## 2026-10-17 — MANUAL-NEWS-001, local implementation for independent review

Added Admin-controlled weekly UTC news publication, versioned drafts, exact-window confirmation, scoped Admin reauthentication and immutable audit/history. Forward migration 0044 switches funded admission and recovery to manual authority while preserving RC1 already-due obligations and historical external records. Missing publication permits otherwise eligible funded trading without missing-week alerts. Worker polling is retired; existing genuine-price close/settlement, static principal and unrelated financial rules are preserved. See [manual calendar operations](../04-backend/manual-news-calendar.md). Implementation remains unstaged and uncommitted in the isolated task worktree; independent review and production gates are separate.

## 2026-10-13 — P0-RISK-002D local implementation for Antigravity review

Implemented terminal account-first finalization locks, migration 0036 account-day fencing/captures/quotes, nullable legacy equity and explicit provenance, exact 00:00 UTC balance authority through a separately witnessed committed freeze, challenge/funded rollover and chronological restart recovery. Engine READY now requires continuous verified history and current OPEN physical day authority; competition risk policy stays independent. Capital-risk policy uncertainty and unrecoverable historical/equity evidence remain durably contained. Restricted terminal liquidation remains available without reopening trading.

The [single consolidated report](p0-risk-002d-implementation-report.md) contains the 38-scenario mapping, actual validation inventory and exact changed-file manifest. All implementation changes remain unstaged/uncommitted/unpushed on `task/p0-risk-002d-complete-recovery` at unchanged HEAD `0a0a1a941a714dc684dabbdb006e0f8059d845df`. Migrations 0000–0035, prior financial tests and the separate docs worktree are preserved. No ordinary development/production migration, remote CI delivery or deployment was performed. Entries below describe earlier handoffs, not current Git status.

## 2026-10-12 — P0-RISK-002C1, local transactional balance evidence

Implemented migration 0035, `balance_mutations`, dedicated balance versions, database-owned per-transition evidence and immutable provenance. Every new account receives an atomic creation anchor; existing rows remain explicitly unanchored without fabricated historical balances. Five production balance UPDATE sites supply existing business identities; the six provisioning INSERT sites share automatic anchoring. No financial formulas or accepted lock-order code were rewritten. Test fixtures use the same enforced protocol without disabling checks; exact schema-count assertions now include the new table/migration.

Implementation, actual commands/counts, initial failures and final gates are recorded in the [C1 implementation report](p0-risk-002c1-implementation-report.md). Changes remain unstaged/uncommitted/unpushed on `main` at `0d24c346ed1cc7df684900f22168680036764c4b` for independent review. No ordinary development migration, reset, deployment, midnight rollover or startup recovery was performed. The entries below retain the previous local handoffs as historical evidence.

## 2026-10-11 — P0-RISK-002C1-L1, local lock-order correction

Explicit trading → funded → instance authority now precedes payout, scaling and funded-finalization domain locking. Payout replay reads no longer take an early payout lock, and cancellation unlocks only compatible payout-owned authority. Inactivity processes candidates individually, skips contention and revalidates the latest deadline/identity/status before atomic failure and event emission. Scaling review and activation replay use local trading-first discovery; concurrent initial activation retains bounded whole-transaction replay behavior.

Local gates passed: 63 payout/funded PostgreSQL tests (including 12 blocker/concurrency tests), 38 affected Engine PostgreSQL tests, 91 focused policy/use-case tests, 9 Worker unit tests, 454 Engine unit tests on the bounded rerun, 5 boundary tests, API/Engine/Worker typechecks/builds/lint and explicit formatting/whitespace checks. The first Engine run's realtime failure is retained in the [combined report](p0-risk-002c1-implementation-report.md). Eleven paths remain unstaged/uncommitted on the same main SHA for Antigravity review. Migration 0035, balance journaling and rollover recovery are not implemented; no CI, deployment or production claim is made.

## 2026-10-11 — P0-RISK-002C1, blocked implementation

Stopped before migration 0035 under the lock-safety condition. A new isolated PostgreSQL query-level test reproduced a funded/trading deadlock (`40P01`) using settlement and payout authority lock queries, with observed waits, bounded timeouts and rollback preservation checks. The requested 002B-R1 design input was unavailable. No balance journal, schema, writer instrumentation, risk/READY change or rollover activation was implemented. Changes remain unstaged/uncommitted on main at `c4f89a554533c1118165c37bbc470fd429079156`. See the [blocked task report](p0-risk-002c1-implementation-report.md).

## P0-RISK-002 - 2026-10-11 - BLOCKED, partial safe fix

Confirmed that delayed challenge/funded daily rollover supplied later hot balance/equity with a constructed UTC midnight and could skip missed dates. The balance-writer audit found no complete ordered historical boundary authority. Under the task's stop condition, remove the unsafe fallback and gate Engine startup/readiness, UTC day changes and newly hydrated active accounts on current daily state. Stale/missing evidence keeps the Engine globally non-ready and creates no synthetic daily records. Existing commands retain serialization and transactional drain behavior.

Funded persistence now rejects conflicting boundary replays under its account row lock, retaining the original static floor. Challenge EOD trailing semantics, 35% consistency and payout rules remain unchanged. The existing timer remains in the Engine; archived P2-006 is not activated. Local results: 454 Engine unit tests, 172 Engine PostgreSQL tests and 76 evaluation/payout policy tests passed; Engine build/typecheck/lint and schema metadata check passed. Historical balance resolution and actual missed-day reconstruction remain **NOT VERIFIED**. See the [single task report](p0-risk-002-implementation-report.md) for evidence, limitations and the required follow-up design. All task changes remain unstaged/uncommitted on main at base `199788752086eb06a7ed8b15502165e95707c06d`; no Git delivery or deployment is performed.

## P0-BR-002 - 2026-10-11

Current development One-Step consistency is 35% inclusive, with 12% target, UTC EOD 2% daily loss and 4% trailing balance drawdown without a lock. Migration 0034 aligns existing One-Step development accounts (including retired models) and snapshots without resetting balances/trades/payments/ledger records. Universal trader shares are 50/60/70/80/90/100%, advancing only on PAID, with eligible/requested gross minimum equal to 2% of original funded size. Earlier 40%/50% One-Step and Universal payout values below are dated history. Implementation remains uncommitted for independent review; see the [report](p0-br-002-implementation-report.md).

This is a source/migration history, not a list of deployed releases. Date labels copied from old milestone records are historical claims, not rerun verification.

## 2026-10-11 — DOCS-002 local implementation, awaiting review

Reused integrated DOCS-001 from clean local main `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`, preserving its consolidated ancestry. Added canonical Plisio, payment-security, order-fulfillment and provider-history specifications plus the payment integration skill. Reconciled exact callback serialization, normal versus manual settlement transactions, Universal seven-day gross/net payouts, evaluation/funded permissions, PostgreSQL 17 and founder-reported hosting removal. (Historical record: superseded for current policy by PV-ROLLING-MODEL-002, see the 2026-11-09 entry.)

Migrated all 54 obsolete documents through the [complete disposition matrix](documentation-inventory.md), retaining required marketing paths, historical contract knowledge, protected hashes and the blocked rollover archive. Only Markdown changes are authorized. Results/manifests and NOT RUN operational checks are in the [DOCS-002 handoff](docs-002-implementation-report.md). No staging, commit, push, merge, provider setting or deployment is part of this handoff.

The entries below record earlier task handoffs. Their uncommitted states and counts describe those dates; that source is now integrated into this task's local baseline.

## 2026-10-10 — GIT-UNIFY-001, uncommitted integration

Based on verified main `1ad2f8f7bfa25104e459f427d10aeeee064b5842`, consolidate accepted marketing hardening, new documentation/agent guidance, Admin metric evidence routes and Engine lifecycle refresh. Preserve the newer dashboard, trading contracts and precision. Retain all 54 proposed legacy-document deletions and full shortened compatibility contracts. Preserve the unfinished rollover Worker outside executable startup with [documented blockers](blocked-development/p2-006/README.md). Original source worktrees remain untouched. No commit, push, merge or deployment is performed.

## 2026-10-09 — DOCS-001, uncommitted review handoff

Rebuilt developer/product/operations documentation against fetched main `27ea7d8466d40cf6207bb75cc9687e4ee891eead`; created repository agent skills and verified-format standards rule. Migrated old documentation through the [inventory matrix](documentation-inventory.md), keeping marketing compatibility references and all protected records.

No source, business rule, migration, infrastructure, hosting, production website, commit, push or main merge is part of this implementation.

## Recent main source work

- LAUNCH-001: standalone static React/Vite marketing application merged into main; source output is separate from trading backend deployment.
- P2-005: competition permission/CSRF/reauth, participant/action-window UI and PostgreSQL lifecycle/DQ/correction/replay/scheduled deduplication coverage.
- P2-004: trader protection PATCH commands, exact tick/executable-side validation, durable replay and old/new provenance, terminal edit dialog.
- P2-003: funded activation reason dialog with pending/error/authoritative-refresh behavior.
- P2-002: Admin account lock/unlock with durable lifecycle guards, idempotency and Engine reload outbox.
- P2-001: Admin analytics across six operational domains, exact tables/CSV and chart projections.
- F1 and migration 0033: nullable constrained system close provenance; historical rows are not backfilled with invented reasons.
- P1 history/analytics: CLOSED-position paging, execution aggregation and exact NUMERIC strings; Recharts uses display-only conversion.
- P0-004C: final manual pending-order cancellation emits an API qualification trigger; Worker reuses completion policy.
- P0-004B and migration 0032: One-Step v2 with inclusive 40%, purchased-rule joins, exact settled-equity/consistency/flatness qualification and frozen Admin review.
- P0-004A: authenticated permissioned Admin review queue/detail/decisions.
- P0-003: quote connectivity and execution readiness separated; symbol precision stays display-only.
- P0-002A and migration 0031: separate One-Step new-sale normalization; existing contracts/history preserved.
- P0-001: exact full/partial terminal manual close through authoritative Engine settlement.

This list records source presence. It does not retroactively turn old acceptance notes into current green CI.

## Durable migration sequence

| Migrations | Retained rationale                                                                                                            |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 0000–0003  | Database, identity, commerce/challenge and trading foundation                                                                 |
| 0004–0007  | Challenge attempt/core risk, breach evidence, Admin identity and internal review identity                                     |
| 0008–0012  | Manual KYC, historical funded/scaling, financial closure, review evidence and promotions                                      |
| 0013       | Multi-account checkout/capacity; preserve historical timestamps/evidence and checkout payment binding                         |
| 0014–0017  | Hashed auth tokens, Support refresh concurrency, historical reset orders, Support workspace                                   |
| 0018–0019  | Opening required-margin storage and nullable manual payment review evidence                                                   |
| 0020–0021  | Product/challenge model-rule/inventory/bundle/universal funded runtime and qualification evidence                             |
| 0022–0028  | Incremental schema expansion, governance and break-glass; inspect SQL/journal rather than infer intent from generated names   |
| 0029       | Competition tables/lifecycle/governance/rewards foundation                                                                    |
| 0030       | Plisio invoice families, callback/reconciliation runtime; old BTCPay identities retained                                      |
| 0031       | Separate model 25/current six sizes, base prices and One-Step v1 (50%); retire sale eligibility only (historical, superseded) |
| 0032       | Copy v1 rules/phases to v2 with 40%, supersede sale v1, update active product version pointers                                |
| 0033       | Nullable immutable close reason with allowed reason constraint                                                                |
| 0034       | Current development One-Step and Universal payout purchased policy                                                            |
| 0035       | Immutable closed-balance mutation journal and dedicated balance version                                                       |
| 0036       | Authoritative UTC account-day fencing, capture/quote evidence and explicit daily provenance                                   |
| 0067       | NOWPayments incoming provider: payment deadlines, intent fingerprint, inbox, widened provider checks; Plisio rows kept        |

Migrations 0037–0066 are not itemized in this table; use the migration source and journal below.

[Migration source](../../packages/database/src/migrations/) and [journal](../../packages/database/src/migrations/meta/_journal.json) are authoritative.

## Older milestone context retained

Old records dated 2026-08-31 describe checkout/capacity and manual-KYC/payout/auth foundations, including hashed token tables and durable session rotation. A 2026-09-03 entry selected BiQuote/SignalR over a planned MT5/DWX route and canonical 30-symbol launch mapping. A 2026-09-05 Day 31 record deliberately stopped at accepted/pending orders; current main later added fill/position/risk/realtime paths.

The old P0-004B implementation report recorded focused local/DB successes and a NOT VERIFIED repository verdict due to two baseline lint findings. Those results were not rerun for DOCS-001. Its base/tree/command transcript remains recoverable from the inspected Git snapshot; do not present old counts as today's test result.

## Retrieve exact previous records

Before deletion, every old document existed at this task's base. Recover its exact historical contents without restoring the current worktree:

```bash
git show 27ea7d8466d40cf6207bb75cc9687e4ee891eead:docs/CHANGELOG.md
git show 27ea7d8466d40cf6207bb75cc9687e4ee891eead:docs/P0-004B-IMPLEMENTATION-REPORT.md
```

See [historical design notes](historical-design-notes.md) for preserved plans, obsolete values and provider/contract rationale. No future release date or schema rollback is implied.
