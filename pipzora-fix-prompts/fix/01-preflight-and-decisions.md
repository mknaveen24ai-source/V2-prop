ultrathink

# Phase 01 — Preflight & Founder Decisions

Read `prompts/fix/00-COMMON-RULES.md` first and follow it. **No source code changes in this phase.**

**Preconditions:** none.
**Skills to use if installed:** none required. Use `legal:compliance-check` only to sharpen the wording of the legal questions.

## Steps

1. **Report location.** Confirm `AUDIT_REPORT.md` is at the repo root. If it isn't, stop and ask me to put it there.
2. **Drift check.** Run `git log --oneline cc25aae..HEAD` and `git status`. For each commit since the audit, note which findings it may touch.
3. **Skill inventory.**
   - List the installed skills, slash commands, plugins and agent types.
   - Build a table: phase file → skills you'll use, from those actually installed.
   - Check graphify: is it installed, is there a graph, is the graph stale? Report only; don't rebuild yet.
4. **Seed `FIX_PROGRESS.md`** with every finding ID from AUDIT_REPORT §6, all ⏳ Todo, using this mapping:

| Phase file | Findings |
|---|---|
| 02-batch0-ci-and-missing-tests | DV-02, T-01 (+ every new finding from the pen/perf tests) |
| 03-batch1-security-payments | S-01, S-02, A-02, S-03, S-04, FE-01, P-01, S-07, S-09, S-10, S-11, S-12 |
| 04-batch2a-deployability | DV-01, DV-05, DV-04, S-08, DB-03, DV-06, L-06 |
| 05-batch2b-operations | D-01, O-01, O-02, G-01, R-02, R-03, R-04, R-05, L-04, L-05 |
| 06-batch3-fraud-compliance | F-01, F-02, F-03, P-02, L-01, L-02, L-03 |
| 07-batch4-engine | R-01, FI-01, FI-02, FI-03, PF-03 |
| 08-batch5-p2-hardening | S-05, S-06, A-01, PF-01, PF-02, DB-02, DV-03, T-02, FE-02, P-03 |
| 09-batch6-p3-polish | FI-04, P-04, DB-04, A-03, FE-03 |

   If any ID in §6 isn't in this table, add it to the most fitting phase and tell me.

5. **Create `DECISIONS.md`.** For each question give: the question, options (mark the common industry default), the findings it blocks, and a blank `Answer:` line.
   - Questions 1–12: the open questions from AUDIT_REPORT §10.
   - Add these:
     13. Payout dual-approval threshold (amount), and whether the admin who reviews may also approve or mark paid. (blocks P-01)
     14. Engine HA: (a) build active/standby now, or (b) launch on SINGLE with fast restart as an accepted risk. (blocks R-01)
     15. Error tracking / metrics stack: Sentry SaaS vs self-hosted GlitchTip; Prometheus + Grafana self-hosted vs a SaaS. (blocks O-01)
     16. Deployment target (VPS provider / cloud / K8s), and managed vs self-hosted PostgreSQL and Redis. (blocks DV-01 details, D-01, Phase 11)
     17. Sanctions screening vendor, or a stub that fails closed for now. (blocks F-03)
     18. Max accounts per person, and which linkage signals may be used (IP, device id, wallet, KYC identity). (blocks F-01, F-02)
     19. Staging data policy: synthetic only, or anonymised copies? (blocks DV-03)
     20. Coverage threshold for money/payout/risk/auth modules (default 85% lines + branches). (blocks T-02)
6. ⛔ **Ask me the questions**, multiple-choice where possible, about 4 at a time.
   - Record my answers verbatim.
   - Anything I skip → mark the findings it blocks ⏸ Blocked in `FIX_PROGRESS.md`.
7. **Save, don't commit.** Write `FIX_PROGRESS.md` and `DECISIONS.md` at the repo root. Don't commit unless I authorize it. Also record the pre-existing `git status` in `FIX_PROGRESS.md`.
8. **Report, then STOP:**
   - drift summary
   - skill table
   - decisions answered / pending
   - blocked findings
   - next file: `02-batch0-ci-and-missing-tests.md`
