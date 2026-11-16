import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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

test("restore.sh refuses bad arguments (exit 64) and an empty set (exit 5) before touching anything", () => {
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
    // D-02: an incomplete set is refused by the authenticity check (exit 5), not as a usage error.
    assert.equal(result.status, 5);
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

// ---------------------------------------------------------------------------------------------
// D-02: every set carries a detached signature of its SHA256SUMS (ssh-keygen -Y, namespace
// prop-venturas-backup) made OFF the server by scripts/backup/sign-set.sh; restore.sh checks it,
// the exact file set and the set id before any decrypt or database access. Every key below is a
// throwaway key generated in a temp directory; no real key is used or stored.
const NAMESPACE = "prop-venturas-backup";
const SET = "20261115T023000Z";
const OLDER = "20261114T023000Z";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const lastStdoutLog = (result) => JSON.parse(result.stdout.trim().split("\n").at(-1));
function ok(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  assert.equal(result.status, 0, `${command} ${args.join(" ")}: ${result.stderr}`);
  return result;
}

function signingLab() {
  const base = mkdtempSync(join(tmpdir(), "backup-signing-"));
  const keys = join(base, "keys");
  mkdirSync(keys);
  for (const name of ["founder", "deputy", "stranger"]) {
    ok("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      `throwaway-${name}`,
      "-f",
      join(keys, name),
    ]);
  }
  const signer = (name) =>
    `${name}@test namespaces="${NAMESPACE}" ${readFileSync(join(keys, `${name}.pub`), "utf8")
      .split(" ")
      .slice(0, 2)
      .join(" ")}`;
  const allowed = join(base, "allowed_signers");
  writeFileSync(allowed, `# throwaway test keys\n${signer("founder")}\n\n${signer("deputy")}\n`);
  // Stubs for every tool that decrypts or touches a database: each call is recorded (the order
  // proof). The age stub can print a canned manifest.
  const stubs = join(base, "stubs");
  mkdirSync(stubs);
  const calls = join(base, "calls.log");
  for (const tool of ["psql", "pg_restore", "pg_dump", "age"]) {
    const body = [
      "#!/usr/bin/env bash",
      `printf '%s\\n' "${tool} $*" >>"${calls}"`,
      tool === "age" ? '[ -z "${STUB_AGE_OUTPUT:-}" ] || { cat "$STUB_AGE_OUTPUT"; exit 0; }' : "",
      "exit 1",
      "",
    ];
    writeFileSync(join(stubs, tool), body.join("\n"), { mode: 0o755 });
  }
  const identity = join(base, "identity.txt");
  writeFileSync(identity, "placeholder, not an age identity\n");
  let sets = 0;
  return {
    base,
    allowed,
    calls,
    identity,
    stubs,
    key: (name) => join(keys, name),
    // A set sealed exactly as backup.sh seals it (seal_backup_set in lib/common.sh).
    makeSet(setId, { kyc = true } = {}) {
      const dir = join(base, `sets-${++sets}`, setId);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "db.dump.age"), `encrypted dump ${setId} ${sets}\n`);
      writeFileSync(join(dir, "manifest.json.age"), `encrypted manifest ${setId} ${sets}\n`);
      if (kyc) writeFileSync(join(dir, "kyc.tar.age"), `encrypted kyc ${setId} ${sets}\n`);
      ok("bash", [
        "-c",
        'set -euo pipefail; source "$1"; seal_backup_set "$2" "$3"',
        "seal",
        script("lib/common.sh"),
        dir,
        setId,
      ]);
      return dir;
    },
  };
}
function sign(lab, dir, keyName, { content, namespace = NAMESPACE } = {}) {
  const result = ok("ssh-keygen", ["-Y", "sign", "-f", lab.key(keyName), "-n", namespace], {
    input: content ?? readFileSync(join(dir, "SHA256SUMS")),
  });
  writeFileSync(join(dir, "SHA256SUMS.sig"), result.stdout);
  return dir;
}
// Recomputes SHA256SUMS from the files it already lists (a list an attacker could write).
function relist(dir) {
  const names = readFileSync(join(dir, "SHA256SUMS"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(66));
  writeFileSync(
    join(dir, "SHA256SUMS"),
    names.map((name) => `${sha256(readFileSync(join(dir, name)))}  ${name}\n`).join(""),
  );
  return dir;
}
function restoreSet(lab, dir, { allowed = lab.allowed, env = {}, verifyOnly = false } = {}) {
  rmSync(lab.calls, { force: true });
  const mode = verifyOnly
    ? ["--verify-only"]
    : ["--identity", lab.identity, "--target-url", "postgresql://u:secret@restore-host/empty"];
  const signers = allowed === null ? [] : ["--allowed-signers", allowed];
  const result = run("restore.sh", ["--backup-dir", dir, ...mode, ...signers], {
    PATH: `${lab.stubs}:${process.env.PATH}`,
    ...env,
  });
  return { result, calls: existsSync(lab.calls) ? readFileSync(lab.calls, "utf8") : "" };
}
function refused({ result, calls }, code, event, label) {
  assert.equal(result.status, code, `${label}: ${result.stderr}`);
  assert.equal(lastLog(result).event, event, label);
  assert.equal(calls, "", `${label}: nothing may be decrypted or restored, got: ${calls}`);
  assert.ok(
    !`${result.stdout}${result.stderr}`.includes("secret"),
    `${label}: no credential logged`,
  );
}

test("D-02: a set signed by either trusted key verifies (--verify-only), with nothing decrypted or restored", () => {
  const lab = signingLab();
  try {
    for (const signer of ["founder", "deputy"]) {
      const { result, calls } = restoreSet(lab, sign(lab, lab.makeSet(SET), signer), {
        verifyOnly: true,
      });
      assert.equal(result.status, 0, result.stderr);
      const verified = lastStdoutLog(result);
      assert.equal(verified.event, "restore.set_verified");
      assert.equal(verified.id, SET);
      assert.equal(verified.signer, `${signer}@test`);
      assert.equal(calls, "");
    }
    const withoutKyc = sign(lab, lab.makeSet(SET, { kyc: false }), "founder");
    assert.equal(restoreSet(lab, withoutKyc, { verifyOnly: true }).result.status, 0);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: restore.sh refuses an unsigned or wrongly signed set (exit 5) before any decrypt or database access", () => {
  const lab = signingLab();
  try {
    refused(restoreSet(lab, lab.makeSet(SET)), 5, "restore.set_unsigned", "unsigned");
    const signed = sign(lab, lab.makeSet(SET), "founder");
    const empty = join(lab.base, "no_signers");
    writeFileSync(empty, "# no keys yet\n\n");
    refused(
      restoreSet(lab, signed, { allowed: empty }),
      5,
      "restore.no_trusted_signers",
      "empty allowed_signers",
    );
    refused(
      restoreSet(lab, signed, { allowed: join(lab.base, "absent") }),
      5,
      "restore.no_trusted_signers",
      "missing allowed_signers",
    );
    refused(
      restoreSet(lab, sign(lab, lab.makeSet(SET), "stranger")),
      5,
      "restore.signature_invalid",
      "signature by an untrusted key",
    );
    refused(
      restoreSet(lab, sign(lab, lab.makeSet(SET), "founder", { namespace: "file" })),
      5,
      "restore.signature_invalid",
      "signature in another namespace",
    );
    // One base64 character of the signature blob changed.
    const altered = sign(lab, lab.makeSet(SET), "founder");
    const armour = readFileSync(join(altered, "SHA256SUMS.sig"), "utf8").split("\n");
    const row = armour.length - 4;
    const at = Math.floor(armour[row].length / 2);
    armour[row] =
      armour[row].slice(0, at) + (armour[row][at] === "A" ? "B" : "A") + armour[row].slice(at + 1);
    writeFileSync(join(altered, "SHA256SUMS.sig"), armour.join("\n"));
    refused(restoreSet(lab, altered), 5, "restore.signature_invalid", "altered signature");
    // A genuine signature of different content (another set's list) moved onto this set.
    const other = lab.makeSet(OLDER);
    const moved = sign(lab, lab.makeSet(SET), "founder", {
      content: readFileSync(join(other, "SHA256SUMS")),
    });
    refused(
      restoreSet(lab, moved),
      5,
      "restore.signature_invalid",
      "signature over different content",
    );
    // The attack D-02 removes: swap an artifact and recompute SHA256SUMS (all the server can do).
    const forged = sign(lab, lab.makeSet(SET), "founder");
    writeFileSync(join(forged, "db.dump.age"), "forged dump\n");
    refused(
      restoreSet(lab, relist(forged)),
      5,
      "restore.signature_invalid",
      "re-hashed forged set",
    );
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: restore.sh refuses a malformed list, an extra or missing file and a set id mismatch (exit 5), even when signed", () => {
  const lab = signingLab();
  try {
    const malformed = {
      "path outside the set": (dir) =>
        `${sha256(readFileSync(join(dir, "db.dump.age")))}  ../db.dump.age\n`,
      "duplicate entry": (dir, list) => list + list.split("\n")[0] + "\n",
      "binary-mode marker": (dir, list) => list.replace("  db.dump.age", " *db.dump.age"),
      "unknown artifact": (dir, list) => list + `${sha256("x")}  notes.txt\n`,
      "SET_ID not listed": (dir, list) =>
        list
          .split("\n")
          .filter((line) => !line.endsWith("  SET_ID"))
          .join("\n"),
      "short hash": (dir, list) => list.replace(/^[0-9a-f]{64}/, "abc123"),
      "carriage returns": (dir, list) => list.replace(/\n/g, "\r\n"),
      "no final newline": (dir, list) => list.trimEnd(),
      "empty list": () => "",
    };
    for (const [label, rewrite] of Object.entries(malformed)) {
      const dir = lab.makeSet(SET);
      if (label === "unknown artifact") writeFileSync(join(dir, "notes.txt"), "x");
      writeFileSync(
        join(dir, "SHA256SUMS"),
        rewrite(dir, readFileSync(join(dir, "SHA256SUMS"), "utf8")),
      );
      refused(restoreSet(lab, sign(lab, dir, "founder")), 5, "restore.set_malformed", label);
    }
    const changes = {
      "extra file": (dir) => writeFileSync(join(dir, "notes.txt"), "x"),
      "hidden extra file": (dir) => writeFileSync(join(dir, ".partial"), "x"),
      "extra directory": (dir) => mkdirSync(join(dir, "nested")),
      "missing listed file": (dir) => unlinkSync(join(dir, "kyc.tar.age")),
      "symlinked artifact": (dir) => {
        const copy = join(dirname(dir), "outside.age");
        cpSync(join(dir, "db.dump.age"), copy);
        unlinkSync(join(dir, "db.dump.age"));
        symlinkSync(copy, join(dir, "db.dump.age"));
      },
    };
    for (const [label, change] of Object.entries(changes)) {
      const dir = sign(lab, lab.makeSet(SET), "founder");
      change(dir);
      refused(restoreSet(lab, dir), 5, "restore.set_files_mismatch", label);
    }
    // A genuine, correctly signed set presented under another set's name.
    const genuine = sign(lab, lab.makeSet(OLDER), "founder");
    const renamed = join(dirname(genuine), "renamed", SET);
    mkdirSync(dirname(renamed));
    renameSync(genuine, renamed);
    refused(
      restoreSet(lab, renamed),
      5,
      "restore.set_id_mismatch",
      "SET_ID differs from the directory",
    );
    // SET_ID must be exactly one valid id line, even when listed and signed.
    const twoLines = lab.makeSet(SET);
    writeFileSync(join(twoLines, "SET_ID"), `${SET}\n${OLDER}\n`);
    refused(
      restoreSet(lab, sign(lab, relist(twoLines), "founder")),
      5,
      "restore.set_id_mismatch",
      "SET_ID with two lines",
    );
    // The encrypted manifest must carry the same id: checked right after it is decrypted and
    // before the database is contacted.
    const manifest = join(lab.base, "manifest.json");
    writeFileSync(
      manifest,
      JSON.stringify({
        format: 1,
        id: OLDER,
        createdAt: "2026-11-14T02:30:00Z",
        source: { target: "db:5432/prop_venturas" },
        tables: {},
        checksums: {},
        kyc: { present: false, count: 0, files: [] },
      }),
    );
    const outcome = restoreSet(lab, sign(lab, lab.makeSet(SET), "founder"), {
      env: { STUB_AGE_OUTPUT: manifest },
    });
    assert.equal(outcome.result.status, 5, outcome.result.stderr);
    assert.equal(lastLog(outcome.result).event, "restore.set_id_mismatch");
    assert.match(outcome.calls, /^age -d /);
    assert.doesNotMatch(outcome.calls, /psql|pg_restore/);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: a hash mismatch in a correctly signed set still exits 3, before any decrypt", () => {
  const lab = signingLab();
  try {
    const tampered = sign(lab, lab.makeSet(SET), "founder");
    writeFileSync(join(tampered, "db.dump.age"), "flipped\n");
    refused(restoreSet(lab, tampered), 3, "restore.artifact_checksum_mismatch", "tampered dump");
    const edited = sign(lab, lab.makeSet(SET), "founder");
    writeFileSync(join(edited, "SET_ID"), `${OLDER}\n`);
    refused(
      restoreSet(lab, edited),
      3,
      "restore.artifact_checksum_mismatch",
      "SET_ID edited after signing",
    );
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: order-proof control: a verified set does reach the decrypt step (the stubs are on PATH)", () => {
  const lab = signingLab();
  try {
    const { result, calls } = restoreSet(lab, sign(lab, lab.makeSet(SET), "deputy"));
    assert.equal(result.status, 3, result.stderr);
    assert.equal(lastLog(result).event, "restore.decrypt_failed");
    assert.match(calls, /^age -d -i /);
    assert.doesNotMatch(calls, /psql|pg_restore/);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: the committed allowed_signers holds no key yet, so every restore refuses until the founder adds one", () => {
  // Update this test in the same change that commits the founder's two PUBLIC keys (D-83).
  const committed = readFileSync(script("allowed_signers"), "utf8");
  const entries = committed
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"));
  assert.deepEqual(entries, []);
  assert.doesNotMatch(committed, /PRIVATE KEY/);
  const lab = signingLab();
  try {
    refused(
      restoreSet(lab, sign(lab, lab.makeSet(SET), "founder"), { allowed: null, verifyOnly: true }),
      5,
      "restore.no_trusted_signers",
      "committed allowed_signers",
    );
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

function signSet(lab, dir, { key = "founder", log = join(lab.base, "signing.log") } = {}) {
  return run("sign-set.sh", ["--backup-dir", dir, "--key", lab.key(key), "--log", log], {});
}

test("D-02: sign-set.sh checks a sealed set, signs it, logs it, and restore.sh accepts the signature", () => {
  const lab = signingLab();
  try {
    const log = join(lab.base, "state", "signing.log");
    const first = lab.makeSet(OLDER);
    const result = signSet(lab, first, { log });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(lastStdoutLog(result).event, "sign.completed");
    assert.doesNotMatch(`${result.stdout}${result.stderr}`, /PRIVATE KEY/);
    const entries = readFileSync(log, "utf8").trim().split("\n");
    assert.equal(entries.length, 1);
    const listHash = sha256(readFileSync(join(first, "SHA256SUMS")));
    assert.match(
      entries[0],
      new RegExp(`^${OLDER} ${listHash} \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z SHA256:\\S+$`),
    );
    assert.equal(restoreSet(lab, first, { verifyOnly: true }).result.status, 0);
    // The next day's set, signed by the second key holder into the same log.
    const next = lab.makeSet(SET);
    assert.equal(signSet(lab, next, { key: "deputy", log }).status, 0);
    assert.equal(restoreSet(lab, next, { verifyOnly: true }).result.status, 0);
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2);
    // backup.sh seals its sets with the helper these tests use.
    assert.match(readFileSync(script("backup.sh"), "utf8"), /seal_backup_set "\$work" "\$id"/);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: sign-set.sh refuses a bad set, an id mismatch, an already signed set and an id not newer than its log", () => {
  const lab = signingLab();
  try {
    const log = join(lab.base, "signing.log");
    const refuse = (dir, code, event, label, options = {}) => {
      const result = signSet(lab, dir, { log, ...options });
      assert.equal(result.status, code, `${label}: ${result.stderr}`);
      assert.equal(lastLog(result).event, event, label);
      return result;
    };
    const unsigned = (dir, label) =>
      assert.ok(!existsSync(join(dir, "SHA256SUMS.sig")), `${label}: no signature`);

    const extra = lab.makeSet(SET);
    writeFileSync(join(extra, "notes.txt"), "x");
    refuse(extra, 5, "sign.set_files_mismatch", "extra file");
    unsigned(extra, "extra file");
    const tampered = lab.makeSet(SET);
    writeFileSync(join(tampered, "db.dump.age"), "flipped\n");
    refuse(tampered, 3, "sign.artifact_checksum_mismatch", "hash mismatch");
    unsigned(tampered, "hash mismatch");
    const malformed = lab.makeSet(SET);
    writeFileSync(join(malformed, "SHA256SUMS"), `${sha256("x")}  ../etc/passwd\n`);
    refuse(malformed, 5, "sign.set_malformed", "malformed list");
    unsigned(malformed, "malformed list");
    const genuine = lab.makeSet(OLDER);
    const renamed = join(dirname(genuine), "renamed", SET);
    mkdirSync(dirname(renamed));
    renameSync(genuine, renamed);
    refuse(renamed, 5, "sign.set_id_mismatch", "id differs from the directory");
    unsigned(renamed, "id mismatch");
    assert.ok(!existsSync(log), "no refusal writes the signing log");

    const good = lab.makeSet(SET);
    assert.equal(signSet(lab, good, { log }).status, 0);
    const signature = readFileSync(join(good, "SHA256SUMS.sig"), "utf8");
    refuse(good, 5, "sign.already_signed", "already signed");
    assert.equal(
      readFileSync(join(good, "SHA256SUMS.sig"), "utf8"),
      signature,
      "signature untouched",
    );
    const older = lab.makeSet(OLDER);
    refuse(older, 5, "sign.not_newer", "older id than the newest signed");
    unsigned(older, "older id");
    const replay = lab.makeSet(SET);
    refuse(replay, 5, "sign.not_newer", "same id signed again");
    unsigned(replay, "same id");
    assert.equal(
      readFileSync(log, "utf8").trim().split("\n").length,
      1,
      "refusals add no log line",
    );

    const badLog = join(lab.base, "bad.log");
    writeFileSync(badLog, "not a signing log line\n");
    refuse(lab.makeSet(SET), 5, "sign.log_invalid", "malformed signing log", { log: badLog });
    refuse(lab.makeSet(SET), 64, "sign.usage", "missing key", { key: "absent" });
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

// --- D-02 review fixes: symlinked set directory, unlistable directory, list read once, a signer
// clock check, and an all-or-nothing, locked signing step.
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
const realTool = (name) => ok("bash", ["-c", `command -v ${name}`]).stdout.trim();

test("D-02: a set directory that is itself a symlink is refused (exit 5) by restore.sh and sign-set.sh", () => {
  const lab = signingLab();
  try {
    // A signed set that also holds an extra script and a symlinked artifact, reached through a
    // symlink named after the id: find must not be fooled into seeing an empty directory.
    const real = sign(lab, lab.makeSet(SET), "founder");
    writeFileSync(join(real, "evil.sh"), "echo pwned\n");
    const outside = join(lab.base, "outside-manifest.age");
    cpSync(join(real, "manifest.json.age"), outside);
    unlinkSync(join(real, "manifest.json.age"));
    symlinkSync(outside, join(real, "manifest.json.age"));
    const link = join(lab.base, "links", SET);
    mkdirSync(dirname(link));
    symlinkSync(real, link);
    refused(
      restoreSet(lab, link, { verifyOnly: true }),
      5,
      "restore.set_files_mismatch",
      "symlinked set directory",
    );
    refused(
      restoreSet(lab, `${link}/`, { verifyOnly: true }),
      5,
      "restore.set_files_mismatch",
      "symlinked set directory with a trailing slash",
    );
    // sign-set.sh: a clean, unsigned set reached through a symlink is not signed either.
    const clean = lab.makeSet(SET);
    const cleanLink = join(lab.base, "clean-links", SET);
    mkdirSync(dirname(cleanLink));
    symlinkSync(clean, cleanLink);
    const log = join(lab.base, "signing.log");
    const result = signSet(lab, cleanLink, { log });
    assert.equal(result.status, 5, result.stderr);
    assert.equal(lastLog(result).event, "sign.set_files_mismatch");
    assert.ok(!existsSync(join(clean, "SHA256SUMS.sig")), "no signature through a symlink");
    assert.ok(!existsSync(log), "no log line");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: sign-set.sh refuses a set id more than one hour ahead of its clock (exit 5) and keeps signing normal sets", () => {
  const lab = signingLab();
  try {
    const log = join(lab.base, "signing.log");
    assert.equal(signSet(lab, lab.makeSet(OLDER), { log }).status, 0);
    const before = readFileSync(log, "utf8");
    for (const [label, setId] of [
      ["far future id", "99991231T235959Z"],
      ["two hours ahead", id(new Date(Date.now() + 2 * 3_600_000))],
    ]) {
      const dir = lab.makeSet(setId);
      const result = signSet(lab, dir, { log });
      assert.equal(result.status, 5, `${label}: ${result.stderr}`);
      assert.equal(lastLog(result).event, "sign.id_in_future", label);
      assert.ok(!existsSync(join(dir, "SHA256SUMS.sig")), `${label}: not signed`);
      assert.equal(readFileSync(log, "utf8"), before, `${label}: the log is unchanged`);
    }
    // A normal set still signs afterwards, and so does one within the hour of clock skew.
    assert.equal(signSet(lab, lab.makeSet(SET), { log }).status, 0);
    const soon = lab.makeSet(id(new Date(Date.now() + 30 * 60_000)));
    const result = signSet(lab, soon, { log });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 3);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test(
  "D-02: a set directory that cannot be listed is refused (exit 5), not treated as empty",
  {
    skip: isRoot ? "root ignores directory modes" : false,
  },
  () => {
    const lab = signingLab();
    const locked = [];
    try {
      const restoreDir = sign(lab, lab.makeSet(SET), "founder");
      writeFileSync(join(restoreDir, "evil.sh"), "echo pwned\n");
      chmodSync(restoreDir, 0o300);
      locked.push(restoreDir);
      refused(
        restoreSet(lab, restoreDir, { verifyOnly: true }),
        5,
        "restore.set_files_mismatch",
        "unlistable set directory",
      );
      const signDir = lab.makeSet(SET);
      writeFileSync(join(signDir, "evil.sh"), "echo pwned\n");
      chmodSync(signDir, 0o300);
      locked.push(signDir);
      const result = signSet(lab, signDir, { log: join(lab.base, "signing.log") });
      assert.equal(result.status, 5, result.stderr);
      assert.equal(lastLog(result).event, "sign.set_files_mismatch");
      chmodSync(signDir, 0o700);
      assert.ok(!existsSync(join(signDir, "SHA256SUMS.sig")), "not signed");
    } finally {
      for (const dir of locked) chmodSync(dir, 0o700);
      rmSync(lab.base, { recursive: true, force: true });
    }
  },
);

test("D-02: SHA256SUMS is read once into a private copy: a list swapped after the signature check is not used", () => {
  const lab = signingLab();
  try {
    // An ssh-keygen wrapper that, right after a successful -Y verify, swaps the dump and writes a
    // matching (unsigned) SHA256SUMS into the set: the race a second read of the list would lose.
    const swap = join(lab.base, "swap-bin");
    mkdirSync(swap);
    writeFileSync(
      join(swap, "ssh-keygen"),
      [
        "#!/usr/bin/env bash",
        `"${realTool("ssh-keygen")}" "$@"; status=$?`,
        'if [ "$status" = 0 ] && [ "$1 $2" = "-Y verify" ]; then',
        '  printf "forged dump\\n" >"$SWAP_DIR/db.dump.age"',
        '  (cd "$SWAP_DIR" && sha256sum db.dump.age kyc.tar.age manifest.json.age SET_ID >SHA256SUMS)',
        "fi",
        'exit "$status"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const temp = join(lab.base, "tmp");
    mkdirSync(temp);
    const dir = sign(lab, lab.makeSet(SET), "founder");
    refused(
      restoreSet(lab, dir, {
        verifyOnly: true,
        env: { PATH: `${swap}:${lab.stubs}:${process.env.PATH}`, SWAP_DIR: dir, TMPDIR: temp },
      }),
      3,
      "restore.artifact_checksum_mismatch",
      "list swapped after the signature check",
    );
    // The private copy is removed on every exit path: a refusal, a verified set, a signing run.
    assert.equal(
      restoreSet(lab, sign(lab, lab.makeSet(SET), "founder"), {
        verifyOnly: true,
        env: { TMPDIR: temp },
      }).result.status,
      0,
    );
    assert.equal(
      restoreSet(lab, lab.makeSet(SET), { verifyOnly: true, env: { TMPDIR: temp } }).result.status,
      5,
    );
    const signed = run(
      "sign-set.sh",
      [
        "--backup-dir",
        lab.makeSet(SET),
        "--key",
        lab.key("founder"),
        "--log",
        join(lab.base, "signing.log"),
      ],
      { TMPDIR: temp },
    );
    assert.equal(signed.status, 0, signed.stderr);
    assert.deepEqual(readdirSync(temp), [], "no temporary copy is left behind");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: sign-set.sh holds a lock and is all-or-nothing: busy, a signature that appears late, a log that cannot be written", () => {
  const lab = signingLab();
  try {
    const log = join(lab.base, "signing.log");
    // Another run holds the lock on the signing log: refused, nothing written.
    const busy = lab.makeSet(SET);
    const held = spawnSync(
      "bash",
      [
        "-c",
        'exec 9>>"$1.lock"; flock -n 9 || exit 99; exec bash "$2" --backup-dir "$3" --key "$4" --log "$1"',
        "hold",
        log,
        script("sign-set.sh"),
        busy,
        lab.key("founder"),
      ],
      { env: { PATH: process.env.PATH, HOME: tmpdir() }, encoding: "utf8", timeout: 20_000 },
    );
    assert.equal(held.status, 5, held.stderr);
    assert.equal(lastLog(held).event, "sign.busy");
    assert.ok(!existsSync(join(busy, "SHA256SUMS.sig")), "busy: not signed");
    assert.ok(!existsSync(log), "busy: no log line");

    // A signature that appears after the "already signed" check is never overwritten.
    const late = join(lab.base, "late-bin");
    mkdirSync(late);
    writeFileSync(
      join(late, "ssh-keygen"),
      [
        "#!/usr/bin/env bash",
        `"${realTool("ssh-keygen")}" "$@"; status=$?`,
        'if [ "$1 $2" = "-Y sign" ]; then printf "foreign\\n" >"$LATE_DIR/SHA256SUMS.sig"; fi',
        'exit "$status"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const raced = lab.makeSet(SET);
    const result = run(
      "sign-set.sh",
      ["--backup-dir", raced, "--key", lab.key("founder"), "--log", log],
      { PATH: `${late}:${process.env.PATH}`, LATE_DIR: raced },
    );
    assert.equal(result.status, 5, result.stderr);
    assert.equal(lastLog(result).event, "sign.already_signed");
    assert.equal(readFileSync(join(raced, "SHA256SUMS.sig"), "utf8"), "foreign\n", "untouched");
    assert.ok(!existsSync(log), "late signature: no log line");

    // The log line cannot be written: the signature just written is rolled back, so the set can
    // be signed again once the log is fixed.
    if (!isRoot) {
      assert.equal(signSet(lab, lab.makeSet(OLDER), { log }).status, 0);
      const before = readFileSync(log, "utf8");
      chmodSync(log, 0o444);
      const target = lab.makeSet(SET);
      const failed = signSet(lab, target, { log });
      chmodSync(log, 0o600);
      assert.equal(failed.status, 1, failed.stderr);
      assert.equal(lastLog(failed).event, "sign.failed");
      assert.ok(!existsSync(join(target, "SHA256SUMS.sig")), "rolled back: not signed");
      assert.equal(readFileSync(log, "utf8"), before, "log unchanged");
      assert.equal(signSet(lab, target, { log }).status, 0, "the same set signs after the fix");
    }
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-02: without flock, sign-set.sh falls back to an atomic mkdir lock", () => {
  const lab = signingLab();
  try {
    // A PATH with every tool except flock (as on a stock macOS laptop).
    const bin = join(lab.base, "no-flock-bin");
    mkdirSync(bin);
    for (const name of readdirSync("/usr/bin")) {
      if (name !== "flock") symlinkSync(join("/usr/bin", name), join(bin, name));
    }
    const log = join(lab.base, "signing.log");
    const env = { PATH: bin };
    const sign = (dir) =>
      run("sign-set.sh", ["--backup-dir", dir, "--key", lab.key("founder"), "--log", log], env);
    mkdirSync(`${log}.lock.d`);
    const busy = lab.makeSet(SET);
    const refusedRun = sign(busy);
    assert.equal(refusedRun.status, 5, refusedRun.stderr);
    assert.equal(lastLog(refusedRun).event, "sign.busy");
    assert.ok(!existsSync(join(busy, "SHA256SUMS.sig")), "busy: not signed");
    rmSync(`${log}.lock.d`, { recursive: true });
    const signed = sign(lab.makeSet(SET));
    assert.equal(signed.status, 0, signed.stderr);
    assert.ok(!existsSync(`${log}.lock.d`), "the lock directory is removed after the run");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});
