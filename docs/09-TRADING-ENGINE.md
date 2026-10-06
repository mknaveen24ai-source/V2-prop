09 — Trading Engine

Runtime: Separate TypeScript service
Authority: Server-side, deterministic, restart-reconcilable
Primary rule: No PostgreSQL query per tick.

1. Responsibilities

Engine owns authoritative live:

normalized market quotes;

pending orders;

open positions;

execution;

floating P&L;

equity;

risk hot state;

SL/TP triggers;

pending-order triggers;

account trading locks;

breach liquidation sequence.

API owns non-tick business lifecycle.

2. Runtime Pipeline

MarketDataProvider
→ normalize tick
→ validate sequence/time
→ update quote
→ evaluate pending triggers
→ evaluate SL/TP crossings
→ apply executions
→ update affected positions
→ incremental P&L
→ recompute affected account equity
→ evaluate risk
→ persist durable effects
→ publish realtime updates

3. Hot-State Model

Per Engine:

symbolQuotes: Map<Symbol, Quote>
accounts: Map<AccountId, AccountRuntime>
positionsByAccount
positionsBySymbol
pendingOrdersByAccount
pendingOrdersBySymbol
slIndex
tpIndex
riskThresholdIndex

Avoid full scan of every account/position for each tick.

4. Account Runtime

TradingAccountRuntime
- id
- purpose
- status
- lockReason
- balance
- equity
- floatingPnl
- realizedPnl
- ruleSnapshot
- riskState
- openPositionCount
- positions
- pendingOrders
- version/sequence

Reconstructable from durable state.

5. Market Orders

Execution sequence:

authenticate command upstream
→ ensure Engine owns account
→ account ACTIVE/unlocked
→ platform trading enabled
→ feed healthy
→ symbol tradable
→ validate volume
→ validate position limit
→ calculate required margin
→ reject if insufficient
→ select executable bid/ask
→ apply spread markup model
→ apply configured MARKET slippage
→ calculate commission
→ persist execution/position
→ update account
→ emit result

6. Bid/Ask

Base provider quote:

bid
ask

Buy market entry uses ask-side executable price.

Sell market entry uses bid-side executable price.

Long closing uses bid.

Short closing uses ask.

Admin spread markup may widen the provider spread before execution.

7. Spread Markup

Per symbol optional.

Recommended calculation:

markup = configured total additional spread in symbol points

effectiveBid = providerBid - markup/2
effectiveAsk = providerAsk + markup/2

Record provider quote and applied markup on execution evidence.

Never modify provider raw quote itself.

8. Slippage

Configurable per symbol and execution category:

MARKET
STOP_TRIGGER
STOP_LOSS
TAKE_PROFIT

Recommended model:

configured in symbol points/ticks;

applied in adverse execution direction for deterministic simulation;

zero allowed;

version/snapshot configuration.

Examples:

BUY entry adverse slippage → higher fill
SELL entry adverse slippage → lower fill

Long stop-loss close adverse → lower fill
Short stop-loss close adverse → higher fill

Take-profit slippage semantics must remain documented and deterministic; recommended default is adverse relative to ideal trigger, never artificially beneficial unless explicitly configured.

9. Limit Orders

A buy limit triggers when executable market price crosses/reaches configured limit according to final execution spec.

A sell limit likewise.

Trigger detection uses crossing, not equality.

After trigger:

apply limit execution policy;

validate account still executable;

validate 10-position maximum;

validate margin;

fill or reject according to deterministic rule.

10. Stop Orders

Stop pending order:

crossing-based trigger;

categorized as STOP_TRIGGER slippage;

pending-order execution during challenge restricted news window is prohibited and counts according to news rule.

11. Position Limit

Challenge:

max open = 10

Before an execution that would open a new position:

if openPositionCount >= 10
→ reject

Concurrency must serialize account execution so two simultaneous commands cannot both observe 9 and create positions 10 and 11.

