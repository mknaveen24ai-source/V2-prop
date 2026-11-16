#!/usr/bin/env bash
# L-05 runbook rehearsal, local only. Runs the RUNBOOK.md procedures, in the order an operator
# would, against a disposable copy of docker-compose.prod.yml: deploy the previous release, deploy
# the current one (its migrations apply), back up now, sign the set off the server with a drill
# key, restore into a disposable database (and the refusal cases), roll back with --no-deps, roll
# forward, check migrations, rotate keys, scale, restart the Engine, the provider egress checks. Every RUNBOOK command is printed (`$ ...`, URL
# credentials masked) before it runs. Removes the stack, its volumes and the restore database on
# exit; the built images stay (tags: the two release shas).
#   deploy/rehearsal/runbook-rehearsal.sh            # current release = the working tree
#   SOURCE=head deploy/rehearsal/runbook-rehearsal.sh
#   PREVIOUS=<commit>                                # previous release (default 4b12888, Phase 04)
# PREVIOUS must be a release whose compose file uses the prop_venturas database role and the
# prop-venturas/* image names, like the current tree: set it to the first release cut after the
# Prop Venturas rename.
# The default predates the rename and cannot start with this script's .env.
set -euo pipefail

repo=$(git rev-parse --show-toplevel)
previous=$(git -C "$repo" rev-parse --short=12 "${PREVIOUS:-4b12888}")
work=$(mktemp -d "${TMPDIR:-/tmp}/prop-venturas-runbook.XXXXXX")
project=${REHEARSAL_PROJECT:-prop-venturas-runbook}
https_port=18443
ops="$work/opt/prop-venturas"   # plays /opt/prop-venturas: the release checkout plus .env and .release
secure="$work/secure"     # plays the offline backup identity, brought in only for the restore
restore_pg="$project-restore-pg"
postgres_image=postgres:17.11-alpine@sha256:eee6c6e1b0894fa4fe0075eb054af9fd1cf39a35321c2d4110626cfe506411fb
failures=0
mkdir -p "$ops" "$secure" "$work/previous" "$work/current"
chmod 0700 "$secure"

echo "== releases"
git -C "$repo" archive "$previous" | tar -x -C "$work/previous"
if [ "${SOURCE:-worktree}" = head ]; then
  current=$(git -C "$repo" rev-parse --short=12 HEAD)
  git -C "$repo" archive HEAD | tar -x -C "$work/current"
else
  current="$(git -C "$repo" rev-parse --short=12 HEAD)-wt"
  # Tracked files deleted in the working tree are still listed: skip them, do not fail.
  (cd "$repo" && git ls-files -co --exclude-standard -z |
    rsync -a --ignore-missing-args --files-from=- --from0 . "$work/current")
fi
echo "previous $previous, current $current"

dc() { (cd "$ops" && docker compose -p "$project" -f docker-compose.prod.yml "$@"); }
rb() { # print a RUNBOOK command (credentials in URLs masked), then run it
  printf '$ %s\n' "$*" | sed -E 's#(://[^:/@ ]*:)[^@ ]*@#\1***@#g'
  "$@"
}
fail() {
  echo "FAIL $*"
  failures=$((failures + 1))
}
expect_exit() { # expected-code label command... : run it, record pass/fail by its exit code
  local expected=$1 label=$2 status=0
  shift 2
  rb "$@" || status=$?
  if [ "$status" = "$expected" ]; then echo "ok   $label (exit $status)"; else fail "$label: exit $status, expected $expected"; fi
}
checkout() { # replace the code in the ops checkout with a release tree; .env and .release stay
  rsync -a --delete --exclude /.env --exclude '/.release*' "$1/" "$ops/"
}
env_set() { # NAME VALUE: replace or append in .env without printing the value
  local name=$1 value=$2
  if grep -q "^$name=" "$ops/.env"; then
    NAME=$name VALUE=$value perl -pi -e 's/^\Q$ENV{NAME}\E=.*$/$ENV{NAME}=$ENV{VALUE}/' "$ops/.env"
  else
    printf '%s=%s\n' "$name" "$value" >>"$ops/.env"
  fi
}
env_get() { sed -n "s/^$1=//p" "$ops/.env" | tail -1; }

