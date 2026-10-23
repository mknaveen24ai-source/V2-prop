ultrathink

# Phase 08 — Batch 5: P2 Hardening

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phases 03–05 are marked complete in `FIX_PROGRESS.md`. Phases 06/07 may still be open only if blocked by decisions; note which.
**Skills to use if installed:** `api-design`, `nestjs-patterns`, `postgres-patterns`, `react-performance`, `engineering:testing-strategy`, `security-review`.
**Graphify:** required for A-01, DB-02 and S-05/S-06 (wide blast radius).

This phase is big. **If the context guard triggers, stop between findings, not in the middle of one.**

| ID | Done when |
|---|---|
| S-05 | All internal controllers (realtime tickets, challenge-completion, payment-reconciliation, competition-reward, …) move off the public `/api/v1` listener onto an **internal listener** (separate port, bound to the `internal` compose network only).<br><br>Internal requests are signed with HMAC over method + path + body hash + timestamp + nonce, with a ±60 s window and nonces stored in Redis to reject replays. Old static-bearer support is removed after Worker and Engine migrate.<br><br>Tests: valid, expired, replayed, wrong signature; public port returns 404 for internal paths. |
| S-06 | Engine internal handlers on a separate internal port. Paths are normalised and exact-matched (no `startsWith`). All Phase 02 path-trick tests fail to reach internal handlers, both directly and via Caddy. |
| A-01 | A global guard denies by default. `@Public()` and `@Internal()` decorators give explicit opt-outs; per-surface `@Trader()`, `@Admin(permission)`, `@Support()` (or wrap the existing helpers). A test discovers **every** route via Nest `DiscoveryService` and fails if any lacks explicit auth metadata. All existing auth tests and `security-tests/` pass unchanged. |
| PF-01 | Catalog/products cached (Redis with TTL, invalidated on admin change, with a test). API runs N replicas behind Caddy, load-balanced, with WS/sticky needs checked. Pool sizes tuned with written reasoning.<br><br>k6 auth-load at 500 VUs: **reads p95 < 300 ms, writes p95 < 800 ms, errors < 1%**. If a target can't be met, show the profile and the limiting resource. |
| PF-02 | `pnpm perf` runs the whole k6 suite against the compose stack. Thresholds are encoded so it fails on a miss. A nightly / manual-dispatch CI workflow exists. Soak 60 min: RSS growth < 10% after warm-up, no latency drift. |
| DB-02 | KYC identity fields (legal name, DOB, address, document numbers, phone) encrypted at rest with the S-02 key-id scheme, plus a blind index (HMAC) for the lookups F-01 needs. Migration with backfill and rollback-by-forward-fix plan, tested on the seeded DB.<br><br>Least-privilege PG roles `app`, `migrator`, `readonly_ops`, with grants in a migration and tested: `app` can't ALTER or DROP, and can't UPDATE or DELETE audit tables. |
| DV-03 | Staging defined: compose override or IaC, `APP_ENV=staging`, separate secrets, prod-parity images, data policy from #19, a seed command for synthetic data, documented. |
| T-02 | v8 coverage enabled. Thresholds from #20 on the money, payout, risk and auth modules enforced in CI. If current coverage is below them, report the numbers and the gap and ask me before adding tests just to hit the number. |
| T-02 (e2e) | Playwright e2e against the compose stack, in CI: signup → verify email (captured via the outbox) → login → buy a challenge (mock provider) → callback → provisioned → trade via the tick harness → **pass path** (qualification → admin review → funded) and **breach path** → payout request → two-admin approval → mark paid with tx ref. Also: admin TOTP login, and a support agent seeing a ticket. |
| FE-02 | Route-level code splitting plus `manualChunks` for heavy libs (charts etc.). No chunk > 500 kB raw, so the Vite warning is gone. Initial-route JS for `web` and `admin` reduced ≥ 40% vs the audit (574 kB). Before/after table. |
| P-03 | The binding-mismatch check runs **before** the weekly-billing `completed` short-circuit. Tests: renewal with wrong amount, wrong currency or wrong order → `MISMATCH_REVIEW`. |

## Done when
- [ ] Every row is ✅ or ⏸ with a reason.
- [ ] Perf targets met or explained.
- [ ] e2e green in CI.

End-of-phase protocol. Next: `09-batch6-p3-polish.md`.
