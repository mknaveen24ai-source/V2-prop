# Current source state and remaining work

Snapshot: fetched `origin/main` at `27ea7d8466d40cf6207bb75cc9687e4ee891eead`, 2026-10-09. This is a source review, not a release/readiness audit.

| Area                                     | Classification          | Evidence / remaining boundary                                                               |
| ---------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------- |
| One-Step v2 catalog                      | IMPLEMENTED             | Shared contract + 0031/0032; inventory/public sale availability not proven                  |
| Purchased rule history                   | IMPLEMENTED             | Separate versions/snapshots and exact joins; production upgrade proof not rerun             |
| Orders/positions/manual close/protection | IMPLEMENTED             | Engine services/persistence and trader routes; live process/feed proof unverified           |
| Live evaluation/funded risk and recovery | IMPLEMENTED             | Durable breach/liquidation/finalization source; complete deployed recovery unverified       |
| Daily rollover                           | PARTIALLY IMPLEMENTED   | Tick-driven paths exist; scheduled P2-006 work is unmerged                                  |
| Challenge review/automatic qualification | IMPLEMENTED             | API policy/lifecycle, settlement/order triggers, Worker and cross-app tests present         |
| Trader history/analytics                 | IMPLEMENTED             | Closed-position/execution SQL, exact DTOs, chart adapter and UI tests                       |
| Universal funded/payout lifecycle        | IMPLEMENTED             | KYC/capacity/eligibility and Admin paid-proof paths; external transfer operation unverified |
| Plisio incoming payments                 | IMPLEMENTED             | Create/callback/reconcile/late-review code; merchant approval/production egress unverified  |
| BTCPay                                   | DEPRECATED / HISTORICAL | Readable old identities only; no selectable runtime provider                                |
| Manual KYC                               | IMPLEMENTED             | Review/private access/encrypted fields; scanning/retention/compliance operation unverified  |
| Competitions/governance                  | IMPLEMENTED             | API/Engine/Worker/UI and P2-005 coverage; deployed scheduling/prize proof unverified        |
| Admin/Support control plane              | IMPLEMENTED             | Actual routes and permissions; Support cannot authorize financial mutations                 |
| Marketing                                | IMPLEMENTED             | Static React/Vite application; domain/Pages identity founder-provided                       |
| Certificates                             | PLANNED                 | Historical proposal; no current generation module established                               |
| Coupon/affiliate policy                  | PARTIALLY IMPLEMENTED   | Applicability/attribution/tier code exists; complete affiliate payout portal unverified     |
| General notifications                    | PARTIALLY IMPLEMENTED   | Auth email Worker exists; old full multichannel product promises unverified                 |
| Claude coaching/support/analysis         | PLANNED                 | Public roadmap copy only; no executable integration/provider dependency found               |
| Backend production deployment            | UNKNOWN                 | Source definitions do not prove live API/Engine/Worker/PostgreSQL/Redis                     |
| Backup/failover/performance SLO          | UNKNOWN                 | No exercised production restore/failover/load evidence in this task                         |

## Unmerged user work

The original `task/p2-006-daily-dd-rollover` worktree at `e75ff64a63488a6c5dcda77e27db44c66f3f65df` contains modified Engine lifecycle service/test/runtime integration test, modified Worker main, and an untracked daily-risk rollover Worker. DOCS-001 preserved it without adopting or completing it.

Another existing Days46–47 worktree has unfinished frontend/contracts/documentation work. It also remains outside this documentation branch. The [implementation report](../10-reference/docs-001-implementation-report.md) records preservation evidence.

## Release proof still required

Close risk-appropriate gates for margin affordability, funded breach/inactivity liquidation, cost/net-P&L invariance, scheduled UTC boundary recovery, fresh fail-closed calendar data, historical rule semantics, legal checkout consent, payout transfer/reconciliation, provider continuity, backup restore and repository/release checks.

Source tests and old milestone PASS notes cannot certify these gates. DOCS-001 makes no new repository-wide pass or production-readiness claim. No future release dates are invented.

Sources: [API](../../apps/api/src/modules/), [Engine](../../apps/engine/src/modules/), [Worker](../../apps/worker/src/main.ts), [shared catalog](../../packages/shared/src/challenge-products/index.ts), [marketing](../../apps/marketing/src/). Related: [changelog](../10-reference/changelog.md), [future AI](future-ai-roadmap.md).
