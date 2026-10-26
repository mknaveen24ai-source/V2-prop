#!/usr/bin/env bash
# DV-01 clean-copy proof, local only. Copies the committed tree (or the working tree without
# ignored files), fills only the REQUIRED values of .env.example with generated test secrets,
# starts docker-compose.prod.yml, waits for every service to be healthy, checks the public hosts
# through Caddy over local TLS, then removes the stack and its volumes.
#   deploy/rehearsal/clean-copy-proof.sh            # git archive HEAD
#   SOURCE=worktree deploy/rehearsal/clean-copy-proof.sh
#   MONITORING=1 ...   after the base proof, also start the `monitoring` profile (Prometheus,
#                      node-exporter, Grafana) and check targets, rules, dashboard and edge isolation
#   REHEARSAL_PROJECT=<name>  compose project name (default prop-venturas-rehearsal), for parallel runs
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
work=$(mktemp -d "${TMPDIR:-/tmp}/prop-venturas-clean-copy.XXXXXX")
project=${REHEARSAL_PROJECT:-prop-venturas-rehearsal}
https_port=18443
http_port=18480
healthy_within_seconds=180

echo "== clean copy (${SOURCE:-head}) -> $work/src"
mkdir -p "$work/src"
if [ "${SOURCE:-head}" = worktree ]; then
  # Tracked files deleted in the working tree are still listed: skip them, do not fail.
  (cd "$repo" && git ls-files -co --exclude-standard -z |
    rsync -a --ignore-missing-args --files-from=- --from0 . "$work/src")
else
  git -C "$repo" archive HEAD | tar -x -C "$work/src"
  echo "HEAD $(git -C "$repo" rev-parse HEAD)"
fi
cd "$work/src"
cp .env.example .env
node deploy/rehearsal/fill-env.mjs .env "$https_port"
grafana_port=13030
grafana_password=$(openssl rand -hex 16)
if [ "${MONITORING:-0}" = 1 ]; then
  printf 'GRAFANA_ADMIN_PASSWORD=%s\nGRAFANA_PORT=%s\n' "$grafana_password" "$grafana_port" >>.env
fi

