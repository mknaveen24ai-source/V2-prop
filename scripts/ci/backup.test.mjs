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
import test, { after } from "node:test";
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

function run(file, args, env, timeout = 20_000) {
  return spawnSync("bash", [script(file), ...args], {
    env: { PATH: process.env.PATH, HOME: tmpdir(), ...env },
    encoding: "utf8",
    timeout,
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

// ---------------------------------------------------------------------------------------------
// BACKUP-LOCK-RETENTION (D-85): every offsite set is locked for 35 days (B2 object lock), the
// server never deletes an offsite set, and a key holder prunes offsite sets OFF the server with
// prune-remote.sh (7 daily / 4 weekly / 12 monthly, never younger than the lock, never the newest
// set, dry run unless --delete). `rclone`, `psql`, `pg_dump`, `age` and `date -u +%s` are stubs on
// PATH: no bucket, no database and no credential is used. The behaviour of a real locked bucket is
// proven at row DR-DRILL, not here.
const DAY = 86_400;
const NOW = Date.UTC(2026, 10, 16, 12, 0, 0) / 1000; // what the stubbed `date -u +%s` prints
const REMOTE = "b2:prop-venturas-backups/sets";
const DESTRUCTIVE = /^rclone (purge|delete|deletefile|rmdir|rmdirs|cleanup)\b/m;
const idAt = (epochSeconds) => id(new Date(epochSeconds * 1000));
const epochOf = (value) =>
  Date.parse(
    value.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z"),
  ) / 1000;
const events = (text) =>
  text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
const dirs = (ids) => ids.map((value) => `${value}/`);
// 90 daily sets (three month ends), the newest on 2026-11-15 02:30, the day before NOW. Every
// prune run downloads and verifies each listed set, so the fleet is kept small.
const FLEET = dailySets(90, Date.UTC(2026, 7, 18, 2, 30));

// Review finding 1: only sets that a trusted key signed take part in the 7/4/12 rule. One
// throwaway key pair ("founder" trusted, "stranger" not) signs the stub remote's sets; the three
// small files of a signed set are cached per id. Only SET_ID, SHA256SUMS and SHA256SUMS.sig exist
// on the stub remote: the prune script downloads nothing else.
let pruneSigning = null;
function pruneSigner() {
  if (pruneSigning) return pruneSigning;
  const base = mkdtempSync(join(tmpdir(), "backup-prune-keys-"));
  for (const name of ["founder", "stranger"]) {
    ok("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      `throwaway-${name}`,
      "-f",
      join(base, name),
    ]);
  }
  const publicKey = readFileSync(join(base, "founder.pub"), "utf8")
    .split(" ")
    .slice(0, 2)
    .join(" ");
  const allowed = join(base, "allowed_signers");
  writeFileSync(allowed, `founder@test namespaces="${NAMESPACE}" ${publicKey}\n`);
  pruneSigning = { base, allowed, key: (name) => join(base, name), cache: new Map() };
  return pruneSigning;
}
after(() => {
  if (pruneSigning) rmSync(pruneSigning.base, { recursive: true, force: true });
});
// The three files of a set as seal_backup_set and sign-set.sh write them. `listedId` is the id
// whose SET_ID hash the list carries (another id = a signed list that does not match SET_ID).
function setFiles(setId, { key = "founder", listedId = setId } = {}) {
  const signer = pruneSigner();
  const cacheable = key === "founder" && listedId === setId;
  if (cacheable && signer.cache.has(setId)) return signer.cache.get(setId);
  const sums =
    `${sha256(`encrypted dump ${setId}\n`)}  db.dump.age\n` +
    `${sha256(`encrypted manifest ${setId}\n`)}  manifest.json.age\n` +
    `${sha256(`${listedId}\n`)}  SET_ID\n`;
  const sig = ok("ssh-keygen", ["-Y", "sign", "-f", signer.key(key), "-n", NAMESPACE], {
    input: sums,
  }).stdout;
  const files = { SET_ID: `${setId}\n`, SHA256SUMS: sums, "SHA256SUMS.sig": sig };
  if (cacheable) signer.cache.set(setId, files);
  return files;
}
// What a folder on the stub remote holds. "signed" = a real signed set; the others are what a
// stolen server key or a partial upload can leave behind (none of them verifies):
//   empty    a partial upload: one artifact, no SET_ID, no list
//   unsigned SET_ID and SHA256SUMS without SHA256SUMS.sig
//   stranger signed by a key that allowed_signers does not list
//   replay   a real signed set's three files copied under another id (SET_ID differs from the name)
//   badsum   signed by the trusted key, but the list's SET_ID line is for another id
function setFolder(setId, kind) {
  switch (kind) {
    case "signed":
      return setFiles(setId);
    case "empty":
      return { "db.dump.age": "partial upload\n" };
    case "unsigned": {
      const { SET_ID, SHA256SUMS } = setFiles(setId);
      return { SET_ID, SHA256SUMS };
    }
    case "stranger":
      return setFiles(setId, { key: "stranger" });
    case "replay":
      return setFiles(FLEET[0]);
    case "badsum":
      return setFiles(setId, { listedId: FLEET[0] });
    default:
      throw new Error(`unknown set folder kind ${kind}`);
  }
}

function remoteLab({ listing = dirs(FLEET), after = null, kinds = {} } = {}) {
  const base = mkdtempSync(join(tmpdir(), "backup-remote-"));
  const stubs = join(base, "stubs");
  mkdirSync(stubs);
  const calls = join(base, "calls.log");
  const write = (name, lines) =>
    writeFileSync(join(stubs, name), [...lines, ""].join("\n"), { mode: 0o755 });
  const listingFile = join(base, "listing");
  writeFileSync(listingFile, listing.map((line) => `${line}\n`).join(""));
  let afterFile = "";
  if (after) {
    afterFile = join(base, "listing-after");
    writeFileSync(afterFile, after.map((line) => `${line}\n`).join(""));
  }
  // The remote's set folders: every well-formed id in the listing is a signed set unless `kinds`
  // names another kind for it.
  const sets = join(base, "remote-sets");
  for (const entry of new Set([...listing, ...(after ?? [])])) {
    const setId = entry.replace(/\/$/, "");
    if (!/^\d{8}T\d{6}Z$/.test(setId)) continue;
    mkdirSync(join(sets, setId), { recursive: true });
    for (const [name, content] of Object.entries(setFolder(setId, kinds[setId] ?? "signed"))) {
      writeFileSync(join(sets, setId, name), content);
    }
  }
  // rclone: every call is recorded. `lsf` prints the listing (the second and later listings print
  // STUB_LISTING_AFTER when set); `copy --include ...` copies the named files of one remote set
  // folder (STUB_SETS/<id>); `listremotes --long` prints "name: type" lines (STUB_REMOTES, default
  // the b2 remote of REMOTE); a destructive call fails like a locked object when its arguments
  // contain STUB_LOCKED, or always with STUB_LOCKED=all.
  write("rclone", [
    "#!/usr/bin/env bash",
    `printf 'rclone %s\\n' "$*" >>"${calls}"`,
    "case $1 in",
    "  lsf)",
    '    [ -z "${STUB_LSF_FAIL:-}" ] || { echo "ERROR : listing failed" >&2; exit 3; }',
    `    if [ "$(grep -c '^rclone lsf' "${calls}")" -gt 1 ] && [ -n "\${STUB_LISTING_AFTER:-}" ]; then`,
    '      cat "$STUB_LISTING_AFTER"',
    "    else",
    '      cat "$STUB_LISTING"',
    "    fi ;;",
    "  listremotes)",
    '    [ -z "${STUB_LISTREMOTES_FAIL:-}" ] || { echo "ERROR : config failed" >&2; exit 1; }',
    "    printf '%s\\n' \"${STUB_REMOTES:-b2:      b2}\" ;;",
    "  copy)",
    '    [[ " $* " == *" --include "* ]] || exit 0',
    "    positional=() skip=0",
    '    for arg in "${@:2}"; do',
    '      if [ "$skip" = 1 ]; then skip=0; continue; fi',
    '      case $arg in --include) skip=1 ;; --*) ;; *) positional+=("$arg") ;; esac',
    "    done",
    "    set_id=${positional[0]##*/}",
    '    [ "${STUB_COPY_FAIL:-}" != "$set_id" ] || { echo "ERROR : copy failed" >&2; exit 1; }',
    '    mkdir -p "${positional[1]}"',
    "    for name in SET_ID SHA256SUMS SHA256SUMS.sig; do",
    '      [ ! -e "$STUB_SETS/$set_id/$name" ] || cp "$STUB_SETS/$set_id/$name" "${positional[1]}/$name"',
    "    done ;;",
    "  check) ;;",
    "  purge | delete | deletefile | rmdir | rmdirs | cleanup)",
    '    if [ "${STUB_LOCKED:-}" = all ] || { [ -n "${STUB_LOCKED:-}" ] && [[ $* == *"$STUB_LOCKED"* ]]; }; then',
    '      echo "ERROR : $*: access_denied: file is locked by object lock" >&2',
    "      exit 1",
    "    fi ;;",
    '  *) echo "unexpected rclone call: $*" >&2; exit 2 ;;',
    "esac",
  ]);
  write("date", [
    "#!/usr/bin/env bash",
    `if [ "$*" = "-u +%s" ]; then echo ${NOW}; exit 0; fi`,
    `exec ${realTool("date")} "$@"`,
  ]);
  return { base, stubs, calls, write, listingFile, afterFile, sets };
}
function prune(lab, args = [], env = {}) {
  rmSync(lab.calls, { force: true });
  const signers = args.includes("--allowed-signers")
    ? []
    : ["--allowed-signers", pruneSigner().allowed];
  const result = run(
    "prune-remote.sh",
    [...signers, ...args],
    {
      PATH: `${lab.stubs}:${process.env.PATH}`,
      BACKUP_REMOTE: REMOTE,
      RCLONE_CONFIG_B2_KEY: "secret-application-key",
      STUB_LISTING: lab.listingFile,
      STUB_SETS: lab.sets,
      ...(lab.afterFile ? { STUB_LISTING_AFTER: lab.afterFile } : {}),
      ...env,
    },
    120_000,
  );
  const calls = existsSync(lab.calls) ? readFileSync(lab.calls, "utf8") : "";
  const output = `${result.stdout}${result.stderr}`;
  assert.ok(!output.includes("secret"), "no credential is ever logged");
  return { result, calls, logs: events(result.stdout), purged: purgedIds(calls) };
}
const purgedIds = (calls) =>
  [...calls.matchAll(/^rclone purge (?:--quiet )?b2:prop-venturas-backups\/sets\/(\S+)$/gm)].map(
    (match) => match[1],
  );
// The 7/4/12 rule, minus every set younger than the 35-day lock plus one day of margin (the lock
// starts at upload time, review finding 6), minus the newest set.
function expectedDeletions(ids) {
  const newest = [...ids].sort().at(-1);
  return retention(ids, 7, 4, 12)
    .filter((value) => value !== newest && NOW - epochOf(value) >= 36 * DAY)
    .sort();
}
function refusedPrune(outcome, code, event, label) {
  assert.equal(outcome.result.status, code, `${label}: ${outcome.result.stderr}`);
  assert.equal(lastLog(outcome.result).event, event, label);
  assert.doesNotMatch(outcome.calls, DESTRUCTIVE, `${label}: nothing may be deleted`);
}

test("D-85: the server run uploads and checks but never deletes offsite sets, and still completes", () => {
  const stale = dailySets(40, Date.UTC(2025, 0, 1, 2, 30));
  const lab = remoteLab({ listing: dirs(stale) });
  try {
    // A database session that answers the snapshot protocol of backup.sh; the heartbeat insert and
    // catalog lookups succeed.
    lab.write("psql", [
      "#!/usr/bin/env bash",
      `printf 'psql %s\\n' "$*" >>"${lab.calls}"`,
      'case " $* " in',
      '  *" status="*) cat >/dev/null; exit 0 ;;',
      '  *" -c "*) echo 1; exit 0 ;;',
      "esac",
      'buffer=""',
      "while IFS= read -r line; do",
      "  if [ \"$line\" = '\\echo __END__' ]; then",
      "    case $buffer in",
      "      *pg_export_snapshot*) echo 00000003-0000001B-1 ;;",
      "      *server_version*) echo 17.2 ;;",
      "      *current_database*) echo app ;;",
      `      *jsonb_build_object*) echo '{"tables":{"public.orders":3},"checksums":{"public.orders":"abc"}}' ;;`,
      "    esac",
      '    echo __END__; buffer=""',
      "  else",
      "    buffer+=\"$line\"$'\\n'",
      "  fi",
      "done",
    ]);
    lab.write("pg_dump", ["#!/usr/bin/env bash", "echo dump"]);
    lab.write("age", ["#!/usr/bin/env bash", "cat"]);
    const staging = join(lab.base, "staging");
    mkdirSync(staging);
    // Nine old local sets: local (staging volume) retention must still rotate them as before.
    for (const value of dailySets(9, Date.UTC(2025, 0, 1, 2, 30))) mkdirSync(join(staging, value));
    const result = run("backup.sh", [], {
      PATH: `${lab.stubs}:${process.env.PATH}`,
      BACKUP_DATABASE_URL: "postgresql://backup:secret@db-host/app",
      BACKUP_AGE_RECIPIENTS: PUBLIC_KEY,
      BACKUP_STAGING_DIR: staging,
      KYC_SOURCE_DIR: join(lab.base, "no-kyc"),
      BACKUP_REMOTE: REMOTE,
      RCLONE_CONFIG: join(lab.base, "rclone.conf"),
      STUB_LISTING: lab.listingFile,
      STUB_LOCKED: "all", // every offsite object is locked: a delete would fail the run
    });
    const calls = existsSync(lab.calls) ? readFileSync(lab.calls, "utf8") : "";
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(
      calls,
      DESTRUCTIVE,
      "the server never deletes, purges or cleans the remote",
    );
    assert.match(calls, /^rclone copy --checksum --quiet /m);
    assert.match(calls, /^rclone check --one-way --quiet /m);
    const logs = events(result.stdout);
    const names = logs.map((entry) => entry.event);
    assert.ok(
      names.includes("backup.uploaded") && names.includes("backup.completed"),
      names.join(),
    );
    const notice = logs.find((entry) => entry.event === "backup.remote_retention_off");
    assert.ok(notice, "one line says offsite retention is not done by the server");
    assert.match(notice.reason, /not done by the server/);
    assert.ok(!logs.some((entry) => entry.event === "backup.rotated" && entry.where === "remote"));
    assert.ok(
      logs.some((entry) => entry.event === "backup.rotated" && entry.where === "local"),
      "local retention still rotates the staging volume",
    );
    assert.match(calls, /^psql .*status=COMPLETED/m, "the COMPLETED heartbeat is written");
    assert.doesNotMatch(calls, /status=FAILED/);
    assert.ok(existsSync(join(staging, ".last-success")));
    assert.ok(!`${result.stdout}${result.stderr}`.includes("secret"));
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh is a dry run by default: it lists what it would delete and deletes nothing", () => {
  const lab = remoteLab();
  try {
    const outcome = prune(lab);
    assert.equal(outcome.result.status, 0, outcome.result.stderr);
    assert.doesNotMatch(outcome.calls, DESTRUCTIVE);
    const would = outcome.logs.filter((entry) => entry.event === "prune.would_delete");
    const expected = expectedDeletions(FLEET);
    assert.ok(expected.length > 0);
    assert.deepEqual(would.map((entry) => entry.id).sort(), expected);
    const summary = outcome.logs.at(-1);
    assert.equal(summary.event, "prune.completed");
    assert.equal(summary.mode, "dry_run");
    assert.equal(summary.would_delete, String(expected.length));
    assert.equal(summary.deleted, "0");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh --delete removes exactly the 7/4/12 rule minus sets younger than 35 + 1 days minus the newest", () => {
  const lab = remoteLab();
  try {
    const outcome = prune(lab, ["--delete"]);
    assert.equal(outcome.result.status, 0, outcome.result.stderr);
    const expected = expectedDeletions(FLEET);
    assert.deepEqual([...outcome.purged].sort(), expected);
    // The rule alone would also delete sets that are still locked; the guard keeps them.
    const locked = retention(FLEET, 7, 4, 12).filter((value) => !expected.includes(value));
    assert.ok(locked.length > 0, "some rule-selected sets are younger than the lock");
    for (const value of locked) assert.ok(NOW - epochOf(value) < 36 * DAY, value);
    // Only the three small files of each set were downloaded, never an artifact.
    const copies = outcome.calls.split("\n").filter((line) => line.startsWith("rclone copy"));
    assert.equal(copies.length, FLEET.length, "one download per listed set");
    for (const line of copies) {
      assert.match(line, / --include \/SET_ID --include \/SHA256SUMS --include \/SHA256SUMS\.sig$/);
    }
    const deleted = outcome.logs.filter((entry) => entry.event === "prune.deleted");
    assert.deepEqual(
      deleted.map((entry) => entry.id).sort(),
      expected,
      "every deleted id is logged",
    );
    const summary = outcome.logs.at(-1);
    assert.equal(summary.event, "prune.completed");
    assert.equal(summary.mode, "delete");
    assert.equal(summary.deleted, String(expected.length));
    assert.equal(summary.kept_locked, String(locked.length));
    assert.equal(summary.listed, String(FLEET.length));
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: boundary: a set exactly 35 + 1 days old may be deleted, one a second younger may not (one day of margin)", () => {
  const exact = idAt(NOW - 36 * DAY);
  const younger = idAt(NOW - 36 * DAY + 1);
  const later = idAt(NOW - 36 * DAY + 3600); // the same day's latest set, so the rule drops both
  const recent = dailySets(10, Date.UTC(2026, 10, 6, 2, 30));
  const listing = [exact, younger, later, ...recent];
  const lab = remoteLab({ listing: dirs(listing) });
  try {
    assert.ok(retention(listing, 7, 4, 12).includes(exact));
    assert.ok(retention(listing, 7, 4, 12).includes(younger));
    const outcome = prune(lab, ["--delete"]);
    assert.equal(outcome.result.status, 0, outcome.result.stderr);
    assert.ok(
      outcome.purged.includes(exact),
      "35 + 1 days old: the lock and the margin have ended",
    );
    assert.ok(!outcome.purged.includes(younger), "one second younger: inside the margin day");
    assert.ok(
      outcome.logs.some(
        (entry) =>
          entry.event === "prune.kept" && entry.id === younger && entry.reason === "locked",
      ),
    );
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: the newest set is never deleted, whatever the rule says (guard checked directly)", () => {
  const newest = "20261115T023000Z";
  const old = "20260101T023000Z";
  const result = ok("bash", [
    "-c",
    'source "$1"; printf "%s\\n" "$2" "$3" | prune_guard "$3" "$4" "$5"',
    "guard",
    script("prune-remote.sh"),
    old,
    newest,
    String(NOW + 400 * DAY), // both sets are far older than the lock at this "now"
    String(35 * DAY),
  ]);
  assert.deepEqual(result.stdout.trim().split("\n"), [`delete ${old}`, `newest ${newest}`]);
});

test("D-85: prune-remote.sh refuses an empty listing (nothing deleted)", () => {
  const lab = remoteLab({ listing: [] });
  try {
    const outcome = prune(lab, ["--delete"]);
    refusedPrune(outcome, 5, "prune.listing_refused", "empty");
    assert.match(lastLog(outcome.result).reason, /lists no sets/);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses a listing with an entry that is not a well-formed set id", () => {
  for (const bad of ["lost+found/", "2026111T023000Z/", "20261115T023000Z.partial/", "x"]) {
    const lab = remoteLab({ listing: [...dirs(FLEET), bad] });
    try {
      refusedPrune(prune(lab, ["--delete"]), 5, "prune.listing_refused", bad);
    } finally {
      rmSync(lab.base, { recursive: true, force: true });
    }
  }
});

test("D-85: prune-remote.sh refuses a listing with a set id from the future", () => {
  const lab = remoteLab({ listing: dirs([...FLEET, idAt(NOW + 2 * 3600)]) });
  try {
    refusedPrune(prune(lab, ["--delete"]), 5, "prune.listing_refused", "future id");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses fewer sets than the stated minimum, and a minimum below 7", () => {
  const seven = FLEET.slice(-7);
  let lab = remoteLab({ listing: dirs(FLEET.slice(-5)) });
  try {
    refusedPrune(prune(lab, ["--delete"]), 5, "prune.listing_refused", "default minimum 7");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
  lab = remoteLab({ listing: dirs(seven) });
  try {
    refusedPrune(
      prune(lab, ["--delete", "--min-sets", "8"]),
      5,
      "prune.listing_refused",
      "stated minimum 8",
    );
    // Review finding 4: --min-sets cannot switch the short-listing check off.
    for (const low of ["6", "1"]) {
      const outcome = prune(lab, ["--delete", "--min-sets", low]);
      refusedPrune(outcome, 64, "prune.usage", `--min-sets ${low}`);
      assert.equal(outcome.calls, "", `--min-sets ${low}: rclone is not called`);
    }
    const enough = prune(lab, ["--delete"]);
    assert.equal(enough.result.status, 0, enough.result.stderr);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses when the remote is not set", () => {
  const lab = remoteLab();
  try {
    const outcome = prune(lab, ["--delete"], { BACKUP_REMOTE: undefined });
    refusedPrune(outcome, 64, "prune.usage", "no remote");
    assert.equal(outcome.calls, "", "rclone is not even called");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses when rclone is missing", () => {
  const lab = remoteLab();
  try {
    const bin = join(lab.base, "no-rclone-bin");
    mkdirSync(bin);
    for (const name of readdirSync("/usr/bin")) {
      if (name !== "rclone") symlinkSync(join("/usr/bin", name), join(bin, name));
    }
    refusedPrune(prune(lab, ["--delete"], { PATH: bin }), 64, "prune.usage", "no rclone");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses when rclone cannot list the remote", () => {
  const lab = remoteLab();
  try {
    refusedPrune(
      prune(lab, ["--delete"], { STUB_LSF_FAIL: "1" }),
      5,
      "prune.listing_refused",
      "lsf fails",
    );
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses when the listing changes between the plan and the delete", () => {
  const lab = remoteLab({ after: dirs(FLEET.slice(1)) });
  try {
    refusedPrune(prune(lab, ["--delete"]), 5, "prune.listing_changed", "changed listing");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: a failing delete (a still-locked object) stops with a non-zero exit that names the id", () => {
  const expected = expectedDeletions(FLEET);
  const lab = remoteLab();
  try {
    const outcome = prune(lab, ["--delete"], { STUB_LOCKED: `/${expected[1]}` });
    assert.equal(outcome.result.status, 1, outcome.result.stderr);
    const failure = lastLog(outcome.result);
    assert.equal(failure.event, "prune.delete_failed");
    assert.equal(failure.id, expected[1]);
    assert.equal(failure.deleted_before, "1");
    assert.ok(!outcome.logs.some((entry) => entry.event === "prune.completed"), "no success line");
    assert.deepEqual(
      outcome.logs.filter((entry) => entry.event === "prune.deleted").map((entry) => entry.id),
      [expected[0]],
      "the run stops at the failing id",
    );
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses a lock period below 35 days and invalid retention counts", () => {
  const lab = remoteLab();
  try {
    for (const env of [
      { BACKUP_LOCK_DAYS: "34" },
      { BACKUP_LOCK_DAYS: "0" },
      { BACKUP_LOCK_DAYS: "035" },
      { BACKUP_LOCK_DAYS: "35d" },
      { BACKUP_RETENTION_DAILY: "0" },
      { BACKUP_RETENTION_MONTHLY: "x" },
      // Review finding 4: the laptop cannot loosen the founder's 7/4/12 rule.
      { BACKUP_RETENTION_DAILY: "6" },
      { BACKUP_RETENTION_WEEKLY: "3" },
      { BACKUP_RETENTION_MONTHLY: "11" },
      { BACKUP_RETENTION_MONTHLY: "1" },
    ]) {
      const outcome = prune(lab, ["--delete"], env);
      refusedPrune(outcome, 64, "prune.usage", JSON.stringify(env));
      assert.equal(outcome.calls, "", `${JSON.stringify(env)}: rclone is not called`);
    }
    // A longer lock is allowed and keeps more sets (still with one day of margin).
    const longer = prune(lab, ["--delete"], { BACKUP_LOCK_DAYS: "60" });
    assert.equal(longer.result.status, 0, longer.result.stderr);
    assert.ok(longer.purged.length < expectedDeletions(FLEET).length);
    for (const value of longer.purged) assert.ok(NOW - epochOf(value) >= 61 * DAY, value);
    // Larger retention counts are allowed and keep more sets.
    const stricter = prune(lab, ["--delete"], {
      BACKUP_RETENTION_DAILY: "30",
      BACKUP_RETENTION_WEEKLY: "12",
      BACKUP_RETENTION_MONTHLY: "24",
    });
    assert.equal(stricter.result.status, 0, stricter.result.stderr);
    assert.ok(stricter.purged.length < expectedDeletions(FLEET).length);
    for (const value of stricter.purged) {
      assert.ok(retention(FLEET, 30, 12, 24).includes(value), value);
    }
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

// Review finding 1: the server key can write, so it (or a partial upload) can plant folders under
// any well-formed past id. One fake at 23:59:59 on every day of the fleet sorts after that day's
// real 02:30 set; if fakes counted, each would be the kept set of its day, week and month and the
// rule would select the real history for deletion.
// 50 daily sets (2026-09-27 to 2026-11-15): enough history past the lock for these tests.
const SHORT = FLEET.slice(-50);
const FAKE_KINDS = ["empty", "unsigned", "stranger", "replay", "badsum"];
const fakesFor = (ids) => ids.map((value) => `${value.slice(0, 8)}T235959Z`);
const fakeKinds = (fakes) =>
  Object.fromEntries(fakes.map((value, index) => [value, FAKE_KINDS[index % FAKE_KINDS.length]]));

test("D-85: forged set ids beside the real sets never displace a real set, and nothing real is deleted", () => {
  const fakes = fakesFor(SHORT);
  const kinds = fakeKinds(fakes);
  // Control: trusted blindly, the fakes would make the rule select real kept sets that are past
  // the lock (the attack of review finding 1).
  const realKept = kept(SHORT, retention(SHORT, 7, 4, 12)).filter(
    (value) => NOW - epochOf(value) >= 36 * DAY,
  );
  const naive = retention([...SHORT, ...fakes], 7, 4, 12);
  assert.ok(
    realKept.some((value) => naive.includes(value)),
    "the control shows the attack",
  );
  const lab = remoteLab({ listing: dirs([...SHORT, ...fakes]), kinds });
  try {
    for (const args of [[], ["--delete"]]) {
      const outcome = prune(lab, args);
      const label = args.join(" ") || "dry run";
      refusedPrune(outcome, 5, "prune.unverified_sets", label);
      assert.deepEqual(outcome.purged, [], `${label}: nothing is deleted`);
      // The plan (printed even though the run refuses) is the real fleet's plan, unchanged.
      const would = outcome.logs.filter((entry) => entry.event === "prune.would_delete");
      assert.deepEqual(would.map((entry) => entry.id).sort(), expectedDeletions(SHORT), label);
      for (const value of realKept) assert.ok(!would.some((entry) => entry.id === value), value);
      // Every fake is listed as unverified, the old ones as "old"; the refusal names them.
      const unverified = outcome.logs.filter((entry) => entry.event === "prune.unverified");
      assert.deepEqual(unverified.map((entry) => entry.id).sort(), [...fakes].sort(), label);
      for (const entry of unverified) {
        const old = NOW - epochOf(entry.id) >= 35 * DAY;
        assert.equal(entry.status, old ? "old" : "not_yet_signed", entry.id);
        if (["replay", "badsum"].includes(kinds[entry.id])) assert.match(entry.reason, /SET_ID/);
        if (kinds[entry.id] === "stranger") assert.match(entry.reason, /not a valid signature/);
        if (kinds[entry.id] === "unsigned")
          assert.match(entry.reason, /SHA256SUMS\.sig is missing/);
      }
      const refusal = lastLog(outcome.result);
      const oldFakes = fakes.filter((value) => NOW - epochOf(value) >= 35 * DAY);
      for (const value of oldFakes) assert.ok(refusal.ids.split(" ").includes(value), value);
      assert.equal(refusal.count, String(oldFakes.length));
    }
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: forged or unsigned sets younger than the lock are listed as not yet signed and ignored", () => {
  const fakes = fakesFor(SHORT.slice(-10));
  const lab = remoteLab({ listing: dirs([...SHORT, ...fakes]), kinds: fakeKinds(fakes) });
  try {
    const outcome = prune(lab, ["--delete"]);
    assert.equal(outcome.result.status, 0, outcome.result.stderr);
    assert.deepEqual([...outcome.purged].sort(), expectedDeletions(SHORT));
    const unverified = outcome.logs.filter((entry) => entry.event === "prune.unverified");
    assert.deepEqual(unverified.map((entry) => entry.id).sort(), [...fakes].sort());
    for (const entry of unverified) assert.equal(entry.status, "not_yet_signed", entry.id);
    const summary = outcome.logs.at(-1);
    assert.equal(summary.event, "prune.completed");
    assert.equal(summary.not_yet_signed, "10");
    assert.equal(summary.verified, String(SHORT.length));
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
  // The usual case: the newest set is not signed yet. It is ignored; the newest VERIFIED set is
  // the one the newest-set guard keeps.
  const newestUnsigned = remoteLab({ listing: dirs(SHORT), kinds: { [SHORT.at(-1)]: "unsigned" } });
  try {
    const outcome = prune(newestUnsigned, ["--delete"]);
    assert.equal(outcome.result.status, 0, outcome.result.stderr);
    assert.deepEqual([...outcome.purged].sort(), expectedDeletions(SHORT.slice(0, -1)));
    assert.ok(!outcome.purged.includes(SHORT.at(-1)));
  } finally {
    rmSync(newestUnsigned.base, { recursive: true, force: true });
  }
});

test("D-85: an unverified set older than the lock is refused (exit 5, named); the dry run still prints the plan", () => {
  const unsigned = SHORT[5];
  const lab = remoteLab({ listing: dirs(SHORT), kinds: { [unsigned]: "unsigned" } });
  try {
    assert.ok(NOW - epochOf(unsigned) > 35 * DAY);
    for (const args of [[], ["--delete"]]) {
      const label = args.join(" ") || "dry run";
      const outcome = prune(lab, args);
      refusedPrune(outcome, 5, "prune.unverified_sets", label);
      assert.equal(lastLog(outcome.result).ids, unsigned);
      assert.match(lastLog(outcome.result).reason, /a human must look/);
      const would = outcome.logs.filter((entry) => entry.event === "prune.would_delete");
      assert.deepEqual(
        would.map((entry) => entry.id).sort(),
        expectedDeletions(SHORT.filter((value) => value !== unsigned)),
        label,
      );
      assert.ok(
        outcome.logs.some(
          (entry) =>
            entry.event === "prune.unverified" && entry.id === unsigned && entry.status === "old",
        ),
        label,
      );
    }
    // A set whose list download fails is unverified too.
    const failed = prune(lab, ["--delete"], { STUB_COPY_FAIL: SHORT[8] });
    refusedPrune(failed, 5, "prune.unverified_sets", "download fails");
    assert.ok(lastLog(failed.result).ids.split(" ").includes(SHORT[8]));
    // The committed allowed_signers holds no key yet (D-02): every set is unverified, so every
    // prune refuses until the founder adds the key holders' public keys.
    const committed = prune(lab, ["--delete", "--allowed-signers", script("allowed_signers")]);
    refusedPrune(committed, 5, "prune.unverified_sets", "committed allowed_signers");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses when the newest verified set is more than 3 days older than this clock", () => {
  const edge = NOW - 3 * DAY;
  const older = SHORT.filter((value) => epochOf(value) < edge - 1);
  let lab = remoteLab({ listing: dirs([...older, idAt(edge)]) });
  try {
    const exact = prune(lab, ["--delete"]);
    assert.equal(exact.result.status, 0, `exactly 3 days: ${exact.result.stderr}`);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
  lab = remoteLab({ listing: dirs([...older, idAt(edge - 1)]) });
  try {
    for (const args of [[], ["--delete"]]) {
      const outcome = prune(lab, args);
      refusedPrune(outcome, 5, "prune.newest_too_old", args.join(" ") || "dry run");
      assert.equal(lastLog(outcome.result).newest, idAt(edge - 1));
      assert.deepEqual(outcome.purged, []);
    }
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
  // A newer set that is not signed yet does not count: the newest VERIFIED set is too old.
  const young = idAt(NOW - DAY);
  lab = remoteLab({ listing: dirs([...older, young]), kinds: { [young]: "unsigned" } });
  try {
    refusedPrune(prune(lab, ["--delete"]), 5, "prune.newest_too_old", "newest unsigned");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: a failure while building the plan stops the run (non-zero, no success line, nothing deleted)", () => {
  const lab = remoteLab({ listing: dirs(FLEET.slice(-10)) });
  try {
    // awk fails only inside the 7/4/12 rule (its -v D=... call); every other awk call works.
    lab.write("awk", [
      "#!/usr/bin/env bash",
      'for arg; do case $arg in D=*) echo "awk: stub failure" >&2; exit 2 ;; esac; done',
      `exec ${realTool("awk")} "$@"`,
    ]);
    for (const args of [[], ["--delete"]]) {
      const outcome = prune(lab, args);
      refusedPrune(outcome, 1, "prune.plan_failed", args.join(" ") || "dry run");
      assert.ok(!outcome.logs.some((entry) => entry.event === "prune.completed"));
      assert.ok(!outcome.logs.some((entry) => entry.event === "prune.would_delete"));
    }
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses a listing that names a set twice", () => {
  const lab = remoteLab({ listing: dirs([...FLEET, FLEET[10]]) });
  try {
    const outcome = prune(lab, ["--delete"]);
    refusedPrune(outcome, 5, "prune.listing_refused", "listed twice");
    assert.match(lastLog(outcome.result).reason, new RegExp(`${FLEET[10]} is listed twice`));
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: prune-remote.sh refuses a remote that does not look like name:bucket/path", () => {
  const lab = remoteLab();
  try {
    for (const bad of ["no-colon", "b2:", "b2:/", "bad name:x/y", "-b2:x", ":x", "b2:x y"]) {
      const outcome = prune(lab, ["--delete", "--remote", bad]);
      refusedPrune(outcome, 64, "prune.usage", bad);
      assert.equal(outcome.calls, "", `${bad}: rclone is not called`);
    }
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-87: prune-remote.sh refuses a remote that is not rclone's native b2 backend", () => {
  const lab = remoteLab();
  try {
    for (const [env, label] of [
      [{ STUB_REMOTES: "b2:      s3" }, "type s3"],
      [{ STUB_REMOTES: "other:   b2" }, "no such remote"],
      [{ STUB_REMOTES: "b2-old:  b2\nb2:      crypt" }, "only the exact name counts"],
      [{ STUB_LISTREMOTES_FAIL: "1" }, "rclone cannot list its remotes"],
    ]) {
      const outcome = prune(lab, ["--delete"], env);
      refusedPrune(outcome, 64, "prune.usage", label);
      assert.match(lastLog(outcome.result).reason, /b2/, label);
      assert.doesNotMatch(outcome.calls, /^rclone (lsf|copy)/m, `${label}: nothing is listed`);
    }
    const native = prune(lab, ["--delete"], { STUB_REMOTES: "local:   local\nb2:      b2" });
    assert.equal(native.result.status, 0, native.result.stderr);
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});

test("D-85: the laptop-only prune script is kept out of the server image", () => {
  const ignored = readFileSync(join(root, ".dockerignore"), "utf8").split("\n");
  assert.ok(ignored.includes("scripts/backup/prune-remote.sh"));
  // Only that file: the server scripts and their shared library still reach the image.
  assert.deepEqual(
    ignored.filter((line) => line.startsWith("scripts")),
    ["scripts/backup/prune-remote.sh"],
  );
  assert.match(
    readFileSync(join(root, "Dockerfile"), "utf8"),
    /^COPY --chmod=0755 scripts\/backup\/ /m,
  );
});

test("a flag given without a value exits 64 (usage) in restore.sh, sign-set.sh and prune-remote.sh", () => {
  const lab = remoteLab();
  try {
    for (const [file, args, event] of [
      ["restore.sh", ["--backup-dir"], "restore.usage"],
      ["restore.sh", ["--verify-only", "--allowed-signers"], "restore.usage"],
      ["sign-set.sh", ["--backup-dir", lab.base, "--key"], "sign.usage"],
      ["sign-set.sh", ["--log"], "sign.usage"],
      ["prune-remote.sh", ["--remote"], "prune.usage"],
      ["prune-remote.sh", ["--delete", "--min-sets"], "prune.usage"],
      ["prune-remote.sh", ["--allowed-signers"], "prune.usage"],
    ]) {
      const result = run(file, args, { PATH: `${lab.stubs}:${process.env.PATH}` });
      assert.equal(result.status, 64, `${file} ${args.join(" ")}: ${result.stderr}`);
      assert.equal(lastLog(result).event, event);
      assert.match(lastLog(result).reason, /needs a value/);
    }
    assert.equal(existsSync(lab.calls), false, "nothing was called");
  } finally {
    rmSync(lab.base, { recursive: true, force: true });
  }
});
