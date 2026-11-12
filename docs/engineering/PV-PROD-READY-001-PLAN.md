# PV-PROD-READY-001 — Production-readiness plan

Written 2026-11-11 against `main` `4d0e5de` (level with `origin/main`). This is the single plan and status board for finishing Prop Venturas: close the open audit findings, add trader certificates, prove database recovery, pass an independent re-audit, and prepare (not execute) deployment.

Any model may pick this file up at any time. Read sections 1 to 4 once, then go to the status board in section 6 and take the first row that is not `done`.

There is one plan, one status board (section 6) and one start prompt (section 9), all in this file. `PV-PROD-READY-001-PERF-ARCH-EVIDENCE.md` is supporting evidence for the `PERF-`, `SYS-` and `ARCH-` rows only: it has no status and no prompt, and it is read one section at a time when such a row is taken.

This plan grants no authority to deploy, change infrastructure, or change a founder-approved business rule. `AGENTS.md`, `.agents/rules/prop-venturas-standards.md` and `DECISIONS.md` stay authoritative.

## 1. Facts verified on 2026-11-11

- PV-ROLLING-MODEL-002 (the 12 rolling-model phases) is merged: PR #90, `4d0e5de`. Its progress file on main still shows phases 6 to 12 as pending; that text is stale, the code is merged.
- The payment provider is NOWPayments. Plisio and BTCPay remain only as read-only labels for historical rows. About 20 docs still describe Plisio as active, including `docs/00-START-HERE.md`.
- `FIX_PROGRESS.md` lists 40 open audit rows. It was paused on 2026-10-26, before the rolling-model merge, so each row was re-checked by reading source (no tests run). Section 5 holds the verdicts.
- The UI redesign commit `7ab5608` is on `feature/pv-rolling-model-002` only, not on main.
- Trader certificates do not exist in source. `apps/api/dist/modules/certificates` and `packages/database/dist/schema/certificates.d.ts` are stale build output from the first scaffold. Only competition certificates exist, as a database row with an id and a hash: no PDF, no download, no email.
- Email goes through Resend and is used for auth emails only (`packages/shared/src/auth-email`). There is no email for passing, funding or payouts.
- No PDF library is installed.
- Trader notifications do not exist: no table, no API, no bell. The only trader socket is the Engine realtime channel (`TraderRealtimeBroadcaster`), which carries quotes, account status and risk messages. Admins have no way to message traders except support tickets.
- The latest migration is `0068`. The next free number is `0069`.
- The Graphify graph was refreshed and recorded CURRENT at `4d0e5de`.
- A read-only system-design, performance and structure audit was done on 2026-11-11 at `d7b5627`. It ran no load test; its numbers are from the October runs. Its work is on the board as the `PERF-`, `SYS-` and `ARCH-` rows (Phase 5 and Phase 8). Stop-loss and take-profit triggers run in the Engine on every accepted tick (`position-protection-service.ts:190`), not in the browser.

## 2. Models, effort and cost

The founder is on the 20-dollar plan. Opus 5.5 coordinates (founder decision, 2026-11-11) and delegates the work: Sonnet 5.5 subagents implement, Opus subagents are spent only where a mistake costs money or data. Fable 5.2 is used once, for the final re-audit.

| Role | Agent name | Model | Effort | Used for |
|---|---|---|---|---|
| Coordinator | main session | Opus 5.5 | high | Picks the work package, writes the brief, edits shared files, integrates, updates this board. Delegates implementation; does not write package code itself |
| Standard implementer | `pv-implementer` | Sonnet 5.5 | medium | Tier B work packages, one fresh agent per package |
| Critical implementer | `pv-critical` | Opus 5.5 | high | Tier A work packages only |
| Reviewer | `pv-reviewer` | Sonnet 5.5 (Tier B), Opus 5.5 (Tier A) | high | Fresh agent, read-only, never reviews its own work |
| Mechanic | `pv-mechanic` | Haiku 5.5 | low | Tier C: test-count pins, formatting, doc sync, tracker rows, graph refresh |
| Final auditor | fresh session | Fable 5.2 | medium | Phase 6 only |

Tiers:

- **Tier A (critical):** engine risk and liquidation, ledger and payouts, payment settlement, migrations, backup and restore, authentication and authorization.
- **Tier B (standard):** API features, tests, frontend, performance, CI, observability.
- **Tier C (mechanical):** no judgement needed.

Cost rules:

1. Up to 3 to 4 subagents may run at once when their files do not overlap (founder instruction 2026-11-12; the first limit was 2). At most one agent edits any area, every brief names the files it may touch, and only one agent at a time runs tests. A Tier A implementer is the only agent editing product code while it works; read-only analyses and reviews may run beside it. Nobody runs tests or edits product code while the security suite, the full integration suite or the full local CI is running.
2. No fixed number of work packages per session (founder instruction 2026-11-12: work through the whole board; the first limit was 3). Keep going while the session has room, record each package on the board as it closes, and write the handoff (section 4, step 9) before the session runs out. Do not start a package that cannot finish in the session.
3. A Tier C task under about 10 lines is done by the coordinator directly; spawning an agent costs more than the edit.
4. Graphify first, with the smallest budget that answers the question (1,200 to 4,000). Open only the files the graph points to.
5. Targeted tests per package. The full local CI runs once per phase. GitHub CI runs once per phase (about 40 billed minutes each run). Never use `gh run rerun --failed`.
6. Do not re-read this whole file or `FIX_PROGRESS.md` in a session. Read the board and the one package you take.
7. The coordinator keeps its own Opus use small: short briefs, no file dumps, delegate reading and editing to subagents. If the Opus limit is reached, stop the session after writing the handoff; a Sonnet 5.5 session may continue as coordinator for Tier B and C packages only. Never downgrade a Tier A package to Sonnet.

## 3. Rules that prevent loops and breakage

1. One work package, one brief, one commit. The brief names the files the agent may edit. Editing outside that list is a failed package.
2. Before any edit, list what calls or depends on the code (Graphify `explain` or `path`, then source) and name the tests that prove those callers still work.
3. Reproduce first with a failing test, then fix, then run the targeted tests.
4. At most two fix-and-review rounds per package. After the second, stop, mark the row `escalated`, and write the question and a recommended answer for the founder in the row.
5. Only the coordinator edits shared wiring (`apps/api/src/app.module.ts`, module files shared by two packages, `scripts/ci/tests.mjs` count pins) and assigns migration numbers.
6. Migrations are forward-only and additive. Never edit an applied migration. Every migration is tested on a fresh database and on a populated copy before its package closes. One founder-approved exception (D-80): the row DB-BASELINE in Phase 7 collapses the whole chain into one baseline migration, once, before the first deployment. Until that row is taken, and again after it, this rule holds without exception; new migrations keep their planned numbers (`0069`, `0070`) until then.
7. Money is `Decimal` in code and `NUMERIC` in PostgreSQL. No floating-point arithmetic on money, ever.
8. If a fix would change a founder-approved rule in `DECISIONS.md`, stop and escalate. Do not work around it.
9. Nothing is `done` without evidence: the command that was run and its result, written into the row.
10. A package that turns out to be already fixed is closed with a confirming test, not re-implemented.
11. `PERF-`, `SYS-` and `ARCH-` rows: the brief takes the files allowed and the proof from that row's entry in section 6 of the evidence file. No optimization is `done` without a before and an after number measured the same way. Balances, equity, drawdown, risk state, payout eligibility, payment status and sessions are never served from a cache. A row with a condition ("only if") whose condition is not met is closed as `done — not needed` with the number that shows it. `ARCH-` rows change structure only: the same tests pass before and after, and only for a module the founder has named.

## 4. Step-by-step process for every work package

1. **Take** the first row in section 6 that is not `done`, `blocked` or `escalated` and whose dependencies are `done`. Set it to `doing` with the date.
2. **Check the graph:** run the provenance check in `AGENTS.md`. If stale, refresh and record.
3. **Discover:** one or two focused Graphify queries, then open the named files and tests.
4. **Brief:** write 10 to 20 lines: goal, files allowed, callers to protect, acceptance tests, what must not change. Tier A briefs also state the failure mode being removed.
5. **Implement:** spawn the agent for the package's tier with the brief (or do it directly for small Tier C work). Test first.
6. **Verify:** the coordinator runs the targeted tests itself and reads the diff. Typecheck and lint for the touched packages.
7. **Review:** spawn a fresh `pv-reviewer` on the diff. Tier A uses Opus. Fix accepted points once; a second failed review escalates (rule 4).
8. **Commit:** one commit on `feature/pv-prod-ready-001`, conventional message with the package id, for example `fix(engine): reconcile only affected accounts [R-07]`.
9. **Record:** set the row to `done` with the commit hash and the evidence line. Update the matching row in `FIX_PROGRESS.md` if it is an audit finding. Refresh Graphify, record provenance, confirm CURRENT. If the session ends mid-package, write `doing — handoff:` with what is finished and the exact next command.

At the end of a phase: run the full local CI (`node scripts/ci/tests.mjs run <group> <dir>` per group in two waves, then `aggregate <dir>`), push the branch, open one PR to `main`, wait for green CI, merge with a merge commit, keep the branch.

### Skills to load, by kind of work

No new skills need installing; the installed set covers every package. Load only the one or two that match the package.

| Work | Skills |
|---|---|
| Any discovery | `graphify` (project skill) |
| Engine and risk | `/prop-venturas-trading-engine`, `/prop-venturas-risk-management`, `systematic-debugging` |
| Migrations and schema | `/prop-venturas-database`, `database-migrations`, `postgres-patterns` |
| Payments and payouts | `/prop-venturas-payment-integration`, `/prop-venturas-security` |
| API work | `/prop-venturas-api-development`, `api-design` |
| Frontend, certificates page, notification bell and admin compose page | `/prop-venturas-frontend`, `/prop-venturas-design-system`, `accessibility` |
| Tests | `/prop-venturas-testing`, `test-driven-development`, `e2e-testing` |
| Security review | `security-review`, `threat-model` |
| Backup, restore, deploy preparation | `/prop-venturas-deployment`, `deployment-patterns`, `operations:runbook` |
| Performance rows (`PERF-`, `SYS-`) | `postgres-patterns`, `react-performance` |
| Structure rows (`ARCH-`) | `/prop-venturas-api-development`, `codebase-design` |
| Before marking anything done | `verification-before-completion` |
| Docs | `/prop-venturas-documentation` |

The `prop-venturas-*` skills are user-invoked only; the coordinator reads their `SKILL.md` under `.agents/skills/` when a slash command is not available.

## 5. Audit findings: verdicts at `4d0e5de`

