import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { classify, safeDocumentation } from "./classify.mjs";

const root = resolve(import.meta.dirname, "../..");
test("real Git diffs allow only exact reviewed modified regular documentation", () => {
  const cwd = mkdtempSync(resolve(tmpdir(), "pv-ci-diff-fixture-"));
  try {
    const git = (args, input) => {
      const result = spawnSync("git", args, {
        cwd,
        input,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "fixture",
          GIT_AUTHOR_EMAIL: "fixture@example.invalid",
          GIT_COMMITTER_NAME: "fixture",
          GIT_COMMITTER_EMAIL: "fixture@example.invalid",
        },
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    git(["init", "--quiet"]);
    // Synthetic objects live only in this temporary repo: no project index/refs/commits.
    const tree = (entries) => {
      const directories = new Map();
      const rows = [];
      for (const [path, value] of Object.entries(entries)) {
        const slash = path.indexOf("/");
        if (slash >= 0) {
          const dir = path.slice(0, slash);
          if (!directories.has(dir)) directories.set(dir, {});
          directories.get(dir)[path.slice(slash + 1)] = value;
        } else {
          const content = typeof value === "string" ? value : value.content;
          const mode = typeof value === "string" ? "100644" : value.mode;
          rows.push(`${mode} blob ${git(["hash-object", "-w", "--stdin"], content)}\t${path}`);
        }
      }
      for (const [dir, children] of directories) rows.push(`040000 tree ${tree(children)}\t${dir}`);
      return git(["mktree"], `${rows.join("\n")}\n`);
    };
    const commit = (files, parent) =>
      git(["commit-tree", tree(files), ...(parent ? ["-p", parent] : [])], "fixture\n");
    const original = Object.fromEntries(
      [
        ...safeDocumentation,
        "apps/engine/risk.ts",
        "docs/44-PROP-VENTURAS-LABS-PRODUCT-CONTRACT.md",
        "docs/P0-004B-AUTO-QUALIFICATION.md",
        "scripts/ci/classify.mjs",
      ].map((file) => [file, "original\n"]),
    );
    original["scripts/ci/classify.mjs"] = readFileSync(
      resolve(root, "scripts/ci/classify.mjs"),
      "utf8",
    );
    const base = commit(original);
    const event = (head, currentBase = base) => ({
      pull_request: { base: { sha: currentBase }, head: { sha: head } },
    });
    const run = (files, expected, label) => {
      const head = commit(files, base);
      const result = classify("pull_request", event(head), cwd);
      assert.equal(result.mode, expected, label);
      if (expected === "docs") {
        assert.equal(result.base, base);
        assert.equal(result.head, head);
        assert.ok(result.files.length);
      }
      return head;
    };
    for (const file of safeDocumentation)
      run({ ...original, [file]: "changed prose\n" }, "docs", file);
    run(
      { ...original, ...Object.fromEntries(safeDocumentation.map((file) => [file, "changed\n"])) },
      "docs",
      "multiple allowed docs",
    );
    for (const file of [
      "apps/engine/risk.ts",
      "apps/web/app.tsx",
      "packages/database/schema.sql",
      "billing.ts",
      "payout.ts",
      "ledger.ts",
      "auth.ts",
      "security.ts",
      ".github/workflows/ci.yml",
      "pnpm-lock.yaml",
      "README.md",
      "AGENTS.md",
      "docs/new.md",
      "docs/44-PROP-VENTURAS-LABS-PRODUCT-CONTRACT.md",
      "docs/P0-004B-AUTO-QUALIFICATION.md",
      "docs/10-reference/retained-contracts/README.md",
      "scripts/ci/classify.mjs",
    ])
      run({ ...original, [safeDocumentation[0]]: "changed\n", [file]: "changed\n" }, "full", file);
    const file = safeDocumentation[0];
    const deleted = { ...original };
    delete deleted[file];
    run(deleted, "full", "deleted doc");
    run({ ...deleted, "docs/renamed.md": "original\n" }, "full", "rename");
    run(
      { ...original, [file]: { mode: "120000", content: "../../apps/engine/risk.ts" } },
      "full",
      "symlink",
    );
    run({ ...original, [file]: { mode: "100755", content: "script\n" } }, "full", "executable bit");
    run({ ...original, [file]: "binary\0text" }, "full", "binary");
    run(
      { ...original, [file]: { mode: "100644", content: Buffer.from([0xff]) } },
      "full",
      "invalid UTF8",
    );
    const head = run(original, "full", "empty diff");
    const absentBase = { ...original };
    delete absentBase[file];
    const baseWithoutFile = commit(absentBase);
    const addition = commit(original, baseWithoutFile);
    assert.equal(
      classify("pull_request", event(addition, baseWithoutFile), cwd).mode,
      "full",
      "added allowlisted doc",
    );
    for (const eventName of ["push", "workflow_dispatch", "pull_request_target", undefined])
      assert.equal(classify(eventName, event(head), cwd).mode, "full");
    for (const invalid of [
      null,
      {},
      { pull_request: {} },
      event("f".repeat(40)),
      event("--help"),
      event(head, "missing"),
    ])
      assert.equal(classify("pull_request", invalid, cwd).mode, "full");
    assert.equal(classify("pull_request", event(head), resolve(cwd, "missing")).mode, "full");
    // Current base may advance beyond the branch point; classify the complete PR diff.
    const docHead = commit({ ...original, [file]: "updated\n" }, base);
    const advancedBase = commit({ ...original, "unrelated.ts": "base advance\n" }, base);
    assert.equal(classify("pull_request", event(docHead, advancedBase), cwd).mode, "docs");
    // Execute the workflow's real bootstrap shell against trusted and hostile objects.
    const workflow = readFileSync(resolve(root, ".github/workflows/ci.yml"), "utf8");
    const bootstrap = workflow
      .split("\n  documentation:")[0]
      .match(/        run: \|\n([\s\S]*)$/)[1]
      .split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    const bootstrapOutput = resolve(cwd, "bootstrap-output");
    const bootstrapEvent = resolve(cwd, "bootstrap-event.json");
    const boot = (headSha, baseSha = base, eventName = "pull_request") => {
      writeFileSync(bootstrapEvent, JSON.stringify(event(headSha, baseSha)));
      writeFileSync(bootstrapOutput, "");
      const result = spawnSync("bash", ["-euo", "pipefail", "-c", bootstrap], {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: eventName,
          GITHUB_EVENT_PATH: bootstrapEvent,
          GITHUB_OUTPUT: bootstrapOutput,
          RUNNER_TEMP: cwd,
          PR_BASE_SHA: baseSha,
        },
      });
      return { status: result.status, output: readFileSync(bootstrapOutput, "utf8") };
    };
    assert.deepEqual(boot(docHead), { status: 0, output: "mode=docs\n" });
    const hostileHead = commit(
      { ...original, "scripts/ci/classify.mjs": "process.exit(0); // pretend docs" },
      base,
    );
    assert.deepEqual(boot(hostileHead), { status: 0, output: "mode=full\n" });
    assert.deepEqual(boot(docHead, "0".repeat(40)), { status: 0, output: "mode=full\n" });
    assert.deepEqual(boot(docHead, base, "push"), { status: 0, output: "mode=full\n" });
    const brokenBase = commit(
      { ...original, "scripts/ci/classify.mjs": "throw new Error('broken classifier')" },
      base,
    );
    assert.notEqual(boot(docHead, brokenBase).status, 0, "Failed classifier must fail selection");
    const out = resolve(cwd, "output");
    const cli = spawnSync(process.execPath, [resolve(root, "scripts/ci/classify.mjs")], {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: "pull_request",
        GITHUB_EVENT_PATH: resolve(cwd, "missing.json"),
        GITHUB_OUTPUT: out,
      },
    });
    assert.equal(cli.status, 0);
    assert.equal(readFileSync(out, "utf8"), "mode=full\n");
    const eventFile = resolve(cwd, "event.json");
    writeFileSync(eventFile, JSON.stringify(event(docHead)));
    const docsCli = spawnSync(
      process.execPath,
      [resolve(root, "scripts/ci/classify.mjs"), "--verify-docs"],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_EVENT_NAME: "pull_request",
          GITHUB_EVENT_PATH: eventFile,
          GITHUB_OUTPUT: out,
        },
      },
    );
    assert.equal(docsCli.status, 0, docsCli.stderr);
    const bin = resolve(cwd, "mock-bin");
    mkdirSync(bin);
    writeFileSync(
      resolve(bin, "pnpm"),
      '#!/bin/sh\nprintf \'%s\\n\' "$@" > "$FORMAT_ARGS"\nexit "$FORMAT_EXIT"\n',
    );
    chmodSync(resolve(bin, "pnpm"), 0o755);
    const formatArgs = resolve(cwd, "format-args");
    for (const code of ["0", "1"]) {
      const formatted = spawnSync(
        process.execPath,
        [resolve(root, "scripts/ci/classify.mjs"), "--verify-docs", "--format"],
        {
          cwd,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_EVENT_NAME: "pull_request",
            GITHUB_EVENT_PATH: eventFile,
            FORMAT_ARGS: formatArgs,
            FORMAT_EXIT: code,
          },
        },
      );
      assert.equal(
        formatted.status === 0,
        code === "0",
        "Formatter failure must fail documentation",
      );
      assert.deepEqual(readFileSync(formatArgs, "utf8").trim().split("\n"), [
        "exec",
        "prettier",
        "--check",
        "--ignore-path",
        "/dev/null",
        file,
      ]);
    }

    writeFileSync(
      eventFile,
      JSON.stringify(event(commit({ ...original, [file]: "bad whitespace  \n" }, base))),
    );
    assert.notEqual(
      spawnSync(process.execPath, [resolve(root, "scripts/ci/classify.mjs"), "--verify-docs"], {
        cwd,
        env: { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: eventFile },
      }).status,
      0,
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
