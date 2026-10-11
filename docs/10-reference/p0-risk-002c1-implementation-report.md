# P0-RISK-002C1 implementation report

Date: 2026-10-11. Repository: `/home/prime24/prop firm`. Branch: `main`. Base HEAD and preflight remote main: `c4f89a554533c1118165c37bbc470fd429079156`.

## P0-RISK-002C1-L1-IMPL — canonical lock-order correction

### A. Implementation status — COMPLETE (local implementation and validation)

Implemented the authorized lock correction only. All required local L1 validation gates passed. Independent Antigravity review and CTO acceptance remain pending; this does not complete the original C1 balance-evidence milestone. Migration 0035, the balance journal and daily rollover recovery remain **NOT IMPLEMENTED**.

Preflight matched local and advertised remote `main` at `c4f89a554533c1118165c37bbc470fd429079156`, with an empty index and exactly the six expected existing files. Those files were preserved; their initial bytes and hashes were copied outside the repository before editing. The original reproducer SQL, observed legacy cycle and rollback assertions remain below and in the test. No ordinary development database was queried, reset or migrated.

### B. Exact confirmed lock cycles

The original PostgreSQL reproducer confirms settlement owning trading while joined payout authority owns funded and waits for trading; settlement's full Universal close then waits for funded. PostgreSQL reports `40P01`. The preserved test intentionally executes the **pre-fix** joined query, so its expected deadlock remains a historical regression baseline rather than current production SQL.

Source-confirmed related inversions were also corrected: payout cancellation previously held a payout row and updated funded before trading, while request's second replay lookup could lock payout after account authority; the Worker prelocked funded/instance before updating trading; scaling review and activation replay took funded before joined instance/trading locks. Funded finalization's joined trading/instance lock had no guaranteed planner order and updated funded after instance authority. These secondary pre-fix cycles were not independently reproduced as full business lifecycles. Their corrected interactions have the bounded tests described in G.

### C. Canonical lock protocol implemented

Discover relationships without exclusive row locks. Acquire trading, then funded, then instance authority using separate SQL statements. Only then acquire payout, scaling progress/generation or breach rows. Read current ownership, identity, balances and statuses under the acquired locks; retain existing expected-version checks and conditional writes. Timestamps do not determine lock order. A changed instance causes transaction abort/rediscovery rather than taking a replacement trading lock while funded is held. Initial activation without an existing trading row locks funded, validates that no instance appeared and inserts only new, uncommitted account/instance rows.

No shared schema/helper package or broad rewrite of `loadFundedAccount()` was introduced. Settlement's original account-first transaction, amounts, costs and idempotency remain unchanged. Funded-only creation/mode-selection and Universal initial provisioning do not lock an existing trading row and were not globally rewritten. This is a protocol for the reviewed trading/funded interactions, not a claim covering every user, administrative or foreign-key lock in the repository.

### D. Payout authority and transitions

[Universal payout service](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts):

- `authority()` uses non-locking instance discovery, explicit trading → funded → instance locks and a fresh post-lock identity/ownership/purpose read. Stale discovery throws `PAYOUT_ACCOUNT_AUTHORITY_CHANGED` and rolls back.
- `request()` retains both fingerprint/owner replay checks. Neither replay read obtains a payout-row lock; a pure replay returns a committed snapshot without requesting account authority. New requests serialize on account authority, recheck the replay key and eligibility, and retain the unique key and atomic request/status/outbox writes.
- `lockedPayout()` discovers the payout without locking, obtains account authority, then locks and revalidates its payout row. `transition()` and `markPaid()` use this sequence for every action, preserving expected-version, approval/cancellation, provider evidence, gross debit, ledger and PAID-count progression checks.
- `unlockAccount()` uses authority already held by the caller and writes trading before funded. It unlocks only ACTIVE-instance, PAYOUT_LOCKED-funded, LOCKED-trading authority owned by `PAYOUT_ACTIVE`; it cannot revive BREACH_PROCESSING or FAILED authority. Ended-instance discovery permits cancellation and confirmed-provider replay after breach while leaving terminal account states intact. New PAID settlement still requires an ACTIVE instance.

No automatic payout retry is added. A failed transaction can be retried with its existing business idempotency identity. Provider transfer and ledger writes remain inside the original PostgreSQL transaction; external provider execution was not performed.

### E. Funded inactivity Worker

