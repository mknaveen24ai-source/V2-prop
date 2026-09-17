# Day 43 trading ingress and realtime contract

## Authority boundary

Trader HTTP routes resolve the authenticated user's public account ID, then send mutations over the authenticated internal Engine transport. `OrderService` remains the only order acceptance/cancellation entry point and `EngineRuntime` preserves per-account serialization. API routes never insert, update, or delete trading state.

The current Engine supports MARKET, LIMIT, STOP, and pending-order cancellation. It does not yet implement an authoritative position-close command, so the account contract reports `closePosition: false` and no close mutation route is exposed.

## Trader HTTP routes

- `GET /api/v1/trading/accounts`
- `GET /api/v1/trading/symbols`
- `GET /api/v1/trading/accounts/:publicAccountId/snapshot`
- `POST /api/v1/trading/accounts/:publicAccountId/orders`
- `GET /api/v1/trading/accounts/:publicAccountId/orders?limit=100&status=PENDING`
- `POST /api/v1/trading/accounts/:publicAccountId/orders/:orderId/cancel`
- `GET /api/v1/trading/accounts/:publicAccountId/positions`
- `POST /api/v1/realtime/ticket`

Mutations require the existing same-origin CSRF cookie/header proof. Order submission also requires an `Idempotency-Key` header. Financial request values are canonical positive decimal strings.

The public TypeScript payload and route contract is exported from `@propfirm/contracts/trading`.

## Browser realtime authentication

Day 43 uses an opaque, random, single-use ticket:

1. The browser calls `POST /api/v1/realtime/ticket` using its existing HttpOnly trader access cookie and CSRF proof.
2. The API validates the session and rate limit, then stores only the ticket hash and bound trader/session/version data in Redis for 30 seconds.
3. The browser keeps the returned ticket in memory, opens `/realtime` from an allowed Origin, and immediately sends `{"v":1,"type":"AUTH","token":"<ticket>"}`.
4. The Engine asks the API to atomically consume the ticket. The API revalidates session revocation, expiry, user status, and token version before returning the trader subject over the authenticated internal channel.
5. The Engine derives account scope from authoritative hot state. Account/risk/status delivery is automatic for those owned accounts; the protocol accepts no client-supplied account ID.

Quote subscription frames are `{"v":1,"type":"SUBSCRIBE","symbols":["EURUSD"]}` and `{"v":1,"type":"UNSUBSCRIBE","symbols":["EURUSD"]}`. Only enabled canonical symbols are accepted.

Access JWTs and refresh credentials are never returned by the ticket endpoint, accepted by realtime authentication, stored in browser storage, or placed in the WebSocket URL.
