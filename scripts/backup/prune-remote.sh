#!/usr/bin/env bash
# D-85 offsite pruning. Run it on a key holder's machine (the laptop), NEVER on the server: the
# server never deletes offsite sets, and its key cannot (no deleteFiles).
#
#   prune-remote.sh [--remote NAME:BUCKET/PATH] [--allowed-signers FILE] [--min-sets N] [--delete]
#
#   --remote    rclone remote that holds the sets, one directory per set id (default BACKUP_REMOTE).
#               NAME must be configured on this machine with rclone's native b2 backend (type b2,
#               D-87): its purge removes every file version of a set. Any other type is refused.
#   --allowed-signers  trusted PUBLIC signing keys (default: allowed_signers next to this script)
#   --min-sets  refuse when the remote lists fewer sets than this (default and lowest value 7): a
#               short listing means a wrong path, a wrong key or lost sets, not sets to prune
#   --delete    really delete; without it the run is a dry run that only prints what it would delete
#   BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY  the D-27 rule, read as backup.sh reads it (7 / 4 / 12);
#               a value below 7 / 4 / 12 is refused, a larger one keeps more sets
#   BACKUP_LOCK_DAYS  the B2 object-lock period of every set (default 35, D-85); below 35 is
#               refused. A set is deleted only when its id is at least BACKUP_LOCK_DAYS + 1 days old:
#               the lock starts at upload time, after the id time, so one day of margin.
#
# Only VERIFIED sets take part (review of BACKUP-LOCK-RETENTION): the server key can write, so a
# stolen server key or a partial upload can leave folders under any well-formed id. For every
# listed set the script downloads SET_ID, SHA256SUMS and SHA256SUMS.sig (nothing else), checks the
# signature with verify_set_signature (lib/common.sh, D-02) and checks that SET_ID equals the
# folder name and matches its line in the signed SHA256SUMS. An unverified set is never deleted and
# never counts as a kept set. One older than BACKUP_LOCK_DAYS stops the run (exit 5: a compromised
# key or a missed signing, a human must look); a younger one is listed as not yet signed and ignored.
#
# Plan: apply the 7/4/12 rule (retention_delete_list in lib/common.sh, the rule the staging volume
# uses) to the verified sets, keep every set younger than the lock plus one day and always keep the
# newest verified set. Ages come from the set id (UTC YYYYMMDDTHHMMSSZ) against this machine's UTC
# clock (`date -u +%s`); the newest verified set must be at most 3 days older than that clock. With
# --delete it lists the remote again, refuses when the listing changed, then deletes the planned
# sets oldest first and logs every id. The first delete that fails (for example an object that is
# still locked) stops the run: exit 1, the id is named, and no success line is written.
#
# Exit codes, every refusal before anything is deleted: 64 = usage (unknown argument, a flag
# without its value, no remote, an invalid setting, a rule looser than 7/4/12, a lock period below
# 35 days, --min-sets below 7, rclone not installed, a remote that is not of type b2); 5 = the
# remote looks wrong (rclone fails to list, empty listing, an entry that is not a set id, a set
# listed twice, an id more than one hour ahead of this clock, fewer sets than --min-sets, an
# unverified set older than the lock, no verified set, a newest verified set more than 3 days old,
# a listing that changed before the delete); 1 = the plan could not be built or a delete failed.
# No line contains a credential: rclone reads its keys from its own configuration.
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"

# Seconds since 1970-01-01 UTC of a set id YYYYMMDDTHHMMSSZ (the arithmetic of sign-set.sh).
id_epoch() { # id
  awk -v id="$1" 'BEGIN {
    y = substr(id, 1, 4) + 0; m = substr(id, 5, 2) + 0; d = substr(id, 7, 2) + 0
    y -= (m <= 2); era = int((y >= 0 ? y : y - 399) / 400); yoe = y - era * 400
    doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
    days = era * 146097 + yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy - 719468
    printf "%.0f\n", days * 86400 + substr(id, 10, 2) * 3600 + substr(id, 12, 2) * 60 + substr(id, 14, 2)
  }'
}

# The two guards over the ids that the 7/4/12 rule selected (stdin). Prints one verdict per id:
# "delete <id>", "locked <id>" (younger than the lock period plus margin) or "newest <id>" (never
# deleted). An id whose age cannot be computed fails the whole plan.
prune_guard() { # newest-id now-epoch lock-seconds
  local newest=$1 now=$2 lock=$3 candidate epoch
  while IFS= read -r candidate; do
    [ -n "$candidate" ] || continue
    epoch=$(id_epoch "$candidate") && [[ $epoch =~ ^[0-9]+$ ]] || return 1
    if [ "$candidate" = "$newest" ]; then
      printf 'newest %s\n' "$candidate"
    elif [ $((now - epoch)) -lt "$lock" ]; then
      printf 'locked %s\n' "$candidate"
    else
      printf 'delete %s\n' "$candidate"
    fi
  done
}

