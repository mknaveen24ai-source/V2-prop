import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import {
  aggregate,
  checkFileCoverage,
  checkNeeds,
  coverageSuites,
  discoverApplicationTests,
  groups,
  root,
  suites,
} from "./tests.mjs";

const identity = { sha: "fixture-only", run: "local-fixture", attempt: "1" };
const save = (path, value) => writeFileSync(path, JSON.stringify(value));
function fixture(directory) {
  // Synthetic reports test verifier failure modes; they are never application evidence.
  for (const [name, suite] of Object.entries(suites)) {
    const shards = suite.shards ?? 1;
    const full = discoverApplicationTests().filter((file) => {
      if (name === "boundaries") return file.startsWith("tests/boundaries/");
      if (name === "news-recovery-integration")
        return file === "tests/integration/news-rules-recovery.integration.test.ts";
      if (name === "qualification-integration")
        return /^tests\/integration\/p0-004[bc]-/.test(file);
      return (
        file.startsWith(`${suite.dir}/`) &&
        file.includes(".integration.test.") === (suite.integration === true)
      );
    });
    const script =
      name === "news-recovery-integration"
        ? "vitest run tests/integration/news-rules-recovery.integration.test.ts --maxWorkers=1 --hookTimeout=30000"
        : name === "boundaries"
          ? "vitest run tests/boundaries"
          : JSON.parse(readFileSync(resolve(root, suite.dir, "package.json"), "utf8")).scripts[
              suite.script ?? (suite.integration ? "test:integration" : "test")
            ];
    for (let shard = 1; shard <= shards; shard++) {
      const id = `${name}-${shard}`;
      const count = Math.floor(suite.count / shards) + (shard <= suite.count % shards ? 1 : 0);
      const selected = full.filter((_, index) => index % shards === shard - 1);
      save(resolve(directory, `${id}.record.json`), {
        ...identity,
        id,
        name,
        shard,
        shards,
        full,
        selected,
        exit: 0,
        passed: count,
        command: `${script}${coverageSuites.has(name) ? " --coverage" : ""}${suite.shards ? ` --shard=${shard}/${shards}` : ""}`,
      });
      save(resolve(directory, `${id}.report.json`), {
        success: true,
        numTotalTests: count,
        numPassedTests: count,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        numFailedTestSuites: 0,
        numPendingTestSuites: 0,
        testResults: selected.map((file, fileIndex) => {
          const instances =
            Math.floor(count / selected.length) + (fileIndex < count % selected.length ? 1 : 0);
          return {
            name: file,
            status: "passed",
            message: "",
            assertionResults: Array.from({ length: instances }, (_, index) => ({
              fullName: `fixture ${index}`,
              status: "passed",
              failureMessages: [],
            })),
          };
        }),
      });
    }
  }
}

