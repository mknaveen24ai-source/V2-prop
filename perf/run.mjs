// Runs one k6 script against the disposable stack with the resource monitor attached.
//   SEED_PASSWORD=… node perf/run.mjs api-load.js PROFILE=load [KEY=value …]
// Writes perf/results/<script>-<label>.summary.json and .monitor.ndjson (git-ignored).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startMonitor } from "./lib/monitor.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [script, ...pairs] = process.argv.slice(2);
if (!script) throw new Error("Usage: node perf/run.mjs <script.js> [KEY=value …]");
if (!process.env.SEED_PASSWORD) throw new Error("Set SEED_PASSWORD to the password the seed used");
const stack = JSON.parse(
  readFileSync(resolve(here, "../security-tests/.state/stack.json"), "utf8"),
);
const extra = Object.fromEntries(pairs.map((pair) => pair.split(/=(.*)/s).slice(0, 2)));
const label = Object.values(extra).join("-") || "default";
const results = resolve(here, "results");
mkdirSync(results, { recursive: true });
const base = `${script.replace(/\.js$/, "")}-${label}`;

const environment = {
  API_URL: stack.urls.api.replace(/\/api\/v1\/?$/, ""),
  ORIGIN: stack.origins.trader,
  ENGINE_URL: stack.urls.engine,
  // Caddy routes by Host, so connect to the trader host name like a browser does.
  WS_URL: stack.origins.trader.replace(/^http/, "ws"),
  CLOCK_OFFSET_MS: String(stack.clockOffsetMs),
  ...extra,
};
// Secrets reach the container by name only, never on the command line.
const secretEnvironment = {
  SEED_PASSWORD: process.env.SEED_PASSWORD,
  INTERNAL_SECRET: stack.secrets.internal,
};

const stop = startMonitor({
  file: resolve(results, `${base}.monitor.ndjson`),
  pids: stack.pids,
  pgContainer: "pf-sec-pg",
  pgUser: "pf_sec",
  pgDatabase: "pf_sec_test",
  redisContainer: "pf-sec-redis",
});
const started = Date.now();
// Asynchronous so the monitor keeps sampling while k6 runs.
const k6 = spawn(
  "docker",
  [
    "run",
    "--rm",
    "--network",
    "host",
    ...Object.values(stack.origins).flatMap((origin) => [
      "--add-host",
      `${new URL(origin).hostname}:127.0.0.1`,
    ]),
    "--ulimit",
    "nofile=65536:65536",
    "-v",
    `${here}:/perf`,
    ...Object.keys(environment).flatMap((key) => ["-e", `${key}=${environment[key]}`]),
    ...Object.keys(secretEnvironment).flatMap((key) => ["-e", key]),
    "grafana/k6:0.57.0",
    "run",
    "--summary-export",
    `/perf/results/${base}.summary.json`,
    `/perf/${script}`,
  ],
  { stdio: "inherit", env: { ...process.env, ...secretEnvironment } },
);
const [status] = await once(k6, "exit");
stop();
console.log(
  `${base}: exit ${status} after ${Math.round((Date.now() - started) / 1000)} s → perf/results/${base}.*`,
);
process.exitCode = status ?? 1;
