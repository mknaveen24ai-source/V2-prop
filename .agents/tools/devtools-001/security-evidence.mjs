import { mkdirSync, existsSync, copyFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const names = {
  gitleaks: ["gitleaks-history.json", "gitleaks-summary.json"],
  osv: ["osv.json"],
  semgrep: ["semgrep.json", "semgrep-summary.json"],
  trivy: ["trivy-postgres.json", "trivy-summary.json"],
  syft: ["sbom.cdx.json"],
  scorecard: ["scorecard.json"],
};
export function artifactNames(name) {
  if (!names[name]) throw Error("Unknown scanner");
  return names[name];
}
export function failEvidence(evidence, name, reason, exit = null) {
  mkdirSync(path.join(evidence, "original-scans"), { recursive: true, mode: 0o700 });
  for (const filename of artifactNames(name)) {
    const target = path.join(evidence, filename);
    const original = path.join(evidence, "original-scans", filename);
    if (existsSync(target) && !existsSync(original)) copyFileSync(target, original);
    writeFileSync(
      target,
      JSON.stringify(
        { status: "FAIL", tool: name, exit, error: reason, recorded_at: new Date().toISOString() },
        null,
        2,
      ),
    );
  }
}
