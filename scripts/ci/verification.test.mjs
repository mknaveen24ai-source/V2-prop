import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import test from "node:test";
import { aggregate, checkNeeds, groups, root, suites } from "./tests.mjs";

const identity = { sha: "fixture-only", run: "local-fixture", attempt: "1" };
const save = (path, value) => writeFileSync(path, JSON.stringify(value));
function fixture(directory) {
  // Synthetic reports test verifier failure modes; they are never application evidence.
  for (const [name, suite] of Object.entries(suites)) {
    const shards = suite.shards ?? 1;
    const full = Array.from(
      { length: shards },
      (_, index) => `${suite.dir}/fixture-${index + 1}.test.ts`,
    );
    const script =
      name === "news-recovery-integration"
        ? "vitest run tests/integration/news-rules-recovery.integration.test.ts --maxWorkers=1 --hookTimeout=30000"
        : name === "boundaries"
          ? "vitest run tests/boundaries"
          : JSON.parse(readFileSync(resolve(root, suite.dir, "package.json"), "utf8")).scripts[
              suite.integration ? "test:integration" : "test"
            ];
    for (let shard = 1; shard <= shards; shard++) {
      const id = `${name}-${shard}`;
      const count = Math.floor(suite.count / shards) + (shard <= suite.count % shards ? 1 : 0);
      const file = full[shard - 1];
      save(resolve(directory, `${id}.record.json`), {
        ...identity,
        id,
        name,
        shard,
        shards,
        full,
        selected: [file],
        exit: 0,
        passed: count,
        command: `${script}${suite.shards ? ` --shard=${shard}/${shards}` : ""}`,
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
        testResults: [
          {
            name: file,
            status: "passed",
            message: "",
            assertionResults: Array.from({ length: count }, (_, index) => ({
              fullName: `fixture ${index}`,
              status: "passed",
              failureMessages: [],
            })),
          },
        ],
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
    record.selected = ["apps/web/fixture-1.test.ts"];
    report.testResults[0].name = record.selected[0];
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
    const directory = mkdtempSync(resolve(tmpdir(), "pipzora-ci-verifier-"));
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
        assert.equal(summary.units, 2183);
        assert.equal(summary.integration, 1121);
        assert.equal(Object.keys(summary.shards).length, 22);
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

test("validate requires every dependency and rejects failed, skipped or cancelled jobs", () => {
  const names = [
    "quality",
    "prerequisites",
    "build",
    "lint",
    "typecheck",
    "unit",
    "integration",
    "reports",
  ];
  const success = Object.fromEntries(names.map((name) => [name, { result: "success" }]));
  checkNeeds(success);
  for (const name of names) {
    for (const result of ["failure", "skipped", "cancelled", "pending", undefined]) {
      assert.throws(() => checkNeeds({ ...success, [name]: { result } }));
    }
    const missing = { ...success };
    delete missing[name];
    assert.throws(() => checkNeeds(missing));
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
  assert.equal(Object.keys(groups).length, 13);
});
