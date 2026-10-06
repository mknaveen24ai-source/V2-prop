# Same-origin API routing

Build Trader, Admin, and Support with `NEXT_PUBLIC_API_URL` unset or empty. Each app calls `/api/v1/...` on its own HTTPS host. `deploy/Caddyfile` forwards `/api/*` unchanged to the private API and serves the matching SPA from its built `dist` directory. Set `TRADER_HOST`, `ADMIN_HOST`, `SUPPORT_HOST`, `API_UPSTREAM`, `TRADER_DIST`, `ADMIN_DIST`, and `SUPPORT_DIST` in the proxy environment. Keep the API upstream private. Caddy obtains public HTTPS certificates for the three hostnames when DNS and ports are configured.

For the API, set `TRADER_APP_ORIGIN`, `ADMIN_APP_ORIGIN`, and `SUPPORT_APP_ORIGIN` to the corresponding `https://` origins, and include all three in `CORS_ALLOWED_ORIGINS`. Set `TRUSTED_PROXY_HOPS=1` only when one trusted reverse proxy is directly in front of the API. Cookies have no Domain attribute; each public host receives only its own host-scoped cookies. The API requires an allowed Origin and a matching `pf_csrf` cookie/header for authenticated browser mutations, including refresh.

The API and Worker must share the same `AUTH_EMAIL_ENCRYPTION_KEY_BASE64`, generated as 32 random bytes and stored in the secret manager. The Worker also needs `AUTH_EMAIL_PROVIDER=resend`, a verified `AUTH_EMAIL_FROM`, `RESEND_API_KEY`, and the Trader/Admin HTTPS origins. The API transaction writes an encrypted token email to `outbox_messages`; the Worker retries provider failures. Monitor unpublished auth-email events and `last_error_code`, and alert when the oldest event approaches its token expiry. Rotate the encryption key only after draining pending events or providing a key-version migration, since old events cannot be decrypted with a new key.

Before production cutover, validate the proxy configuration with `caddy validate --config deploy/Caddyfile --adapter caddyfile` using the actual environment. From each public host, verify that a same-origin `/api/v1/...` request reaches the API, the correct SPA loads on deep links, login sets host-only cookies, and a refresh rejects missing Origin or CSRF. Exercise provider failure/retry and the Admin invitation fragment link with live identities and a verified sender.

## Trader realtime quotes

Set `ENGINE_UPSTREAM` to the private Engine HTTP/WebSocket listener (for example
`127.0.0.1:4100`). Caddy forwards Trader `/realtime*` requests unchanged to that
upstream before the SPA fallback. Caddy reverse_proxy handles WebSocket upgrades;
do not strip the Upgrade/Connection headers or expose internal Engine command routes.
Admin/Support retain their API and static routes.

For staging/production, select `MARKET_DATA_PROVIDER=biquote` explicitly on the Engine.
Use `deploy/realtime.env.example` as a non-secret overlay on the complete deployment
configuration. Keep the local/test mock provider available. This task does not change
an operator's local .env or start an execution-capable production Engine.

Build Trader with `NEXT_PUBLIC_REALTIME_URL` unset/empty for same-origin:
HTTPS pages use WSS and HTTP pages use WS at `/realtime`. An explicit URL must use
WS/WSS, have exactly that path, and contain no credentials, query or fragment.
Staging/production builds reject explicit WS URLs; HTTPS browsers also reject them
at runtime. Local direct Engine connections may use `ws://localhost:4100/realtime`.
Public values are baked into Vite builds, so rebuild when changing them.

Mirror each Engine `MARKET_DATA_STALE_*_MS` in the corresponding
`NEXT_PUBLIC_MARKET_DATA_STALE_*_MS` browser build setting (or use a smaller
conservative value). Defaults are 30 seconds. The browser uses Engine/provider
timestamps to mark individual retained quotes stale even while the socket is live.
Browser freshness is presentation only; Engine fresh-current-feed validation remains
authoritative for orders, triggers, risk and liquidation.

Authenticated traders with no accounts can subscribe to canonical symbols and view
quotes/charts. Their terminal exposes no account mutation controls. Quote authentication
requires `realtimeReady`: ownership, database health, completed hydration/reconciliation,
and a READY or WAITING_FOR_MARKET_DATA runtime. Global execution `ready` and the
risk-snapshot gates remain unchanged. Missing unrelated account symbols therefore
do not reject the quote socket; unavailable symbols never receive fabricated prices.

Before cutover, validate Caddy with the actual environment, then verify an authenticated
Trader WSS connection upgrades with HTTP 101 (rather than SPA HTML), receives fresh
XAUUSD/EURUSD/GBPUSD quotes, reconnects/resubscribes after interruption, and marks
stopped symbols stale. Test accountless and owned-account sessions and confirm private
account data remains scoped to ownership. Do not place production orders for this check.