const mutations = {
  "missing shard": (dir) => rmSync(resolve(dir, "web-1.record.json")),
  "duplicate shard": (dir) =>
    writeFileSync(
      resolve(dir, "copy.record.json"),
      readFileSync(resolve(dir, "web-1.record.json")),
    ),
  "missing report": (dir) => rmSync(resolve(dir, "web-1.report.json")),
  "duplicate report": (dir) =>
    writeFileSync(
      resolve(dir, "copy.report.json"),
      readFileSync(resolve(dir, "web-1.report.json")),
    ),
  "wrong source identity": [
    "record",
    (data) => {
      data.sha = "unrelated";
    },
  ],
  "wrong run identity": [
    "record",
    (data) => {
      data.run = "unrelated";
    },
  ],
  "wrong attempt identity": [
    "record",
    (data) => {
      data.attempt = "unrelated";
    },
  ],
  "incomplete command": [
    "record",
    (data) => {
      data.exit = null;
    },
  ],
  "wrong test selection": [
    "record",
    (data) => {
      data.command += " --passWithNoTests";
    },
  ],
  "omitted file": [
    "record",
    (data) => {
      data.full.push("missing.test.ts");
    },
  ],
  "overlapping shard with matching per-shard report": (dir) => {
    const recordPath = resolve(dir, "web-2.record.json");
    const reportPath = resolve(dir, "web-2.report.json");
    const record = JSON.parse(readFileSync(recordPath, "utf8"));
    const report = JSON.parse(readFileSync(reportPath, "utf8"));
    record.selected = [
      JSON.parse(readFileSync(resolve(dir, "web-1.record.json"), "utf8")).selected[0],
    ];
    report.testResults = [
      {
        ...report.testResults[0],
        name: record.selected[0],
        assertionResults: report.testResults.flatMap((file) => file.assertionResults),
      },
    ];
    save(recordPath, record);
    save(reportPath, report);
  },
  "incomplete union with consistent full inventories": (dir) => {
    for (const shard of [1, 2]) {
      const path = resolve(dir, `web-${shard}.record.json`);
      const record = JSON.parse(readFileSync(path, "utf8"));
      record.full.push("missing.test.ts");
      save(path, record);
    }
  },
  "coverage flag dropped from a coverage suite command": (dir) => {
    for (const [file, flag] of [
      ["engine-1", " --coverage"],
      ["database-1", " --coverage"],
    ]) {
      const path = resolve(dir, `${file}.record.json`);
      const record = JSON.parse(readFileSync(path, "utf8"));
      assert.ok(record.command.includes(flag), file);
      record.command = record.command.replace(flag, "");
      save(path, record);
    }
  },
  "failed assertion": [
    "report",
    (data) => {
      data.testResults[0].assertionResults[0].status = "failed";
    },
  ],
  "skipped assertion": [
    "report",
    (data) => {
      data.testResults[0].assertionResults[0].status = "skipped";
    },
  ],
  "wrong total": [
    "report",
    (data) => {
      data.numTotalTests++;
    },
  ],
  "pending tests": [
    "report",
    (data) => {
      data.numPendingTests = 1;
    },
  ],
  "file-level failure": [
    "report",
    (data) => {
      data.testResults[0].status = "failed";
    },
  ],
  "discarded assertion": [
    "report",
    (data) => {
      data.testResults[0].assertionResults.pop();
    },
  ],
};
test("full fixture inventory succeeds; invalid or incomplete artifacts fail closed", (context) => {
  context.mock.method(console, "log", () => {});
  for (const [name, mutation] of [["success", null], ...Object.entries(mutations)]) {
    const directory = mkdtempSync(resolve(tmpdir(), "prop-venturas-ci-verifier-"));
    try {
      fixture(directory);
      if (mutation === null) {
        // Preserve legitimate parameterized instances with equal names/locations.
        const path = resolve(directory, "web-1.report.json");
        const report = JSON.parse(readFileSync(path, "utf8"));
        report.testResults[0].assertionResults[1] = structuredClone(
          report.testResults[0].assertionResults[0],
        );
        save(path, report);
        const previousSummaryPath = process.env.GITHUB_STEP_SUMMARY;
        const summaryPath = resolve(directory, "fixture-step-summary.md");
        let summary;
        try {
          process.env.GITHUB_STEP_SUMMARY = summaryPath;
          summary = aggregate(directory, identity, false);
          assert.equal(
            existsSync(summaryPath),
            false,
            "Fixtures must not publish workflow evidence",
          );
        } finally {
          if (previousSummaryPath === undefined) delete process.env.GITHUB_STEP_SUMMARY;
          else process.env.GITHUB_STEP_SUMMARY = previousSummaryPath;
        }
        assert.equal(summary.units, 5319);
        assert.equal(summary.integration, 2924);
        assert.equal(Object.keys(summary.shards).length, 26);
      } else {
        if (typeof mutation === "function") mutation(directory);
        else {
          const [kind, alter] = mutation;
          const path = resolve(directory, `web-1.${kind}.json`);
          const data = JSON.parse(readFileSync(path, "utf8"));
          alter(data);
          save(path, data);
        }
        assert.throws(() => aggregate(directory, identity, false), undefined, name);
      }
    } finally {
      rmSync(directory, { recursive: true });
    }
  }
});

test("validate enforces full and docs modes and rejects every unexpected job state", () => {
  // An undefined event means "no event"; keep the runner's own GITHUB_EVENT_NAME (pull_request on
  // PR runs) out of checkNeeds' default parameter.
  const previousEvent = process.env.GITHUB_EVENT_NAME;
  delete process.env.GITHUB_EVENT_NAME;
  try {
    const full = ["prerequisites", "checks", "lint", "typecheck", "unit", "integration"];
    for (const mode of ["full", "docs"]) {
      const success = {
        selection: { result: "success", outputs: { mode } },
        documentation: { result: mode === "docs" ? "success" : "skipped" },
        ...Object.fromEntries(
          full.map((name) => [name, { result: mode === "full" ? "success" : "skipped" }]),
        ),
      };
      assert.equal(checkNeeds(success, "pull_request"), mode);
      for (const name of Object.keys(success)) {
        for (const result of ["success", "failure", "skipped", "cancelled", "pending", undefined]) {
          if (result === success[name].result) continue;
          assert.throws(() =>
            checkNeeds({ ...success, [name]: { ...success[name], result } }, "pull_request"),
          );
        }
        const missing = { ...success };
        delete missing[name];
        assert.throws(() => checkNeeds(missing, "pull_request"));
      }
      assert.throws(() =>
        checkNeeds({ ...success, unexpected: { result: "success" } }, "pull_request"),
      );
      for (const invalid of [undefined, "", "unknown"])
        assert.throws(() =>
          checkNeeds(
            { ...success, selection: { result: "success", outputs: { mode: invalid } } },
            "pull_request",
          ),
        );
      for (const event of ["push", "workflow_dispatch", undefined]) {
        if (mode === "docs") assert.throws(() => checkNeeds(success, event));
        else assert.equal(checkNeeds(success, event), "full");
      }
    }
  } finally {
    if (previousEvent === undefined) delete process.env.GITHUB_EVENT_NAME;
    else process.env.GITHUB_EVENT_NAME = previousEvent;
  }
});

