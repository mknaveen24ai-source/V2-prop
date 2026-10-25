// O-01 demo: a real Worker process crashes with a PII-bearing error and its Sentry event arrives,
// scrubbed, at a local capture server standing in for Sentry (no Sentry account is needed).
//
//   DATABASE_URL=postgresql://user:pw@127.0.0.1:55433/db node scripts/observability/demo-error-event.mjs [evidenceDir]
//
// The Worker is pointed at PostgreSQL with a login name that is an email address, so the driver's
// own error message ("password authentication failed for user "...@...") carries an email. The
// crash handler (R-02) logs, reports and flushes; the capture server prints what it received.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const evidenceDir = resolve(process.argv[2] ?? `${root}/output/phase05-evidence`);
mkdirSync(evidenceDir, { recursive: true });
const base = new URL(process.env.DATABASE_URL ?? "");
const EMAIL = "jane.trader@example.com";
const received = [];

const capture = createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    let body = Buffer.concat(chunks);
    if (request.headers["content-encoding"] === "gzip") body = gunzipSync(body);
    const lines = body.toString("utf8").split("\n").filter(Boolean);
    for (let i = 1; i + 1 < lines.length; i += 2)
      if (JSON.parse(lines[i]).type === "event") received.push(JSON.parse(lines[i + 1]));
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
});
await new Promise((resolveListen) => capture.listen(0, "127.0.0.1", resolveListen));
const dsn = `http://0123456789abcdef@127.0.0.1:${capture.address().port}/1`;

const login = new URL(base);
login.username = encodeURIComponent(EMAIL);
login.password = "not-the-real-password";
const child = spawn(process.execPath, ["--import", "tsx", "apps/worker/src/main.ts"], {
  cwd: root,
  env: {
    PATH: process.env.PATH,
    APP_ENV: "test",
    NODE_ENV: "test",
    DATABASE_URL: login.toString(),
    REDIS_URL: "redis://127.0.0.1:1/0",
    API_INTERNAL_URL: "http://127.0.0.1:1/api/v1",
    WORKER_HEALTH_PORT: "14299",
    AUTH_EMAIL_PROVIDER: "disabled",
    SENTRY_DSN: dsn,
    SENTRY_RELEASE: "prop-venturas-worker:demo-sha-abc1234",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let stdout = "";
let stderr = "";
child.stdout.on("data", (chunk) => (stdout += chunk));
child.stderr.on("data", (chunk) => (stderr += chunk));
const code = await new Promise((done) => child.once("close", done));
capture.close();

const event = received[0];
const lines = [
  `worker exit code: ${code}`,
  `structured log line on stderr:\n${stderr.trim()}`,
  `events received by the capture server: ${received.length}`,
];
if (event) {
  lines.push(
    `event.release: ${event.release}`,
    `event.environment: ${event.environment}`,
    `event.tags: ${JSON.stringify(event.tags)}`,
    `event.exception: ${JSON.stringify(event.exception?.values?.map((v) => ({ type: v.type, value: v.value })))}`,
    `event.user: ${JSON.stringify(event.user)}`,
    `event.request: ${JSON.stringify(event.request)}`,
  );
}
const text = JSON.stringify(event ?? {});
const verdict = {
  exitedOne: code === 1,
  oneEventReceived: received.length === 1,
  releaseAndEnvironmentTagged:
    event?.release === "prop-venturas-worker:demo-sha-abc1234" && event?.environment === "test",
  emailAbsentFromEvent: !text.includes(EMAIL),
  emailAbsentFromLog: !stderr.includes(EMAIL),
  redactionMarkerPresent: text.includes("[Filtered]"),
};
lines.push(`verdict: ${JSON.stringify(verdict)}`);
const report = lines.join("\n");
console.log(report);
writeFileSync(`${evidenceDir}/error-event-demo.txt`, `${report}\n`);
writeFileSync(
  `${evidenceDir}/error-event-envelope.json`,
  `${JSON.stringify(event ?? null, null, 2)}\n`,
);
process.exit(Object.values(verdict).every(Boolean) ? 0 : 1);
