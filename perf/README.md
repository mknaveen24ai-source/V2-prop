# Performance tests (Phase 02, Part 4)

Run against the disposable security stack in production mode (`NODE_ENV=production`, built `dist/`), seeded with `tools/test-harness/seed`. Nothing here touches the dev containers.

```bash
pnpm build
SEC_PERF_PROBE_DIR=$PWD/perf/results SEC_HARNESS_INGEST=true node security-tests/stack.mjs up
export SEED_PASSWORD='<12+ chars, your choice>'
(cd tools/test-harness && APP_ENV=test SEED_ALLOW_DATABASE=pf_sec_test \
  pnpm seed --stack ../../security-tests/.state/stack.json --concurrency 32)   # ~22 min

node perf/run.mjs api-load.js PROFILE=load      # 500 VUs, 10 min
node perf/run.mjs api-load.js PROFILE=stress    # ramps until >5 % errors, then aborts
node perf/run.mjs api-load.js PROFILE=spike     # 0 → 5× peak in 30 s, then recovery
node perf/run.mjs api-load.js PROFILE=soak SOAK_MINUTES=30
node perf/run.mjs ws-fanout.js SOCKETS=100      # also 1000, 5000; fails on any unexpected close (R-08)
# Order permission depends on active rolling coverage, account/risk authority and verified executable
# market sessions. Weekend market closure remains an independent trading restriction.
# The stack runs on the real clock. On a weekday restart without an advance. On a weekend, seed and
# settle purchases on the real clock, restart with SEC_CLOCK_ADVANCE_HOURS reaching only 23:57:20 UTC
# (Sunday; Saturday plus 24 h), wait 200 s for the running Engine to witness midnight, then poll the
# Engine's /ready (not only /live). Never advance a stopped stack past midnight: every account is then
# BLOCKED (BOUNDARY_EVIDENCE_UNPROVEN, by design). SEC_CLOCK_AT at `up` makes the seed create no accounts.
SEC_PERF_PROBE_DIR=$PWD/perf/results SEC_HARNESS_INGEST=true \
  node security-tests/stack.mjs restart
node perf/breach-latency.mjs --accounts 2000
node perf/protection-latency.mjs --accounts 400  # SL/TP tick-to-close; uses SEED_PASSWORD above
node perf/outbox-drain.mjs --jobs 10000         # last: completion evaluation mutates attempts
```

Thresholds are encoded in each script, so k6 exits non-zero on a miss: API p95 < 300 ms, p99 < 800 ms and < 1 % errors per endpoint (`lib/common.js`); WebSocket delivery p95 < 250 ms with no failed sockets. Business refusals (409/422 and similar) count as expected responses, not errors.

`perf/run.mjs` writes `perf/results/<script>-<label>.summary.json` plus `.monitor.ndjson` (per-process CPU and RSS, PostgreSQL connections by state, Redis ops/s every 5 s). Services started with `SEC_PERF_PROBE_DIR` add `<service>.ndjson` with event-loop lag, RSS and heap. The stack's PostgreSQL loads `pg_stat_statements` for the slowest-query and `EXPLAIN ANALYZE` pass. Results are git-ignored and summarised in `AUDIT_REPORT.md` §6 and `FIX_PROGRESS.md`.