cleanup() {
  echo "== cleanup"
  docker rm -f "$restore_pg" >/dev/null 2>&1 || true
  [ -f "$ops/docker-compose.prod.yml" ] || checkout "$work/current"
  # --profile replaces COMPOSE_PROFILES from .env: name local-db too, or its postgres survives.
  dc --profile monitoring --profile local-db down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

wait_healthy() { # [services...]: every listed (default: all) container healthy, migrate exited 0
  local started states pending filter=${*:-}
  started=$(date +%s)
  until
    states=$(dc ps -a --format '{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}')
    [ -z "$filter" ] || states=$(grep -E "^($(tr ' ' '|' <<<"$filter"))\|" <<<"$states" || true)
    pending=$(awk -F'|' '!(($1 == "migrate" && $2 == "exited" && $4 == 0) || $3 == "healthy")' <<<"$states")
    [ -n "$states" ] && [ -z "$pending" ]
  do
    if [ $(($(date +%s) - started)) -gt 240 ] || grep -qE '\|exited\|[^|]*\|[1-9]|\|unhealthy\|' <<<"$states"; then
      echo "$states"
      dc logs --tail 30 ${filter:+$filter}
      fail "services not healthy: ${filter:-all}"
      exit 1
    fi
    sleep 3
  done
  echo "healthy after $(($(date +%s) - started))s: ${filter:-all services}"
}
public_ready() { # trader/admin/support readiness through the edge over local TLS
  local host status
  dc cp edge:/data/caddy/pki/authorities/local/root.crt "$work/local-ca.crt" >/dev/null 2>&1
  for host in trader admin support; do
    status=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 --cacert "$work/local-ca.crt" \
      --resolve "$host.propventuras.localhost:$https_port:127.0.0.1" \
      "https://$host.propventuras.localhost:$https_port/api/v1/health/ready" || true)
    [ "$status" = 200 ] && echo "ok   $status https://$host.propventuras.localhost/api/v1/health/ready" ||
      fail "$status https://$host.propventuras.localhost/api/v1/health/ready"
  done
}
internal_health() { # [release tree]: the RUNBOOK conventions' internal health endpoints
  rb dc exec -T api wget -qO- http://127.0.0.1:4000/api/v1/health/ready && echo || fail "api ready"
  rb dc exec -T engine wget -qO- http://127.0.0.1:4100/ready && echo || fail "engine ready"
  if [ -f "${1:-$work/current}/apps/worker/src/health.ts" ]; then
    rb dc exec -T worker wget -qO- http://127.0.0.1:4200/health && echo || fail "worker health"
  else # releases before Phase 05 (R-05) have no worker HTTP health; compose health still applies
    echo "skip worker /health: this release predates it (container health above is its check)"
  fi
}

echo "== environment (.env from the current release's .env.example, rehearsal secrets)"
cp "$work/current/.env.example" "$ops/.env"
node "$work/current/deploy/rehearsal/fill-env.mjs" "$ops/.env" "$https_port"
chmod 0600 "$ops/.env"

echo
echo "#### Deploy the previous release ($previous)"
checkout "$work/previous"
cd "$ops"
echo "$previous" >.release
export PROP_VENTURAS_IMAGE_TAG="$previous"
rb dc build --quiet
rb dc up -d
wait_healthy
public_ready

echo
echo "#### Deploy (RUNBOOK › Deploy) the current release ($current)"
rb dc ps --format '{{.Service}} {{.State}} {{.Health}}'
rb cp .release .release.previous
checkout "$work/current" # the rehearsal's `git checkout --detach <release-sha>`
echo "$current" >.release
export PROP_VENTURAS_IMAGE_TAG="$current"
rb dc build --quiet
# The release introduces the backup service: the operator adds its recipient to .env. The private
# identity is generated off the server (here: the image's age-keygen) and only its public key is set.
docker run --rm --entrypoint age-keygen "prop-venturas/backup:$current" >"$secure/prop-venturas-backup.key" 2>/dev/null
chmod 0600 "$secure/prop-venturas-backup.key"
env_set BACKUP_AGE_RECIPIENTS "$(grep -oE 'age1[02-9ac-hj-np-z]{58}' "$secure/prop-venturas-backup.key" | head -1)"
expect_exit 0 "migrate check mode" dc run --rm -e MIGRATION_MODE=check migrate
rb dc up -d
wait_healthy
rb dc ps -a --format '{{.Service}}  {{.Image}}  {{.State}}  {{.Health}}  exit={{.ExitCode}}'
migrate_log=$(dc logs migrate --no-log-prefix | tail -3)
echo "$migrate_log"
grep -q '"result":"applied"' <<<"$migrate_log" && echo "ok   migrate applied" || fail "migrate log"
internal_health
public_ready

