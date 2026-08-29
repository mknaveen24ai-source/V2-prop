28 — Market Data

1. Provider Boundary

Use:

MarketDataProvider

Implementations:

MockMarketDataProvider
Mt5DwxMarketDataProvider [later]
CommercialFeedProvider [later]

Domain/Engine consumes normalized data only.

2. Normalized Tick

symbol
bid
ask
providerTimestamp
receivedTimestamp
providerSequence? 

Validate:

bid/ask numeric,

positive where expected,

ask >= bid under normal feed assumptions; if provider can violate transiently, quarantine/log according to adapter policy,

timestamp.

3. Symbol Specs

Provider supplies where available:

symbol,

digits,

tick size,

tick value,

contract size,

spread,

sessions,

margin properties,

swap,

commission-related data.

Do not hardcode final values.

4. Tradable Categories

Forex

Metals

Indices

No crypto trading instruments.

5. Leverage

Forex 1:30

Metals 1:10

Indices 1:10

Exact margin algorithm follows provider/spec implementation.

6. Symbol Allowlist

Provider may expose many symbols.

Admin allowlist/denylist decides platform tradability.

Engine uses active policy snapshot/cache.

7. Mock Provider

Required for deterministic development.

Scenarios:

monotonic rise/fall,

gaps,

spread widening,

SL/TP crossing,

pending trigger,

stale feed,

disconnect/reconnect,

out-of-order ticks.

8. MT5 / DWX

Later:

MT5
→ DWX/bridge
→ adapter
→ NormalizedTick
→ Engine

MT5 runs separately from API/frontend.

9. Tick Ordering

Prefer provider sequence.

Otherwise use timestamps and adapter policy.

Late tick handling must not move “current” quote backward silently.

Exact tolerance TBD.

10. Staleness

Track last valid tick by subscribed symbol/provider.

If stale:

mark unhealthy,

stop accepting new market-dependent orders,

notify,

reconcile before resume.

Exact stale threshold TBD.

11. Price Crossing

Engine must handle gap jumps.

Do not require price equality for:

limit/stop,

SL/TP.

12. Bid/Ask

Default:

long mark/close at bid,

short mark/close at ask.

Opening side uses executable quote.

Any alternative provider-specific execution behavior must be explicitly documented.

13. Browser Distribution

Engine processes necessary ticks.

Browser receives throttled/coalesced subscribed-symbol stream.

Never broadcast all symbols to all users.

14. Market Hours

Sessions should come from provider/symbol spec where possible.

Do not invent fixed Forex/Index session calendars in domain.

15. Economic Calendar

Separate provider/context.

Market data feed should not be responsible for news-rule calendar unless chosen provider explicitly combines services behind normalized interfaces.

16. Feed Health

States recommended:

CONNECTING
HEALTHY
DEGRADED
STALE
DISCONNECTED

Expose safe status to UI/admin.

17. Reconciliation

On provider reconnect:

refresh symbol specs as needed,

validate current quotes,

rebuild subscriptions,

compare provider state if provider is execution-connected,

only then READY.

18. Deferred

final provider,

exact MT5 bridge protocol,

stale threshold,

slippage,

commission/swap conversion,

historical candle source,

market holiday normalization.