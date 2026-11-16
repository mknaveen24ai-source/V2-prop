# syntax=docker/dockerfile:1
# DV-01: Prop Venturas production images. One build context, one target per deployable unit:
#   api · engine · worker   Node services, each holding only its own production dependencies
#   migrate                 one-shot schema migration job (PostgreSQL advisory lock)
#   edge                    Caddy with the four static apps (web, admin, support, marketing)
# docker-compose.prod.yml builds every target. Base images are pinned by tag and digest in each
# FROM (DV-05), where Dependabot finds them and proposes bumps; keep the two node FROMs equal.


# ---------------------------------------------------------------------------------------------
# Build stages
# ---------------------------------------------------------------------------------------------
FROM node:26.12.1-alpine3.24@sha256:40cd011b55415bc894e45b02fdd5a5dfde056921b7d23a64c74f80497af48797 AS workspace
ENV CI=true \
    TURBO_TELEMETRY_DISABLED=1 \
    DO_NOT_TRACK=1
RUN npm install --global --no-fund --no-audit pnpm@11.24.0
WORKDIR /repo
# Dependencies first: this layer is reused until the lockfile changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch --frozen-lockfile --store-dir /pnpm/store
COPY . .
RUN pnpm install --frozen-lockfile --offline --store-dir /pnpm/store

FROM workspace AS backend-build
RUN pnpm exec turbo run build \
      --filter=@propfirm/api --filter=@propfirm/engine --filter=@propfirm/worker \
      --filter=@propfirm/database
# `pnpm deploy` copies each service with only its production dependency closure.
RUN pnpm --filter @propfirm/api deploy --legacy --prod --store-dir /pnpm/store /out/api \
    && pnpm --filter @propfirm/engine deploy --legacy --prod --store-dir /pnpm/store /out/engine \
    && pnpm --filter @propfirm/worker deploy --legacy --prod --store-dir /pnpm/store /out/worker \
    && pnpm --filter @propfirm/database deploy --legacy --prod --store-dir /pnpm/store /out/migrate \
    && find /out -path '*/dist/*' \( -name '*.test.*' -o -name '*.integration.test.*' \) -delete

FROM workspace AS web-build
# The apps are served same-origin behind Caddy: /api and /realtime on the page's own host.
# Absolute URLs here would be blocked by the strict CSP (connect-src 'self' wss://{host}).
ENV NEXT_PUBLIC_API_URL="" \
    NEXT_PUBLIC_REALTIME_URL=""
# O-01: browser error tracking is compiled in only when a DSN is passed (compose build args from
# .env); empty means the SPAs never initialise Sentry and the CSP stays untouched.
ARG NEXT_PUBLIC_SENTRY_DSN=""
ARG NEXT_PUBLIC_SENTRY_ENVIRONMENT=""
ARG NEXT_PUBLIC_SENTRY_RELEASE=""
ENV NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN \
    NEXT_PUBLIC_SENTRY_ENVIRONMENT=$NEXT_PUBLIC_SENTRY_ENVIRONMENT \
    NEXT_PUBLIC_SENTRY_RELEASE=$NEXT_PUBLIC_SENTRY_RELEASE
RUN pnpm exec turbo run build \
      --filter=@propfirm/web --filter=@propfirm/admin --filter=@propfirm/support \
      --filter=@propfirm/marketing \
    && node deploy/caddy/marketing-csp.mjs apps/marketing/dist/_headers > /out-marketing-csp.caddy \
    && rm apps/marketing/dist/_headers

# ---------------------------------------------------------------------------------------------
# Node runtime base: no package managers, non-root, production mode
# ---------------------------------------------------------------------------------------------
FROM node:26.12.1-alpine3.24@sha256:40cd011b55415bc894e45b02fdd5a5dfde056921b7d23a64c74f80497af48797 AS node-runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production
WORKDIR /app
COPY deploy/docker/http-healthcheck.mjs /usr/local/lib/prop-venturas/http-healthcheck.mjs

FROM node-runtime AS api
COPY --from=backend-build /out/api /app
# KYC_PRIVATE_STORAGE_ROOT: a named volume mounted here inherits this owner and mode.
# DSAR_EXPORT_STORAGE_ROOT (L-02) is handled the same way.
RUN mkdir -p /var/lib/prop-venturas/kyc /var/lib/prop-venturas/exports \
    && chown node:node /var/lib/prop-venturas/kyc /var/lib/prop-venturas/exports \
    && chmod 0700 /var/lib/prop-venturas/kyc /var/lib/prop-venturas/exports
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "/usr/local/lib/prop-venturas/http-healthcheck.mjs", "/api/v1/health/ready", "API_PORT", "4000"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS engine
COPY --from=backend-build /out/engine /app
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "/usr/local/lib/prop-venturas/http-healthcheck.mjs", "/ready", "ENGINE_PORT", "4100"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS worker
COPY --from=backend-build /out/worker /app
USER node
# R-05: the Worker's internal listener (never published) answers 200 only while the database is
# reachable and the WORKER_PROCESS heartbeat is fresh.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD ["node", "/usr/local/lib/prop-venturas/http-healthcheck.mjs", "/health", "WORKER_HEALTH_PORT", "4200"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS migrate
COPY --from=backend-build /out/migrate /app
USER node
# One-shot job: success is its exit status (compose: service_completed_successfully).
HEALTHCHECK NONE
CMD ["node", "dist/migrations/cli.js"]

