#!/usr/bin/env bash
# DV-01 clean-copy proof, local only. Copies the committed tree (or the working tree without
# ignored files), fills only the REQUIRED values of .env.example with generated test secrets,
# starts docker-compose.prod.yml, waits for every service to be healthy, checks the public hosts
# through Caddy over local TLS, then removes the stack and its volumes.
#   deploy/rehearsal/clean-copy-proof.sh            # git archive HEAD
#   SOURCE=worktree deploy/rehearsal/clean-copy-proof.sh
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d "${TMPDIR:-/tmp}/pipzora-clean-copy.XXXXXX")
project=pipzora-rehearsal
https_port=18443
http_port=18480
healthy_within_seconds=180

echo "== clean copy (${SOURCE:-head}) -> $work/src"
mkdir -p "$work/src"
if [ "${SOURCE:-head}" = worktree ]; then
  (cd "$repo" && git ls-files -co --exclude-standard -z |
    rsync -a --files-from=- --from0 . "$work/src")
else
  git -C "$repo" archive HEAD | tar -x -C "$work/src"
  echo "HEAD $(git -C "$repo" rev-parse HEAD)"
fi
cd "$work/src"
cp .env.example .env
node deploy/rehearsal/fill-env.mjs .env "$https_port"

compose=(docker compose -p "$project" -f docker-compose.prod.yml)
cleanup() {
  echo "== docker compose down -v"
  "${compose[@]}" down -v --remove-orphans
  rm -rf "$work"
}
trap cleanup EXIT

echo "== build"
"${compose[@]}" build --quiet

echo "== up"
started=$(date +%s)
"${compose[@]}" up -d
until
  states=$("${compose[@]}" ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}')
  pending=$(awk -F'|' '!(($1 == "migrate" && $2 == "exited" && $4 == 0) || $3 == "healthy")' <<<"$states")
  [ -z "$pending" ]
do
  if [ $(($(date +%s) - started)) -gt "$healthy_within_seconds" ]; then
    echo "Not healthy within ${healthy_within_seconds}s:"
    echo "$pending"
    "${compose[@]}" logs --tail 40
    exit 1
  fi
  if grep -qE '\|exited\|[^|]*\|[1-9]|\|unhealthy\|' <<<"$states"; then
    echo "A service failed:"
    echo "$states"
    "${compose[@]}" logs --tail 40
    exit 1
  fi
  sleep 3
done
echo "All services healthy after $(($(date +%s) - started))s"
"${compose[@]}" ps -a --format '{{.Service}}  {{.Image}}  {{.State}}  {{.Health}}  exit={{.ExitCode}}'

"${compose[@]}" cp edge:/data/caddy/pki/authorities/local/root.crt "$work/local-ca.crt" >/dev/null
failures=0
check() {
  local expected=$1 host=$2 path=$3
  shift 3
  local status
  status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 --cacert "$work/local-ca.crt" \
    --resolve "$host:$https_port:127.0.0.1" "$@" "https://$host:$https_port$path" || true)
  if [ "$status" = "$expected" ]; then
    printf 'ok   %s https://%s%s\n' "$status" "$host" "$path"
  else
    printf 'FAIL %s https://%s%s (expected %s)\n' "$status" "$host" "$path" "$expected"
    failures=$((failures + 1))
  fi
}

echo "== through Caddy over local TLS"
check 200 trader.pipzora.localhost /api/v1/health/live
check 200 trader.pipzora.localhost /api/v1/health/ready
check 200 admin.pipzora.localhost /api/v1/health/ready
check 200 support.pipzora.localhost /api/v1/health/ready
check 200 trader.pipzora.localhost /
check 200 trader.pipzora.localhost /dashboard
check 200 admin.pipzora.localhost /
check 200 support.pipzora.localhost /
check 200 pipzora.localhost /
check 404 pipzora.localhost /no-such-page
# S-05 / S-06: internal routes are denied on every public host.
check 404 trader.pipzora.localhost /api/v1/internal/payments/reconcile -X POST
check 404 admin.pipzora.localhost /API/V1/INTERNAL/payments/reconcile -X POST
check 404 trader.pipzora.localhost /internal/v1/trading/orders -X POST
check 101 trader.pipzora.localhost /realtime --http1.1 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  -H "Origin: https://trader.pipzora.localhost:$https_port"
redirect=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 \
  --resolve "trader.pipzora.localhost:$http_port:127.0.0.1" \
  "http://trader.pipzora.localhost:$http_port/" || true)
echo "http -> $redirect"

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "Clean-copy proof passed"
