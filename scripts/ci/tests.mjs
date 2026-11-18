import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const suites = {
  boundaries: { dir: ".", count: 15 },
  web: { dir: "apps/web", count: 686, shards: 2 },
  engine: { dir: "apps/engine", count: 1066, shards: 2 },
  api: { dir: "apps/api", count: 1503, shards: 2 },
  admin: { dir: "apps/admin", count: 291 },
  marketing: { dir: "apps/marketing", count: 107 },
  support: { dir: "apps/support", count: 54 },
  ui: { dir: "packages/ui", count: 20 },
  worker: { dir: "apps/worker", count: 150 },
  database: { dir: "packages/database", count: 380 },
  config: { dir: "packages/config", count: 262 },
  shared: { dir: "packages/shared", count: 440 },
  providers: { dir: "packages/providers", count: 154 },
  contracts: { dir: "packages/contracts", count: 133 },
  "test-harness": { dir: "tools/test-harness", count: 29 },
  "news-recovery-integration": { dir: ".", count: 27, integration: true },
  "database-integration": { dir: "packages/database", count: 1030, integration: true },
  "api-integration": { dir: "apps/api", count: 1201, integration: true, shards: 2 },
  "engine-integration": { dir: "apps/engine", count: 585, integration: true },
  "worker-integration": { dir: "apps/worker", count: 14, integration: true },
  "test-harness-integration": { dir: "tools/test-harness", count: 4, integration: true },
  "qualification-integration": {
    dir: ".",
    count: 39,
    integration: true,
    script: "test:qualification:integration",
  },
};

// Suites whose unit run also enforces the coverage thresholds in their Vitest config (T-02).
// Unsharded suites enforce them in the run itself. Sharded suites write blob reports with
// coverage data, then one merge step enforces the thresholds over the whole suite, because a
// single shard covers only part of the code.
export const coverageSuites = new Set(["engine", "api", "database", "shared"]);

export const groups = {
  "web-1": [["web", 1]],
  "web-2": [["web", 2]],
  backend: [
    ["engine", 1],
    ["engine", 2],
    ["api", 1],
    ["api", 2],
  ],
  supporting: [
    "admin",
    "marketing",
    "support",
    "ui",
    "boundaries",
    "config",
    "shared",
    "database",
    "contracts",
    "providers",
    "worker",
    "test-harness",
  ].map((name) => [name, 1]),
  "database-integration": [["database-integration", 1]],
  "api-integration-1": [["api-integration", 1]],
  "api-integration-2": [["api-integration", 2]],
  "engine-integration": [
    ["engine-integration", 1],
    ["news-recovery-integration", 1],
  ],
  "lifecycle-integration": [
    ["worker-integration", 1],
    ["qualification-integration", 1],
    ["test-harness-integration", 1],
  ],
};

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const id = (name, shard) => `${name}-${shard}`;

export function identity() {
  return {
    sha:
      process.env.GITHUB_SHA ??
      spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim(),
    run: process.env.GITHUB_RUN_ID ?? "local",
    attempt: process.env.GITHUB_RUN_ATTEMPT ?? "1",
  };
}

function command(name) {
  if (name === "news-recovery-integration")
    return "vitest run tests/integration/news-rules-recovery.integration.test.ts --maxWorkers=1 --hookTimeout=30000";
  if (name === "boundaries") return "vitest run tests/boundaries";
  const suite = suites[name];
  const script = readJson(resolve(root, suite.dir, "package.json")).scripts[
    suite.script ?? (suite.integration ? "test:integration" : "test")
  ];
  assert.match(script, /^vitest run(?: |$)/, `Unsupported test script: ${name}`);
  return script;
}

// The unit command, plus `--coverage` for coverage suites. The package must keep
// `test:coverage` equal to `test --coverage`, so the thresholds CI enforces are the package's own.
function unitCommand(name) {
  const script = command(name);
  if (!coverageSuites.has(name)) return script;
  const pkg = readJson(resolve(root, suites[name].dir, "package.json")).scripts;
  assert.equal(pkg["test:coverage"], `${script} --coverage`, `test:coverage drifted: ${name}`);
  return `${script} --coverage`;
}

