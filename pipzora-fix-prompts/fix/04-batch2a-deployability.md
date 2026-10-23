ultrathink

# Phase 04 — Batch 2a: Make It Deployable (images, compose, proxy, CI)

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 03 is marked complete in `FIX_PROGRESS.md`. `DECISIONS.md` #16 (deployment target) is answered. If it isn't, build for Docker Compose on a single Linux VPS, which works anywhere, and note that in `FIX_PROGRESS.md`.
**Skills to use if installed:** `docker-patterns`, `deployment-patterns`, `engineering:deploy-checklist`, `postgres-patterns`.

| ID | Done when |
|---|---|
| DV-01 | **Images:** multi-stage, non-root Dockerfiles for `api`, `engine`, `worker`, built with pnpm `deploy` / turbo prune so each image holds only its own production deps. `.dockerignore`. Base images pinned by **digest**. HEALTHCHECK in each. SPAs (`web`, `admin`, `support`, `marketing`) are built in a builder stage and served as static files by the Caddy image. |
| DV-01 | **`docker-compose.prod.yml`:** resource limits, `restart: unless-stopped`, two networks (`public`: Caddy only; `internal`: api/engine/worker/PG/Redis), no dev volumes or bind mounts, secrets from env/secret files, and a one-shot `migrate` service holding a PG advisory lock. api, engine and worker `depends_on: migrate: condition: service_completed_successfully`. |
| DV-01 | **Clean-copy proof:** work isn't committed, so copy the working tree without ignored files to a temp dir (`git ls-files -co --exclude-standard -z \| rsync -a --files-from=- --from0 . <tmp>`) → copy `.env.example` → fill only REQUIRED values with generated test secrets → `docker compose -f docker-compose.prod.yml up -d` → all services healthy in < 3 min → `curl` health endpoints through Caddy over local TLS → `docker compose down -v`. Output pasted into `FIX_PROGRESS.md`. |
| DV-05 | `hadolint` is clean on all Dockerfiles. `trivy image` on every built image has no unfixed CRITICAL/HIGH; each remaining one is listed with a reason. trivy runs in CI on image build. |
| DV-04 + S-08 | Caddy adds:<br>- `encode zstd gzip`<br>- `request_body max_size` (per route: small for JSON, bigger for KYC upload)<br>- read/write/idle timeouts<br>- WebSocket timeouts<br>- trusted-proxy / real client IP config, matching API `trust proxy`<br>- an optional `remote_ip` allowlist for admin and support hosts via env (`ADMIN_ALLOWED_CIDRS`; empty = open, with a startup warning)<br>- **deny `/api/v1/internal/*` and Engine `/internal/*` on every public host**: the Phase 02 path-trick tests now get 403/404 through Caddy (partial S-05/S-06; note it in FIX_PROGRESS) |
| DB-03 | `docs/08-infrastructure/migrations.md`: forward-fix policy, expand/contract steps with an example, and how the `migrate` service runs on deploy. The migration runner refuses to run without the lock, with a test. |
| DV-06 | CI changes:<br>- all GitHub Actions pinned by SHA<br>- new jobs: gitleaks (history + PR diff), semgrep (OWASP / Node / TS / React / secrets), Docker build of all images, hadolint, trivy image<br>- existing gates unchanged<br>- Dependabot/Renovate config (npm + docker + github-actions) |
| L-06 | `.env.example` lists every variable from the API/Engine/Worker config schemas, marked `# REQUIRED` / `# OPTIONAL (default: …)`, with a one-line meaning. A test compares the config schema keys to `.env.example` keys and fails on drift. **No real or usable secrets in it.** Placeholders must fail S-01/S-02 validation. |

## Done when
- [ ] Clean-copy prod compose proof passes (local only).
- [ ] New CI workflow files pass `actionlint`, and every job's commands pass when run locally.
- [ ] Image scans are clean or justified.

End-of-phase protocol. Next: `05-batch2b-operations.md`.
