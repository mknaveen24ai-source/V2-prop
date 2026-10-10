# Market data and historical candles

**Status:** mock and BiQuote providers, quote normalization/gating, canonical symbols and historical candle reads exist in source. Live provider service/license/continuity and failover proof are not established here.

## Quote flow

[Provider interface](../../packages/providers/src/market-data/market-data-provider.ts) isolates adapters. [BiQuote live provider](../../packages/providers/src/market-data/biquote/biquote-market-data-provider.ts) uses SignalR; default hub configuration is `https://biquote.io/hubs/tick`. Backend configuration can select a mock source locally.

The [symbol registry](../../packages/providers/src/market-data/symbol-registry.ts) and [BiQuote mapping](../../packages/providers/src/market-data/biquote/biquote-symbol-map.ts) keep canonical and provider names separate. Examples: NAS100 → USTEC, GER40 → DE30 and FRA40 → FR40. Do not expose aliases as a second financial instrument or silently accept arbitrary symbols.

Engine market-data modules normalize accepted ticks, validate bid/ask/time/spread/jump evidence, track sequence and reconciliation state, and retain symbol freshness. Required-market-data references include open positions and accepted/pending/triggered orders. New commands require the requested symbol's usable quote, not merely any recent provider tick.

Default staleness for forex/metals/indices is 30,000 ms; future tolerance is 5,000 ms, with configurable bounded retries. Defaults are repository policy, not measured provider service levels.

## Historical reads

The API's [TradingHistoryController](../../apps/api/src/modules/trading/presentation/trading-history.controller.ts) serves authenticated `GET /api/v1/trading/symbols/:symbol/bars`, with schema/rate-limit/timeframe/range handling in the [history service](../../apps/api/src/modules/trading/application/trading-history.service.ts).

[BiQuote history adapter](../../packages/providers/src/market-data/biquote/biquote-historical-market-data-provider.ts) owns normalization of provider candle output. The terminal may convert exact candle values for chart coordinates only. Candle availability does not authorize a trade or replace a fresh executable quote.

## Invariants, configuration and validation

Keep bid/ask and timestamps exact through execution/risk. Reject invalid, stale, future or unreconciled evidence using the selected safety path. Do not manufacture ticks during outages or label a last cached quote tradable.

Configure `MARKET_DATA_PROVIDER`, symbols, BiQuote URLs, per-class stale thresholds, retry bounds and history timeout through [server config](../../packages/config/src/server.ts). Public frontend staleness is display policy, not Engine authority.

Provider and Engine market-data tests exist. DOCS-001 called no live feed and changed no provider/config. Related: [order lifecycle](order-lifecycle.md), [risk](risk-management.md), [terminal](../06-frontend/trading-terminal.md).