Read from source on 2026-11-11. "Fixed in code" still needs a confirming test before the row closes.

| Verdict | Findings | Evidence |
|---|---|---|
| Fixed in code, tracker not updated | O-03, P-05, P-04, P-03 | `api-error.filter.ts` calls `reportError`; `NOWPAYMENTS_CREATE_ENABLED` is the checkout switch; NOWPayments evidence is re-fetched by the reconciler; the weekly-billing shortcut is gone from `payment-settlement.ts` |
| In main as `wip` commits, never verified | R-08 (`f8b0328`), FI-01 (`3573fe5`), FI-02 (`28cb4b2`), FI-03 (`db7f3eb`) | Code present; R-08 still needs the live security suite |
| Partly done | S-05, S-06, FE-02 | Caddy `deny_internal` blocks internal paths on public hosts, but the routes share the public listener; routes are lazy-loaded, bundle size not re-measured |
| Open, confirmed | R-07, R-06, S-13, S-15, A-01, P-06, D-02, R-09, O-04, T-02, FI-04, DV-11, DV-08 | See section 6 rows |
| Not yet checked (needs a running stack or deeper reading) | PF-01, PF-03, PF-04, PF-05, PF-06, PF-07, P-07, P-08, P-09, P-10, F-04, S-16, DB-02, A-03, FE-03, DV-03 | Checked inside their own package |
| Blocked on counsel | L-01 | `LEGAL_REVIEW.md` |

Three confirmed defects worth knowing before starting:

- **R-07:** `apps/engine/src/main.ts:548-552` re-runs the full daily reconciliation every 5 seconds while any account has an issue. One bad account keeps trading unavailable for all.
- **R-06:** the Plisio bug moved to the new provider. `nowpayments-ipn.controller.ts:65` calls `assertRateLimit` on `this.clients.redis` without `clients.connect()`. On a fresh API process the first webhook can fail.
- **Brand leftover:** `apps/worker/src/competition-worker.ts:1053` still issues ids with the old `PZ-CERT-` prefix.

## 6. Status board

Status values: `todo`, `doing`, `done`, `blocked`, `escalated`. Dependencies are in the Needs column.

