# Trader realtime protocol

**Status:** Engine WebSocket server and API-issued one-use ticket authentication are implemented. This protocol is not a browser order-execution channel. PV-ROLLING-MODEL-002 (checked 2026-11-09, HEAD `bbac167` plus uncommitted Phase 10 work) added **no realtime frame**: `realtime-contract.ts` is still v1 with AUTH_OK, SNAPSHOT, QUOTE, ACCOUNT_RISK, ACCOUNT_STATUS, RISK_BREACH and ERROR.

## Connection and authentication

The trader connects to Engine `/realtime` through its same-origin reverse proxy. The API issues a ticket through `POST /api/v1/realtime/ticket` after authenticating the trader and checking the mutation boundary. Engine consumes it via the authenticated internal ticket endpoint and resolves owned hydrated accounts.

Send the ticket in the first JSON AUTH frame, never a query-string login JWT:

```json
{ "v": 1, "type": "AUTH", "token": "<one-use ticket>" }
```

Client frames also include `SUBSCRIBE` and `UNSUBSCRIBE` with a symbol string array, maximum 30 entries. Origin allowlist, authentication timeout, heartbeat, payload checks and socket cleanup are enforced by the server.

## Session re-validation

Engine re-validates every live session through `POST /api/v1/internal/realtime/tickets/validate` with exactly `{ userId, sessionId, tokenVersion }`; the route is strict and any other key is a 400 (R-08). The first call runs 7.5 s after attach, then 7.5 s after each success. A success extends a 15 s lease and sends one SNAPSHOT per connection of that session. A non-2xx answer, timeout, identity mismatch or lease expiry sends an ERROR frame (`SESSION_VALIDATION_FAILED` / `SESSION_AUTHORITY_EXPIRED`) and closes with `4401 "Trader authentication failed"`. A revocation push closes at once; the 7.5 s validation bounds a lost notification.

## Frames and precision

[Protocol source](../../apps/engine/src/modules/realtime/domain/realtime-contract.ts) defines v1 AUTH_OK, SNAPSHOT, QUOTE, ACCOUNT_RISK, ACCOUNT_STATUS, RISK_BREACH and ERROR.

Quotes carry exact bid/ask strings, provider/Engine timestamps and sequence as a string. Account snapshots carry public ID/status/balance, riskAvailability and riskAsOf. Unavailable risk sends null equity/floating P&L/used/free margin; consumers must not treat null as zero.

The [broadcaster](../../apps/engine/src/modules/realtime/application/realtime-broadcaster.ts) separates reliable critical frames from coalesced lossy updates and bounds queues/buffered bytes. Slow clients can close with 1013 and must reconnect/recover. A connected socket or AUTH_OK is not current market/risk proof.

## Lifecycle timers are not realtime

Subscription and inactivity deadlines, liquidation intent, holds and terminal reasons are **not** carried on this socket. The Trader, Admin and Support interfaces read them from the authoritative REST routes (`GET /api/v1/trading/accounts/:accountId/lifecycle`, `GET /api/v1/trading/account-lifecycles`, `GET /api/v1/admin/accounts/:id/lifecycle`) as server UTC instants plus the server's `asOf`; the browser only counts the remaining time down locally (W9) and labels stale or unavailable data. An `ACCOUNT_STATUS` frame can reflect a lock or terminal status change, but a browser never decides trading permission from a countdown or a frame. After an expiry, qualification or payout-hold event the client must refresh through REST (`apps/web/src/lib/lifecycle-clock.ts`, `apps/web/src/test/account-lifecycle-timers.test.tsx`).

## Browser recovery and validation

Use ticket renewal, reconnection and authoritative REST refresh according to the [trader realtime client](../../apps/web/src/lib/). Stale updates and account switching must not overwrite a new selection. Financial text remains exact strings; only charts use finite numeric coordinates.

Sources: [server](../../apps/engine/src/modules/realtime/presentation/trader-realtime-server.ts), [API controller](../../apps/api/src/modules/realtime/presentation/realtime-auth.controller.ts), [ticket service](../../apps/api/src/modules/realtime/application/realtime-ticket.service.ts), and [protected routing guide](../../deploy/SAME-ORIGIN-API.md).

Protocol/auth/backpressure tests exist. DOCS-001 started no socket or live endpoint and changed no protocol. Related: [Engine](engine-overview.md), [market data](market-data.md), [terminal](../06-frontend/trading-terminal.md).
