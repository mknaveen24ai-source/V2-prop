# PV-ROLLING-MODEL-002 — Execution progress and handoff record

Single authoritative execution record for implementing [PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md](PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md). Only the phase coordinator edits this file. Append history; never replace completed evidence with a summary.

## Current state

| Field                      | Value                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current phase | **Phase 3 — Shared deadlines, activity and lifecycle transition owner** |
| Phase status | Phase 1 **verified** (S2). Phase 2 **verified and merged** (PR #87 → `main` `4b55cf7`, S4 resume 2026-11-02). Phase 3 **verified and committed locally**; X12 PR/CI/merge in progress. Phase 4 design (P4D) overlapping. See "Phase 2 (S3)" and "Phase 3 (S4)" |
| Active owner | S4 coordinator chat (session `c77c5904-31a0-40ab-bf3d-2dd3fb9100fc`), all remaining phases under X10. **The founder warned that limits were nearly over; see "RESUME POINT — S4 cutoff"** |
| Required coordinator model | **Opus 5.5 (`claude-opus-5-5`), extra high** — founder instruction in S1 (2026-11-01) replaces X1's Sonnet coordinator                                                                            |
| Required subagent model    | Agent tool `model: "sonnet"`, `effort: "xhigh"` (founder explicitly requested Extra High)                                                                                                         |
| Repository                 | `/home/prime24/prop firm`                                                                                                                                                                         |
| Branch                     | `feature/pv-rolling-model-002` (local only, never pushed)                                                                                                                                         |
| HEAD at checkpoint | `be7c58dcc6738a997a1ba11117597fe8c72b33c1` (Phase 1 commit, parent `15e4b1d`) |
| Base                       | local `main` `6681f1957d0e56dc8d11165d5f8efec440e5b95b` + 6 rebased Prop Venturas fix-program Phase 07 WIP commits                                                                                |
| Working tree at checkpoint | S3 start: clean. During Phase 2 it holds uncommitted Phase 2 unit work; compare with the unit table before resuming |
| Graphify | S3 start: `graph_state.py check` = `CURRENT` at `be7c58d` (1648 source files). Stale again as soon as Phase 2 edits land; refresh after the Phase 2 commit |

## RESUME POINT — S4 cutoff (2026-11-01, written when the founder warned that limits were nearly over)

Read this first in the next chat. Follow "Resume after a cutoff". A `reports/<agent>.md` file means that unit is complete. A missing report means the unit gets a **fresh** re-dispatch: its brief plus the brief's resume line.

| Item | State at cutoff | Next action |
| --- | --- | --- |
| HEAD | `be41ef8` (Phase 2 + F2). **S4 resume (2026-11-02): PR #87 CI all green; merged as `4b55cf7` (merge commit, branch kept); local `main` = `4b55cf7`** | Done. Next PR is Phase 3's |
| Phase 2 | Committed locally. **F2 done and committed (see the Phase 2 table); PR opened per X12, so check `gh pr list --head feature/pv-rolling-model-002` and the CI state.** Earlier: fix agent **F2** was running: inherited WIP failures `api-read-surfaces` (1) and `p0-004b` (8/38, one HTTP 500), plus the full local CI pre-flight on `pf-fix-pg2` | Brief `phase2/briefs/F2.md`. If `phase2/reports/F2.md` is missing, re-dispatch. When it exists: verify, then commit **only F2's files** (`git add <paths>`, never `-A`, because the Phase 3 work is uncommitted in the tree) as `fix(pv-rolling-model-002): phase 2 inherited WIP test failures`. Then X12: push the branch at that commit, open the PR to `main`, wait for green CI and merge it (merge commit, keep the branch) |
| Phase 3 | U1, U2 and U3 **done and verified** (uncommitted working tree). **U4** (API/Worker/account-operations/CI pins) and reviewer **RV3** were running. **S4 resume (2026-11-02): no U4/RV3 reports, so both re-dispatched fresh. U4 had finished code, tests and gates; only the CI pins + report remained. RV3 had reviewed area 1 (no blockers) but wrote no review file. Then: RV3 ACCEPT, U4 done, gates pass, Phase 3 committed locally (parent `be41ef8`). If its PR is not merged: check `gh pr list --head feature/pv-rolling-model-002`, wait for green CI, `gh pr merge <n> --merge`, `git fetch origin main:main`** | Briefs `phase3/briefs/COMMON.md` + `U4.md`, and `RV3.md`. Re-dispatch whichever has no report. Then fix RV3 material findings, run the fast gates (`pnpm typecheck`, `lint`, `format:check`, boundaries, `db:check`), commit Phase 3 locally, and follow X12 |
| Phase 4 | Designer **P4D** was running, read-only (S4-R1). **S4 resume (2026-11-02): it had left no output; re-dispatched fresh** | Brief `phase4/briefs/P4D.md`. Re-dispatch if `phase4/reports/P4D.md` is missing. Then freeze it, write briefs in the Phase 3 pattern (COMMON + U files) and dispatch after the Phase 3 commit |
| Containers | `pf-fix-pg`, `pg2`, `pg3` and `pf-fix-redis` were running (tmpfs) | After a reboot or cutoff: `docker start pf-fix-pg pf-fix-pg2 pf-fix-pg3 pf-fix-redis`. Never touch `pf-fix-pg4`, :5433 or `propfirm_postgres` |
| Graphify | Stale since Phase 2 edits | Refresh after the last commit of the session (AGENTS.md) |

Lean process in force (X10/X11, S4):

- Phase N+1's read-only designer starts during phase N's review (S4-R1).
- Each phase gets one combined fresh reviewer.
- The coordinator fixes trivial findings itself; a fresh fix agent handles the rest.
- One local commit per verified phase, then the X12 PR/CI/merge.

Next-chat starter prompt:

```text
You are the PV-ROLLING-MODEL-002 coordinator (Opus 5.5), continuing S4 under founder decisions X10 (all remaining phases in one chat), X11 (Sonnet 5.5 high subagents, at most 4 concurrent, a fresh one per task) and X12 (after each verified phase: push, PR to main, green CI, merge). Read docs/engineering/PV-ROLLING-MODEL-002-PROGRESS.md "RESUME POINT — S4 cutoff" first and resume exactly from it. Do not restart or repeat finished units. Restart the pf-fix-* containers if needed. Keep the process lean.
```

## Founder decisions for execution (2026-11-01, this program only)

These supersede the specification's single-agent clauses (§26 preamble, §29) and the global single-agent rule for this program only. Business rules D1–D17 and the D10/D18 handling in spec §28 are unchanged and authoritative.

| ID  | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| X1  | Unblock subagents and run the coordinator on Sonnet 5.5 at `xhigh`. One fresh chat per phase. Phases strictly sequential.                                                                                                                                                                                                                                                                                                                                                                                   |
| X2  | At most **3 concurrent** subagents; **4–5 distinct** subagents per phase (implementers first, then fresh reviewers). A reviewer never reviews changes it implemented.                                                                                                                                                                                                                                                                                                                                       |
| X3  | Work on local branch `feature/pv-rolling-model-002` with **one local commit per verified phase**. No push, PR, merge, GitHub write, staging environment or deployment.                                                                                                                                                                                                                                                                                                                                      |
| X4  | Branch base = `task/phase07-wip` rebased onto `main`, because the spec's baseline included that WIP and marks parts of it PRESERVE (challenge-outcome breach precedence, 0060 boundary release, stale-order rejection, Engine recovery). `task/phase07-wip` itself stays untouched at `4382da8`.                                                                                                                                                                                                            |
| X5  | (S1, 2026-11-01, supersedes X1's coordinator model) Coordinator runs on **Opus 5.5 extra high**; subagents run on **Sonnet 5.5 extra high**. The coordinator guides, checks and manages the subagents. Founder's words: "seee use sub agents main agent is opu 5.5 extra high sub ahents are sonnet 5..5 extra high opus job is to guide and check and manage the suba agents to dot he jibs without any problem".                                                                                          |
| X6  | (S1, 2026-11-01, supersedes X2's 4–5 per-phase limit) **No limit on the number of distinct subagents per phase**: every new task gets a new subagent. Still **at most 3 concurrent**. A reviewer still never reviews changes it implemented. Founder's words: "bro for new task new sub agents ok and u can use n number of no max limit of 5 in parallel u can use upto 3 sub agents ok".                                                                                                                  |
| X7  | (S1, 2026-11-01, supersedes the concurrency cap in X2/X6) Up to **4 concurrent** subagents, effective immediately. Founder's words: "parallel agents use upto 4 in one time use it now also".                                                                                                                                                                                                                                                                                                               |
| X8  | (S1, 2026-11-01) **0059/0060 were never run against any database outside this machine's disposable test containers.** Founder answer: "No, never". With agent A's evidence (dev DB 59 rows ending 0058; `propfirm_postgres` is an unrelated knex project; zero CI runs on the WIP branch; nothing deployed), spec §8.2 resolves to **branch B**: Phase 2 may replace the unshipped 0059/0060 drafts through a reviewed change, instead of stacking forward corrections on them. Recorded in `DECISIONS.md`. |
| X9  | (S1, 2026-11-01) **D-67 boundary-day Admin release is built inside this program.** Founder answer: "Build it in this program". It is rebuilt on the D1/D2 EOD-equity daily reference, not on 0059's max(balance, equity) trigger body, in the phase that replaces the daily reference. It has an Admin API/UI with re-auth and audit. The D-57 fail-closed hold stays meanwhile. The 0060 placeholder is replaced or superseded under X8. Recorded in `DECISIONS.md`.                                       |
| X10 | (S4, 2026-11-01, supersedes X1's "one fresh chat per phase") **Run all remaining phases continuously in one coordinator chat, with no stop for a new chat between phases.** Founder's words: "please complete the rooling model fully dotn go by phase by phase just complete it and chech it". Phases stay strictly sequential, and every phase is still verified before the next starts. One local commit per verified phase (X3) is kept as the cutoff checkpoint. Target: two 5-hour usage sessions on the founder's $20 plan. |
| X11 | (S4, 2026-11-01, supersedes X5's subagent effort) Subagents run on **Sonnet 5.5 at `high`** effort (Agent tool `model: "sonnet"`, `effort: "high"`). Founder's words: "use uprto 4 sub agents of sonnet 5.5 high". The cap of 4 concurrent and a fresh subagent per task are unchanged (X6/X7).                                                                                                                                                                                                                 |
| X12 | (S4, 2026-11-01, supersedes X3's "no push, PR or merge") **After each verified phase: push `feature/pv-rolling-model-002`, open a PR to `main`, wait for green CI (`ci.yml` + `security.yml`), then merge it** with a merge commit and keep the branch. Founder's words: "AFTER COMPELTETING EACH PHASE MERGE AND CI DO IT OK". The coordinator verified that it is safe before the first push. There are no deploy workflows. CI's database `propfirm_v2_test` passes the P2-R3/OI-1 guard. `origin/main` = local `main` `6681f19` is an ancestor of the branch. `main` has no branch protection (private repo, free plan). A red CI is fixed on the branch before merging; it is never bypassed. Other GitHub writes, such as the Dependabot PRs, stay suspended. Deployment stays prohibited. `~/.claude/CLAUDE.md` was updated to match. |

Global configuration changed in S0 to make X1 possible (founder approved):

- `~/.claude/settings.json`: removed `permissions.deny: [Agent, Task]` and `env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`; `model` `opus` → `claude-sonnet-5-5`; `modelSettings.claude-sonnet-5-5.effortLevel` `high` → `xhigh`. Global `effortLevel` stays `xhigh`. **Revert after the program if desired.**
- `~/.claude/CLAUDE.md`: added a PV-ROLLING-MODEL-002-only exception for coordinator + ≤3 concurrent subagents, and for this local branch with per-phase local commits.

## Phase register

| Phase | Title (spec §26)                                             | Status       | Local commit                      | Notes                                                                                                               |
| ----- | ------------------------------------------------------------ | ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1     | Rebaseline, approve boundaries and decision records          | **verified** | Phase 1 commit (parent `15e4b1d`) | S1 implementation, S2 review/fix/commit. Reviews R2 and R13 ACCEPT WITH FIXES; all fixed except R13-15 (to Phase 2) |
| 2     | Additive schema and immutable authority contracts            | **verified; merged** (PR #87 → `4b55cf7`, CI green) | `c976f57` + F2 `be41ef8` | S3/S4. Fast gates pass: typecheck, lint, format, boundaries, `db:check`. 0061 sha256 `763c33f3…870d` = RV2-reviewed |
| 3     | Shared deadlines, activity and lifecycle transition owner    | **verified; committed locally** (S4 resume); X12 PR next | Phase 3 commit (parent `be41ef8`) | RV3 ACCEPT (0 material). Fast gates pass |
| 4     | Durable Engine cancellation/liquidation recovery             | pending      | —                                 |                                                                                                                     |
| 5     | Rolling incoming billing, coupons and accounting             | pending      | —                                 | D10 Admin configuration surface                                                                                     |
| 6     | Immediate qualification, Two-Step and paid Funded activation | pending      | —                                 |                                                                                                                     |
| 7     | Daily payout, full/partial settlement and Admin Proceed      | pending      | —                                 |                                                                                                                     |
| 8     | Trader/Admin/Support contracts and dual timer interfaces     | pending      | —                                 | D10 + D18 Admin editors                                                                                             |
| 9     | Populated adoption rehearsal and sole-owner cutover          | pending      | —                                 | D16 dev migration                                                                                                   |
| 10    | Remove obsolete executable code and contract schema          | pending      | —                                 |                                                                                                                     |
| 11    | Replace policy documentation and operational handoff         | pending      | —                                 |                                                                                                                     |
| 12    | Final integrated verification and review-only delivery       | pending      | —                                 | Plus fresh integrated cross-phase review                                                                            |

Status vocabulary: pending → implementing → reviewing → fixing → verified, or blocked.

## Baseline evidence (S0, 2026-11-01)

### Rebased WIP commits on this branch

| New SHA   | Original (task/phase07-wip) subject                                                                             |
| --------- | --------------------------------------------------------------------------------------------------------------- |
| `f8b0328` | wip(realtime): revalidate trader sessions on the realtime socket [R-08]                                         |
| `3573fe5` | wip(risk): daily reference from max(balance, equity) at 00:00 UTC [FI-01] — **D1 supersedes the max reference** |
| `28cb4b2` | wip(challenges): breach wins at the floor and completion fails closed [FI-02]                                   |
| `af08a5c` | wip(engine): supervise the process, reject stale accepted orders, harden compose [R-01]                         |
| `db7f3eb` | wip(observability): measure breach latency with a shared histogram [FI-03]                                      |
| `15e4b1d` | wip(phase07): shared wiring, decisions D-56..D-72 and migration placeholders                                    |

Rebase of 6 commits onto `6681f19` completed with no conflicts. The WIP is Prop Venturas fix-program Phase 07 at roughly 37% and has **not** been independently accepted; Phase 1 must record its acceptance status and which parts this program relies on.

### Migration state

- Branch journal `packages/database/src/migrations/meta/_journal.json`: 61 entries, idx 0–60 contiguous, `when` strictly increasing; last three `0058_one_step_only`, `0059_daily_reference_max_balance_equity`, `0060_boundary_day_admin_release`.
- Dev DB `propfirm_v2` (container `propfirm-v2-postgres`, `localhost:5433`), read-only query of `drizzle.__drizzle_migrations`: **59 rows, newest hash `2686e722…` = sha256 of `0058_one_step_only.sql`**. So 0059 and 0060 are **not applied in this dev DB**.
- S0 had not yet checked container `propfirm_postgres` or any CI/other environment. Phase 1 has since checked them: `propfirm_postgres` is a separate earlier `prop` compose project (knex, no drizzle table, no Prop Venturas schema), and the WIP has zero CI runs (BASELINE §5). The founder attested in X8 that no other database was migrated, so spec §8.2 resolves to branch B.
- **`0060_boundary_day_admin_release.sql` on this branch is a placeholder**: its whole content is `-- Phase 07 placeholder (owner per output/phase07-handoff/CONTRACT.md). Replace this content; keep the filename.` followed by `SELECT 1;`. It is journaled, so any `migrate` run would record it as applied. **It must never run against the dev DB or any non-isolated database until its real content replaces it.** The spec's "PRESERVE 0060 boundary-release safety" refers to work that is not yet written. Its intended content is in the ignored local handoffs under `output/phase07-handoff/` (`CONTRACT.md`, `TASKS.md` "PAUSE 2", agent handoffs `B1.md`–`B8.md`).
- No migration has been generated, edited or applied by this program.

### Test infrastructure pointers (from earlier fix-program sessions; verify before use)

- Disposable PostgreSQL containers `pf-fix-pg`/`pg2`/`pg3` on `:55432`–`:55434` and `pf-fix-redis` on `:56380` (tmpfs, fsync off; re-initialized empty after a reboot via `docker start`). Integration tests need the CI environment from `output/phase06-handoff/test-env.sh`. Isolated-DB helper: `packages/database/src/test-utils/isolated-test-database.ts`.
- Local CI runner: per group `DATABASE_URL=<pg> node scripts/ci/tests.mjs run <group> <dir>`, then `aggregate <dir>`. Run integration groups in two waves, never alongside image builds or semgrep. Adding migrations or tests changes the pinned counts in `scripts/ci/tests.mjs` and `scripts/ci/verification.test.mjs`.
- Known hazard: parallel agents editing shared module files (`app.module.ts`, `payouts.module.ts`) silently dropped each other's lines twice. The coordinator must give shared files to one owner and diff them after every parallel wave.

### Specification path inventory

Of 293 backticked repository paths in the spec: 245 exist on `main`, 4 existed only on the WIP and are now present on this branch (`0059`, `0060`, `daily-reference-max-balance-equity.integration.test.ts`, `packages/shared/src/challenge-outcome/index.ts`), 44 exist on neither (expected PROPOSED destinations — Phase 1 must confirm each is labelled PROPOSED in the spec).

### Checks run

| Check                | Result                | Evidence                                                        |
| -------------------- | --------------------- | --------------------------------------------------------------- |
| `npm run typecheck`  | PASS, 20/20 tasks     | Session scratchpad log (ephemeral); re-run in Phase 1 if needed |
| Journal ordering     | PASS                  | Python check above                                              |
| Dev DB applied chain | 59 applied, ends 0058 | Read-only psql via `docker exec propfirm-v2-postgres`           |

### Checks not run

Lint; unit tests; integration tests (including the WIP's own new tests after rebase); Engine Go tests; frontend build; security tests; Graphify validation beyond the S0 refresh. None of these may be assumed passing.

## D10 and D18 status

- **D10** (Admin-configurable discount type/value/cap/dates/product/category eligibility, audited versioned draft/preview/activate): not implemented. No numeric default may be invented.
- **D18** (category rules for multiweek first-purchase allocation, first Funded activation category, reactivation renewal-count contribution): deferred by the founder. Build the customizable versioned Admin editor; leave values unset; gate only affected cases. No defaults.

## Subagent operating model

Coordinator duties: read the spec, repository instructions and this file; split the phase into independent units with explicit scope, file ownership, dependencies and acceptance criteria; run ≤3 subagents concurrently; serialize overlapping edits; integrate; run the phase's checks; launch fresh reviewers; fix and re-review material findings; update this file; make the phase's local commit; refresh Graphify; write the next-phase handoff.

Reviewer roles (fresh agents, tailored per phase):

1. **R1** Business rules, financial correctness, database integrity and concurrency.
2. **R2** Backend, Engine, Worker, security and recovery behavior.
3. **R3** Frontend, accessibility, API integration, legacy removal and acceptance coverage.

Every subagent brief must state: the phase and its spec sections; the files it owns, and the files it must not touch; the acceptance criteria and V-IDs; the commands to run; and these prohibitions: no edits to this progress file, no commits, staging, branch switches, resets, stashes, pushes or deployments, no migration application outside isolated test DBs, no weakening of tests or guards, no invented D10/D18 defaults, and no old-brand names: new code, files, identifiers and docs say "Prop Venturas" / `prop_venturas` / `prop-venturas`. The only exceptions are immutable applied migrations 0020–0057, `.gitleaksignore` fingerprints and the rename test's fixture string. Agents report back changed files, checks run with results, and open risks.

## Assignments and review log

_S0 ran on Opus 5.5 without subagents: the Agent tool was denied at session start._

### Phase 1 (S1)

| Agent | Role                                                                                                                                                                                                   | Model / effort | Owns (write)                                                                                                                                                                                                                                               | Status                                                                                                                                                                                                                                                  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A     | Implementer — baseline and WIP evidence (next actions 2–4)                                                                                                                                             | sonnet / xhigh | `docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md` (new); may start and stop disposable `pf-fix-*` containers                                                                                                                                             | **done; coordinator spot-verified** (Prettier pass, 0060 sha256, empty CI run list, containers Exited, no credentials in doc)                                                                                                                           |
| B     | Implementer — decisions, standards and traceability (next actions 5–6)                                                                                                                                 | sonnet / xhigh | `DECISIONS.md` (append only); `.agents/rules/prop-venturas-standards.md`; `.agents/skills/prop-venturas-{risk-management,documentation}/SKILL.md`; `docs/engineering/PV-ROLLING-MODEL-002-TRACEABILITY.md` (new); minimal PROPOSED-label fixes in the spec | **done** (report `reports/B.md`): D-73 register, D-74 supersession, D-75 X1–X7. Resumed to append X8/X9 entries and update TRACEABILITY §f. If resuming after a cutoff, check the `DECISIONS.md` tail for them.                                         |
| R2    | Fresh reviewer — A's BASELINE.md and C's gates: facts, placeholders, applied chain, independent test re-run sample on `pf-fix-pg`, command safety, secrets                                             | sonnet / xhigh | Read-only; writes `output/pv-rolling-model-002/phase1/reviews/R2.md`, `reports/R2.md`                                                                                                                                                                      | S1 agent died before any output; S2 re-dispatched a fresh R2 (brief `briefs/R2.md`). **Done: ACCEPT WITH FIXES**, 0 Blocker/Major, 4 Minor + 2 Nit; ~60 claims verified; independent re-run on `pf-fix-pg` matched A (4/4, 10/10); C's gates reproduced |
| R13   | Fresh reviewer, R1 and R3 combined to save founder limits: B's DECISIONS/standards/skills/TRACEABILITY and the spec whitespace edit; decision fidelity, supersession, CI pins, path inventory, hygiene | sonnet / xhigh | Read-only; writes `output/pv-rolling-model-002/phase1/reviews/R13.md`, `reports/R13.md`                                                                                                                                                                    | S1 agent died before any output; S2 re-dispatched a fresh R13 (brief `briefs/R13.md`). **Done: ACCEPT WITH FIXES**, 0 Blocker, 2 Major, 7 Minor, 7 Nit; both pending rulings accepted (D-63 label corrected)                                            |
| C     | Baseline gates — boundaries, lint, unit suites, `db:check`, format check, build (no DB); added under X7                                                                                                | sonnet / xhigh | No repo files; report `output/pv-rolling-model-002/phase1/reports/C.md`                                                                                                                                                                                    | **done; coordinator-verified**                                                                                                                                                                                                                          |
| D     | Read-only Phase 2 readiness / change-impact analysis for the Phase 2 handoff; added under X7                                                                                                           | sonnet / xhigh | No repo files; report `reports/D.md`, full analysis `agentD/phase2-readiness.md`                                                                                                                                                                           | **done** (questions Q1–Q13 carried into the Phase 2 handoff)                                                                                                                                                                                            |
| F13   | Fix agent for R13 findings (except R13-13 coordinator-owned, R13-15 deferred to Phase 2)                                                                                                               | sonnet / xhigh | `DECISIONS.md` D-73..D-77 block, TRACEABILITY, standards, two skills                                                                                                                                                                                       | **done; coordinator-verified** (14 findings applied, none refuted; DECISIONS +122/−0 with HEAD prefix byte-identical; Prettier, `diff --check`, old-brand grep clean)                                                                                   |
| F2    | Fix agent for R2 findings in BASELINE                                                                                                                                                                  | sonnet / xhigh | `docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md`                                                                                                                                                                                                        | **done; coordinator-verified** (R2-01..R2-06 applied, none refuted; Prettier pass; 11 tables / 112 rows with consistent cells; read-only `docker inspect` only, to date pg2/pg3)                                                                        |

Planned reviewers after A and B: R1 (business rules, financial, database and migration-state evidence), R2 (backend/Engine/Worker WIP claims, test evidence, command safety, secrets), R3 (traceability, manifest and acceptance coverage, documentation quality, legacy and old-brand checks). Under X6 every new task gets a new subagent, with at most 3 running at once. A fix round goes to a fresh fix agent, or to the original implementer when its context is essential. Re-review goes to the reviewer that raised the finding, or to a fresh reviewer. No agent reviews its own changes.

Coordinator rulings (S1):

- Ruling: payout splits in `.agents/rules/prop-venturas-standards.md` and `docs/00-START-HERE.md` say six tiers 50/60/70/80/90/100, but source `apps/api/src/modules/payouts/domain/payout-policy.ts:22` has 60/70/80/90/100 and spec §4.5 says 60/70/80/90/100/100. B verifies against the P0-BR-002 report, then reconciles the standards file and the two skills to source and spec. `00-START-HERE.md` is left to Phase 11 (§23) — wrong if P0-BR-002 really approved 50% first, in which case B reports a conflict instead.
- Ruling: Phase 1 evidence goes in two new records (BASELINE and TRACEABILITY) owned by separate agents, rather than one file — this avoids parallel edits to a shared file. They record evidence and mappings and must not restate spec policy.
- Ruling: `~/.claude/skills/prop-venturas-*` copies sit outside the repo. Phase 1 does not resync them; any drift is reported to the founder.
- Ruling (**confirmed by R13 in S2**): B's payout-split correction is accepted. P0-BR-002 (2026-10-11) did implement 50% first, but founder D-06 (2026-10-23, verbatim) "payout starts from 60 percentage to 100", source, tests, the P0-BIZ-001 report and spec §4.5 all agree on 60-first. That is a later founder decision, not a conflict. Standards and the doc skill now say 60/70/80/90/100 and name the supersession. If this is wrong, only those 2 lines need reverting.
- Ruling (**confirmed by R13 in S2**, label corrected by F13: D-63 is not superseded at all, it only ever decided competitions): D-63's competition scope stays unchanged, because spec §7.1 puts COMPETITION outside the new model. Whether competitions should also move to EOD-equity is an open founder question for the phase that replaces the daily reference (Phase 6). It does not block Phase 1.
- Ruling: B's whitespace-only Prettier re-alignment of spec table lines 963, 964 and 977 is accepted. The S0 §22 edit had left the spec failing Prettier, and the content is identical modulo padding (backup `output/pv-rolling-model-002/phase1/agentB/spec.before-prettier.md`).
- Ruling: R1 and R3 are merged into one fresh reviewer, R13, because the founder warned that usage limits are close (2026-11-01). The review covers both role checklists.
- Ruling (S2): all R2 and R13 findings are fixed before the Phase 1 commit, except R13-15. R13-15 is the spec §22 inventory missing `prop_venturas_coupon_reservation_guard` and `prop_venturas_risk_now`, a pre-existing gap that goes to Phase 2. The coordinator fixed R13-13 (X5/X6 quotes) and the progress-file half of R2-06 in this file.
- Ruling (S2): re-review of the fixes is done by the coordinator's diff check against each finding's replacement text, not by another reviewer round. The fixes are doc-text corrections with replacement text supplied by the reviewers, and the founder asked to finish Phase 1 within the usage limits. Phase 12's integrated cross-phase review re-covers these records.

### Phase 2 (S3)

Handoff folder: `output/pv-rolling-model-002/phase2/` (`briefs/`, `reports/`, `reviews/`, `design/`, `agent<U>/checkpoint.md`). Concurrency cap 4 (X7, `~/.claude/CLAUDE.md` updated in S3).

Coordinator rulings (S3, 2026-11-01). They resolve agent D's Q1–Q13 and the 0059/0060 disposition under branch B. None is business policy, so none was put to the founder.

- **P2-R1 (0059, branch B).** Phase 2 leaves the 0059 bytes unchanged. The reviewed in-place replacement that X8/D-76 permit is authored in Phase 6, together with the D1–D3 rule version, `guard_daily_risk_evidence`, capture payloads, source fallback modes and tests (spec §8.3 "reconcile … together", §22.1). Replacing it now would mean writing Phase 6 policy and breaking WIP risk code that reads rule version 4. Until Phase 6, 0059 is an unshipped draft in the chain, and test pins follow the chain as it is (rule version 4).
- **P2-R2 (0060).** The `SELECT 1` placeholder stays through Phase 2. Phase 6 replaces its content with the D-77 boundary-day release schema on the EOD-equity reference, keeping the filename and ordinal. The Admin API/UI is Phase 8.
- **P2-R3 (migration safeguard).** Phase 2 adds a migration-runner refusal. `apply` fails with `UNSHIPPED_DRAFT_MIGRATION` when `APP_ENV` is not `test` and the journal contains a tag on the unshipped-draft list (0059, 0060). Isolated test databases are unaffected. Phase 6 removes each entry only when that migration's reviewed content lands. This enforces X8 in code instead of by convention.
- **P2-R4 (one migration).** One hand-written forward migration, idx 61, `when` 1793611200000 (the +1 day 09:20 UTC convention), in the 0048 style, without `db:generate`. It is strictly additive: new tables with their own guard functions, triggers, indexes and REVOKEs. No ALTER, DROP or UPDATE touches any existing object or row. Committed phase migrations are frozen; later phases add their own.
- **Q1:** `evaluation_qualifications` is created in Phase 2 as an inert table with guards. Phase 6 writes it.
- **Q2:** "payable" means the §8.1 payout settlement and Proceed evidence. "Adoption" means an immutable lifecycle adoption/mapping table that stays empty until Phase 9 (D16). Affiliate payables and withdrawals belong to Phase 5.
- **Q3:** `trade_executions_close_reason_check` is widened in Phase 4, together with the first writer that needs it.
- **Q4:** the §8.3 affiliate, price, discount, category and withdrawal tables belong to Phase 5.
- **Q5:** Phase 2 does not touch `weekly_affiliate_commissions` or its CHECK. The old-versus-new table choice is Phase 5's.
- **Q6:** no backfill. Tables ship empty and inert. The populated-upgrade test proves that old rows and old object definitions are unchanged and the new tables are still empty.
- **Q7:** the contracts go in a new `packages/contracts/src/account-lifecycle/` module with package export `./account-lifecycle`. `packages/contracts/src/api/index.ts` stays unchanged: it holds only the response envelope, despite the spec §26 Phase 2 file list.
- **Q8:** the mapping is a separate table, not a `trading_accounts` column (no money-row UPDATE, no day-fence trigger). Qualification uses two tables in one schema file: an immutable snapshot and an append-only reconciliation progression.
- **Q9:** count pins get literal updates; journal-derived assertions are not substituted.
- **Q10:** "permission checks" means catalog ACL assertions (no PUBLIC EXECUTE on new guard functions; PUBLIC UPDATE/DELETE/TRUNCATE revoked where the table is append-only) plus trigger refusals. No role fixture is invented.
- **Q12:** the outbox envelope fields (operation, aggregate version, correlation, schema version) are defined in the contracts module and carried in `payload`. `outbox_messages` is unchanged.
- **Q13:** the new tables hold no direct personal data (UUIDs, instants, codes) and are not added to the privacy export in Phase 2; Phase 8 revisits this with the trader read API. The designer must confirm that no new FK can block `erase_data_subject`.
- **Inherited debts:** split between U5 (lint, Prettier, Engine `test:integration` selector, the `monitoring.md` alert) and U4 (all migration-count, table-count and rule-version pins, plus CI counts).
- **R13-15** stays deferred, because Phase 2 touches no §22 guard: the coupon guard goes to Phase 5 and `prop_venturas_risk_now` to Phase 6.

| Unit | Role | Model / effort | Owns (write) | Status |
| --- | --- | --- | --- | --- |
| U0 | Design freeze (read-only designer) | sonnet / xhigh | `output/pv-rolling-model-002/phase2/design/DESIGN.md` only | **done; coordinator-frozen**. 10 sections, about 3,500 lines: 11 tables (154 columns, 71 CHECK, 13 UNIQUE, 29 FK), migration `0061_account_lifecycle_foundation` (105 statements), 16 guard functions (G1–G16, 164 G-rules), 23 triggers, 117 K-rules, TS mirror of 10 files, contracts module, runner guard and a 302-case test plan. Coordinator checks: every ALTER and trigger targets only new tables; no expiry-mirror column; DB time is `prop_venturas_risk_now()`; activity rules match spec §4.3/§11; erasure is unaffected. Open-issue rulings: **OI-1** accepted, plus a test-env `_test` database-name requirement in the CLI guard; **OI-2** the `weekly_subscriptions.paid_through` index is deferred to Phase 3 (sweeper owner); **OI-3** the DTO keeps `reason` and `reasons`. Handoff notes N1–N7 (DESIGN §10) bind later phases. Among them, N2: Phase 4 widens `trade_executions_close_reason_check` and writes `provider_reference` = `close_command_id` before any SETTLED attempt |
| U5 | Inherited WIP debts: 2 lint errors, 7 Prettier files, Engine integration selector, monitoring alert | sonnet / xhigh | The 7 Prettier files, the 2 lint lines, `apps/engine/package.json` `test:integration`, `ops/alerts.yml`, `ops/alerts.test.yml` | **done; coordinator-verified**. Formatting-only diffs (checked); typed generics fix both lint errors; 4 Engine integration files added to the selector, Engine integration 19 files 390/390 on `pf-fix-pg`; `BreachDisableLatencyHigh` and 2 promtool tests added (metric exists, `engine-metrics.ts`), `check-rules.sh` passes 15 rules; `pnpm lint`, `format:check`, boundaries and typechecks pass. Findings: `scripts/observability/check-rules.test.mjs:13` pins 12 rules, already stale on main (14), now 15, so it goes to U4; `monitoring.md:86` points to a `RUNBOOK.md` section that does not exist, so it goes to U6 |
| U1 | Migration SQL, journal, P2-R3 runner guard (+OI-1), migrate unit and scope tests | sonnet / xhigh → high (S4) | `0061_account_lifecycle_foundation.sql`, `meta/_journal.json`, `migrations/migrate.ts`, `migrations/cli.ts`, `migrations/migrate.test.ts` | **done; coordinator-verified (S4)**. 105 statements, 0 DROP/UPDATE/DELETE, no ALTER on an existing table. Journal idx 61 `when` 1793611200000. `migrate.test.ts` 69/69. Applied on `pf-fix-pg2`: 62 history rows, 165 tables; re-apply is a no-op. 79 rollback probes pass. Refusal reasons `APP_ENV_NOT_TEST` and `TEST_DATABASE_NAME_REQUIRED`. **DEV-1 accepted:** F5 skips the Proceed-proof tag for SYSTEM releases, so G5.7's CHECK K3.5 refusal is reachable (the §4.1 rule table wins over the body). The SYSTEM payout-hold release is still refused |
| U2 | TypeScript schema mirror, barrels, contracts module and parity unit tests | sonnet / xhigh → high (S4) | 10 new schema files, sub-barrels (append-only), `packages/contracts/src/account-lifecycle/*`, contracts `package.json`/`src/index.ts`, 2 unit tests | **done; coordinator-verified (S4)**. Barrels and contracts are add-only (+4/+4/+5/+10/+14/+7, −0). 10 schema files. Contracts unit test 29/29; parity test 34. DEV-1 (deadline ≥ activatedAt refine, required by design §6.4 case 6), DEV-2 (Prettier wrap), DEV-3 (helper type). CI must build contracts before the database unit tests (U4) |
| U3a | DB tests from the design (not from the SQL): files 1–3 (schema/catalog/ACL/parity S1–S14, populated upgrade P1–P7, core guards K1–K4/G1–G6) | sonnet / xhigh → high (S4) | `account-lifecycle-{schema,upgrade,core-guards}.integration.test.ts` | **done; coordinator-verified (S4)**. 14 + 7 + 110 = 131 tests, run twice on `pf-fix-pg3`, both 131/131. No S or D mismatch. No skip, todo or only. Every in-scope ID has one case. Limitations are in `reports/U3a.md`, among them `DISABLE TRIGGER USER` for CHECKs that a guard pre-empts, which the design allows on disposable DBs |
| U3b | DB tests from the design: files 4–5 (liquidation K5–K6/G7–G10; qualification and payout K7–K11/G11–G16, G5.6/G5.7) | sonnet / xhigh → high (S4) | `account-liquidation-guards.integration.test.ts`, `evaluation-qualification-payout-guards.integration.test.ts` | **done; coordinator-verified (S4)**. 68 + 106 = 174 tests, run twice on `pf-fix-pg`, both 174/174. No mismatch. No skip, todo or only. G10.5's positive path runs in a rolled-back sandbox that drops one CHECK: Phase 4 deletes `ALLOW_CAUSE_CLOSE_REASON` when it widens `trade_executions_close_reason_check` (N2). G5.7 asserts U1 DEV-1 |
| U6 | `RUNBOOK.md` "Breach disable latency high" section, derived only from the existing alert, metric and docs | sonnet / xhigh | `RUNBOOK.md` only | **done; coordinator-verified**. `## Breach disable latency high` added after Engine outage, +33/−0 lines, in the Symptom/Check/Action/Verify/Escalate format. The coordinator spot-checked the cited port, Grafana panels, log event and pool setting. No invented procedure (gaps say "escalate per Conventions"); no manual account writes. Prettier and `diff --check` pass. The commands were not executed (no Docker) |
| U4 | Pins and CI counts | sonnet / high (S4) | Count-pinning tests (design §9), `scripts/ci/tests.mjs`, `scripts/ci/verification.test.mjs`, `scripts/observability/check-rules.test.mjs` rule-count pin | **done; coordinator-verified (S4)**. Pins: 18 files go from 59→62 migrations and 154→165 tables; 11 table names inserted; NUMERIC_EXCEPTIONS 34→39; rules 12→15; rule-version pins 3→4 only where a run failed. EXTRA-1: the rename test compares sources on a chain cut at 0057 (0059 redefines `guard_daily_risk_evidence`), with no assertion weakened. CI pins were measured with the repo runner: units 2992→3481, integration 1560→1947, file coverage 358/358. `database-integration` group 697/697. **Disclosure:** a `vitest list --json` slip overwrote 2 tracked test files; both were restored from HEAD, and the coordinator confirmed they are clean. Inherited WIP failures it left open: `api-read-surfaces` 1 test, `p0-004b` 8/38. These go to F2 |
| F2 | Inherited WIP test failures plus local CI pre-flight | sonnet / high (S4) | the 2 failing test files only | **done; coordinator-verified (S4)**. All 9 failures are class W (intended WIP behaviour, stale fixtures); none is B or U, and no assertion was removed. `api-read-surfaces`: snapshot `consistencyPercent` 35 (D-73) and a pinned read clock, 2/2. `p0-004b`: the evaluation instant is aligned with the seeded daily rows; production returns the typed `CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE`, and the 500 came from the test's own HTTP shim. Rule v4 per P2-R1, 38/38. Pre-flight on `pf-fix-pg2`: supporting, backend, web-1/2, api-integration-1/2, lifecycle and news-recovery all PASS. engine-integration is 390 at HEAD. Pins unchanged |
| RV2 | Combined fresh reviewer (R1 + R2 + R3 checklists) for all of Phase 2 | sonnet / high (S4) | Read-only; `reviews/RV2.md`, `reports/RV2.md`; may use `pf-fix-pg2` | **done: ACCEPT WITH FIXES**. Findings: 0 Blocker, 1 Major, 3 Minor, 2 Nit, and no 0061 defect. Reviewed 0061 sha256 `763c33f3…870d`. About 175 G-rules and 108 K-rules compared with the SQL, all matching. U1 DEV-1 accepted on the merits |

Phase 2 review rulings (S4 coordinator):

- **RV2-1 (Major) fixed by the coordinator**, a 7-line mechanical rename. The OI-1 `_test` name check refused the local security/perf stack (`pf_sec`), so the database is renamed to `pf_sec_test`, and the user `pf_sec` is unchanged. Files: `security-tests/stack.mjs` (psql `-d`, `POSTGRES_DB`, `pg_isready -d`, URL), `perf/run.mjs` `pgDatabase`, the `tools/test-harness/seed/cli.ts` comment and `perf/README.md`. The containers are `--rm`, so `POSTGRES_DB` re-initializes on every run. Historical evidence (`FIX_PROGRESS.md`, `backup-restore.md`) and the non-connecting `seed.test.ts` fixture are unchanged. Prettier and `diff --check` pass. Coordinator diff check against the finding, as in S2.
- **RV2-2 (Minor) deferred to Phase 9.** Cutover and deploy rehearsal set a `lock_timeout` when applying 0061's FKs to hot tables. 0061 itself is not edited.
- **RV2-3 (Minor) goes to Phase 3.** The writer lock-order helper (parents, then the lifecycle row `FOR UPDATE`, then children) and its concurrency tests.
- **RV2-4 (Minor)** is U4's in-flight scope.
- **RV2-5 and RV2-6 (Nit):** no action.

### Phase 3 (S4)

Phase 4 designer P4D was dispatched under S4-R1 (read-only, brief `phase4/briefs/P4D.md`).

Handoff folder: `output/pv-rolling-model-002/phase3/`. Briefs: `briefs/COMMON.md` plus `briefs/U1.md`–`U4.md`. Under S4-R1, no repository file is written for Phase 3 before the Phase 2 commit.

- **P3D design freeze: done; coordinator-frozen (S4).** `design/DESIGN.md`, 509 lines, read-only. Its content:
  - **No migration.** The contingent 0062 index is not adopted.
  - **Three inertness layers, no flag** (spec §25): an empty `account_lifecycle_accounts` data gate, an unregistered module and Worker with static guard tests that Phase 9 deletes, and the Phase 2 OPEN-only guards.
  - **Lock order:** `trading_accounts` → funded → instance → `users` → `account_lifecycles` → `weekly_subscriptions` → children. RV2-3 is covered.
  - **N3 key:** the DB text of the expired `paid_through`.
  - **N4:** a shared legacy row is `UNRESOLVED`.
- **Rulings:** OI-1..OI-11 accepted as recommended. None is business policy.
- **Handoffs to later phases:**
  - Phase 4 wires `RISK_BREACH` into the live risk path (OI-2).
  - Phase 5 drops or replaces `weekly_subscriptions_calendar_check` and the coverage reader (OI-3). It revisits the `paid_through` index (OI-4). Every `paid_through` writer takes the lifecycle lock first, through `lockBillingSubscription` (OI-9).
  - Phases 5/9 resolve shared legacy rows, and Phase 9 adoption refuses a shared row (OI-5).
  - Phases 8/9 own the outbox consumer (OI-7).
  - Phase 9 owns the `trading_accounts.status` projection (OI-1).

| Unit | Role | Owns (write) | Container | Status |
| --- | --- | --- | --- | --- |
| U1 | Rolling arithmetic and lifecycle authority (first) | `shared/src/time/rolling-subscription*`, `time/index.ts`, `operations/account-lifecycle-authority*`, `operations/index.ts`, `subscription-authority.ts`, `market-session-authority.ts` | (pf-fix-pg3 smoke only) | **done; coordinator-verified (S4)**. Unit tests: rolling-subscription 77/77, authority 62/62. Edits to existing files are add-only (+27/−0): the lifecycle lock in `lockBillingSubscription` (OI-8) and the ENTRY gate in `assertExposureEntitlement`, both inert without a mapping. Accepted: DEV-1 (`listDueLifecycles` runs each query at the full limit, merges and slices, so the `more` flag stays correct) and DEV-2 (a version-conflict re-read throws `40001`). `ACTIVE_HOLD` reuses `ACCOUNT_NOT_ACTIVE` |
| U2 | DB integration and race tests from the design | `packages/database/src/rolling-lifecycle.integration.test.ts` | pf-fix-pg | **done; coordinator-verified (S4)**. 64/64 on every logged run. No mismatch or deviation. Covers V01-DB, V10 a–e, V11, V12, V13, V14 (10 rows), V15 a–e and V16 a–d, plus V32 a–c, the gate matrix and an RV2-3 lock-order deadlock stress. Regressions: Phase 2 guards + `financial-persistence` 199/199, billing 55/55. Phase 5 handoff: a funded-only `weekly_subscriptions` row cannot be updated (`SUBSCRIPTION_FUNDED_MISMATCH` snapshot guard); fix it together with OI-3 |
| U3 | Engine hooks plus 3 integration files | 3 Engine `postgres-*-persistence.ts` files and their tests | pf-fix-pg3 | **done; coordinator-verified (S4)**. The three files run 133/133 twice (+20 tests). Engine `test:integration` 410/410 (= U4 pin 390 + 20). Engine unit 793/793. Regressions 60/60. The close persistence has 0 removed lines, so the funded 30-day update is untouched. The execution persistence was refactored (+193/−131) to put the fill in a savepoint; RV3 is asked to scrutinize it. No DEV. Risks: FRIDAY/NEWS no-activity is covered only by the unit classifier, and the `triggerPending` gate comes after `assertAccountDayWrite` |
| RV3 | Combined fresh reviewer for Phase 3 (inertness first) | Read-only; `reviews/RV3.md`, `reports/RV3.md` | pf-fix-pg (optional) | **done (S4 resume, 2026-11-02): ACCEPT**, 0 blocker / 0 major / 3 minor / 2 nit, none material. Reran: shared 77/77 (TZ=America/New_York), authority 62/62, `rolling-lifecycle.integration` 64/64, Engine 3 files 133/133, API 42/42, Worker 35/35. Inertness: execution diff is the gate, the CLEAR savepoint, the activity call and the post-commit throw, with all SQL strings unchanged. Deferred: RV3-1 (second gate PK read in `assertExposureEntitlement`, accepted by DESIGN §3.10) → Phase 9/10; RV3-2 (non-Engine `assertExposureEntitlement` callers roll back a gate terminalization, mapped accounts only) → Phase 9; RV3-4 (missing row reported ALREADY_TERMINAL) and RV3-5 (`waitForLockWait` not pid-specific) → nits, Phase 9/10. **RV3-3 fixed by the coordinator**: `withLifecycleSavepoint` swallows a failing ROLLBACK/RELEASE so the original error surfaces; authority 62/62 after. RV3 could not see the CI pins; the coordinator checks them. Coordinator old-brand scan of all 29 Phase 3 files: 0 hits |
| U4 | Staged API module, Worker, account-operations gate, CI pins (last) | `apps/api/src/modules/account-lifecycle/*`, account-operations service and tests, Worker lifecycle files, 2 static guards, `scripts/ci/*` | pf-fix-pg2 | **done; coordinator-verified (S4 resume, 2026-11-02)**. No DEV. Pins (measured): shared 235→312, database 206→268, api 890→926, worker 58→93, database-integration 697→761, api-integration 784→788, engine-integration 390→410; totals units 3481→3691, integration 1947→2035 (coordinator re-summed). Full runs: api 926, worker 93, database 268, shared 312, database-integration 761; `account-operations.integration` 8/8; `checkFileCoverage` OK (367 files). Base pins api-integration 784 and engine-integration 390 were trusted, not rerun; CI confirms. Coordinator fast gates on the full tree: typecheck, lint, format:check, boundaries, `db:check`, `verification.test.mjs`, `git diff --check` all PASS |

## Outstanding duties and recovery concerns

- Prop Venturas fix-program Phase 07 WIP is now embedded in this branch. Coordinate later with the Prop Venturas fix program: `task/phase07-wip` is stale relative to this branch and must not be rebased and merged separately without reconciling against it.
- WIP commit `15e4b1d` added migration placeholders: 0060 is confirmed to be `SELECT 1` (see Migration state). **Resolved in Phase 1:** 0060 is the only code-present placeholder (BASELINE §4, confirmed by R2). The founder chose to build D-67 in this program (X9) and to treat 0059/0060 as replaceable unshipped drafts (X8). See the Phase 2 handoff.
- FI-01's `EOD_MAX_BALANCE_EQUITY` behavior is superseded by D1/D2. Under X8/D-76 the unshipped 0059 draft may be replaced in Phase 2. The D1–D3 replacement content is Phase 6 policy.

## Next actions (Phase 1) — all done (S1 + S2)

1. Confirm root, branch, HEAD `15e4b1d`, and that the only working-tree changes are this file and the S0 §22 brand correction in the spec.
2. Record the WIP's acceptance status and which WIP parts the spec relies on (§2, §21 PRESERVE rows), using `output/phase07-handoff/` (TASKS.md, CONTRACT.md, B-agent handoffs) and `DECISIONS.md` D-56..D-72. List every placeholder, starting with 0060.
3. Read-only applied-chain evidence for `propfirm_postgres` and any other relevant environment, then pick the §8.2 branch (A/B/C) candidate for Phase 2.
4. Re-run targeted WIP tests after the rebase, using the repository's isolated test-DB safeguards.
5. Record D1–D17, the 6%/6% targets, 35% consistency, origin-specific fees and the 8 affiliate tiers in `DECISIONS.md` and reconcile `.agents/rules/prop-venturas-standards.md`, without duplicating the spec.
6. Write the source↔spec traceability and manifest inventory; list blockers and approved scope.
7. Fresh review, fixes, local Phase 1 commit, Graphify refresh/record/check, Phase 2 handoff below.

Done: 1–4 by agent A (BASELINE), 5–6 by agent B (DECISIONS D-73..D-77, standards, skills, TRACEABILITY), branch-wide gates by agent C, Phase 2 readiness by agent D, reviews by R2 and R13, fixes by F2 and F13, step 7 by the S2 coordinator.

## Phase 1 branch-wide baseline gates (agent C, 2026-11-01, HEAD `15e4b1d`, no database)

Full report: `output/pv-rolling-model-002/phase1/reports/C.md`. Main `6681f19` has a successful CI run (read-only `gh run list`).

| Gate                                                                                             | Result                                             | Failures and classification                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm exec vitest run tests/boundaries`                                                          | PASS, 2 files / 7 tests                            | —                                                                                                                                                                                                                                                                                                                                      |
| `pnpm lint`                                                                                      | FAIL (18/20 tasks clean with `--continue`)         | 2 errors, both WIP-introduced: `@typescript-eslint/no-unsafe-return` at `packages/database/src/daily-reference-max-balance-equity.integration.test.ts:110` and `apps/engine/src/modules/risk/infrastructure/postgres-utc-risk-boundary.integration.test.ts:1364`. Coordinator reproduced both with `pnpm exec eslint`.                 |
| `pnpm test` (no DB env)                                                                          | FAIL in `@propfirm/api` only; 12/13 packages green | 2 environmental failures: `admin-audit.interceptor.test.ts` and `trader-privacy.controller.test.ts` need `APP_ENV`, `DATABASE_URL` and `REDIS_URL` (CI sets them at workflow level). Coordinator re-ran both with CI-style, test-only, unreachable values: 2 files, 5/5 pass. Not a regression.                                        |
| `pnpm db:check`                                                                                  | PASS (reads migration files only)                  | —                                                                                                                                                                                                                                                                                                                                      |
| `pnpm format:check`                                                                              | FAIL, 7 files                                      | All 7 are WIP-introduced and were clean on main. The 2 new files are `challenge-risk.boundary.test.ts` and `daily-reference-max-balance-equity.integration.test.ts`. The 5 modified files are `challenge-risk.ts`, `postgres-utc-risk-boundary.ts`, `FIX_PROGRESS.md`, `challenge-products.test.ts` and `challenge-products/index.ts`. |
| `pnpm build`                                                                                     | PASS, 13/13                                        | Vite chunk-size warnings only                                                                                                                                                                                                                                                                                                          |
| CI count pins (`scripts/ci/tests.mjs:16-29`, totals `:318-319`, `verification.test.mjs:235-236`) | Contradicted on this branch                        | Unit observed vs pinned: engine 793/589, api 890/752, shared 235/178, worker 58/53; total 3396 vs 2992. Integration pins were not measured; the WIP adds 5 integration files. CI's `Baseline test count` would fail until pins are updated.                                                                                            |

Agent A's WIP re-runs (`docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md` §6) had 0 failures: 597 unit tests (engine 296, api 207, worker 10, shared 60, perf 24), and 208 integration tests on `pf-fix-pg:55432` (database 4, engine 153, API lifecycle 42, realtime revocation 9). `npm run typecheck` passed, but the turbo tasks were cache replays. A also predicted further inherited debts from source, without running them: 17 test files still pin 59 migrations while the journal has 61; some tests still pin rule version 3; 4 of the 6 new Engine integration files are missing from the Engine `test:integration` selector; `docs/08-infrastructure/monitoring.md:88` names an alert that is in no alert file.

These are inherited WIP debts, not Phase 1 regressions. Phase 1 changes no code. Whoever next changes code in these files must fix them: lint, format and pin updates belong to the phase that first touches the files, or to an explicit WIP-acceptance task. Recorded as blockers for any CI or publication gate.

## Resume after a cutoff (any phase)

The founder requires work to continue exactly where it stopped after a usage-limit cutoff. When **Phase status** above says implementing, reviewing or fixing, a new coordinator chat must **resume, not restart**:

1. Reconcile: `git status --short`, `git rev-parse HEAD` (compare with the newest local commit in the Phase register), `git log --oneline -3`. Check `docker ps` for `pf-fix-*` containers left running by an interrupted agent. Stop them only if no agent is running: they are disposable tmpfs test databases.
2. Durable handoff folder: `output/pv-rolling-model-002/phase<N>/` for the current phase (git-ignored, on disk; `/tmp` is tmpfs and is lost on reboot). Phase 1's folder is the worked example.
   - `briefs/<agent>.md`: the exact brief each agent received, with its amendments and a re-dispatch rule.
   - `reports/<agent>.md`: written as each agent's last action. **Its existence means the unit is complete.**
   - `agent<X>/checkpoint.md`: one line per finished section/gate, used to resume a partial unit.
3. For each unit in the assignment table without `reports/<agent>.md`, dispatch a **fresh** agent with that brief plus the resume line inside it. Under X6, never reuse a dead agent. Check `git diff` of the unit's owned files first, so finished work is not redone.
4. For each unit with a report, verify its deliverable (diff and checks) before trusting it, then continue with the next step in the assignment table: review, fixes, commit, Graphify, handoff.
5. Record every resume in History (session ID, what was found, what was re-dispatched).

## Phase 2 handoff (written by the S2 Phase 1 coordinator, 2026-11-01)

Inputs, all on disk:

- Phase 1 records: `docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md` (evidence as of capture, with post-record founder answers), `docs/engineering/PV-ROLLING-MODEL-002-TRACEABILITY.md` (source↔spec map, path inventory, blockers §f), `DECISIONS.md` D-73..D-77.
- Agent D's readiness analysis: `output/pv-rolling-model-002/phase1/agentD/phase2-readiness.md` (migration mechanics, guard landscape, lock order, test harness, proposed unit split U0–U5, questions Q1–Q13). Summary: `phase1/reports/D.md`.

Settled inputs for Phase 2:

- **0059/0060 (X8, D-76, spec §8.2 branch B):** both are unshipped drafts and may be replaced through a reviewed change, instead of stacked forward corrections. Any disposable test DB that applied the old 0059/0060 must be recreated. Journal `when` must stay strictly increasing, or drizzle silently skips the migration. The `SELECT 1` 0060 must never reach `propfirm-v2-postgres` (:5433) or any non-isolated DB. Do not run `db:migrate` against :5433 on this branch.
- **D-67 (X9, D-77):** the boundary-day Admin release is built in this program, on the D1/D2 EOD-equity reference. Phase 2 owns only the schema or placeholder disposition of 0060. The release behavior belongs to the phase that replaces the daily reference (Phase 6), and its Admin API/UI with re-auth and audit belongs to Phase 8. The D-57 fail-closed hold stays meanwhile.
- **D10/D18:** no values and no defaults. Any 8.3 tables included in Phase 2 hold only draft or unset states.

Inherited baseline debts. Ruling: Phase 2, the first code phase, owns them in a dedicated unit, because its gates need a green baseline:

- 2 lint errors and 7 Prettier failures in WIP files (gates section above).
- 17–18 tests pinning "59 migrations / 154 tables" against a 61-entry journal.
- The rule-version-3 pins.
- 4 of 6 new Engine integration files missing from the `apps/engine` `test:integration` selector. CI's `checkFileCoverage` would fail the aggregate step for them.
- CI count pins: 3396 unit tests observed against 2992 pinned.
- `docs/08-infrastructure/monitoring.md:88` names an alert that is in no alert file.

Open questions:

- **Q1–Q13 (agent D):** resolve in Phase 2's design-freeze unit. Ask the founder only where a question is business policy.
- **D-63:** should competitions also move to EOD equity? Spec §7.1 excludes them. This is a founder question for Phase 6 and does not block Phase 2.
- **R13-15:** add `prop_venturas_coupon_reservation_guard` and `prop_venturas_risk_now` to the spec §22 inventory when Phase 2 touches §22 guards.

Housekeeping:

- Resolved in S3 (2026-11-01): the founder chose "Update CLAUDE.md to 4". `~/.claude/CLAUDE.md` now allows at most 4 concurrent Sonnet 5.5 subagents, a fresh subagent per task and no per-phase limit (X6/X7).
- The `~/.claude/skills/prop-venturas-{documentation,risk-management}` copies are behind the repo skill bodies (reports `B.md` §7). Resync only if the founder asks.

## Next-chat starter prompt — Phase 2

```text
You are the PV-ROLLING-MODEL-002 coordinator for Phase 2 of 12 ("Additive schema and immutable authority contracts"). Before working, confirm you are running on Opus 5.5 (claude-opus-5-5) at extra high effort, and that the Agent tool is available. Report the actual model and effort; if either differs, stop and tell me.

Read, in order: AGENTS.md, .agents/rules/prop-venturas-standards.md, docs/00-START-HERE.md, docs/engineering/PV-ROLLING-MODEL-002-PROGRESS.md (authoritative execution record, founder decisions X1–X9, the "Phase 2 handoff" section and "Resume after a cutoff"), and docs/engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md (§1.1, §2, §8, §21–§22, §26 Phase 2, §26.1 row 2, §28). Then read docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md, docs/engineering/PV-ROLLING-MODEL-002-TRACEABILITY.md, DECISIONS.md D-73..D-77 and output/pv-rolling-model-002/phase1/agentD/phase2-readiness.md. Read only the applicable SKILL.md files: .agents/skills/graphify, prop-venturas-architecture, prop-venturas-database, prop-venturas-testing, plus database-migrations, dispatching-parallel-agents, subagent-driven-development, requesting-code-review and verification-before-completion.

Work on local branch feature/pv-rolling-model-002 in /home/prime24/prop firm. Reconcile the repository with the progress file (HEAD must be the Phase 1 commit). If the Phase 2 status is implementing, reviewing or fixing, follow "Resume after a cutoff" instead of restarting.

You coordinate; subagents implement and review. Use Agent with model "sonnet" and effort "xhigh". Use a fresh subagent for every task (X6). Run at most 3 concurrently unless ~/.claude/CLAUDE.md has been updated to X7's 4. Start with a design-freeze unit that resolves agent D's Q1–Q13 and the 0059/0060 replacement under branch B. Then give single owners to the journal and migration SQL, the schema and contract barrels, the new isolated DB tests, and the inherited baseline debts (pins, selectors, lint, format, CI counts). Write each brief to output/pv-rolling-model-002/phase2/briefs/ and require reports/<agent>.md as each agent's last action. After implementation, launch fresh reviewers who did not implement the work. Fix material findings and re-review before marking Phase 2 verified.

You alone update the progress file, and you checkpoint after each meaningful unit. When Phase 2 is verified: make one local commit on this branch (no push/PR), finish all repository edits, then run GRAPHIFY_BACKEND=none graphify update ., validate, run graph_state.py record and check, and report CURRENT only if the check passes. Finally, write the Phase 3 starter prompt into the progress file and tell me to open a new chat.

Not authorized: production operations, live financial transfers, destructive resets, staging environments, pushes, PRs or deployments. Use isolated disposable test databases only (pf-fix-* containers). Never migrate propfirm-v2-postgres (:5433) or propfirm_postgres. Preserve applied migration history 0000–0058. Ask me here for any decision that is genuinely mine.
```

## History

### S0 — 2026-11-01 — setup (coordinator chat, Opus 5.5 `claude-opus-5-5`, effort xhigh, no subagents)

- Verified repository: `main` clean at `6681f19`, single worktree, `task/phase07-wip` at `4382da8`; spec 1,385 lines, no prior progress file.
- Capability check: the session had the Agent/Task tools denied, background tasks disabled and the model pinned to `opus`, so Sonnet 5.5 subagents were impossible in this chat. The founder chose to unblock and restart in a fresh Sonnet 5.5 chat (X1), and approved X2–X4.
- Changed `~/.claude/settings.json` and `~/.claude/CLAUDE.md` as recorded above.
- Created `feature/pv-rolling-model-002` from `task/phase07-wip` and rebased it onto `main`, with no conflicts → `15e4b1d`.
- Ran a typecheck (PASS), checked journal ordering (PASS), read dev DB applied migrations (59, ends 0058) and inventoried spec paths.
- Created this progress file.
- Founder instruction (mid-S0): the product is Prop Venturas; rename any remaining old-brand references. Done:
  - Spec §22 "Live function/trigger dependency inventory": the 12 cited guard functions were renamed to their live `prop_venturas_*` names, each verified in the dev DB catalog (14 `prop_venturas_*` functions, 0 old-brand). The preamble sentence now cites `0057_prop_venturas_rename`. Prettier check passes.
  - This file: old-brand program name replaced with "Prop Venturas fix program".
  - Outside the repo: the 14 `~/.claude/skills` old-brand project skills were renamed `prop-venturas-*` and, with `graphify`, resynced from `.agents/skills`. The old graphify copy checked a provenance file that no longer exists. Backups are in the S0 session scratchpad. The auto-memory files were rebranded.
  - Intentionally unchanged: applied migrations 0020–0057 and the journal tag of migration 0020 (immutable applied history; the dev DB holds their hashes); `.gitleaksignore` (fingerprints of historical commits); `packages/database/src/prop-venturas-rename.integration.test.ts` (asserts the old name is gone, so it must contain it). The same 22 files carry the old name on `main`, and the WIP adds none.
- Final S0 step: `GRAPHIFY_BACKEND=none graphify update .`, validation, then `graph_state.py record` and `check`, run after this entry was written so the record includes it. The result was reported in the S0 chat, not here, to keep the record current. The Phase 1 coordinator must re-run `graph_state.py check` and treat anything other than `CURRENT` as stale.

### S1 — 2026-11-01 — Phase 1 implementation (coordinator Opus 5.5 xhigh, Sonnet 5.5 xhigh subagents)

- Founder decisions X5–X9 recorded above. Agents A (BASELINE), B (DECISIONS D-73..D-77, standards, two skills, TRACEABILITY, spec whitespace), C (branch-wide gates) and D (Phase 2 readiness) completed with reports in `output/pv-rolling-model-002/phase1/reports/`. Reviewers R2 and R13 were dispatched, then the session hit the usage limit before either wrote output.

### S2 — 2026-11-01 — Phase 1 resume (coordinator Opus 5.5 `claude-opus-5-5`, xhigh)

- Founder instruction: "commit ur work and complete phase 1".
- Reconciled: HEAD `15e4b1d`, working tree = Phase 1 doc edits only (standards, two skills, DECISIONS, spec, plus untracked BASELINE, PROGRESS, TRACEABILITY). No `pf-fix-*` container running. Reports A, B, C, D present; R2 had only a start line, R13 nothing.
- Re-dispatched fresh R2 and R13 from new durable briefs `briefs/R2.md` and `briefs/R13.md` (2 concurrent, within X7 and the `~/.claude/CLAUDE.md` cap of 3).
- R2: ACCEPT WITH FIXES, 4 Minor + 2 Nit. R13: ACCEPT WITH FIXES, 2 Major (D-74 called 0059 immutable history despite D-76; TRACEABILITY overstated `migrate.test.ts` checksum coverage), 7 Minor, 7 Nit. Both pending rulings were confirmed.
- Fresh fix agents F2 (BASELINE) and F13 (DECISIONS, TRACEABILITY, standards, skills) applied every assigned finding and refuted none. The coordinator fixed R13-13 and the progress-file half of R2-06, verified both fix diffs, and deferred R13-15 to Phase 2.
- The coordinator wrote the Phase 2 handoff and starter prompt, made the resume procedure phase-generic, ran the final checks and made the local Phase 1 commit. Graphify was refreshed after the commit.

### S3 — 2026-11-01 — Phase 2 coordinator (Opus 5.5 `claude-opus-5-5`; settings effort xhigh)

- Starter-prompt gate: the model was confirmed as `claude-opus-5-5`. `~/.claude/settings.json` sets effort `xhigh`, globally and for `claude-opus-5-5`. The session showed the runtime effort only as the unlabeled number 40, so it could not be confirmed as Extra High. The founder answered "Proceed".
- Founder answers in S3:
  - Scope "Phase 2 only". The founder's message named Phases 2–5, and was asked whether to run them all in one chat. X1's one chat per phase stays.
  - "Update CLAUDE.md to 4". Done: `~/.claude/CLAUDE.md` now says at most 4 concurrent, a fresh subagent per task, no per-phase limit.
- Reconciled at start: HEAD `be7c58d`, working tree clean, Graphify `CURRENT`. Containers `pf-fix-pg` and `pf-fix-redis` were started for Wave 1. `pf-fix-pg2` and `pf-fix-pg3` are stopped. `pf-fix-pg4` is an older postgres:17 container, left untouched.
- Made rulings P2-R1..R4 and Q1–Q13 (see "Phase 2 (S3)").
- Wave 1 dispatched, 2 concurrent: U0 (design freeze, read-only) and U5 (inherited WIP debts).
- U5 and U6 done and verified. U0 done; the design was frozen after a coordinator check. Wave 2 dispatched, 4 concurrent: U1, U2, U3a, U3b. Containers `pf-fix-pg`, `pf-fix-pg2`, `pf-fix-pg3` and `pf-fix-redis` are running. U3a/U3b end with `WAITING_FOR_DEPENDENCIES` or `MISMATCHES_FOUND` until they can finish. The coordinator resumes them with SendMessage (same task), and routes any SQL mismatch back to U1.
- S3 ended mid-Wave 2 (usage cutoff). No Wave 2 report was written.

### S4 — 2026-11-01 — resume Phase 2, then all remaining phases (coordinator Opus 5.5 `claude-opus-5-5`)

- Founder instructions recorded as X10 (all remaining phases in this chat) and X11 (subagents on Sonnet 5.5 `high`).
- Reconciled at start: HEAD `be7c58d`. The working tree held U5/U6 diffs, this file, and U2's 3 untracked schema files (lifecycles, accounts, holds). There was no `0061` and no journal idx 61. Checkpoints: U1 had a start line only; U2 had finished step 1 (files 1–3); U3a/U3b had nothing. No `pf-fix-*` container was running; the coordinator started `pf-fix-pg`, `pg2`, `pg3` and `redis` (tmpfs, empty).
- Re-dispatched fresh U1, U2, U3a and U3b (4 concurrent) from their durable briefs plus resume lines, at effort `high` (X11).
- U1, U3a, U3b, U4 done and verified; RV2 ACCEPT WITH FIXES, with RV2-1 fixed by the coordinator. Root `pnpm typecheck`, `lint`, `format:check`, boundaries and `db:check` all exit 0. Local Phase 2 commit made. Fix agent F2 takes the two inherited WIP integration failures before the X12 PR.
- U2 done and verified. Ruling **S4-R1**: read-only design for phase N+1 may overlap with phase N's tests and review, in free slots only, with no repository writes for N+1 until N is committed. Phase 3 designer P3D dispatched (brief `phase3/briefs/P3D.md`).