# A retention count from the environment: a whole number, never below the founder's rule.
require_count() { # value floor name
  [[ $1 =~ ^[1-9][0-9]{0,3}$ ]] && [ "$1" -ge "$2" ] ||
    EXIT_CODE=64 die prune.usage reason="$3 must be a whole number of at least $2 (the 7 daily / 4 weekly / 12 monthly rule, D-27 and D-85; a larger value keeps more sets)"
}

# The remote must be configured with rclone's native b2 backend (D-87): there purge deletes every
# file version, and B2 refuses a version that is still locked. Another type (s3, crypt, ...) could
# only hide files, which the bucket keeps because it has no lifecycle rule.
require_b2_remote() {
  local name=${remote%%:*} configured type
  configured=$(rclone listremotes --long 2>/dev/null) ||
    EXIT_CODE=64 die prune.usage reason="rclone could not list its configured remotes; the remote must be of type b2"
  type=$(awk -v name="$name:" '$1 == name { print $2; exit }' <<<"$configured")
  [ "$type" = b2 ] ||
    EXIT_CODE=64 die prune.usage remote="$name" type="${type:-not configured}" \
      reason="the remote must be configured on this machine with rclone's native b2 backend (type b2, D-87)"
}

# Fills LISTED with the remote's set ids, sorted oldest first. A listing that looks wrong is
# refused (exit 5) before anything is deleted.
LISTED=()
read_listing() {
  local raw entry count=0
  local -A seen=()
  LISTED=()
  raw=$(rclone lsf --dirs-only "$remote") ||
    EXIT_CODE=5 die prune.listing_refused reason="rclone could not list the remote"
  [ -n "$raw" ] || EXIT_CODE=5 die prune.listing_refused reason="the remote lists no sets"
  while IFS= read -r entry; do
    count=$((count + 1))
    entry=${entry%/}
    valid_backup_id "$entry" ||
      EXIT_CODE=5 die prune.listing_refused reason="listing entry $count is not a backup set id" entry="$entry"
    [ -z "${seen[$entry]:-}" ] || EXIT_CODE=5 die prune.listing_refused reason="set $entry is listed twice"
    seen[$entry]=1
    [ "$(id_epoch "$entry")" -le $((now + 3600)) ] ||
      EXIT_CODE=5 die prune.listing_refused reason="set $entry is more than one hour ahead of this machine's UTC clock"
    LISTED+=("$entry")
  done <<<"$raw"
  mapfile -t LISTED < <(printf '%s\n' "${LISTED[@]}" | sort)
  [ "${#LISTED[@]}" -ge "$min_sets" ] ||
    EXIT_CODE=5 die prune.listing_refused reason="the remote lists ${#LISTED[@]} sets, fewer than the minimum of $min_sets"
}

# One downloaded set (SET_ID, SHA256SUMS, SHA256SUMS.sig in DIR) against its folder name. Run it in
# a subshell: every refusal exits non-zero with one log line on stderr.
verify_remote_set() { # dir id allowed-signers
  local dir=$1 id=$2 allowed=$3 set_id listed
  verify_set_signature "$dir" "$allowed" prune
  [ -f "$dir/SET_ID" ] && [ ! -L "$dir/SET_ID" ] ||
    EXIT_CODE=5 die prune.set_unverified reason="SET_ID is missing"
  IFS= read -r set_id <"$dir/SET_ID" || true
  [ "$(wc -c <"$dir/SET_ID")" -eq 17 ] && [ "$set_id" = "$id" ] ||
    EXIT_CODE=5 die prune.set_unverified reason="SET_ID differs from the set's folder name"
  listed=$(grep -E '  SET_ID$' "$SET_LIST_DIR/SHA256SUMS" || true)
  [[ $listed =~ ^[0-9a-f]{64}\ \ SET_ID$ ]] ||
    EXIT_CODE=5 die prune.set_unverified reason="the signed SHA256SUMS has no single SET_ID line"
  [ "$(sha256sum <"$dir/SET_ID" | cut -d ' ' -f 1)" = "${listed%%  *}" ] ||
    EXIT_CODE=5 die prune.set_unverified reason="SET_ID does not match its line in the signed SHA256SUMS"
}