echo
echo "#### Backup now (Deploy › Check, Suspected payout fraud › Check)"
# Two synthetic KYC files so the restore proves the KYC archive too.
dc exec -T api sh -c 'printf "rehearsal kyc a\n" > /var/lib/prop-venturas/kyc/rehearsal-a.bin && printf "rehearsal kyc b\n" > /var/lib/prop-venturas/kyc/rehearsal-b.bin'
for _ in $(seq 1 40); do # the service's own first backup at start (none recorded on the volume)
  dc logs backup --no-log-prefix | grep -qE '"event":"backup\.(completed|failed)"' && break
  sleep 3
done
dc logs backup --no-log-prefix | grep -E '"event":"backup\.(first_run|completed|failed|disabled|refused)"' | head -3
expect_exit 0 "backup now" dc exec -T backup /opt/prop-venturas/backup/backup.sh
backup_id=$(dc exec -T backup ls -1 /backups | grep -E '^[0-9]{8}T[0-9]{6}Z$' | tail -1)
echo "newest set: $backup_id"

echo
echo "#### Sign the set off the server (backup-restore.md › Signing, D-02)"
# The server holds no signing key, so its set is unsigned. A throwaway drill key plays a key
# holder's agent-held key; the image's ssh-keygen is used only as a tool here, never on a server.
# Sets are copied into directories named after their id: restore.sh requires SET_ID = directory.
signer_image="prop-venturas/backup:$current"
docker run --rm --entrypoint ssh-keygen -v "$secure:/k" "$signer_image" \
  -q -t ed25519 -N '' -C rehearsal-drill-signer -f /k/drill-signer
printf 'rehearsal@prop-venturas namespaces="prop-venturas-backup" %s\n' \
  "$(cut -d' ' -f1,2 "$secure/drill-signer.pub")" >"$secure/allowed_signers"
sign_set() { # set-path-under-/sets log-name: the off-server signer
  docker run --rm --entrypoint /opt/prop-venturas/backup/sign-set.sh -v "$secure:/k" -v "$work/sets:/sets" \
    "$signer_image" --backup-dir "/sets/$1" --key /k/drill-signer --log "/k/$2"
}
mkdir -p "$work/sets/signed" "$work/sets/tampered" "$work/sets/forged" "$work/sets/forged-signed" "$work/restored-kyc"
dc cp "backup:/backups/$backup_id" "$work/sets/signed/$backup_id" >/dev/null
expect_exit 0 "sign the set off the server" sign_set "signed/$backup_id" signing.log
expect_exit 5 "the signer refuses an already signed set" sign_set "signed/$backup_id" signing.log

echo
echo "#### Restore (RUNBOOK › Restore the database › A) into a disposable database"
restore_password=$(openssl rand -hex 16)
docker run -d --rm --name "$restore_pg" --network "${project}_internal" \
  -e POSTGRES_PASSWORD="$restore_password" "$postgres_image" >/dev/null
for _ in $(seq 1 40); do docker exec "$restore_pg" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
for database in restore_check forged tampered; do docker exec "$restore_pg" createdb -U postgres "$database"; done
target() { printf 'postgresql://postgres:%s@%s:5432/%s' "$restore_password" "$restore_pg" "$1"; }
restore() { # backup-dir identity target-url kyc-subdir: the RUNBOOK restore command
  # KYC files go to a mounted directory: the service's /tmp is a 64 MB tmpfs. The drill's trusted
  # keys replace the committed allowed_signers, which holds no key until the founder adds them.
  rb dc run --rm --no-deps -v "$secure:/run/prop-venturas-restore:ro" -v "$work/sets:/sets:ro" \
    -v "$work/restored-kyc:/restore/kyc" backup /opt/prop-venturas/backup/restore.sh \
    --backup-dir "$1" --identity "$2" --target-url "$3" --kyc-dir "/restore/kyc/$4" \
    --allowed-signers "${restore_signers:-/run/prop-venturas-restore/allowed_signers}"
}
identity=/run/prop-venturas-restore/prop-venturas-backup.key
echo "== refused before any decrypt or database access (D-02, exit 5)"
expect_exit 5 "refuses the server's unsigned set" restore "/backups/$backup_id" "$identity" "$(target restore_check)" unsigned
restore_signers=/opt/prop-venturas/backup/allowed_signers \
  expect_exit 5 "refuses while the committed allowed_signers holds no key" restore "/sets/signed/$backup_id" "$identity" "$(target restore_check)" committed
