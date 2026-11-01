# Current source state and remaining work

P0-RISK-002D local implementation, 2026-10-13: branch `task/p0-risk-002d-complete-recovery`, unchanged base HEAD `0a0a1a941a714dc684dabbdb006e0f8059d845df`. The delivered 0035 balance journal and C1 lock protocol are preserved. Migration 0036, terminal locking, durable pre-midnight exclusion/visibility witnesses, challenge/funded rollover and chronological recovery are implemented within their provable evidence boundary. Unknowable legacy boundaries, unavailable equity and unresolved capital-risk policy remain safely contained. All changes are unstaged/uncommitted/unpushed for Antigravity review. Ordinary development and production databases remain unchanged. See the [consolidated report](../10-reference/p0-risk-002d-implementation-report.md) for current validation and deployment limits; older snapshots below are dated history.

| Area                                      | Classification               | Evidence / remaining boundary                                                                                       |
| ----------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| One-Step v2 catalog                       | IMPLEMENTED                  | Shared contract + 0031/0032; inventory/public sale availability not proven                                          |
| Purchased rule history                    | IMPLEMENTED                  | Separate versions/snapshots and exact joins; production upgrade proof not rerun                                     |
| Orders/positions/manual close/protection  | IMPLEMENTED                  | Engine services/persistence and trader routes; live process/feed proof unverified                                   |
| Live evaluation/funded risk and recovery  | IMPLEMENTED                  | Durable breach/liquidation/finalization source; complete deployed recovery unverified                               |
| Balance mutation evidence                 | DELIVERED FOUNDATION         | Preserved 0035 journal and C1 canonical authority locks                                                             |
| Daily rollover and chronological recovery | IMPLEMENTED LOCALLY / REVIEW | 0036 exclusion/witness/capture and continuous-history READY; unprovable cases remain BLOCKED; P2-006 stays archived |
| Challenge review/automatic qualification  | IMPLEMENTED                  | API policy/lifecycle, settlement/order triggers, Worker and cross-app tests present                                 |
| Trader history/analytics                  | IMPLEMENTED                  | Closed-position/execution SQL, exact DTOs, chart adapter and UI tests                                               |
| Universal funded/payout lifecycle         | IMPLEMENTED                  | KYC/capacity/eligibility and Admin paid-proof paths; external transfer operation unverified                         |
| Plisio incoming payments                  | IMPLEMENTED                  | Create/callback/reconcile/late-review code; merchant approval/production egress unverified                          |
| BTCPay                                    | DEPRECATED / HISTORICAL      | Readable old identities only; no selectable runtime provider                                                        |
| Manual KYC                                | IMPLEMENTED                  | Review/private access/encrypted fields; scanning/retention/compliance operation unverified                          |
| Competitions/governance                   | IMPLEMENTED                  | API/Engine/Worker/UI and P2-005 coverage; deployed scheduling/prize proof unverified                                |
| Admin/Support control plane               | IMPLEMENTED                  | Actual routes and permissions; Support cannot authorize financial mutations                                         |
| Marketing                                 | IMPLEMENTED                  | Static React/Vite application; hosting removal/domain retention founder-reported; DNS/Pages unverified              |
| Certificates                              | PLANNED                      | Historical proposal; no current generation module established                                                       |
| Coupon/affiliate policy                   | PARTIALLY IMPLEMENTED        | Applicability/attribution/tier code exists; complete affiliate payout portal unverified                             |
| General notifications                     | PARTIALLY IMPLEMENTED        | Auth email Worker exists; old full multichannel product promises unverified                                         |
| Claude coaching/support/analysis          | PLANNED                      | Public roadmap copy only; no executable integration/provider dependency found                                       |
| Backend production deployment             | UNKNOWN                      | Source definitions do not prove live API/Engine/Worker/PostgreSQL/Redis                                             |
| Backup/failover/performance SLO           | UNKNOWN                      | No exercised production restore/failover/load evidence in this task                                                 |

## Consolidated local development

GIT-UNIFY-001 includes the accepted 18-file WEB-002-008 marketing hardening commit, the DOCS-001 structured guide and compatible agent skills, Days46–47 metric evidence navigation alongside the newer AnalyticsDashboard, and Engine daily-rollover event rehydration/tests. Current trade-history, close/protection and chart precision remain intact. DOCS-002 migrates obsolete prose through the [54-row matrix](../10-reference/documentation-inventory.md); [historical recovery guidance](../10-reference/legacy-specifications.md) and [retained compatibility contracts](../10-reference/retained-contracts/README.md) preserve historical knowledge.

Earlier consolidation reports recorded preservation of their source worktrees. DOCS-002 checks the current original main worktree and does not reuse that historical worktree count. The [unfinished P2-006 Worker](../10-reference/blocked-development/p2-006/README.md) is preserved as non-executable source evidence; activation remains blocked by boundary/recovery and concurrency proof obligations. No Worker startup or financial policy is changed.