compose=(docker compose -p "$project" -f docker-compose.prod.yml)
cleanup() {
  echo "== docker compose down -v"
  # --profile replaces COMPOSE_PROFILES from .env: name local-db too, or its postgres survives.
  "${compose[@]}" --profile monitoring --profile local-db down -v --remove-orphans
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
check 200 trader.propventuras.localhost /api/v1/health/live
check 200 trader.propventuras.localhost /api/v1/health/ready
check 200 admin.propventuras.localhost /api/v1/health/ready
check 200 support.propventuras.localhost /api/v1/health/ready
check 200 trader.propventuras.localhost /
check 200 trader.propventuras.localhost /dashboard
check 200 admin.propventuras.localhost /
check 200 support.propventuras.localhost /
check 200 propventuras.localhost /
check 404 propventuras.localhost /no-such-page
# S-05 / S-06: internal routes are denied on every public host.
check 404 trader.propventuras.localhost /api/v1/internal/payments/reconcile -X POST
check 404 admin.propventuras.localhost /API/V1/INTERNAL/payments/reconcile -X POST
check 404 trader.propventuras.localhost /internal/v1/trading/orders -X POST
check 101 trader.propventuras.localhost /realtime --http1.1 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
  -H "Origin: https://trader.propventuras.localhost:$https_port"
redirect=$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' --max-time 10 \
  --resolve "trader.propventuras.localhost:$http_port:127.0.0.1" \
  "http://trader.propventuras.localhost:$http_port/" || true)
echo "http -> $redirect"

echo "== migrate job"
"${compose[@]}" logs migrate --no-log-prefix | tail -n 6

# O-01: no metrics endpoint or port is reachable from outside the compose network.
echo "== metrics are not exposed"
for host in trader admin support; do
  body=$(curl -sS --max-time 10 --cacert "$work/local-ca.crt" \
    --resolve "$host.propventuras.localhost:$https_port:127.0.0.1" \
    "https://$host.propventuras.localhost:$https_port/metrics" || true)
  if grep -qE '# HELP |nodejs_eventloop_lag' <<<"$body"; then
    echo "FAIL /metrics served on $host"
    failures=$((failures + 1))
  else
    echo "ok   /metrics not served on $host"
  fi
done
for service in api engine worker; do
  published=$("${compose[@]}" port "$service" 4001 2>/dev/null || true)
  published="$published$("${compose[@]}" port "$service" 4101 2>/dev/null || true)$("${compose[@]}" port "$service" 4200 2>/dev/null || true)"
  if [ -n "$published" ]; then
    echo "FAIL $service publishes a metrics port: $published"
    failures=$((failures + 1))
  else
    echo "ok   $service publishes no metrics port"
  fi
done

if [ "${MONITORING:-0}" = 1 ]; then
  echo "== monitoring profile"
  "${compose[@]}" --profile monitoring up -d --wait --wait-timeout 150
  "${compose[@]}" --profile monitoring ps -a --format '{{.Service}}  {{.State}}  {{.Health}}'
  sleep 20 # two scrape intervals
  targets=$("${compose[@]}" exec -T prometheus wget -qO- http://127.0.0.1:9090/api/v1/targets)
  node -e '
    const d = JSON.parse(process.argv[1]).data.activeTargets;
    for (const t of d) console.log(`target ${t.labels.job} ${t.health}`);
    process.exit(d.length === 5 && d.every((t) => t.health === "up") ? 0 : 1);
  ' "$targets" || { echo "FAIL a Prometheus target is not up"; failures=$((failures + 1)); }
  rules=$("${compose[@]}" exec -T prometheus wget -qO- http://127.0.0.1:9090/api/v1/rules)
  node -e '
    const r = JSON.parse(process.argv[1]).data.groups.flatMap((g) => g.rules);
    console.log(`alert rules loaded: ${r.length}, evaluation errors: ${r.filter((x) => x.health !== "ok").length}`);
    process.exit(r.length === 12 && r.every((x) => x.health === "ok") ? 0 : 1);
  ' "$rules" || { echo "FAIL alert rules not loaded/healthy"; failures=$((failures + 1)); }
  # D-30: Prometheus hands alerts to Alertmanager (no Telegram settings here: alerts stay local).
  alertmanagers=$("${compose[@]}" exec -T prometheus wget -qO- http://127.0.0.1:9090/api/v1/alertmanagers)
  node -e '
    const a = JSON.parse(process.argv[1]).data.activeAlertmanagers;
    console.log(`active alertmanagers: ${a.map((x) => x.url).join(", ")}`);
    process.exit(a.length === 1 && a[0].url.includes("alertmanager:9093") ? 0 : 1);
  ' "$alertmanagers" || { echo "FAIL Prometheus has no active Alertmanager"; failures=$((failures + 1)); }
  grafana="http://127.0.0.1:$grafana_port"
  curl -fsS --max-time 10 "$grafana/api/health" >/dev/null && echo "ok   grafana health" ||
    { echo "FAIL grafana health"; failures=$((failures + 1)); }
  curl -fsS --max-time 10 -u "admin:$grafana_password" "$grafana/api/search?query=Prop%20Venturas" |
    grep -q 'prop-venturas-overview' && echo "ok   starter dashboard provisioned" ||
    { echo "FAIL dashboard not provisioned"; failures=$((failures + 1)); }
  curl -fsS --max-time 10 -u "admin:$grafana_password" "$grafana/api/datasources" |
    grep -q '"name":"Prometheus"' && echo "ok   prometheus datasource provisioned" ||
    { echo "FAIL datasource not provisioned"; failures=$((failures + 1)); }
  anon=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$grafana/api/search?query=Prop%20Venturas")
  [ "$anon" = 401 ] && echo "ok   grafana refuses anonymous access ($anon)" ||
    { echo "FAIL grafana anonymous status $anon"; failures=$((failures + 1)); }
  grafana_bind=$("${compose[@]}" port grafana 3000)
  case "$grafana_bind" in
    127.0.0.1:*) echo "ok   grafana bound to $grafana_bind" ;;
    *) echo "FAIL grafana bound to $grafana_bind"; failures=$((failures + 1)) ;;
  esac
fi

if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "Clean-copy proof passed"
