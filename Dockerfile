# syntax=docker/dockerfile:1
# DV-01: PIPZORA production images. One build context, one target per deployable unit:
#   api · engine · worker   Node services, each holding only its own production dependencies
#   migrate                 one-shot schema migration job (PostgreSQL advisory lock)
#   edge                    Caddy with the four static apps (web, admin, support, marketing)
# docker-compose.prod.yml builds every target. Base images are pinned by tag and digest in each
# FROM (DV-05), where Dependabot finds them and proposes bumps; keep the two node FROMs equal.


# ---------------------------------------------------------------------------------------------
# Build stages
# ---------------------------------------------------------------------------------------------
FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS workspace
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
RUN pnpm exec turbo run build \
      --filter=@propfirm/web --filter=@propfirm/admin --filter=@propfirm/support \
      --filter=@propfirm/marketing \
    && node deploy/caddy/marketing-csp.mjs apps/marketing/dist/_headers > /out-marketing-csp.caddy \
    && rm apps/marketing/dist/_headers

# ---------------------------------------------------------------------------------------------
# Node runtime base: no package managers, non-root, production mode
# ---------------------------------------------------------------------------------------------
FROM node:22.23.4-alpine3.24@sha256:fe4f6d74e20370acb04ad889077d14d0f64a9c8ea6a42bc60cddf1e844699914 AS node-runtime
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production
WORKDIR /app
COPY deploy/docker/http-healthcheck.mjs /usr/local/lib/pipzora/http-healthcheck.mjs

FROM node-runtime AS api
COPY --from=backend-build /out/api /app
# KYC_PRIVATE_STORAGE_ROOT: a named volume mounted here inherits this owner and mode.
RUN mkdir -p /var/lib/pipzora/kyc \
    && chown node:node /var/lib/pipzora/kyc \
    && chmod 0700 /var/lib/pipzora/kyc
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "/usr/local/lib/pipzora/http-healthcheck.mjs", "/api/v1/health/ready", "API_PORT", "4000"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS engine
COPY --from=backend-build /out/engine /app
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=5s --start-period=90s --retries=3 \
  CMD ["node", "/usr/local/lib/pipzora/http-healthcheck.mjs", "/ready", "ENGINE_PORT", "4100"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS worker
COPY --from=backend-build /out/worker /app
USER node
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS migrate
COPY --from=backend-build /out/migrate /app
USER node
# One-shot job: success is its exit status (compose: service_completed_successfully).
HEALTHCHECK NONE
CMD ["node", "dist/migrations/cli.js"]

# ---------------------------------------------------------------------------------------------
# Edge: Caddy + static apps
# ---------------------------------------------------------------------------------------------
# DV-05: the released Caddy 2.11.7 binary is built with Go 1.26.8 and golang.org/x/net 0.59.0
# (HIGH: HTTP/2 SETTINGS and Range-header DoS, TLS ECH DoS, x509 intermediates). Rebuild the same
# Caddy version with the patched toolchain until a Caddy release ships them; drop this stage then.
FROM golang:1.26.10-alpine3.24@sha256:27f2d3b83cfc5803c8078f8e730af0f7c431bf067afaec8f60a36fb763187cba AS caddy-build
ENV CGO_ENABLED=0 \
    GOFLAGS=-trimpath
RUN go install github.com/caddyserver/xcaddy/cmd/xcaddy@v0.4.5 \
    && xcaddy build v2.11.7 --replace golang.org/x/net=golang.org/x/net@v0.60.0 --output /out/caddy

FROM caddy:2.11.7-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f AS edge
# Non-root. The rebuilt binary carries no file capability (no-new-privileges would ignore it);
# compose lets the container bind 80/443 with net.ipv4.ip_unprivileged_port_start=0.
COPY --from=caddy-build /out/caddy /usr/bin/caddy
RUN addgroup -S -g 10001 caddy \
    && adduser -S -D -H -u 10001 -G caddy -s /sbin/nologin caddy
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY deploy/caddy/entrypoint.sh /usr/local/bin/pipzora-edge-entrypoint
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
ENTRYPOINT ["/usr/local/bin/pipzora-edge-entrypoint"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
