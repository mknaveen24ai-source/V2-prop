// R-04: polls the API readiness endpoint while a k6 run is in progress and records every status,
// so a spike shows whether readiness ever fails because the request pool is saturated.
//   node perf/readiness-probe.mjs [--url http://127.0.0.1:14000/api/v1/health/ready]
//     [--interval-ms 500] [--timeout-ms 2000] [--seconds 300] [--out perf/results/readiness.json]
// Exits 1 when any probe is not 200 (timeouts count as failures).
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: "http://127.0.0.1:14000/api/v1/health/ready" },
    "interval-ms": { type: "string", default: "500" },
    "timeout-ms": { type: "string", default: "2000" },
    seconds: { type: "string", default: "300" },
    out: { type: "string", default: "perf/results/readiness-probe.json" },
  },
});
const intervalMs = Number(values["interval-ms"]);
const timeoutMs = Number(values["timeout-ms"]);
const until = Date.now() + Number(values.seconds) * 1000;

const statuses = {};
const failures = [];
const latencies = [];
while (Date.now() < until) {
  const started = Date.now();
  let status;
  let body = "";
  try {
    const response = await fetch(values.url, { signal: AbortSignal.timeout(timeoutMs) });
    status = String(response.status);
    body = await response.text();
  } catch (error) {
    status = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "error";
    body = error instanceof Error ? error.message : String(error);
  }
  const elapsed = Date.now() - started;
  latencies.push(elapsed);
  statuses[status] = (statuses[status] ?? 0) + 1;
  if (status !== "200" && failures.length < 50)
    failures.push({
      at: new Date(started).toISOString(),
      status,
      ms: elapsed,
      body: body.slice(0, 500),
    });
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, intervalMs - elapsed)));
}

latencies.sort((a, b) => a - b);
const percentile = (p) =>
  latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))];
const probes = latencies.length;
const result = {
  url: values.url,
  probes,
  statuses,
  latencyMs: { p50: percentile(0.5), p95: percentile(0.95), max: latencies.at(-1) },
  failures,
};
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ ...result, failures: failures.length }));
process.exit(statuses["200"] === probes ? 0 : 1);
