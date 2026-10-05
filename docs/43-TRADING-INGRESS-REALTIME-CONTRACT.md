# Day 43 trading ingress and realtime contract

## Authority boundary

Trader HTTP routes resolve the authenticated user's public account ID, then send mutations over the authenticated internal Engine transport. `OrderService` remains the only order acceptance/cancellation entry point and `EngineRuntime` preserves per-account serialization. API routes never insert, update, or delete trading state.

The current Engine supports MARKET, LIMIT, STOP, pending-order cancellation, and full/partial position close. The account contract reports `closePosition: true` and `partialClose: true`. Manual close uses the existing `PositionCloseService` through the authenticated internal Engine transport; no execution logic belongs in the browser or API.

## Trader HTTP routes

- `GET /api/v1/trading/accounts`
- `GET /api/v1/trading/symbols`
- `GET /api/v1/trading/accounts/:publicAccountId/snapshot`
- `POST /api/v1/trading/accounts/:publicAccountId/orders`
- `GET /api/v1/trading/accounts/:publicAccountId/orders?limit=100&status=PENDING`
- `POST /api/v1/trading/accounts/:publicAccountId/orders/:orderId/cancel`
- `GET /api/v1/trading/accounts/:publicAccountId/positions`
- `POST /api/v1/trading/accounts/:publicAccountId/positions/:positionId/close`
- `POST /api/v1/realtime/ticket`

Mutations require the existing same-origin CSRF cookie/header proof. Order submission and position close also require an `Idempotency-Key` header. Financial request values are canonical positive decimal strings.

## P0-001 terminal manual close

The close endpoint accepts exactly `{ "volume": "0.50000000" }`. Volume must be positive, with at most 16 integer and 8 fractional digits (numeric(24,8)). Full close sends the authoritative `openVolume`, not `initialVolume`; a smaller volume uses the same endpoint for partial close. The current close contract/catalog does not expose additional symbol minimum or step constraints; the UI must not invent them.

Only OPEN rows expose Close. The shared confirmation dialog displays symbol, direction, requested volume and full/partial action. Partial input is validated without rounding or floating-point arithmetic, including the open-volume ceiling. Equal input is explicitly labeled full close. Remaining volume is a preview; execution prices remain market-dependent.

The browser prevents repeat submission while pending and retains the same payload/key for uncertain retries within the selected account's panel lifetime. An account change clears the panel context. Authenticated cookies and CSRF use the existing API client. The API resolves account ownership and the Engine remains authoritative for locks, news restrictions, feed availability, account status, position state and concurrent closes.

The response is the existing `{ data, meta: { requestId } }` envelope. Close data contains execution/position IDs, string closed/remaining volumes and position version, replay flag, and authoritative settlement fields. The frontend reads close evidence and refreshes snapshot, orders and positions through the existing generation/abort mechanism after success or rejection; it never derives balance or P&L locally. Known API errors are visible, uncertain results offer same-command retry, and a changed/removed/CLOSING position requires reopening a fresh confirmation for a new command.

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
