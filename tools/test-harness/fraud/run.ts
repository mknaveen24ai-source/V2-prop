import type pg from "pg";
import { runIncrementalTradeCorrelation } from "@propfirm/database";
import { plantExecutions, plantTradingAccounts, plantUsers } from "@propfirm/database/test-utils";
import type { ScenarioPlan } from "./scenarios.js";

/** Plants a scenario plan with the same fixtures the database and API tests use. */
export async function plantScenarioPlan(
  db: pg.Pool,
  plan: ScenarioPlan,
  createdAt: Date,
): Promise<void> {
  await plantUsers(
    db,
    plan.users.map((user) => ({ id: user.id, email: `${user.label}@fraud-harness.test` })),
    createdAt,
  );
  await plantTradingAccounts(
    db,
    plan.accounts.map((account) => ({ id: account.id, userId: account.userId })),
    createdAt,
  );
  await plantExecutions(
    db,
    plan.executions.map((execution) => ({
      accountId: execution.accountId,
      symbol: execution.symbol,
      side: execution.side,
      volume: execution.volume,
      executedAt: execution.executedAt,
      executionType: execution.executionType,
      price: execution.price,
    })),
  );
}

export interface ScenarioVerdict {
  readonly name: string;
  readonly expected: string;
  readonly actual: string;
  readonly ok: boolean;
}

interface FlagRow {
  readonly flag_type: string;
  readonly trading_account_ids: string[];
  readonly holds_payouts: boolean;
  readonly score: number;
}

/** Compares the recorded TRADE_CORRELATION flags with the plan's expectations. */
export async function verifyScenarioPlan(
  db: pg.Pool,
  plan: ScenarioPlan,
): Promise<{
  readonly verdicts: readonly ScenarioVerdict[];
  readonly flagsTotal: number;
  /** Flags on accounts that are not part of the plan. */
  readonly backgroundFlags: number;
}> {
  const stored = await db.query<FlagRow>(
    `SELECT flag_type,trading_account_ids::text[] AS trading_account_ids,holds_payouts,score
       FROM risk_flags WHERE detector='TRADE_CORRELATION'`,
  );
  const planned = new Set(plan.accounts.map((account) => account.id));
  const verdicts = plan.expectations.map((expectation): ScenarioVerdict => {
    const [a, b] = expectation.accounts;
    const flags = stored.rows.filter(
      (row) => row.trading_account_ids.includes(a) && row.trading_account_ids.includes(b),
    );
    const types = flags.map((flag) => flag.flag_type).sort();
    if (expectation.flag === null)
      return {
        name: expectation.name,
        expected: "no flag",
        actual: types.length === 0 ? "no flag" : types.join(","),
        ok: types.length === 0,
      };
    const held = flags.every((flag) => flag.holds_payouts);
    return {
      name: expectation.name,
      expected: expectation.flag,
      actual: types.length === 0 ? "no flag" : types.join(","),
      ok: types.length === 1 && types[0] === expectation.flag && held,
    };
  });
  return {
    verdicts,
    flagsTotal: stored.rows.length,
    backgroundFlags: stored.rows.filter(
      (row) => !row.trading_account_ids.every((id) => planned.has(id)),
    ).length,
  };
}

export type SeedPattern = "random" | "harness-seed";

export interface RuntimeDatasetOptions {
  readonly users: number;
  readonly accounts: number;
  readonly trades: number;
  readonly pattern: SeedPattern;
  readonly now: Date;
  /** Trades inserted per statement. */
  readonly batch: number;
  readonly randomSeed: number;
}

const SYMBOLS_SQL = "(ARRAY['EURUSD','GBPUSD','USDJPY','XAUUSD','US30','NAS100'])";
const VOLUMES_SQL = "(ARRAY[0.01,0.05,0.10,0.20,0.50,1.00])";

/**
 * Bulk-seeds users, accounts and closed trades (an OPEN and a CLOSE execution each) with
 * generate_series, in a disposable database only.
 *
 * - `random`: open times uniform over 29 days, symbol, side and one of six lot sizes at random:
 *   the density a live platform of this size would show if traders were unrelated.
 * - `harness-seed`: the layout of `seed/phases.ts` (`seedTrades`): the k-th trade of EVERY account
 *   has the same symbol, side and open time. Useful as a worst case: all accounts look alike.
 *
 * The Engine's day-fence trigger is disabled for the bulk insert and re-enabled afterwards.
 */
