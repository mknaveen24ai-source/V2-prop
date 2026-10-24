// O-01: `node --test scripts/observability/check-rules.test.mjs` runs promtool (pinned image) over
// ops/alerts.yml: rule syntax, the scrape config, and the unit test for every alert.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("ops/alerts.yml passes promtool check and every alert unit test", () => {
  const result = spawnSync("scripts/observability/check-rules.sh", {
    cwd: new URL("../..", import.meta.url),
    encoding: "utf8",
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /SUCCESS: 12 rules found/);
  assert.doesNotMatch(result.stdout, /FAILED/);
});
