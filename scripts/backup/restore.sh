#!/usr/bin/env bash
# D-01 restore + verification into a DISPOSABLE, EMPTY database. Never restores over a live one.
#
#   restore.sh --backup-dir DIR --identity FILE --target-url URL [--kyc-dir DIR]
#
#   --backup-dir   one backup set: <staging>/<id>, or a copy downloaded with rclone
#   --identity     the age PRIVATE identity file (kept offline; never stored on the server)
#   --target-url   libpq URL of the empty target database
#   --kyc-dir      scratch directory for the extracted KYC files (default: a temp dir, removed)
#   RESTORE_SOURCE_URL (or DATABASE_URL / BACKUP_DATABASE_URL) names the production source; the
#   target must not be that database.
#
# Steps: verify the SHA-256 of every encrypted artifact -> decrypt the manifest -> refuse a
# non-empty or source-equal target -> pg_restore (streamed through age, single transaction) ->
# recompute row counts of every table and the md5 checksums of the money tables on the restored
# database -> compare with the manifest -> extract the KYC archive and verify every file's SHA-256.
# Any mismatch exits non-zero (3 = database mismatch, 4 = KYC mismatch, 2 = unsafe target).
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"

backup_dir="" identity="" target_url="" kyc_dir=""
while [ $# -gt 0 ]; do
  case $1 in
    --backup-dir) backup_dir=${2:-}; shift 2 ;;
    --identity) identity=${2:-}; shift 2 ;;
    --target-url) target_url=${2:-}; shift 2 ;;
    --kyc-dir) kyc_dir=${2:-}; shift 2 ;;
    -h | --help) sed -n '2,19p' "$0"; exit 0 ;;
    *) EXIT_CODE=64 die restore.usage reason="unknown argument $1" ;;
  esac
done
[ -d "$backup_dir" ] || EXIT_CODE=64 die restore.usage reason="--backup-dir is not a directory"
[ -r "$identity" ] || EXIT_CODE=64 die restore.usage reason="--identity is not a readable file"
[ -n "$target_url" ] || EXIT_CODE=64 die restore.usage reason="--target-url is required"
for file in db.dump.age manifest.json.age SHA256SUMS; do
  [ -f "$backup_dir/$file" ] || EXIT_CODE=64 die restore.usage reason="$file is missing from the backup set"
done
source_url=${RESTORE_SOURCE_URL:-${BACKUP_DATABASE_URL:-${DATABASE_URL:-}}}
started=$(date +%s)
scratch=$(mktemp -d "${TMPDIR:-/tmp}/prop-venturas-restore.XXXXXX")
cleanup() { rm -rf "$scratch"; }
trap cleanup EXIT
phase_started=$started
phase() { # name -> logs the duration of the phase that just ended
  local now
  now=$(date +%s)
  log INFO "restore.phase" phase="$1" seconds="$((now - phase_started))"
  phase_started=$now
}
target_psql() { psql "$target_url" -X -q -A -t -P pager=off -v ON_ERROR_STOP=1 -c "$1"; }

# --- 1. Integrity of the encrypted artifacts, then the manifest ---------------------------------
(cd "$backup_dir" && sha256sum --check --strict --quiet SHA256SUMS) || EXIT_CODE=3 die restore.artifact_checksum_mismatch
phase artifacts_verified
manifest=$(age -d -i "$identity" "$backup_dir/manifest.json.age") || EXIT_CODE=3 die restore.decrypt_failed reason="manifest could not be decrypted with this identity"
jq -e '.format == 1 and .tables and .checksums and .kyc' <<<"$manifest" >/dev/null || EXIT_CODE=3 die restore.manifest_invalid
backup_id=$(jq -r .id <<<"$manifest")
log INFO restore.started id="$backup_id" backup_created="$(jq -r .createdAt <<<"$manifest")"

# --- 2. The target must be a different, empty database -----------------------------------------
manifest_target=$(jq -r .source.target <<<"$manifest")
target=$(url_target "$target_url")
if [ "$target" = "$manifest_target" ] || { [ -n "$source_url" ] && [ "$target" = "$(url_target "$source_url")" ]; }; then
  EXIT_CODE=2 die restore.refused reason="target is the source database"
