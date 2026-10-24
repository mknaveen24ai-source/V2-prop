#!/usr/bin/env bash
# Supervised schedule for the compose `backup` service: one backup per day at BACKUP_TIME_UTC
# (default 02:30), a first backup at start when none has ever succeeded, retries after failures.
#
# Refusal rule: in APP_ENV=production an empty or invalid BACKUP_AGE_RECIPIENTS makes the service
# log the problem and stay UNHEALTHY (it never runs unencrypted backups and never exits quietly).
# In other environments it idles healthy with a loud warning, so a rehearsal stack boots without
# backup configuration.
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"

staging=${BACKUP_STAGING_DIR:-/backups}
time_utc=${BACKUP_TIME_UTC:-02:30}
retry=${BACKUP_RETRY_SECONDS:-900}
state="$staging/.service"
mkdir -p "$staging" "$state"
date +%s >"$state/started"
rm -f "$state/refused" "$state/disabled"

[[ $time_utc =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || { echo invalid >"$state/refused"; die backup.config_invalid reason="BACKUP_TIME_UTC must be HH:MM"; }

if ! parse_recipients "${BACKUP_AGE_RECIPIENTS:-}" >/dev/null; then
  if [ "${APP_ENV:-}" = production ]; then
    echo "no valid age recipients" >"$state/refused"
    log ERROR backup.refused reason="BACKUP_AGE_RECIPIENTS is empty or invalid in production; no backup will run" >&2
    exec sleep infinity
  fi
  echo "no recipients" >"$state/disabled"
  log WARN backup.disabled reason="BACKUP_AGE_RECIPIENTS is not set (APP_ENV=${APP_ENV:-unset}); backups are OFF"
  exec sleep infinity
fi

seconds_until() { # HH:MM -> seconds until its next occurrence (UTC)
  local now target hour=${1%%:*} minute=${1##*:}
  now=$(date -u +%s)
  target=$(date -u -d "$(date -u +%Y-%m-%d) $hour:$minute:00" +%s)
  [ "$target" -gt "$now" ] || target=$((target + 86400))
  echo $((target - now))
}

run_backup() {
  if "$here/backup.sh"; then
    date +%s >"$state/last-success"
    return 0
  fi
  return 1
}

if [ ! -f "$staging/.last-success" ] && [ "${BACKUP_RUN_ON_START:-true}" = true ]; then
  log INFO backup.first_run reason="no successful backup recorded on this volume"
  run_backup || log ERROR backup.first_run_failed
fi
while true; do
  wait_for=$(seconds_until "$time_utc")
  log INFO backup.scheduled next_in_seconds="$wait_for" at_utc="$time_utc"
  sleep "$wait_for"
  until run_backup; do
    log ERROR backup.retry_scheduled in_seconds="$retry"
    sleep "$retry"
  done
done
