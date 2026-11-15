// Bundle-size guard for the trader web app (PV-PROD-READY-001, FE-02).
// Run after `vite build`:  node scripts/check-bundle-size.mjs [--table] [--budget-scale=<number>]
// No dependencies. Exits 1 when the entry chunk or the initial JavaScript is over budget.
//
// "Initial" JavaScript = the entry script in dist/index.html, its modulepreload links and every
// chunk the entry imports statically. A route chunk is loaded on top of that, so the landing and
// first signed-in page numbers add the static closure of their route chunk.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// Measured on 2026-11-15: entry 461.95 kB, initial JS 639.04 kB (200.54 kB gzip), landing 701.54 kB, signed-in 820.80 kB.
// Margin: about 5 percent above the measured value. Raise a budget only with a reason in the commit.
export const BUDGETS = {
  entryRawBytes: 485_000,
  initialJsRawBytes: 670_000,
  initialJsGzipBytes: 211_000,
  landingJsRawBytes: 737_000,
  signedInJsRawBytes: 862_000,
};

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fail = (message) => {
  console.error(`check-bundle-size: ${message}`);
  process.exit(1);
};
const distArg = process.argv.find((a) => a.startsWith("--dist="));
const dist = distArg ? resolve(distArg.slice("--dist=".length)) : join(root, "dist");
const assets = join(dist, "assets");

// --budget-scale may only tighten the budgets (used to prove the guard fails); it can never loosen them.
const scaleArg = process.argv.find((a) => a.startsWith("--budget-scale="));
const scale = scaleArg ? Number(scaleArg.split("=")[1]) : 1;
if (!Number.isFinite(scale) || scale <= 0 || scale > 1)
  fail("--budget-scale must be a number above 0 and at most 1 (it can only tighten the budgets)");

if (!existsSync(join(dist, "index.html")) || !existsSync(assets))
  fail(`no build found in ${dist}. Run "pnpm --filter @propfirm/web build" first.`);
const files = readdirSync(assets).filter((f) => /\.(js|css)$/.test(f));
const info = new Map();
for (const f of files) {
  const buf = readFileSync(join(assets, f));
  info.set(f, {
    raw: buf.length,
    gzip: gzipSync(buf).length,
    text: f.endsWith(".js") ? buf.toString("utf8") : "",
  });
}

const html = readFileSync(join(dist, "index.html"), "utf8");
const assetName = (href) => href.replace(/^.*\/assets\//, "");
const entry = assetName(/<script[^>]+type="module"[^>]+src="([^"]+)"/.exec(html)?.[1] ?? "");
if (!info.has(entry)) fail("entry chunk not found in dist/index.html");
const preloads = [...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="([^"]+)"/g)].map((m) =>
  assetName(m[1]),
);

/** Static closure: `from"./x.js"` and `import"./x.js"` (not `import("./x.js")`, which is lazy). */
function closure(start, seen = new Set()) {
  if (seen.has(start)) return seen;
  if (!info.has(start)) fail(`chunk ${start} is imported but missing from ${assets}`);
  seen.add(start);
  for (const m of info.get(start).text.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g))
    closure(m[1], seen);
  return seen;
}
const sum = (names) =>
  [...names].reduce((a, n) => ({ raw: a.raw + info.get(n).raw, gzip: a.gzip + info.get(n).gzip }), {
    raw: 0,
    gzip: 0,
  });

const initial = new Set([...closure(entry), ...preloads.flatMap((p) => [...closure(p)])]);
const route = (prefix) => {
  const name = files.find((f) => f.startsWith(`${prefix}-`) && f.endsWith(".js"));
  if (!name) fail(`route chunk ${prefix} not found`);
  return new Set([...initial, ...closure(name)]);
};
const initialSum = sum(initial);
const landing = sum(route("landing-route"));
const signedIn = sum(route("trader-shell-route"));
const kb = (n) => (n / 1000).toFixed(2).padStart(8);

if (process.argv.includes("--table")) {
  console.log("file".padEnd(52), "raw kB".padStart(9), "gzip kB".padStart(9), " first load");
  for (const [f, v] of [...info].sort((a, b) => b[1].raw - a[1].raw)) {
    console.log(f.padEnd(52), kb(v.raw), kb(v.gzip), initial.has(f) ? "  initial" : "");
  }
}
console.log(
  `entry          ${entry}  raw ${kb(info.get(entry).raw)} kB  gzip ${kb(info.get(entry).gzip)} kB`,
);
console.log(
  `initial JS     ${initial.size} chunks  raw ${kb(initialSum.raw)} kB  gzip ${kb(initialSum.gzip)} kB`,
);
console.log(`landing (/)    raw ${kb(landing.raw)} kB  gzip ${kb(landing.gzip)} kB`);
console.log(`signed-in /app raw ${kb(signedIn.raw)} kB  gzip ${kb(signedIn.gzip)} kB`);

const checks = [
  ["entry chunk raw", info.get(entry).raw, BUDGETS.entryRawBytes],
  ["initial JS raw", initialSum.raw, BUDGETS.initialJsRawBytes],
  ["initial JS gzip", initialSum.gzip, BUDGETS.initialJsGzipBytes],
  ["landing JS raw", landing.raw, BUDGETS.landingJsRawBytes],
  ["signed-in JS raw", signedIn.raw, BUDGETS.signedInJsRawBytes],
];
let failed = false;
for (const [label, value, budget] of checks) {
  const limit = Math.floor(budget * scale);
  const ok = value <= limit;
  failed ||= !ok;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${value} <= ${limit}`);
}
if (failed) {
  console.error("Bundle-size budget exceeded. Split the code or raise the budget with a reason.");
  process.exit(1);
}
