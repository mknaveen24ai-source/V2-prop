# Orders, positions and settlement

**Status:** market, limit/stop, cancellation, opening execution, full/partial close, automatic SL/TP, and protection modification paths exist. This is simulated execution, not exchange/broker routing.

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

New close records store MANUAL, STOP_LOSS, TAKE_PROFIT, BREACH_LIQUIDATION, NEWS_WINDOW or COMPETITION_END provenance. Execution classification and business reason are different fields; historical null reasons use read-side fallback rather than an invented backfill.

## Sources and validation

Read [order services](../../apps/engine/src/modules/orders/application/), [opening persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-execution-persistence.ts), [closing persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-position-close-persistence.ts), [protection persistence](../../apps/engine/src/modules/orders/infrastructure/postgres-protection-modification.ts), [trader controller](../../apps/api/src/modules/trading/presentation/trading.controller.ts), and [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql).

Unit and PostgreSQL suites cover these paths, but were not executed in DOCS-001. Related: [risk](risk-management.md), [ledger](../04-backend/ledger-model.md), [terminal](../06-frontend/trading-terminal.md).