12. Hedging Restriction

Challenge hedging prohibited.

Exact detection policy should at minimum prevent opposite-direction exposure on the same symbol within the same challenge account when such exposure constitutes hedging.

Do not silently reuse this policy for funded accounts.

13. Margin

Use symbol specification + account leverage.

Insufficient available margin:

→ reject

Final exact margin formula is documented alongside symbol/provider specifications.

Never trust client-provided margin.

14. SL/TP

Optional.

Modification validates:

account active;

position open;

feed healthy if price-relative validation requires it;

values valid for side/symbol;

challenge news restriction when applicable.

Trigger uses crossing detection.

15. Partial Close

Supported in terminal requirements.

Partial close:

volume > 0;

volume < current position volume;

symbol min/step valid;

creates immutable execution;

realizes proportional P&L;

leaves remaining position.

If provider/execution model cannot support arbitrary partial lots later, provider adapter must expose constraints.

16. Close All

Per-account user action.

Must:

take account execution lock;

close positions using current executable prices;

apply relevant commission/slippage;

produce individual execution records;

remain idempotent per command ID.

17. Breach Liquidation

Risk Engine initiates.

claim breach
→ account BREACH_PROCESSING
→ reject commands
→ cancel pending
→ close open positions
→ persist executions
→ settle balance/equity
→ finalize breach
→ FAILED

No duplicate liquidation.

17.1 Scaling Target Liquidation Sequence

Scaling +2% target evaluation uses EQUITY (Equity >= Baseline × 1.02).

When Equity reaches/crosses Baseline × 1.02:
→ claim target reached
→ reject new trading commands
→ cancel all pending orders
→ market-close all open positions
→ settle account balance
→ remove any overshoot through explicit ledger adjustment
→ process exactly 2% qualifying gross profit (qualifying payout becomes available)
→ account locked from further trading

18. Feed Outage

When stale/disconnected:

feedHealthy = false

Then:

reject new market-dependent orders;

do not trigger new pending orders from stale last price;

keep positions;

no fabricated marks;

mark account quote-derived UI as stale;

wait for recovery.

Do not emergency-liquidate merely because the feed is absent.

19. Feed Recovery

provider reconnect
→ symbol metadata/quote validation
→ sequence freshness
→ reconcile active orders/positions
→ refresh marks
→ risk evaluation against fresh authoritative prices
→ mark healthy

A fresh price can legitimately reveal a breach after outage; process it normally.

20. Commissions

Source precedence:

admin per-symbol override
else provider/broker commission
else configured zero/default

Applied source/value snapshotted.

Commission participates in realized net P&L.

21. Swap

Source precedence:
- admin override
- else provider/broker

Worker/Engine applies swap at broker-defined roll time when the provider model requires simulated accrual.

Swap Financial & Evidence Treatment:
- Explicit immutable ledger event types: SWAP_CHARGE, SWAP_CREDIT.
- Swap directly modifies Account Balance.
- Swap contributes to net realized trading P&L.
- Swap appears in position settlement, account reconciliation, and dispute evidence.
- Never perform silent balance overwrites.

22. Execution IDs

Every client command:

clientCommandId

unique per account.

Every execution:

internal execution ID;

optional provider reference.

Duplicate command returns prior result or deterministic duplicate response.

23. Persistence

A fill must not exist only in memory.

Recommended transaction:

lock account/version
→ insert execution
→ insert/update position
→ update account settled balance/state
→ ledger entry where applicable
→ account event
→ outbox
→ commit

Hot runtime updates only after or consistently coordinated with durable commit policy.

24. In-Memory vs Durable

In-memory only:

current quote;

trigger indexes;

current floating marks;

temporary subscription structures.

Durable:

orders;

executions;

open position state;

settled balances;

account status;

breach;

rule snapshot;

important account events.

25. Reconciliation

Startup:

