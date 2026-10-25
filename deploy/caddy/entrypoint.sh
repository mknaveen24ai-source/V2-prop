#!/bin/sh
# Edge image entrypoint: start-up checks, then Caddy.
set -eu

# S-08: ADMIN_ALLOWED_CIDRS (CIDRs separated by spaces or commas) limits the Admin and Support
# hosts to those client IPs. Empty means every client: unset it so the Caddyfile default (all
# addresses) applies, because an empty client_ip matcher would match nobody and lock everyone out.
ADMIN_ALLOWED_CIDRS=$(printf '%s' "${ADMIN_ALLOWED_CIDRS:-}" | tr ',\t\n' '   ' | xargs)
export ADMIN_ALLOWED_CIDRS
if [ -z "$ADMIN_ALLOWED_CIDRS" ]; then
  unset ADMIN_ALLOWED_CIDRS
  echo '{"level":"warn","logger":"prop-venturas.edge","msg":"ADMIN_ALLOWED_CIDRS is empty: the Admin and Support hosts accept every client IP"}' >&2
fi

# O-01 / D-32: browser error tracking (Sentry) is allowed on the three authenticated SPAs (web, admin,
# support) only; the public marketing site has none and keeps connect-src 'none'. The SPAs need the
# ingest origin in connect-src. With no SENTRY_BROWSER_INGEST_ORIGIN the CSP is unchanged. When set it must be one https origin, e.g.
# https://o123456.ingest.sentry.io (the host of the SPA NEXT_PUBLIC_SENTRY_DSN): no wildcard, path, query
# or credentials; anything else stops the edge from starting rather than widening the policy.
SENTRY_BROWSER_INGEST_ORIGIN=$(printf '%s' "${SENTRY_BROWSER_INGEST_ORIGIN:-}" | tr -d ' \t\r\n')
if [ -n "$SENTRY_BROWSER_INGEST_ORIGIN" ]; then
  if ! printf '%s' "$SENTRY_BROWSER_INGEST_ORIGIN" |
    grep -Eq '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?$'; then
    echo '{"level":"error","logger":"prop-venturas.edge","msg":"SENTRY_BROWSER_INGEST_ORIGIN must be a single https origin such as https://o123456.ingest.sentry.io (no wildcard, path or credentials)"}' >&2
    exit 1
  fi
  SPA_CSP_CONNECT_EXTRA=" $SENTRY_BROWSER_INGEST_ORIGIN"
  export SPA_CSP_CONNECT_EXTRA
else
  unset SPA_CSP_CONNECT_EXTRA
fi

exec "$@"
