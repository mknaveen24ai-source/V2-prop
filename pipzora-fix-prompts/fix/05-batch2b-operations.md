ultrathink

# Phase 05 — Batch 2b: Operations (backups, observability, audit trail, reliability, runbooks)

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 04 is marked complete in `FIX_PROGRESS.md`, and the prod compose stack comes up healthy. `DECISIONS.md` #15 and #16 are answered. If #15 isn't, build against vendor-neutral interfaces (OpenTelemetry + Sentry-protocol SDK, which also works with self-hosted GlitchTip) and note that.
**Skills to use if installed:** `postgres-patterns`, `engineering:incident-response`, `operations:runbook`, `engineering:documentation`, `define-security-policy`.

| ID | Done when |
|---|---|
| D-01 | `scripts/backup/backup.sh`:<br>- encrypted (age/gpg) `pg_dump -Fc`<br>- backs up the KYC file store<br>- retention rotation<br>- upload target via env<br>- runs as a scheduled service in prod compose<br><br>`scripts/backup/restore.sh` restores into a **disposable** DB and verifies table row counts plus a checksum of `balance_mutations`, payouts and orders against the source.<br><br>**Restore drill executed on the seeded DB**, with output in FIX_PROGRESS. Written down: PITR steps for managed PG, encryption-key escrow, and RPO/RTO. |
| O-01 | Error tracking SDK in API, Engine, Worker and all 4 SPAs (DSN via env, off when unset), with PII scrubbing that's tested: no emails, names, tokens, wallets or KYC fields in events. Release + environment tags.<br><br>Metrics endpoint on the **internal network only** for each service: HTTP latency/status by route, DB pool use, event-loop lag, outbox age/backlog, reconciliation failures, active risk holds, Engine readiness, breach latency (from FI-03 if available), payout status counts, WS connections.<br><br>`ops/alerts.yml` (Prometheus rule format) with thresholds for: 5xx rate, p95 latency, outbox age, reconciliation failures, payout failures, Engine not ready, worker heartbeat stale, backup not run in 26 h, disk space.<br><br>Optional compose profile `monitoring` (Prometheus + Grafana + one starter dashboard).<br><br>A test event and a test alert are shown firing locally. |
| O-02 + G-01 | A single append-only `admin_audit_events` table (actor id, role, action, target type/id, before/after JSON, IP, UA, request id, timestamp), with an UPDATE/DELETE-blocking trigger. It's written **in the same transaction** as each admin action.<br><br>A test enumerates every admin/support mutation handler (via Nest discovery) and asserts each writes an audit row.<br><br>Immutability triggers added to the other audit tables (`admin_operational_actions`, `rule_audit_history`, `coupon_campaign_audit`, `payout_status_events`, …).<br><br>Admin UI: a read-only audit log view with filters. |
| R-02 | `unhandledRejection` and `uncaughtException` handlers in API, Engine and Worker: structured log + error report + flush + `exit(1)`. Test with a child process. |
| R-03 | Worker `stop()` is async: it stops scheduling, awaits in-flight jobs up to a configurable timeout, then closes the pool. Test: SIGTERM during a running job → job completes or is released cleanly, no error logs. |
| R-04 | Readiness uses its own dedicated 1–2 connection pool with a short timeout; liveness checks the process only. Re-run the Phase 02 spike test: 0 readiness 503s caused by pool saturation. |
| R-05 | Worker heartbeat (internal HTTP `/health` + a heartbeat row with a timestamp) plus a compose HEALTHCHECK and an alert on a stale heartbeat. |
| L-04 | Add `SECURITY.md` (auth model per surface, roles/permissions matrix, secrets handling, key rotation, vuln disclosure contact placeholder for me to fill), `CODEOWNERS`, and `LICENSE` (ask me which; default "Proprietary — all rights reserved"). |
| L-05 | `RUNBOOK.md` with real, tested commands for:<br>- deploy and rollback<br>- run/rollback migrations (forward-fix)<br>- restore DB<br>- rotate each secret/key class (JWT, internal, KYC/payout AES using the S-02 key ids)<br>- scale API/Worker<br>- Engine outage<br>- payment provider down<br>- market feed down<br>- suspected payout fraud<br>- leaked secret<br><br>Each has a symptom → check → action → verify → escalate format. Replace the placeholders in `docs/08-infrastructure/incident-runbooks.md` or link to RUNBOOK.md. |

## Done when
- [ ] Restore drill passed.
- [ ] Error event and alert shown firing.
- [ ] Audit coverage test green.
- [ ] Reliability tests green.
- [ ] Docs committed.

End-of-phase protocol. Next: `06-batch3-fraud-compliance.md`.
