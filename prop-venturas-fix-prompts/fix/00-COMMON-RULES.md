# Prop Venturas Fix Program — Common Rules

**Every phase prompt starts by reading this file. These rules apply in every phase.**

## ⚠️ OVERRIDING EXECUTION RULES — PROP VENTURAS (highest priority)
These override anything below and anything in the phase files. If any instruction conflicts with them, these win.

* Execute using one Claude Code agent. 2 to 3 sub agents only subagents.
* Work on local `main`; preserve existing work.
* No deployment, cloud provisioning or production modifications.
* Do not commit, push or merge without authorization.
* Fix findings in dependency order, prioritizing proven security and financial risks.
* Run targeted tests once per meaningful change. Run the full required CI suite at milestone completion, or when necessary to diagnose failures.
* Track completed findings persistently in `FIX_PROGRESS.md`.
* Never reimplement completed work or repeat successful verification without a relevant change.
* Treat the audit as historical evidence; verify findings against the current HEAD.
* Preserve founder-approved rules. Escalate conflicting or unresolved business decisions.
* Never claim a finding is fixed without reproducible evidence.
* Stop at founder checkpoints for financial, legal, architectural and business-rule decisions.
* Deployment preparation is allowed; deployment execution is forbidden until separately authorized.

## Context
Prop Venturas (PropFirm V2) is a prop firm platform that handles real money. `AUDIT_REPORT.md` (audit of commit `cc25aae`, overall **5.3 / 10**, gate failing 8/9) is the source of truth. Finding IDs (S-01, P-01, DV-01, …) refer to it. Each file in `prompts/fix/` is one phase, run in its own **fresh session**.

## Files you maintain
- **`FIX_PROGRESS.md`**: `ID | Phase | Status | Commit | Verification (command → result) | Notes`
  - Status values: ⏳ Todo · 🔧 In progress · ✅ Fixed · ⏸ Blocked (reason) · ⚠️ Accepted risk (my words) · ❌ Won't fix (my reason)
- **`DECISIONS.md`**: the founder's answers. You only write to it to record my answers, verbatim.
- **`AUDIT_REPORT.md`**: append new findings to §6 in the same format, with the next free ID per prefix. Never edit or delete original findings; status lives in `FIX_PROGRESS.md`.

## Rules
1. **Evidence or it didn't happen.** A finding is closed only with the test that proves it, the command run, and its output. Give file:line for every change.
2. **Git.** Work directly on local `main`. Before starting, run `git status` and note any pre-existing uncommitted changes in `FIX_PROGRESS.md`; never discard, reset, stash-drop or overwrite work you didn't make. **No branches, commits, pushes or merges unless I explicitly authorize them.** If I authorize commits: one finding per commit, `fix(<area>): <what> [ID]`. Until then, `FIX_PROGRESS.md` records which files each finding changed.
3. **Test first.**
   - Verify the finding against **current HEAD** first; the audit is historical evidence.
   - Write a failing test or probe that reproduces the issue → fix → the targeted tests for the affected area pass.
   - Run targeted tests **once per meaningful change**. Run the full required CI suite only at phase milestone completion, or when needed to diagnose a failure.
   - **Order of work:** fix findings in dependency order; proven (✅ Confirmed) security and financial risks come first.
4a. **No repeated work.** Before starting a finding, check `FIX_PROGRESS.md`. Never reimplement a ✅ finding, and never re-run a verification that already passed, unless relevant code changed since. If it did, say what changed.
4. **Never weaken a gate to pass it.** No skipping or deleting tests, lowering thresholds, adding audit ignores, loosening validation or bumping a global timeout. If a test is genuinely wrong, explain why and wait for my OK.
5. **Never guess business rules.** Anything that depends on a business decision reads from `DECISIONS.md`. If the answer isn't there, mark the finding ⏸ Blocked and move on.
   - **Preserve founder-approved rules:** the answers in `DECISIONS.md` and the documented product rules (e.g. `docs/01-product/evaluation-rules.md`). If a fix would conflict with one, escalate to me; don't change the rule.
   - ⛔ **Founder checkpoints:** stop and ask me before any change that involves a financial, legal, architectural or business-rule decision.
