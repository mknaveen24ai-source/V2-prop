# Phase 3 trading reliability operations

This is an uncommitted implementation pending independent review and CTO acceptance. No deployment or production migration is authorized. Local disposable tests and benchmarks do not prove production capacity or recovery.

Friday authority remains per instrument: its verified close minus 15 minutes blocks new exposure and cancels openable working orders. Durable account events and outbox events record cancellations; executed orders are preserved. The planner handles at most 50 financial parent accounts in one transaction, in UUID order. Repeated runs resume undiscovered work without a cursor that could skip candidates.

Unresolved close intents retain their original identity, attempt history and version-specific command keys. They remain restricted and become claimable only during a currently verified executable session. This covers holidays and delayed openings without assuming Monday hours. Settlement rechecks the schedule and genuine current-feed quote after account locking. A history gap remains quarantined even when a restricted Friday settlement succeeds. Neither cancellation nor close-only recovery grants opening or capital authority. A continuous UTC fence is never bypassed.

Migration `0041_phase3_friday_recovery.sql` adds narrow Friday reduction/cancellation contexts and updates the existing financial guards. It does not rewrite applied SQL, historical snapshots, principal or risk policy. Review the new function grants for Engine and Worker separately. PUBLIC cannot execute these functions; non-owner runtime roles need explicitly reviewed least-privilege grants before release. Only Engine needs `begin_friday_close_reduction(uuid,uuid,text,timestamptz)`; both Engine and Friday planner Worker need `begin_friday_order_cancellations(uuid[],uuid,timestamptz)`. Owner-based disposable tests do not prove production-role grants.

## Verified schedules

Operations publishes schedules through the existing authenticated, permission-checked, CSRF-protected and audited Admin endpoint. Record the actual provider/broker authority, reference, approval, verification instant, timezone, explicit dated DST instants, exceptions/holidays and validity window for each configured instrument. Review upcoming expiry before each trading week. Missing, stale, suspended or contradictory newest schedules fail closed for opening exposure. Production publication rejects obvious test/mock/synthetic provenance. A provenance string is not independent confirmation of broker hours.

`INSTRUMENT_SCHEDULE_WARNING` reports missing/stale/conflicting schedules and validity ending within 24 hours. `SYMBOL_FEED_STALLED` and `SYMBOL_FEED_RECOVERED` are transition events during verified executable sessions; scheduled closures do not trigger feed-stall alerts. The checks never make cached prices executable. Automated calendar ingestion remains deferred until an authoritative source is selected and approved.

## Pool and recovery limits

| Variable                        | Default per process | Valid range |
| ------------------------------- | ------------------- | ----------- |
| `API_DATABASE_POOL_MAX`         | 10                  | 1–64        |
| `ENGINE_DATABASE_POOL_MAX`      | 8                   | 3–64        |
| `WORKER_DATABASE_POOL_MAX`      | 2                   | 1–64        |
| `UTC_RISK_RECOVERY_CONCURRENCY` | 4                   | 1–32        |

Effective UTC lanes are at most the Engine pool maximum minus two, with a minimum of one lane. Engine pools below three connections are rejected because ownership retains a dedicated connection. These reserved slots are a concurrency bound, not a guarantee of low latency. Each lane retains chronological per-account recovery, a committed freeze and an independent visibility witness. New work stops on ownership/shared infrastructure failure; started lanes drain before return. Only durable account quarantine permits independently proven healthy accounts to remain eligible.

Budget the sum of maximum connections across every API, Engine and Worker process, plus operational Admin SQL sessions, migration, monitoring, maintenance and a recovery reserve. Browser Admin uses API connections, not a separate application PostgreSQL pool. Compare that budget with PostgreSQL capacity and service/process replicas before changing any limit. The supported range is validation, not a sizing recommendation. Do not raise PostgreSQL limits or deploy larger pools based on this document.

A local benchmark uses only factory-created disposable databases:

```bash
APP_ENV=test MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=test \
ALLOW_DESTRUCTIVE_TEST_DATABASE=true DATABASE_URL="$DISPOSABLE_TEST_DATABASE_URL" \
BENCHMARK_ACCOUNTS=2000 BENCHMARK_CONCURRENCIES=1,4 \
pnpm exec tsx apps/engine/src/benchmarks/utc-boundary.ts
```

It measures freeze/witness and capture/release separately, includes silent accounts and competing account-locked pending-order ingress, and reports database settings, hardware, observed rejection classes and latency. Expected fence rejection is not a dropped command. The connection-acquisition probe is a separate probe, not a p95 for every internal query. The three-second suggestion remains a hypothesis; consult the exact implementation evidence for actual results.

## Structured operational telemetry

Engine and Worker emit `OPERATIONAL_METRICS` every 15 seconds without overlapping samples. Values include readiness/ownership, provider and per-symbol health, tick/accepted-queue statistics, durable pending-order/close-intent backlogs, Worker heartbeat/retry failures, pool counts, and cumulative query/acquisition/order/settlement timings. UTC recovery reports account count, isolated failures, duration and concurrency. Timings are process-local cumulative count/sum/max, not latency percentiles or a hosted monitoring system. Existing non-sensitive failed-job events remain available. Configure collection/alert delivery separately during an authorized release.

There is no new public metrics endpoint, hosted subscription or exposed identity label. No account, trader, wallet, KYC, token, raw SQL or database URL is exported by these metrics. A stale process heartbeat is aggregate evidence and does not identify a failed replica by itself.

## Migration 0040 read-only preflight

Run only against an independently authorized read-only target, with an appropriate read-only database role and compatible source checkout:

```bash
MIGRATION_MODE=check \
PREFLIGHT_ENGINE_RUNTIME_ROLES=reviewed_engine_role \
pnpm --filter @propfirm/database exec tsx scripts/preflight-0040.ts
```

Supply matching `APP_ENV`, `MIGRATION_DEPLOYMENT_CONTEXT` and `DATABASE_URL` through the authorized environment; do not paste credentials into reports. This command never invokes the migrator. It uses a repeatable read-only transaction, checks migration hashes/order and required schema, classifies the exact policy-adoption predicate into likely adoption/quarantine counts, flags missing principal mappings and historical proof gaps, and checks requested Engine function grants. Counts contain no financial record identifiers. API/Worker table/function grants require separate least-privilege review; do not grant Engine recovery functions to ordinary API roles.

An already-applied 0040 is reported explicitly; its current-state classification does not reconstruct its original adoption decision. Missing principal/history remains an operational blocker even when the migration's explicit quarantine path can succeed. Fix chain/schema/privilege blockers, review quarantined outcomes and incompatible legacy evidence, and coordinate binaries and grants under a separately authorized release. This checker is not an actual production migration rehearsal, backup/restore proof, downtime estimate or release approval.