fi
existing=$(target_psql "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
     AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')")
[ "$existing" = "0" ] || EXIT_CODE=2 die restore.refused reason="target database is not empty" relations="$existing"
phase target_checked

# --- 3. Restore (decrypt stream -> pg_restore, one transaction) --------------------------------
age -d -i "$identity" "$backup_dir/db.dump.age" |
  pg_restore --dbname="$target_url" --no-owner --no-privileges --exit-on-error --single-transaction
phase database_restored

# --- 4. Recompute on the restored database and compare -----------------------------------------
tables_arg=$(jq -r '.checksums | keys | join(" ")' <<<"$manifest")
schemas_arg=$(jq -r '[.tables | keys[] | split(".")[0]] | unique | join(",")' <<<"$manifest")
restored=$(
  {
    echo "SET TimeZone = 'UTC';"
    echo "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"
    echo "$(verification_sql target_psql "$tables_arg" "$schemas_arg");"
    echo "ROLLBACK;"
  } | psql "$target_url" -X -q -A -t -P pager=off -v ON_ERROR_STOP=1 | grep -E '^\{'
)
phase verification_computed
mismatch=0
printf '\n%-52s %14s %14s %s\n' TABLE EXPECTED RESTORED RESULT
while IFS=$'\t' read -r name expected; do
  actual=$(jq -r --arg n "$name" '.tables[$n] // "missing"' <<<"$restored")
  result=OK
  [ "$expected" = "$actual" ] || { result=MISMATCH; mismatch=$((mismatch + 1)); }
  printf '%-52s %14s %14s %s\n' "$name" "$expected" "$actual" "$result"
done < <(jq -r '.tables | to_entries[] | [.key, (.value | tostring)] | @tsv' <<<"$manifest")
extra=$(jq -r --argjson m "$manifest" '.tables | keys[] | select(. as $k | ($m.tables | has($k)) | not)' <<<"$restored")
[ -z "$extra" ] || { echo "tables only in the restored database: $extra"; mismatch=$((mismatch + 1)); }
printf '\n%-52s %34s %34s %s\n' CHECKSUM EXPECTED RESTORED RESULT
while IFS=$'\t' read -r name expected; do
  actual=$(jq -r --arg n "$name" '.checksums[$n] // "missing"' <<<"$restored")
  result=OK
  [ "$expected" = "$actual" ] || { result=MISMATCH; mismatch=$((mismatch + 1)); }
  printf '%-52s %34s %34s %s\n' "$name" "$expected" "$actual" "$result"
done < <(jq -r '.checksums | to_entries[] | [.key, .value] | @tsv' <<<"$manifest")
if [ "$mismatch" -ne 0 ]; then
  EXIT_CODE=3 die restore.database_mismatch mismatches="$mismatch"
fi
log INFO restore.database_verified tables="$(jq '.tables | length' <<<"$manifest")" checksums="$(jq '.checksums | length' <<<"$manifest")"

# --- 5. KYC files ---------------------------------------------------------------------------
expected_files=$(jq '.kyc.count' <<<"$manifest")
if [ "$(jq -r .kyc.present <<<"$manifest")" = true ]; then
  [ -f "$backup_dir/kyc.tar.age" ] || EXIT_CODE=4 die restore.kyc_archive_missing
  dest=${kyc_dir:-$scratch/kyc}
  mkdir -p "$dest"
  [ -z "$(ls -A "$dest")" ] || EXIT_CODE=2 die restore.refused reason="--kyc-dir is not empty"
  age -d -i "$identity" "$backup_dir/kyc.tar.age" | tar -x -C "$dest" --no-same-owner
  actual_files=$(cd "$dest" && find . -type f | wc -l)
  [ "$actual_files" = "$expected_files" ] || EXIT_CODE=4 die restore.kyc_mismatch reason="file count" expected="$expected_files" actual="$actual_files"
  bad=0
  while IFS=$'\t' read -r path sha; do
    [ "$(sha256sum "$dest/$path" 2>/dev/null | cut -d' ' -f1)" = "$sha" ] || { bad=$((bad + 1)); echo "KYC MISMATCH $path"; }
  done < <(jq -r '.kyc.files[] | [.path, .sha256] | @tsv' <<<"$manifest")
  [ "$bad" -eq 0 ] || EXIT_CODE=4 die restore.kyc_mismatch reason="file checksum" bad="$bad"
  log INFO restore.kyc_verified files="$expected_files"
else
  log WARN restore.kyc_absent reason="this backup set has no KYC archive"
fi
phase kyc_verified
log INFO restore.completed id="$backup_id" seconds="$(($(date +%s) - started))"
