// F-02 planted scenarios and runtime measurement. Disposable, migrated database only:
//   APP_ENV=test DATABASE_URL=<disposable db> SEED_ALLOW_DATABASE=<its name> \
//     pnpm --filter @propfirm/test-harness fraud -- scenarios [--seed 1]
//   APP_ENV=test DATABASE_URL=<disposable db> SEED_ALLOW_DATABASE=<its name> \
//     pnpm --filter @propfirm/test-harness fraud -- runtime [--users 10000 --accounts 20000 \
//       --trades 1000000 --pattern random|harness-seed --plant]
// `scenarios` plants hedging and copy-trading cases plus near-miss controls, runs the Worker's
// trade-correlation scan and exits non-zero unless every case behaves as planned. `runtime`
// bulk-seeds closed trades, optionally plants the same cases inside that data, and reports how
// long the first full scan and the next incremental scan take and how many flags they raise.
import { parseArgs } from "node:util";
import pg from "pg";
import { assertSeedTarget } from "../seed/config.js";
import {
  measureTradeCorrelation,
  plantScenarioPlan,
  seedRuntimeDataset,
  verifyScenarioPlan,
} from "./run.js";
import { buildScenarioPlan, SCENARIO_SPECS } from "./scenarios.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: "string", default: "1" },
    users: { type: "string", default: "10000" },
    accounts: { type: "string", default: "20000" },
    trades: { type: "string", default: "1000000" },
    pattern: { type: "string", default: "random" },
    batch: { type: "string", default: "100000" },
    plant: { type: "boolean", default: false },
  },
});
const command = positionals[0];
if (command !== "scenarios" && command !== "runtime")
  throw new TypeError("Usage: fraud <scenarios|runtime> [options]");
if (values.pattern !== "random" && values.pattern !== "harness-seed")
  throw new TypeError("--pattern must be random or harness-seed");

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) throw new TypeError("DATABASE_URL is required");
assertSeedTarget(databaseUrl, process.env["SEED_ALLOW_DATABASE"]);

const seed = Number(values.seed);
const count = (value: string, label: string): number => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new RangeError(`${label} must be a positive whole number`);
  return parsed;
};
const db = new pg.Pool({ connectionString: databaseUrl, max: 4 });
try {
  const now = new Date();
  // Scenarios fill one one-day slot each; start them just far enough back that every trade is in the past.
  const slotDays = SCENARIO_SPECS.length + 1;
  const plan = buildScenarioPlan(seed, new Date(now.getTime() - slotDays * 86_400_000));
  if (command === "scenarios" || values.plant) {
    await plantScenarioPlan(db, plan, new Date(now.getTime() - (slotDays + 1) * 86_400_000));
  }
  let seeded: unknown;
  if (command === "runtime") {
    const started = performance.now();
    seeded = await seedRuntimeDataset(db, {
      users: count(values.users, "--users"),
      accounts: count(values.accounts, "--accounts"),
      trades: count(values.trades, "--trades"),
      pattern: values.pattern,
      now,
      batch: count(values.batch, "--batch"),
      randomSeed: seed,
    });
    console.log(
      `seeded ${JSON.stringify(seeded)} in ${((performance.now() - started) / 1000).toFixed(1)}s`,
    );
  }
  const measurement = await measureTradeCorrelation(db, now);
  const verification =
    command === "scenarios" || values.plant ? await verifyScenarioPlan(db, plan) : null;
  console.log(
    JSON.stringify(
      {
        command,
        pattern: command === "runtime" ? values.pattern : undefined,
        seeded,
        measurement,
        planted:
          verification === null
            ? undefined
            : {
                cases: verification.verdicts.length,
                passed: verification.verdicts.filter((verdict) => verdict.ok).length,
                failed: verification.verdicts.filter((verdict) => !verdict.ok),
                flagsTotal: verification.flagsTotal,
                backgroundFlags: verification.backgroundFlags,
              },
      },
      null,
      2,
    ),
  );
  if (verification !== null && verification.verdicts.some((verdict) => !verdict.ok))
    process.exitCode = 1;
} finally {
  await db.end();
}
