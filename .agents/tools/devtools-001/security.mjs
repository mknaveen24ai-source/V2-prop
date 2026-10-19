import { artifactNames, failEvidence } from "./security-evidence.mjs";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  writeFileSync,
  existsSync,
  readFileSync,
  copyFileSync,
  unlinkSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const evidence = path.join(root, "output/devtools-001");
const bin = path.join(evidence, "bin");
const py = path.join(evidence, "python-tools/bin");
mkdirSync(evidence, { recursive: true });
const choices = {
  trivy: [
    path.join(bin, "trivy"),
    [
      "image",
      "--cache-dir",
      path.join(evidence, "trivy-cache"),
      "--timeout",
      "90s",
      "--scanners",
      "vuln",
      "--format",
      "json",
      "postgres:17-alpine",
    ],
  ],
  gitleaks: [
    path.join(bin, "gitleaks"),
    [
      "git",
      ".",
      "--redact=100",
      "--report-format",
      "json",
      "--report-path",
      path.join(evidence, "security-gitleaks-working.json"),
    ],
  ],
  osv: [
    path.join(bin, "osv-scanner"),
    ["scan", "source", "--lockfile=pnpm-lock.yaml", "--format=json"],
  ],
  semgrep: [
    path.join(py, "semgrep"),
    [
      "scan",
      "--config",
      ".agents/tools/devtools-001/semgrep.yml",
      "--metrics=off",
      "--disable-version-check",
      "--json",
      "apps",
      "packages",
    ],
  ],
  syft: [path.join(bin, "syft"), ["scan", "file:pnpm-lock.yaml", "-o", "cyclonedx-json"]],
  scorecard: [
    path.join(bin, "scorecard"),
    ["--local=.", "--checks=Token-Permissions,Dangerous-Workflow,Security-Policy", "--format=json"],
  ],
};
const names = process.argv.slice(2);
if (!names.length || names.some((n) => !choices[n])) {
  console.error(
    "Select checks: node .agents/tools/devtools-001/security.mjs gitleaks osv semgrep trivy syft scorecard",
  );
  process.exit(2);
}
const summary = [];
for (const name of names) {
  const [cmd, args] = choices[name];
  const target = path.join(evidence, artifactNames(name)[0]);
  failEvidence(evidence, name, "Scan has not completed and validated");
  if (!existsSync(cmd)) {
    failEvidence(evidence, name, "Scanner executable missing");
    summary.push({ tool: name, status: "INSTALL_BLOCKED" });
    continue;
  }
  if (name === "gitleaks" && existsSync(path.join(evidence, "security-gitleaks-working.json")))
    unlinkSync(path.join(evidence, "security-gitleaks-working.json"));
  const result = spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 180000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, SEMGREP_SEND_METRICS: "off" },
  });
  let valid = false;
  try {
    if (result.error || result.status === null) throw Error("Scanner execution failed");
    const report = JSON.parse(
      name === "gitleaks"
        ? readFileSync(path.join(evidence, "security-gitleaks-working.json"), "utf8")
        : result.stdout,
    );
    valid =
      name === "gitleaks"
        ? Array.isArray(report)
        : name === "syft"
          ? report.bomFormat === "CycloneDX" && Array.isArray(report.components)
          : name === "scorecard"
            ? Array.isArray(report.checks) && report.checks.length > 0
            : name === "trivy"
              ? Array.isArray(report.Results) && report.Results.length > 0
              : Array.isArray(report.results);
    if (!valid) throw Error("Expected scanner report schema missing");
    writeFileSync(target, JSON.stringify(report, null, 2));
    if (name === "gitleaks")
      writeFileSync(
        path.join(evidence, "gitleaks-summary.json"),
        JSON.stringify(
          report.map((x) =>
            Object.fromEntries(
              ["RuleID", "File", "StartLine", "Commit", "Description"].map((k) => [k, x[k]]),
            ),
          ),
          null,
          2,
        ),
      );
    if (name === "semgrep")
      writeFileSync(
        path.join(evidence, "semgrep-summary.json"),
        JSON.stringify(
          report.results.map((x) => ({
            rule: x.check_id,
            path: x.path,
            line: x.start.line,
            severity: x.extra.severity,
            message: x.extra.message,
          })),
          null,
          2,
        ),
      );
    if (name === "trivy")
      writeFileSync(
        path.join(evidence, "trivy-summary.json"),
        JSON.stringify(
          report.Results.flatMap((x) =>
            (x.Vulnerabilities ?? []).map((v) =>
              Object.fromEntries(
                [
                  "VulnerabilityID",
                  "PkgName",
                  "InstalledVersion",
                  "FixedVersion",
                  "Severity",
                  "PrimaryURL",
                ].map((k) => [k, v[k]]),
              ),
            ),
          ),
          null,
          2,
        ),
      );
  } catch {
    valid = false;
    failEvidence(evidence, name, "Scanner execution or report validation failed", result.status);
  }
  if (name === "gitleaks" && existsSync(path.join(evidence, "security-gitleaks-working.json")))
    unlinkSync(path.join(evidence, "security-gitleaks-working.json"));
  writeFileSync(path.join(evidence, `security-${name}.log`), result.stderr ?? "");
  summary.push({
    tool: name,
    exit: result.status,
    status:
      result.error || !valid
        ? "RUNTIME_BLOCKED"
        : result.status === 0
          ? "COMPLETED_REVIEW_REPORT"
          : "FINDINGS_OR_ERROR_REVIEW_REPORT",
  });
}
writeFileSync(path.join(evidence, "security-run.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
if (summary.some((x) => x.status !== "COMPLETED_REVIEW_REPORT")) process.exitCode = 1;