**Historical consolidation report, not a DOCS-002 rerun:** local repository audit, formatting, lint, typecheck, build and schema gates were reported passing. The full root test rerun passed 1,945 tests after the first run reported two unchanged frontend failures; both affected suites passed separately against the baseline and consolidated tree. Database/API/Engine/Worker integration passed 687 tests, and the qualification HTTP suite passed 22. These counts do not certify the blocked Worker or production.

## Release proof still required

P0-RISK-002D locally proves UTC boundaries through committed pre-midnight exclusion, exact replay and continuous history; no journal observation timestamp becomes commit proof. Recovery is automatic only when that evidence and any required market valuation exist. Existing legacy daily rows remain unverified, and capital movements retain containment until an approved risk contract exists. The [report](../10-reference/p0-risk-002d-implementation-report.md) distinguishes all local tests from CI and production evidence.

Close risk-appropriate gates for margin affordability, funded breach/inactivity liquidation, cost/net-P&L invariance, scheduled UTC boundary recovery, fresh fail-closed calendar data, historical rule semantics, legal checkout consent, payout transfer/reconciliation, provider continuity, backup restore and repository/release checks.

Source tests and old milestone PASS notes cannot certify these gates. DOCS-002 makes no new repository-wide CI, deployed application or production-readiness claim. Its scoped results are in the [handoff](../10-reference/docs-002-implementation-report.md). No future release dates are invented.

Sources: [API](../../apps/api/src/modules/), [Engine](../../apps/engine/src/modules/), [Worker](../../apps/worker/src/main.ts), [shared catalog](../../packages/shared/src/challenge-products/index.ts), [marketing](../../apps/marketing/src/). Related: [changelog](../10-reference/changelog.md), [future AI](future-ai-roadmap.md).

## Historical P0-RISK-002C1-L1 local handoff, 2026-10-11

At base `c4f89a554533c1118165c37bbc470fd429079156`, local and remote main passed preflight with the six original C1 files preserved and an empty index. L1 corrects the confirmed settlement/payout deadlock and the related inactivity, scaling/activation and funded-finalization lock interactions using explicit trading → funded → instance authority. The original reproducer remains as historical evidence. Local validation passed 63 payout/funded PostgreSQL tests, 38 affected Engine PostgreSQL tests, 91 funded/payout policy/use-case tests, 9 Worker unit tests, 454 Engine unit tests on the bounded rerun and 5 import-boundary tests. API/Engine/Worker typechecks, builds and lint passed. The first default-worker Engine run failed one realtime assertion; both runs are recorded in the [combined report](../10-reference/p0-risk-002c1-implementation-report.md).

That dated handoff left eleven paths for independent review. The resumed C1 authorization identifies L1 as accepted and delivered in the current baseline. The missing 002B-R1 file is no longer a stop condition because the CTO restated its required contracts. Migration 0035 was subsequently delivered, and the P0-RISK-002D implementation above now adds evidence-backed rollover/recovery. Local tests do not establish universal deadlock freedom, deployment or production readiness.

## NEWS-RULES-001 local implementation, 2026-10-16

The isolated `task/news-rules-001-funded-calendar` worktree is based on approved `634b6050440a6ec348a3a7c9aca39b74d8905f2b`. It implements evaluation news freedom, funded global half-open blackouts, verified 30-minute calendar authority, durable cancellation/close/recovery intent and non-punitive UI/errors. Migration 0043 adds separate operational evidence; 0000–0042 and historical purchased/disciplinary records remain unchanged. Original-principal funded static risk and physical UTC fences remain authoritative.

This is local source and test work awaiting independent Antigravity post-review. Complete commands/results, hashes, limitations and source traceability live in `/home/prime24/prop-venturas-news-rules-001-evidence`. No staging, commit, push, PR, merge, shared/production migration or deployment is authorized. Existing dated reports above remain historical; this entry does not claim remote CI, live feed verification, real broker fills or production readiness.

NEWS-RULES-001-RC1 corrects the confirmed missed-onset reschedule defect using verified revision intervals and a shared discovery/planning/final-SQL obligation predicate. The original Codex final audit was FAIL; it remains preserved. Current correction evidence and the strict read-only Antigravity handoff are versioned under `/home/prime24/prop-venturas-news-rules-001-evidence/recovery-correction-001`. Independent acceptance remains outstanding. `FOREX_FACTORY_ACCESS_APPROVAL_REQUIRED` remains an unresolved deployment prerequisite: no approved endpoint or real response contract was supplied, and no live provider validation is claimed.

Mandatory RC1 validation also exposed a funded activation replay failure caused by nested JSON object key ordering after PostgreSQL JSONB persistence. The user authorized a narrow complete-structure comparison correction and regression tests. Snapshot values, exact policy keys/types and historical optional metadata are preserved; no purchased record is rewritten.