[FundedInactivityWorker.runOnce()](../../apps/worker/src/funded-inactivity.ts) discovers a bounded candidate list without funded/instance row locks, then processes each candidate in its own transaction. It obtains trading → funded → instance with `SKIP LOCKED`; a skipped candidate returns zero and emits no event. A fresh locked read checks the same active instance, owner/purpose, ACTIVE trading/funded statuses, Universal mode and latest deadline.

All three conditional state changes must return one affected row or the candidate transaction rolls back. The failure outbox record follows those successful changes. The return value counts committed failures rather than discovered candidates. Candidate transactions use a 1-second lock timeout and 5-second statement timeout. Previously committed candidates remain committed if a later candidate errors; the next run rediscovers only eligible state and does not repeat their failure events. No batch transaction holds one account's child locks while acquiring another account's trading authority.

### F. Scaling and breach-finalization compatibility

[Funded persistence](../../apps/api/src/modules/funded/infrastructure/drizzle-funded-persistence.ts) now uses local `lockLifecycleAuthority()` in `submitScalingReviewInTransaction()` and `activateFundedAccountInTransaction()`. `loadActiveInstance()` locks only the instance after explicit trading/funded authority. Scaling locks instance before progress/generation and keeps existing baseline, mode, status, generation, admin, review, rule and optimistic checks. Trading remains ACTIVE during review/HELD workflows, so account operations can overlap; lifecycle rules do not provide mutual exclusion. Even a SCALING close that does not extend Universal inactivity competes for the same trading authority.

Standalone `activateFundedAccount()` retries only the specific discovery-change error, up to three complete transaction attempts. That error occurs before plan generation or writes. Transaction-bound activation propagates the conflict to its transaction owner. Corrupt multiple-ACTIVE-instance data still rejects with the original `FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR`; it is not retried as a normal discovery race.

[DrizzleFundedStaticRiskPersistence.finalize()](../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts) now explicitly locks trading → funded → instance → breach. It rechecks linkage and the current active instance for a new finalization, while retaining already-FINALIZED replay, settled proof, exposure and conditional-status checks. This prevents a joined instance-first acquisition from opposing the new authority protocol. Existing claim, risk formulas, liquidation accounting and rollover code remain unchanged.

### G. Actual concurrency-test evidence

The [retained/expanded suite](../../apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts) passes 12 tests, including the original expected-deadlock reproducer. It composes built Engine and Worker classes with API services against a factory-created isolated PostgreSQL database. Test wrappers change scheduling at query boundaries; they do not mock SQL results or business outcomes. Connections are independent, expected waits are observed using `pg_blocking_pids()`, and new business-method transactions have an 8-second SQL timeout plus 3-second wait-observation deadlines and 15-second test bounds. The Worker retains its tighter production bounds.

| Requested interaction                | Executed evidence and asserted outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settlement / payout authority        | Pause actual `close()` after trading lock; actual `request()` waits; close commits +50, payout snapshots 350 eligible profit; one payout, exact 5350 balance and compatible locked states.                                                                                                                                                                                                                                                                                                                       |
| Settlement / inactivity              | Actual close holds trading; actual Worker skips it. After close, extended Nov 10 deadline prevents failure. A separate discovery barrier lets close extend the deadline before Worker locking; fresh revalidation also skips failure.                                                                                                                                                                                                                                                                            |
| Cancellation/rejection / settlement  | Actual settled-close replay owns trading while actual CANCEL or REJECT waits; replay causes no second financial effect and transition restores compatible ACTIVE authority.                                                                                                                                                                                                                                                                                                                                      |
| PAID / settlement                    | Same replay race with actual `markPaid()`, exact 100 gross debit (5350 → 5250), one ledger and confirmed provider replay without another debit.                                                                                                                                                                                                                                                                                                                                                                  |
| Identical requests                   | Two actual concurrent requests with one key return one payout ID and one request status event; unchanged 5300 balance.                                                                                                                                                                                                                                                                                                                                                                                           |
| Breach finalization / unlock         | Explicit isolated recovery fixture with a processing breach and pending payout; actual finalizer holds trading, actual cancellation waits, then cancels after failure without reviving funded/trading/instance. Finalization replay remains terminal. This does not certify the full claim-to-provider lifecycle.                                                                                                                                                                                                |
| Scaling review / settlement          | Added test in [funded lifecycle suite](../../apps/api/src/modules/funded/infrastructure/drizzle-funded-persistence.integration.test.ts): actual HOLD review waits behind controlled settlement SQL on trading; a third connection can still lock funded NOWAIT. Settlement writes +50 and a funded timestamp, commits, then review produces one HOLD with exact 100050 balance. This side is controlled SQL, not the complete Engine close method; SCALING close itself does not update Universal inactivity.    |
| Instance replacement after discovery | Pause actual payout discovery; replace linkage using isolated fixture rows; stale request rolls back with zero payouts; same-key retry discovers the replacement and creates one payout, with no mutation of the old trading row. This is an explicit synthetic relationship replacement, not an offered Universal reset/scaling feature.                                                                                                                                                                        |
| Victim rollback / retry              | Inject a conflicting admin-row lock after the actual request INSERT on its same PostgreSQL connection; a separate transaction owns admin and waits for trading. Observe a real `40P01`, permit either victim, release/rollback and retry the same request key. If request is victim, payout/account effects are absent before retry; if it survives, retry is replay. Final outcome has one payout/status event and no balance/ledger change. The injected lock is test-only, not current payout production SQL. |
| Failure event idempotency            | Two actual Worker instances concurrently inspect a genuinely expired account; total committed failures is one; subsequent run is zero; exactly one failure outbox record and all three states FAILED.                                                                                                                                                                                                                                                                                                            |