load active accounts
→ load rule snapshots
→ load open positions
→ load pending orders
→ rebuild indexes
→ load durable balance/risk state
→ subscribe symbols
→ wait for fresh quotes
→ evaluate/reconcile
→ READY

Do not accept trading before READY.

26. Engine Ownership

Exactly one active authoritative owner per TradingAccount.

Single Engine is acceptable initially.

Future sharding:

accountId → shard

requires lease/epoch/fencing.

27. Manual Trade Correction

Do not UPDATE execution rows to new values.

Verified technical correction:

original execution
+ correction/compensating execution/account adjustment
+ audit

Engine/read models recompute affected projections.

28. Platform Modes

NORMAL

Normal trading.

READ_ONLY

No state-changing trader actions; existing Engine risk processing continues.

TRADING_DISABLED

Reject new orders and pending-order execution according to global control policy.

Existing risk protection remains active.

MAINTENANCE

Trader trading commands unavailable; system operates only required safety/recovery processing.

29. Emergency Disable New Trading

Separate critical control.

Effect:

block new market orders;

block new pending orders;

block pending-order execution;

keep existing positions;

allow required risk/emergency system closes.

30. Emergency Close All

SUPER_ADMIN critical operation.

Requirements:

explicit reason;

recent password + 2FA;

global idempotency key;

system audit;

deterministic batch orchestration;

do not double-close;

record execution prices/evidence.

31. Testing Scenarios

Mandatory deterministic tests:

market buy/sell;

insufficient margin;

9→10 position success;

10→11 rejection;

simultaneous commands at limit;

SL jump across threshold;

TP jump;

pending stop gap;

provider spread + markup;

each slippage category;

commission override;

swap override;

feed disconnect;

recovery gap causing risk breach;

close all idempotency;

breach double-trigger;

restart with open positions.

32. Performance

Engine should process every valid provider tick.

Browser broadcast is separate and throttled.

No JSON serialization-heavy global broadcast in hot loop.

No PostgreSQL query per tick.

33. Acceptance Criteria

deterministic execution;

admin-configurable slippage per symbol/category;

provider spread + optional markup;

provider commission/swap with override;

margin rejection;

crossing detection;

position-limit concurrency safe;

feed outage safe;

persistent fills;

restart reconciliation;

breach idempotent.

## Day 29 Engine runtime foundation

The initial topology is one active Engine. At bootstrap it acquires one PostgreSQL session advisory
lock scoped to the current database and retains that connection until draining completes. A second
Engine cannot hydrate or become ready while the lock is held. This is the concrete single-Engine
launch implementation; it is not shard ownership, a lease, an epoch or fencing. Any multi-active,
standby-promotion or sharded topology still requires its later ADR and fencing boundary.

Startup hydrates `ACTIVE`, `LOCKED` and `BREACH_PROCESSING` TradingAccounts in one read-only,
repeatable-read transaction. The reconstructable hot aggregate includes the account and rule
snapshot, newest durable daily-risk state, drawdown state, `OPEN`/`CLOSING` positions, `PENDING`
orders, the next account-event sequence, and account/position/pending-order/symbol indexes. Normal
hot-state lookup performs no PostgreSQL read. The runtime command boundary serializes work per
TradingAccount and rechecks readiness when queued work reaches the front; draining or lost market
readiness prevents that queued work from beginning.

Before readiness, reconciliation validates balance plus floating P&L against stored Equity, required
daily/drawdown state, risk-rule snapshot version, positive live position volume and unfinished
`BREACH_PROCESSING` recovery. Any issue fails closed and is not repaired by inventing history.

Day 29 does not connect a market provider, ingest ticks, subscribe symbols, accept orders, execute
fills, run live risk or publish realtime events. Therefore an Engine with owned accounts remains
`WAITING_FOR_MARKET_DATA` until the later market-data boundary supplies fresh/reconciled readiness.
An empty Engine may become ready after ownership, hydration, reconciliation and PostgreSQL health
all succeed.

