// Disposable local stack for the security suite. Never touches docker-compose.yml containers.
//   node security-tests/stack.mjs up     # PG/Redis containers, fresh DB, API + Engine + Caddy
//   node security-tests/stack.mjs down
// Writes the run state (ports, generated secrets) to security-tests/.state/stack.json (git-ignored).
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
const CADDY = { name: "pf-sec-caddy", trader: 18080, admin: 18081, support: 18082 };
const PORTS = { api: 14000, apiPlisio: 14010, engine: 14100, fakePlisio: 14200 };
const PROTECTED = new Set(["propfirm-v2-postgres", "propfirm-v2-redis"]);

const key = (bytes = 32) => randomBytes(bytes).toString("base64");
const run = (command, args, options = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0 && !options.allowFailure)
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`);
  return result;
};
const docker = (...args) => run("docker", args);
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

// Saturday 12:00 UTC of the current billing week when the payment window (Sat-Sun UTC) is closed.
function clockOffset() {
  const now = Date.now();
  const day = new Date(now).getUTCDay();
  if (day === 6 || day === 0) return 0;
  const midnight = Date.UTC(
    new Date(now).getUTCFullYear(),
    new Date(now).getUTCMonth(),
    new Date(now).getUTCDate(),
  );
  return midnight + (6 - day) * 86_400_000 + 12 * 3_600_000 - now;
}
const OFFSET = clockOffset();

function startService(name, script, env) {
  const log = openSync(resolve(stateDir, `${name}.log`), "w");
  const child = spawn(
    process.execPath,
    ["--import", resolve(here, "lib/clock-offset.mjs"), script],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SEC_CLOCK_OFFSET_MS: String(OFFSET),
        ...env,
      },
      stdio: ["ignore", log, log],
      detached: true,
    },
  );
  child.unref();
  return child.pid;
}

async function up() {
  mkdirSync(stateDir, { recursive: true });
  for (const dist of ["apps/api/dist/main.js", "apps/engine/dist/main.js"])
    if (!existsSync(resolve(root, dist))) throw new Error(`Missing ${dist}; run pnpm build first`);

  container(PG.name, [
    "-e",
    "POSTGRES_DB=pf_sec",
    "-e",
    "POSTGRES_USER=pf_sec",
    "-e",
    "POSTGRES_PASSWORD=pf_sec_only",
    "-p",
    `127.0.0.1:${PG.port}:5432`,
    "postgres:17-alpine",
  ]);
  container(REDIS.name, ["-p", `127.0.0.1:${REDIS.port}:6379`, "redis:7-alpine"]);
  await waitFor(
    () =>
      run("docker", ["exec", PG.name, "pg_isready", "-U", "pf_sec", "-d", "pf_sec"], {
        allowFailure: true,
      }).status === 0,
    "postgres",
  );
  await sleep(1_000);

  const databaseUrl = `postgresql://pf_sec:pf_sec_only@127.0.0.1:${PG.port}/pf_sec`;
  const secrets = {
    trader: key(),
    admin: key(),
    support: key(),
    totp: key(),
    internal: key(),
    authEmail: key(),
    kyc: key(),
    payout: key(),
  };
  const traderOrigin = `http://trader.localhost:${CADDY.trader}`;
  const adminOrigin = `http://admin.localhost:${CADDY.admin}`;
  const supportOrigin = `http://support.localhost:${CADDY.support}`;
  const kycRoot = resolve(stateDir, "kyc");
  rmSync(kycRoot, { recursive: true, force: true });
  mkdirSync(kycRoot, { recursive: true });

  const common = {
    APP_ENV: "test",
    NODE_ENV: "production",
    LOG_LEVEL: "warn",
    DATABASE_URL: databaseUrl,
    REDIS_URL: `redis://127.0.0.1:${REDIS.port}`,
    INTERNAL_SERVICE_AUTH_SECRET: secrets.internal,
    BROKER_TIME_ZONE: "UTC",
  };
  run("pnpm", ["db:migrate"], {
    cwd: root,
    env: {
      ...process.env,
      ...common,
      ALLOW_DESTRUCTIVE_TEST_DATABASE: "true",
      MIGRATION_MODE: "apply",
      MIGRATION_DEPLOYMENT_CONTEXT: "test",
    },
  });

  // Workaround for a fresh-install gap (no migration seeds these namespaces; see FIX_PROGRESS).
  docker(
    "exec",
    PG.name,
    "psql",
    "-U",
    "pf_sec",
    "-d",
    "pf_sec",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES ('CHALLENGE_1S',1,now()),('CHALLENGE_2S',1,now()),('CHALLENGE_3S',1,now()) ON CONFLICT(namespace) DO NOTHING",
  );
  // Keep the database risk clock consistent with the shifted process clock.
  docker(
    "exec",
    PG.name,
    "psql",
    "-U",
    "pf_sec",
    "-d",
    "pf_sec",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    `CREATE OR REPLACE FUNCTION public.pipzora_risk_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT now() + interval '${OFFSET} milliseconds' $$`,
  );

  const apiEnv = (port, payment) => ({
    ...common,
    REALTIME_TICKET_TTL_SECONDS: "5",
    API_PORT: String(port),
    ENGINE_INTERNAL_URL: `http://127.0.0.1:${PORTS.engine}`,
    TRADER_JWT_SECRET: secrets.trader,
    ADMIN_JWT_SECRET: secrets.admin,
    SUPPORT_JWT_SECRET: secrets.support,
    ADMIN_TOTP_ENCRYPTION_KEY: secrets.totp,
    AUTH_EMAIL_ENCRYPTION_KEY_BASE64: secrets.authEmail,
    KYC_DATA_ENCRYPTION_KEY_BASE64: secrets.kyc,
    PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64: secrets.payout,
    KYC_PRIVATE_STORAGE_ROOT: kycRoot,
    TRADER_APP_ORIGIN: traderOrigin,
    ADMIN_APP_ORIGIN: adminOrigin,
    SUPPORT_APP_ORIGIN: supportOrigin,
    CORS_ALLOWED_ORIGINS: [traderOrigin, adminOrigin, supportOrigin].join(","),
    COOKIE_SECURE: "false",
    TRUSTED_PROXY_HOPS: "1",
    ...payment,
  });
  const plisio = {
    PAYMENT_PROVIDER: "plisio",
    PLISIO_BASE_URL: `http://127.0.0.1:${PORTS.fakePlisio}/api/v1`,
    PLISIO_API_KEY: "fake-plisio-key-for-local-security-tests",
    PLISIO_CALLBACK_URL: `http://127.0.0.1:${PORTS.apiPlisio}/api/v1/payments/plisio/callback`,
    PLISIO_SUCCESS_URL: `${traderOrigin}/checkout/success`,
    PLISIO_FAILURE_URL: `${traderOrigin}/checkout/failure`,
  };
  const pids = {
    fakePlisio: startService("fake-plisio", resolve(here, "lib/fake-plisio.mjs"), {
      FAKE_PLISIO_PORT: String(PORTS.fakePlisio),
      FAKE_PLISIO_API_KEY: plisio.PLISIO_API_KEY,
    }),
    engine: startService("engine", "apps/engine/dist/main.js", {
      ...common,
      ENGINE_PORT: String(PORTS.engine),
      ENGINE_INSTANCE_ID: "security-tests",
      ENGINE_OWNERSHIP_MODE: "SINGLE",
      API_INTERNAL_URL: `http://127.0.0.1:${PORTS.api}/api/v1`,
      MARKET_DATA_PROVIDER: "mock",
      // The Engine derives its WS Origin allowlist from CORS_ALLOWED_ORIGINS.
      CORS_ALLOWED_ORIGINS: [traderOrigin, adminOrigin, supportOrigin].join(","),
    }),
    api: startService(
      "api",
      "apps/api/dist/main.js",
      apiEnv(PORTS.api, { PAYMENT_PROVIDER: "mock" }),
    ),
    apiPlisio: startService("api-plisio", "apps/api/dist/main.js", apiEnv(PORTS.apiPlisio, plisio)),
  };

  // The real deploy/Caddyfile; plain-http site addresses keep TLS out of a local run.
  container(CADDY.name, [
    "--network",
    "host",
    "-v",
    `${resolve(root, "deploy/Caddyfile")}:/etc/caddy/Caddyfile:ro`,
    "-v",
    `${resolve(here, "fixtures/spa")}:/srv/spa:ro`,
    "-e",
    `TRADER_HOST=${traderOrigin}`,
    "-e",
    `ADMIN_HOST=${adminOrigin}`,
    "-e",
    `SUPPORT_HOST=${supportOrigin}`,
    "-e",
    `API_UPSTREAM=127.0.0.1:${PORTS.api}`,
    "-e",
    `ENGINE_UPSTREAM=127.0.0.1:${PORTS.engine}`,
    "-e",
    "TRADER_DIST=/srv/spa",
    "-e",
    "ADMIN_DIST=/srv/spa",
    "-e",
    "SUPPORT_DIST=/srv/spa",
    "caddy:2-alpine",
  ]);

  const state = {
    startedAt: new Date().toISOString(),
    clockOffsetMs: OFFSET,
    databaseUrl,
    redisUrl: common.REDIS_URL,
    secrets,
    pids,
    urls: {
      api: `http://127.0.0.1:${PORTS.api}/api/v1`,
      apiPlisio: `http://127.0.0.1:${PORTS.apiPlisio}/api/v1`,
      engine: `http://127.0.0.1:${PORTS.engine}`,
      fakePlisio: `http://127.0.0.1:${PORTS.fakePlisio}`,
      caddyTrader: `http://127.0.0.1:${CADDY.trader}`,
      caddyAdmin: `http://127.0.0.1:${CADDY.admin}`,
      caddySupport: `http://127.0.0.1:${CADDY.support}`,
    },
    origins: { trader: traderOrigin, admin: adminOrigin, support: supportOrigin },
    kycRoot,
  };
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

  await waitFor(async () => (await fetch(`${state.urls.api}/health/ready`)).ok, "API", 90_000);
  // /health/ready also opens the Redis client; a fresh API connects only lazily (see FIX_PROGRESS).
  await waitFor(
    async () => (await fetch(`${state.urls.apiPlisio}/health/ready`)).ok,
    "API (Plisio)",
  );
  await waitFor(async () => (await fetch(`${state.urls.engine}/live`)).ok, "Engine");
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

function down() {
  if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    for (const pid of Object.values(state.pids ?? {}))
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    rmSync(statePath, { force: true });
  }
  for (const name of [CADDY.name, PG.name, REDIS.name])
    run("docker", ["rm", "-f", name], { allowFailure: true });
  console.log("Security stack down.");
}

const command = process.argv[2];
if (command === "up") await up();
else if (command === "down") down();
else {
  console.error("usage: node security-tests/stack.mjs up|down");
  process.exitCode = 2;
}