export async function seedRuntimeDataset(
  db: pg.Pool,
  options: RuntimeDatasetOptions,
): Promise<{ users: number; accounts: number; trades: number; executions: number }> {
  const client = await db.connect();
  try {
    await client.query("SELECT setseed($1)", [(options.randomSeed % 1000) / 1000]);
    await client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       SELECT gen_random_uuid(),(SELECT COALESCE(MAX(display_number),0) FROM users)+g,
              'fraud-rt-'||g||'@fraud-harness.test','fraud-rt-'||g||'@fraud-harness.test',
              'ACTIVE',$2,$2
         FROM generate_series(1,$1::int) g`,
      [options.users, options.now],
    );
    await client.query(
      `CREATE TEMP TABLE fraud_rt_accounts(n int PRIMARY KEY,id uuid NOT NULL) ON COMMIT PRESERVE ROWS`,
    );
    await client.query(
      `WITH owners AS MATERIALIZED (
         SELECT id,row_number() OVER (ORDER BY id) AS rn FROM users
          WHERE email_normalized LIKE 'fraud-rt-%@fraud-harness.test'),
       wanted AS MATERIALIZED (
         SELECT gen_random_uuid() AS id,o.id AS user_id,g AS n
           FROM generate_series(0,$1::int-1) g
           JOIN owners o ON o.rn=(g % $2::int)+1)
       ,inserted AS (
         INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,
           balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,
           rule_snapshot_version,created_at,updated_at)
         SELECT w.id,w.user_id,'FX-'||replace(w.id::text,'-',''),'CHALLENGE','USD',10000,10000,10000,
                0,0,'ACTIVE','{"version":1}'::jsonb,1,$3,$3 FROM wanted w
         RETURNING id)
       INSERT INTO fraud_rt_accounts(n,id) SELECT w.n,w.id FROM wanted w`,
      [options.accounts, options.users, options.now],
    );
    await client.query("ALTER TABLE trade_executions DISABLE TRIGGER USER");
    // `random` counts trades one by one; `harness-seed` counts rounds (one trade per account each).
    const units =
      options.pattern === "random" ? options.trades : Math.floor(options.trades / options.accounts);
    const perStatement =
      options.pattern === "random"
        ? options.batch
        : Math.max(1, Math.floor(options.batch / options.accounts));
    let offset = 0;
    try {
      while (offset < units) {
        const size = Math.min(perStatement, units - offset);
        const source =
          options.pattern === "random"
            ? `SELECT g AS n_source,(g % $2::int) AS n,
                      ${SYMBOLS_SQL}[1+floor(random()*6)::int] AS symbol,
                      CASE WHEN random()<0.5 THEN 'BUY' ELSE 'SELL' END AS side,
                      ${VOLUMES_SQL}[1+floor(random()*6)::int] AS volume,
                      $3::timestamptz - make_interval(secs => random()*29*86400) AS opened,
                      make_interval(mins => 5+floor(random()*235)::int) AS held
                 FROM generate_series($4::int+1,$4::int+$1::int) g`
            : `SELECT k AS n_source,a.n AS n,
                      ${SYMBOLS_SQL}[1+(k % 6)] AS symbol,
                      CASE WHEN k % 2 = 0 THEN 'BUY' ELSE 'SELL' END AS side,
                      0.10 AS volume,
                      $3::timestamptz - make_interval(days => 1+(k % 29), mins => (k*7) % 1440) AS opened,
                      make_interval(mins => 5+(k % 240)) AS held
                 FROM generate_series($4::int+1,$4::int+$1::int) k
                 CROSS JOIN generate_series(0,$2::int-1) a(n)`;
        await client.query(
          `WITH trades AS MATERIALIZED (${source})
           INSERT INTO trade_executions(id,trading_account_id,execution_type,symbol,side,volume,
                                        execution_price,executed_at,created_at)
           SELECT gen_random_uuid(),a.id,x.kind,t.symbol,
                  CASE WHEN x.kind='OPEN' THEN t.side WHEN t.side='BUY' THEN 'SELL' ELSE 'BUY' END,
                  t.volume,1.10000,
                  CASE WHEN x.kind='OPEN' THEN t.opened ELSE t.opened+t.held END,$3
             FROM trades t JOIN fraud_rt_accounts a ON a.n=t.n
             CROSS JOIN LATERAL (VALUES ('OPEN'),('CLOSE')) x(kind)`,
          [size, options.accounts, options.now, offset],
        );
        offset += size;
      }
    } finally {
      await client.query("ALTER TABLE trade_executions ENABLE TRIGGER USER");
    }
    await client.query("ANALYZE trade_executions");
    await client.query("ANALYZE trading_accounts");
    const counts = await client.query<{ executions: string; accounts: string }>(
      `SELECT (SELECT count(*) FROM trade_executions)::text AS executions,
              (SELECT count(*) FROM trading_accounts)::text AS accounts`,
    );
    return {
      users: options.users,
      accounts: Number(counts.rows[0]!.accounts),
      trades: options.trades,
      executions: Number(counts.rows[0]!.executions),
    };
  } finally {
    client.release();
  }
}

export interface RuntimeMeasurement {
  readonly firstFullScanSeconds: number;
  readonly secondScanSeconds: number;
  readonly candidatePairs: number;
  readonly matchesEvaluated: number;
  readonly flagsCreated: number;
  readonly flagsByType: Readonly<Record<string, number>>;
  readonly matchRowsTruncated: boolean;
  readonly secondScanFlagsCreated: number;
  readonly maxRssMegabytes: number;
}

/** Times the first (full 30-day) incremental scan and an immediate re-scan (overlap range only). */
export async function measureTradeCorrelation(db: pg.Pool, now: Date): Promise<RuntimeMeasurement> {
  const first = performance.now();
  const outcome = await runIncrementalTradeCorrelation(db, { now });
  const firstSeconds = (performance.now() - first) / 1000;
  if (outcome.skipped) throw new Error("Another trade-correlation run holds the lock");
  const second = performance.now();
  const again = await runIncrementalTradeCorrelation(db, { now: new Date(now.getTime() + 60_000) });
  const secondSeconds = (performance.now() - second) / 1000;
  if (again.skipped) throw new Error("Another trade-correlation run holds the lock");
  return {
    firstFullScanSeconds: Number(firstSeconds.toFixed(2)),
    secondScanSeconds: Number(secondSeconds.toFixed(2)),
    candidatePairs: outcome.candidatePairs,
    matchesEvaluated: outcome.matchesEvaluated,
    flagsCreated: outcome.flagsCreated,
    flagsByType: outcome.flagsByType,
    matchRowsTruncated: outcome.matchRowsTruncated,
    secondScanFlagsCreated: again.flagsCreated,
    maxRssMegabytes: Math.round(process.resourceUsage().maxRSS / 1024),
  };
}
