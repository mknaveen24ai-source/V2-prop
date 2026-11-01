# PV-ROLLING-MODEL-002 — Execution progress and handoff record

Single authoritative execution record for implementing [PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md](PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md). Only the phase coordinator edits this file. Append history; never replace completed evidence with a summary.

## Current state

| Field                      | Value                                                                                                                                                                                             |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Current phase              | **Phase 2 — Additive schema and immutable authority contracts** (not started; open a new chat with the Phase 2 starter prompt)                                                                    |
| Phase status               | Phase 1 **verified** and committed locally in S2 (2026-11-01). Phase 2 **pending**                                                                                                                |
| Active owner               | None. The next owner is the Phase 2 coordinator chat                                                                                                                                              |
| Required coordinator model | **Opus 5.5 (`claude-opus-5-5`), extra high** — founder instruction in S1 (2026-11-01) replaces X1's Sonnet coordinator                                                                            |
| Required subagent model    | Agent tool `model: "sonnet"`, `effort: "xhigh"` (founder explicitly requested Extra High)                                                                                                         |
| Repository                 | `/home/prime24/prop firm`                                                                                                                                                                         |
| Branch                     | `feature/pv-rolling-model-002` (local only, never pushed)                                                                                                                                         |
| HEAD at checkpoint         | The Phase 1 commit `docs(pv-rolling-model-002): phase 1 rebaseline, decision records and traceability`, parent `15e4b1dbee4257f1c0917ff519d0ed04e071f28b`. Run `git log --oneline -1` for its SHA |
| Base                       | local `main` `6681f1957d0e56dc8d11165d5f8efec440e5b95b` + 6 rebased Prop Venturas fix-program Phase 07 WIP commits                                                                                |
| Working tree at checkpoint | Clean after the Phase 1 commit (ignored `output/` and `graphify-out/` excepted)                                                                                                                   |
| Graphify                   | Refreshed after the Phase 1 commit; the result was reported in the S2 chat. The Phase 2 coordinator must re-run `graph_state.py check` and treat anything other than `CURRENT` as stale           |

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

Global configuration changed in S0 to make X1 possible (founder approved):

- `~/.claude/settings.json`: removed `permissions.deny: [Agent, Task]` and `env.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`; `model` `opus` → `claude-sonnet-5-5`; `modelSettings.claude-sonnet-5-5.effortLevel` `high` → `xhigh`. Global `effortLevel` stays `xhigh`. **Revert after the program if desired.**
- `~/.claude/CLAUDE.md`: added a PV-ROLLING-MODEL-002-only exception for coordinator + ≤3 concurrent subagents, and for this local branch with per-phase local commits.

## Phase register

| Phase | Title (spec §26)                                             | Status       | Local commit                      | Notes                                                                                                               |
| ----- | ------------------------------------------------------------ | ------------ | --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 1     | Rebaseline, approve boundaries and decision records          | **verified** | Phase 1 commit (parent `15e4b1d`) | S1 implementation, S2 review/fix/commit. Reviews R2 and R13 ACCEPT WITH FIXES; all fixed except R13-15 (to Phase 2) |
| 2     | Additive schema and immutable authority contracts            | pending      | —                                 | Includes 0059 replacement decision (spec §8.2/§22, branch A/B/C)                                                    |
| 3     | Shared deadlines, activity and lifecycle transition owner    | pending      | —                                 |                                                                                                                     |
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

- `~/.claude/CLAUDE.md` still caps concurrency at 3 while X7 allows 4. The founder has not yet answered whether to update it. Until it is updated, use at most 3.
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