test("bounded group plan includes every suite shard exactly once", () => {
  const expected = Object.entries(suites)
    .flatMap(([name, suite]) =>
      Array.from({ length: suite.shards ?? 1 }, (_, index) => `${name}-${index + 1}`),
    )
    .sort();
  const observed = Object.values(groups)
    .flatMap((group) => group.map(([name, shard]) => `${name}-${shard}`))
    .sort();
  assert.deepEqual(observed, expected);
  assert.equal(Object.keys(groups).length, 9);
});

test("complete application discovery rejects omitted and cross-suite duplicate files", () => {
  checkFileCoverage(
    [["a.test.ts"], ["b.integration.test.ts"]],
    ["a.test.ts", "b.integration.test.ts"],
  );
  assert.throws(() => checkFileCoverage([["a.test.ts"]], ["a.test.ts", "b.integration.test.ts"]));
  assert.throws(() => checkFileCoverage([["a.test.ts"], ["a.test.ts"]], ["a.test.ts"]));
  assert.throws(() => checkFileCoverage([["unexpected.test.ts"]], ["a.test.ts"]));
  for (const path of [
    "packages/database/src/fresh-chain-catalog.integration.test.ts",
    "apps/api/src/modules/admin-insights/weekly-tier-analytics.integration.test.ts",
    "tests/integration/p0-004b-auto-qualification.integration.test.ts",
    "tests/integration/p0-004c-order-terminal-reevaluation.integration.test.ts",
  ])
    assert.ok(discoverApplicationTests().includes(path), `Missing mandatory discovery: ${path}`);
});

test("same-run build artifacts require API, Engine, Worker and database outputs", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "prop-venturas-ci-build-fixture-"));
  try {
    mkdirSync(resolve(directory, "scripts/ci"), { recursive: true });
    for (const file of ["build-artifact.mjs", "tests.mjs"])
      copyFileSync(resolve(root, "scripts/ci", file), resolve(directory, "scripts/ci", file));
    for (const path of [
      "packages/config/dist",
      "packages/database/dist",
      "apps/engine/dist",
      "apps/worker/dist",
      ".turbo/cache",
    ])
      mkdirSync(resolve(directory, path), { recursive: true });
    const artifact = resolve(directory, "artifact");
    const run = (mode) =>
      spawnSync(process.execPath, ["scripts/ci/build-artifact.mjs", mode, artifact], {
        cwd: directory,
        encoding: "utf8",
        env: {
          ...process.env,
          GITHUB_SHA: identity.sha,
          GITHUB_RUN_ID: identity.run,
          GITHUB_RUN_ATTEMPT: identity.attempt,
        },
      });
    assert.match(run("pack").stderr, /Missing prerequisite apps\/api\/dist/);
    mkdirSync(resolve(directory, "apps/api/dist"), { recursive: true });
    assert.equal(run("pack").status, 0);
    assert.equal(run("restore").status, 0);
    const path = resolve(artifact, "builds.json");
    const metadata = JSON.parse(readFileSync(path, "utf8"));
    for (const key of ["sha", "run", "attempt", "sha256"]) {
      save(path, { ...metadata, [key]: "wrong" });
      assert.notEqual(run("restore").status, 0, `Must reject changed ${key}`);
    }
    save(path, metadata);
    assert.equal(run("restore").status, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("coverage suites run the package coverage script and shards leave thresholds to the merge step", () => {
  assert.deepEqual([...coverageSuites].sort(), ["api", "database", "engine", "shared"]);
  const source = readFileSync(resolve(root, "scripts/ci/tests.mjs"), "utf8");
  for (const name of coverageSuites) {
    const scripts = JSON.parse(
      readFileSync(resolve(root, suites[name].dir, "package.json"), "utf8"),
    ).scripts;
    assert.equal(scripts["test:coverage"], `${scripts.test} --coverage`, name);
    assert.equal(suites[name].integration, undefined, name);
  }
  // Sharded coverage suites must write blob reports and be merged once; the sharded run
  // alone must never enforce (or be trusted for) whole-suite thresholds.
  assert.ok(suites.api.shards && suites.engine.shards);
  assert.match(source, /--reporter=blob --outputFile\.blob=/);
  assert.match(source, /--merge-reports=\$\{quote\(blobDir\)\} --coverage/);
  assert.match(source, /--coverage\.thresholds\.lines=0/);
  assert.match(source, /Missing coverage blob reports/);
});
