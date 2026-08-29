#!/usr/bin/env bash
set -e

echo "Starting PropFirm V2 Local Infrastructure..."
docker compose up -d postgres redis

echo "Starting development turborepo..."
pnpm dev