# Splits LISTED into VERIFIED (oldest first) and the unverified sets; logs every unverified set.
VERIFIED=() UNVERIFIED_OLD=() not_yet_signed=0
classify_sets() { # allowed-signers unverified-age-seconds
  local allowed=$1 old_age=$2 set_id dir reason epoch status
  for set_id in "${LISTED[@]}"; do
    dir="$work/sets/$set_id"
    mkdir -p "$dir"
    reason=""
    if ! rclone copy --quiet "$remote/$set_id" "$dir" \
      --include /SET_ID --include /SHA256SUMS --include /SHA256SUMS.sig >/dev/null 2>&1; then
      reason="SET_ID, SHA256SUMS or SHA256SUMS.sig could not be downloaded"
    elif ! (
      TMPDIR="$work/tmp"
      verify_remote_set "$dir" "$set_id" "$allowed"
    ) >/dev/null 2>"$work/verify.err"; then
      reason=$(tail -n 1 "$work/verify.err" | jq -r '.reason // .event // empty' 2>/dev/null || true)
      reason=${reason:-the set could not be verified}
    fi
    if [ -z "$reason" ]; then
      VERIFIED+=("$set_id")
      continue
    fi
    epoch=$(id_epoch "$set_id")
    if [ $((now - epoch)) -ge "$old_age" ]; then
      status=old
      UNVERIFIED_OLD+=("$set_id")
    else
      status=not_yet_signed
      not_yet_signed=$((not_yet_signed + 1))
    fi
    log WARN prune.unverified id="$set_id" status="$status" reason="$reason"
  done
}

