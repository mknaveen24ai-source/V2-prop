#!/usr/bin/env bash
# D-02 off-server signer: checks one downloaded backup set, then writes its detached signature.
# Run it on a key holder's machine, NEVER on the server: the signing key never goes there.
#
#   sign-set.sh --backup-dir DIR --key FILE [--log FILE]
#
#   --backup-dir  one set, downloaded into a directory named after its id (<...>/<id>)
#   --key         the signing key: a private key file, or the PUBLIC key file (.pub) of a key
#                 held in an SSH agent (for example a password manager acting as SSH agent)
#   --log         the signing log (default ${XDG_STATE_HOME:-$HOME/.local/state}/prop-venturas/
#                 backup-signing.log); one line per signature:
#                 <id> <sha256 of SHA256SUMS> <signed at, UTC> <key fingerprint>
#
# Refuses, before signing: another signing run on the same log (sign.busy), a set that is already
# signed, a set directory that is a symlink or cannot be listed, a malformed SHA256SUMS, files that
# differ from the list, SET_ID not equal to the directory name (exit 5), a hash mismatch (exit 3),
# an id more than one hour ahead of this machine's UTC clock, and an id that is not newer than the
# newest id in the signing log, which stops a replayed or back-dated set (exit 5). 64 = usage. Then
# it signs SHA256SUMS (namespace prop-venturas-backup), checks the new signature, writes it without
# overwriting anything and appends the log line; if the log line cannot be written, the signature
# is removed again. Upload SHA256SUMS.sig next to the set afterwards. Needs bash 4.4 or newer,
# coreutils, jq and OpenSSH ssh-keygen 8.9 or newer; flock is used when installed.
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"

backup_dir="" key="" signing_log="${XDG_STATE_HOME:-${HOME:-}/.local/state}/prop-venturas/backup-signing.log"
while [ $# -gt 0 ]; do
  case $1 in
    --backup-dir) require_value "$#" "$1" sign.usage; backup_dir=$2; shift 2 ;;
    --key) require_value "$#" "$1" sign.usage; key=$2; shift 2 ;;
    --log) require_value "$#" "$1" sign.usage; signing_log=$2; shift 2 ;;
    -h | --help) sed -n '2,22p' "$0"; exit 0 ;;
    *) EXIT_CODE=64 die sign.usage reason="unknown argument $1" ;;
  esac
done
[ -d "$backup_dir" ] || EXIT_CODE=64 die sign.usage reason="--backup-dir is not a directory"
[ -f "$key" ] && [ -r "$key" ] || EXIT_CODE=64 die sign.usage reason="--key is not a readable file"
[ -n "$signing_log" ] || EXIT_CODE=64 die sign.usage reason="--log needs a file"
command -v ssh-keygen >/dev/null || EXIT_CODE=64 die sign.usage reason="ssh-keygen is not installed"

# --- 0. One signing run at a time; all or nothing ----------------------------------------------
# The lock covers the whole check-sign-record sequence. flock on <log>.lock where flock exists
# (Linux); otherwise (stock macOS) an atomic mkdir of <log>.lock.d, removed on exit. A run that
# fails after writing the signature removes it again, so the log and the signatures never disagree.
sig_path="$backup_dir/SHA256SUMS.sig" sig_created=false logged=false lock_dir=""
sign_cleanup() {
  if [ "$sig_created" = true ] && [ "$logged" = false ]; then rm -f -- "$sig_path"; fi
  if [ -n "$lock_dir" ]; then rmdir -- "$lock_dir" 2>/dev/null || true; fi
  release_set_list
}
trap sign_cleanup EXIT
mkdir -p "$(dirname "$signing_log")"
if command -v flock >/dev/null 2>&1; then
  exec {lock_fd}>>"$signing_log.lock"
  flock -n "$lock_fd" || EXIT_CODE=5 die sign.busy reason="another signing run holds $signing_log.lock"
else
  mkdir -- "$signing_log.lock.d" 2>/dev/null ||
    EXIT_CODE=5 die sign.busy reason="$signing_log.lock.d exists: another signing run is active, or a crashed run left it (remove it only when no run is active)"
  lock_dir="$signing_log.lock.d"
fi

# --- 1. The set must be complete, exact and unsigned ------------------------------------------
[ ! -e "$sig_path" ] && [ ! -L "$sig_path" ] ||
  EXIT_CODE=5 die sign.already_signed reason="SHA256SUMS.sig already exists; a set is signed once"
require_set_list "$backup_dir" sign # the private copy in SET_LIST_DIR is what gets signed
list_hash=$(sha256sum "$SET_LIST_DIR/SHA256SUMS" | cut -d' ' -f1)
check_backup_set "$backup_dir" sign

