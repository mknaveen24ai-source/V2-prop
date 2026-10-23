// Samples the disposable stack every 5 s while a k6 run is in progress:
// per-process CPU% and RSS (ps), PostgreSQL connections by state, Redis ops/s.
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

export function startMonitor({ file, pids, pgContainer, pgUser, pgDatabase, redisContainer }) {
  const sample = () => {
    const ps = spawnSync("ps", ["-o", "pid=,pcpu=,rss=", "-p", Object.values(pids).join(",")], {
      encoding: "utf8",
    }).stdout;
    const processes = {};
    for (const line of ps.trim().split("\n").filter(Boolean)) {
      const [pid, cpu, rss] = line.trim().split(/\s+/);
      const name = Object.entries(pids).find(([, value]) => String(value) === pid)?.[0] ?? pid;
      processes[name] = { cpu: Number(cpu), rssMb: Math.round(Number(rss) / 1024) };
    }
    const pg = spawnSync(
      "docker",
      [
        "exec",
        pgContainer,
        "psql",
        "-U",
        pgUser,
        "-d",
        pgDatabase,
        "-At",
        "-c",
        "SELECT coalesce(state,'null')||'='||count(*) FROM pg_stat_activity WHERE datname=current_database() GROUP BY state",
      ],
      { encoding: "utf8" },
    )
      .stdout.trim()
      .split("\n")
      .filter(Boolean);
    const redis = /instantaneous_ops_per_sec:(\d+)/.exec(
      spawnSync("docker", ["exec", redisContainer, "redis-cli", "INFO", "stats"], {
        encoding: "utf8",
      }).stdout,
    )?.[1];
    appendFileSync(
      file,
      `${JSON.stringify({ at: new Date().toISOString(), processes, pgConnections: Object.fromEntries(pg.map((s) => s.split("="))), redisOpsPerSec: Number(redis ?? 0) })}\n`,
    );
  };
  sample();
  const timer = setInterval(sample, 5_000);
  return () => clearInterval(timer);
}
