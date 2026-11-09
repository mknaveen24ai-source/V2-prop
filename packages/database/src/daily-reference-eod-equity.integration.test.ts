import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

/**
 * Migration 0059 (PV-ROLLING-MODEL-002 D1 to D3): rule version 4 (the EOD_EQUITY generation) for new
 * sales and the evidence trigger DailyFloor = round(R - S * pct / 100, 8) for EOD_EQUITY accounts
 * (DB-EQ-1..8). Existing accounts and history stay untouched: no snapshot is switched (design OI-1).
 */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-10-27T08:00:00.000Z");

const databases: IsolatedTestDatabase[] = [];
async function create(folder: string): Promise<IsolatedTestDatabase> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
  databases.push(database);
  return database;
}

/** The chain as it stood before 0059 (journal entries 0000-0058). */
async function createCheckpointFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "br-d01-pre59-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx < 59);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

let checkpointFolder: string;
beforeAll(async () => {
  checkpointFolder = await createCheckpointFolder();
}, 30_000);
afterAll(async () => {
  for (const database of databases) {
    await database.close();
    await database.destroy();
  }
  await rm(checkpointFolder, { recursive: true, force: true });
}, 30_000);

type Purpose = "CHALLENGE" | "FUNDED" | "COMPETITION";
let displayNumber = 700000;
async function seedAccount(
  database: IsolatedTestDatabase,
  purpose: Purpose,
  status: string,
  snapshot: Record<string, unknown>,
  money: { principal?: string; balance?: string } = {},
): Promise<string> {
  const userId = randomUUID();
  const id = randomUUID();
  await database.client.query(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@br-d01.test`, NOW, ++displayNumber],
  );
  await database.client.query(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
       equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at,activated_at)
     VALUES($1,$2,$3,$4,'USD',$8,$9,$9,0,0,0,$5,$6::jsonb,3,$7,$7,$7)`,
    [
      id,
      userId,
      `BRD01-${id}`,
      purpose,
      status,
      JSON.stringify(snapshot),
      NOW,
      money.principal ?? "10000",
      money.balance ?? money.principal ?? "10000",
    ],
  );
  return id;
}

const CLOSED_SNAPSHOT = {
  dailyLossPercent: "2.00000000",
  overallLossPercent: "4.00000000",
  dailyReferenceMode: "EOD_CLOSED_BALANCE",
};
const EQUITY_SNAPSHOT = { ...CLOSED_SNAPSHOT, dailyReferenceMode: "EOD_EQUITY" };

async function digest(database: IsolatedTestDatabase, sql: string): Promise<string> {
  return (
    await database.client.query<{ d: string }>(
      `SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) AS d FROM (${sql}) t`,
      [],
    )
  ).rows[0]!.d;
}

// ---------------------------------------------------------------------------------------------
// Evidence fixtures: a durable capture (direct insert, the evidence guard reads only the capture),
// optionally one exposed position and its durable boundary quote.
// ---------------------------------------------------------------------------------------------
const DAY = "2026-10-28";
const BOUNDARY = new Date("2026-10-28T00:00:00.000Z");
let evidenceFixtures: IsolatedTestDatabase;

interface CaptureOptions {
  closed: string;
  rules?: Record<string, unknown>;
  exposed?: boolean;
}
async function seedCapture(
  database: IsolatedTestDatabase,
  accountId: string,
  options: CaptureOptions,
): Promise<{ captureId: string; quoteId: string | null }> {
  const captureId = randomUUID();
  const positions = options.exposed
    ? [
        {
          id: randomUUID(),
          symbol: "EURUSD",
          side: "BUY",
          openVolume: "1",
          entryPrice: "1.1",
          status: "OPEN",
          version: "0",
          requiredMargin: "1000",
          openingExecutionCount: 1,
        },
      ]
    : [];
  await database.client.query(
    `INSERT INTO risk_boundary_captures(id,trading_account_id,trading_day,boundary_at,fence_id,witnessed_at,
       fence_transaction,witness_transaction,balance_version,exposure_version,closed_balance,exposure,rules,captured_at)
     VALUES($1,$2,$3::date,$4,$5,$6,'100','101',1,1,$7,$8::jsonb,$9::jsonb,$10)`,
    [
      captureId,
      accountId,
      DAY,
      BOUNDARY,
      randomUUID(),
      new Date(BOUNDARY.getTime() - 90_000),
      options.closed,
      JSON.stringify({ positions, orders: [] }),
      JSON.stringify({
        purpose: "CHALLENGE",
        ruleSnapshotVersion: 4,
        dailyLossPercent: "2.00000000",
        overallLossPercent: "4.00000000",
        startingBalance: "100000",
        ...options.rules,
      }),
      new Date(BOUNDARY.getTime() + 5_000),
    ],
  );
  let quoteId: string | null = null;
  if (options.exposed) {
    const at = new Date(BOUNDARY.getTime() - 5_000);
    await database.client.query(
      `INSERT INTO risk_boundary_quotes(id,boundary_at,symbol,bid,ask,provider,feed_instance_id,provider_timestamp,received_at,accepted_at)
       VALUES($1,$2,'EURUSD',1.11,1.1101,'test-provider','test-feed',$3,$3,$3)
       ON CONFLICT ON CONSTRAINT risk_boundary_quotes_boundary_symbol_timestamp_unique DO NOTHING`,
      [randomUUID(), BOUNDARY, at],
    );
    quoteId = (
      await database.client.query<{ id: string }>(
        "SELECT id FROM risk_boundary_quotes WHERE boundary_at=$1 AND symbol='EURUSD' AND provider_timestamp=$2",
        [BOUNDARY, at],
      )
    ).rows[0]!.id;
  }
  return { captureId, quoteId };
}

