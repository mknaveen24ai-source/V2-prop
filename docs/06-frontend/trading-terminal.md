# Trading terminal

**Status:** source-backed terminal at `/app/trading`, with REST commands/reads, Engine realtime and historical charts. NEWS-RULES-001 updates its policy and rejection text; deployed terminal operation remains unverified.

## Responsibilities

[Terminal route](../../apps/web/src/routes/trading-terminal-route.tsx) composes account/symbol selection, quote/risk state, historical candlesticks, order entry, pending orders and open positions. [Trading API](../../apps/web/src/lib/trading-api.ts) handles account/symbol/snapshot/orders/positions, place/cancel/close and protection requests. [Realtime client](../../apps/web/src/lib/trading-realtime.ts) consumes the v1 ticket-authenticated protocol.

Lightweight Charts 5.2.1 renders candles; [third-party notices](../../THIRD_PARTY_NOTICES.md) retain its attribution. Chart values may convert to numbers for plotting, while executable order prices, volumes, balances and P&L remain exact strings.

## Commands and safety

MARKET acknowledgement does not mean fill. Pending order status, position volume and account outcome come from authoritative reads/events. Full/partial close and protection dialogs retain explicit confirmation/input validation, pending duplicate prevention, visible failures and stable command keys after uncertain responses.

Symbol specifications determine display precision, volume/tick steps and formatting. Display precision must not truncate the raw string used in a command. A stale socket, unavailable risk snapshot, disconnected feed or new account selection must not produce a tradable state from old data.

Quote reception and execution readiness are distinct. A user may observe recovery quotes while commands remain disabled. Existing browser risk availability/as-of fields must remain visible and meaningful.

## Sources, configuration and validation

Read [trading components](../../apps/web/src/components/trading/), [contracts](../../packages/contracts/src/trading/index.ts), [symbol specifications](../../packages/shared/src/trading/symbol-specification.ts), [history endpoint](../../apps/api/src/modules/trading/presentation/trading-history.controller.ts), and [Engine protocol](../../apps/engine/src/modules/realtime/domain/realtime-contract.ts).

Public API/realtime/staleness names are described in [environment variables](../03-development/environment-variables.md). Test component interactions and parser/recovery behavior, then use real browser QA for layout/chart/focus. Unit screenshots are not proof of live execution or financial correctness.

Related: [orders](../05-trading-engine/order-lifecycle.md), [realtime](../05-trading-engine/realtime-protocol.md), [market data](../05-trading-engine/market-data.md).

## NEWS-RULES-001 messages

[OrderTicket](../../apps/web/src/components/trading/order-ticket.tsx) displays evaluation news freedom and funded global blackout terms: three minutes before through three minutes after a verified scheduled HIGH-impact start, with an exclusive end, pending-entry cancellation and automatic position-close initiation. Genuine executable prices apply; an exact onset fill is not promised. Closure/reconciliation failures can extend the entry lock.

`NEWS_RESTRICTED` means a non-punitive funded blackout; `NEWS_CALENDAR_UNAVAILABLE` means verified coverage is absent, unverified or stale; `NEWS_LIQUIDATION_PENDING` means prior funded news operations have not reconciled. These errors never claim that a funded trader received a strike. Risk-reducing close/cancel controls keep their existing server checks. Disabled controls do not replace API/Engine/PostgreSQL enforcement.