The corrected-protocol cases observed no unexpected deadlocks. The two expected `40P01` tests prove old-cycle evidence and transactional recovery, not mathematical deadlock freedom. Cancellation/PAID races use close replay because payout creation requires zero open positions/orders; no claim is made that a fresh close and a newly eligible payout can both start on an already payout-locked account.

### H. Idempotency and financial invariants

Tested exact NUMERIC balance conservation, +50 close settlement once, 100 gross PAID debit once, one payout/request event for a duplicate key, one paid ledger for provider replay, no false inactivity failure after settlement, one real inactivity failure/outbox, stale-instance rollback and no terminal-authority resurrection. Existing payout and historical funded lifecycle suites retain provider conflicts, progression, version, scaling baseline/floor and activation replay coverage. No formula, split/minimum, purchased rule, daily boundary, account-event writer or weekly subscription behavior was changed. Existing development histories remain untouched.

### I. Full validation results

All PostgreSQL tests used `APP_ENV=test NODE_ENV=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=test`, with a local base URL naming `pipzora_risk_c1_test` on `127.0.0.1:5433`. Credentials are omitted. Only factory-created `_test_vitest_...` databases received migrations 0000–0034 and synthetic fixtures; test utilities closed and destroyed them. No test reset/migration targeted the ordinary development database. The cross-application suite requires Engine and Worker builds before execution.

Commands below ran from the repository root; focused paths are relative to each filtered application's directory.

