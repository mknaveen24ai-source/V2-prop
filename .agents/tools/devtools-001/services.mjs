import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const [profile, action] = process.argv.slice(2);
const budgets = { observability: 896, analytics: 1536, support: 4096 };
if (!(profile in budgets) || !["start", "stop", "logs", "status", "smoke"].includes(action)) {
  console.error(
    "Usage: node .agents/tools/devtools-001/services.mjs observability|analytics|support start|stop|logs|status|smoke",
  );
  process.exit(2);
}
const file = `.agents/tools/devtools-001/services/${profile === "support" ? "compose.chatwoot.yaml" : "compose.yaml"}`;
const selected = {
  observability: ["uptime-kuma", "synthetic-health"],
  analytics: ["umami", "umami-db"],
  support: ["rails", "sidekiq", "db", "redis"],
}[profile];
if (action === "start") {
  const m = readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)/m);
  const available = Number(m[1]) / 1024;
  if (available < budgets[profile] + 3072) {
    console.error(
      `BLOCKED_RESOURCE: ${Math.floor(available)} MiB available; profile ${budgets[profile]} MiB plus 3072 MiB workstation reserve required`,
    );
    process.exit(3);
  }
}
if (action === "smoke") {
  const url = {
    observability: "http://127.0.0.1:13001",
    analytics: "http://127.0.0.1:13002/api/heartbeat",
    support: "http://127.0.0.1:13003",
  }[profile];
  const r = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw Error(`health HTTP ${r.status}`);
  console.log(`HTTP ${r.status}; endpoint availability only; consult functional evidence`);
  process.exit(0);
}
const args = {
  start: ["up", "-d", "--wait", "--wait-timeout", "120", ...selected],
  stop: ["stop", ...selected],
  logs: ["logs", "--tail", "100", ...selected],
  status: ["ps", "-a", ...selected],
}[action];
const result = spawnSync("docker", ["compose", "-f", file, "--profile", profile, ...args], {
  cwd: root,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
