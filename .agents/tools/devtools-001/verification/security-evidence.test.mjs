import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { artifactNames, failEvidence } from "../security-evidence.mjs";
const evidence = fileURLToPath(new URL("../../../../output/devtools-001/", import.meta.url));
mkdirSync(evidence, { recursive: true });
for (const name of ["gitleaks", "semgrep", "trivy"])
  test(`${name}: missing/failed scans invalidate report and summary while preserving prior evidence`, () => {
    const dir = mkdtempSync(path.join(evidence, "negative-scan-"));
    const original = [{ synthetic: "old success" }];
    for (const file of artifactNames(name))
      writeFileSync(path.join(dir, file), JSON.stringify(original));
    for (const reason of [
      "Scan has not completed and validated",
      "Scanner executable missing",
      "Scanner execution or report validation failed",
    ]) {
      failEvidence(dir, name, reason);
      for (const file of artifactNames(name)) {
        const now = JSON.parse(readFileSync(path.join(dir, file), "utf8"));
        assert.equal(now.status, "FAIL");
        assert.equal(now.error, reason);
        assert.deepEqual(
          JSON.parse(readFileSync(path.join(dir, "original-scans", file), "utf8")),
          original,
        );
      }
    }
  });
