#!/usr/bin/env bash
# D-01 backup: one consistent, encrypted backup set of the database and the KYC file store.
#
#   BACKUP_DATABASE_URL      libpq URL of the database to back up (required)
#   BACKUP_AGE_RECIPIENTS    age PUBLIC keys (age1...), space/comma separated (required)
#   BACKUP_STAGING_DIR       where sets are staged and rotated locally (default /backups)
#   KYC_SOURCE_DIR           KYC file store, mounted read-only (default /var/lib/prop-venturas/kyc;
#                            missing directory = no KYC tarball, logged)
#   BACKUP_REMOTE            rclone destination `name:bucket/path`, the remote configured through
#                            RCLONE_CONFIG_<NAME>_* environment variables; unset = local only
#   BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY   D-27 Standard 7 / 4 / 12, applied to the staging volume
#                            only; offsite sets are pruned off the server (D-85, prune-remote.sh)
#   BACKUP_CHECKSUM_TABLES   tables checksummed against the restore (default: money tables)
#   BACKUP_HEARTBEAT         write worker_heartbeats DATABASE_BACKUP (default true)
#   BACKUP_QUERY_TIMEOUT_SECONDS  longest wait for one answer in the snapshot session, e.g. the
#                            counts + checksums query on a large database (default 1800)
#
# Consistency: a REPEATABLE READ transaction exports a snapshot; pg_dump --snapshot and the
# per-table row counts and checksums all read that exact snapshot, so the manifest describes the
# dump bit for bit. The dump is streamed through age: no plaintext dump touches the disk.
# Layout of a set: <id>/{db.dump.age, kyc.tar.age, manifest.json.age, SET_ID, SHA256SUMS}; the
# off-server signer later adds SHA256SUMS.sig (D-02, sign-set.sh).
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"

url=${BACKUP_DATABASE_URL:-${DATABASE_URL:-}}
staging=${BACKUP_STAGING_DIR:-/backups}
kyc_source=${KYC_SOURCE_DIR:-/var/lib/prop-venturas/kyc}
remote=${BACKUP_REMOTE:-}
daily=${BACKUP_RETENTION_DAILY:-7}
weekly=${BACKUP_RETENTION_WEEKLY:-4}
monthly=${BACKUP_RETENTION_MONTHLY:-12}
query_timeout=${BACKUP_QUERY_TIMEOUT_SECONDS:-1800}
checksum_tables=${BACKUP_CHECKSUM_TABLES:-$DEFAULT_CHECKSUM_TABLES}
heartbeat=${BACKUP_HEARTBEAT:-true}
started=$(date +%s)
id=${BACKUP_ID:-$(date -u +%Y%m%dT%H%M%SZ)}
work=""
psql_pid=""

[ -n "$url" ] || die backup.config_invalid reason="BACKUP_DATABASE_URL (or DATABASE_URL) is not set"
valid_backup_id "$id" || die backup.config_invalid reason="invalid backup id"
for retention in "$daily" "$weekly" "$monthly"; do
  [[ $retention =~ ^[1-9][0-9]{0,3}$ ]] || die backup.config_invalid reason="retention counts must be positive integers"
done
[[ $query_timeout =~ ^[1-9][0-9]{1,4}$ ]] ||
  die backup.config_invalid reason="BACKUP_QUERY_TIMEOUT_SECONDS must be an integer from 10 to 99999"
# Every listed key must be valid: a mistyped extra recipient must fail loudly, not be dropped.
parse_recipients "${BACKUP_AGE_RECIPIENTS:-}" >/dev/null ||
  die backup.config_invalid reason="BACKUP_AGE_RECIPIENTS must list only valid age public keys (age1...), at least one"
mapfile -t recipients < <(parse_recipients "$BACKUP_AGE_RECIPIENTS")
age_args=()
for key in "${recipients[@]}"; do age_args+=(-r "$key"); done
mkdir -p "$staging"
[ -w "$staging" ] || die backup.config_invalid reason="BACKUP_STAGING_DIR is not writable"

