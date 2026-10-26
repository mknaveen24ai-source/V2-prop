// L-01: copies the PUBLISHED legal documents from the API into src/data/policy-snapshot.json.
//
// The marketing site is static under a strict CSP and never fetches text in the browser, so this is a
// deliberate, founder-run step (it needs network access; the build and the tests never do):
//   node scripts/sync-policies.mjs --api https://api.example.com
// then review the diff and rebuild. Only a document the founder published is copied: a DRAFT (or no
// document) is skipped and its page keeps the built-in text marked DRAFT — REQUIRES LEGAL REVIEW.
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

export const POLICY_TYPES = ["TERMS", "PRIVACY", "RISK_DISCLOSURE", "REFUND", "PAYOUT"];
const LEGACY_VERSION = "legacy-unversioned";

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Builds the snapshot from the API's page views (`GET /api/v1/policies/:type` bodies, `data` only).
 * Throws when a "published" document does not match its own content hash.
 */
export function snapshotFromViews(views, generatedAt) {
  const documents = {};
  const skipped = [];
  for (const type of POLICY_TYPES) {
    const view = views[type];
    const display = isRecord(view) && isRecord(view.display) ? view.display : null;
    const document = display !== null && isRecord(display.document) ? display.document : null;
    if (display === null || display.kind !== "PUBLISHED" || document === null) {
      skipped.push(type);
      continue;
    }
    if (document.documentType !== type || document.legacy === true) {
      throw new Error(`${type}: the API returned an unexpected document`);
    }
    if (
      typeof document.content !== "string" ||
      sha256(document.content) !== document.contentSha256
    ) {
      throw new Error(`${type}: the content does not match its SHA-256; nothing was written`);
    }
    const history = Array.isArray(view.history) ? view.history : [];
    documents[type] = {
      version: document.version,
      title: document.title,
      content: document.content,
      contentSha256: document.contentSha256,
      publishedAt: document.publishedAt,
      effectiveAt: document.effectiveAt,
      history: history
        .filter(
          (entry) => isRecord(entry) && entry.version !== LEGACY_VERSION && entry.legacy !== true,
        )
        .map((entry) => ({ version: entry.version, effectiveAt: entry.effectiveAt })),
    };
  }
  return { snapshot: { generatedAt, documents }, skipped };
}

async function main() {
  const flag = process.argv.indexOf("--api");
  const api = flag === -1 ? process.env.POLICY_SYNC_API_URL : process.argv[flag + 1];
  if (!api) throw new Error("Pass --api <origin> or set POLICY_SYNC_API_URL");
  const origin = new URL(api);
  if (
    origin.protocol !== "https:" &&
    origin.hostname !== "localhost" &&
    origin.hostname !== "127.0.0.1"
  ) {
    throw new Error("The API origin must use https (or be localhost)");
  }
  const views = {};
  for (const type of POLICY_TYPES) {
    const response = await fetch(new URL(`/api/v1/policies/${type}`, origin), {
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`${type}: the API answered ${response.status}`);
    const body = await response.json();
    views[type] = isRecord(body) ? body.data : undefined;
  }
  const { snapshot, skipped } = snapshotFromViews(views, new Date().toISOString());
  const snapshotFile = fileURLToPath(new URL("../src/data/policy-snapshot.json", import.meta.url));
  await writeFile(snapshotFile, `${JSON.stringify(snapshot, null, 2)}\n`);
  console.log(
    `Wrote ${Object.keys(snapshot.documents).length} published document(s). Still built-in DRAFT: ${skipped.join(", ") || "none"}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
