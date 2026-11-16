#!/usr/bin/env bash
# Shared helpers for backup.sh, restore.sh, sign-set.sh, service.sh and prune-remote.sh (D-01,
# D-02, D-85). Source it; never run it.
# Everything here is plain bash + awk + coreutils so the same code runs in the Alpine backup image
# and on an operator's machine. No function prints a secret: database URLs are never logged.

# One JSON object per line on stdout (service logs are collected by Docker). Usage:
#   log INFO backup.started id=2026... ; values are strings; keys are [a-z_.]+.
log() {
  local level=$1 event=$2 args=() pair
  shift 2
  for pair in "$@"; do args+=(--arg "${pair%%=*}" "${pair#*=}"); done
  jq -nc --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg level "$level" --arg event "$event" \
    "${args[@]}" '{ts:$ts,level:$level,service:"backup",event:$event} + $ARGS.named'
}

die() {
  log ERROR "$1" "${@:2}" >&2
  exit "${EXIT_CODE:-1}"
}

# Flag parsers: a flag that takes a value must be followed by one. Without this check, `shift 2`
# on the last argument ends the script with exit 1 instead of the usage code 64.
#   --backup-dir) require_value "$#" "$1" restore.usage; backup_dir=$2; shift 2 ;;
require_value() { # argc flag event
  [ "$1" -ge 2 ] || EXIT_CODE=64 die "$3" reason="$2 needs a value"
}