interface DailyState {
  accountId: string;
  captureId: string;
  closed: string;
  equity: string;
  reference: string;
  floor: string;
  flat: boolean;
  quoteId?: string | null;
}
async function insertDaily(database: IsolatedTestDatabase, s: DailyState): Promise<void> {
  const quoteEvidence =
    s.flat || !s.quoteId
      ? null
      : JSON.stringify([
          {
            id: s.quoteId,
            symbol: "EURUSD",
            bid: "1.11",
            ask: "1.1101",
            provider: "test-provider",
            provider_timestamp: new Date(BOUNDARY.getTime() - 5_000).toISOString(),
          },
        ]);
  await database.client.query(
    `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
       daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version,provenance,balance_version,
       boundary_capture_id,equity_evidence,quote_evidence)
     VALUES($1,$2,$3::date,$4,$5,$6,$7,'EOD_MAX',$8,4,'UTC_FENCE_VERIFIED',1,$9,$10,$11::jsonb)`,
    [
      randomUUID(),
      s.accountId,
      DAY,
      s.closed,
      s.equity,
      s.reference,
      s.floor,
      new Date(BOUNDARY.getTime() + 5_000),
      s.captureId,
      s.flat ? "VERIFIED_FLAT" : "VERIFIED_MARKET",
      quoteEvidence,
    ],
  );
}

