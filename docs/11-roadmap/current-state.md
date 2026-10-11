# Current source state and remaining work

P0-RISK-002 snapshot, 2026-10-11: local and remote main passed clean preflight at `199788752086eb06a7ed8b15502165e95707c06d`. The current task leaves Engine safety-guard code, tests and documentation unstaged/uncommitted on main for CTO review. Deterministic historical daily recovery is **BLOCKED** by incomplete balance evidence; the safe guard's local tests do not establish recovery or production readiness. See the [implementation report](../10-reference/p0-risk-002-implementation-report.md). Earlier DOCS-002/consolidation evidence below remains dated history.

| Area                                     | Classification             | Evidence / remaining boundary                                                                                                       |
| ---------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| One-Step v2 catalog                      | IMPLEMENTED                | Shared contract + 0031/0032; inventory/public sale availability not proven                                                          |
| Purchased rule history                   | IMPLEMENTED                | Separate versions/snapshots and exact joins; production upgrade proof not rerun                                                     |
| Orders/positions/manual close/protection | IMPLEMENTED                | Engine services/persistence and trader routes; live process/feed proof unverified                                                   |
| Live evaluation/funded risk and recovery | IMPLEMENTED                | Durable breach/liquidation/finalization source; complete deployed recovery unverified                                               |
| Daily rollover                           | PARTIAL SAFE FIX / BLOCKED | UTC stale-state startup/admission guard tested; authoritative historical reconstruction unavailable; P2-006 Worker remains archived |
| Challenge review/automatic qualification | IMPLEMENTED                | API policy/lifecycle, settlement/order triggers, Worker and cross-app tests present                                                 |
| Trader history/analytics                 | IMPLEMENTED                | Closed-position/execution SQL, exact DTOs, chart adapter and UI tests                                                               |
| Universal funded/payout lifecycle        | IMPLEMENTED                | KYC/capacity/eligibility and Admin paid-proof paths; external transfer operation unverified                                         |
| Plisio incoming payments                 | IMPLEMENTED                | Create/callback/reconcile/late-review code; merchant approval/production egress unverified                                          |
| BTCPay                                   | DEPRECATED / HISTORICAL    | Readable old identities only; no selectable runtime provider                                                                        |
| Manual KYC                               | IMPLEMENTED                | Review/private access/encrypted fields; scanning/retention/compliance operation unverified                                          |
| Competitions/governance                  | IMPLEMENTED                | API/Engine/Worker/UI and P2-005 coverage; deployed scheduling/prize proof unverified                                                |
| Admin/Support control plane              | IMPLEMENTED                | Actual routes and permissions; Support cannot authorize financial mutations                                                         |
| Marketing                                | IMPLEMENTED                | Static React/Vite application; hosting removal/domain retention founder-reported; DNS/Pages unverified                              |
| Certificates                             | PLANNED                    | Historical proposal; no current generation module established                                                                       |
| Coupon/affiliate policy                  | PARTIALLY IMPLEMENTED      | Applicability/attribution/tier code exists; complete affiliate payout portal unverified                                             |
| General notifications                    | PARTIALLY IMPLEMENTED      | Auth email Worker exists; old full multichannel product promises unverified                                                         |
| Claude coaching/support/analysis         | PLANNED                    | Public roadmap copy only; no executable integration/provider dependency found                                                       |
| Backend production deployment            | UNKNOWN                    | Source definitions do not prove live API/Engine/Worker/PostgreSQL/Redis                                                             |
| Backup/failover/performance SLO          | UNKNOWN                    | No exercised production restore/failover/load evidence in this task                                                                 |

## Consolidated local development

