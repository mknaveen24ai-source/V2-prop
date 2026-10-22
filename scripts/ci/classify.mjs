import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Exact reviewed prose paths, never globs. Additions/deletions/renames are full CI.
export const safeDocumentation = [
  "docs/03-development/testing-guide.md",
  "docs/10-reference/changelog.md",
  "docs/10-reference/PV-CI-COST-OPTIMIZATION-REPORT.md",
];
const sha = /^[a-f0-9]{40}$/;
const full = (reason) => ({ mode: "full", reason });

export function classify(eventName, event, cwd = process.cwd()) {
  if (eventName !== "pull_request") return full("Every non-PR event requires full CI");
  const base = event?.pull_request?.base?.sha;
  const head = event?.pull_request?.head?.sha;
  if (!sha.test(base ?? "") || !sha.test(head ?? "")) return full("Missing trusted PR SHAs");
  const git = (args) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    assert.equal(result.status, 0, "Unavailable or invalid diff evidence");
    assert.equal(result.error, undefined);
    return result.stdout;
  };
  try {
    const ancestor = git(["merge-base", "--all", base, head]).trim();
    assert.match(ancestor, sha, "Ambiguous/missing merge base");
    const raw = git(["diff", "--raw", "--no-abbrev", "--no-renames", "-z", ancestor, head, "--"]);
    const fields = raw.split("\0");
    assert.equal(fields.pop(), "");
    assert.ok(fields.length > 0 && fields.length % 2 === 0, "Empty/malformed diff");
    const files = [];
    for (let index = 0; index < fields.length; index += 2) {
      assert.match(fields[index], /^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/);
      const file = fields[index + 1];
      assert.ok(safeDocumentation.includes(file), "Change outside safe documentation allowlist");
      // Also require an ordinary existing file at the event's current base.
      assert.match(git(["ls-tree", base, "--", file]), /^100644 blob /);
      const blob = spawnSync("git", ["show", `${head}:${file}`], { cwd, maxBuffer: 1024 * 1024 });
      assert.equal(blob.status, 0);
      assert.ok(!blob.stdout.includes(0), "Binary document");
      new TextDecoder("utf-8", { fatal: true }).decode(blob.stdout);
      files.push(file);
    }
    assert.equal(new Set(files).size, files.length);
    return { mode: "docs", reason: "Verified exact documentation-only diff", base, head, files };
  } catch {
    return full("Untrusted, unavailable, or non-documentation diff evidence");
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let result;
  try {
    result = classify(
      process.env.GITHUB_EVENT_NAME,
      JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")),
    );
  } catch {
    result = full("Classifier input error");
  }
  console.log(JSON.stringify(result));
  if (process.argv.includes("--verify-docs")) {
    assert.equal(
      result.mode,
      "docs",
      "Documentation job requires independently verified docs mode",
    );
    const checked = spawnSync(
      "git",
      ["diff", "--check", result.base, result.head, "--", ...result.files],
      { stdio: "inherit" },
    );
    assert.equal(checked.status, 0);
    if (process.argv.includes("--format")) {
      const formatted = spawnSync(
        "pnpm",
        ["exec", "prettier", "--check", "--ignore-path", "/dev/null", ...result.files],
        { stdio: "inherit" },
      );
      assert.equal(formatted.status, 0, "Changed documentation must pass Prettier");
    }
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `mode=${result.mode}\n`);
}
