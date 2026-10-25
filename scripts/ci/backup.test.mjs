import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// D-01: the backup scripts' pure logic and refusals. The end-to-end drill (backup, restore,
// verification) runs against a seeded database; see docs/08-infrastructure/backup-restore.md.
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const script = (name) => join(root, "scripts/backup", name);
const PUBLIC_KEY = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";

const id = (date) =>
  date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
function dailySets(days, start = Date.UTC(2025, 0, 1, 2, 30)) {
  return Array.from({ length: days }, (_, index) => id(new Date(start + index * 86_400_000)));
}
function retention(ids, ...counts) {
  const result = spawnSync("bash", [script("retention.sh"), ...counts.map(String)], {
    input: ids.join("\n") + "\n",
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.split("\n").filter(Boolean);
}
const kept = (ids, deleted) => ids.filter((value) => !deleted.includes(value));
const week = (value) =>
  Math.floor(
    (Date.parse(value.replace(/^(\d{4})(\d{2})(\d{2}).*$/, "$1-$2-$3")) / 86_400_000 + 3) / 7,
  );

test("retention keeps 7 daily + 4 weekly + 12 monthly (D-27) out of a year of daily sets", () => {
  const ids = dailySets(400);
  const survivors = kept(ids, retention(ids, 7, 4, 12));
  const newest = ids.slice(-7);
  for (const value of newest) assert.ok(survivors.includes(value), `daily ${value}`);
  const days = new Set(survivors.map((value) => value.slice(0, 8)));
  assert.equal(days.size, survivors.length, "at most one set per day survives");
  const months = new Set(survivors.map((value) => value.slice(0, 6)));
  assert.ok(months.size >= 12, "twelve distinct months are covered");
  // 7 + 4 + 12 overlap: never more than the sum, never fewer than the largest class.
  assert.ok(survivors.length <= 23 && survivors.length >= 12, `kept ${survivors.length}`);
  const weeks = new Set(survivors.map(week));
  assert.ok(weeks.size >= 4);
});

test("retention keeps the newest set of every kept month and week, never an older one", () => {
  const ids = dailySets(120);
  const survivors = kept(ids, retention(ids, 7, 4, 12));
  // The oldest kept set of a closed month is that month's last backup.
  const february = survivors.filter((value) => value.startsWith("202502"));
  assert.deepEqual(february, ["20250228T023000Z"]);
});

test("retention with fewer sets than the limits deletes nothing", () => {
  const ids = dailySets(5);
  assert.deepEqual(retention(ids, 7, 4, 12), []);
});

test("retention keeps only the latest of several sets taken on one day, and counts it once", () => {
  const ids = ["20260101T020000Z", "20260101T143000Z", "20260101T233000Z", "20260102T023000Z"];
  assert.deepEqual(retention(ids, 7, 4, 12).sort(), ["20260101T020000Z", "20260101T143000Z"]);
});

test("retention ignores names that are not backup ids", () => {
  const ids = [...dailySets(30), "lost+found", ".service", "20260101T020000Z.partial"];
  const deleted = retention(ids, 7, 4, 12);
  assert.ok(!deleted.includes("lost+found") && !deleted.includes(".service"));
  assert.ok(!deleted.some((value) => value.endsWith(".partial")));
});

test("retention honours stricter counts (Strict profile 30/12/24)", () => {
  const ids = dailySets(100);
  assert.equal(kept(ids, retention(ids, 30, 12, 24)).length >= 30, true);
  assert.equal(kept(ids, retention(ids, 1, 1, 1)).length >= 1, true);
});

function run(file, args, env) {
  return spawnSync("bash", [script(file), ...args], {
    env: { PATH: process.env.PATH, HOME: tmpdir(), ...env },
    encoding: "utf8",
    timeout: 20_000,
  });
}
const lastLog = (result) => JSON.parse(result.stderr.trim().split("\n").at(-1));

test("backup.sh refuses to run without a database URL, recipients or with an invalid key", () => {
  const staging = mkdtempSync(join(tmpdir(), "backup-test-"));
  try {
    const base = { BACKUP_STAGING_DIR: staging };
    let result = run("backup.sh", [], { ...base, BACKUP_AGE_RECIPIENTS: PUBLIC_KEY });
    assert.notEqual(result.status, 0);
    assert.equal(lastLog(result).event, "backup.config_invalid");
    result = run("backup.sh", [], { ...base, BACKUP_DATABASE_URL: "postgresql://u:secret@h/d" });
    assert.notEqual(result.status, 0);
    assert.match(lastLog(result).reason, /BACKUP_AGE_RECIPIENTS/);
    for (const bad of [
      "not-a-key",
      `${PUBLIC_KEY} age1short`,
      "ssh-ed25519 AAAA",
      "AGE-SECRET-KEY-1ABC",
    ]) {
      result = run("backup.sh", [], {
        ...base,
        BACKUP_DATABASE_URL: "postgresql://u:secret@h/d",
        BACKUP_AGE_RECIPIENTS: bad,
      });
      assert.notEqual(result.status, 0, bad);
      assert.match(lastLog(result).reason, /BACKUP_AGE_RECIPIENTS/);
    }
    result = run("backup.sh", [], {
      ...base,
      BACKUP_DATABASE_URL: "postgresql://u:secret@h/d",
      BACKUP_AGE_RECIPIENTS: PUBLIC_KEY,
      BACKUP_RETENTION_DAILY: "0",
    });
    assert.notEqual(result.status, 0);
    assert.match(lastLog(result).reason, /retention/);
    result = run("backup.sh", [], {
      ...base,
      BACKUP_DATABASE_URL: "postgresql://u:secret@h/d",
      BACKUP_AGE_RECIPIENTS: PUBLIC_KEY,
      BACKUP_QUERY_TIMEOUT_SECONDS: "5m",
    });
    assert.notEqual(result.status, 0);
    assert.match(lastLog(result).reason, /BACKUP_QUERY_TIMEOUT_SECONDS/);
    // No log line ever carries the database password.
    assert.ok(!result.stdout.includes("secret") && !result.stderr.includes("secret"));
    assert.deepEqual(existsSync(join(staging, ".last-success")), false);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});

test("restore.sh refuses bad arguments before touching anything (exit 64)", () => {
  let result = run("restore.sh", [], {});
  assert.equal(result.status, 64);
  assert.equal(lastLog(result).event, "restore.usage");
  const directory = mkdtempSync(join(tmpdir(), "restore-test-"));
  try {
    result = run(
      "restore.sh",
      ["--backup-dir", directory, "--identity", "/nonexistent", "--target-url", "postgresql://x/y"],
      {},
    );
    assert.equal(result.status, 64);
    writeFileSync(join(directory, "identity.txt"), "x");
    result = run(
      "restore.sh",
      [
        "--backup-dir",
        directory,
        "--identity",
        join(directory, "identity.txt"),
        "--target-url",
        "postgresql://x/y",
      ],
      {},
    );
    assert.equal(result.status, 64);
    assert.match(lastLog(result).reason, /missing from the backup set/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function service(env) {
  const staging = mkdtempSync(join(tmpdir(), "backup-service-"));
  const result = spawnSync("bash", [script("service.sh")], {
    env: { PATH: process.env.PATH, HOME: tmpdir(), BACKUP_STAGING_DIR: staging, ...env },
    encoding: "utf8",
    timeout: 3_000,
    killSignal: "SIGKILL",
  });
  const health = spawnSync("bash", [script("healthcheck.sh")], {
    env: { PATH: process.env.PATH, BACKUP_STAGING_DIR: staging },
    encoding: "utf8",
  });
  return { staging, result, health };
}

test("the service refuses to run unencrypted in production and reports unhealthy", () => {
  const { staging, result, health } = service({ APP_ENV: "production", BACKUP_AGE_RECIPIENTS: "" });
  try {
    assert.match(result.stderr, /backup\.refused/);
    assert.ok(existsSync(join(staging, ".service/refused")));
    assert.equal(health.status, 1);
    assert.match(health.stderr, /backup refused/);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});

test("outside production the service idles healthy with a loud warning when unconfigured", () => {
  const { staging, result, health } = service({ APP_ENV: "staging" });
  try {
    assert.match(result.stdout, /backup\.disabled/);
    assert.equal(health.status, 0);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});

test("the healthcheck turns unhealthy when the last success is older than the limit", () => {
  const staging = mkdtempSync(join(tmpdir(), "backup-health-"));
  try {
    mkdirSync(join(staging, ".service"));
    const now = Math.floor(Date.now() / 1000);
    const check = () =>
      spawnSync("bash", [script("healthcheck.sh")], {
        env: {
          PATH: process.env.PATH,
          BACKUP_STAGING_DIR: staging,
          BACKUP_MAX_AGE_SECONDS: "3600",
        },
        encoding: "utf8",
      });
    writeFileSync(join(staging, ".service/started"), String(now - 7200));
    assert.equal(check().status, 1, "started 2 h ago, never succeeded");
    writeFileSync(join(staging, ".service/last-success"), String(now - 600));
    assert.equal(check().status, 0, "succeeded 10 min ago");
    writeFileSync(join(staging, ".service/last-success"), String(now - 7200));
    assert.equal(check().status, 1, "last success 2 h ago");
    assert.match(readFileSync(join(staging, ".service/started"), "utf8"), /^\d+$/);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
});