GIT-UNIFY-001 includes the accepted 18-file WEB-002-008 marketing hardening commit, the DOCS-001 structured guide and compatible agent skills, Days46–47 metric evidence navigation alongside the newer AnalyticsDashboard, and Engine daily-rollover event rehydration/tests. Current trade-history, close/protection and chart precision remain intact. DOCS-002 migrates obsolete prose through the [54-row matrix](../10-reference/documentation-inventory.md); [historical recovery guidance](../10-reference/legacy-specifications.md) and [retained compatibility contracts](../10-reference/retained-contracts/README.md) preserve historical knowledge.

Earlier consolidation reports recorded preservation of their source worktrees. DOCS-002 checks the current original main worktree and does not reuse that historical worktree count. The [unfinished P2-006 Worker](../10-reference/blocked-development/p2-006/README.md) is preserved as non-executable source evidence; activation remains blocked by boundary/recovery and concurrency proof obligations. No Worker startup or financial policy is changed.

**Historical consolidation report, not a DOCS-002 rerun:** local repository audit, formatting, lint, typecheck, build and schema gates were reported passing. The full root test rerun passed 1,945 tests after the first run reported two unchanged frontend failures; both affected suites passed separately against the baseline and consolidated tree. Database/API/Engine/Worker integration passed 687 tests, and the qualification HTTP suite passed 22. These counts do not certify the blocked Worker or production.

## Release proof still required

P0-RISK-002 confirms the old challenge/funded midnight snapshots could use later balances. Startup, silent accounts and missed dates now fail closed globally instead of fabricating records. The existing midnight timer cannot make up the missing evidence. Funded conflicting replays are rejected and the static floor remains fixed; challenge EOD trailing policy and 35% consistency/payout rules are unchanged. Full Engine tests pass locally (454 unit, 172 PostgreSQL); 76 evaluation/payout policy tests also pass. A complete transactional balance-mutation evidence mechanism, trustworthy UTC effective ordering/coverage, chronological recovery and independent review are still required. Existing current-day rows and older gaps are not retroactively certified by the freshness guard.

Close risk-appropriate gates for margin affordability, funded breach/inactivity liquidation, cost/net-P&L invariance, scheduled UTC boundary recovery, fresh fail-closed calendar data, historical rule semantics, legal checkout consent, payout transfer/reconciliation, provider continuity, backup restore and repository/release checks.

Source tests and old milestone PASS notes cannot certify these gates. DOCS-002 makes no new repository-wide CI, deployed application or production-readiness claim. Its scoped results are in the [handoff](../10-reference/docs-002-implementation-report.md). No future release dates are invented.

Sources: [API](../../apps/api/src/modules/), [Engine](../../apps/engine/src/modules/), [Worker](../../apps/worker/src/main.ts), [shared catalog](../../packages/shared/src/challenge-products/index.ts), [marketing](../../apps/marketing/src/). Related: [changelog](../10-reference/changelog.md), [future AI](future-ai-roadmap.md).

## P0-RISK-002C1-L1 — implemented locally, 2026-10-11

At base `c4f89a554533c1118165c37bbc470fd429079156`, local and remote main passed preflight with the six original C1 files preserved and an empty index. L1 corrects the confirmed settlement/payout deadlock and the related inactivity, scaling/activation and funded-finalization lock interactions using explicit trading → funded → instance authority. The original reproducer remains as historical evidence. Local validation passed 63 payout/funded PostgreSQL tests, 38 affected Engine PostgreSQL tests, 91 funded/payout policy/use-case tests, 9 Worker unit tests, 454 Engine unit tests on the bounded rerun and 5 import-boundary tests. API/Engine/Worker typechecks, builds and lint passed. The first default-worker Engine run failed one realtime assertion; both runs are recorded in the [combined report](../10-reference/p0-risk-002c1-implementation-report.md).

All eleven changed files remain unstaged/uncommitted for independent Antigravity review and CTO acceptance. The original balance-evidence milestone remains blocked: the requested 002B-R1 report is still unavailable, migration 0035, immutable journal/new-account anchors and complete rollover recovery remain unimplemented. Local tests do not establish universal deadlock freedom, CI, deployment or production readiness.