heartbeat_write() { # status
  [ "$heartbeat" = true ] || return 0
  psql "$url" -X -q -v ON_ERROR_STOP=1 -v status="$1" -v details="$2" <<'SQL' >/dev/null 2>&1 || log WARN backup.heartbeat_failed
INSERT INTO worker_heartbeats(name,status,last_seen_at,last_completed_at,details)
VALUES ('DATABASE_BACKUP', :'status', public.prop_venturas_risk_now(),
        CASE WHEN :'status' = 'COMPLETED' THEN public.prop_venturas_risk_now() END, :'details'::jsonb)
ON CONFLICT (name) DO UPDATE SET status = EXCLUDED.status, last_seen_at = EXCLUDED.last_seen_at,
  last_completed_at = COALESCE(EXCLUDED.last_completed_at, worker_heartbeats.last_completed_at),
  details = EXCLUDED.details;
SQL
}

cleanup() {
  local status=$?
  if [ -n "$psql_pid" ]; then
    kill "$psql_pid" 2>/dev/null || true
  fi
  if [ "$status" -ne 0 ]; then
    [ -n "$work" ] && rm -rf "$work"
    log ERROR backup.failed id="$id" exit_code="$status" seconds="$(($(date +%s) - started))"
    heartbeat_write FAILED "$(jq -nc --arg id "$id" '{backupId:$id}')" || true
  fi
}
trap cleanup EXIT

work="$staging/$id.partial"
[ ! -e "$staging/$id" ] || die backup.exists id="$id"
rm -rf "$work"
mkdir -p "$work"
chmod 0700 "$work"
log INFO backup.started id="$id" recipients="${#recipients[@]}" remote="$([ -n "$remote" ] && echo configured || echo none)"

# --- 1. Exporting snapshot, held open by a psql coprocess until the dump is done ---------------
coproc PSQL { psql "$url" -X -q -A -t -P pager=off -v ON_ERROR_STOP=1 2>&1; }
psql_pid=$PSQL_PID
exec 3>&"${PSQL[1]}" 4<&"${PSQL[0]}"

psql_ask() { # sql... -> prints the result lines until the sentinel
  printf '%s\n\\echo __END__\n' "$1" >&3
  local line out=""
  while IFS= read -r -t "$query_timeout" line <&4; do
    [ "$line" = "__END__" ] && { printf '%s' "$out"; return 0; }
    out+="${out:+$'\n'}$line"
  done
  die backup.database_session_lost
}
psql_catalog() { # separate short connection for catalog lookups (not part of the snapshot)
  psql "$url" -X -q -A -t -P pager=off -v ON_ERROR_STOP=1 -c "$1"
}

psql_ask "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" >/dev/null
psql_ask "SET TimeZone = 'UTC';" >/dev/null
snapshot=$(psql_ask "SELECT pg_export_snapshot();")
[[ $snapshot =~ ^[0-9A-F]+-[0-9A-F]+-[0-9]+$ ]] || die backup.snapshot_failed reason="no snapshot id"
server_version=$(psql_ask "SHOW server_version;")
database_name=$(psql_ask "SELECT current_database();")
system_identifier=$(psql_catalog "SELECT system_identifier FROM pg_control_system()" 2>/dev/null || true)

# --- 2. Encrypted dump from that snapshot (streamed through age) --------------------------------
log INFO backup.dump_started id="$id"
pg_dump --dbname="$url" --format=custom --snapshot="$snapshot" --no-owner --no-privileges --compress=6 |
  age "${age_args[@]}" >"$work/db.dump.age"

# --- 3. Counts and checksums from the very same snapshot ---------------------------------------
verification=$(psql_ask "$(verification_sql psql_catalog "$checksum_tables");")
jq -e '.tables and .checksums' <<<"$verification" >/dev/null || die backup.verification_failed
psql_ask "ROLLBACK;" >/dev/null
exec 3>&- 4<&-
kill "$psql_pid" 2>/dev/null || true
psql_pid=""