### Phase 0 — Re-baseline (no product behavior change)

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| P0-1 | C | Create branch `feature/pv-prod-ready-001` from main. Write the section 5 verdicts into `FIX_PROGRESS.md` rows and replace its "Next step" with a pointer here | — | done 2026-11-11 — `e44c0a4`. Evidence: `git diff --numstat FIX_PROGRESS.md` → 41 added, 41 removed (the 41 section 5 findings, each found once); `pnpm exec prettier --check FIX_PROGRESS.md` → "All matched files use Prettier code style!"; fresh reviewer: ACCEPT, no findings above Low. Note: DV-03 (no staging) has no board row; it waits on the founder input "Staging host" |
| P0-2 | B | Add one confirming test each for O-03, P-05, P-04, P-03 and close them. Mark P-03 and S-16 obsolete only if the legacy route is proven unreachable | P0-1 | done 2026-11-11 — `531cddb`. Closed with a confirming test that fails when the fix is removed: P-05, P-04, P-03. **O-03 not closed**: the test proves the error-tracking report, but with no Sentry DSN nothing is logged locally (`error-reporter.ts:55`), so it moves to the new O-03 row in Phase 2. P-03 is fixed, not obsolete. S-16 is not obsolete: the legacy route is refused for WEEKLY checkouts but not proven unreachable for a legacy non-WEEKLY row. Evidence: 4 test files, 36/36 passed (throwaway PostgreSQL 17 container); mutation runs failed as expected (O-03 "called once, but got 0 times"; P-05 "promise resolved instead of rejecting"; P-04 1 failed; P-03 2 failed "decision: 'REVIEW'"); api typecheck, lint and Prettier pass; fresh reviewer: ACCEPT WITH FIXES, fixes applied (one unproven tag removed) |
| P0-3 | B | Verify the four `wip` findings (R-08, FI-01, FI-02, FI-03): run their tests, run `security-tests/stack.mjs` for R-08, close or reopen each | P0-1 | done 2026-11-11 — verification only, no code change; results are in the tracker commit that carries this row. **Closed:** R-08, FI-02, FI-03 (each has a test that fails when the fix is removed). **Not closed: FI-01** — its wip commit implemented `max(balance, equity)`, which D-74 replaced with end-of-day equity (D1, D2); the code already follows D1/D2, so the finding moves to the new FI-01 row in Phase 1. Evidence: Engine 12 files 364/364, API 10 files 436/436, shared 40/40, database `daily-reference-eod-equity` 8/8, `node --test perf/lib/histogram.test.mjs` 11/11 (throwaway PostgreSQL 17 and Redis 7 containers); `node security-tests/run.mjs tests/websocket.test.mjs` → 13/13. Whole security suite: 20 failed, 174 passed, all at the purchase fixture, none in realtime → new row P0-6. Fresh reviewer: ACCEPT WITH FIXES (wording of the record only), applied |
| P0-4 | C | Docs: replace "Plisio active" with NOWPayments in `docs/00-START-HERE.md` and the other docs; keep Plisio only as history. Fix the stale "Current state" and phase register in `PV-ROLLING-MODEL-002-PROGRESS.md`. Also mark the old daily-reference text in `FIX_PROGRESS.md` (the BR-D01 row and "Decisions in force") as superseded by D-74 | P0-1 | done 2026-11-11 — `91b3576`. 15 docs changed, text only. Live docs no longer say the NOWPayments step is in progress (`00-START-HERE`, `README`, `LEGAL_REVIEW`, 11 pages under `docs/01` to `docs/07`); the rolling-model progress file has a PROGRAM COMPLETE note and a register showing phases 5 to 12 and NP merged in PR #90 (history kept); `FIX_PROGRESS.md` marks the BR-D01 row and the "Decisions in force" line as superseded by D-74 (D-63 stays open). Evidence: `pnpm exec prettier --check` on the changed files → "All matched files use Prettier code style!"; `grep -rIn -i 'step NP in progress' --include='*.md' .` → no match; the 9 phase hashes are ancestors of `4d0e5de`; fresh reviewer: ACCEPT WITH FIXES (one Low: a stale "[RV] pending" note in `nowpayments-integration.md`), applied. Left as recorded history: `RUNBOOK.md:386` ("Plisio answers 302", a past rehearsal result) and the old status stamps "HEAD `7a9456b` plus uncommitted work" in `order-fulfillment.md:3` and `payout-processing.md:3` |
| P0-5 | B | Bring the UI redesign `7ab5608` onto the branch (cherry-pick), run web, marketing, admin and support builds and tests | P0-1 | done 2026-11-11 — `7106dc3`, `46b6ac6` (cherry-picks, `-x`) and `2f68eac` (CI pins). `7ab5608` is built on `e967c0d` (official design system, founder decision D-79; 10 shared files), so both were picked in order; `17a8090` (a progress note) was skipped. No conflicts; picked content is byte-identical to the originals. Evidence: `pnpm install --frozen-lockfile` → up to date; typecheck, lint and build pass for ui, web, marketing, admin, support; tests ui 16/16, web 656/656, marketing 107/107, admin 286/286, support 54/54 (run by the implementer and again by the coordinator); pins web 634→656, marketing 102→107, new `ui` suite (16) in the `supporting` group, unit total 4821→4864; `node --test scripts/ci/*.test.mjs` → 23/23; `node scripts/ci/tests.mjs run supporting <dir>` → exit 0, 12 reports. Fresh reviewer: ACCEPT WITH FIXES, no High or Medium; no backend, auth, payment or trading file changed; money formatter is exact (BigInt, decimal strings); fonts are local. **Not fixed here, left for the founder (two Low, they change the look of the founder's design):** three animations use `filter`, `clip-path` and `background-position` instead of transform and opacity only (`pv-blur-in`, `pv-panel-wipe`, `landing-shimmer`; all are off under reduced motion); no test pins the orange contrast pairs (calculated 4.67 to 5.86, all above 4.5) → fold into FE-03. Landing and favicon use `#ff4d1a`, which D-79 does not name. **Not done:** no browser or screenshot check of the rendered pages in this package |
| P0-6 | B | Found in P0-3: the live security suite fails 20 tests in 6 files (`idor`, `kyc-uploads`, `mass-assignment-commerce`, `races`, `rate-limits`, `webhooks`) because the purchase fixture gets no data back from `POST /api/v1/billing/subscriptions` (`security-tests/lib/fixtures.mjs:46-55`). Find out whether the fixture is stale against the rolling model or the purchase route fails on the stack; fix the suite, or escalate if it is a product defect. The Phase 4 gate needs this suite green | P0-3 | done 2026-11-12 — `ebf29be` (stage 1: P0-7 `273c15b`, loud fixture `81ad394`; pool freeze found on the way: P0-9 `bd829ab`). Test harness only, no product code. The fake provider answers with an invoice link the client accepts and the stack no longer shifts the risk clock (a real payment on a production clock binds and fulfils, so no product defect). First whole run on the reviewed harness: 304 passed, 6 failed, no hang. Both causes were in the tests: (1) `rate-limits` sent a purchase body without the required `weeks`, so the schema check answered 400 before the shared checkout limiter counted it (`rolling-billing.controller.ts:219`, `:224`); the body is now schema-valid and no expectation changed. (2) Five `websocket` tests failed only after `fundedTrader()` had run: the fixture relabelled an evaluation account as FUNDED without the funded static drawdown state, the Engine quarantined it (`FUNDED_STATIC_STATE_INVALID`, `engine-reconciliation.ts:108-121`), went to `RECONCILIATION_FAILED` and refused socket AUTH for every trader (seen live: `/ready` 503, `quarantinedAccounts: 1`); the fixture now writes the state the real activation writes (STATIC, reference = starting balance, 2 percent, floor = starting balance × 0.98, NUMERIC in SQL), before the purpose change, and throws unless exactly one row changed. The Engine-wide effect of one quarantined account is R-07 and was not touched. Evidence: `node security-tests/run.mjs` → 9 files, 310 passed, 2 expected-fail, 0 failed, five times (implementer twice, coordinator three times, the last after the final edit); `websocket` alone 13/13; after a funded fixture `/ready` is READY with `quarantinedAccounts: 0` and no BLOCKED day authority; Prettier passes on `security-tests` and `perf/README.md`. Fresh Opus reviewer on the changes made after the handoff: ACCEPT, no Critical, High or Medium; both causes confirmed in product code, no assertion weakened; its two Low points (statement order, row-count check) applied. **Open, not fixed here:** ESLint cannot lint `security-tests/*.mjs` (a typed-lint rule runs without type information; a lint-config gap that existed before this row). Reviewer notes: a schema-invalid checkout body is refused before the limiter counts it (Low, acceptable: no database, provider or write work happens, and the per-IP limit still applies to valid bodies); the funded-floor trigger rounds to 8 decimals (`0040:255`) while the Engine compares exactly (`engine-reconciliation.ts:116-117`), which could disagree only for a starting balance with more than 6 decimals |
| P0-7 | A | Found in P0-6 (Critical): checkout refuses every active product after the rolling catalog flip. In `product-snapshot.ts` validate the price against the approved rolling price for the product's plan and size (`approvedUnitPrice` / `APPROVED_EVALUATION_PRICES`) and accept the plan's own model code, so Two-Step can be bought as approved. First add the failing test: migrate, run the rolling bootstrap, then buy and settle every ACTIVE product (ten). Keep the other callers working: competition free challenge (`competition-free-challenge.service.ts:167`), bundle checkout (`drizzle-commerce-persistence.ts:1060`); check what a competition that points at a retired product gets. Update the unit test that pins 9 to 99 (`commerce-domain.test.ts:44-48`). Then run the whole security suite and close P0-6. No price, rule or decision changes | — | done 2026-11-11 — `273c15b`. The product snapshot now checks the approved rolling price of the plan and size (`approvedUnitPrice`) and the plan's own model code; `TWO_STEP` joins the commerce plan list. The amount charged is unchanged (always the published price version; proven by the reviewer at `rolling-billing-service.ts:366`, `:620-637`). Checked in three states: right after bootstrap; after an Admin publishes price version 2 (catalog untouched, version 2 charged); bootstrap run again (no-op once LIVE). Evidence (throwaway PostgreSQL 17 and Redis 7): new `rolling-checkout-after-bootstrap.integration.test.ts` 5/5 — all ten ACTIVE products bought and settled at the exact published price, retired product refused, 7 corrupt rows refused; mutation: with the old `product-snapshot.ts` tests A, C, D fail with the 409; API unit 95 files 1368/1368; API integration 77 files 1120 passed, 2 failed (both `weekly-tier-analytics`, → P0-8) — before the test move 133 failed; coordinator re-run of 7 key files 161 passed, the same 2 failed; typecheck, lint, Prettier pass; `node --test scripts/ci/*.test.mjs` 23/23. Ten integration files moved onto the deployed catalog through the real `flipRollingCatalog` (they bought pre-flip rows, a state production cannot be in); expected amounts that came from the 9 to 99 base price now use the spec 9.1 price (`drizzle-commerce-persistence` 9→14.99 and 27→44.97, `competition` 9→14.99, `api-read-surfaces` 9→14.99 and the 25% coupon 2.25/6.75→3.7475/11.2425); no assertion removed. Pins: api 1353→1368, api-integration 1122→1127. Fresh Opus reviewer: ACCEPT WITH FIXES — pins, stale comment in `rolling-prices.ts`, an unknown-plan test and a size-list equality test, all applied. Reviewer notes carried forward: legacy order creation → see S-16; a competition reward pointing at a RETIRED product cannot be fulfilled and reward setup only checks the id format (no rule changed here; founder to decide whether Two-Step may be a competition reward) |
| P0-8 | B | Found in P0-7: the Admin weekly tier report (`apps/api/src/modules/admin-insights/admin-insights.service.ts:170`) joins on the hardcoded 9 to 99 fees and the One-Step model only, so on the deployed catalog it lists nothing. Make it list the ACTIVE weekly products of both plans with the current published weekly price; move `weekly-tier-analytics.integration.test.ts` onto the deployed catalog; keep the Admin page working. Read-only report, no money path | P0-7 | done 2026-11-11 — `30bd219`. The report query has no hardcoded prices: a tier is an ACTIVE weekly USD product of an ACTIVE One-Step or Two-Step model with a canonical size; the new field `weeklyPrice` is the published price version as a decimal string (`basePrice` kept); the Admin page gains a Plan column. Purchase and revenue definitions unchanged. Evidence (throwaway PostgreSQL 17 and Redis 7): `vitest run src/modules/admin-insights` → 4 files 20/20 (ten rows on a deployed catalog, a Two-Step purchase counted on its own row, price version 2 shown, RETIRED rows not listed; with the old service all 5 integration tests fail); admin app 30 files 287/287; API and admin typecheck, lint, Prettier pass; `node --test scripts/ci/*.test.mjs` 23/23. Pins: api-integration 1127→1129, admin 286→287. Fresh reviewer: ACCEPT, no required fix (at most one PUBLISHED price row per plan and size by unique index, so no row can double). Notes: purchases of RETIRED 9 to 99 products are not in this "current tiers" report and the page text does not say so. **Not done:** no browser or screenshot check of the Admin page (no browser harness for the Admin app exists yet) |
| P0-9 | A | Found in P0-6 (High, availability of the money path): 20 parallel purchases by one trader (`security-tests/tests/races.test.mjs:42`) freeze the API database pool for everyone. Seen live on 2026-11-12 on the security stack: one `prop-venturas-api` session `idle in transaction` for more than 8 minutes holding the trader's row lock (`rolling-billing-service.ts:281`), last statement the affiliate lookup (`affiliate-attribution-service.ts:173`, called at `rolling-billing-service.ts:389`); the other 9 of the pool's 10 sessions waiting on `SELECT id FROM users WHERE id=$1 FOR UPDATE`; `lock_timeout`, `statement_timeout` and `idle_in_transaction_session_timeout` all 0. Every later request then times out. Find what the purchase transaction waits for outside its own connection, reproduce with a failing test, fix it so a burst from one trader can never exhaust the pool, and check the other purchase and renewal paths for the same shape. No price, rule or decision changes | P0-7 | done 2026-11-12 — `bd829ab`. Cause proven: inside the locked purchase transaction `CreateChallengeOrderUseCase.execute` read the product's rule snapshot through the shared pool (`create-challenge-order.ts:99` → `drizzle-active-challenge-rule-resolver.ts`), so with every connection held by the same buyer's purchases waiting for the row lock, the holder waited in Node for a connection forever. Fix at the source: `ChallengeRuleSnapshotProvider.current` takes the caller's transaction, the resolver queries on it, the use case passes the one it was given; callers without a transaction (bundle, plain checkout, competition free challenge, test rigs) are unchanged. A first version that pre-read the rules in a wrapper inside the billing module was replaced by this before review. Evidence (throwaway PostgreSQL 17 and Redis 7): new `rolling-purchase-pool.integration.test.ts` (12 purchases on a 3-connection pool) red without the fix (`POOL_FROZEN`, sessions 2× waiting on the user lock and 1× idle in transaction, the live signature) and green with it; coordinator re-run of the pool test, the resolver unit tests and `rolling-checkout-after-bootstrap` → 3 files 17/17; implementer: commerce, billing and affiliates unit 21 files 390 passed, integration 25 files 299 passed; API typecheck, ESLint, Prettier pass; `node --test scripts/ci/*.test.mjs` 23/23; `node security-tests/run.mjs tests/races.test.mjs` on a fresh stack → 3/3 (20 parallel purchases 666 ms; the IPN race passes too, its earlier timeout was a knock-on). Pins: api 1368→1370, api-integration 1129→1130, totals 4882 and 2775. Fresh Opus reviewer: ACCEPT, no required fix; it traced every other wait in the purchase, renewal, funded-activation and settlement paths and found no second pool read inside a transaction. Reviewer notes for later: parallel purchases by one trader still hold one connection each while they queue on the row lock (slower, no freeze); a second safety layer (pool `connectionTimeoutMillis`, `idle_in_transaction_session_timeout` or a purchase `lock_timeout`) is recommended as its own package and needs no rule change; `execute(items, tx)` on the bundle path silently ignores a given transaction (old behaviour, no caller today) |
| P0-10 | A | Found in P0-9: the integration test "RACE-3 renewal settlement races the sweep after expiry" (`apps/api/src/modules/billing/rolling-billing-races.integration.test.ts:726-767`) is intermittent on committed code (coordinator: 1 failure in 3 runs before the P0-9 change; implementer: 2 in 3). The failing check is always `h.created_at <= p.created_at` between the expiry hold and the LATE period (`:755-764`). Prove from the code whether the real order is always "hold, then LATE grant" in both interleavings (then make the test prove that order deterministically, without weakening it) or whether the settlement can grant first (then it is a money-path defect: stop and escalate). It is in the suite GitHub CI runs, so it must be settled before the Phase 0 exit | P0-9 | done 2026-11-12 — `3f0c5bb`. Test-only; no product defect. Proven from the code: the hold is always written before the LATE period in both interleavings (the settlement materializes the expiry before the grant, `rolling-fulfillment.ts:225` then `:479`, and `grantSubscriptionCoverage` does it again before its insert, `subscription-authority.ts:238-269`). The old check compared `created_at` values that are not comparable: the period stores the settlement's decision instant (`rolling-fulfillment.ts:188`), read before the hold insert stamps its own clock (migration 0061:660), so the test failed whenever the settlement won the lifecycle lock. The check now proves the order per interleaving: sweep won (EXPIRY_MATERIALIZED) → different transactions and the hold strictly earlier; settlement won → the same transaction and the hold has the lower command id (`cmin`); always the same expiry generation. Every other assertion is unchanged. Evidence (throwaway PostgreSQL 17): implementer 12 runs passed (all sweep-wins) plus 3 forced settlement-wins runs passed; mutation "grant without a hold" fails at the hold count, mutation "hold written after the grant" fails on `hold_first`; mutations reverted (`git diff --stat` on the two product files empty, `packages/database/dist` rebuilt); coordinator: RACE-3 6/6, whole file 21/21, ESLint and Prettier pass. Fresh Opus reviewer: ACCEPT, nothing weakened (the sweep branch is stricter than before), no required fix. Reviewer note outside this change, for the founder's list (Low, existing behaviour): the deadline step reads a later clock (`account-lifecycle-authority.ts:491`) than the grant (`rolling-fulfillment.ts:188`); if `paid_through` falls in the few milliseconds between the two reads, an expiry hold is created while the grant is labelled ADVANCE |
| P0-11 | B | Found at the Phase 0 exit: GitHub CI on PR #96 failed `packages/database/src/phase3-operational.integration.test.ts` "recovers after saturated pool acquisition" with `Connection terminated due to connection timeout` in setup (1 failed, 1015 passed); it passed locally. Make the setup deterministic without weakening the test | P0-10 | done 2026-11-12 — `231c3c8`. Test-only, latent (this branch never touched the file). Cause, confirmed by the reviewer in the pg-pool source: `connectionTimeoutMillis` also limits opening a new connection (`pg-pool/index.js:237-266`), so at 50 ms a slow runner failed while opening the two held setup connections. Now 1000 ms through a named constant (also in the measurement log) and a 15 s per-test limit; every assertion unchanged, including exactly one recorded acquisition failure; nothing asserts the wait. Evidence: implementer 10/10 runs and 3/3 under 16 busy-loop processes; coordinator 3/3 on a fresh PostgreSQL 17 container; Prettier and ESLint pass. The old version could not be made to fail locally (the CI runner is slower). Fresh reviewer: ACCEPT |

Exit gate: `FIX_PROGRESS.md` matches the code; full local CI green.

Handoff 2026-11-11: P0-1 to P0-3 done; next is P0-4. Database-backed tests in this session ran against throwaway containers, not the compose database (a run against the compose PostgreSQL server was refused by the permission system): `docker run -d --rm --name pv-p0-itest-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_USER=pvtest -e POSTGRES_PASSWORD=pvtest_local -e POSTGRES_DB=pvtask_test -p 127.0.0.1:55481:5432 postgres:17-alpine` and `docker run -d --rm --name pv-p0-itest-redis -p 127.0.0.1:56381:6379 redis:7-alpine`, then `APP_ENV=test NODE_ENV=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=test DATABASE_URL=postgresql://pvtest:pvtest_local@127.0.0.1:55481/pvtask_test REDIS_URL=redis://127.0.0.1:56381` in front of the vitest command. Both containers were removed at the end of the session.

Handoff 2026-11-11 (second session): P0-4 and P0-5 done; P0-6 escalated (product defect in checkout, see its row); next is **P0-7** (Tier A: `pv-critical` alone, Opus reviewer). P0-7 needs database-backed tests: use the two throwaway containers and the environment line above, never the compose database. The security suite builds its own throwaway stack (`node security-tests/run.mjs`, containers `pf-sec-pg` and `pf-sec-redis`); no container was left running. The coordinator of this session ran on Fable 5.2, not Opus 5.5 (the session was started that way); subagents used the models in section 2. Open small items for the founder are listed in the P0-5 row (three animations, contrast test, `#ff4d1a`).

Handoff 2026-11-11 (same session, continued at the founder's request past three packages): **P0-7 and P0-8 done; P0-6 is `doing` with uncommitted test-only work — read its row first and finish it before anything else.** Founder answers given in this session: fix checkout for both plans (done, P0-7); change the three animations (row FE-04, Phase 5); after P0-6 closes, the Phase 0 exit runs without asking again (full local CI in two waves, one push, one PR to `main`, merge on green, branch kept). Before that full CI: `apps/api/package.json` gained one file in `test:integration`, and pins changed in `scripts/ci/tests.mjs` (web 656, marketing 107, admin 287, ui 16 new, api 1368, api-integration 1129; totals 4880 units, 2774 integration) — the full API integration suite has not been run since P0-8, so run it once (`pnpm --filter @propfirm/api run test:integration` with the throwaway containers and environment line above; expected 78 files, 1129 passed). Two more places were found where code still carried the retired 9 to 99 prices (checkout snapshot, Admin tier report); a search for other users of `PROP_VENTURAS_PRICES` and hardcoded `(10000,9)`-style fee lists is worth one Graphify query during the Phase 0 exit. No container or stack process was left running. The coordinator again ran on Fable 5.2.

Handoff 2026-11-12: **P0-9 and P0-10 done (both found and closed today); P0-6 is still `doing` with reviewed but uncommitted test-harness work — read its row first.** What happened: the first whole run of the security suite froze the API database pool in the `races` file. That was a product defect (P0-9, `bd829ab`), not a test problem. An older intermittent integration test was found while fixing it and made deterministic (P0-10, `3f0c5bb`, test-only). The Phase 0 exit has NOT run. Still to do, in order: finish P0-6 (steps in its row: rebuild, whole security suite on a quiet machine, classify, commit); then the full API integration suite once (`pnpm --filter @propfirm/api run test:integration` with the throwaway containers and the environment line in the first handoff note; expected 79 files, 1130 passed); then the full local CI in two waves and `aggregate`; then one push, one PR to `main`, merge on green with a merge commit, branch kept. Pins now: api 1370, api-integration 1130, totals 4882 units and 2775 integration. Banked for the next session, nothing edited: the R-07 design (in its row, Phase 1) and the PF-05 design (in its row). R-07 is the next package after the Phase 0 exit; implement it from the row with a fresh Opus `pv-critical`. Founder instruction given in this session: up to 3 to 4 subagents may run at once when their files do not overlap (the plan's limit was 2); used here only for read-only analysis and reviews next to one implementer. Rule kept: nobody runs tests or edits product code while the security suite, the full integration suite or the full local CI runs. The search asked for in the previous note is done: no live code uses the retired 9 to 99 table (`PROP_VENTURAS_PRICES` is referenced only by its own definition and `propVenturasPrice`, which has no caller outside tests). New items for the founder's list (none blocks the next step): a second safety layer for the database pool (connect timeout and an idle-in-transaction or lock timeout, see P0-9); the milliseconds window in the P0-10 row. No container or stack process was left running. The coordinator ran on Fable 5.2 again (the session was started that way); subagents used the models in section 2.

Handoff 2026-11-12 (third session, newest — read this first): **Phase 0 is merged to `main`: PR #96, merge commit `77f3f9d`, branch kept; local `main` fast-forwarded to it.** The first GitHub run failed one latent flaky test, fixed as P0-11 (`231c3c8`); the second run passed (17 passed, 2 skipped as expected: CodeRabbit re-review and the docs-only job). **Phase 1 progress, committed locally on `feature/pv-prod-ready-001`, NOT pushed (Phase 1 gets one PR at its exit):** R-07 done (`a1f89a7`), FI-01 done (`9fe0f46`); a tracker commit follows this note. New row ENG-WINDOW (Phase 1, Tier B) from the FI-01 review: every night `/ready` is false for about two minutes inside the pre-midnight window (existing design). Pins now: engine 944, engine-integration 560, unit total 4913, integration total 2783. **Next, in order:** (1) PF-05 from its saved design (Tier B, `pv-implementer` Sonnet; take the before number first; needs the throwaway PostgreSQL); (2) PF-03 and PF-07 (Tier A, each alone with a fresh Opus `pv-critical`; read the R-07 row notes first: keep `recoverAccount` as the per-account entry point, and one clean account whose symbol the registry rejects makes the full pass throw); (3) ENG-WINDOW; (4) ENG-GATE last; then the Phase 1 exit (full local CI, one push, one PR, merge on green). Rows that may run in parallel with Phase 1 because their files do not overlap: R-06, D-02, DB-02, R-09, O-03, O-04 (Phase 2, no dependencies), A-01, P-06, P-09, P-07/P-10, P-08, F-04, S-15 (Phase 4), PERF-3, PERF-4, PERF-6, PF-06, FI-04, T-02, FE-02/FE-03, FE-04, DV-11/DV-08/A-03 (Phase 5), CERT-9. Brief each one with its exact file list; only one agent at a time runs tests. DB-MIG is approved (D-82) but touches the dev database: take a `pg_dump` backup first and confirm the `0059` checksum as its row says. **Local test machine limits:** start throwaway PostgreSQL with `-c max_locks_per_transaction=256` after the image name, run the `supporting` unit group on its own, and run integration groups one at a time. **GitHub:** the API timed out twice in this session (network, not billing); retry once after checking state. The founder suspects the Actions minutes are used up: before the Phase 1 push, check with `gh api /users/mknaveen24ai-source/settings/billing/actions` or ask the founder; if they are used up, ask before pushing, because a push to an open PR starts a run. No container or stack process was left running. The founder installed the updated global rules (`~/.claude/CLAUDE.md`, 2026-11-12). Coordinator: Opus 5.5.

Handoff 2026-11-12 (second session): **Phase 0 is complete (P0-1 to P0-10 all done) and its exit gate passed locally.** P0-6 closed in `ebf29be` (see its row). Phase 0 exit evidence, all on throwaway PostgreSQL 17 and Redis 7 containers with the environment line in the first handoff note: full API integration suite `pnpm --filter @propfirm/api run test:integration` → 79 files, 1130 passed; full local CI `node scripts/ci/tests.mjs run <group>` for every group, then `aggregate` → "Verified 4882/4882 units and 2775/2775 integration tests. All shard files are present exactly once."; `node --test scripts/ci/*.test.mjs` → 23/23; whole security suite 310 passed, 2 expected-fail, 0 failed; exit-gate text check (fresh reviewer, read-only): `FIX_PROGRESS.md` matches the board for all nine findings Phase 0 touched. **Two lessons for the next full CI run (machine limits, not defects):** (1) the four unit groups at once make three Admin UI tests hit the 5 s timeout (`governance-routes`, `news-calendar-route`, `payout-proceed-routes`); `supporting` alone passes, so run it on its own. (2) Two or three integration groups at once on one throwaway PostgreSQL fail whole files with `out of shared memory` (default `max_locks_per_transaction` 64, about 95 isolated test databases); one group at a time passes. Next time start the container with `-c max_locks_per_transaction=256` added after the image name, or run the integration groups one at a time. **Founder answers given in this session** (recorded as D-80, D-81, D-82 in `DECISIONS.md`): one baseline migration before the first deployment (new Phase 7 row DB-BASELINE); certificate rules 7.1 and notification events 8.1 confirmed as written, only admins with `NOTIFICATION_SEND` send admin messages; DB-MIG, ARCH-1 and ARCH-2 approved. Working rules changed by the founder (sections 2, 3 and 9 now say so): up to 3 to 4 agents at once when files do not overlap, no fixed number of packages per session, ask founder questions with a question dialog. The FI-01 design is saved in its row; R-07 has two additions in its row. A proposed `~/.claude/CLAUDE.md` with these rules is at `output/pv-prod-ready-001/CLAUDE.md.proposed-2026-11-12` for the founder to install (`cp` it over the global file); until then the plan's sections 2 and 9 carry the founder's newer instruction. **Next, in order:** (1) `gh pr list --head feature/pv-prod-ready-001 --state all` — if the Phase 0 PR is open and green, merge it with a merge commit and keep the branch; if red, read the failing job before anything else and never use `gh run rerun --failed`; (2) R-07 from its row (fresh Opus `pv-critical`, tests T1 to T8 first, fresh Opus `pv-reviewer`, one commit); beside it, read-only work only. (3) Then FI-01 from its saved design, and PF-05 (independent files, Tier B, may run in parallel with a Tier A row only if the Tier A implementer does not need the database at the same time). No container or stack process was left running. Coordinator: Fable 5.2 for most of the session, Opus 5.5 at the end; subagents used the models in section 2.

### Phase 1 — Trading engine

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| R-07 | A | Reconcile only the accounts that have an issue; a quarantined account must not hold the Engine in RECONCILING or block other traders. Keep the full pass at the UTC boundary | P0-3 | done 2026-11-12 — `a1f89a7`. A quarantined account no longer holds the Engine in RECONCILING or RECONCILIATION_FAILED or blocks other traders; the full pass at the UTC boundary is unchanged. `selectDailyBoundaryWork` (pure) chooses FULL (120 s window, RECONCILIATION_FAILED, first tick of a UTC day without a full pass; not while the Engine is starting or stopped, because the 5 s timer runs before `start()`), ACCOUNTS or NONE; `reconcileAccountIssues` re-checks at most 16 quarantined accounts per tick, round-robin, each in its own account lane, never writing the phase; single-flight; a generation counter discards overtaken results. Fail closed: a recover or load error keeps only that account quarantined; a failed quarantine write, a failed full pass or a market-data rejection of the account's symbols makes the next decision FULL; an account is never released before market data accepts its symbols; unchanged issue codes are not re-written (so BREACH_PROCESSING accounts do not lock their rows every tick); no re-check starts inside the 120 s window; an account the database no longer returns is dropped as the full pass does. Port: optional `recoverAccount`. No SQL, migration or rule change. Evidence: 31 new tests (T1 to T8 plus review follow-ups) red before the change (26 failed at first: missing function), green after; 13 mutations each caught (phase write, generation check, fail-closed clears, old any-issue rule, 16 cap, phase guard, recover containment, per-account issue replacement, window, write skip, release order, stale map entry); coordinator re-run: Engine unit 51 files 944/944, typecheck, lint, Prettier, `node --test scripts/ci/*.test.mjs` 23/23. Pins: engine 913→944, unit total 4882→4913. Fresh Opus reviewer: ACCEPT WITH FIXES (three Low), then a confirmation review (one Low race on the write-skip map, fix specified by the reviewer and applied verbatim); two fix rounds used. **Not proven:** that PostgreSQL clears a mid-day block (a mid-day quarantine has no fence for today, `0036:228`); repair is proven through test doubles, as this row allows. Notes for later rows: PF-03 keep `recoverAccount` as the per-account entry point (throughput now about 3 accounts per second); PF-03 (existing, same failure class): one clean account whose symbol the registry rejects makes the full pass throw and the Engine goes to RECONCILIATION_FAILED; FI-01: inside one process `recover()` and `recoverAccount` no longer run together, the database test for several instances is still needed; PF-07: re-measure, a full pass now also waits for one in-flight re-check step |
| FI-01 | A | Found in P0-3: verify the audit finding under the current rule (D1, D2: end-of-day equity). The 00:00 UTC capture must record the verified end-of-day equity exactly once per account and day, including accounts with no ticks and after Engine downtime; missing evidence restricts only that account. Confirming tests; no rule change. The wip commit `3573fe5` implemented the superseded rule and is not evidence | R-07 | done 2026-11-12 — `9fe0f46`. Confirming tests only; no product change; no defect against D1/D2. New describe "FI-01 once per account and day under D1 and D2 (EQUITY mode)" in `postgres-utc-risk-boundary.integration.test.ts`: FI-01-1 full pass and single-account recovery released together on two instances (a held row lock makes the race deterministic) → one capture, one state, one event, same quote ids; FI-01-2 a full night through a real `EngineRuntime` on PostgreSQL (READY, one of each, day OPEN, not permanent; also pins the existing pre-midnight RECONCILIATION_FAILED, see ENG-WINDOW); FI-01-3 mid-day quarantine BLOCKED → FROZEN in the window with the first diagnostic kept → OPEN after midnight, a permanent block never freezes; FI-01-4 open position with quotes only for the first midnight → day two blocked `BOUNDARY_EQUITY_QUOTES_UNAVAILABLE` with one state, a flat account gets two; FI-01-5 the multi-day catch-up in EQUITY mode with +150 before the freeze: R "10150.00000000", floor "9950.00000000" (R − 2%·S), maximum floor "9750.00000000" for 0, 4, 48 and 72 hours. `risk-management.md:50` corrected (a replay after the basis switch is a permanent `DAILY_STATE_REPLAY_CONFLICT` where the two bases differ) and the window reopen of a non-permanent block recorded as intended. Evidence: file 113/113 (was 105; coordinator re-run 113/113 on a fresh container); Engine integration 24 files 560/560; Engine unit 944/944; mutations each red (replay check skipped; quarantine writes permanent; permanent guard removed; closed-balance fallback; R × 0.98, which the database floor trigger also refuses). Pins: engine-integration 552→560, integration total 2775→2783. Fresh Opus reviewer: ACCEPT WITH FIXES (three Low: assert the 23:58 state, make FI-01-1 deterministic, narrow the doc sentence), all applied. Notes: a defence-in-depth `permanent` check inside `freeze_account_day` would need a migration and founder approval (not needed: the Engine guard at `postgres-utc-risk-boundary.ts:270` is proven by FI-01-3) |
| PF-03 | A | Make UTC boundary recovery scale: batch or set-based instead of per-account round trips. Target: 20k accounts under 15 s | R-07 | todo |
| PF-07 | A | Find why 60% of market orders return `503 ENGINE_UNAVAILABLE` at concurrency 32 (`perf/breach-latency.mjs`). Fix the queueing or timeout; a valid order must never be refused for load at this level | R-07 | todo |
| PF-05 | B | Stop running the funded-news discovery function per account each second; cache per news window or run one set-based query | — | done 2026-11-12 — `d1b99d2`. `discoverFundedNewsAccounts` is one statement: a MATERIALIZED CTE reads `prop_venturas_risk_now()` once, a second materializes `funded_news_due_revisions` once, then each FUNDED account is probed with the predicates of `funded_news_account_obligations` (0044:173-181; no later migration redefines them). No cache, migration or rule change. Before and after (`node perf/funded-news-discovery.mjs`, throwaway PostgreSQL 17, 3 passes): 1,000 FUNDED accounts 605/581/579 ms and 1,000 function calls per pass → 7/4/4 ms and 1 call; 5,000 accounts 2,622/2,434/2,191 ms and 5,000 calls → 198/28/31 ms and 1 call. Evidence: `news-rules-recovery.integration.test.ts` 27/27 (coordinator re-run); the differential test keeps the old SQL as the oracle over 8 clock offsets, passed against the old SQL first, isolates the LOCKED branch (mutation removing it caught), excludes a closed position, a CANCELLED order and a CHALLENGE account with exposure, and asserts exactly one `funded_news_due_revisions` call per discovery (`pg_stat_user_functions`); database typecheck, lint, Prettier clean. Fresh reviewer: ACCEPT WITH FIXES (test gaps only; SQL confirmed equivalent), applied in one round. Pins: news-recovery-integration 26→27 |
| ENG-WINDOW | B | Found in FI-01 review (Low, operational, existing design): inside the 120 s pre-midnight window every account is fenced, a FROZEN day is not OPEN (`engine-reconciliation.ts:40-46`), each account is blocked with its fence kept (`postgres-utc-risk-boundary.ts:243-247`) and the Engine reports RECONCILIATION_FAILED when no account is left unblocked (`engine-runtime.ts:1108-1112`, `:1596-1603`). So every night `/ready` is false for about two minutes and alerts may fire; the supervisor does not restart on this phase (`process-supervision.ts:13`). Make the planned boundary freeze visible as its own state (for example a distinct boundary-fenced readiness reason) or suppress the alert for it, without letting any account trade inside the window and without changing the full pass. FI-01-2 pins today's behaviour; update that assertion in the same commit. If `/ready` semantics or the readiness contract must change, ask the founder first | R-07, FI-01 | todo |
| ENG-GATE | A | Rule-boundary tests for every breach rule at exactly the limit, one tick over and one tick under; crash-and-restart recovery test with open positions; breach latency p99 recorded from the FI-03 histogram; stop-loss and take-profit latency recorded the same way (triggering tick to closed position, p50, p95, p99), measurement only | all above | todo |

Exit gate: ENG-GATE green; no order refused in the PF-07 run; full local CI green.

### Phase 2 — Database and disaster recovery

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| R-06 | A | Connect Redis before the rate limiter in the NOWPayments webhook (and any other controller with the same pattern; search for `assertRateLimit` without `clients.connect()`). Test on a cold process | — | todo |
| DB-MIG | A | Apply `0067` and `0068` to the dev database `propfirm_v2` after a `pg_dump` backup. Founder approval given 2026-11-12. Before applying, confirm the checksum the dev database recorded for `0059` matches the current file: `0059` was rewritten to end-of-day equity in `b98de69` under D-76 branch B, and D-74 still describes the old draft | founder | todo — founder approved 2026-11-12 (apply after a `pg_dump` backup; dev database only) |
| D-02 | A | Sign every backup set (detached signature with a key that is not on the server) and make `restore.sh` refuse an unsigned or wrongly signed set | — | todo |
| DR-DRILL | A | Timed restore drill on a clean copy: full restore from a backup set, then point-in-time restore. Record measured recovery point and recovery time against the targets in `docs/08-infrastructure/backup-restore.md` (5-minute data loss, 4-hour recovery). Verify ledger balances and open positions after restore | D-02 | todo |
| DR-ENGINE | A | Test Engine restart against a restored database: positions, daily references and pending liquidations recover without manual steps | DR-DRILL | todo |
| DB-02 | A | Check which personal data columns are plaintext (date of birth, address, names). Encrypt what the KYC key already covers; write the decision for the rest | — | todo |
| R-09 | B | Worker health per replica: one heartbeat row per instance, health covers every job loop | — | done 2026-11-12 — `5bee7b1` (per-replica `/health`; per-instance database row moved to R-09B). Every job loop starts through `LoopHealth.startLoop` (`apps/worker/src/loop-health.ts`; a duplicate name throws); each of the nine loops ticks after a completed run (loops that swallow failures tick only on success; fraud detection only after trade correlation succeeds); `/health` returns `instanceId` (`worker-<uuid>`) and `loops[]` and answers 503 `JOB_LOOP_STALE` with the stale loop names when a loop exceeds max(interval × 5, 30 s) plus its grace (API loops: request timeout × 25); an authority mismatch keeps precedence. Nothing restarts the worker on 503 (`docker-compose.prod.yml:137`); `deploy/rehearsal/runbook-rehearsal.sh:91` fails on `unhealthy`. Evidence: worker unit `pnpm run test` 16 files 133/133 (coordinator re-run; new tests red first), worker integration 12/12, typecheck, eslint, Prettier clean. Fresh reviewer: ACCEPT WITH FIXES (fraud tick masked failure; graces too short for 25 API calls; precedence; behavioural tests), applied in one round. Not covered: `operational-reporter` (still covered by the shared WORKER_PROCESS row); no metric or alert on `JOB_LOOP_STALE`. Pins: worker 120→133 |
| R-09B | B | Found in R-09 review: one database heartbeat per worker instance (for example `WORKER_PROCESS:<instanceId>` with a retention rule) so the API and operators see a dead replica when more than one runs; today the shared WORKER_PROCESS row masks it. Check first whether the existing heartbeat table takes it without a migration; if a migration is needed it is Tier A and the coordinator assigns the number. Add a metric for `JOB_LOOP_STALE` | R-09 | todo |
| O-03 | B | Found in P0-2: write a local log line for every unexpected 5xx in `api-error.filter.ts` (request id, route template, error name and stack; no body, headers or user data), so the cause is visible when error tracking is off. Test with the reporter disabled | — | done 2026-11-12 — `90e78b4`. `api-error.filter.ts` writes one JSON line (`api_unexpected_error`: request id, route template, method, status, error name and stack passed through `scrubString`, stack capped at 4,000 characters) under the same condition as the O-01 report (5xx with INTERNAL_ERROR or REQUEST_FAILED); deliberate 5xx answers and 4xx write none; the response is unchanged. Evidence: `api-error-reporting.test.ts` 8/8 (new tests failed before the fix: 0 lines; planted header, body, query, path id, connection-string password, email and token never appear; mutation removing `scrubString` caught); api typecheck, eslint, Prettier clean. Fresh reviewer: ACCEPT WITH FIXES (scrub test, non-Error test, scrub the name), applied in one round. Residual (Low, same as the crash handler and the Sentry scrubber): free-form values inside an error message are not redactable. Pins: api 1370→1374 |
| O-04 | C | Add a Prometheus alert for API database pool saturation in `ops/alerts.yml` with a test in `ops/alerts.test.yml` | — | done 2026-11-12 — `1d20a0e`. `ApiDbPoolWaiting` (waiting > 0 for 2 m) and `ApiDbPoolNearMax` (in use ≥ 90% of the pool, summed across API replicas, for 2 m) on `prop_venturas_db_pool_*{service="api"}`. Evidence: `bash scripts/observability/check-rules.sh` → "SUCCESS: 17 rules found", "SUCCESS", exit 0 (coordinator re-run); tests cover fire, no-fire, a one-minute blip, and two replicas at 5/10 each. Fresh reviewer: ACCEPT WITH FIXES (denominator was one pool, false alarm on scale-out), applied in one round |

Exit gate: DR-DRILL and DR-ENGINE pass with timings recorded; full local CI green.

### Phase 3 — Trader certificates (new feature)

Design decisions are fixed in section 7. Do not redesign; escalate if something there cannot work.

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| CERT-1 | A | Migration `0069_trader_certificates.sql`: table, unique keys, immutability trigger, revoke columns (section 7.2) | Phase 2 gate | todo |
| CERT-2 | A | Issuance service: writes the certificate row in the same transaction as the lifecycle event that earns it (section 7.1), plus one outbox event `TraderCertificateIssued` | CERT-1 | todo |
| CERT-3 | B | PDF renderer in `packages/shared` or a new `packages/certificates`: `pdf-lib`, brand kit from `packages/ui/src/brand`, deterministic output from the stored snapshot | CERT-1 | todo |
| CERT-4 | B | Trader API: list my certificates, download one PDF. Owner check on every call; rate limited | CERT-2, CERT-3 | todo |
| CERT-5 | B | Public verification endpoint and page `/verify/:publicId`: shows type, date, account size or payout amount, and status. No email, no full name unless the trader opted in | CERT-2 | todo |
| CERT-6 | B | Email: Worker consumes `TraderCertificateIssued`, sends through Resend with the PDF attached and a link to the trader tab. Retries with backoff; failure never affects the lifecycle | CERT-3 | todo |
| CERT-7 | B | Trader app: route `/app/certificates`, sidebar entry, cards with preview, download and copy-verification-link. Loading, empty and error states. Mobile layout | CERT-4 | todo |
| CERT-8 | B | Admin: list, resend email, revoke with reason (audited). Support: read-only list | CERT-4 | todo |
| CERT-9 | C | Rename the competition certificate prefix `PZ-CERT-` to `PV-CERT-` for new rows only; old ids stay valid | — | todo |
| CERT-10 | B | End-to-end test: One-Step pass, funded activation and a paid payout each produce exactly one certificate, one email and a working download. Two-Step path covered at service level | CERT-2..8 | todo |

Exit gate: CERT-10 green; security review of CERT-4 and CERT-5 by an Opus reviewer; full local CI green.

### Phase 3B — Trader notifications and admin messages (new feature)

Design decisions are fixed in section 8. Do not redesign; escalate if something there cannot work.

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| NOTIF-1 | A | Migration `0070_trader_notifications.sql`: `notifications` and `admin_broadcasts` tables, unique keys, partial unread index (section 8.2) | CERT-1 | todo |
| NOTIF-2 | A | Notification writer: one function that inserts inside the caller's transaction, idempotent on (`user_id`, `source_type`, `source_id`). No other code writes the table | NOTIF-1 | todo |
| NOTIF-3 | B | Wire the automatic events in section 8.1 to the writer, each inside the transaction that already records the event | NOTIF-2, CERT-2 | todo |
| NOTIF-4 | B | Trader API: list (cursor paged), unread count, mark one read, mark all read. Owner check on every call; rate limited | NOTIF-2 | todo |
| NOTIF-5 | B | Trader app: bell in the header of `apps/web/src/components/app-shell.tsx` with unread badge, dropdown of the latest 10, mark all read, and a full page at `/app/notifications` with category filter. Loading, empty and error states; keyboard and screen-reader support; mobile layout | NOTIF-4 | todo |
| NOTIF-6 | B | Delivery by polling: unread count every 45 seconds while the tab is visible and on window focus; paused when hidden. This is the baseline connection and must work with the socket down | NOTIF-5 | todo |
| NOTIF-7 | A | Admin messages, server side: new permission `NOTIFICATION_SEND`; create draft, preview recipient count, send, cancel, history. Worker fans out in batches of 1,000, idempotent per recipient. Every send is in the admin audit log | NOTIF-2 | todo |
| NOTIF-8 | B | Admin app: Notifications page with compose form (title, body, optional internal link, audience), recipient-count preview, confirmation through the existing guarded-action dialog, and history with sent and read counts. "Send message" action on the trader detail page for one trader | NOTIF-7 | todo |
| NOTIF-9 | A | Live push: after a notification is written, the API publishes the user id on a Redis channel; the Engine realtime gateway relays a content-free `NOTIFICATION_HINT` to that user's sockets; the app then fetches through the API. Prove quote latency and the order path are unchanged | NOTIF-6, Phase 1 gate | todo |
| NOTIF-10 | B | Retention job in the Worker (delete read notifications after 90 days, all after 180); include notifications in the privacy export and deletion flows | NOTIF-2 | todo |
| NOTIF-11 | B | End-to-end test: a payout paid produces one notification and the bell count rises; an admin message to all traders reaches each active trader exactly once; a trader cannot read or mark another trader's notification | NOTIF-3..8 | todo |

Exit gate: NOTIF-11 green; security review of NOTIF-4 and NOTIF-7 by an Opus reviewer; full local CI green.

### Phase 4 — Security and payout hardening

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| A-01 | A | Global default-deny guard: every route needs an explicit `@Public()`, trader, admin, support or internal marker. A test fails when a route has none | — | todo |
| S-13 | B | Internal routes authenticate before validating the body (guard, not in-handler check) | A-01 | todo |
| S-05, S-06 | A | Move internal service routes off the public listener in API and Engine (separate internal port, as metrics already have). Keep the Caddy deny as a second layer | A-01 | todo |
| P-06 | A | Production config refuses to start without the firm wallet address for every enabled payout rail | — | todo |
| P-09 | B | Validate the payout wallet address for its network when the trader submits it | — | done 2026-11-12 — `7549577` (HTTP schema level; domain-level check moved to P-09B). New `payouts/domain/payout-wallet-address.ts`: Bitcoin mainnet (base58check P2PKH 0x00 / P2SH 0x05, bech32 v0 20/32-byte, bech32m v1 32-byte, HRP `bc` only, mixed case refused), TRON TRC20 (34 chars, base58check, 0x41), ERC20/BEP20 (0x + 40 hex; mixed case must pass EIP-55; own Keccak-256, no new dependency). Networks from `payout-rail.ts` (D-05); unknown network or asset mismatch refused at `destination.network`. One shared `payoutDestinationSchema` now serves universal payouts, competition prizes and affiliate withdrawals (zod trims before the check). Evidence: payouts, affiliates and schema unit tests 274/274 plus `affiliate-withdrawal.controller.test.ts` 6/6 with the throwaway environment (coordinator re-run; new tests red first); api typecheck, eslint, Prettier clean. Fresh reviewer: ACCEPT WITH FIXES — Keccak matched `@noble/hashes` on 312 inputs including every block boundary, 74 single-letter case flips of the EIP-55 vectors and 200 random checksummed addresses never wrongly accepted; fixes applied in one round (affiliate withdrawal schema, Keccak vectors `abc` and 200 bytes pinned, network error path). Pins: api 1374→1390 |
| P-09B | A | Found in P-09 review: enforce the wallet check in the domain too, inside `canonicalPayoutDestination` (`payout-transfer-evidence.ts:17`), so service paths that skip the HTTP schema are covered; map the failure to `PAYOUT_DESTINATION_INVALID`; replace fake wallets in about 11 integration fixtures with real-format addresses. No payout amount, eligibility or ledger change | P-09 | todo |
| P-07, P-10 | A | Reconciliation: re-check the reference before persisting a verdict; a resolution id may be used once | — | todo |
| P-08 | A | Check the BTC amount against trader net and the recorded rate within a stated tolerance | — | todo |
| F-04 | A | A recorded sanctions or PEP match is never silently overridden by a later NO_MATCH; clearing needs an explicit audited admin decision | — | todo |
| S-15 | A | TOTP encryption key ring with key id and a re-encryption job | — | todo |
| S-16 | B | Remove the legacy challenge-checkout payment route or add the country gate and acceptance check. Also verify a P0-7 review note: since P0-7 the legacy order creation in `drizzle-commerce-persistence.ts:603` and `:1060` (single and bundle) no longer fails at the product snapshot; the reviewer says an unpayable AWAITING_PAYMENT checkout could then hold one of the user's slots with no expiry, while the implementer says `commerce-api-use-cases.ts:70-74` refuses legacy order creation before it gets there. Prove which, and refuse at creation if reachable. P0-2 found it is not obsolete (still reachable for a legacy non-WEEKLY checkout row) | P0-2 | todo |

Exit gate: `security-tests` suite green; no route without an auth marker; full local CI green.

### Phase 5 — Performance and quality

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| PERF-0 | B | Measure again (first half of audit findings PF-04 and PF-01): run the load profile and the 150-user soak from `perf/README.md`. Record per-endpoint p95, requests per second, the ten statements with the most total time, statements per request for dashboard, trade history, competitions and login, `EXPLAIN` of trade history at offset 0 and at a deep offset, and the CPU and RAM of the machine used. Write the numbers into the Baseline section of the evidence file. No product code | Phase 1 gate | todo |
| PERF-1 | B | Billing dashboard: at most 3 database round trips per request (about 8 today), same read-only snapshot, identical response | PERF-0 | todo |
| PERF-2 | B | Admin billing read: never more than 3 queries at once per request (11 today on a pool of 10). Same check in `admin-insights`, `admin-system-health` and `support` | PERF-0 | todo |
| PERF-3 | B | Trading terminal: refresh from the live socket, with a 30-second safety poll while connected and the current 5-second poll while disconnected. Escalate if the account frame cannot show a change. Does not touch stop-loss or take-profit triggering | — | todo |
| PERF-4 | C | Caddy: long-lived cache header for hashed app files, `no-cache` for `index.html`. File change only | — | done 2026-11-12 — `9b03111`. `(spa)` block: existing `/assets/*` files → `public, max-age=31536000, immutable`; `index.html`, the SPA fallback and a missing `/assets/` file → `no-cache`. Evidence: `caddy validate` on the real file (dummy host env and a dummy generated CSP import) → Valid configuration; throwaway Caddy with the real snippet: `/` and `/some/route` no-cache, `/assets/app-abc123.js` immutable, `/assets/missing-xyz.js` no-cache. Fresh reviewer: REJECT first (a missing asset fell back to index.html with `immutable`, proven in a container), fixed with file-existence matchers in one round. Marketing block does not import `(spa)`; unaffected. Not yet seen on the local rehearsal stack |
| SYS-1 | B | Re-run the PERF-0 measurement after PERF-1 to PERF-3. Write the database connection budget in `docs/08-infrastructure/` and set the pool values to match (no pooler). Close PF-04 and PF-01 in `FIX_PROGRESS.md` with the before and after numbers. Target p95 under 300 ms at 150 virtual users | PERF-1, PERF-2, PERF-3 | todo |
| SYS-2 | B | Only if the catalog read is still above 300 ms p95 in SYS-1: 15-second in-process cache for the public challenge catalog, cleared on admin edit. Checkout keeps reading the database | SYS-1 | todo |
| SYS-3 | B | Only if SYS-1 shows deep trade-history pages are slow: optional `cursor` paging next to `offset` (additive) | SYS-1 | todo |
| PERF-5 | B | Only if a profiler recording shows more than one render pass per frame under live ticks: batch quote notifications per frame in the browser store. Account and breach notifications stay immediate | NOTIF-9 | todo |
| PERF-6 | B | Only if a network log of the dashboard load shows the same GET sent more than once: in-flight de-duplication in the shared client. No new library | — | todo |
| ARCH-1 | B | Lint rule and boundary tests for layering inside API modules, with today's violations as a fixed allow-list that may not grow. No product code | founder | todo — founder approved 2026-11-12 |
| ARCH-2 | B | Split `packages/config/src/server.ts` into one file per service behind the same exports. Pure move | founder, Phase 4 gate | todo — founder approved 2026-11-12; still waits for the Phase 4 gate |
| PF-06 | B | Drain the challenge-completion outbox concurrently with a bounded pool | — | todo |
| FI-04 | A | Set an explicit `Decimal` precision and rounding policy in `packages/shared/src/decimal` and prove no existing money test changes result | — | todo |
| T-02 | C | Install coverage for Vitest; record the baseline; set the threshold at the baseline for money and risk packages | — | todo |
| FE-02, FE-03 | B | Measure web bundle size; fix the failing contrast ratio | — | todo |
| FE-04 | B | Founder decision 2026-11-11 (from P0-5 review): rebuild the three redesign animations with transform and opacity only — `pv-blur-in` (uses `filter: blur`), `pv-panel-wipe` (uses `clip-path`), `landing-shimmer` (uses `background-position`, `apps/web/src/styles/app.css:497`). Keep them off under reduced motion. Add a unit test in `packages/ui` that pins the contrast of the orange pairs at 4.5 or more (`#090909` on `#D94A00` and `#F05A12`, `#FFFFFF` on `#B83E00`, `#F05A12` on `#202020`). Browser screenshots at desktop and phone width before closing | — | done 2026-11-12 — `483e727`. `pv-blur-in` is opacity + translate + scale; `pv-panel-wipe` is a `::before` cover in `--pv-ink` that shrinks with `scaleX` (pointer-events none, below the header); `landing-shimmer` is a `::after` sheen moved by `translateX`; all three off under reduced motion (cover and sheen `display: none`). New `packages/ui/src/styles/contrast.test.ts` pins the four pairs (4.674, 5.856, 5.634, 4.792). Evidence: ui 20/20 (coordinator re-run), web 656, marketing 107, lint, typecheck, Prettier clean; screenshots desktop 1440x900, phone 390x844 and reduced motion in `output/pv-prod-ready-001/fe-04/`. Fresh reviewer: ACCEPT (two Low: no mid-wipe frame captured; test pins hex literals, not tokens, and does not cover `--pv-signal #ff4d1a`). Pins: ui 16→20 |
| DV-11, DV-08, A-03 | C | Replace deprecated `prom-client`; add the pnpm supply-chain policy to the devtools workspace; fix the two files semgrep cannot parse | — | done 2026-11-12 — **DV-08 done** `333084d`: devtools workspace copies the root policy (`minimumReleaseAge` 10080, `trustPolicy: no-downgrade`, `blockExoticSubdeps`, semver exclusion) plus one founder-approved exclusion, `chromium-bidi@157.0.8090-0` (published by Google's `chrome-devtools-npm` without the GitHub trusted publisher of earlier versions); `pnpm install --frozen-lockfile` in `.agents/tools/devtools-001` → rc 0, "Done in 16.8s" (before the exclusion: ERR_PNPM_TRUST_DOWNGRADE). **A-03 not reproduced**: the audit's two files (`apps/admin/src/routes/news-calendar-route.tsx:443`, `apps/marketing/src/components/editorial.tsx:130`, JSX text with `&`) show no partial parsing with the CI image `semgrep/semgrep:1.90.0` and the CI packs (react, javascript, nodejs, owasp-top-ten, typescript), before or after escaping; no change kept. A whole-repo scan shows about 40 PartialParsing warnings in other product files (not this row). **DV-11 done** `b5041d0` (D-35): `@prometheus-io/client` 0.16.1 (published 2026-08-27, repository prometheus/client_js) replaces `prom-client` 15.1.3 in `packages/shared` only; the lockfile change is limited to the swap. The `/metrics` text keeps every name, HELP/TYPE line, label and bucket, and adds the default family `nodejs_eventloop_utilization_*`; the Grafana metric `nodejs_eventloop_lag_p99_seconds` is still present. Evidence: shared unit 397/397; shared, api, engine and worker typecheck clean; `check-rules.sh` passes; `pnpm install --frozen-lockfile` passes the root policy. Fresh reviewer: ACCEPT (Low: the package's `engines` is `^22 || ^24 || >=26`, so Node 20 and 25 are unsupported, though the root `package.json` still allows them; Docker and CI use 26 and local is 22; the stale comment was fixed) |

Exit gate: performance targets met or the gap recorded for founder acceptance; full local CI green.

### Phase 6 — Independent re-audit

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| AUDIT-1 | — | Fresh Fable 5.2 session, read-only, runs `prop-venturas-fix-prompts/fix/10-reaudit-and-gate.md` part 10A against the branch. Codex and Antigravity review in parallel, read-only | Phases 0–5 including 3B | todo |
| AUDIT-2 | A/B | Fix every Critical and High from AUDIT-1 as normal work packages | AUDIT-1 | todo |

Exit gate: no open Critical or High. Remaining Medium and Low listed for the founder to accept or reject.

### Phase 7 — Deployment preparation (no deployment)

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| DB-BASELINE | A | Founder decision 2026-11-12 (D-80): nothing is deployed yet, so collapse every migration (0001 to the last one, including certificates and notifications) into one baseline migration before the first deployment. Proof before closing: a database built from the single file equals a database built from the old chain (`pg_dump --schema-only` diff empty, and every row the old migrations seed is identical); the migration runner, journal, checksums, test-count pins and every test that names a migration number keep working; the old files stay in git history only. The dev database `propfirm_v2` is backed up and rebuilt from the baseline only after a separate founder go-ahead at that time. After this row, migrations are forward-only again | Phases 3 and 3B, Phase 6 | todo |
| DEP-1 | B | `deploy/rehearsal/clean-copy-proof.sh` on the final tree; smoke checklist; rollback steps | Phase 6, DB-BASELINE | todo |
| DEP-2 | C | One-page go-live checklist listing every founder input still missing | DEP-1 | todo |

Deployment itself needs a separate, explicit founder authorization.

### Phase 8 — Structure cleanup after launch (not needed for go-live)

These rows are not part of production readiness and do not count toward it. They stay `blocked` until the founder names the module, and each gets its own review.

| ID | Tier | Work | Needs | Status |
|---|---|---|---|---|
| ARCH-3 | A | Bring the `competitions` module to the layered shape: SQL out of `competition.service.ts` into an adapter behind a port, in small steps. Behaviour unchanged. Handles prize money | founder, CERT-9 | blocked |
| ARCH-4 | B | One shared browser API client (session refresh, CSRF, error mapping) used by web, admin and support | founder | blocked |
| ARCH-5 | B | Split the four largest route components into a data hook plus presentational parts, one file per package | founder | blocked |

### Founder inputs (cannot be done by a model)

| Item | Blocks |
|---|---|
| Approve applying `0067` and `0068` to the dev database — **answered 2026-11-12:** approved, after a backup | DB-MIG |
| Counsel sign-off (L-01) and updated legal pages that still say pre-launch | Go-live |
| Staging host, NOWPayments API key and IPN secret | Phase 7 |
| Offsite backup bucket and a backup-signing key kept off the server | D-02 in production |
| Telegram bot token and numeric chat id for alerts | Alerts |
| Resend sending domain verified for certificate emails | CERT-6 in production |
| Confirm the certificate rules in section 7.1 — **answered 2026-11-12:** confirmed as written (D-81) | Phase 3 start |
| Confirm the notification events and who may send admin messages (section 8.1) — **answered 2026-11-12:** confirmed as written; only admins with `NOTIFICATION_SEND` may send (D-81) | Phase 3B start |
| Name the modules approved for structure work. Recommended: ARCH-1 and ARCH-2 now; ARCH-3 to ARCH-5 after launch — **answered 2026-11-12:** ARCH-1 and ARCH-2 approved; ARCH-3 to ARCH-5 stay after launch | ARCH-1 to ARCH-5 |
| Production server size (vCPU and RAM) and PostgreSQL `max_connections` | The capacity figure and final pool values in SYS-1 (the row can still close with the test machine's numbers) |

## 7. Certificates: fixed design

### 7.1 When a certificate is issued

Confirmed by the founder on 2026-11-12 as written (D-81).

| Certificate type | One-Step account | Two-Step account |
|---|---|---|
| `EVALUATION_PASSED` | When Phase 1 is passed (status `QUALIFIED`) | When Step 1 is passed, and again when Step 2 is passed |
| `FUNDED_TRADER` | When the funded account is activated (`FundedAccountActivated`) | When the funded account is activated after Step 2 |
| `PAYOUT` | Each time a payout reaches `PAID` with verified transfer evidence | Same |

Funded activation is a paid step in the rolling model, so `FUNDED_TRADER` is issued on activation, not on qualification. The live catalog sells One-Step only today; the Two-Step path is built and tested at service level so it works the day Two-Step goes on sale.

Each certificate is emailed automatically once and is always downloadable from the trader's Certificates tab.

### 7.2 Data

Table `trader_certificates` (migration `0069`):

- `id` uuid; `public_id` text, unique, random (not sequential, not derived from another id), format `PV-CERT-` plus 16 base32 characters.
- `user_id`, `account_id`, `type`, `source_type`, `source_id`.
- Unique on (`type`, `source_type`, `source_id`): one lifecycle event can never produce two certificates.
- `snapshot` jsonb, written once: display name, account size, product name, phase or step, profit or payout amount as decimal strings, currency, issue date.
- `verification_hash` sha256 of the canonical snapshot.
- `issued_at`; `revoked_at`, `revoked_by`, `revoke_reason` (null when valid).
- `email_status` (`PENDING`, `SENT`, `FAILED`), `email_attempts`, `emailed_at`.
- A trigger blocks any update to the snapshot, hash, type, source or owner after insert.

PDFs are rendered on demand from the snapshot and never stored, so there is nothing extra to back up or restore.

### 7.3 Loopholes this design must close

Each is an acceptance test in CERT-2, CERT-4, CERT-5 or CERT-10.

1. **Fake or self-issued certificates:** no API accepts a request to create one. Rows are written only by the server inside the lifecycle transaction.
2. **Duplicates on retry or race:** the unique key plus `ON CONFLICT DO NOTHING`; the outbox event is written in the same transaction.
3. **Downloading someone else's certificate:** every trader endpoint filters by the session user id; a wrong id returns 404, not 403.
4. **Guessing ids on the public page:** random 80-bit public id, rate limit per address, identical response for unknown and malformed ids.
5. **Privacy on the public page:** shows type, date, size or amount and status only. Name appears only if the trader opted in.
6. **Pass later reversed** (breach wins a tie under FI-02, fraud finding, admin reversal): the certificate is revoked, the public page says revoked, download is refused. Revocation is audited.
7. **Payout certificate before money moved:** issued only at `PAID` with verified transfer evidence, never at approval.
8. **Wrong name:** the name comes from the KYC-verified legal name when KYC is approved, otherwise the profile name; captured once in the snapshot.
9. **Injection through the name or product title:** PDF text is drawn as text, HTML email values are escaped, length capped.
10. **Money formatting:** amounts are stored and printed from decimal strings; no number conversion.
11. **Email outage:** sending is retried by the Worker with backoff and a cap; it never blocks or rolls back qualification, activation or payout.
12. **Email to the wrong person:** the address is read from the verified account email at send time; a certificate is never emailed to an address supplied in a request.
13. **Expensive PDF requests:** per-user rate limit and a size-bounded render.
14. **Existing traders:** a one-off, idempotent backfill script issues certificates for past passes, activations and paid payouts with emails off by default.

## 8. Notifications: fixed design

### 8.1 What creates a notification

Confirmed by the founder on 2026-11-12 as written (D-81).

| Category | Automatic events |
|---|---|
| `ACCOUNT` | Evaluation phase or step passed; funded account activated; account breached or failed; account expired |
| `PAYOUT` | Payout requested, approved, rejected, paid |
| `BILLING` | Payment confirmed; renewal due soon; renewal failed |
| `CERTIFICATE` | Certificate issued (links to the Certificates tab) |
| `COMPLIANCE` | KYC approved, KYC rejected or more information needed |
| `SUPPORT` | Support replied to a ticket |
| `SECURITY` | Password changed; two-factor changed; sign-in from a new device |
| `ADMIN_MESSAGE` | A message an admin sends by hand |

Admin messages can go to one trader, to all active traders, or to a segment (traders with an evaluation account, traders with a funded account). Only admins with the `NOTIFICATION_SEND` permission can send. Support staff cannot send.

A notification is information only. It never decides anything: account status, payout status and billing status are always read from their own records.

### 8.2 Data

Table `notifications` (migration `0070`):

- `id` uuid, `user_id`, `category`, `title` (max 120 characters), `body` (plain text, max 1,000 characters).
- `link_path`: optional, internal path only, must start with `/app/`.
- `source_type`, `source_id`; unique on (`user_id`, `source_type`, `source_id`) so a retried event cannot notify twice.
- `created_at`, `read_at`, `expires_at`.
- Partial index on `user_id` where `read_at` is null, so the unread count stays fast.

Table `admin_broadcasts`:

- `id`, `created_by`, `audience_type` (`ONE_TRADER`, `ALL_ACTIVE`, `EVALUATION`, `FUNDED`), `audience_user_id` (for one trader).
- `title`, `body`, `link_path` with the same limits.
- `status` (`DRAFT`, `SENDING`, `SENT`, `CANCELLED`), `recipient_count`, `sent_at`.
- Each recipient row in `notifications` carries source (`ADMIN_BROADCAST`, broadcast id).

### 8.3 Connection: how the bell stays current

1. **Polling is the baseline.** The app asks the API for the unread count every 45 seconds while the tab is visible, and immediately on window focus. Nothing else is required for the feature to work.
2. **Live push is an addition** (NOTIF-9). The API publishes only the user id on Redis; the Engine realtime gateway sends a `NOTIFICATION_HINT` message with no content to that user's open sockets; the app then fetches through the API. If the socket or Redis is down, polling still delivers.
3. Notification content never travels over the trading socket, and nothing in the order or risk path waits on notifications.

### 8.4 Loopholes this design must close

Each is an acceptance test in NOTIF-2, NOTIF-4, NOTIF-7 or NOTIF-11.

1. **Script injection through an admin message:** title and body are plain text, stored as text and rendered as text. No HTML and no markdown.
2. **Phishing through links:** only internal `/app/` paths are accepted; external addresses are refused at the API.
3. **Reading or marking another trader's notifications:** every query filters by the session user id; a wrong id returns 404.
4. **Mass-send by mistake or abuse:** dedicated permission, recipient-count preview, typed confirmation in the guarded-action dialog, per-admin rate limit, and an audit log entry for every draft, send and cancel.
5. **Admin message pretending to be a system event:** admin messages always use the `ADMIN_MESSAGE` category and are labelled as a message from the Prop Venturas team; an admin cannot choose another category.
6. **Duplicates on retry or Worker restart:** the unique key plus `ON CONFLICT DO NOTHING`; fan-out resumes from where it stopped.
7. **Fan-out locking the database:** the Worker inserts in batches of 1,000 with short transactions, never one statement for all traders.
8. **Sensitive data in a notification:** bodies carry no wallet address, identity document detail, password or token. Amounts are printed from decimal strings.
9. **Messaging closed or banned accounts:** broadcasts go to active traders only.
10. **Slowing trading:** the hint is content-free and best-effort; a test shows quote latency and order acceptance are unchanged with hints flowing.
11. **Unbounded growth:** the retention job removes old rows; list endpoints are cursor paged with a size cap.
12. **Privacy requests:** notifications are included in the trader's data export and removed on deletion.
13. **Polling load:** the unread-count endpoint is one indexed query, rate limited per user, and stops while the tab is hidden.

## 9. Start prompt

Paste this into a new Claude Code session with the model set to Opus 5.5 (`/model opus`):

```text
Read docs/engineering/PV-PROD-READY-001-PLAN.md sections 2, 3, 4 and the status
board in section 6, including the newest handoff note under the Phase 0 table.
Do what that note says first. You are the Opus coordinator: delegate, do not
implement package code yourself. Then take the first work package that is not
done, blocked or escalated and whose dependencies are done, and follow the
nine-step process in section 4 exactly, using the agent for the package's tier
(pv-implementer, pv-critical, pv-reviewer, pv-mechanic) and the effort level in
section 2. Rows with a saved design in their row are implemented from that
design, tests first.

Run up to 3 to 4 subagents at once when their files do not overlap: at most one
agent edits any area, every brief names the files it may touch, only one agent
at a time runs tests, a Tier A implementer is the only one editing product code
while it works, and nobody runs tests or edits product code while the security
suite, the full integration suite or the full local CI is running. Reviewers
never review their own work. Use Graphify first with the smallest sufficient
budget. For a PERF-, SYS- or ARCH- row, also read that row's entry in section 6
of docs/engineering/PV-PROD-READY-001-PERF-ARCH-EVIDENCE.md and follow rule 11.

For database-backed tests use only the throwaway PostgreSQL and Redis
containers and the environment line in the first handoff note, put that line in
every subagent brief that runs such tests, never read or source .env, never
point tests at the compose database, and remove the containers at the end.

There is no fixed number of work packages: keep going while the session has
room. Update the status board with commit hash and evidence after each package.
At the end of a phase run the phase exit in section 4 without asking again
(full local CI, one push, one PR to main, merge on green with a merge commit,
branch kept; never `gh run rerun --failed`). Before the session runs out, write
a dated handoff note under the Phase 0 table, then stop and tell me the
percentage of the board that is done (Phases 0 to 7; Phase 8 is not counted)
and what you need from me. Ask me with a question dialog when a row needs a
founder decision. Do not deploy and do not change any founder-approved rule.
```

To resume after a cutoff, paste the same prompt; the board and any `doing — handoff:` line tell the session where to continue.
