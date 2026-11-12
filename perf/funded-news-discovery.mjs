// PF-05: cost of one funded-news discovery pass (discoverFundedNewsAccounts) with N FUNDED accounts.
// Seeds a throwaway isolated database (never a shared one), publishes one HIGH manual news event,
// moves the risk clock inside its window, then times passes and reads the call counter of
// funded_news_due_revisions from pg_stat_user_functions (track_functions=all is set per session).
// Needs a built @propfirm/database and the destructive-test-database environment, e.g.
//   APP_ENV=test NODE_ENV=test ALLOW_DESTRUCTIVE_TEST_DATABASE=true MIGRATION_MODE=apply \
//   MIGRATION_DEPLOYMENT_CONTEXT=test DATABASE_URL=… REDIS_URL=… \
//   node perf/funded-news-discovery.mjs [--accounts 1000,5000] [--passes 3]
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

process.env.PGOPTIONS = `${process.env.PGOPTIONS ?? ""} -c track_functions=all`.trim();
const { values } = parseArgs({
  options: {
    accounts: { type: "string", default: "1000,5000" },
    passes: { type: "string", default: "3" },
  },
});
const root = new URL("../", import.meta.url);
const { loadDatabaseToolingConfig } = await import(
  new URL("packages/config/dist/database-tooling.js", root)
);
const { discoverFundedNewsAccounts } = await import(
  new URL("packages/database/dist/index.js", root)
);
const utils = await import(new URL("packages/database/dist/test-utils/index.js", root));
const folder = fileURLToPath(new URL("packages/database/src/migrations", root));
const T0 = new Date("2026-10-14T11:59:59Z");
const INSIDE = new Date("2026-10-14T12:04:00Z");

const db = await utils.createIsolatedTestDatabase({
  authorization: utils.authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
  migrationsFolder: folder,
});
try {
  await utils.setDatabaseRiskClock(db, T0);
  const admin = await utils.seedManualNewsAdmin(db);
  const template = randomUUID();
  const user = randomUUID();
  await db.client.query(
    "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,1,$2,$2,'ACTIVE',$3,$3)",
    [user, `${user}@news.test`, T0],
  );
  await db.client.query(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version) VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4","drawdownType":"TRAILING_BALANCE"}',1,$3,$3,$3,0)`,
    [template, user, T0],
  );
  await utils.seedWeeklyTradingFixture(db, template, T0, ["EURUSD"]);
  await utils.promoteWeeklyTradingFixtureToFunded(db, template, T0);
  await utils.publishManualNewsFixture(db, admin, [
    {
      id: randomUUID(),
      title: "HIGH JPY speech",
      currency: "JPY",
      impact: "HIGH",
      scheduledAt: "2026-10-14T12:03:00.000Z",
      status: "SCHEDULED",
    },
  ]);
  await utils.setDatabaseRiskClock(db, INSIDE);

  const calls = async () =>
    Number(
      (
        await db.client.query(
          "SELECT COALESCE((SELECT calls FROM pg_stat_user_functions WHERE funcname='funded_news_due_revisions'),0)::text AS c",
          [],
        )
      ).rows[0].c,
    );
  const have = async () =>
    Number(
      (
        await db.client.query(
          "SELECT count(*)::text AS c FROM trading_accounts WHERE purpose='FUNDED'",
          [],
        )
      ).rows[0].c,
    );

  for (const target of values.accounts.split(",").map(Number)) {
    // Clone the template funded account as extra FUNDED accounts (the discovery SQL reads only
    // trading_accounts, positions and orders; replica role skips unrelated FK/trigger work).
    const missing = target - (await have());
    if (missing > 0) {
      const c = await db.client.pool.connect();
      try {
        await c.query("SET session_replication_role=replica");
        await c.query(
          `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
           SELECT g.id,t.user_id,g.id::text,t.purpose,t.currency,t.starting_balance,t.balance,t.equity_snapshot,t.floating_pnl_snapshot,t.realized_pnl_snapshot,t.used_margin_snapshot,t.status,t.rule_snapshot,t.rule_snapshot_version,t.created_at,t.updated_at,t.activated_at,t.version
           FROM trading_accounts t, (SELECT gen_random_uuid() AS id FROM generate_series(1,$2::int)) g WHERE t.id=$1`,
          [template, missing],
        );
      } finally {
        await c.query("RESET session_replication_role");
        c.release();
      }
    }
    await db.client.query("ANALYZE trading_accounts", []);
    const n = await have();
    for (let pass = 1; pass <= Number(values.passes); pass++) {
      const before = await calls();
      const started = performance.now();
      const ids = await discoverFundedNewsAccounts(db.client);
      const ms = performance.now() - started;
      await db.client.query("SELECT pg_stat_force_next_flush()", []);
      const after = await calls();
      console.log(
        JSON.stringify({
          fundedAccounts: n,
          pass,
          ms: Math.round(ms),
          functionCallsPerPass: after - before,
          returned: ids.length,
        }),
      );
    }
  }
} finally {
  await db.close();
  await db.destroy();
}