| Command                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Final result                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm --filter @propfirm/api exec vitest run src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts src/modules/payouts/infrastructure/drizzle-competition-prize-payout-service.integration.test.ts src/modules/funded/infrastructure/drizzle-funded-persistence.integration.test.ts src/modules/funded/infrastructure/drizzle-universal-funded-service.integration.test.ts --maxWorkers=2 --hookTimeout=30000` | PASS: 5 files, 63 tests; includes 12 focused tests and 44 historical funded lifecycle tests.                                                                                  |
| `pnpm --filter @propfirm/engine exec vitest run src/modules/orders/infrastructure/postgres-position-close-persistence.integration.test.ts src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.integration.test.ts --maxWorkers=2 --hookTimeout=30000`                                                                                                                                                                                                                                                             | PASS: 2 files, 38 tests; includes funded finalization/liquidation.                                                                                                            |
| `pnpm --filter @propfirm/api exec vitest run src/modules/payouts/domain src/modules/payouts/application src/modules/funded/domain src/modules/funded/application --maxWorkers=2`                                                                                                                                                                                                                                                                                                                                                 | PASS: 4 files, 91 tests.                                                                                                                                                      |
| `pnpm --filter @propfirm/worker test`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | PASS: 3 files, 9 tests. Inactivity PostgreSQL business methods are covered in the 12-test cross-application suite; there was no pre-existing standalone inactivity test file. |
| `pnpm --filter @propfirm/engine test`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Initial run FAIL: 453 passed, 1 failed; realtime subscription assertion described below.                                                                                      |
| `pnpm --filter @propfirm/engine exec vitest run src --exclude 'src/**/*.integration.test.ts' --maxWorkers=2`                                                                                                                                                                                                                                                                                                                                                                                                                     | PASS: all 37 files, 454 tests on the bounded rerun.                                                                                                                           |
| `pnpm exec vitest run tests/boundaries/import-boundaries.test.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                | PASS: 1 file, 5 tests.                                                                                                                                                        |
| `pnpm --filter @propfirm/api typecheck`, `build`, `lint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | All PASS.                                                                                                                                                                     |
| `pnpm --filter @propfirm/engine typecheck`, `build`, `lint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | All PASS.                                                                                                                                                                     |
| `pnpm --filter @propfirm/worker typecheck`, `build`, `lint`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | All PASS.                                                                                                                                                                     |
| Explicit 11-path Prettier check with `--ignore-path /dev/null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | PASS, including the five Markdown files.                                                                                                                                      |
| `git diff --check`, explicit untracked whitespace, manifest/preservation and document-link checks                                                                                                                                                                                                                                                                                                                                                                                                                                | PASS.                                                                                                                                                                         |

Initial failures and corrections are retained: the first lifecycle run exposed concurrent initial activation discovery and was corrected with the bounded pre-write transaction retry; a subsequent corrupted-multiple-instance assertion exposed an incorrectly classified conflict and was corrected to preserve the original integrity error. The first expanded fixture run used nonexistent checkout columns; the fixture was corrected to name actual schema columns. Later complete API integration validation passed all 63 tests.

The initial expanded Engine unit run failed the unchanged realtime assertion at `apps/engine/src/modules/realtime/presentation/trader-realtime-server.test.ts:249`: expected one QUOTE frame, observed two. No realtime code/test was changed. The complete rerun with two workers passed all 454 tests. Scheduling sensitivity is a possible explanation, not a proven root cause; no baseline-checkout reproduction was performed and the first failure is not represented as an inherited baseline PASS.

Full repository/frontend/other integration suites, migration metadata checks and CI were NOT RUN for L1; no schema/migration file changed. No deployment, ordinary local service restart or production proof is claimed. The focused cross-application test is executed explicitly and is not added to the package's existing integration script; review/CI callers must use the command and build prerequisites above.

### J. Exact changed-file manifest

Eleven paths; nine tracked modifications and two pre-existing untracked additions. All are unstaged/uncommitted:

- `apps/api/src/modules/funded/infrastructure/drizzle-funded-persistence.integration.test.ts`
- `apps/api/src/modules/funded/infrastructure/drizzle-funded-persistence.ts`
- `apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts`
- `apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts` (preserved and expanded untracked test)
- `apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts`
- `apps/worker/src/funded-inactivity.ts`
- `docs/04-backend/database.md`
- `docs/05-trading-engine/risk-management.md`
- `docs/10-reference/changelog.md`
- `docs/10-reference/p0-risk-002c1-implementation-report.md` (preserved untracked report)
- `docs/11-roadmap/current-state.md`

Four production source files, two test files and five documents. No other tracked/untracked path, schema, migration journal/count assertion, dependency or environment file changed. The preserved documentation worktree remains untouched.

### K. Unresolved risks

Finite controlled schedules do not prove global deadlock freedom or deployed recovery. Antigravity must review separate-lock revalidation, ended-instance cancellation/provider replay, stale discovery handling and per-candidate Worker commits. Application-managed retries must keep the original business identity and run the whole transaction; payout and scaling conflicts are surfaced rather than retried automatically. Lock families outside the reviewed trading/funded interactions and full live provider/restart workflows are not certified. The unrelated realtime first-run failure remains documented despite the passing rerun.

The original C1 work still needs the missing 002B-R1 report, accepted protocol and a separately authorized evidence implementation/validation. No trustworthy historical anchors were fabricated. The later UTC boundary capture, serialized cutover, intermediate-day recovery, duplicate/restart and event coordination milestones remain blocked. L1 supplies no basis to activate archived P2-006 or relax READY containment.

### L. Local Git state

`main` remains at `c4f89a554533c1118165c37bbc470fd429079156`, matching preflight remote main. The index is empty. No branch, stash, reset, staging, commit, push, merge, other-worktree edit or deployment occurred. Final status, tracked diff/stat, untracked inventory and HEAD checks match the eleven-path manifest. Stop here for independent review; Git delivery is not authorized.

**READY FOR ANTIGRAVITY REVIEW** — L1 lock correction only.

## Original P0-RISK-002C1 blocker report — preserved historical evidence

The following A–L sections record the pre-L1 stop and original six-file manifest. Statements about unmodified production source and unrun implementation gates refer to that earlier task, not the L1 corrections above. The balance-journal/migration stop still applies.

## A. Implementation status — BLOCKED

Stopped at the explicit lock-safety boundary before implementing the balance journal. A controlled isolated PostgreSQL test reproduced an existing funded/trading lock inversion with SQLSTATE `40P01`. This is a passing **blocker reproducer**, not a passing implementation gate. The requested transactional evidence foundation is **NOT VERIFIED / NOT IMPLEMENTED**.

The required P0-RISK-002B-R1 Antigravity design report was not found in the checkout, the preserved documentation worktree, or available attachments. Its location was requested during this task. The available P0-RISK-002 containment report supplied the writer inventory, but cannot substitute for the requested design input or an accepted common lock protocol.

## B. Exact migration and schema changes

None. Migration 0035 was not created or applied. The canonical migration history remains 0000–0034. No schema, migration metadata, migration-count assertion, dependency or production source was changed. Existing development data was not rewritten or reset.

## C. Balance writers inspected; journal coverage

No writer has been instrumented by this task. Source inventory:

- [Position close persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts): full/partial close, SL/TP, news, competition and liquidation settlement update balance by exact net P&L. Full funded closes also update funded inactivity state later in the transaction.
- [Admin adjustment](../../apps/engine/src/modules/orders/application/admin-balance-adjustment-service.ts): account-locked approved balance replacement; an unchanged target already rejects with `BALANCE_UNCHANGED`.
- [Universal payout](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts): PAID settlement debits the approved gross amount inside the payout/ledger transaction.
- [Challenge lifecycle](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts): initial/next-phase/reset account insertion and activation paths.
- [Universal funded service](../../apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts) and [funded persistence](../../apps/api/src/modules/funded/infrastructure/drizzle-funded-persistence.ts): funded provisioning, activation, historical resets/scaling and account instances.
- [Competition service](../../apps/api/src/modules/competitions/competition.service.ts): initial/replacement competition account insertion; competition rules must remain distinct.
- [Challenge breach finalization](../../apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts): assigns `balance = proof.finalBalance` and must also be covered if that assignment changes balance. It cannot silently be excluded as a status-only writer.

Opening execution does not independently debit closed balance. Non-balance status/equity/version updates are not balance mutations.

## D. Dedicated balance version and journal invariants

Not implemented. `trading_accounts.version` remains a general account-state version and must not be reused as a dedicated balance counter. The follow-up must prove atomic account-scoped increments, before/delta/after NUMERIC reconciliation, immutable entries, unique business-source identity, no version consumption for unchanged balances, and rollback of all effects. Timestamps cannot order authoritative history.

## E. Database-trigger enforcement

Not implemented or verified. No claim is made that PostgreSQL currently rejects a changed balance with missing evidence. Any deferred-trigger design must validate every captured OLD/NEW transition, including multiple changes to the same account inside one transaction, rather than validating only the final account row.

## F. Exact lock blocker and concurrency evidence

The [retained reproducer](../../apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts) provisions a real Universal funded account using the existing service in a factory-created isolated database. It then executes the relevant existing lock queries on three independent pooled PostgreSQL connections. It does not call the complete payout/settlement business methods and does not certify their full lifecycle behavior.

Observed cycle:

1. Settlement transaction locks `trading_accounts`, as `PostgresPositionClosePersistence.close()` does before financial work.
2. Payout authority executes the existing joined `FOR UPDATE OF funded,trading` query, without planner forcing. The test observes its wait through `pg_blocking_pids()` and confirms that it already owns the funded row using a third connection's `FOR UPDATE NOWAIT`, which rejects with `55P03`.
3. Settlement executes the existing full-close funded inactivity UPDATE. It waits for the funded row, creating `trading -> funded -> trading`.
4. PostgreSQL aborts one participant with `40P01`; the test releases that transaction, awaits the survivor and rolls both back. It verifies unchanged trading balance/version and funded inactivity/version.

Timeouts bound the test: each transaction has an 8-second statement timeout, lock-wait observation has a 3-second deadline, and the test has a 15-second limit. The test permits either PostgreSQL deadlock victim; it does not rely on serial execution or arbitrary sleep to assume a lock was acquired.

A separate source-confirmed inversion exists inside payout operations: `request()` initially checks a payout replay row, then locks funded/trading authority and checks the replay row again; `markPaid()` and rejecting/cancelling `transition()` acquire a payout row before account authority. This second cycle was inspected, not separately reproduced.

A payout-only trading-first reorder is not a verified correction: existing funded persistence takes the funded row before active instance/trading locks, while funded breach finalization takes trading/instance before updating funded state. The funded inactivity Worker also locks funded/instance before updating trading. Merely serializing payout methods cannot resolve the reproduced settlement-versus-authority cycle. A safe change needs one coordinated protocol and deterministic lifecycle/replay/concurrency tests across these paths; changing the payout query alone would leave an inversion elsewhere. Under the CTO instruction to stop when the inversion cannot be safely resolved by the small foundation change, no lock reorder was attempted.

## G. Existing development accounts

No accounts were changed or classified using ordinary development database queries. No historical entries or anchors were fabricated. Existing accounts still lack the proposed trustworthy initial balance anchor and cannot be represented as having complete evidence. The future migration must distinguish pre-existing unanchored accounts from new accounts with an initial anchor created in the provisioning transaction. No destructive local reset is authorized or performed.

## H. Test commands, counts and failures

Environment for the reproducer: `APP_ENV=test NODE_ENV=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true MIGRATION_MODE=apply MIGRATION_DEPLOYMENT_CONTEXT=test`; the local PostgreSQL base URL names `pipzora_risk_c1_test` on `127.0.0.1:5433`. Only a random factory-created `_test_vitest_...` database received migrations and test records; it was closed and destroyed by the existing test utilities. No ordinary development database migration/reset or service restart occurred. Credentials are omitted.

| Command                                                                                                                                                                                          | Result                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| `pnpm --filter @propfirm/api exec vitest run src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts --maxWorkers=1 --hookTimeout=30000` with the test environment above | PASS: 1 file, 1 test; expected `40P01` proves the blocker.        |
| `pnpm --filter @propfirm/api typecheck`                                                                                                                                                          | PASS.                                                             |
| `pnpm exec eslint apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts --max-warnings 0`                                                                     | PASS.                                                             |
| Explicit six-path Prettier check with `--ignore-path /dev/null`                                                                                                                                  | PASS: all six paths, including Markdown with the ignore override. |
| `git diff --check` and explicit untracked whitespace checks                                                                                                                                      | PASS: tracked and both untracked additions.                       |

Full database/Engine/API affected integration suites, migration/schema checks, existing risk/payout regressions, other package typechecks/lint and affected builds were **NOT RUN** after the stop condition. There is no journal implementation to validate, and no overall financial correctness, CI, deployment or deadlock-freedom PASS is claimed.

## I. Documentation updates

Updated the four requested canonical documents with the blocked task status and a link to this report: risk management, database, current state and changelog. This report records the outcome under the existing reference-report convention. The original containment implementation report and P0-BR-002 report remain unchanged.

## J. Remaining rollover recovery dependencies

Supply the requested 002B-R1 report and establish/verify the common lock protocol before resuming the balance-evidence implementation. Then implement migration 0035, dedicated balance versions, immutable journal/database enforcement, truthful new-account anchoring, explicit unanchored-account handling and all writer coverage; pass the complete requested validation matrix. A subsequent explicitly approved milestone must still prove serialized UTC cutover, midnight boundary capture, intermediate-day recovery, duplicate/restart behavior and account-event coordination. A journal alone does not prove balances at midnight or complete rollover recovery.

P0-RISK-002A containment, READY behavior, risk formulas, `reference_equity` and archived P2-006 Worker remain unchanged. No scheduled external account-event writer, catch-up, weekly subscription transformation or fabricated daily state is added.

## K. Exact changed-file manifest

Six paths, all unstaged/uncommitted:

- `apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts` (new blocker reproducer)
- `docs/04-backend/database.md`
- `docs/05-trading-engine/risk-management.md`
- `docs/10-reference/changelog.md`
- `docs/10-reference/p0-risk-002c1-implementation-report.md` (this new report)
- `docs/11-roadmap/current-state.md`

## L. Git delivery state

`main` at `c4f89a554533c1118165c37bbc470fd429079156`; preflight local/remote SHA matched and the index/worktree were clean. Changes remain unstaged and uncommitted. No branch, stash, reset, staging, commit, push, merge, other-worktree modification or deployment occurred. The independent implementation-review readiness marker is deliberately withheld because the foundation and required gates have not passed.
