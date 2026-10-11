# Competitions

**Status:** separate competition API, schema, Engine risk/execution paths, Worker scheduling, governance, leaderboard and reward code exist. PostgreSQL and UI coverage exists, including P2-005. This review did not run a live competition.

## Lifecycle and participants

The API owns configuration, registration, lifecycle actions, disqualification/correction, finalization and reward authority. The Worker executes scheduled transitions using durable locks/deduplication. Engine-owned competition accounts trade under a competition snapshot rather than the One-Step evaluation contract.

Participant types include `REAL`, `TEST`, `DEMO` and `SIMULATION`. Public ranking and prize ranking are distinct: non-real participants, disqualified entries and withdrawn entries cannot receive prize rank. Filtering a table must never rewrite durable rankings.

Admin routes expose configuration, health/reconciliation, participant filters and audited actions under competition permissions. Support has a restricted competition read surface. Trader routes offer registration/join, rules, entry and leaderboard views.

## Rewards and invariants

Reward handling separates free challenges from cash prizes. Free-challenge fulfillment uses an authenticated internal API command. Cash prize payout requires the implemented eligibility/KYC workflow; a finalized rank is not proof that money was sent.

Keep competition balances, purpose, limits, rule snapshots and rewards separate from purchased evaluation and funded accounts. Preserve action-window, CSRF, reauthentication, four-eyes and actor/reason checks implemented by the selected controller/service. Do not award a prize to a seeded test participant.

## Sources, configuration and validation

Read [shared competition policy](../../packages/shared/src/competitions/index.ts), [API module](../../apps/api/src/modules/competitions/), [schema](../../packages/database/src/schema/competitions/competitions.ts), [Engine competition module](../../apps/engine/src/modules/competitions/), and [Worker](../../apps/worker/src/competition-worker.ts).

API/Engine/Worker integration suites are described in their manifests and [testing guide](../03-development/testing-guide.md). Scheduling requires the running Worker and database, not a browser timer. Provider connectivity, deployed scheduler supervision and real prize settlement remain unverified.
