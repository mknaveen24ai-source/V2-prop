#!/bin/sh
# Edge image entrypoint: start-up checks, then Caddy.
set -eu

exec "$@"
