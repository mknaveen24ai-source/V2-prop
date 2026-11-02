// Seeds a disposable database through the running local stack, then in bulk with triggers on.
// APP_ENV=test SEED_ALLOW_DATABASE=pf_sec_test SEED_PASSWORD=<12+ chars> pnpm --filter @propfirm/test-harness seed -- \
//   --stack ../../security-tests/.state/stack.json [--users 10000 --accounts 20000 --trades 1000000]
import pg from "pg";
import { loadSeedConfig } from "./config.js";
import {
  seedCommerce,
  seedPayouts,
  seedPurchases,
  seedSummary,
  seedTrades,
  seedUsers,
  seedVariants,
} from "./phases.js";

const config = loadSeedConfig(process.argv.slice(2), process.env);
const db = new pg.Pool({
  connectionString: config.databaseUrl,
  max: Math.max(4, config.concurrency),
});
const timings: Record<string, string> = {};
const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
  const started = performance.now();
  const result = await run();
  timings[name] = `${((performance.now() - started) / 1000).toFixed(1)}s`;
  console.log(`${name}: ${JSON.stringify(result)} (${timings[name]})`);
  return result;
};

const started = performance.now();
try {
  await step("users", () => seedUsers(db, config));
  await step("purchases", () => seedPurchases(db, config));
  // Trades go in while every account is ACTIVE with an OPEN day authority.
  await step("trades", () => seedTrades(db, config));
  await step("variants", () => seedVariants(db));
  await step("payouts", () => seedPayouts(db, config));
  await step("commerce", () => seedCommerce(db, config));
  const summary = await seedSummary(db);
  console.log(
    JSON.stringify(
      { summary, timings, totalSeconds: Number(((performance.now() - started) / 1000).toFixed(1)) },
      null,
      2,
    ),
  );
} finally {
  await db.end();
}
