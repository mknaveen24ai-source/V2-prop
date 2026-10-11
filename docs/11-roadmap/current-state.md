# Current source state and remaining work

Snapshot: clean local main `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`, 2026-10-11. Its tree matches recorded `origin/main` while preserving additional local ancestry. DOCS-001 and prior consolidation source are already in this base. Only DOCS-002 documentation changes remain uncommitted in the separate task worktree, awaiting Antigravity post-review and CTO acceptance. Local evidence is separate from release/production proof.

| Area                                     | Classification          | Evidence / remaining boundary                                                                          |
| ---------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------ |
| One-Step v2 catalog                      | IMPLEMENTED             | Shared contract + 0031/0032; inventory/public sale availability not proven                             |
| Purchased rule history                   | IMPLEMENTED             | Separate versions/snapshots and exact joins; production upgrade proof not rerun                        |
| Orders/positions/manual close/protection | IMPLEMENTED             | Engine services/persistence and trader routes; live process/feed proof unverified                      |
| Live evaluation/funded risk and recovery | IMPLEMENTED             | Durable breach/liquidation/finalization source; complete deployed recovery unverified                  |
| Daily rollover                           | PARTIALLY IMPLEMENTED   | Tick-driven paths exist; scheduled P2-006 Worker is archived and blocked                               |
| Challenge review/automatic qualification | IMPLEMENTED             | API policy/lifecycle, settlement/order triggers, Worker and cross-app tests present                    |
| Trader history/analytics                 | IMPLEMENTED             | Closed-position/execution SQL, exact DTOs, chart adapter and UI tests                                  |
| Universal funded/payout lifecycle        | IMPLEMENTED             | KYC/capacity/eligibility and Admin paid-proof paths; external transfer operation unverified            |
| Plisio incoming payments                 | IMPLEMENTED             | Create/callback/reconcile/late-review code; merchant approval/production egress unverified             |
| BTCPay                                   | DEPRECATED / HISTORICAL | Readable old identities only; no selectable runtime provider                                           |
| Manual KYC                               | IMPLEMENTED             | Review/private access/encrypted fields; scanning/retention/compliance operation unverified             |
| Competitions/governance                  | IMPLEMENTED             | API/Engine/Worker/UI and P2-005 coverage; deployed scheduling/prize proof unverified                   |
| Admin/Support control plane              | IMPLEMENTED             | Actual routes and permissions; Support cannot authorize financial mutations                            |
| Marketing                                | IMPLEMENTED             | Static React/Vite application; hosting removal/domain retention founder-reported; DNS/Pages unverified |
| Certificates                             | PLANNED                 | Historical proposal; no current generation module established                                          |
| Coupon/affiliate policy                  | PARTIALLY IMPLEMENTED   | Applicability/attribution/tier code exists; complete affiliate payout portal unverified                |
| General notifications                    | PARTIALLY IMPLEMENTED   | Auth email Worker exists; old full multichannel product promises unverified                            |
| Claude coaching/support/analysis         | PLANNED                 | Public roadmap copy only; no executable integration/provider dependency found                          |
| Backend production deployment            | UNKNOWN                 | Source definitions do not prove live API/Engine/Worker/PostgreSQL/Redis                                |
| Backup/failover/performance SLO          | UNKNOWN                 | No exercised production restore/failover/load evidence in this task                                    |

## Consolidated local development

GIT-UNIFY-001 includes the accepted 18-file WEB-002-008 marketing hardening commit, the DOCS-001 structured guide and compatible agent skills, Days46–47 metric evidence navigation alongside the newer AnalyticsDashboard, and Engine daily-rollover event rehydration/tests. Current trade-history, close/protection and chart precision remain intact. DOCS-002 migrates obsolete prose through the [54-row matrix](../10-reference/documentation-inventory.md); [historical recovery guidance](../10-reference/legacy-specifications.md) and [retained compatibility contracts](../10-reference/retained-contracts/README.md) preserve historical knowledge.

Earlier consolidation reports recorded preservation of their source worktrees. DOCS-002 checks the current original main worktree and does not reuse that historical worktree count. The [unfinished P2-006 Worker](../10-reference/blocked-development/p2-006/README.md) is preserved as non-executable source evidence; activation remains blocked by boundary/recovery and concurrency proof obligations. No Worker startup or financial policy is changed.

**Historical consolidation report, not a DOCS-002 rerun:** local repository audit, formatting, lint, typecheck, build and schema gates were reported passing. The full root test rerun passed 1,945 tests after the first run reported two unchanged frontend failures; both affected suites passed separately against the baseline and consolidated tree. Database/API/Engine/Worker integration passed 687 tests, and the qualification HTTP suite passed 22. These counts do not certify the blocked Worker or production.

## Release proof still required

Close risk-appropriate gates for margin affordability, funded breach/inactivity liquidation, cost/net-P&L invariance, scheduled UTC boundary recovery, fresh fail-closed calendar data, historical rule semantics, legal checkout consent, payout transfer/reconciliation, provider continuity, backup restore and repository/release checks.

Source tests and old milestone PASS notes cannot certify these gates. DOCS-002 makes no new repository-wide CI, deployed application or production-readiness claim. Its scoped results are in the [handoff](../10-reference/docs-002-implementation-report.md). No future release dates are invented.

Sources: [API](../../apps/api/src/modules/), [Engine](../../apps/engine/src/modules/), [Worker](../../apps/worker/src/main.ts), [shared catalog](../../packages/shared/src/challenge-products/index.ts), [marketing](../../apps/marketing/src/). Related: [changelog](../10-reference/changelog.md), [future AI](future-ai-roadmap.md).