# ---------------------------------------------------------------------------------------------
# Backup (D-01): encrypted PostgreSQL + KYC backups and the restore/verification tool
# ---------------------------------------------------------------------------------------------
# Alpine, not the postgres image (its gosu helper carries HIGH/CRITICAL CVEs, DV-06). pg_dump 17
# matches the managed PostgreSQL 17 (D-16). `age` encrypts to public keys only: the private
# identity never exists on the server. `ssh-keygen` verifies the off-server signature of each set
# before a restore (D-02); no signing key exists in the image. uid 1000 equals the API's `node`
# user, which owns the KYC volume (mode 0700) that this service mounts read-only.
FROM alpine:3.24@sha256:be2656061b536c1883c4034790e21d0a09c5aaaf51968b89368a3c0371ea2c9a AS backup
RUN apk add --no-cache \
      bash=5.3.9-r1 \
      coreutils=9.11-r0 \
      findutils=4.10.0-r1 \
      jq=1.8.2-r0 \
      tar=1.35-r5 \
      postgresql17-client=17.11-r0 \
      age=1.3.2-r1 \
      openssh-keygen=10.3_p1-r2 \
      rclone=1.75.2-r0 \
    && addgroup -g 1000 backup \
    && adduser -D -H -u 1000 -G backup -s /sbin/nologin backup \
    && mkdir -p /backups /opt/prop-venturas/backup \
    && chown backup:backup /backups
COPY --chmod=0755 scripts/backup/ /opt/prop-venturas/backup/
USER backup
WORKDIR /backups
ENV BACKUP_STAGING_DIR=/backups
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 \
  CMD ["/opt/prop-venturas/backup/healthcheck.sh"]
CMD ["/opt/prop-venturas/backup/service.sh"]

# ---------------------------------------------------------------------------------------------
# Edge: Caddy + static apps
# ---------------------------------------------------------------------------------------------
# DV-05: the released Caddy 2.11.7 binary is built with Go 1.26.8 and golang.org/x/net 0.59.0
# (HIGH: HTTP/2 SETTINGS and Range-header DoS, TLS ECH DoS, x509 intermediates). Rebuild the same
# Caddy version with the patched toolchain until a Caddy release ships them; drop this stage then.
# x/net 0.62.0: CVE-2026-78661 (x/net/html DoS, HIGH, fixed in 0.62.0).
# Go 1.27.2 lacks the crypto/x509 intermediate fix (CVE-2026-111943, fixed in 1.26.10 and 1.27.3);
# stay on 1.26.10 until 1.27.3 clears the seven-day cooldown (Dependabot proposes it after 2026-11-03).
FROM golang:1.26.10-alpine3.24@sha256:27f2d3b83cfc5803c8078f8e730af0f7c431bf067afaec8f60a36fb763187cba AS caddy-build
ENV CGO_ENABLED=0 \
    GOFLAGS=-trimpath
RUN go install github.com/caddyserver/xcaddy/cmd/xcaddy@v0.4.5 \
    && xcaddy build v2.11.7 --replace golang.org/x/net=golang.org/x/net@v0.62.0 \
      --replace github.com/go-jose/go-jose/v4=github.com/go-jose/go-jose/v4@v4.1.6 --output /out/caddy

FROM caddy:2.11.7-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f AS edge
# Non-root. The rebuilt binary carries no file capability (no-new-privileges would ignore it);
# compose lets the container bind 80/443 with net.ipv4.ip_unprivileged_port_start=0.
COPY --from=caddy-build /out/caddy /usr/bin/caddy
# The base (alpine 3.23.7) ships brotli-libs 1.2.0-r0 (CVE-2026-111497, HIGH, via libcurl) and
# curl/libcurl 8.22.0-r0 (CVE-2026-92392, HIGH, HTTP/2 upload use-after-free); drop each pin once
# the pinned caddy digest carries brotli-libs 1.2.1-r0 and curl 8.23.0-r0 or newer.
RUN apk add --no-cache brotli-libs=1.2.1-r0 curl=8.23.0-r0 libcurl=8.23.0-r0 \
    && addgroup -S -g 10001 caddy \
    && adduser -S -D -H -u 10001 -G caddy -s /sbin/nologin caddy
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY deploy/caddy/entrypoint.sh /usr/local/bin/prop-venturas-edge-entrypoint
COPY --from=web-build /out-marketing-csp.caddy /etc/caddy/marketing-csp.caddy
COPY --from=web-build /repo/apps/web/dist /srv/web
COPY --from=web-build /repo/apps/admin/dist /srv/admin
COPY --from=web-build /repo/apps/support/dist /srv/support
COPY --from=web-build /repo/apps/marketing/dist /srv/marketing
# Fail the build on a Caddyfile that does not adapt and provision. Validation may create a local
# CA under /data; it is removed so no key material is baked into the image (or its volumes).
RUN TRADER_HOST=trader.build.localhost ADMIN_HOST=admin.build.localhost \
    SUPPORT_HOST=support.build.localhost MARKETING_HOST=build.localhost \
    caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile \
    && rm -rf /data/caddy /config/caddy \
    && chown caddy:caddy /data /config
USER caddy
EXPOSE 80 443 443/udp
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "--spider", "http://127.0.0.1:2020/healthz"]
ENTRYPOINT ["/usr/local/bin/prop-venturas-edge-entrypoint"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