# --- 2. Not ahead of this clock, and newer than everything signed before -----------------------
# An id far in the future would block every real set (sign.not_newer) once signed. One hour of
# clock skew is allowed.
id_epoch=$(awk -v id="$BACKUP_SET_ID" 'BEGIN {
  y = substr(id, 1, 4) + 0; m = substr(id, 5, 2) + 0; d = substr(id, 7, 2) + 0
  y -= (m <= 2); era = int((y >= 0 ? y : y - 399) / 400); yoe = y - era * 400
  doy = int((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1
  days = era * 146097 + yoe * 365 + int(yoe / 4) - int(yoe / 100) + doy - 719468
  printf "%.0f\n", days * 86400 + substr(id, 10, 2) * 3600 + substr(id, 12, 2) * 60 + substr(id, 14, 2)
}')
[ "$id_epoch" -le $(($(date -u +%s) + 3600)) ] ||
  EXIT_CODE=5 die sign.id_in_future reason="set $BACKUP_SET_ID is more than one hour ahead of this machine's UTC clock" now="$(date -u +%Y%m%dT%H%M%SZ)"
newest=""
if [ -e "$signing_log" ]; then
  while IFS= read -r line; do
    [[ $line =~ ^([0-9]{8}T[0-9]{6}Z)\ [0-9a-f]{64}\ [0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z\ [^[:space:]]+$ ]] ||
      EXIT_CODE=5 die sign.log_invalid reason="the signing log has a line that is not '<id> <sha256> <time> <fingerprint>'"
    if [[ ${BASH_REMATCH[1]} > $newest ]]; then newest=${BASH_REMATCH[1]}; fi
  done <"$signing_log"
fi
[ -z "$newest" ] || [[ $BACKUP_SET_ID > $newest ]] ||
  EXIT_CODE=5 die sign.not_newer reason="set $BACKUP_SET_ID is not newer than the newest signed set" newest="$newest"

# --- 3. Sign the checked copy, check the signature, write it without clobbering, then log -------
new_sig="$SET_LIST_DIR/SHA256SUMS.sig.new"
ssh-keygen -Y sign -q -f "$key" -n "$SIGNATURE_NAMESPACE" <"$SET_LIST_DIR/SHA256SUMS" >"$new_sig" 2>"$SET_LIST_DIR/err" ||
  EXIT_CODE=1 die sign.failed reason="ssh-keygen could not sign; is the key loaded in the SSH agent?"
[ "$(sha256sum "$backup_dir/SHA256SUMS" | cut -d' ' -f1)" = "$list_hash" ] ||
  EXIT_CODE=5 die sign.set_changed reason="SHA256SUMS changed while it was being signed"
checked=$(ssh-keygen -Y check-novalidate -n "$SIGNATURE_NAMESPACE" -s "$new_sig" <"$SET_LIST_DIR/SHA256SUMS" 2>/dev/null) ||
  EXIT_CODE=1 die sign.failed reason="the new signature does not verify"
fingerprint=${checked##* }
[[ $fingerprint =~ ^[A-Z0-9]+:[^[:space:]]+$ ]] || EXIT_CODE=1 die sign.failed reason="no key fingerprint in the check"
if ! (set -o noclobber && : >"$sig_path") 2>/dev/null; then
  if [ -e "$sig_path" ] || [ -L "$sig_path" ]; then
    EXIT_CODE=5 die sign.already_signed reason="SHA256SUMS.sig appeared while this run was signing; it was left untouched"
  fi
  EXIT_CODE=1 die sign.failed reason="SHA256SUMS.sig could not be created in the set directory"
fi
sig_created=true
{ cat -- "$new_sig" >"$sig_path" && cmp -s -- "$new_sig" "$sig_path"; } 2>/dev/null ||
  EXIT_CODE=1 die sign.failed reason="SHA256SUMS.sig could not be written; nothing was signed or logged"
(umask 077 && printf '%s %s %s %s\n' "$BACKUP_SET_ID" "$list_hash" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$fingerprint" >>"$signing_log") 2>/dev/null ||
  EXIT_CODE=1 die sign.failed reason="the signing log could not be written; the new signature was removed, so the set can be signed again"
logged=true
if ! { ssh-keygen -Y find-principals -f "$here/allowed_signers" -s "$new_sig" >/dev/null 2>&1; }; then
  log WARN sign.key_not_committed fingerprint="$fingerprint" \
    reason="this key is not in scripts/backup/allowed_signers yet; restores refuse its signatures until it is added"
fi
log INFO sign.completed id="$BACKUP_SET_ID" fingerprint="$fingerprint" \
  next="upload SHA256SUMS.sig into the remote directory of this set"
