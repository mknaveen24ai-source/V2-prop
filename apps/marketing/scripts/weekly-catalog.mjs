import { readFile, writeFile } from "node:fs/promises";
const source = new URL("../../../packages/shared/src/challenge-products/index.ts", import.meta.url);
const artifact = new URL("../src/data/weekly-products.json", import.meta.url);
export async function verifyWeeklyCatalogue(write = false) {
  const text = await readFile(source, "utf8");
  const match = /export const PROP_VENTURAS_PRICES = (\{[\s\S]*?\}) as const;/.exec(text);
  if (!match) throw new Error("Shared weekly product constant could not be read");
  const prices = JSON.parse(match[1].replace(/,\s*}/g, "}"));
  const tiers = Object.entries(prices).map(([size, fee]) => {
    if (!/^\d+\.00000000$/.test(size) || typeof fee !== "string" || !/^\d+\.00000000$/.test(fee))
      throw new Error("Weekly catalogue contains invalid display values");
    const accountSize = size.split(".")[0];
    return {
      accountSize,
      displaySize: "$" + BigInt(accountSize).toLocaleString("en-US"),
      weeklyFee: fee,
    };
  });
  const generated = JSON.stringify(tiers, null, 2) + "\n";
  if (write) await writeFile(artifact, generated);
  else if ((await readFile(artifact, "utf8")) !== generated)
    throw new Error(
      "Public weekly catalogue differs from shared authority; run node scripts/weekly-catalog.mjs --write",
    );
}
if (process.argv[1] === new URL(import.meta.url).pathname)
  await verifyWeeklyCatalogue(process.argv.includes("--write"));
