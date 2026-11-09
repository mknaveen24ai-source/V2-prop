# Orders, positions and settlement

**Status:** market, limit/stop, cancellation, opening execution, full/partial close, automatic SL/TP, protection modification and lifecycle liquidation paths exist, updated for PV-ROLLING-MODEL-002 on 2026-11-09 (HEAD `bbac167` plus uncommitted Phase 10 work). This is simulated execution, not exchange/broker routing.

## Command and state flow

Trader HTTP commands authenticate, verify ownership/CSRF and forward to private Engine ingress. Placement, manual close and protection updates use stable command IDs mapped from `Idempotency-Key`. An uncertain response must retry the same command with the same values.

MARKET creates durable ACCEPTED intent. LIMIT/STOP creates PENDING intent; a valid executable-side crossing transitions it through TRIGGERED to fill. These initial acknowledgements are not fills. Replay can retrieve an already persisted command without requiring new market data; a new command still needs readiness.

[Pending trigger policy](../../apps/engine/src/modules/orders/domain/pending-trigger.ts) uses inclusive thresholds:

| Type  | BUY                    | SELL                   |
| ----- | ---------------------- | ---------------------- |
| LIMIT | ask <= requested price | bid >= requested price |
| STOP  | ask >= requested price | bid <= requested price |

No previous quote makes a currently triggered order eligible for recovery evaluation. Execution revalidates account state, current quote, news policy and authoritative execution policy before transactional persistence.

## Pricing, margin and exposure

BUY opens at effective ask; SELL opens at effective bid. Spread markup and adverse slippage are deterministic configuration/policy inputs. LIMIT pricing cannot become worse than the accepted limit. Persist raw bid/ask, effective price, provider/time and costs.

[InternalExecutionPolicy](../../apps/engine/src/modules/orders/application/internal-execution-policy.ts) uses symbol contract/conversion data and exact Decimal margin arithmetic, rounding required margin upward at the eight-decimal storage boundary. Do not claim that positive required-margin calculation alone proves comprehensive affordability enforcement; inspect the opening transaction and release tests.

A position retains initial/open volume and execution lineage. Full/partial close locks durable account/position authority, checks exact volume/tick semantics, writes immutable execution and updates balance/exposure. Closing a BUY uses executable bid; closing a SELL uses ask. Net settlement subtracts closing commission and allocated opening commission. Current swap inputs are zero.

## Protection, cancellation and provenance

Protection changes support set/modify/remove under durable command replay and immutable old/new evidence. News/recovery/account state gates still apply. Browser success must be followed by authoritative refresh.

Manual PENDING → CANCELLED may enqueue `ChallengeOrderTerminalized` when no ACCEPTED/PENDING/TRIGGERED orders remain. That trigger does not itself qualify the account. Generic REJECTED/EXPIRED enum values do not demonstrate an active scheduler.

New close records store MANUAL, STOP_LOSS, TAKE_PROFIT, BREACH_LIQUIDATION, NEWS_WINDOW, COMPETITION_END, FRIDAY_SESSION_CLOSE, SUBSCRIPTION_EXPIRY, EVALUATION_QUALIFICATION or ACCOUNT_TERMINATION provenance (the last three are server-internal lifecycle liquidation reasons, migration 0062). Execution classification and business reason are different fields; historical null reasons use read-side fallback rather than an invented backfill.

## Rolling-model activity and liquidation

- **What counts as trading activity (W3).** An accepted order (a MARKET order becomes ACCEPTED, a LIMIT or STOP order becomes PENDING) counts when it is accepted, **not** when it later fills: ACCEPTED is not FILLED, and the accepted event is recorded in the acceptance transaction. A trade opening and a trade close (including a genuine partial close) count. Rejected or duplicate commands, protection changes or cancellation alone, system liquidation or cancellation, login, viewing, holding positions and payments do not. A fill that arrives through a pending order is recorded with actor class `TRADER_AUTOMATION`, a direct trader command as `TRADER`. Each activity row is written in the same transaction as the order or execution it describes (`account_activity_events`, migration 0061).
- **Expiry and liquidation.** When the subscription expires the API blocks new entries and pending triggers at the command boundary and creates a durable liquidation intent; the Engine cancels working orders and closes positions through the same close path at genuine executable prices, with the intent cause as the close reason. Stops, takes and manual closes that reduce exposure stay allowed during liquidation. Renewal does not cancel the liquidation. If no executable price exists the intent stays pending and retries (never a fabricated price).
- **Qualification close.** After immediate qualification the same intent mechanism cancels orders and closes positions (cause `EVALUATION_QUALIFICATION`) before the final phase result is recorded; attributable close slippage alone does not revoke established target attainment.
- **Payout hold.** A payout acceptance locks trading through a lifecycle hold; PAID, REJECTED and CANCELLED do not unlock it, only an authorized Admin Proceed.

Sources: [account lifecycle recovery](../../apps/engine/src/modules/orders/application/account-lifecycle-recovery-service.ts), [activity and lifecycle authority](../../packages/database/src/operations/account-lifecycle-authority.ts), [migration 0061](../../packages/database/src/migrations/0061_account_lifecycle_foundation.sql), [0062](../../packages/database/src/migrations/0062_lifecycle_close_reasons.sql). Local tests exist in `apps/engine/src/modules/orders/**/account-lifecycle-recovery*.test.ts`; results are in the phase reports, not asserted here.

## Sources and validation

Read [order services](../../apps/engine/src/modules/orders/application/), [opening persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts), [closing persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts), [protection persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts), [trader controller](../../apps/api/src/modules/trading/presentation/trading.controller.ts), and [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql).

Unit and PostgreSQL suites cover these paths, but were not executed in DOCS-001. Related: [risk](risk-management.md), [ledger](../04-backend/ledger-model.md), [terminal](../06-frontend/trading-terminal.md).

## Operational news admission and recovery

NEWS-RULES-001 bypasses news checks for evaluations only; all their other execution guards remain. Funded entries are checked at API admission, Engine admission, pending triggering and final PostgreSQL exposure mutation under account-first serialization. `NEWS_RESTRICTED`, `NEWS_CALENDAR_UNAVAILABLE` and `NEWS_LIQUIDATION_PENDING` are non-punitive rejections. An earlier admission does not authorize a later fill across onset.

The durable funded queue cancels PENDING, ACCEPTED and TRIGGERED entry orders using the existing cancellation writer and reconciles every hot working-order index. A missed known window remains recoverable after restart, preventing stale pending entries from firing immediately after expiry. Risk-reducing cancellation/manual close and system `NEWS_WINDOW` closes remain allowed subject to existing day/session/quote/financial authority. Closes reuse normal pricing and net settlement, with versioned stable replay keys and execution-ledger reconciliation. Entry remains locked until targets are terminal, exposure is flat and Engine rehydration completes. See [implementation](../../apps/engine/src/modules/challenge-rules/application/news-window-onset-service.ts).

A known due window survives a later reschedule/cancellation even before its first restriction has been planned. Final SQL fences stale pending triggers and new entries while recovery remains due. Recovery also follows immutable opening-execution/order linkage when an old pending entry has already produced a still-open position; it closes genuine remaining volume without reversing completed fills. Terminal orders/positions reconcile without duplicate cancellation, execution or P&L. Before-onset withdrawal and genuinely elapsed first discovery do not create past cancellation obligations.