describe("migration 0059 EOD_EQUITY daily reference (DB-EQ-1..8)", () => {
  it("DB-EQ-1 publishes rule version 4 for new sales and keeps version 3 and its phase rules as history", async () => {
    const database = await create(migrationsFolder);
    const rules = (
      await database.client.query<{
        rule_version: number;
        status: string;
        duration_days: number | null;
        daily: string;
        overall: string;
        consistency: string;
        model_code: string;
      }>(
        `SELECT v.rule_version,v.status,v.duration_days,v.daily_loss_percent::text AS daily,
                v.overall_loss_percent::text AS overall,v.consistency_percent::text AS consistency,m.model_code
           FROM challenge_model_rule_versions v JOIN challenge_models m ON m.id=v.model_id
          WHERE m.model_code='PROP_VENTURAS_ONE_STEP' ORDER BY v.rule_version`,
        [],
      )
    ).rows;
    expect(rules.map((rule) => [rule["rule_version"], rule["status"]])).toEqual([
      [1, "SUPERSEDED"],
      [2, "SUPERSEDED"],
      [3, "SUPERSEDED"],
      [4, "ACTIVE"],
    ]);
    expect(rules[3]).toMatchObject({
      duration_days: null,
      daily: "2.00000000",
      overall: "4.00000000",
      consistency: "35.00000000",
    });
    const products = (
      await database.client.query(
        `SELECT p.product_version,v.rule_version,v.status,count(*)::int AS n
           FROM challenge_products p JOIN challenge_model_rule_versions v ON v.id=p.model_rule_version_id
          WHERE p.status='ACTIVE' AND p.billing_kind='WEEKLY' GROUP BY 1,2,3`,
        [],
      )
    ).rows;
    expect(products).toEqual([{ product_version: 4, rule_version: 4, status: "ACTIVE", n: 5 }]);
    const phases = (
      await database.client.query(
        `SELECT v.rule_version,count(*)::int AS n,
                bool_and(p.profit_target_percent=12 AND p.minimum_trading_days=0
                  AND p.required_profitable_days=0 AND p.required_green_days=0
                  AND p.required_profitable_weeks=0) AS defaults
           FROM challenge_model_phase_rules p JOIN challenge_model_rule_versions v ON v.id=p.rule_version_id
           JOIN challenge_models m ON m.id=v.model_id WHERE m.model_code='PROP_VENTURAS_ONE_STEP'
          GROUP BY 1 ORDER BY 1`,
        [],
      )
    ).rows;
    expect(phases).toEqual([
      { rule_version: 1, n: 1, defaults: true },
      { rule_version: 2, n: 1, defaults: true },
      { rule_version: 3, n: 1, defaults: true },
      { rule_version: 4, n: 1, defaults: true },
    ]);
  }, 60_000);

  it("DB-EQ-2 switches no account snapshot and leaves history, versions and rows untouched (OI-1)", async () => {
    const database = await create(checkpointFolder);
    const active = await seedAccount(database, "CHALLENGE", "ACTIVE", CLOSED_SNAPSHOT);
    const locked = await seedAccount(database, "CHALLENGE", "LOCKED", CLOSED_SNAPSHOT);
    const legacyNoMode = await seedAccount(database, "CHALLENGE", "ACTIVE", {
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
    });
    const failed = await seedAccount(database, "CHALLENGE", "FAILED", CLOSED_SNAPSHOT);
    const funded = await seedAccount(database, "FUNDED", "ACTIVE", {
      overallLossPercent: "2.00000000",
    });
    const competition = await seedAccount(database, "COMPETITION", "ACTIVE", {
      schema: "PROP_VENTURAS_COMPETITION_RULES",
    });
    await database.client.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,
         reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,'2026-10-27',10000,11000,10000,9800,'EOD_MAX',$3,3)`,
      [randomUUID(), active, NOW],
    );
    await database.client.query(
      `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
         current_floor,rule_percent,updated_at,version)
       VALUES($1,'TRAILING_BALANCE',10000,NULL,9600,4,$2,0)`,
      [active, NOW],
    );
    const accountsBefore = await digest(database, "SELECT * FROM trading_accounts");
    const dailyBefore = await digest(database, "SELECT * FROM daily_risk_states");
    const drawdownBefore = await digest(database, "SELECT * FROM drawdown_states");

    await applyMigrations({ database: database.client.db, migrationsFolder });

    const modes = new Map(
      (
        await database.client.query<{ id: string; mode: string | null }>(
          "SELECT id,rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts",
          [],
        )
      ).rows.map((row) => [row.id, row.mode]),
    );
    for (const id of [active, locked, failed]) expect(modes.get(id)).toBe("EOD_CLOSED_BALANCE");
    expect(modes.get(legacyNoMode)).toBeNull();
    expect(modes.get(funded)).toBeNull();
    expect(modes.get(competition)).toBeNull();
    // Nothing was rewritten: accounts (snapshots, versions, balances), daily rows and drawdown rows.
    expect(await digest(database, "SELECT * FROM trading_accounts")).toBe(accountsBefore);
    expect(await digest(database, "SELECT * FROM daily_risk_states")).toBe(dailyBefore);
    expect(await digest(database, "SELECT * FROM drawdown_states")).toBe(drawdownBefore);
    expect(
      (
        await database.client.query(
          "SELECT tgenabled FROM pg_trigger WHERE tgname IN ('daily_risk_evidence_guard','drawdown_states_trailing_guard') ORDER BY tgname",
          [],
        )
      ).rows,
    ).toEqual([{ tgenabled: "O" }, { tgenabled: "O" }]);
  }, 90_000);

  it("DB-EQ-3 replaying the migration statements is a no-op on the final state", async () => {
    const database = await create(migrationsFolder);
    const account = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT);
    const rulesBefore = await digest(
      database,
      "SELECT id,rule_version,status FROM challenge_model_rule_versions",
    );
    const productsBefore = await digest(
      database,
      "SELECT id,product_version,model_rule_version_id FROM challenge_products",
    );
    const statements = (
      await readFile(join(migrationsFolder, "0059_daily_reference_max_balance_equity.sql"), "utf8")
    )
      .split("--> statement-breakpoint")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    await withTransaction(database.client.pool, async (tx) => {
      for (const statement of statements) await tx.query(statement, []);
    });
    expect(
      await digest(database, "SELECT id,rule_version,status FROM challenge_model_rule_versions"),
    ).toBe(rulesBefore);
    expect(
      await digest(
        database,
        "SELECT id,product_version,model_rule_version_id FROM challenge_products",
      ),
    ).toBe(productsBefore);
    expect(
      (
        await database.client.query(
          "SELECT rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts WHERE id=$1",
          [account],
        )
      ).rows,
    ).toEqual([{ mode: "EOD_EQUITY" }]);
  }, 60_000);

  it("DB-EQ-4 fails closed and applies nothing when the predecessor rule is not the approved version 3", async () => {
    const database = await create(checkpointFolder);
    await seedAccount(database, "CHALLENGE", "ACTIVE", CLOSED_SNAPSHOT);
    await database.client.query(
      "UPDATE challenge_model_rule_versions SET consistency_percent=20 WHERE status='ACTIVE'",
      [],
    );
    await expect(
      applyMigrations({ database: database.client.db, migrationsFolder }),
    ).rejects.toThrow();
    expect(
      (
        await database.client.query(
          "SELECT rule_version,status FROM challenge_model_rule_versions WHERE status='ACTIVE'",
          [],
        )
      ).rows,
    ).toEqual([{ rule_version: 3, status: "ACTIVE" }]);
    expect(
      (
        await database.client.query(
          "SELECT pg_get_functiondef('public.guard_daily_risk_evidence()'::regprocedure) LIKE '%EOD_EQUITY%' AS migrated",
          [],
        )
      ).rows,
    ).toEqual([{ migrated: false }]);
  }, 60_000);

  it("DB-EQ-5 accepts EOD_EQUITY evidence: S 100000 and R 105000 give floor 103000, flat and market", async () => {
    evidenceFixtures ??= await create(migrationsFolder);
    const database = evidenceFixtures;
    // flat: equity equals the captured closed balance
    const flat = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
      principal: "100000",
      balance: "105000",
    });
    const flatCapture = await seedCapture(database, flat, { closed: "105000" });
    await insertDaily(database, {
      accountId: flat,
      captureId: flatCapture.captureId,
      closed: "105000",
      equity: "105000",
      reference: "105000",
      floor: "103000",
      flat: true,
    });
    // market: exposed position, equity above the closed balance, durable quote evidence
    const market = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
      principal: "100000",
      balance: "100000",
    });
    const marketCapture = await seedCapture(database, market, { closed: "100000", exposed: true });
    await insertDaily(database, {
      accountId: market,
      captureId: marketCapture.captureId,
      closed: "100000",
      equity: "105000",
      reference: "105000",
      floor: "103000",
      flat: false,
      quoteId: marketCapture.quoteId,
    });
    expect(
      (
        await database.client.query(
          "SELECT daily_reference::text AS r, daily_floor::text AS f FROM daily_risk_states WHERE trading_account_id = ANY($1::uuid[]) ORDER BY daily_reference",
          [[flat, market]],
        )
      ).rows,
    ).toEqual([
      { r: "105000.00000000", f: "103000.00000000" },
      { r: "105000.00000000", f: "103000.00000000" },
    ]);
  }, 60_000);

  it("DB-EQ-6 rejects a closed-balance or max reference, a multiplicative floor and a bad principal; equity below balance gets no clamp", async () => {
    evidenceFixtures ??= await create(migrationsFolder);
    const database = evidenceFixtures;
    const account = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
      principal: "100000",
      balance: "100000",
    });
    const capture = await seedCapture(database, account, { closed: "100000" });
    const base = {
      accountId: account,
      captureId: capture.captureId,
      closed: "100000",
      equity: "100000",
      flat: true,
    } as const;
    // old multiplicative floor R * (1 - pct/100)
    await expect(
      insertDaily(database, { ...base, reference: "100000", floor: "98000.00000001" }),
    ).rejects.toThrow("BOUNDARY_RULE_PERCENT_INVALID");
    // a reference that is not the equity
    await expect(
      insertDaily(database, { ...base, reference: "100000.00000001", floor: "98000.00000001" }),
    ).rejects.toThrow("BOUNDARY_DAILY_EVIDENCE_CONFLICT");
    // missing or non-positive principal in the durable capture
    for (const startingBalance of [null, "0", "-5"]) {
      const other = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
        principal: "100000",
        balance: "100000",
      });
      const bad = await seedCapture(database, other, {
        closed: "100000",
        rules: { startingBalance },
      });
      await expect(
        insertDaily(database, {
          ...base,
          accountId: other,
          captureId: bad.captureId,
          reference: "100000",
          floor: "98000",
        }),
      ).rejects.toThrow("BOUNDARY_RULE_PRINCIPAL_INVALID");
    }
    expect(
      Number(
        (
          await database.client.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM daily_risk_states WHERE trading_account_id=$1",
            [account],
          )
        ).rows[0]!.n,
      ),
    ).toBe(0);
    // equity below the closed balance: the reference is the equity (no max, no clamp)
    const low = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
      principal: "100000",
      balance: "100000",
    });
    const lowCapture = await seedCapture(database, low, { closed: "100000", exposed: true });
    await insertDaily(database, {
      accountId: low,
      captureId: lowCapture.captureId,
      closed: "100000",
      equity: "99000",
      reference: "99000",
      floor: "97000",
      flat: false,
      quoteId: lowCapture.quoteId,
    });
    // a floor above the principal is legitimate (R 110000 gives 108000)
    const high = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
      principal: "100000",
      balance: "110000",
    });
    const highCapture = await seedCapture(database, high, { closed: "110000" });
    await insertDaily(database, {
      accountId: high,
      captureId: highCapture.captureId,
      closed: "110000",
      equity: "110000",
      reference: "110000",
      floor: "108000",
      flat: true,
    });
  }, 60_000);

  it("DB-EQ-7 rounds the floor half-up at 8 decimals", async () => {
    evidenceFixtures ??= await create(migrationsFolder);
    const database = evidenceFixtures;
    // S 1.00000001 at 50 percent offsets 0.500000005; R 1000 gives 999.499999995 which rounds up
    const account = await seedAccount(database, "CHALLENGE", "ACTIVE", EQUITY_SNAPSHOT, {
      principal: "1.00000001",
      balance: "1000",
    });
    const capture = await seedCapture(database, account, {
      closed: "1000",
      rules: { dailyLossPercent: "50.00000000", startingBalance: "1.00000001" },
    });
    const state = {
      accountId: account,
      captureId: capture.captureId,
      closed: "1000",
      equity: "1000",
      reference: "1000",
      flat: true,
    } as const;
    await expect(insertDaily(database, { ...state, floor: "999.49999999" })).rejects.toThrow(
      "BOUNDARY_RULE_PERCENT_INVALID",
    );
    await insertDaily(database, { ...state, floor: "999.50000000" });
  }, 60_000);

  it("DB-EQ-8 keeps every other mode on the closed-balance contract and verified rows immutable", async () => {
    evidenceFixtures ??= await create(migrationsFolder);
    const database = evidenceFixtures;
    const snapshots: Record<string, unknown>[] = [
      CLOSED_SNAPSHOT,
      { dailyLossPercent: "2.00000000", overallLossPercent: "4.00000000" },
      { ...CLOSED_SNAPSHOT, dailyReferenceMode: "EOD_MAX_BALANCE_EQUITY" },
    ];
    for (const snapshot of snapshots) {
      const account = await seedAccount(database, "CHALLENGE", "ACTIVE", snapshot, {
        principal: "100000",
        balance: "100000",
      });
      const capture = await seedCapture(database, account, { closed: "100000", exposed: true });
      const base = {
        accountId: account,
        captureId: capture.captureId,
        closed: "100000",
        flat: false,
        quoteId: capture.quoteId,
      } as const;
      // an equity-based reference is refused outside EOD_EQUITY
      await expect(
        insertDaily(database, { ...base, equity: "105000", reference: "105000", floor: "102900" }),
      ).rejects.toThrow("BOUNDARY_DAILY_EVIDENCE_CONFLICT");
      // the original contract: reference is the closed balance, floor = round(closed * (1 - pct/100), 8)
      await expect(
        insertDaily(database, { ...base, equity: "105000", reference: "100000", floor: "98000.5" }),
      ).rejects.toThrow("BOUNDARY_RULE_PERCENT_INVALID");
      await insertDaily(database, {
        ...base,
        equity: "105000",
        reference: "100000",
        floor: "98000",
      });
    }
    await expect(
      database.client.query("UPDATE daily_risk_states SET daily_floor = daily_floor - 1", []),
    ).rejects.toThrow("Verified daily risk evidence is immutable");
    await expect(database.client.query("DELETE FROM daily_risk_states", [])).rejects.toThrow(
      "Verified daily risk evidence is immutable",
    );
  }, 60_000);
});
