ultrathink

# Phase 09 — Batch 6: P3 Polish & Sweep

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 08 is marked complete in `FIX_PROGRESS.md`.
**Skills to use if installed:** `coding-standards`, `engineering:tech-debt`, `design:accessibility-review`.

| ID | Done when |
|---|---|
| FI-04 | A single `Decimal` clone (precision ≥ 40, explicit rounding mode) used everywhere money is computed. Rounding to NUMERIC(24,8) and display precision happens explicitly at the persistence/display boundary, documented in `docs/` as a rounding policy. Tests with very large balances and long chains of division/multiplication match NUMERIC results. Grep shows no raw `new Decimal` outside the shared module (or it's allowlisted). |
| P-04 | Optional server-side invoice re-fetch from Plisio before fulfilling a `completed` callback, behind config (default on in production). Behaviour defined for when re-fetch fails (retry → hold, never auto-fulfil). Tests with mocked API responses. |
| DB-04 | All packages on one zod major, with no behaviour change; the full suite and `security-tests/` are green. |
| A-03 | The JSX text in the 2 unparsed files is escaped; semgrep parses 100% of tracked files. |
| FE-03 | The failing contrast token is fixed to ≥ 4.5:1 and the axe test is green. Run an accessibility pass on the main trader flows; fix anything that's quick and log the rest as new findings. |

## Sweep
1. List every row in `FIX_PROGRESS.md` that isn't ✅ / ⚠️ / ❌. For each, either finish it now or state exactly what blocks it (decision #, vendor, legal, or my action).
2. Re-run semgrep, gitleaks, trivy (repo + images) and `pnpm audit`. Any new hits → fix or log.
3. Update the docs index so new docs (RUNBOOK, SECURITY, migrations, rounding policy, engine-ha, LEGAL_REVIEW) are linked from the README.

End-of-phase protocol. Next: `10-reaudit-and-gate.md`.
