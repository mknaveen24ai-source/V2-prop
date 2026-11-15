// Disposable local stack for the security suite. Never touches docker-compose.yml containers.
//   node security-tests/stack.mjs up       # PG/Redis containers, fresh DB, API + Engine + Caddy
//   node security-tests/stack.mjs restart  # restart API/Engine/fake NOWPayments only; keeps the seeded DB
//   node security-tests/stack.mjs down
// Writes the run state (ports, generated secrets) to security-tests/.state/stack.json (git-ignored).
// SEC_PERF_PROBE_DIR=<dir> preloads perf/lib/event-loop-probe.mjs into each service.
// SEC_HARNESS_INGEST=true enables the Engine's local/test harness tick ingest.
// SEC_EDGE_IMAGE=<image> runs the built edge image (Dockerfile target `edge`: Caddy with the four
// static apps baked in) instead of stock Caddy with mounted apps; the repo Caddyfile still wins.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const stateDir = resolve(here, ".state");
const statePath = resolve(stateDir, "stack.json");

const PG = { name: "pf-sec-pg", port: Number(process.env.SEC_PG_PORT ?? 55442) };
const REDIS = { name: "pf-sec-redis", port: Number(process.env.SEC_REDIS_PORT ?? 56390) };
const CADDY = {
  name: "pf-sec-caddy",
  image:
    "caddy:2.11.7-alpine@sha256:eb4d35b7452d1ab6171fbdbe8d9275b2301dad6dad92115d91e19fb9b24d510f",
  trader: 18080,
  admin: 18081,
  support: 18082,
  marketing: 18083,
};
const PORTS = { api: 14000, apiNowpayments: 14010, engine: 14100, fakeNowpayments: 14200 };
// O-01: every service exposes an internal metrics (Worker: health) listener beside its public port.
const METRICS_PORTS = { api: 14001, apiNowpayments: 14011, engine: 14101, worker: 14201 };
const FAKE_NOWPAYMENTS_API_KEY = "fake-nowpayments-key-for-local-security-tests";
const FAKE_NOWPAYMENTS_AUTH_EMAIL = "listing@nowpayments.example.test";
const PROTECTED = new Set(["propfirm-v2-postgres", "propfirm-v2-redis"]);

const key = (bytes = 32) => randomBytes(bytes).toString("base64");
const marketingCspFile = () => {
  const out = resolve(stateDir, "marketing-csp.caddy");
  mkdirSync(stateDir, { recursive: true });
  const generated = spawnSync(
    process.execPath,
    [
      resolve(root, "deploy/caddy/marketing-csp.mjs"),
      resolve(root, "apps/marketing/dist/_headers"),
    ],
    { encoding: "utf8" },
  );
  if (generated.status !== 0)
    throw new Error(`marketing CSP generation failed: ${generated.stderr}`);
  writeFileSync(out, generated.stdout);
  return out;
};
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0 && !options.allowFailure)
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  return result;
};
const docker = (...args) => run("docker", args);
const psql = (sql) =>
  docker(
    "exec",
    PG.name,
    "psql",
    "-U",
    "pf_sec",
    "-d",
    "pf_sec_test",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql,
  );
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(check, label, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await check()) return;
    } catch {
      /* not ready yet */
    }
    if (Date.now() > until) throw new Error(`Timed out waiting for ${label}`);
    await sleep(500);
  }
}

function container(name, args) {
  if (PROTECTED.has(name)) throw new Error(`Refusing to manage protected container ${name}`);
  run("docker", ["rm", "-f", name], { allowFailure: true });
  docker("run", "-d", "--rm", "--name", name, ...args);
}

// The stack runs on the real clock by default. Rolling billing has no payment window (the legacy
// Sat-Sun window this used to jump to is retired), and settlement writes billing_periods.activated_at
// from prop_venturas_risk_now(), which the 0063/0064 guard checks against the real database clock
// (transaction_timestamp() .. clock_timestamp()). Any shift therefore makes every paid fulfilment
// fail with BILLING_PERIOD_ACTIVATION_CLOCK. SEC_CLOCK_AT (ISO instant) still starts the stack clock
// elsewhere for tools that need it, e.g. late Sunday so a running Engine carries the day
// authorities across midnight; with a shift, payment settlement cannot fulfil.
function clockOffset() {
  if (process.env.SEC_CLOCK_AT === undefined) return 0;
  const at = Date.parse(process.env.SEC_CLOCK_AT);
  if (!Number.isFinite(at)) throw new Error("SEC_CLOCK_AT must be an ISO instant");
  return at - Date.now();
}

