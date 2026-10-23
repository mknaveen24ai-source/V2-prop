ultrathink

# Phase 10 — Independent Re-Audit & Production Readiness Gate

This phase has **two separate sessions**, so the work isn't graded by the same session that did it.

---

## Session 10A — Re-audit (fresh session; don't read FIX_PROGRESS.md first)

Paste this into a new session:

> Run `PROPFIRM_AUDIT_PROMPT.md` in full on the current `main`. This is a **re-audit after a fix program**. The previous audit is `AUDIT_REPORT.md`; read it only at the end, to build the comparison.
> Extra rules for this run:
> - **NOT RUN is not allowed.** Execute every security scan, every pen-test (including the `security-tests/` suite plus your own new attempts), and every performance test (the `perf/` suite with the seeded DB and tick harness). If something truly can't run, record that as a P1 finding.
> - Try to break the fixes, not confirm them: race the payout and coupon paths, attack internal routes, forge webhooks, and kill the Engine under load.
> - Write `AUDIT_REPORT_V2.md` with: a new scorecard, a **Before vs After** column for each aspect, all findings (new + still open), and the Production Readiness Gate with evidence for every box.
> - Audit only — no code changes.

---

## Session 10B — Gate verification & gap fixing (fresh session)

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** `AUDIT_REPORT_V2.md` exists.

1. Compare `AUDIT_REPORT_V2.md` against `FIX_PROGRESS.md`. Any finding marked ✅ that V2 shows as still open → reopen it, with V2's evidence.
2. Add every new V2 finding to `FIX_PROGRESS.md` with Phase `10-gap`.
3. Fix P0/P1 gaps (and P2s if they block a gate item) on local `main`, following all Common Rules.
4. Fill in the gate, with evidence (command output, file, CI run link) for every box:

| Gate item | Status | Evidence |
|---|---|---|
| Zero open P0s, with **every pen-test executed** | | |
| Zero open P1s in Security, Financial, Payments | | |
| Security, Financial, Payments each ≥ 8 | | |
| Every other aspect ≥ 7 | | |
| Overall weighted score ≥ 8.0 | | |
| Full required CI suite green on a clean copy of the working tree (or a fresh clone, once commits are authorized) (format, lint, typecheck, audit, unit, integration, e2e, scans, image build) | | |
| `docker compose -f docker-compose.prod.yml up` healthy from scratch with only `.env` filled in | | |
| Backup + restore drill passed (date) | | |
| Perf targets met at 500 VUs, < 1% errors; 60-min soak with no leak | | |
| Engine HA kill test passed, OR accepted risk recorded in my words | | |
| L-01 legal sign-off confirmed by me | | |
| Fraud controls live (F-01/F-02/F-03), OR accepted risk recorded in my words | | |

5. ⛔ **Report:** the filled gate and exactly what's left. If any item is open, list the action and who owns it (you, me, lawyer, vendor).
6. **No deployment preparation sign-off until every item is ✅ or I have written "I accept the risk for <item>".** Deployment execution additionally needs my separate authorization. Record any acceptance verbatim in FIX_PROGRESS.

Re-run 10A → 10B until the gate passes. Next: `11-deploy.md`.
