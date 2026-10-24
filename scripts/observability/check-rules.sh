#!/usr/bin/env bash
# O-01: validates ops/alerts.yml (`promtool check rules`) and runs its unit tests
# (`promtool test rules`: every alert has a firing and a non-firing case), with the digest-pinned
# prom/prometheus image. No system packages needed beyond Docker.
#   scripts/observability/check-rules.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
# Keep equal to the image digest in docker-compose.prod.yml (the monitoring profile).
PROMETHEUS_IMAGE="prom/prometheus:v3.15.0@sha256:efd719c99d83b060d9daefdcf00360461adf279f45ef5391f8d111892118753e"
promtool() {
  docker run --rm --entrypoint /bin/promtool -v "$PWD/ops:/ops:ro" -w /ops "$PROMETHEUS_IMAGE" "$@"
}
promtool check rules /ops/alerts.yml
# The scrape config names its rule file by its path inside the Prometheus container.
staging=$(mktemp -d)
trap 'rm -rf "$staging"' EXIT
cp ops/prometheus/prometheus.yml ops/alerts.yml "$staging/"
chmod -R a+rX "$staging"
docker run --rm --entrypoint /bin/promtool -v "$staging:/etc/prometheus:ro" "$PROMETHEUS_IMAGE" \
  check config --lint=all /etc/prometheus/prometheus.yml
promtool test rules /ops/alerts.test.yml