# --- 4. KYC file store: inventory first, then exactly those files ------------------------------
kyc_json='{"present":false,"count":0,"files":[]}'
if [ -d "$kyc_source" ]; then
  listing="$work/.kyc-list"
  (cd "$kyc_source" && find . -type f -print0 | sort -z) >"$listing"
  kyc_json=$(
    cd "$kyc_source"
    xargs -0 -r sha256sum <"$listing" |
      jq -R -s '[split("\n")[] | select(length > 0) | capture("^(?<sha256>[0-9a-f]{64})  \\./(?<path>.*)$")]
                | {present: true, count: length, files: .}'
  )
  (cd "$kyc_source" && tar --null -T "$listing" --format=posix -cf -) | age "${age_args[@]}" >"$work/kyc.tar.age"
  rm -f "$listing"
  log INFO backup.kyc_archived id="$id" files="$(jq .count <<<"$kyc_json")"
else
  log WARN backup.kyc_missing id="$id" reason="KYC_SOURCE_DIR does not exist; no KYC archive in this set"
fi

# --- 5. Manifest (encrypted) and checksums of every encrypted artifact -------------------------
jq -n --arg id "$id" --arg created "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg snapshot "$snapshot" \
  --arg version "$server_version" --arg database "$database_name" \
  --arg target "$(url_target "$url")" --arg sysid "$system_identifier" \
  --argjson verification "$verification" --argjson kyc "$kyc_json" \
  --argjson retention "$(jq -nc --argjson d "$daily" --argjson w "$weekly" --argjson m "$monthly" '{daily:$d,weekly:$w,monthly:$m}')" \
  '{format: 1, id: $id, createdAt: $created,
    source: {database: $database, target: $target, serverVersion: $version,
             systemIdentifier: (if $sysid == "" then null else $sysid end), snapshot: $snapshot},
    tables: $verification.tables, checksums: $verification.checksums, kyc: $kyc, retention: $retention}' |
  age "${age_args[@]}" >"$work/manifest.json.age"
# SET_ID + SHA256SUMS (D-02). No signing key exists here: the set stays unsigned until the
# off-server signer (sign-set.sh) adds SHA256SUMS.sig, and restore.sh refuses it until then.
seal_backup_set "$work" "$id"
chmod 0600 "$work"/*
mv "$work" "$staging/$id"
work=""
bytes=$(du -sb "$staging/$id" | cut -f1)
log INFO backup.staged id="$id" bytes="$bytes" tables="$(jq '.tables | length' <<<"$verification")"

# --- 6. Local retention, then upload (no offsite deletes, D-85) -------------------------------
local_ids() {
  local entry
  for entry in "$staging"/*/; do
    [ -d "$entry" ] && basename "$entry"
  done
  return 0
}
rotate_local() {
  local stale
  while IFS= read -r stale; do
    [ -n "$stale" ] || continue
    rm -rf "${staging:?}/$stale"
    log INFO backup.rotated where=local id="$stale"
  done < <(local_ids | retention_delete_list "$daily" "$weekly" "$monthly")
}
rotate_local
if [ -n "$remote" ]; then
  export RCLONE_CONFIG=${RCLONE_CONFIG:-/tmp/rclone.conf}
  : >>"$RCLONE_CONFIG"
  rclone copy --checksum --quiet "$staging/$id" "$remote/$id"
  rclone check --one-way --quiet "$staging/$id" "$remote/$id"
  log INFO backup.uploaded id="$id"
  # D-85: the server never deletes offsite sets. Every offsite set is locked for 35 days (B2 object
  # lock) and the server's key has no deleteFiles; a key holder prunes offsite sets off the server
  # with prune-remote.sh once the lock has ended. A delete here would fail on locked objects and
  # turn every good run into a failed one.
  log INFO backup.remote_retention_off id="$id" \
    reason="offsite retention is not done by the server (D-85); a key holder prunes offsite sets with prune-remote.sh"
else
  log WARN backup.remote_unset id="$id" reason="BACKUP_REMOTE is not set; this set exists only on the staging volume"
fi

seconds=$(($(date +%s) - started))
log INFO backup.completed id="$id" seconds="$seconds" bytes="$bytes"
heartbeat_write COMPLETED "$(jq -nc --arg id "$id" --argjson bytes "$bytes" --argjson seconds "$seconds" --argjson remote "$([ -n "$remote" ] && echo true || echo false)" '{backupId:$id,bytes:$bytes,seconds:$seconds,uploaded:$remote}')"
printf '%s\n' "$id" >"$staging/.last-success"
