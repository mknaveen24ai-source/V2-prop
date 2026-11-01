// O-01 demo: a real alert fires locally from the real rule file.
//
//   APP_ENV=test NODE_ENV=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true MIGRATION_MODE=apply \
//   MIGRATION_DEPLOYMENT_CONTEXT=test DATABASE_URL=postgresql://.../<name>_test \
//     node scripts/observability/demo-alert-firing.mjs [evidenceDir]
//
// 1. A disposable, migrated database gets a stale WORKER_PROCESS heartbeat (10 minutes old).
// 2. The service's own code (readOperationalSnapshot -> registerOperationalGauges ->
//    startInternalListener) serves it on a metrics port, exactly as the API does.
// 3. Prometheus (the digest-pinned image) loads the unchanged ops/alerts.yml and scrapes it, plus a
//    closed port standing in for a crashed Engine.
// 4. The script waits until the Prometheus HTTP API reports WorkerHeartbeatStale and TargetDown
//    in state "firing" and saves the API answers.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidenceDir = resolve(process.argv[2] ?? `${root}/output/phase05-evidence`);
const workDir = resolve(evidenceDir, "alert-demo");
mkdirSync(workDir, { recursive: true });
const load = (path) => import(pathToFileURL(resolve(root, path)).href);
const { loadDatabaseToolingConfig } = await load("packages/config/dist/database-tooling.js");
const { recordWorkerHeartbeat, readOperationalSnapshot, databaseOperationalMetrics } = await load(
  "packages/database/dist/index.js",
);
const { authorizeDestructiveTestDatabase, createIsolatedTestDatabase } = await load(
  "packages/database/dist/test-utils/index.js",
);
const shared = await load("packages/shared/dist/observability/node.js");
const IMAGE =
  "prom/prometheus:v3.15.0@sha256:efd719c99d83b060d9daefdcf00360461adf279f45ef5391f8d111892118753e";
const CONTAINER = "pf-b-prom-demo";
const METRICS_PORT = 14501;
const PROMETHEUS_PORT = 19090;
const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" });

const database = await createIsolatedTestDatabase({
  authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
  migrationsFolder: resolve(root, "packages/database/src/migrations"),
});
let listener;
try {
  await recordWorkerHeartbeat(database.client, "WORKER_PROCESS", "COMPLETED");
  await database.client.query(
    "UPDATE worker_heartbeats SET last_seen_at = last_seen_at - interval '10 minutes' WHERE name='WORKER_PROCESS'",
    [],
  );
  const registry = shared.createMetricsRegistry("api");
  shared.registerPoolMetrics(registry, {
    main: () => databaseOperationalMetrics(database.client.pool).pool,
  });
  shared.registerOperationalGauges(registry, () => readOperationalSnapshot(database.client));
  listener = await shared.startInternalListener({
    registry,
    port: METRICS_PORT,
    host: "127.0.0.1",
  });

  copyFileSync(resolve(root, "ops/alerts.yml"), `${workDir}/alerts.yml`);
  writeFileSync(
    `${workDir}/prometheus.yml`,
    `global: { scrape_interval: 5s, evaluation_interval: 5s }
rule_files: [/etc/prometheus/alerts.yml]
scrape_configs:
  - job_name: api
    static_configs: [{ targets: ["127.0.0.1:${METRICS_PORT}"] }]
  - job_name: engine # nothing listens here: a crashed Engine
    static_configs: [{ targets: ["127.0.0.1:14502"] }]
`,
  );
  docker("rm", "-f", CONTAINER);
  const started = docker(
    "run",
    "-d",
    "--name",
    CONTAINER,
    "--network",
    "host",
    "--user",
    "65534:65534",
    "-v",
    `${workDir}:/etc/prometheus:ro`,
    "--tmpfs",
    "/prom:uid=65534",
    IMAGE,
    "--config.file=/etc/prometheus/prometheus.yml",
    "--storage.tsdb.path=/prom",
    `--web.listen-address=127.0.0.1:${PROMETHEUS_PORT}`,
  );
  if (started.status !== 0) throw new Error(started.stderr);

  const api = `http://127.0.0.1:${PROMETHEUS_PORT}`;
  const log = [];
  const started_at = Date.now();
  let alerts = [];
  const wanted = ["WorkerHeartbeatStale", "TargetDown"];
  while (Date.now() - started_at < 6 * 60_000) {
    await new Promise((done) => setTimeout(done, 10_000));
    try {
      // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the demo Prometheus listens on loopback only
      alerts = (await (await fetch(`${api}/api/v1/alerts`)).json()).data.alerts;
    } catch {
      continue;
    }
    const states = Object.fromEntries(alerts.map((a) => [a.labels.alertname, a.state]));
    const line = `t+${Math.round((Date.now() - started_at) / 1000)}s ${JSON.stringify(states)}`;
    log.push(line);
    console.log(line);
    if (wanted.every((name) => states[name] === "firing")) break;
  }
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- the demo Prometheus listens on loopback only
  const rules = (await (await fetch(`${api}/api/v1/rules`)).json()).data;
  const firing = alerts.filter((a) => a.state === "firing");
  const query = async (q) =>
    (await (await fetch(`${api}/api/v1/query?query=${encodeURIComponent(q)}`)).json()).data.result;
  const evidence = {
    firing: firing.map((a) => ({
      alertname: a.labels.alertname,
      labels: a.labels,
      annotations: a.annotations,
      activeAt: a.activeAt,
    })),
    heartbeatAgeSeconds: await query(
      'prop_venturas_worker_heartbeat_age_seconds{name="WORKER_PROCESS"}',
    ),
    snapshotUp: await query("prop_venturas_operational_snapshot_up"),
    up: await query("up"),
  };
  writeFileSync(
    `${evidenceDir}/alert-firing-api-alerts.json`,
    `${JSON.stringify(alerts, null, 2)}\n`,
  );
  writeFileSync(`${evidenceDir}/alert-firing-rules.json`, `${JSON.stringify(rules, null, 2)}\n`);
  writeFileSync(
    `${evidenceDir}/alert-firing-demo.txt`,
    `${log.join("\n")}\n${JSON.stringify(evidence, null, 2)}\n`,
  );
  console.log(JSON.stringify(evidence, null, 2));
  const ok = wanted.every((name) => firing.some((a) => a.labels.alertname === name));
  console.log(ok ? "RESULT: both alerts are FIRING" : "RESULT: NOT FIRING in time");
  process.exitCode = ok ? 0 : 1;
} finally {
  docker("rm", "-f", CONTAINER);
  await listener?.close();
  await database.close();
  await database.destroy();
}