// A shard sees only part of the code, so its own thresholds are switched off. The merge step
// enforces the real ones.
const SHARD_NO_THRESHOLDS =
  " --coverage.thresholds.lines=0 --coverage.thresholds.branches=0" +
  " --coverage.thresholds.functions=0 --coverage.thresholds.statements=0";

// Vitest exits 0 when a merge holds no coverage at all ("Unknown% (0/0)"). Read the summary the
// configs emit and reject an empty one.
function assertCoverageNotEmpty(name) {
  const path = resolve(root, suites[name].dir, "coverage", "coverage-summary.json");
  assert.ok(existsSync(path), `Merged coverage is empty: ${name}`);
  const { total } = readJson(path);
  assert.ok(
    total?.lines?.total > 0 && total?.functions?.total > 0,
    `Merged coverage is empty: ${name}`,
  );
}

function execute(script, cwd) {
  const result = spawnSync("bash", ["-euo", "pipefail", "-c", `pnpm exec ${script}`], {
    cwd,
    stdio: "inherit",
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, `Command failed: ${script}`);
}

function normalize(path) {
  const name = relative(root, path).replaceAll("\\", "/");
  assert.ok(name && !name.startsWith("../") && !isAbsolute(name), `Outside repository: ${path}`);
  return name;
}

function unique(values, label) {
  assert.equal(new Set(values).size, values.length, `Duplicate ${label}`);
  return [...values].sort();
}

export function discoverApplicationTests() {
  const result = spawnSync(
    "git",
    [
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "apps",
      "packages",
      "tests",
      "tools",
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(result.status, 0, result.stderr);
  return unique(
    result.stdout
      .split("\n")
      .filter(
        (file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file) && existsSync(resolve(root, file)),
      ),
    "application tests",
  );
}

export function checkFileCoverage(inventories, discovered) {
  assert.deepEqual(
    unique(inventories.flat(), "cross-suite file execution"),
    unique(discovered, "discovered application tests"),
    "Incomplete application test discovery",
  );
}

export function checkReport(record, report) {
  assert.equal(record.exit, 0, `Incomplete command: ${record.id}`);
  assert.equal(report.success, true, `Failed report: ${record.id}`);
  for (const key of [
    "numFailedTests",
    "numPendingTests",
    "numTodoTests",
    "numFailedTestSuites",
    "numPendingTestSuites",
  ]) {
    assert.equal(report[key], 0, `${record.id}: ${key}`);
  }
  const files = unique(
    report.testResults.map((file) => file.name),
    "reported files",
  );
  assert.deepEqual(files, unique(record.selected, "selected files"), `File manifest: ${record.id}`);
  assert.ok(files.length > 0, `Empty shard: ${record.id}`);
  let count = 0;
  for (const file of report.testResults) {
    assert.equal(file.status, "passed", file.name);
    assert.equal(file.message, "", file.name);
    assert.ok(file.assertionResults.length > 0, `No assertions: ${file.name}`);
    // Existing test.each cases can share both display name and source location.
    // Count every executed instance; reject overlap at the shard/file boundary.
    for (const test of file.assertionResults) {
      assert.equal(test.status, "passed", `${file.name}: ${test.fullName}`);
      assert.deepEqual(test.failureMessages, []);
      count++;
    }
  }
  assert.equal(report.numTotalTests, count, `${record.id}: total count`);
  assert.equal(report.numPassedTests, count, `${record.id}: passed count`);
  return count;
}

export async function run(group, directory) {
  assert.ok(Object.hasOwn(groups, group), `Unknown group: ${group}`);
  const { BaseSequencer, version } = await import("vitest/node");
  assert.equal(version, "5.0.5", "Revalidate shard planning when Vitest changes");
  mkdirSync(directory, { recursive: true });
  for (const [name, shard] of groups[group]) {
    const suite = suites[name];
    const cwd = resolve(root, suite.dir);
    const key = id(name, shard);
    const script = unitCommand(name);
    const blobDir = resolve(directory, "..", "coverage-blobs", name);
    const sharded = coverageSuites.has(name) && suite.shards;
    if (sharded && shard === 1) rmSync(blobDir, { recursive: true, force: true });
    if (coverageSuites.has(name) && !suite.shards)
      rmSync(resolve(cwd, "coverage"), { recursive: true, force: true });
    const shardFlag = suite.shards ? ` --shard=${shard}/${suite.shards}` : "";
    const fullPath = resolve(directory, `${key}.full.json`);
    const selectedPath = resolve(directory, `${key}.selected.json`);
    const reportPath = resolve(directory, `${key}.report.json`);
    const list = command(name).replace(/^vitest run/, "vitest list --filesOnly");
    execute(`${list} --json=${quote(fullPath)}`, cwd);
    // In 4.1.11 through 5.0.5, list --filesOnly ignores --shard. Use the installed public
    // sequencer, then independently compare its prediction with executed files.
    const discovered = readJson(fullPath);
    const planned = suite.shards
      ? await new BaseSequencer({
          config: { root: cwd, shard: { index: shard, count: suite.shards } },
        }).shard(discovered.map((file) => ({ moduleId: file.file })))
      : discovered.map((file) => ({ moduleId: file.file }));
    writeJson(
      selectedPath,
      planned.map((file) => ({ file: file.moduleId })),
    );
    const record = {
      ...identity(),
      id: key,
      name,
      shard,
      shards: suite.shards ?? 1,
      command: `${script}${shardFlag}`,
      full: unique(
        readJson(fullPath).map((file) => normalize(file.file)),
        "full inventory",
      ),
      selected: unique(
        readJson(selectedPath).map((file) => normalize(file.file)),
        "shard inventory",
      ),
      exit: null,
    };
    const recordPath = resolve(directory, `${key}.record.json`);
    writeJson(recordPath, record);
    // Prerequisites are built once and validated before this wrapper runs.
    // The package's exact Vitest script body, flags, filters and config are retained.
    execute(
      `${script}${shardFlag}${sharded ? SHARD_NO_THRESHOLDS : ""} --reporter=verbose --reporter=json --includeTaskLocation --outputFile.json=${quote(reportPath)}${sharded ? ` --reporter=blob --outputFile.blob=${quote(resolve(blobDir, `${key}.blob.json`))}` : ""}`,
      cwd,
    );
    if (coverageSuites.has(name) && !suite.shards) assertCoverageNotEmpty(name);
    const report = readJson(reportPath);
    for (const file of report.testResults) file.name = normalize(file.name);
    record.exit = 0;
    record.passed = checkReport(record, report);
    writeJson(reportPath, report);
    writeJson(recordPath, record);
    console.log(`${key}: ${record.passed} passed; ${record.selected.length} files`);
  }
  // Enforce the coverage thresholds once per sharded suite, over all of its shards.
  for (const name of new Set(groups[group].map(([suiteName]) => suiteName))) {
    const suite = suites[name];
    if (!coverageSuites.has(name) || !suite.shards) continue;
    const blobDir = resolve(directory, "..", "coverage-blobs", name);
    const blobs = existsSync(blobDir)
      ? readdirSync(blobDir).filter((file) => file.endsWith(".blob.json"))
      : [];
    assert.equal(blobs.length, suite.shards, `Missing coverage blob reports: ${name}`);
    rmSync(resolve(root, suite.dir, "coverage"), { recursive: true, force: true });
    execute(
      `vitest run --merge-reports=${quote(blobDir)} --coverage --reporter=dot`,
      resolve(root, suite.dir),
    );
    assertCoverageNotEmpty(name);
    console.log(`${name}: coverage thresholds met over ${suite.shards} shards`);
  }
}

export function aggregate(directory, expectedIdentity = identity(), publish = true) {
  const files = readdirSync(directory, { recursive: true }).map((file) => resolve(directory, file));
  const records = files.filter((file) => file.endsWith(".record.json")).map(readJson);
  const expected = Object.entries(groups).flatMap(([, group]) =>
    group.map(([name, shard]) => id(name, shard)),
  );
  assert.deepEqual(
    unique(
      records.map((record) => record.id),
      "shard records",
    ),
    [...expected].sort(),
    "Missing/unexpected shard",
  );
  assert.deepEqual(
    files
      .filter((file) => file.endsWith(".report.json"))
      .map((file) => file.split("/").at(-1))
      .sort(),
    expected.map((key) => `${key}.report.json`).sort(),
    "Missing/duplicate/unexpected report",
  );
  const result = { ...expectedIdentity, units: 0, integration: 0, suites: {}, shards: {} };
  const inventories = [];
  for (const [name, suite] of Object.entries(suites)) {
    const selected = records
      .filter((record) => record.name === name)
      .sort((a, b) => a.shard - b.shard);
    const full = selected[0].full;
    inventories.push(full);
    const union = [];
    let count = 0;
    for (const record of selected) {
      for (const [key, value] of Object.entries(expectedIdentity))
        assert.equal(record[key], value, `Artifact ${key}`);
      assert.equal(record.shards, suite.shards ?? 1);
      assert.equal(record.id, id(name, record.shard));
      assert.equal(
        record.command,
        `${unitCommand(name)}${suite.shards ? ` --shard=${record.shard}/${suite.shards}` : ""}`,
      );
      assert.deepEqual(record.full, full, `Inconsistent discovery: ${name}`);
      const reportFile = files.find((file) => file.endsWith(`/${record.id}.report.json`));
      const passed = checkReport(record, readJson(reportFile));
      assert.equal(record.passed, passed);
      result.shards[record.id] = { passed, files: record.selected.length };
      union.push(...record.selected);
      count += passed;
    }
    assert.deepEqual(
      unique(union, `${name} shard overlap`),
      unique(full, `${name} full manifest`),
      `Incomplete shard union: ${name}`,
    );
    assert.equal(count, suite.count, `Baseline test count: ${name}`);
    result.suites[name] = count;
    result[suite.integration ? "integration" : "units"] += count;
  }
  checkFileCoverage(inventories, discoverApplicationTests());
  assert.equal(result.units, 5290);
  assert.equal(result.integration, 2900);
  writeJson(resolve(directory, "summary.json"), result);
  const summary = `Verified ${result.units}/${result.units} units and ${result.integration}/${result.integration} integration tests. All shard files are present exactly once.\n\n${Object.entries(
    result.shards,
  )
    .map(([key, value]) => `- ${key}: ${value.passed} passed (${value.files} files)`)
    .join("\n")}\n\nAll current application test files are selected exactly once.\n`;
  if (publish) {
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  return result;
}

export function checkNeeds(needs, eventName = process.env.GITHUB_EVENT_NAME) {
  const full = ["prerequisites", "checks", "lint", "typecheck", "unit", "integration"];
  assert.deepEqual(
    Object.keys(needs).sort(),
    ["selection", "documentation", ...full].sort(),
    "Missing mandatory dependency",
  );
  assert.equal(needs.selection.result, "success", "Classifier must succeed");
  const mode = needs.selection.outputs?.mode;
  assert.ok(mode === "full" || mode === "docs", "Invalid classifier mode");
  if (eventName !== "pull_request") assert.equal(mode, "full", "Non-PR events require full CI");
  assert.equal(needs.documentation.result, mode === "docs" ? "success" : "skipped");
  for (const name of full)
    assert.equal(
      needs[name].result,
      mode === "full" ? "success" : "skipped",
      `Mandatory job ${name}`,
    );
  return mode;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, arg, directory] = process.argv.slice(2);
  if (mode === "run") await run(arg, resolve(directory));
  else if (mode === "aggregate") aggregate(resolve(arg));
  else if (mode === "gate") checkNeeds(JSON.parse(process.env.CI_NEEDS));
  else throw new Error(`Unknown mode: ${mode}`);
}