main() {
  remote=${BACKUP_REMOTE:-} min_sets=7
  local delete=false daily weekly monthly lock_days lock_seconds candidate_seconds newest first
  local allowed="$here/allowed_signers" plan_out="" newest_epoch
  local verdict candidate selected=0 locked=0 kept_newest=0 deleted=0 set_id
  local -a plan=()
  while [ $# -gt 0 ]; do
    case $1 in
      --remote) require_value "$#" "$1" prune.usage; remote=$2; shift 2 ;;
      --allowed-signers) require_value "$#" "$1" prune.usage; allowed=$2; shift 2 ;;
      --min-sets) require_value "$#" "$1" prune.usage; min_sets=$2; shift 2 ;;
      --delete) delete=true; shift ;;
      -h | --help) sed -n '2,43p' "$0"; exit 0 ;;
      *) EXIT_CODE=64 die prune.usage reason="unknown argument $1" ;;
    esac
  done
  daily=${BACKUP_RETENTION_DAILY:-7}
  weekly=${BACKUP_RETENTION_WEEKLY:-4}
  monthly=${BACKUP_RETENTION_MONTHLY:-12}
  lock_days=${BACKUP_LOCK_DAYS:-35}
  require_count "$daily" 7 BACKUP_RETENTION_DAILY
  require_count "$weekly" 4 BACKUP_RETENTION_WEEKLY
  require_count "$monthly" 12 BACKUP_RETENTION_MONTHLY
  if ! [[ $lock_days =~ ^[1-9][0-9]{1,4}$ ]] || [ "$lock_days" -lt 35 ]; then
    EXIT_CODE=64 die prune.usage reason="BACKUP_LOCK_DAYS must be a whole number of days, at least 35 (the object-lock period, D-85)"
  fi
  [[ $min_sets =~ ^[1-9][0-9]{0,4}$ ]] && [ "$min_sets" -ge 7 ] ||
    EXIT_CODE=64 die prune.usage reason="--min-sets must be a whole number of at least 7"
  [ -n "$allowed" ] || EXIT_CODE=64 die prune.usage reason="--allowed-signers needs a file"
  while [[ $remote == */ ]]; do remote=${remote%/}; done
  [ -n "$remote" ] || EXIT_CODE=64 die prune.usage reason="no remote: pass --remote or set BACKUP_REMOTE"
  [[ $remote =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]*:[^[:space:]]+$ ]] ||
    EXIT_CODE=64 die prune.usage reason="the remote must look like name:bucket/path"
  command -v rclone >/dev/null 2>&1 || EXIT_CODE=64 die prune.usage reason="rclone is not installed"
  require_b2_remote
  now=$(date -u +%s)
  [[ $now =~ ^[0-9]+$ ]] || EXIT_CODE=1 die prune.clock_failed reason="date -u +%s did not print a time"
  lock_seconds=$((lock_days * 86400))
  candidate_seconds=$(((lock_days + 1) * 86400))

  # --- 1. Verify every listed set; only verified sets take part in the rule --------------------
  read_listing
  first="${LISTED[*]}"
  work=$(mktemp -d "${TMPDIR:-/tmp}/prop-venturas-prune.XXXXXX") ||
    EXIT_CODE=1 die prune.temp_failed reason="could not create a private temporary directory"
  trap 'rm -rf -- "$work"' EXIT
  mkdir -p "$work/sets" "$work/tmp"
  classify_sets "$allowed" "$lock_seconds"

  # --- 2. Plan: the 7/4/12 rule over verified sets, minus every set younger than the lock plus
  # one day, minus the newest verified set. Built in a command substitution so that a failure
  # anywhere in the pipeline (pipefail) stops the run instead of producing a partial plan.
  if [ "${#VERIFIED[@]}" -gt 0 ]; then
    newest=${VERIFIED[-1]}
    plan_out=$(printf '%s\n' "${VERIFIED[@]}" | retention_delete_list "$daily" "$weekly" "$monthly" |
      prune_guard "$newest" "$now" "$candidate_seconds") ||
      EXIT_CODE=1 die prune.plan_failed reason="the deletion plan could not be built; nothing was deleted"
  fi
  while read -r verdict candidate; do
    [ -n "$verdict" ] || continue
    selected=$((selected + 1))
    case $verdict in
      delete) plan+=("$candidate") ;;
      locked) locked=$((locked + 1)); log INFO prune.kept id="$candidate" reason=locked ;;
      newest) kept_newest=$((kept_newest + 1)); log INFO prune.kept id="$candidate" reason=newest ;;
    esac
  done <<<"$plan_out"
  if [ "${#plan[@]}" -gt 0 ]; then mapfile -t plan < <(printf '%s\n' "${plan[@]}" | sort); fi

  # --- 3. Refusals that need the whole picture (the plan is printed first) ----------------------
  if [ "$delete" = false ] || [ "${#UNVERIFIED_OLD[@]}" -gt 0 ]; then
    for set_id in "${plan[@]}"; do log INFO prune.would_delete id="$set_id"; done
  fi
  [ "${#UNVERIFIED_OLD[@]}" -eq 0 ] ||
    EXIT_CODE=5 die prune.unverified_sets count="${#UNVERIFIED_OLD[@]}" ids="${UNVERIFIED_OLD[*]}" \
      reason="these sets are older than the ${lock_days}-day lock and are not verified (a compromised server key, or a set that was never signed): a human must look; nothing was deleted"
  [ "${#VERIFIED[@]}" -gt 0 ] ||
    EXIT_CODE=5 die prune.no_verified_set reason="no listed set is signed by a trusted key (check --allowed-signers); nothing was deleted"
  newest_epoch=$(id_epoch "$newest")
  [ $((now - newest_epoch)) -le $((3 * 86400)) ] ||
    EXIT_CODE=5 die prune.newest_too_old newest="$newest" \
      reason="the newest verified set is more than 3 days older than this machine's UTC clock: backups or signing have stopped, or this clock is ahead; nothing was deleted"

  if [ "$delete" = false ]; then
    log INFO prune.completed mode=dry_run listed="${#LISTED[@]}" verified="${#VERIFIED[@]}" \
      not_yet_signed="$not_yet_signed" selected_by_rule="$selected" kept_locked="$locked" \
      kept_newest="$kept_newest" would_delete="${#plan[@]}" deleted=0 \
      next="nothing was deleted; run again with --delete to delete the sets listed above"
    return 0
  fi

  # --- 4. Delete: the listing must not have changed since the plan ------------------------------
  read_listing
  [ "${LISTED[*]}" = "$first" ] ||
    EXIT_CODE=5 die prune.listing_changed reason="the remote listing changed between the plan and the delete; nothing was deleted, run again"
  # What "delete" means on the versioned, locked B2 bucket. `rclone purge <remote>/<id>` removes the
  # whole set directory. On rclone's native b2 backend (required above) purge deletes every file
  # VERSION, older versions from an overwrite included, so the set is really gone; B2 refuses to
  # delete a version that is still locked (access_denied), and that failure stops this run with the
  # id named. `rclone delete` without --b2-hard-delete, or a B2 "hide", destroys nothing by itself
  # and succeeds even on locked files, so it would report a prune that did not happen. The bucket
  # has no lifecycle rule (D-87), so a hidden file stays recoverable until a key holder purges it.
  for set_id in "${plan[@]}"; do
    rclone purge --quiet "$remote/$set_id" ||
      EXIT_CODE=1 die prune.delete_failed id="$set_id" deleted_before="$deleted" \
        reason="rclone could not delete set $set_id (still locked?); the run stopped here, later sets were not touched"
    deleted=$((deleted + 1))
    log INFO prune.deleted id="$set_id"
  done
  log INFO prune.completed mode=delete listed="${#LISTED[@]}" verified="${#VERIFIED[@]}" \
    not_yet_signed="$not_yet_signed" selected_by_rule="$selected" kept_locked="$locked" \
    kept_newest="$kept_newest" would_delete=0 deleted="$deleted"
}

# Sourcing the file (the tests check prune_guard directly) defines the functions only.
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
