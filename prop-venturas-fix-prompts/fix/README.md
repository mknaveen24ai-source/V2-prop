# Prop Venturas Fix Program — How to Run

## Setup (once)
1. Put `AUDIT_REPORT.md` and `PROPFIRM_AUDIT_PROMPT.md` in the repo root.
2. Put this `prompts/fix/` folder in the repo root.
3. Commit everything first, so you have a clean rollback point.

## Run order: **one file per fresh session**

| # | File | What it does | Needs from you |
|---|---|---|---|
| 01 | `01-preflight-and-decisions.md` | Drift check, skill inventory, progress tracker, ~20 business decisions | Answer the questions (≈30 min) |
| 02 | `02-batch0-ci-and-missing-tests.md` | Green CI, tick harness, seed data, **all the pen-tests + perf tests the audit skipped** | Approve a P0 hotfix if one is found |
| 03 | `03-batch1-security-payments.md` | Secrets/config fail-closed, security headers, payout four-eyes, rate limits | — |
| 04 | `04-batch2a-deployability.md` | Docker images, prod compose, Caddy hardening, CI scans | Deployment target (#16) |
| 05 | `05-batch2b-operations.md` | Backups + restore drill, Sentry/metrics/alerts, admin audit log, runbooks | Monitoring stack (#15), license |
| 06 | `06-batch3-fraud-compliance.md` | Multi-account + hedging detection, geo/age/sanctions gates, DSAR, versioned terms | Fraud policy, countries, vendors, **lawyer** |
| 07 | `07-batch4-engine.md` | Engine HA (or accepted risk), daily-reference worker, breach latency, rule boundary tests | HA choice (#14) |
| 08 | `08-batch5-p2-hardening.md` | Internal routes isolated, default-deny auth, perf targets, KYC encryption, e2e tests | Coverage threshold (#20) |
| 09 | `09-batch6-p3-polish.md` | Decimal rounding policy, small fixes, final sweep | — |
| 10 | `10-reaudit-and-gate.md` | **10A:** independent re-audit (fresh session). **10B:** gate check + gap fixes | Accept or reject remaining risks |
| 11 | `11-deploy.md` | **Deployment preparation only**: DEPLOY.md, local prod rehearsal, smoke checklists. Execution forbidden until you separately authorize it | Infra details, then a separate authorization |

## How to start each session
Open a new chat in the VS Code Claude extension, select Opus, and say:
> Read `prompts/fix/0X-....md` and execute it.

**Resume after a cutoff or context limit:**
> Resume `prompts/fix/0X-....md` using FIX_PROGRESS.md.

## Rules of thumb
- **Finish each phase before starting the next.** "Finished" means all its rows in `FIX_PROGRESS.md` are ✅ / ⏸ / ⚠️ / ❌. Claude won't commit by itself; to get restore points, commit yourself at each checkpoint, or tell it `authorized: commit phase NN`.
- Use **plan mode** for phases 01 and 07 (decisions and the Engine design).
- Don't turn on auto-accept for edits until you've seen the first checkpoint of a phase.
- Phases 04 and 05 can overlap with 03 if you're in a hurry, but sequential is safer.
- Things code can't solve — the lawyer, the payout rail, a sanctions vendor, hosting accounts — start them **now**, in parallel. They're the real critical path.
