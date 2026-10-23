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
  echo '{"level":"warn","logger":"pipzora.edge","msg":"ADMIN_ALLOWED_CIDRS is empty: the Admin and Support hosts accept every client IP"}' >&2
fi

exec "$@"
