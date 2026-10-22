import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { groups } from "./tests.mjs";

const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
// Deliberately fixed layout: structural edits require review of these safety assertions.
const jobs = Object.fromEntries(
  [...workflow.matchAll(/^  ([a-z]+):\n([\s\S]*?)(?=^  [a-z]+:\n|$(?![\s\S]))/gm)]
    .filter(([, name]) => !["push", "pull_request", "contents"].includes(name))
    .map(([, name, body]) => [name, body]),
);

test("workflow keeps trusted selection and authoritative mode-specific validation", () => {
  assert.deepEqual(
    Object.keys(jobs).sort(),
    [
      "selection",
      "documentation",
      "prerequisites",
      "checks",
      "lint",
      "typecheck",
      "unit",
      "integration",
      "validate",
    ].sort(),
  );
  assert.match(workflow, /on:\n  pull_request:\n  push:\n    branches:\n      - main/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(
    workflow,
    /cancel-in-progress: \$\{\{ github.event_name == 'pull_request' && github.event.action == 'synchronize' \}\}/,
  );
  assert.doesNotMatch(workflow, /pull_request_target|continue-on-error|self-hosted/);
  assert.match(jobs.selection, /git show "\$PR_BASE_SHA:scripts\/ci\/classify.mjs"/);
  assert.match(jobs.selection, /persist-credentials: false/);
  assert.doesNotMatch(jobs.selection, /run: node scripts\/ci\/classify/);
  assert.match(jobs.documentation, /needs: selection/);
  assert.match(jobs.documentation, /if: \$\{\{ needs.selection.outputs.mode == 'docs' \}\}/);
  assert.match(jobs.documentation, /run: node scripts\/ci\/classify.mjs --verify-docs --format/);
  assert.match(jobs.documentation, /run: pnpm install --frozen-lockfile/);
  for (const name of ["prerequisites", "checks", "lint", "typecheck", "unit", "integration"]) {
    assert.match(jobs[name], /if: \$\{\{ needs.selection.outputs.mode == 'full' \}\}/, name);
    assert.match(jobs[name], /needs: (selection|\[selection, prerequisites\])/);
  }
  assert.match(jobs.validate, /if: \$\{\{ always\(\) \}\}/);
  assert.match(
    jobs.validate,
    /needs: \[selection, documentation, prerequisites, checks, lint, typecheck, unit, integration\]/,
  );
  const gate = jobs.validate.indexOf("node scripts/ci/tests.mjs gate");
  const aggregate = jobs.validate.indexOf(
    'node scripts/ci/tests.mjs aggregate "$RUNNER_TEMP/ci-reports"',
  );
  assert.ok(gate > 0 && aggregate > gate);
  assert.match(jobs.validate, /merge-multiple: false/);
  const guarded = jobs.validate
    .slice(gate)
    .match(/if: \$\{\{ success\(\) && needs.selection.outputs.mode == 'full' \}\}/g);
  assert.equal(
    guarded.length,
    3,
    "Download, aggregate and coverage publication require full mode and prior success",
  );
});

test("workflow retains all verification commands, build identity checks and exact group mapping", () => {
  for (const command of [
    "pnpm build",
    "pnpm audit --audit-level moderate",
    "pnpm format:check",
    "pnpm db:check",
    "node --test scripts/ci/*.test.mjs",
    'node scripts/ci/tests.mjs run supporting "$RUNNER_TEMP/ci-reports"',
  ])
    assert.ok(jobs.checks.includes(command), command);
  assert.match(jobs.lint, /run: pnpm lint/);
  assert.match(jobs.typecheck, /run: pnpm typecheck/);
  const unit = jobs.unit.match(/group: \[([^\]]+)\]/)[1].split(", ");
  const integration = [...jobs.integration.matchAll(/^          - ([a-z0-9-]+)$/gm)].map(
    ([, name]) => name,
  );
  assert.deepEqual([...unit, "supporting", ...integration].sort(), Object.keys(groups).sort());
  assert.equal(
    6 + unit.length + integration.length,
    14,
    "Executed full jobs, including selection and validate",
  );
  for (const name of ["checks", "lint", "typecheck", "unit", "integration"]) {
    const job = jobs[name];
    const restore = job.indexOf(
      'node scripts/ci/build-artifact.mjs restore "$RUNNER_TEMP/ci-build"',
    );
    assert.ok(restore > 0);
    assert.match(
      job,
      /name: builds-\$\{\{ github.sha \}\}-\$\{\{ github.run_id \}\}-\$\{\{ github.run_attempt \}\}/,
    );
    assert.ok(
      restore < job.search(/run: (pnpm (build|lint|typecheck)|node scripts\/ci\/tests.mjs run)/),
    );
  }
  assert.match(jobs.integration, /image: postgres:17-alpine/);
  assert.match(jobs.integration, /image: redis:7-alpine/);
  assert.match(jobs.integration, /fail-fast: false/);
  assert.match(jobs.unit, /fail-fast: false/);
  for (const name of ["checks", "unit", "integration"])
    assert.match(jobs[name], /if-no-files-found: error/);
});