# Backup identifiers are UTC timestamps: YYYYMMDDTHHMMSSZ. They sort lexically and parse exactly.
valid_backup_id() { [[ $1 =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; }

# age recipients are PUBLIC keys (age1...). The server never holds the private identity.
# Accepts space, comma or newline separated lists. Prints one recipient per line.
parse_recipients() {
  local raw=${1:-} item found=0
  raw=${raw//,/ }
  for item in $raw; do
    [[ $item =~ ^age1[02-9ac-hj-np-z]{58}$ ]] || return 1
    printf '%s\n' "$item"
    found=1
  done
  [ "$found" = 1 ]
}

# D-27 GFS retention. Reads backup ids (one per line) on stdin and prints the ids to DELETE.
#   keep = the latest set of each of the newest N UTC days
#        ∪ the latest set of each of the newest N ISO-style weeks (Monday start)
#        ∪ the latest set of each of the newest N calendar months
# A set that serves several roles counts once. Defaults 7/4/12 (Standard). Ids that are not valid
# backup ids are ignored (never selected for deletion).
retention_delete_list() {
  local daily=${1:-7} weekly=${2:-4} monthly=${3:-12}
  grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort -r | awk -v D="$daily" -v W="$weekly" -v M="$monthly" '
    function days_from_civil(y, m, d,   era, yoe, doy, doe) {
      y -= (m <= 2); era = int((y >= 0 ? y : y - 399) / 400); yoe = y - era * 400
      doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
      doe = yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy
      return era * 146097 + doe - 719468
    }
    {
      id = $0; y = substr(id, 1, 4) + 0; m = substr(id, 5, 2) + 0; d = substr(id, 7, 2) + 0
      day = days_from_civil(y, m, d)
      dkey = substr(id, 1, 8)
      wkey = int((day + 3) / 7)            # 1970-01-01 was a Thursday; +3 makes Monday the week start
      mkey = substr(id, 1, 6)
      ids[NR] = id
      if (!(dkey in seenD) && nd < D) { seenD[dkey] = 1; nd++; keep[id] = 1 }
      if (!(wkey in seenW) && nw < W) { seenW[wkey] = 1; nw++; keep[id] = 1 }
      if (!(mkey in seenM) && nm < M) { seenM[mkey] = 1; nm++; keep[id] = 1 }
    }
    END { for (i = 1; i <= NR; i++) if (!(ids[i] in keep)) print ids[i] }'
}

# --- D-02: set identity, exact contents and the off-server signature ---------------------------
# A set is <id>/{db.dump.age, [kyc.tar.age], manifest.json.age, SET_ID, SHA256SUMS[, SHA256SUMS.sig]}.
# SHA256SUMS lists every artifact and SET_ID; SHA256SUMS.sig is a detached `ssh-keygen -Y sign`
# signature of SHA256SUMS made off the server (sign-set.sh). Trust comes from an allowed_signers
# file of PUBLIC keys. The server never holds a signing key, so the sets it writes are unsigned
# until the off-server signer runs.
SIGNATURE_NAMESPACE=prop-venturas-backup

# Writes SET_ID (the id on one line) and SHA256SUMS (every encrypted artifact plus SET_ID) into DIR.
seal_backup_set() { # dir id
  local dir=$1 id=$2
  valid_backup_id "$id" || return 1
  printf '%s\n' "$id" >"$dir/SET_ID"
  (cd "$dir" && sha256sum ./*.age ./SET_ID | sed 's# \./# #') >"$dir/SHA256SUMS"
}

# The set directory without trailing slashes. It must be a real directory, not a symlink: find does
# not descend into a symlinked start, and the link's own name would stand in for the set id. Exit 5.
set_dir() { # dir event-prefix -> prints the directory
  local dir=$1
  while [[ $dir == */ && $dir != / ]]; do dir=${dir%/}; done
  [ ! -L "$dir" ] ||
    EXIT_CODE=5 die "$2.set_files_mismatch" reason="the backup set directory is a symlink; pass the real directory"
  printf '%s\n' "$dir"
}

# SHA256SUMS is read ONCE, into a private copy in SET_LIST_DIR (a mktemp -d directory); the
# signature check, the parser and the hash check all use that copy, never the set's file again.
# require_set_list creates it; release_set_list removes it. If no EXIT trap is set yet, an EXIT
# trap removes it on every exit path until release_set_list; a caller that already has an EXIT
# trap must call release_set_list from it. Call release_set_list before setting a later EXIT trap.
SET_LIST_DIR="" SET_LIST_OWNS_TRAP=0
release_set_list() {
  [ -z "$SET_LIST_DIR" ] || rm -rf -- "$SET_LIST_DIR"
  SET_LIST_DIR=""
  if [ "$SET_LIST_OWNS_TRAP" = 1 ]; then
    trap - EXIT
    SET_LIST_OWNS_TRAP=0
  fi
}

# SHA256SUMS must exist as a regular file in a set directory that is not a symlink. Exit 5 (an
# incomplete set is refused, not misused). Copies it (at most 4097 bytes; check_backup_set refuses
# more than 4096) into SET_LIST_DIR.
require_set_list() { # dir event-prefix
  local dir copy
  dir=$(set_dir "$1" "$2") || exit
  [ -f "$dir/SHA256SUMS" ] && [ ! -L "$dir/SHA256SUMS" ] ||
    EXIT_CODE=5 die "$2.set_files_mismatch" reason="SHA256SUMS is missing from the backup set"
  [ -z "$SET_LIST_DIR" ] || release_set_list
  copy=$(mktemp -d "${TMPDIR:-/tmp}/prop-venturas-set.XXXXXX") ||
    EXIT_CODE=1 die "$2.temp_failed" reason="could not create a private temporary directory"
  SET_LIST_DIR=$(cd "$copy" && pwd)
  if [ -z "$(trap -p EXIT)" ]; then
    trap release_set_list EXIT
    SET_LIST_OWNS_TRAP=1
  fi
  head -c 4097 -- "$dir/SHA256SUMS" >"$SET_LIST_DIR/SHA256SUMS" ||
    EXIT_CODE=5 die "$2.set_files_mismatch" reason="SHA256SUMS could not be read"
}

# Verifies SHA256SUMS.sig over SHA256SUMS with a key listed in ALLOWED (namespace above), both
# read from the private copies in SET_LIST_DIR. Sets SET_SIGNER to the matching principal. Every
# refusal exits 5.
verify_set_signature() { # dir allowed-signers event-prefix
  local dir=$1 allowed=$2 p=$3 principal sig copy
  dir=$(set_dir "$dir" "$p") || exit
  sig="$dir/SHA256SUMS.sig"
  [ -e "$sig" ] || [ -L "$sig" ] ||
    EXIT_CODE=5 die "$p.set_unsigned" reason="SHA256SUMS.sig is missing: the set has not been signed off the server (scripts/backup/sign-set.sh)"
  [ -f "$sig" ] && [ ! -L "$sig" ] || EXIT_CODE=5 die "$p.set_files_mismatch" reason="SHA256SUMS.sig is not a regular file"
  [ -f "$allowed" ] && [ -r "$allowed" ] && grep -qvE '^[[:space:]]*(#|$)' "$allowed" ||
    EXIT_CODE=5 die "$p.no_trusted_signers" reason="the allowed signers file lists no trusted public key"
  command -v ssh-keygen >/dev/null || EXIT_CODE=5 die "$p.signature_invalid" reason="ssh-keygen is not installed"
  [ -n "$SET_LIST_DIR" ] || require_set_list "$dir" "$p"
  copy="$SET_LIST_DIR/SHA256SUMS.sig"
  head -c 65536 -- "$sig" >"$copy" || EXIT_CODE=5 die "$p.set_files_mismatch" reason="SHA256SUMS.sig could not be read"
  SET_SIGNER=""
  while IFS= read -r principal; do
    [ -n "$principal" ] || continue
    if ssh-keygen -Y verify -f "$allowed" -I "$principal" -n "$SIGNATURE_NAMESPACE" -s "$copy" \
      <"$SET_LIST_DIR/SHA256SUMS" >/dev/null 2>&1; then
      SET_SIGNER=$principal
      break
    fi
  done < <({ ssh-keygen -Y find-principals -f "$allowed" -s "$copy" 2>/dev/null || true; } | tr ',' '\n')
  [ -n "$SET_SIGNER" ] ||
    EXIT_CODE=5 die "$p.signature_invalid" reason="SHA256SUMS.sig is not a valid signature of SHA256SUMS by a trusted key"
}

# Checks the set itself: strict SHA256SUMS (exit 5), exactly the listed files plus SHA256SUMS and
# SHA256SUMS.sig, all regular files (exit 5), every hash (exit 3, the D-01 meaning), then SET_ID
# (read only after its hash matched) equals the directory name (exit 5). Sets BACKUP_SET_ID.
# SHA256SUMS is the private copy in SET_LIST_DIR (see require_set_list); the set directory must
# not be a symlink and must be listable (exit 5).
check_backup_set() { # dir event-prefix
  local dir=$1 p=$2 line name entry count=0 set_id sums
  local -A listed=()
  local -a entries=()
  dir=$(set_dir "$dir" "$p") || exit
  [ -n "$SET_LIST_DIR" ] || require_set_list "$dir" "$p"
  sums="$SET_LIST_DIR/SHA256SUMS"
  [ "$(wc -c <"$sums")" -le 4096 ] || EXIT_CODE=5 die "$p.set_malformed" reason="SHA256SUMS is too large"
  [ "$(LC_ALL=C tr -d '0-9a-zA-Z._ \n' <"$sums" | wc -c)" -eq 0 ] ||
    EXIT_CODE=5 die "$p.set_malformed" reason="SHA256SUMS contains characters outside a checksum list"
  [ ! -s "$sums" ] || [ -z "$(tail -c 1 "$sums")" ] ||
    EXIT_CODE=5 die "$p.set_malformed" reason="SHA256SUMS does not end with a newline"
  while IFS= read -r line; do
    count=$((count + 1))
    [[ $line =~ ^[0-9a-f]{64}\ \ (db\.dump\.age|kyc\.tar\.age|manifest\.json\.age|SET_ID)$ ]] ||
      EXIT_CODE=5 die "$p.set_malformed" reason="SHA256SUMS line $count is not '<sha256>  <artifact>'"
    name=${BASH_REMATCH[1]}
    [ -z "${listed[$name]:-}" ] || EXIT_CODE=5 die "$p.set_malformed" reason="SHA256SUMS lists $name twice"
    listed[$name]=1
  done <"$sums"
  for name in db.dump.age manifest.json.age SET_ID; do
    [ -n "${listed[$name]:-}" ] || EXIT_CODE=5 die "$p.set_malformed" reason="SHA256SUMS does not list $name"
  done
  # The listing goes to a file first so that a failing find (an unreadable directory) refuses
  # instead of looking like an empty set.
  find "$dir/" -mindepth 1 -maxdepth 1 -print0 >"$SET_LIST_DIR/entries" 2>/dev/null ||
    EXIT_CODE=5 die "$p.set_files_mismatch" reason="the backup set directory could not be listed"
  mapfile -d '' -t entries <"$SET_LIST_DIR/entries"
  for entry in "${entries[@]}"; do
    name=${entry##*/}
    case $name in
      SHA256SUMS | SHA256SUMS.sig) ;;
      *) [ -n "${listed[$name]:-}" ] || EXIT_CODE=5 die "$p.set_files_mismatch" reason="unexpected entry in the backup set: $name" ;;
    esac
    [ -f "$entry" ] && [ ! -L "$entry" ] || EXIT_CODE=5 die "$p.set_files_mismatch" reason="$name is not a regular file"
  done
  for name in "${!listed[@]}"; do
    [ -e "$dir/$name" ] || EXIT_CODE=5 die "$p.set_files_mismatch" reason="$name is missing from the backup set"
  done
  (cd "$dir" && sha256sum --check --strict --quiet "$sums") || EXIT_CODE=3 die "$p.artifact_checksum_mismatch"
  IFS= read -r set_id <"$dir/SET_ID" || true
  [ "$(wc -c <"$dir/SET_ID")" -eq 17 ] && valid_backup_id "$set_id" ||
    EXIT_CODE=5 die "$p.set_id_mismatch" reason="SET_ID is not exactly one backup id line"
  [ "$set_id" = "$(basename "$(cd "$dir" && pwd)")" ] ||
    EXIT_CODE=5 die "$p.set_id_mismatch" reason="SET_ID $set_id differs from the directory name; download a set into a directory named after its id"
  BACKUP_SET_ID=$set_id
}

# libpq URL -> "host:port/dbname" (no credentials), for comparing two connection targets.
url_target() {
  local url=${1#*://} rest
  rest=${url#*@}
  [ "$rest" = "$url" ] && rest=$url
  rest=${rest%%\?*}
  local hostport=${rest%%/*} db=${rest#*/}
  [[ $hostport == *:* ]] || hostport="$hostport:5432"
  printf '%s/%s\n' "${hostport,,}" "$db"
}

# Tables whose content is checksummed on the source snapshot and again after a restore.
DEFAULT_CHECKSUM_TABLES="public.balance_mutations public.payout_requests public.payout_provider_transfers public.challenge_orders public.orders public.ledger_transactions public.ledger_entries public.trade_executions"

# SQL that prints ONE json document: row counts of every table in the application schemas and a
# deterministic md5 per checksum table: rows as text in primary-key order, hashed per chunk of
# CHECKSUM_CHUNK_ROWS rows, then the md5 of the ordered chunk hashes. One string_agg over a whole
# table would hit PostgreSQL's 1 GB string limit ("out of memory", a few million rows) and fail
# the backup. Pure SELECT, so it is safe inside the exporting snapshot transaction and on a
# restored database. $1 = psql command that runs a query and prints the single value (used only
# to read primary keys), $2 = tables.
CHECKSUM_CHUNK_ROWS=100000
verification_sql() {
  local run=$1 tables=${2:-$DEFAULT_CHECKSUM_TABLES} schemas=${3:-public,drizzle}
  local table order checksums=""
  for table in $tables; do
    [[ $table =~ ^[a-z_]+\.[a-z_]+$ ]] || die backup.invalid_checksum_table table="$table"
    order=$($run "SELECT coalesce(string_agg(quote_ident(a.attname), ',' ORDER BY k.ord), '')
      FROM pg_index i
      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      WHERE i.indrelid = to_regclass('$table') AND i.indisprimary")
    [ -n "$order" ] || order="t::text"
    checksums+="${checksums:+,}'$table', (SELECT md5(coalesce(string_agg(c.h, '' ORDER BY c.g), '')) FROM (
        SELECT (r.n - 1) / $CHECKSUM_CHUNK_ROWS AS g, md5(string_agg(r.v, E'\\n' ORDER BY r.n)) AS h
          FROM (SELECT t::text AS v, row_number() OVER (ORDER BY $order) AS n FROM $table t) r
         GROUP BY 1) c)"
  done
  printf '%s' "SELECT jsonb_build_object(
    'tables', (SELECT coalesce(jsonb_object_agg(s || '.' || r, c), '{}'::jsonb) FROM (
        SELECT n.nspname AS s, c.relname AS r,
               (xpath('/row/c/text()', query_to_xml(
                  format('SELECT count(*) AS c FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint AS c
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
           AND n.nspname = ANY (string_to_array('$schemas', ','))) counted),
    'checksums', jsonb_build_object($checksums))::text"
}