function startService(name, script, env, offset) {
  const log = openSync(resolve(stateDir, `${name}.log`), "a");
  const probeDir = process.env.SEC_PERF_PROBE_DIR;
  const preloads = ["--import", resolve(here, "lib/clock-offset.mjs")];
  if (probeDir) preloads.push("--import", resolve(root, "perf/lib/event-loop-probe.mjs"));
  const child = spawn(process.execPath, [...preloads, script], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      SEC_CLOCK_OFFSET_MS: String(offset),
      ...(probeDir ? { PERF_PROBE_FILE: resolve(probeDir, `${name}.ndjson`) } : {}),
      ...env,
    },
    stdio: ["ignore", log, log],
    detached: true,
  });
  child.unref();
  return child.pid;
}

/** Starts API (mock + NOWPayments paths), Engine and fake NOWPayments from a saved or fresh state. */
function startServices(state) {
  const { secrets, origins } = state;
  const allowed = [origins.trader, origins.admin, origins.support].join(",");
  const common = {
    APP_ENV: "test",
    NODE_ENV: "production",
    LOG_LEVEL: "warn",
    DATABASE_URL: state.databaseUrl,
    REDIS_URL: state.redisUrl,
    INTERNAL_SERVICE_AUTH_SECRET: secrets.internal,
    BROKER_TIME_ZONE: "UTC",
  };
  const apiEnv = (port, payment) => ({
    ...common,
    REALTIME_TICKET_TTL_SECONDS: "5",
    API_PORT: String(port),
    API_METRICS_PORT: String(port === PORTS.api ? METRICS_PORTS.api : METRICS_PORTS.apiNowpayments),
    ENGINE_INTERNAL_URL: `http://127.0.0.1:${PORTS.engine}`,
    TRADER_JWT_SECRET: secrets.trader,
    ADMIN_JWT_SECRET: secrets.admin,
    SUPPORT_JWT_SECRET: secrets.support,
    ADMIN_TOTP_ENCRYPTION_KEY: secrets.totp,
    AUTH_EMAIL_ENCRYPTION_KEY_BASE64: secrets.authEmail,
    KYC_DATA_ENCRYPTION_KEY_BASE64: secrets.kyc,
    PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: secrets.payout,
    KYC_PRIVATE_STORAGE_ROOT: state.kycRoot,
    TRADER_APP_ORIGIN: origins.trader,
    ADMIN_APP_ORIGIN: origins.admin,
    SUPPORT_APP_ORIGIN: origins.support,
    CORS_ALLOWED_ORIGINS: allowed,
    // Every test (and the seed) reaches the API from 127.0.0.1, so only the per-IP budget is
    // widened; per-account limits keep their defaults and are pen-tested (S-07). The per-IP
    // window is covered by apps/api auth-persistence integration tests at its default.
    AUTH_RATE_LIMIT_IP_MAX_ATTEMPTS: process.env.SEC_AUTH_IP_MAX_ATTEMPTS ?? "1000000",
    COOKIE_SECURE: "false",
    TRUSTED_PROXY_HOPS: "1",
    ...payment,
  });
  const nowpayments = {
    PAYMENT_PROVIDER: "nowpayments",
    NOWPAYMENTS_API_BASE_URL: `http://127.0.0.1:${PORTS.fakeNowpayments}`,
    NOWPAYMENTS_API_KEY: FAKE_NOWPAYMENTS_API_KEY,
    NOWPAYMENTS_IPN_SECRET: secrets.nowpaymentsIpn,
    NOWPAYMENTS_AUTH_EMAIL: FAKE_NOWPAYMENTS_AUTH_EMAIL,
    NOWPAYMENTS_AUTH_PASSWORD: secrets.nowpaymentsAuth,
    NOWPAYMENTS_IPN_CALLBACK_URL: `http://127.0.0.1:${PORTS.apiNowpayments}/api/v1/webhooks/payments/nowpayments`,
    NOWPAYMENTS_SUCCESS_URL: `${origins.trader}/checkout/success`,
    NOWPAYMENTS_CANCEL_URL: `${origins.trader}/checkout/failure`,
    NOWPAYMENTS_CREATE_ENABLED: "true",
    NOWPAYMENTS_PAY_CURRENCIES: "btc:BTC:BITCOIN_MAINNET,usdttrc20:USDT:TRON_TRC20",
  };
  const offset = state.clockOffsetMs;
  return {
    fakeNowpayments: startService(
      "fake-nowpayments",
      resolve(here, "lib/fake-nowpayments.mjs"),
      {
        FAKE_NOWPAYMENTS_PORT: String(PORTS.fakeNowpayments),
        FAKE_NOWPAYMENTS_API_KEY: nowpayments.NOWPAYMENTS_API_KEY,
        FAKE_NOWPAYMENTS_AUTH_EMAIL: nowpayments.NOWPAYMENTS_AUTH_EMAIL,
        FAKE_NOWPAYMENTS_AUTH_PASSWORD: nowpayments.NOWPAYMENTS_AUTH_PASSWORD,
      },
      offset,
    ),
    engine: startService(
      "engine",
      "apps/engine/dist/main.js",
      {
        ...common,
        ENGINE_PORT: String(PORTS.engine),
        ENGINE_METRICS_PORT: String(METRICS_PORTS.engine),
        ENGINE_INSTANCE_ID: "security-tests",
        ENGINE_OWNERSHIP_MODE: "SINGLE",
        API_INTERNAL_URL: `http://127.0.0.1:${PORTS.api}/api/v1`,
        MARKET_DATA_PROVIDER: "mock",
        // The Engine derives its WS Origin allowlist from CORS_ALLOWED_ORIGINS.
        CORS_ALLOWED_ORIGINS: allowed,
        ...(process.env.SEC_HARNESS_INGEST === "true"
          ? { MARKET_DATA_HARNESS_INGEST: "true" }
          : {}),
      },
      offset,
    ),
    api: startService(
      "api",
      "apps/api/dist/main.js",
      apiEnv(PORTS.api, {
        PAYMENT_PROVIDER: "mock",
        MOCK_PAYMENT_CALLBACK_SECRET: secrets.mockCallback,
      }),
      offset,
    ),
    apiNowpayments: startService(
      "api-nowpayments",
      "apps/api/dist/main.js",
      apiEnv(PORTS.apiNowpayments, nowpayments),
      offset,
    ),
    // Opt-in so the security suite keeps the environment it was validated against.
    ...(process.env.SEC_WORKER === "true"
      ? {
          worker: startService(
            "worker",
            "apps/worker/dist/main.js",
            {
              ...common,
              WORKER_HEALTH_PORT: String(METRICS_PORTS.worker),
              API_INTERNAL_URL: `http://127.0.0.1:${PORTS.api}/api/v1`,
              AUTH_EMAIL_ENCRYPTION_KEY_BASE64: secrets.authEmail,
            },
            offset,
          ),
        }
      : {}),
  };
}

