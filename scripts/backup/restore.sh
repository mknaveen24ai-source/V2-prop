#!/usr/bin/env bash
# D-01 restore + verification into a DISPOSABLE, EMPTY database. Never restores over a live one.
#
#   restore.sh --backup-dir DIR --identity FILE --target-url URL [--kyc-dir DIR] [--allowed-signers FILE]
#   restore.sh --backup-dir DIR --verify-only [--allowed-signers FILE]
#
#   --backup-dir       one SIGNED backup set in a directory named after its id (<...>/<id>)
#   --identity         the age PRIVATE identity file (kept offline; never stored on the server)
#   --target-url       libpq URL of the empty target database
#   --kyc-dir          scratch directory for the extracted KYC files (default: a temp dir, removed)
#   --allowed-signers  trusted PUBLIC signing keys (default: allowed_signers next to this script)
#   --verify-only      run step 0 only (signature, file set, hashes, set id); no decrypt, no database
#   RESTORE_SOURCE_URL (or DATABASE_URL / BACKUP_DATABASE_URL) names the production source; the
#   target must not be that database.
#
# Steps: 0. before any decrypt or database access, verify the off-server signature of SHA256SUMS
# (D-02), the exact file set, the SHA-256 of every artifact and that SET_ID equals the directory ->
# decrypt the manifest, whose id must equal SET_ID -> refuse a non-empty or source-equal target ->
# pg_restore (streamed through age, single transaction) -> recompute row counts of every table and
# the md5 checksums of the money tables on the restored database -> compare with the manifest ->
# extract the KYC archive and verify every file's SHA-256. Any failure exits non-zero:
# 5 = set not authentic or not complete (unsigned, no trusted signer, bad signature, malformed list,
# extra or missing file, set id mismatch), 3 = artifact hash, identity or database mismatch,
# 4 = KYC mismatch, 2 = unsafe target, 64 = usage.
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"

backup_dir="" identity="" target_url="" kyc_dir="" allowed_signers="$here/allowed_signers" verify_only=false
while [ $# -gt 0 ]; do
  case $1 in
    --backup-dir) require_value "$#" "$1" restore.usage; backup_dir=$2; shift 2 ;;
    --identity) require_value "$#" "$1" restore.usage; identity=$2; shift 2 ;;
    --target-url) require_value "$#" "$1" restore.usage; target_url=$2; shift 2 ;;
    --kyc-dir) require_value "$#" "$1" restore.usage; kyc_dir=$2; shift 2 ;;
    --allowed-signers) require_value "$#" "$1" restore.usage; allowed_signers=$2; shift 2 ;;
    --verify-only) verify_only=true; shift ;;
    -h | --help) sed -n '2,24p' "$0"; exit 0 ;;
    *) EXIT_CODE=64 die restore.usage reason="unknown argument $1" ;;
  esac
done
[ -d "$backup_dir" ] || EXIT_CODE=64 die restore.usage reason="--backup-dir is not a directory"
[ -n "$allowed_signers" ] || EXIT_CODE=64 die restore.usage reason="--allowed-signers needs a file"
if [ "$verify_only" = false ]; then
  [ -r "$identity" ] || EXIT_CODE=64 die restore.usage reason="--identity is not a readable file"
  [ -n "$target_url" ] || EXIT_CODE=64 die restore.usage reason="--target-url is required"
fi

# --- 0. Authenticity and completeness of the set (D-02), before any decrypt or database access --
require_set_list "$backup_dir" restore
verify_set_signature "$backup_dir" "$allowed_signers" restore
check_backup_set "$backup_dir" restore
release_set_list # the private copy of the list; the cleanup trap below replaces its EXIT trap
log INFO restore.set_verified id="$BACKUP_SET_ID" signer="$SET_SIGNER"
[ "$verify_only" = false ] || exit 0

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

# --- 1. The manifest (the artifacts' hashes were verified in step 0) ----------------------------
phase artifacts_verified
manifest=$(age -d -i "$identity" "$backup_dir/manifest.json.age") || EXIT_CODE=3 die restore.decrypt_failed reason="manifest could not be decrypted with this identity"
jq -e '.format == 1 and .tables and .checksums and .kyc' <<<"$manifest" >/dev/null || EXIT_CODE=3 die restore.manifest_invalid
backup_id=$(jq -r .id <<<"$manifest")
[ "$backup_id" = "$BACKUP_SET_ID" ] ||
  EXIT_CODE=5 die restore.set_id_mismatch reason="the manifest id differs from SET_ID" set_id="$BACKUP_SET_ID"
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
