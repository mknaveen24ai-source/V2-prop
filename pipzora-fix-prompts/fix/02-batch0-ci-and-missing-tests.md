ultrathink

# Phase 02 — Batch 0: Green CI + Finish the Audit's Missing Tests

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 01 is marked complete in `FIX_PROGRESS.md`; `DECISIONS.md` exists.
**Skills to use if installed:** `security-review`, `ecc-security-review`, `systematic-debugging`, `verification-before-completion`, `engineering:testing-strategy`, `engineering:debug`.

**Why this phase matters:** the audit couldn't run its pen-tests or most of its performance tests, so "zero P0s" is **unverified**. This phase turns those into real results, then everything else builds on them.

---

## Part 1 — Make `main` pass its own CI

| ID | Done when |
|---|---|
| DV-02 | The flagged tracked files are formatted. `vite` ≥ 7.3.7 and `vitest` / `@vitest/mocker` ≥ 4.1.12. `pnpm format:check` and `pnpm audit --audit-level moderate` both exit 0. Build, lint, typecheck and all unit tests still pass. |
| T-01 (timeouts) | The two `unlimited-evaluation-upgrade.integration.test.ts` tests pass. Fix them with a per-test/per-file timeout for migration-heavy setup or a faster fixture (template DB / snapshot). **No global timeout bump.** The full integration suite (database, api×2, engine, lifecycle) is green in the CI-mirroring container. Re-run only after a change or a failure. |

## Part 2 — Build the missing harnesses (they stay in the repo)

1. **Tick harness:** `tools/test-harness/ticks`.
   - A market-data provider mode or script that emits deterministic, seedable price ticks for N symbols, with scenarios: steady, trend, gap, spike to a breach level, and exactly-at-limit values.
   - It **refuses to load unless `APP_ENV ∈ {local,test}`**, with a test for that.
2. **Seed script:** `tools/test-harness/seed`.
   - Seeds a disposable DB with realistic volume: ~10k users, 20k accounts across all phases, 1M trades, payouts in every state, coupons and affiliates.
   - Idempotent, under 10 min (otherwise report how long it takes).
3. **Regression guards:** for every positive control in Common Rule 8 that has no direct test, add one.

## Part 3 — Run every pen-test the audit marked NOT RUN

Put these in `security-tests/` as an automated suite that runs against the local stack with one command, and add it to CI if it runs in under 10 min. Record Pass/Fail with evidence for each.

| Area | Tests |
|---|---|
| IDOR | Trader A token → trader B's accounts, trades, payouts, KYC files, billing, tickets, competitions |
| Privilege escalation | Trader/support token → admin routes; tampered role/permission claims; cross-surface token use (trader cookie on admin host) |
| Mass assignment | Send `balance`, `role`, `status`, `price`, `profitSplit`, `kycStatus`, `phase`, `adminId` in every mutation body; confirm they're ignored or rejected |
| Commerce tampering | Client-sent price, coupon stacking, coupon reuse, expired coupon, negative/zero totals, currency swap |
| Webhooks | Forged signature, replayed valid callback, duplicate and out-of-order events, amount/currency/order mismatch, on both the mock and Plisio paths |
| Races | 20 parallel payout requests; 20 parallel coupon redemptions; 20 parallel payments on one order; concurrent approve + cancel on one payout; concurrent breach + qualification on one account |
| Rate limits | 100× login, OTP, password reset, register, verify-email resend, payout request, KYC upload |
| JWT | `alg:none`, alg confusion, expired, after logout, after password change, wrong-surface secret |
| WebSocket | No ticket, reused ticket, expired ticket, another account's scope, message flood, oversized frame, slow consumer |
| KYC uploads | Oversized file, wrong MIME, `.html` / `.svg` / polyglot, path traversal in the filename, filename with null byte |
| Internal routes | Reach `/api/v1/internal/*` and Engine `/internal/v1/*` **through Caddy** from outside, including `//`, `%2f`, `%2e%2e`, `..;/`, mixed case, trailing dot/slash and double encoding (feeds S-05/S-06) |

## Part 4 — Run the missing performance tests

Write k6 scripts in `perf/`, committed, with thresholds encoded so a run fails on a miss. Run the stack in prod mode against the seeded DB.

| Test | Shape | Record |
|---|---|---|
| Auth load | 500 VUs, 10 min: login, refresh, dashboard, trade history (paged), leaderboard, checkout, webhook, payout request, admin user list | p50/p95/p99, RPS, errors per endpoint |
| Stress | Ramp until it breaks | Breaking point + what fails first (pool, CPU, event loop, Redis) |
| Spike | 0 → 5× peak in 30 s | Errors, recovery time |
| Soak | 30–60 min moderate load | RSS/heap trend, latency drift, connection leaks |
| WS fan-out | 100 / 1k / 5k sockets with harness ticks | Delivery p95, drops, memory per socket |
| Breach latency | Harness spike across 2k accounts | tick → breach detected → account disabled, p95/p99 |
| Outbox | 10k jobs | Drain time, failed/stalled jobs |

While the tests run, capture CPU, RSS, event-loop lag, PG active connections, the slowest queries (`pg_stat_statements`) and Redis ops. Run `EXPLAIN ANALYZE` on the top 10 slowest queries.

## Part 5 — Record results

- Each failed pen-test or missed perf target becomes a **new finding** in AUDIT_REPORT §6 (next free ID, Confirmed tag, evidence) and a row in `FIX_PROGRESS.md`, assigned to the phase it best fits.
- 🚨 **If any P0 is found:** stop all other work. Report it to me immediately with a minimal hotfix plan. After my OK, fix it before anything else in this phase, then continue.

## Done when
- [ ] Full required CI suite green on local `main` (milestone run): format, audit, lint, typecheck, unit, integration.
- [ ] Tick harness, seed script and regression guards committed with tests.
- [ ] Every pen-test executed (none NOT RUN). Any test that truly can't run is itself recorded as a P1 finding.
- [ ] Every perf test executed, with results in the report table.
- [ ] New findings logged.

End-of-phase protocol from Common Rules. Next: `03-batch1-security-payments.md`.