async function waitForServices(state) {
  await waitFor(async () => (await fetch(`${state.urls.api}/health/ready`)).ok, "API", 90_000);
  // /health/ready also opens the Redis client; a fresh API connects only lazily (see FIX_PROGRESS).
  await waitFor(
    async () => (await fetch(`${state.urls.apiNowpayments}/health/ready`)).ok,
    "API (NOWPayments)",
  );
  await waitFor(async () => (await fetch(`${state.urls.engine}/live`)).ok, "Engine");
}

function stopServices(state) {
  for (const pid of Object.values(state.pids ?? {}))
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      /* already gone */
    }
}

async function up() {
  mkdirSync(stateDir, { recursive: true });
  for (const dist of ["apps/api/dist/main.js", "apps/engine/dist/main.js"])
    if (!existsSync(resolve(root, dist))) throw new Error(`Missing ${dist}; run pnpm build first`);

  container(PG.name, [
    "-e",
    "POSTGRES_DB=pf_sec_test",
    "-e",
    "POSTGRES_USER=pf_sec",
    "-e",
    "POSTGRES_PASSWORD=pf_sec_only",
    "-p",
    `127.0.0.1:${PG.port}:5432`,
    "postgres:17-alpine",
    // Perf runs read the slowest statements (perf/README).
    "-c",
    "shared_preload_libraries=pg_stat_statements",
  ]);
  container(REDIS.name, ["-p", `127.0.0.1:${REDIS.port}:6379`, "redis:7-alpine"]);
  await waitFor(
    () =>
      run("docker", ["exec", PG.name, "pg_isready", "-U", "pf_sec", "-d", "pf_sec_test"], {
        allowFailure: true,
      }).status === 0,
    "postgres",
  );
  await sleep(1_000);

  const offset = clockOffset();
  const databaseUrl = `postgresql://pf_sec:pf_sec_only@127.0.0.1:${PG.port}/pf_sec_test`;
  const redisUrl = `redis://127.0.0.1:${REDIS.port}`;
  const secrets = {
    trader: key(),
    admin: key(),
    support: key(),
    totp: key(),
    internal: key(),
    authEmail: key(),
    kyc: key(),
    payout: key(),
    // S-03: the mock provider's callback secret is run-scoped, never the public constant.
    mockCallback: key(),
    // Run-scoped NOWPayments IPN secret and fake listing password (never the API key).
    nowpaymentsIpn: key(),
    nowpaymentsAuth: key(),
  };
  const origins = {
    trader: `http://trader.localhost:${CADDY.trader}`,
    admin: `http://admin.localhost:${CADDY.admin}`,
    support: `http://support.localhost:${CADDY.support}`,
    marketing: `http://marketing.localhost:${CADDY.marketing}`,
  };
  const kycRoot = resolve(stateDir, "kyc");
  rmSync(kycRoot, { recursive: true, force: true });
  mkdirSync(kycRoot, { recursive: true });

  run("pnpm", ["db:migrate"], {
    cwd: root,
    env: {
      ...process.env,
      APP_ENV: "test",
      DATABASE_URL: databaseUrl,
      REDIS_URL: redisUrl,
      INTERNAL_SERVICE_AUTH_SECRET: secrets.internal,
      ALLOW_DESTRUCTIVE_TEST_DATABASE: "true",
      MIGRATION_MODE: "apply",
      MIGRATION_DEPLOYMENT_CONTEXT: "test",
    },
  });
  // Keep the database risk clock consistent with a shifted process clock. Unshifted, the
  // production definition (clock_timestamp()) stays in place.
  if (offset !== 0)
    psql(
      `CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT now() + interval '${offset} milliseconds' $$`,
    );

  // The real deploy/Caddyfile; plain-http site addresses keep TLS out of a local run.
  // SEC_REAL_SPA=true serves the built apps (pnpm build) instead of the fixture page, for the
  // browser CSP check (browser-csp.mjs, S-04/FE-01). SEC_EDGE_IMAGE serves the apps in that image.
  const edgeImage = process.env.SEC_EDGE_IMAGE;
  const realSpa = process.env.SEC_REAL_SPA === "true" || edgeImage !== undefined;
  const spaMounts = edgeImage
    ? []
    : realSpa
      ? [
          ...["web", "admin", "support", "marketing"].flatMap((app) => [
            "-v",
            `${resolve(root, `apps/${app}/dist`)}:/srv/${app}:ro`,
          ]),
          // The Caddyfile imports the marketing CSP generated from the built pages, as the
          // Dockerfile edge stage does; without it stock Caddy refuses to start.
          "-v",
          `${marketingCspFile()}:/etc/caddy/marketing-csp.caddy:ro`,
        ]
      : [
          "-v",
          `${resolve(here, "fixtures/spa")}:/srv/spa:ro`,
          "-v",
          `${resolve(here, "fixtures/marketing-csp.caddy")}:/etc/caddy/marketing-csp.caddy:ro`,
        ];
  const dist = (app) => (edgeImage ? [] : ["-e", `${app.toUpperCase()}_DIST=/srv/spa`]);
  container(CADDY.name, [
    "--network",
    "host",
    "-v",
    `${resolve(root, "deploy/Caddyfile")}:/etc/caddy/Caddyfile:ro`,
    ...spaMounts,
    "-e",
    `TRADER_HOST=${origins.trader}`,
    "-e",
    `ADMIN_HOST=${origins.admin}`,
    "-e",
    `SUPPORT_HOST=${origins.support}`,
    "-e",
    `MARKETING_HOST=${origins.marketing}`,
    // S-08: the suite reaches the hosts from 127.0.0.1; tests use 127.0.0.2 as an outside client.
    "-e",
    "ADMIN_ALLOWED_CIDRS=127.0.0.1/32 ::1/128",
    "-e",
    `API_UPSTREAM=127.0.0.1:${PORTS.api}`,
    "-e",
    `ENGINE_UPSTREAM=127.0.0.1:${PORTS.engine}`,
    ...(realSpa && !edgeImage ? [] : ["trader", "admin", "support", "marketing"].flatMap(dist)),
    edgeImage ?? CADDY.image,
  ]);

  const state = {
    startedAt: new Date().toISOString(),
    clockOffsetMs: offset,
    databaseUrl,
    redisUrl,
    secrets,
    pids: {},
    urls: {
      api: `http://127.0.0.1:${PORTS.api}/api/v1`,
      apiNowpayments: `http://127.0.0.1:${PORTS.apiNowpayments}/api/v1`,
      engine: `http://127.0.0.1:${PORTS.engine}`,
      apiMetrics: `http://127.0.0.1:${METRICS_PORTS.api}`,
      engineMetrics: `http://127.0.0.1:${METRICS_PORTS.engine}`,
      fakeNowpayments: `http://127.0.0.1:${PORTS.fakeNowpayments}`,
      caddyTrader: `http://127.0.0.1:${CADDY.trader}`,
      caddyAdmin: `http://127.0.0.1:${CADDY.admin}`,
      caddySupport: `http://127.0.0.1:${CADDY.support}`,
      caddyMarketing: `http://127.0.0.1:${CADDY.marketing}`,
    },
    origins,
    kycRoot,
  };
  state.pids = startServices(state);
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await waitForServices(state);
  await waitFor(
    async () =>
      (
        await fetch(`${state.urls.caddyTrader}/api/v1/health/live`, {
          headers: { host: `trader.localhost:${CADDY.trader}` },
        })
      ).ok,
    "Caddy",
  );
  console.log(`Security stack up. State: ${statePath}`);
}