## Day 30 market-data integration

Day 30 satisfies the Day 29 readiness seam with EngineMarketData. After ownership and hydration, the
Engine starts the configured provider, establishes the configured launch subscriptions, accepts only
validated normalized ticks into an in-memory QuoteStore and requires fresh current-feed quotes for
symbols referenced by hydrated open positions or pending orders. Globally enabled but unused symbols
do not block readiness merely because their market is inactive.

BiQuote is the selected initial live adapter; local/test defaults remain deterministic mock. Provider
disconnect or reconnect clears market readiness. Reconnect transport alone is insufficient: current
feed-instance quotes for every required symbol and the explicit reconciliation boundary are required
before READY returns. Normal accepted ticks do not query or write PostgreSQL or Redis.

Shutdown changes readiness to STOPPING synchronously, rejects new provider events, disconnects the
provider, drains accepted tick work and account commands, and releases advisory ownership only after
that authoritative work is complete. Day 30 does not implement orders, fills, position mutation,
live risk processing or realtime/browser fanout.

## P0-003A quote connectivity readiness

Engine runtime `realtimeReady` is independent of global execution `ready`.
It requires acquired ownership, healthy database state, hydrated and reconciled hot
state, and runtime phase READY or WAITING_FOR_MARKET_DATA. Starting, failed
reconciliation, lost ownership/database health and stopping/stopped runtimes fail
realtime authentication, including a second check after ticket consumption.

An authenticated trader may receive healthy canonical symbol quotes even when
unrelated required symbols leave execution waiting for market data, and even with
zero owned accounts. Private account scope is still derived from that trader's
Engine-owned accounts. Risk freshness and all execution, accepted-tick, recovery
and liquidation readiness checks are unchanged; this flag never permits trading.
The existing v1 AUTH/SUBSCRIBE/SNAPSHOT/QUOTE protocol remains in use.

## Day 31 Orders

Day 31 adds the internal Engine order-command and lifecycle boundary under
`apps/engine/src/modules/orders`. Pure domain code validates canonical decimal-string commands and
owns only creation to `ACCEPTED`/`PENDING` plus `PENDING → CANCELLED`. Application code runs every
mutation through the existing per-account serializer. Placement performs the durable
`clientCommandId` replay/conflict lookup inside that serializer before market-data readiness; only a
genuinely new command then passes the full runtime, account, requested-symbol and feed gates.
Application hot state is updated only after PostgreSQL commits. Infrastructure code uses the
existing `orders` table and creates no migration.

Initial states are deliberately bounded: `MARKET → ACCEPTED`; `LIMIT → PENDING`; and
`STOP → PENDING`. Day 31 creates no Position or TradeExecution and does not calculate a fill,
bid/ask selection, spread markup, slippage, commission, margin or P&L. Live pending triggering and
all accepted-order execution belong to Day 32.

Day 31 durably records and restart-hydrates outstanding `ACCEPTED` MARKET intent into dedicated
accepted-order ID/account/symbol indexes. It never mixes that intent into pending indexes or treats
it as filled. The outstanding-accepted-order accessor is the Day 32 consumption seam; Day 32 remains
responsible for the authoritative execution/position transaction.

Engine-global READY is not proof that an unused requested symbol is safe. Every new MARKET, LIMIT or
STOP command also requires that exact enabled canonical launch symbol to have an active canonical
subscription, a connected provider with a current feed instance, and a fresh accepted current-feed
quote without `ABNORMAL_SPREAD`. Provider aliases such as USTEC, DE30 and FR40 never enter order
identity. A newly committed pending or accepted MARKET order is added to its distinct account/symbol
hot indexes and to the runtime market-data required-symbol set. Positions, pending orders and
outstanding accepted MARKET orders all retain their symbol references; restart hydration
reconstructs the same state before READY.
