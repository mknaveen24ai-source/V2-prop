#!/usr/bin/env bash
# Container HEALTHCHECK: healthy while the newest successful backup (or, before the first one, the
# service start) is younger than BACKUP_MAX_AGE_SECONDS (default 93600 = 26 h, the alert's
# threshold). A refused service is always unhealthy; a disabled one (non-production, no
# recipients) is healthy by design.
set -Eeuo pipefail
state="${BACKUP_STAGING_DIR:-/backups}/.service"
max=${BACKUP_MAX_AGE_SECONDS:-93600}
[ ! -f "$state/refused" ] || { echo "backup refused: $(cat "$state/refused")" >&2; exit 1; }
[ ! -f "$state/disabled" ] || exit 0
[ -f "$state/started" ] || { echo "backup service has not started" >&2; exit 1; }
newest=$(cat "$state/started")
if [ -f "$state/last-success" ]; then
  last=$(cat "$state/last-success")
  [ "$last" -gt "$newest" ] && newest=$last
fi
age=$(($(date +%s) - newest))
[ "$age" -lt "$max" ] || { echo "no successful backup for ${age}s (limit ${max}s)" >&2; exit 1; }