/** Restarts only the Node services with the saved secrets and the original clock offset, so the
 * risk clock keeps moving forward relative to day authorities already written to the database.
 * SEC_CLOCK_ADVANCE_HOURS moves the stack clock forward only. Never advance the stopped stack across
 * a UTC midnight: no Engine witnessed that boundary, so every account is BLOCKED by design
 * (BOUNDARY_EVIDENCE_UNPROVEN, migration 0036). Advance to just before midnight (23:57:20 UTC) and let
 * the running Engine cross it. Payments settled after an advance cannot fulfil (see clockOffset). */
async function restart() {
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  stopServices(state);
  const advanceHours = Number(process.env.SEC_CLOCK_ADVANCE_HOURS ?? 0);
  if (!Number.isFinite(advanceHours) || advanceHours < 0)
    throw new Error("SEC_CLOCK_ADVANCE_HOURS must be a non-negative number");
  if (advanceHours > 0) {
    state.clockOffsetMs += Math.round(advanceHours * 3_600_000);
    psql(
      `CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT now() + interval '${state.clockOffsetMs} milliseconds' $$`,
    );
  }
  await waitFor(async () => {
    try {
      await fetch(`${state.urls.api}/health/live`);
      return false;
    } catch {
      return true;
    }
  }, "API to stop");
  state.pids = startServices(state);
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await waitForServices(state);
  console.log("Security stack services restarted.");
}

function down() {
  if (existsSync(statePath)) {
    stopServices(JSON.parse(readFileSync(statePath, "utf8")));
    rmSync(statePath, { force: true });
  }
  for (const name of [CADDY.name, PG.name, REDIS.name])
    run("docker", ["rm", "-f", name], { allowFailure: true });
  console.log("Security stack down.");
}

const command = process.argv[2];
if (command === "up") await up();
else if (command === "restart") await restart();
else if (command === "down") down();
else {
  console.error("usage: node security-tests/stack.mjs up|restart|down");
  process.exitCode = 2;
}
