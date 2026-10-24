#!/usr/bin/env bash
# Prints the backup ids to delete under the D-27 GFS policy. Reads ids on stdin.
#   ls <staging> | retention.sh [daily=7] [weekly=4] [monthly=12]
set -Eeuo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=lib/common.sh
source "$here/lib/common.sh"
retention_delete_list "${1:-7}" "${2:-4}" "${3:-12}"
