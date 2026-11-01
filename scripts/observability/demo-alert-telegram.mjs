// D-30 demo: a firing alert reaches Telegram through the production wiring.
//
//   node scripts/observability/demo-alert-telegram.mjs [evidenceDir]
//
// 1. A mock Telegram Bot API (Node, pinned image) records every request it receives.
// 2. Alertmanager (the pinned image) starts through ops/alertmanager/entrypoint.sh with
//    APP_ENV=production, a test bot token, a numeric chat id and TELEGRAM_API_URL = the mock,
//    read-only like the compose service.
// 3. Prometheus (the pinned image) evaluates a rule that is always firing and sends it to
//    Alertmanager, as ops/prometheus/prometheus.yml does.
// 4. The script waits until the mock receives sendMessage for that chat with the alert in it,
//    saves the request (bot token redacted) and the Alertmanager log, and removes everything.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidenceDir = resolve(process.argv[2] ?? `${root}/output/phase05-evidence`);
mkdirSync(evidenceDir, { recursive: true });
const IMAGES = {
  node: "node:26.12.1-alpine3.24@sha256:40cd011b55415bc894e45b02fdd5a5dfde056921b7d23a64c74f80497af48797",
  alertmanager:
    "prom/alertmanager:v0.34.1@sha256:e9733bafb1bdef9b00e25a21f8f99dc26a22224bf16641ad754d1649f4c3357a",
  prometheus:
    "prom/prometheus:v3.15.1@sha256:fa3302279710be2f21a8301ec17a8b4f2301fd829bd113839b3b6b02b6f191a2",
};
const NETWORK = "pf-lead-alert-demo";
const NAMES = { mock: "pf-lead-tg-mock", alertmanager: "pf-lead-am", prometheus: "pf-lead-prom" };
const TOKEN = `123456789:${"d".repeat(35)}`;
const CHAT = "987654321";
const docker = (...args) => spawnSync("docker", args, { encoding: "utf8" });
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const config = mkdtempSync(join(tmpdir(), "prop-venturas-alert-demo-"));

const MOCK = `
const http = require("node:http");
http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    console.log(JSON.stringify({ method: req.method, path: req.url, type: req.headers["content-type"], body }));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, result: { message_id: 1, date: 0, chat: { id: ${CHAT}, type: "private" } } }));
  });
}).listen(8080);`;

function removeContainers() {
  for (const name of Object.values(NAMES)) docker("rm", "-f", name);
  docker("network", "rm", NETWORK);
}

removeContainers();
let status = 1;
try {
  writeFileSync(
    join(config, "prometheus.yml"),
    `global: { scrape_interval: 1s, evaluation_interval: 1s }
rule_files: [/etc/prometheus/demo-rules.yml]
alerting:
  alertmanagers:
    - static_configs:
        - targets: ["${NAMES.alertmanager}:9093"]
`,
  );
  writeFileSync(
    join(config, "demo-rules.yml"),
    `groups:
  - name: demo
    rules:
      - alert: DemoAlertDelivery
        expr: vector(1)
        labels: { severity: critical }
        annotations:
          summary: D-30 delivery test
          description: Prometheus -> Alertmanager -> Telegram, rendered by ops/alertmanager/entrypoint.sh.
`,
  );
  docker("network", "create", NETWORK);
  docker("run", "-d", "--name", NAMES.mock, "--network", NETWORK, IMAGES.node, "node", "-e", MOCK);
  const am = docker(
    "run",
    "-d",
    "--name",
    NAMES.alertmanager,
    "--network",
    NETWORK,
    "--read-only",
    "--tmpfs",
    "/tmp:size=16m,mode=1777",
    "--tmpfs",
    "/alertmanager:size=16m,mode=1777",
    "-e",
    "APP_ENV=production",
    "-e",
    `TELEGRAM_BOT_TOKEN=${TOKEN}`,
    "-e",
    `TELEGRAM_CHAT_ID=${CHAT}`,
    "-e",
    `TELEGRAM_API_URL=http://${NAMES.mock}:8080`,
    "-v",
    `${root}/ops/alertmanager/entrypoint.sh:/etc/alertmanager/entrypoint.sh:ro`,
    "--entrypoint",
    "/bin/sh",
    IMAGES.alertmanager,
    "/etc/alertmanager/entrypoint.sh",
  );
  if (am.status !== 0) throw new Error(am.stderr);
  docker(
    "run",
    "-d",
    "--name",
    NAMES.prometheus,
    "--network",
    NETWORK,
    "-v",
    `${config}/prometheus.yml:/etc/prometheus/prometheus.yml:ro`,
    "-v",
    `${config}/demo-rules.yml:/etc/prometheus/demo-rules.yml:ro`,
    IMAGES.prometheus,
  );

  const started = Date.now();
  let delivery;
  while (Date.now() - started < 150_000 && !delivery) {
    await sleep(2_000);
    const lines = docker("logs", NAMES.mock)
      .stdout.split("\n")
      .filter((l) => l.startsWith("{"));
    delivery = lines
      .map((line) => JSON.parse(line))
      .find(
        (r) =>
          r.path.endsWith("/sendMessage") &&
          r.body.includes(CHAT) &&
          r.body.includes("DemoAlertDelivery"),
      );
  }
  const amLog = docker("logs", NAMES.alertmanager);
  const seconds = Math.round((Date.now() - started) / 1000);
  const redacted = delivery && { ...delivery, path: delivery.path.replace(TOKEN, "<bot token>") };
  const report = [
    `# D-30 alert delivery demo ${new Date().toISOString()}`,
    `images: ${IMAGES.prometheus} / ${IMAGES.alertmanager}`,
    `result: ${delivery ? `delivered after ${seconds}s (group_wait 30s)` : "NOT delivered within 150s"}`,
    `request received by the mock Telegram API: ${JSON.stringify(redacted ?? null, null, 2)}`,
    `alertmanager log (stderr, entrypoint + alertmanager):`,
    amLog.stderr.replaceAll(TOKEN, "<bot token>"),
  ].join("\n");
  writeFileSync(join(evidenceDir, "alert-telegram-demo.txt"), `${report}\n`);
  console.log(report.split("\n").slice(0, 3).join("\n"));
  status = delivery && !amLog.stderr.includes(TOKEN) && !amLog.stdout.includes(TOKEN) ? 0 : 1;
} finally {
  removeContainers();
  rmSync(config, { recursive: true, force: true });
}
process.exit(status);