started=$(date +%s)
expect_exit 0 "restore a signed set into an empty database" restore "/sets/signed/$backup_id" "$identity" "$(target restore_check)" check
echo "restore wall time: $(($(date +%s) - started))s"

echo "== refusal cases"
expect_exit 2 "refuses a non-empty target" restore "/sets/signed/$backup_id" "$identity" "$(target restore_check)" nonempty
expect_exit 2 "refuses the source database" restore "/sets/signed/$backup_id" "$identity" "$(env_get DATABASE_URL)" source
docker run --rm --entrypoint age-keygen "prop-venturas/backup:$current" >"$secure/wrong.key" 2>/dev/null
expect_exit 3 "refuses a wrong identity" restore "/sets/signed/$backup_id" /run/prop-venturas-restore/wrong.key "$(target tampered)" wrong
cp -a "$work/sets/signed/$backup_id" "$work/sets/tampered/$backup_id"
tampered_dump="$work/sets/tampered/$backup_id/db.dump.age"
byte=$(od -An -tu1 -j 4096 -N 1 "$tampered_dump" | tr -d ' ')
printf "\\$(printf '%03o' $(((byte + 1) % 256)))" |
  dd of="$tampered_dump" bs=1 seek=4096 conv=notrunc status=none
expect_exit 3 "refuses a tampered dump (hash mismatch)" restore "/sets/tampered/$backup_id" "$identity" "$(target tampered)" tampered
# A forged manifest: anyone holding the PUBLIC recipient can encrypt one and rewrite SHA256SUMS.
# Without a trusted signing key the old signature no longer matches: refused before decrypting.
cp -a "$work/sets/signed/$backup_id" "$work/sets/forged/$backup_id"
docker run --rm --entrypoint bash -v "$secure:/k:ro" -v "$work/sets/forged/$backup_id:/set" "prop-venturas/backup:$current" -c '
  set -euo pipefail
  age -d -i /k/prop-venturas-backup.key /set/manifest.json.age | jq -c ".tables[\"public.users\"] += 1" |
    age -r "$(grep -oE "age1[02-9ac-hj-np-z]{58}" /k/prop-venturas-backup.key | head -1)" >/set/manifest.new
  mv /set/manifest.new /set/manifest.json.age
  cd /set && sha256sum ./*.age ./SET_ID | sed "s# \./# #" >SHA256SUMS'
expect_exit 5 "refuses a forged, re-hashed set (signature)" restore "/sets/forged/$backup_id" "$identity" "$(target forged)" forged
# The same forgery signed by a trusted key (a compromised signer, its own fresh log): the restore
# still catches it, because it compares the restored data with the manifest.
cp -a "$work/sets/forged/$backup_id" "$work/sets/forged-signed/$backup_id"
mv "$work/sets/forged-signed/$backup_id/SHA256SUMS.sig" "$work/sets/forged-signed/stale-signature"
expect_exit 0 "a compromised signer signs the forgery" sign_set "forged-signed/$backup_id" compromised-signing.log
expect_exit 3 "detects a forged manifest after restoring" restore "/sets/forged-signed/$backup_id" "$identity" "$(target forged)" forged-signed

echo
echo "#### Roll back (RUNBOOK › Roll back) to $previous"
checkout "$work/previous" # the rehearsal's `git checkout --detach "$(cat .release.previous)"`
rb cp .release.previous .release
export PROP_VENTURAS_IMAGE_TAG="$(cat .release)"
rb dc up -d --no-deps --no-build api engine worker edge
wait_healthy api engine worker edge
rb dc ps api engine worker edge --format '{{.Service}} {{.Image}}'
[ "$(dc ps api engine worker edge --format '{{.Image}}' | grep -c ":$previous\$")" = 4 ] &&
  echo "ok   api engine worker edge run $previous" || fail "a rolled-back service does not run $previous"
internal_health "$work/previous"
public_ready
echo "== why --no-deps: the previous release's migrate job refuses the newer schema"
set +e
old_migrate=$(dc run --rm --no-deps migrate 2>&1)
old_migrate_status=$?
set -e
grep -m1 -oE 'UNKNOWN_STANDARD_MIGRATION_HISTORY' <<<"$old_migrate" || true
[ "$old_migrate_status" != 0 ] && grep -q UNKNOWN_STANDARD_MIGRATION_HISTORY <<<"$old_migrate" &&
  echo "ok   previous migrate exits $old_migrate_status with UNKNOWN_STANDARD_MIGRATION_HISTORY" ||
  fail "previous migrate: exit $old_migrate_status"

echo
echo "#### Roll forward to $current"
checkout "$work/current"
echo "$current" >.release
export PROP_VENTURAS_IMAGE_TAG="$current"
rb dc up -d
wait_healthy

echo
echo "#### Run and roll back migrations › Check / Verify"
check_out=$(dc run --rm -e MIGRATION_MODE=check migrate 2>&1) && echo "$check_out" | tail -1 || fail "migrate check"
grep -q '"result":"checked"' <<<"$check_out" && echo "ok   check mode validates configuration only" || fail "check mode result"

echo
echo "#### Rotate secrets and keys"
env_set INTERNAL_SERVICE_AUTH_SECRET "$(openssl rand -base64 32)"
rb dc up -d --no-deps api engine worker
wait_healthy api engine worker
sleep 10
internal_errors=$(dc logs --since 2m worker | grep -c -E 'INTERNAL_AUTH|"statusCode":401' || true)
[ "$internal_errors" = 0 ] && echo "ok   no internal-auth errors in the worker log" || fail "$internal_errors internal-auth errors"
for name in TRADER_JWT_SECRET ADMIN_JWT_SECRET SUPPORT_JWT_SECRET; do env_set "$name" "$(openssl rand -base64 32)"; done
rb dc up -d --no-deps api engine
wait_healthy api engine
old_kyc_key=$(env_get KYC_DATA_ENCRYPTION_KEY_BASE64)
env_set KYC_DATA_PREVIOUS_KEYS "k1:$old_kyc_key"
env_set KYC_DATA_ENCRYPTION_KEY_BASE64 "$(openssl rand -base64 32)"
env_set KYC_DATA_ENCRYPTION_KEY_ID k2
rb dc up -d --no-deps api
wait_healthy api
env_set REDIS_PASSWORD "$(openssl rand -hex 32)"
rb dc up -d redis api engine worker
wait_healthy
public_ready

echo
echo "#### Scale API and Worker"
rb dc up -d --no-deps --no-recreate --scale api=2 api
wait_healthy api
rb dc up -d --no-deps --no-recreate --scale worker=2 worker
wait_healthy worker
echo "replicas: api=$(dc ps api -q | wc -l) worker=$(dc ps worker -q | wc -l)"
public_ready
rb dc up -d --no-deps --no-recreate --scale api=1 api
rb dc up -d --no-deps --no-recreate --scale worker=1 worker
wait_healthy
echo "replicas: api=$(dc ps api -q | wc -l) worker=$(dc ps worker -q | wc -l)"

echo
echo "#### Engine outage › Check / Action 3"
rb dc exec -T engine wget -qO- http://127.0.0.1:4100/version && echo || fail "engine version"
started=$(date +%s)
rb dc restart engine
wait_healthy engine
echo "engine ready again after $(($(date +%s) - started))s"
internal_health

echo
echo "#### Payment provider down / Market feed down › egress checks"
rb dc exec -T api sh -c 'wget -qS --spider "${NOWPAYMENTS_API_BASE_URL:-https://api.nowpayments.io}" 2>&1 | head -3' || true
rb dc exec -T engine sh -c 'wget -qS --spider "${BIQUOTE_BASE_URL:-https://biquote.io}" 2>&1 | head -3' || true

echo
if [ "$failures" -gt 0 ]; then
  echo "$failures check(s) failed"
  exit 1
fi
echo "Runbook rehearsal passed"
