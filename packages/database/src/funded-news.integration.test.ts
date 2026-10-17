import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createHistoricalNewsTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import {
  fundedNewsEntryCode,
  discoverFundedNewsAccounts,
  planFundedNewsAccount,
} from "./operations/funded-news-authority.js";
const T = new Date("2026-10-14T12:03:00Z"),
  START = new Date("2026-10-14T12:00:00Z"),
  END = new Date("2026-10-14T12:06:00Z"),
  BEFORE = new Date(START.getTime() - 1);
const folder = fileURLToPath(new URL("./migrations", import.meta.url));
describe("Historical 0043 Forex Factory PostgreSQL authority and recovery", () => {
  let db: IsolatedTestDatabase, funded: string, evaluation: string;
  beforeAll(async () => {
    db = await createHistoricalNewsTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
    // Current planner calls are mapped to exact 0043 targeting semantics only
    // inside this isolated historical fixture; no production fallback exists.
    await db.client.query(
      `CREATE FUNCTION public.funded_news_revision_position_due(position_id uuid,account_id uuid,revision_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT public.funded_news_position_due(position_id,account_id,(SELECT window_end FROM public.economic_event_revisions WHERE id=revision_id)) $$`,
      [],
    );
    await db.client.query(
      `CREATE FUNCTION public.funded_news_order_due(order_id uuid,revision_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.orders o JOIN public.economic_event_revisions r ON r.id=revision_id WHERE o.id=order_id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND o.created_at<r.window_end) $$`,
      [],
    );
  }, 30000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  }, 30000);
  async function clock(at: Date) {
    await setDatabaseRiskClock(db, at);
  }
  async function calendar(at = START) {
    await db.client.query(
      `INSERT INTO calendar_authority(provider,verified,last_verified_at,coverage_from,coverage_until)
 VALUES('FOREX_FACTORY',true,$1,$1::timestamptz-interval '1 day',$1::timestamptz+interval '7 days') ON CONFLICT(provider) DO UPDATE SET verified=true,last_verified_at=$1,coverage_from=$1::timestamptz-interval '1 day',coverage_until=$1::timestamptz+interval '7 days'`,
      [at],
    );
  }
  async function account(purpose: string) {
    const id = randomUUID(),
      user = randomUUID();
    await db.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,(SELECT COALESCE(max(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
      [user, user + "@news.test", BEFORE],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version) VALUES($1::uuid,$2,$1::text,$3,'USD',100000,100000,100000,0,0,0,'ACTIVE','{}',1,$4,$4,$4,0)`,
      [id, user, purpose, BEFORE],
    );
    return id;
  }
  async function event(scheduled = T, status = "SCHEDULED", discovered = BEFORE) {
    const id = randomUUID(),
      revision = randomUUID();
    await db.client.query(
      `INSERT INTO economic_events(id,provider,provider_event_id,title,currency,impact,scheduled_at,status,source_payload_hash,created_at,updated_at) VALUES($1::uuid,'FOREX_FACTORY',$1::text,'HIGH-impact speech','JPY','HIGH',$2,$3,$1::text,$4,$4)`,
      [id, scheduled, status, discovered],
    );
    const run = randomUUID();
    await db.client.query(
      "INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,evidence) VALUES($1,'FOREX_FACTORY',$2,$2,true,'{}')",
      [run, discovered],
    );
    await db.client.query(
      `INSERT INTO economic_event_revisions(id,event_id,source_payload_hash,scheduled_at,window_start,window_end,discovered_at,status,publication_run_id,evidence) VALUES($1,$2::uuid,$2::text,$3,$3::timestamptz-interval '3 minutes',$3::timestamptz+interval '3 minutes',$4,$5,$6,'{}')`,
      [revision, id, scheduled, discovered, status, run],
    );
    return id;
  }
  async function pending(id = funded, symbol = "EURGBP") {
    const order = randomUUID();
    await db.client.query(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version) VALUES($1::uuid,$2,$1::text,'STOP','BUY',$3,1,1.2,'PENDING',$4,0)`,
      [order, id, symbol, BEFORE],
    );
    return order;
  }
  async function position(id = funded, symbol = "EURGBP") {
    const p = randomUUID();
    await db.client.query(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,$3,'BUY',1,1,1.1,$4,'OPEN',0)`,
      [p, id, symbol, BEFORE],
    );
    return p;
  }
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await clock(BEFORE);
    await calendar(BEFORE);
    funded = await account("FUNDED");
    evaluation = await account("CHALLENGE");
  });
  it.each([
    [START.getTime() - 1, null],
    [START.getTime(), "NEWS_RESTRICTED"],
    [T.getTime(), "NEWS_RESTRICTED"],
    [END.getTime() - 1, "NEWS_RESTRICTED"],
    [END.getTime(), null],
  ])("uses millisecond half-open global window at %s", async (at, code) => {
    await event();
    await clock(new Date(at));
    expect(await fundedNewsEntryCode(db.client, funded)).toBe(code);
    expect(await fundedNewsEntryCode(db.client, evaluation)).toBeNull();
  });
  it.each([
    [1800000, null],
    [1800001, "NEWS_CALENDAR_UNAVAILABLE"],
    [-1, "NEWS_CALENDAR_UNAVAILABLE"],
  ])("checks inclusive verified age and future-clock rejection at %s ms", async (age, code) => {
    await calendar(new Date(START.getTime() - age));
    await clock(START);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe(code);
  });
  it("fails closed without any verified synchronization while evaluation stays unrestricted", async () => {
    await db.client.query("DELETE FROM calendar_authority", []);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_CALENDAR_UNAVAILABLE");
    expect(await fundedNewsEntryCode(db.client, evaluation)).toBeNull();
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
  });
  it("does not liquidate solely because calendar freshness is lost", async () => {
    await position();
    await db.client.query("UPDATE calendar_authority SET verified=false", []);
    await clock(START);
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
    await planFundedNewsAccount(db.client, funded);
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toEqual([]);
  });
  it("discovers only funded exposure globally and retains recovery restrictions past expiry", async () => {
    await pending();
    await position(funded, "NAS100");
    await position(evaluation);
    await event();
    await clock(START);
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([funded]);
    await Promise.all([
      planFundedNewsAccount(db.client, funded),
      planFundedNewsAccount(db.client, funded),
    ]);
    expect((await db.client.query("SELECT * FROM funded_news_restrictions", [])).rows).toHaveLength(
      1,
    );
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(2);
    await clock(END);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
    expect((await db.client.query("SELECT * FROM news_rule_events", [])).rows).toHaveLength(0);
  });
  it("blocks missed-onset stale pending entries before the restart planner runs", async () => {
    await pending();
    await event();
    await clock(END);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
    await planFundedNewsAccount(db.client, funded);
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(1);
  });
  it("does not fabricate retroactive liquidation for an event first discovered after its full window", async () => {
    await position();
    await clock(END);
    await event(T, "SCHEDULED", END);
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
  });
  it("excludes cancelled schedules without discarding an already established restriction", async () => {
    await position();
    const id = await event();
    await clock(START);
    await planFundedNewsAccount(db.client, funded);
    await db.client.query("UPDATE economic_events SET status='CANCELLED' WHERE id=$1", [id]);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
  });
  it.each([
    [2, "NEWS_RESTRICTED"],
    [6, "NEWS_RESTRICTED"],
    [7, null],
  ])(
    "unions overlapping/touching windows but preserves a real gap (%s minutes)",
    async (offset, code) => {
      await event();
      await event(new Date(T.getTime() + offset * 60000));
      await clock(END);
      expect(await fundedNewsEntryCode(db.client, funded)).toBe(code);
    },
  );
  it("database triggers reject a pending trigger after onset and permit risk reduction", async () => {
    const order = await pending();
    const p = await position();
    await event();
    await clock(START);
    await expect(
      db.client.query(
        "UPDATE orders SET status='TRIGGERED',triggered_at=$2,version=version+1 WHERE id=$1",
        [order, START],
      ),
    ).rejects.toThrow("NEWS_RESTRICTED");
    await db.client.query(
      "UPDATE orders SET status='CANCELLED',cancelled_at=$2,version=version+1 WHERE id=$1",
      [order, START],
    );
    await db.client.query("UPDATE positions SET open_volume=0.5,version=version+1 WHERE id=$1", [
      p,
    ]);
    expect(
      (await db.client.query("SELECT open_volume FROM positions WHERE id=$1", [p])).rows[0]?.[
        "open_volume"
      ],
    ).toBe("0.50000000");
  });
  it("samples the database clock after waiting for the account lock", async () => {
    const held = await db.client.pool.connect();
    try {
      await held.query("BEGIN");
      await held.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [funded]);
      await event();
      const check = fundedNewsEntryCode(db.client, funded);
      await clock(START);
      await held.query("COMMIT");
      expect(await check).toBe("NEWS_RESTRICTED");
    } finally {
      await held.query("ROLLBACK");
      held.release();
    }
  });
  it("retains the original static floor and cannot reopen while any target is unresolved", async () => {
    await position();
    await event();
    await clock(START);
    await planFundedNewsAccount(db.client, funded);
    await clock(END);
    await db.client.query(
      "UPDATE funded_news_restrictions SET state='COMPLETED' WHERE trading_account_id=$1",
      [funded],
    );
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
    expect(
      (
        await db.client.query(
          "SELECT starting_balance*0.98 AS floor FROM trading_accounts WHERE id=$1",
          [funded],
        )
      ).rows[0]?.["floor"],
    ).toBe("98000.0000000000");
  });
});