6. **Safety.**
   - Use disposable containers only.
   - **Never touch the existing dev containers from `docker-compose.yml`** (fixed `container_name`s, they hold the owner's data).
   - No real payments or emails.
   - **No deployment, cloud provisioning or production modifications in any phase.** Deployment *preparation* (Dockerfiles, compose, scripts, docs, local rehearsal) is allowed. Deployment *execution* is forbidden until I separately authorize it.
7. **Secrets.** Never print or commit secrets. Generate real ones only into ignored local files or a secret manager I approve.
8. **Positive controls must not regress.** These are the strengths listed in AUDIT_REPORT:
   - session row + token-version check on every request
   - HS256 pinned
   - argon2id
   - CSRF double-submit + Origin allowlist
   - admin TOTP / re-auth proof / break-glass / governance self-approval denial
   - Plisio HMAC timing-safe compare + exact Decimal amount/currency/order binding
   - payout ordered `FOR UPDATE` + partial unique index + idempotency + KYC APPROVED gate
   - trigger-owned immutable balance journal
   - NUMERIC(24,8) money, `timestamptz` everywhere
   - server-side Decimal pricing
   - WS single-use tickets, server-derived account scope, `maxPayload`
   - fail-closed UTC risk recovery

   Any change touching these areas names the tests that guard them (in `FIX_PROGRESS.md` notes) and shows them passing.
9. **The audit is historical; HEAD is truth.** Line numbers drift, so find code by symbol, not by the report's line number. If a finding no longer reproduces, prove it and mark ✅ "already fixed at `<sha>`".
10. **Skills.** At phase start, list the skills and subagents **actually installed**; don't assume names.
    - Use the ones the phase suggests if present. Otherwise do the work manually and say so.
    - At each phase milestone, run a code-review / security-review skill (or a fresh subagent that hasn't seen the work) on the phase diff, and fix what it finds.
11. **Graphify** (only if installed).
    - Before editing any money, auth, payout, risk or Engine code, check that the graph is current (rebuild if stale) and query it for the callers/dependents of every symbol you'll change.
    - List them in `FIX_PROGRESS.md` notes under **"Blast radius"** and make sure tests cover them.
    - Don't use it for anything else unless it clearly saves time.
12. **Agents.** One lead Claude Code agent does the work. Use 2–3 subagents at most, for read-only sweeps only. Re-verify their claims yourself.
13. **Cost and time guard.** Ask me first before:
    - paying for or signing up to any service
    - adding a paid or new major dependency/framework
    - any single command expected to run > 30 min
    - installing system-level packages outside the project
    - changing Node / pnpm / PostgreSQL / NestJS major versions
14. **Context guard.** If the session is getting long, stop at a clean point (no half-applied change): write the files changed and the exact next step in `FIX_PROGRESS.md`, and tell me **"Resume with `prompts/fix/<same file>`"**. Never leave half-done work without noting it.

## Start of every phase
1. Read this file, `AUDIT_REPORT.md`, `FIX_PROGRESS.md`, `DECISIONS.md` and the phase prompt.
2. Check the phase's **Preconditions**. If they aren't met, stop and tell me.
3. Confirm you're on local `main` and run `git status`. No pull, branch or commit unless I authorize it. If `FIX_PROGRESS.md` shows the phase already 🔧 In progress, continue from the recorded next step.
4. Baseline: `pnpm install --frozen-lockfile`, build, lint, typecheck, unit tests. Skip this if `FIX_PROGRESS.md` records a passing baseline and nothing has changed since. From Phase 03 on these must be green. If they're red, stop and report; don't silently fix unrelated breakage.

## End of every phase
1. **Milestone run:** the full required CI suite locally: format:check, lint, typecheck, `pnpm audit --audit-level moderate`, unit, all integration groups, plus any suites added so far. Paste the summary.
2. Run code review on the diff and fix its findings.
3. Update `FIX_PROGRESS.md`. Re-score the affected aspects with the AUDIT_REPORT rubric (be harsh, and label them "self-assessed").
4. Summarise the diff: `git diff --stat`, plus the files changed per finding. **Ask whether to commit; commit only if I authorize.**
5. ⛔ **Report to me, then STOP:**
   - IDs closed / blocked / accepted
   - test counts before → after
   - new findings
   - self-assessed scores
   - what I need to decide or do
   - commit authorization requested (yes/no)
   - the next prompt file to run

## Output style
Terse. Tables over paragraphs. Every claim backed by file:line, test name or command output.
