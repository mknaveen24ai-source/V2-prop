import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const source = new URL(
  "../../../packages/shared/src/challenge-products/rolling-prices.ts",
  import.meta.url,
);
const artifact = new URL("../src/data/weekly-products.json", import.meta.url);
const PLANS = ["ONE_STEP", "TWO_STEP"];
const SIZE_PATTERN = /^\d+\.00000000$/;
const FEE_PATTERN = /^\d+\.\d{8}$/;

/** Strictly parses one `PLAN: Object.freeze({ "size": "fee", ... })` block of APPROVED_EVALUATION_PRICES. */
function parsePlanBlock(text, plan) {
  const pattern = new RegExp(`\\b${plan}: Object\\.freeze\\((\\{[^{}]*\\})\\)`);
  const match = pattern.exec(text);
  if (!match) throw new Error(`Approved price block ${plan} could not be read`);
  const entries = [];
  const body = match[1].slice(1, -1).trim();
  for (const line of body.split(",")) {
    if (line.trim() === "") continue;
    const entry = /^\s*"([^"]+)":\s*"([^"]+)"\s*$/.exec(line);
    if (!entry) throw new Error(`Approved price block ${plan} contains an unexpected key`);
    entries.push([entry[1], entry[2]]);
  }
  return entries;
}

export async function verifyWeeklyCatalogue(write = false) {
  const text = await readFile(source, "utf8");
  const declared =
    /export const APPROVED_EVALUATION_PRICES\b[\s\S]*?Object\.freeze\(\{([\s\S]*?)\}\);/.exec(text);
  if (!declared) throw new Error("Approved evaluation prices could not be read");
  const planKeys = [...declared[1].matchAll(/^\s{2}([A-Z_]+): Object\.freeze\(/gm)].map(
    (match) => match[1],
  );
  if (planKeys.join() !== PLANS.join())
    throw new Error("Approved evaluation prices contain an unknown or missing plan");
  const catalogue = {};
  for (const plan of PLANS) {
    const tiers = parsePlanBlock(text, plan).map(([size, fee]) => {
      if (!SIZE_PATTERN.test(size) || !FEE_PATTERN.test(fee))
        throw new Error("Weekly catalogue contains invalid display values");
      const accountSize = size.split(".")[0];
      return {
        accountSize,
        displaySize: "$" + BigInt(accountSize).toLocaleString("en-US"),
        weeklyFee: fee,
      };
    });
    const sizes = tiers.map((tier) => BigInt(tier.accountSize));
    if (new Set(sizes).size !== sizes.length || sizes.length !== 5)
      throw new Error("Weekly catalogue must list five distinct sizes per plan");
    catalogue[plan] = tiers.sort((a, b) =>
      BigInt(a.accountSize) < BigInt(b.accountSize) ? -1 : 1,
    );
  }
  const generated = JSON.stringify(catalogue, null, 2) + "\n";
  if (write) await writeFile(artifact, generated);
  else if ((await readFile(artifact, "utf8")) !== generated)
    throw new Error(
      "Public weekly catalogue differs from shared authority; run node scripts/weekly-catalog.mjs --write",
    );
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  await verifyWeeklyCatalogue(process.argv.includes("--write"));
