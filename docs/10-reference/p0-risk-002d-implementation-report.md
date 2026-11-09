# P0-RISK-002D implementation report

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../01-product/rolling-model-policy.md). Specification: [implementation spec](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

Date: 2026-10-13. Repository: `/home/prime24/prop firm`. Task branch: `task/p0-risk-002d-complete-recovery`. Base and unchanged HEAD: `0a0a1a941a714dc684dabbdb006e0f8059d845df`.

## A. Overall implementation status

The combined implementation adds terminal locking, strict UTC write fencing, evidence-backed closed-balance/equity capture, evaluation/funded rollover, chronological recovery and full-history Engine reconciliation. All changes remain unstaged, uncommitted and unpushed for one independent Antigravity review. The milestone accepts provable recovery or durable, actionable containment; it never calls an unknowable historical interval recovered.

Validation status is recorded in section L. This report does not certify remote CI, deployment, provider operation or unrestricted historical recovery. Ordinary development and production databases were not migrated, queried for evidence, reset or modified. Only factory-created isolated PostgreSQL databases received migration/test DDL and destructive fixture maintenance.

## B. Terminal-finalization lock corrections

Challenge finalization discovers the breach/account relationship without a breach lock, acquires `trading_accounts`, then separately locks challenge → phase → attempt → breach. It rereads identity/lifecycle relationships under those locks. Claim and API lifecycle transactions share the account → challenge → phase → attempt order. Finalization checks flat positions, no working orders and equal final balance/equity; an actual balance change checks execution-day authority and retains the existing breach UUID journal identity. Exact replay creates no second failure event, balance version or financial mutation.

Competition finalization acquires trading account → entry → breach, revalidates purpose, links, disqualification/processing states and actual settled flatness, and preserves journal, financial assignment, final entry values, ranking ownership and outbox semantics. A concurrent finalized replay returns without another committed effect or incremented finalization count. Competition multi-account lifecycle/API operations discover and lock existing trading accounts in UUID order before the parent competition and dependents. After taking the parent, they revalidate the complete membership list. A newly committed member causes `COMPETITION_ACCOUNT_MEMBERSHIP_CHANGED` and transaction abort rather than taking a late account lock under the parent and inverting breach authority. The API retries only that changed-membership error through a bounded whole transaction before domain writes; Worker operations retain their existing bounded retry owner. Capacity and other business errors retain their original outcomes.

The delivered trading → funded → instance protocol is unchanged. No joined `FOR UPDATE` is relied on to establish financial lock order. Finite independent-connection barriers test these schedules; they do not prove universal deadlock freedom.

## C. Actual authoritative UTC midnight design

The risk boundary is exactly **00:00:00.000 UTC**. `reference_balance` and `daily_reference` describe closed balance at that boundary. Market event time, provider/execution time, journal mutation version, commit visibility, effective day, boundary time and durable capture time remain distinct.

1. SQL starts a fixed per-account write-exclusion window 120 seconds before midnight, independently of the scheduler.
2. The coordinator locks the trading account first, draining previously admitted writers, then locks its day authority and records balance/exposure versions, balance, open positions, working orders, purchased rules, fence UUID and creating XID.
3. The freeze transaction commits. A separate transaction locks/read-observes that frozen row with a different XID and records a server-clock witness strictly before midnight. Its own creating transaction is rejected as a witness.
4. All physical balance/exposure changes remain excluded while the committed fence is held. At or after midnight, immutable capture records the boundary timestamp separately from the actual capture timestamp.
5. Each provable day commits daily state and relevant risk/outbox/version effects atomically. A separate release transaction validates current day, all intervening evidence, unchanged financial/exposure versions and frozen rules before clearing the fence.

Design inference: a different transaction observing the committed frozen row before the boundary, together with continuous enforced write exclusion, proves the balance/exposure remained unchanged at the boundary. PostgreSQL exposes committed versions after lock waits, and `clock_timestamp()` reads wall time rather than transaction-start time. [PostgreSQL isolation documentation](https://www.postgresql.org/docs/17/transaction-iso.html), [date/time documentation](https://www.postgresql.org/docs/17/functions-datetime.html).

No stored observation timestamp is labeled a commit timestamp. A row lock alone is not history. A transaction admitted earlier can still commit across midnight; the implementation does not claim absolute commit-time prevention. If the freeze cannot drain and acquire a committed visibility witness before midnight, that interval is unproven. Later balances, `balance_mutations.recorded_at`, current flatness, hot state or a formatted midnight cannot fill that gap. A capture five seconds late is exact-boundary evidence only through the continuously held witnessed fence.

The scheduler polls every five seconds using the shared Engine UTC clock, processing the last 120 seconds and retrying RECONCILIATION_FAILED. Account-specific SQL locks remain the ordinary authority; no global trading row mutex is introduced. The existing single-Engine ownership advisory lock is retained.

## D. Database fencing and migration 0036

[0036_authoritative_utc_risk_fencing.sql](../../packages/database/src/migrations/0036_authoritative_utc_risk_fencing.sql), generated [0036 snapshot](../../packages/database/src/migrations/meta/0036_snapshot.json) and the appended journal entry extend the existing chain without changing 0000–0035. The schema now contains 117 Drizzle table definitions and 118 public tables, including the existing SQL-only operational table; the chain has 37 migrations.

| Storage                       | Evidence and constraints                                                                                                                                                                                                           |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_day_authorities`     | Account PK/FK; starting/effective UTC dates; OPEN/FROZEN/BLOCKED; nonnegative exposure version; provisioning anchor; fence UUID/XIDs; witness before boundary; frozen balance/exposure/rules; explicit block reason and diagnostic |
| `risk_boundary_captures`      | Immutable unique account/day; exact UTC midnight; pre-boundary distinct-transaction witness; capture at/after boundary; closed balance, dedicated balance/exposure versions, historical exposure and rules                         |
| `risk_boundary_quotes`        | Unique boundary/symbol; exact provider time; finite positive ordered bid/ask; provider/feed/received/accepted identity; immutable price evidence and irreversible conflict marker                                                  |
| `daily_risk_states` additions | Nullable equity; LEGACY_UNVERIFIED / PROVISIONING_VERIFIED / UTC_FENCE_VERIFIED; balance version; capture FK; UNAVAILABLE / VERIFIED_FLAT / VERIFIED_MARKET equity evidence; durable quote references                              |

Legacy daily rows preserve all original fields and receive no invented balance-version link, midnight capture or quote proof. Previously numeric legacy equity remains historical, explicitly UNAVAILABLE evidence. Existing accounts receive BLOCKED `LEGACY_BOUNDARY_HISTORY_UNPROVEN` with null starting/effective day and no invented provisioning balance, even when a 0035 creation journal exists. No retrospective exception is inferred from it.

Verified combinations require finite numeric amounts, explicit non-null equity, flat equity equal to balance or coherent market quotes linked to a matching account/day/version capture. The insert guard checks original creation anchor and purchased snapshot/floor for provisioning, and exact capture/quote identities and floor for UTC rows. Verified daily rows and captures reject UPDATE/DELETE. Quotes may only gain a conflict flag without changing any price/source/time field. Custom SQL functions/triggers accompany the generated Drizzle table/check metadata.

One shared account-day SQL contract guards all balance changes and all position/order/execution INSERT/UPDATE/DELETE effects. It rejects a non-current/frozen/blocked day, server-clock rollback relative to authority observations and new writes in the pre-midnight window. Actual execution adapters additionally pass immutable execution time and reject day reassignment after replay lookup. The account lock is retained until COMMIT/ROLLBACK. The original 0035 trigger still owns balance versions, immutable mutation evidence and source-event uniqueness; it is not replaced by another ledger.

PUBLIC DML/TRUNCATE on new authority/evidence tables and EXECUTE on mutation/cutover entry points are revoked. Non-owner production runtime grants are a reviewed deployment prerequisite. Engine-only quote/fence/recovery functions must have appropriately restricted grants. SQL triggers execute trusted owner routines with fixed search paths and qualified table names. DDL owners/superusers are outside the ordinary DML enforcement boundary. The test clock is replaced by DDL only inside factory-verified databases; there is no production GUC or API clock override.

The populated 0035 → 0036 upgrade test compares complete original account/journal/daily values, exact unverified classification, blocked writes/history and migration replay stability. The original 0035 populated-upgrade test retains its own historical prefix and assertions; the separate new upgrade test covers the complete next step.

## E. Complete balance/exposure writer coverage

| Writer                                                                | Authority and retained effects                                                                                                                                                      |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full/partial/manual/SL/TP/liquidation/news/competition-end settlement | Existing account-first close transaction; replay first; day check before position; original execution UUID journal, commission/margin/P&L, metrics, ledger/events and outbox        |
| Approved Admin balance adjustment                                     | Original account-first governance/break-glass/ledger transaction and adjustment UUID; SQL fence rolls back every effect; capital movement blocks risk evaluation in the same commit |
| Universal funded gross payout debit                                   | Delivered trading → funded → instance → payout protocol, original payout UUID, gross/principal checks, balanced ledger and provider replay; same-commit capital containment         |
| Challenge finalization                                                | Account → lifecycle → breach, settled flatness, day validation for actual balance change, original breach UUID, immutable failure event/replay                                      |
| Competition finalization                                              | Account → entry → breach, revalidated settlement, original breach UUID, final entry values, terminal status and exactly-once settlement event                                       |
| Market opening / pending fill                                         | Account lock before order/position/execution; execution-day validation after FILLED replay; SQL guards on order, position and execution effects                                     |
| Order create/trigger/cancel and terminal cancellation                 | Trading authority before child/order locks; one day contract; replay/no-op outcomes retain prior identities                                                                         |
| Position protection and volume/status changes                         | Account-first adapter; day check after replay, before child mutation; common physical SQL trigger                                                                                   |
| Account provisioning / independently running services                 | Common INSERT day/0035 anchor triggers; API lifecycle and competition multi-account lock protocol; all physical DML backstops apply regardless of service                           |

Source search found authoritative position/order/execution DML only in the inspected Engine adapters. Future/import writers must use the same account-first contract; table triggers enforce temporal exclusion but cannot reorder locks already taken by arbitrary caller SQL. The preserved C1 negative control deliberately demonstrates an unsafe legacy order. No external transfer or provider execution is inferred from source identities.

Terminal BREACH_PROCESSING accounts alone can request restricted cancellation/closure under Engine ownership while general admission remains unavailable. SQL rejects opening, increased exposure or unrestricted status edits in that terminal scope. An unproven interval is permanently `HISTORY_UNPROVEN_TERMINAL_REDUCTION`; terminal liquidation does not certify or release that history. Replay keeps the immutable response while hot state rehydrates current durable balances/positions/risk, preventing an earlier close response from rolling current authority backward.

## F. Evaluation and funded rollover

Evaluation preserves current purchased policy: 12% target, 35% inclusive consistency, 2% daily closed-balance risk and 4% trailing closed-balance maximum without lock. The purchased daily/overall percentages and rule version remain authoritative for each captured contract:

`dailyReference = verifiedBoundaryClosedBalance`

`dailyFloor = round(dailyReference × (1 − purchasedDailyPercent / 100), 8)`

`newHighestBalance = max(previousHighestBalance, verifiedBoundaryClosedBalance)`

`trailingFloor = round(newHighestBalance × (1 − purchasedOverallPercent / 100), 8)`

The previous trailing type/percent/floor are checked. Daily insertion, an upward-only high-water/floor update, general trading-account version and the existing `DailyRiskRolledOver` outbox event share one transaction. No balance mutation version is consumed by risk-only rollover. A failure rolls back all those effects. Exact replay creates none again; conflicting capture/version/balance/equity/floor/rule replay creates durable containment.

Funded daily floor uses 2% of verified boundary closed balance. Maximum floor remains 2% of original funded principal; static type, principal, percent and floor must match. Rollover does not ratchet it. Payout splits, gross minimums, PAID tiers, net accounting, idempotency and principal protection are unchanged. Historical snapshots lacking the required daily contract are contained rather than assigned new purchased rules.

Admin and payout capital effects preserve the real midnight reference. The existing contract does not supply an approved cash-flow adjustment policy, so their transaction marks `CAPITAL_MOVEMENT_POLICY_UNRESOLVED` before trading risk is evaluated. Capture can continue, but another midnight cannot silently resolve that capital policy. General trading remains blocked; authorized capital settlement/replay under its own existing policy does not become unrestricted trading. The actual gross-debit regression settles 5300 → 5000 while preserving reference 5300 and floor 5194, without falsely treating the debit as a trading loss.

## G. Equity evidence and historical limits

A frozen account with no open/closing position proves flat equity equals its captured closed balance, even when working orders are present but unable to fill behind the fence. An open position needs coherent OPEN state, exactly one opening execution with positive required margin and quality-accepted provider quotes at exactly the target midnight for its executable side and conversion dependencies. Shared position floating-P&L code values BUY at bid and SELL at ask; equity combines that value with the captured closed balance. It never uses a later live quote.

Missing timestamp, non-midnight/stale/quality-flagged quote, missing conversion symbol, missing opening/margin evidence or a conflicted quote prevents verified daily equity/state. The closed-balance/exposure capture can persist independently, and the block diagnostic explicitly carries `equity: null`. Zero and current balance are not substitutes for unknown historical equity. An accepted conflicting quote does not overwrite prior evidence and prevents affected history/READY even after restart.

Verified boundary equity at or below an inclusive daily/maximum floor also stays durably `BOUNDARY_BREACH_RECONCILIATION_REQUIRED` when an ACTIVE account lacks its terminal claim, covering a crash after loss commit. The genuine daily/capture evidence is retained, but it cannot reopen the breached account. Capital-policy uncertainty is handled separately and cannot trigger this trading-loss classification.

A current flat account, journal completeness, execution timestamps or an existing current-day legacy row cannot establish an absent earlier boundary. Historical legacy evidence requires an independently reviewed source/repair process outside this implementation. No manual override or fabricated weekend reference is introduced.

## H. Automatic recovery

Inventory rereads every active, locked and breach-processing account each invocation, including silent and newly provisioned accounts; it has no truncating batch LIMIT. Ownership precedes production recovery. Creation-day state is inserted only from a verified actual INSERT/version-zero flat anchor and original purchased rules. Missing days then progress chronologically from the effective day through today, bounded to 3660 intervals with an explicit range block.

A continuously witnessed frozen flat account can recover same-boundary/four-hour/48-hour/72-hour weekend restarts, because balance/exposure remained physically excluded throughout. Open exposure needs exact quotes for every intervening midnight. Each day uses immutable unique capture and account/day risk identity. A crash before freeze commit has no reusable witness; after freeze commit without a timely witness it remains unproven. Capture/daily failures roll back atomically. A crash after daily COMMIT but before release resumes exact replay with one high-water update/outbox record. Unconsumed outbox state does not create another event.

A failed account transaction does not hide completed healthy accounts: recovery attempts the entire inventory, records a bounded durable transaction-failure diagnostic where the database permits, then reports incomplete batch. Startup stays RECONCILIATION_FAILED while retaining ownership after a recoverable batch failure. Once SQL evidence/availability is restored, a full retry reconciles every account before READY and creates no duplicate healthy-account effects.

## I. Correctly fail-closed cases

| Reason/category                                                             | Action                                                                                                                          |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `LEGACY_BOUNDARY_HISTORY_UNPROVEN`                                          | Supply independently reviewed historical boundary evidence; current/journal observation values are insufficient                 |
| Missing/unwitnessed fence or cross-midnight writer ambiguity                | Retain containment; no later observation can retroactively prove commitment before midnight                                     |
| `BOUNDARY_POSITION_EVIDENCE_INVALID` / `BOUNDARY_EQUITY_QUOTES_UNAVAILABLE` | Restore genuine opening/margin/exact-boundary quote evidence; do not substitute current equity                                  |
| `BOUNDARY_QUOTE_CONFLICT` / `DAILY_STATE_REPLAY_CONFLICT`                   | Preserve original evidence and resolve through independent review; permanent automatic-recovery block                           |
| Daily/physical history gap or rule/drawdown conflict                        | Restore coherent authoritative history/snapshot under reviewed repair; a current-day row is insufficient                        |
| `CAPITAL_MOVEMENT_POLICY_UNRESOLVED`                                        | Obtain an approved capital-movement risk contract; further midnight evidence alone does not clear it                            |
| `BOUNDARY_BREACH_RECONCILIATION_REQUIRED`                                   | Reconcile the proven inclusive breach through the owned terminal-risk workflow; no trading admission before terminal resolution |
| `HISTORY_UNPROVEN_TERMINAL_REDUCTION`                                       | Finish restricted liquidation/finalization; keep general trading and historical certification blocked                           |
| Transaction/database failure / excessive recovery interval                  | Retry complete account/batch only after the missing capability/evidence is restored; no READY on partial success                |

Diagnostics retain account identity, failed day, reason and action durably. A database outage or held writer can also prevent that diagnostic transaction; the whole Engine still remains unavailable, and retry/event logs report the batch failure. No availability failure becomes fabricated numeric authority.

## J. Engine READY and reconciliation

Startup acquires single-Engine ownership → hydrates without admission → inspects/reconciles fences and required history → recovers provable days → rehydrates changed financial/risk state → validates every active account, purchased rule and existing reconciliation/market condition → READY only if all pass.

Challenge/funded history must continuously contain PROVISIONING_VERIFIED at the authoritative creation day and UTC_FENCE_VERIFIED at every later required UTC date, with current OPEN effective day and no conflicted quote. Competition keeps its independently owned risk reference/calendar but requires all physical UTC captures from its creation day and current OPEN authority. No account is silently excluded merely for lack of ticks. Newly hydrated accounts undergo the same checks before entering hot state.

One unresolved active account retains global RECONCILIATION_FAILED. External, accepted-tick, replay and normal serialized command admission cannot bypass it. Market observations continue during containment so exact boundary quotes and restricted terminal recovery remain possible. Ownership remains held while ongoing boundary recovery and admitted commands drain at shutdown. This is separate from claiming provider continuity or a 10,000-account throughput guarantee.

## K. Concurrency and required 38-scenario matrix

Evidence owners: [boundary suite](../../apps/engine/src/modules/risk/infrastructure/postgres-utc-risk-boundary.integration.test.ts) (B), [challenge persistence suite](../../apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.integration.test.ts) (C), [competition suite](../../apps/engine/src/modules/competitions/competition-execution-worker.integration.test.ts) (Q), [C1/payout suite](../../apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts) (P), [close/Admin suite](../../apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.integration.test.ts) (A), populated upgrades (`packages/database/src/prop-venturas-legacy-upgrade.integration.test.ts`, since removed with the other legacy-upgrade tests) (U), [journal suite](../../packages/database/src/balance-mutations.integration.test.ts) (J).

| #   | Required scenario                     | Actual durable evidence                                                                                                    |
| --- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 1   | Correct exact-midnight balance freeze | B: distinct-XID witness, boundary=00:00, capture=00:00:05, exact version/balance                                           |
| 2   | One account/day risk state            | B: unique capture/state and one outbox under concurrent replay                                                             |
| 3   | Old settlement commits after midnight | B: independent writer held across boundary; committed journal retained, no fabricated capture/state                        |
| 4   | Settlement queued behind capture      | B: original execution day rejected, no changed financial authority                                                         |
| 5   | Pending fill crosses midnight         | B: actual LIMIT adapter rejects, zero new position/execution                                                               |
| 6   | Opening crosses midnight              | B: actual MARKET adapter rejects, original order/replay identity retained                                                  |
| 7   | Admin adjustment races rollover       | A: actual approved command waits behind freeze; ledger/adjustment/governance all roll back, retry after cutover            |
| 8   | Funded payout races rollover          | P: actual gross debit waits/rejects during freeze; PROCESSING/no ledger preserved, witnessed cutover permits one payment   |
| 9   | Capital debit is not trading loss     | P/B: reference/floor retained, gross/principal journal exact, durable capital-policy block persists after another midnight |
| 10  | Challenge finalizer races rollover    | C: account barrier and committed freeze reject all lifecycle/financial effects; verified-day retry once                    |
| 11  | Competition finalizer races rollover  | Q: PROCESSING state/journal/outbox unchanged on rejection; captured pre-debit balance and one later terminal commit        |
| 12  | Concurrent challenge finalization     | C: two account waiters, child NOWAIT locks free, one journal/failure event/version                                         |
| 13  | Concurrent competition finalization   | Q: two independent workers, child NOWAIT locks free, one entry/version/journal/event                                       |
| 14  | Multiple near-boundary mutations      | B/J: exact every-version transitions and last committed frozen balance                                                     |
| 15  | Open positions with boundary quotes   | B: exact durable bid/ask and correct verified market equity                                                                |
| 16  | Open positions without quotes         | B: capture retained, equity=null diagnostic, no invented risk state                                                        |
| 17  | Proven flat midnight                  | B: verified flat equity=closed balance with exact fence/version                                                            |
| 18  | Flat now, historically exposed        | B: absent historical fence stays BLOCKED despite current closure                                                           |
| 19  | Silent account                        | B: complete inventory processes it without ticks                                                                           |
| 20  | Same-day restart                      | B: real ownership/hydration and creation exception, no invented previous days                                              |
| 21  | Four-hour restart                     | B: continuously frozen flat capture/state/event and READY                                                                  |
| 22  | 48-hour restart                       | B: chronological multi-day capture/state/event, no skipped day                                                             |
| 23  | Weekend restart                       | B: Friday-to-Monday 72-hour verified flat exclusion and every UTC date                                                     |
| 24  | Intermediate gap behind current row   | B: deliberate isolated legacy/corruption injection; current verified row cannot release/READY                              |
| 25  | Existing unanchored legacy            | U/J: populated upgrade preserves data and no invented starting/capture/version/quote proof                                 |
| 26  | Duplicate recovery                    | B: independent coordinators, one durable effect per day                                                                    |
| 27  | Crash before freeze commit            | B: transaction rollback, no reusable witness/state                                                                         |
| 28  | Crash after freeze commit             | B: no timely separate witness means BLOCKED after midnight                                                                 |
| 29  | Crash after daily commit              | B: injected failure before release, committed state/HWM/outbox replay once                                                 |
| 30  | Two Engine owners                     | B: real advisory ownership permits one READY owner, loser OWNERSHIP_UNRESOLVED                                             |
| 31  | New account during recovery           | B: next inventory picks up actual creation-day anchor; no prior history fabricated                                         |
| 32  | Stale/missing positions/quotes        | B: missing margin/opening and three invalid quote categories cannot create verified equity                                 |
| 33  | Database boundary failure             | B: atomic rollback of capture/state/HWM/outbox; partial batch and startup containment/retry                                |
| 34  | Conflicting daily replay              | B: original legacy row/evidence preserved and permanent replay block                                                       |
| 35  | All 12 earlier lock-order tests       | P: original cases/assertions retained; new 002D payout case is additional                                                  |
| 36  | Original negative-control deadlock    | P: original inversion still yields one success/one `40P01` victim with full rollback invariants                            |
| 37  | Existing journal trigger tests        | J: source/version/immutability/rollback/concurrency/no-op assertions retained                                              |
| 38  | READY rejects unresolved account      | B/runtime: missing history/quotes/capital/physical competition authority and startup batch failure block global readiness  |

Additional Q coverage forces new competition membership to commit between discovery and parent lock, then proves stale membership aborts without financial mutation. B also tests immutable quote-conflict history, SQL rejection of null verified-flat equity, terminal-only reduction/no reopening, and previous-day close replay retaining current hot balance and verified risk.

All tests use isolated databases, real SQL and independent connections where concurrency matters, fake clocks by isolated DDL, and observed PostgreSQL lock barriers. Provider/market ports in financial-method fixtures are controlled inputs, not live provider proof. The expected negative control is not a failing gate. No financial test is skipped and no original monetary/principal/ledger/qualification assertion is weakened.

## L. Complete local validation

All required local commands passed to terminal completion on the final implementation. Package tasks use the repository's existing Turbo cache where valid; integration fixtures ran against real factory-created PostgreSQL databases.

| Command                    | Terminal result                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `pnpm db:check`            | PASS: migration metadata; not a production migration                                                                     |
| `pnpm db:test:integration` | PASS: 56 files / **804 tests** — Database 241, API 322, Engine 234, Worker 7                                             |
| `pnpm test`                | PASS: **1977 unit/boundary tests**, including Engine 454; 18/18 package tasks                                            |
| `pnpm format:check`        | PASS; explicit ignored-document and new migration-meta checks also PASS                                                  |
| `pnpm lint`                | PASS: 19/19 tasks, zero lint warnings                                                                                    |
| `pnpm typecheck`           | PASS: 19/19 tasks                                                                                                        |
| `pnpm build`               | PASS: 13/13 tasks; existing Vite bundle-size advisories remain non-failing                                               |
| `git diff --check`         | PASS; untracked whitespace, exact manifest, local documentation links and original migration metadata checked separately |

Expanded inventory increases the delivered 745 integration tests by **59**, with 52 new boundary tests, four finalizer races/replays, one competition-membership race, one populated 0036 upgrade and one additional actual payout fence test. All 12 earlier C1 tests, the expected `40P01` negative control, original journal suites, payout tiers and qualification suites remain included and passing. No skip/only marker or weakened monetary/principal/ledger assertion was introduced.

Standard [Engine integration script](../../apps/engine/package.json) explicitly includes the boundary suite. Root [integration command](../../package.json) includes Database → API → Engine → Worker; [GitHub CI](../../.github/workflows/ci.yml) executes that root command. No workflow edit is needed. The previous delivered inventory was Database 240 + API 321 + Engine 177 + Worker 7 = 745; only actually completed expanded counts are reported at handoff.

Initial development failures were retained as diagnostic evidence: migration/table/default/FK expectations, historical fixtures missing the new day contract or mismatched clocks, old unsafe crossing-midnight expectations, typed SQL lint findings, and one nullable test row. The first full integration attempt passed Database 241 but failed four API tests: two reused payout authority after capital containment and two 5100/10200-row read fixtures exceeded the old five-second setup timeout. Payout scenarios now have fresh isolated authority with their original financial assertions and actual PAID histories; the two bulk read fixtures retain full datasets/index/query-count/financial assertions with a bounded 30-second setup-inclusive timeout. SQL guards remain enabled. A later full run exposed the newly added competition-membership abort as an API capacity-error regression; bounded changed-membership transaction retry restored the existing business outcome. The final Engine fixture correction retains the foreign account's original purchased version instead of rewriting its provisioning proof. These changes preserve assertions and SQL guards; they are fixture/transaction corrections, not a production capital-policy bypass. The actual repeated PAID-tier test settles capital commands without reopening trading or injecting post-payout trading profit.

Local log artifacts reside in `/tmp/p0-risk-002d-*.log`; they are not repository files. Remote exact-SHA CI is NOT RUN because commits/pushes are unauthorized. Deployment, provider operation, production DB/role/clock checks, disaster recovery and load SLO are NOT VERIFIED.

## M. Exact changed-file manifest

Manifest includes tracked modifications and all untracked additions, including this report. `M` is modified, `??` is an unstaged untracked addition. No deletion or staged path is part of the implementation.

```text
M  apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts
M  apps/api/src/modules/competitions/competition.service.ts
M  apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.integration.test.ts
M  apps/api/src/modules/payouts/infrastructure/p0-risk-002c1-lock-order.integration.test.ts
M  apps/api/src/modules/trading/application/trading-history-read.integration.test.ts
M  apps/api/src/modules/trading/infrastructure/trader-analytics-read.integration.test.ts
M  apps/engine/package.json
M  apps/engine/src/main.ts
M  apps/engine/src/modules/challenge-rules/infrastructure/challenge-rules-persistence.integration.test.ts
M  apps/engine/src/modules/competitions/competition-execution-worker.integration.test.ts
M  apps/engine/src/modules/competitions/competition-execution-worker.ts
M  apps/engine/src/modules/orders/application/admin-balance-adjustment-service.ts
M  apps/engine/src/modules/orders/application/position-close-service.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.integration.test.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.integration.test.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-order-persistence.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.integration.test.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts
M  apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts
M  apps/engine/src/modules/risk/application/challenge-breach-recovery-service.ts
M  apps/engine/src/modules/risk/application/live-risk-service.test.ts
M  apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.integration.test.ts
M  apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts
M  apps/engine/src/modules/risk/infrastructure/drizzle-competition-risk-persistence.ts
?? apps/engine/src/modules/risk/infrastructure/postgres-utc-risk-boundary.integration.test.ts
?? apps/engine/src/modules/risk/infrastructure/postgres-utc-risk-boundary.ts
M  apps/engine/src/modules/runtime/application/engine-runtime.test.ts
M  apps/engine/src/modules/runtime/application/engine-runtime.ts
M  apps/engine/src/modules/runtime/application/ports.ts
M  apps/engine/src/modules/runtime/domain/engine-hot-state.fixture.ts
M  apps/engine/src/modules/runtime/domain/engine-hot-state.ts
M  apps/engine/src/modules/runtime/domain/engine-reconciliation.ts
M  apps/engine/src/modules/runtime/infrastructure/engine-runtime.integration.test.ts
M  apps/engine/src/modules/runtime/infrastructure/postgres-engine-hydration.ts
M  docs/04-backend/database.md
M  docs/05-trading-engine/risk-management.md
M  docs/10-reference/changelog.md
?? docs/10-reference/p0-risk-002d-implementation-report.md
M  docs/11-roadmap/current-state.md
M  packages/database/src/admin-identity.integration.test.ts
M  packages/database/src/auth-token-foundation.integration.test.ts
M  packages/database/src/balance-mutations.integration.test.ts
M  packages/database/src/challenge-reset-orders.integration.test.ts
M  packages/database/src/challenge-review-request-evidence.integration.test.ts
M  packages/database/src/challenge-reviews-internal-identity.integration.test.ts
M  packages/database/src/challenge-risk.integration.test.ts
M  packages/database/src/commerce-promotions-foundation.integration.test.ts
M  packages/database/src/database.integration.test.ts
M  packages/database/src/financial-persistence.integration.test.ts
M  packages/database/src/funded-scaling-foundation.integration.test.ts
M  packages/database/src/manual-kyc-foundation.integration.test.ts
?? packages/database/src/migrations/0036_authoritative_utc_risk_fencing.sql
?? packages/database/src/migrations/meta/0036_snapshot.json
M  packages/database/src/migrations/meta/_journal.json
M  packages/database/src/multi-account-checkout-capacity.integration.test.ts
?? packages/database/src/operations/account-day-authority.ts
M  packages/database/src/operations/index.ts
M  packages/database/src/prop-venturas-legacy-upgrade.integration.test.ts
?? packages/database/src/schema/risk/account-day-authorities.ts
M  packages/database/src/schema/risk/daily-risk-states.ts
M  packages/database/src/schema/risk/index.ts
M  packages/database/src/support-workspace-foundation.integration.test.ts
M  packages/database/src/test-utils/index.ts
M  packages/database/src/test-utils/isolated-test-database.ts
M  packages/database/src/trading.integration.test.ts
```

## N. Git branch, HEAD and review state

Initial preflight verified clean local main, empty index and advertised remote main at the exact required base, retained the existing remote and separate documentation worktree, then created only the authorized task branch. HEAD remains `0a0a1a941a714dc684dabbdb006e0f8059d845df`; all paths above remain UNSTAGED — UNCOMMITTED — UNPUSHED. No commit, push, merge, branch cleanup or deployment is authorized until independent review and CTO acceptance. Final checks verified the task branch, unchanged HEAD/advertised remote main, empty index and clean preserved docs worktree at `105600b4c1a1f34e93d40ba474e1194620f25cf2`.

## O. Production limitations and deployment prerequisites

- Independent Antigravity review and CTO acceptance precede any staging/delivery. Exact new-SHA terminal CI must later pass; no current remote CI result certifies this uncommitted tree.
- Apply the additive migration through the authorized migration runner after backup/restore and representative populated-upgrade review. Provision reviewed non-owner API/Engine/runtime grants; owners/superusers must not be ordinary application authority.
- PostgreSQL server UTC wall clock is the temporal trust source; Engine/provider clocks must be synchronized and monitored. No software timestamp proves absolute UTC when the clock source is wrong. Clock regression checks and independent visibility witnesses do not replace operational clock-health proof.
- Validate 120-second writer draining/witness completion, scheduler delays, long transactions, pool capacity, retained evidence growth and contention at expected account/position load. No 10,000-account throughput or latency SLO is certified by these tests.
- Confirm provider bid/ask, timestamps, conversion-symbol completeness, freshness/quality and exact-midnight continuity. Missing weekend/open-position quotes intentionally contain accounts; current quotes cannot substitute.
- Existing historical accounts/daily rows remain unverified until genuine evidence is reviewed. Some pre-migration boundaries are permanently unknowable from current storage; no automatic repair or unrestricted backfill is promised.
- Obtain an approved capital-movement risk contract before clearing capital-policy containment. The task preserves financial settlement/payout rules without inventing cash-flow offsets or a later replacement baseline.
- Exercise staged crash/restart/ownership, outbox replay, terminal liquidation and full readiness with real provider/DB roles, plus backup/failover recovery. Source/local CI coverage alone does not prove these deployed properties.
- Archived P2-006, weekly subscriptions, pricing and unrelated product features remain untouched.

**READY FOR ANTIGRAVITY FINAL REVIEW**

The implementation is complete within its documented provable safety boundary. All required local gates pass. CTO acceptance, exact Git delivery/remote CI and production proof remain separate and unauthorized during this handoff.
