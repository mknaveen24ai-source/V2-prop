import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { NewsEvent } from "@propfirm/contracts";
import { ManualNewsCalendar } from "./operations/manual-news-calendar.js";
import {
  fundedNewsEntryCode,
  discoverFundedNewsAccounts,
  planFundedNewsAccount,
} from "./operations/funded-news-authority.js";
import { readOperationalBacklogs } from "./operations/operational-metrics.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  seedManualNewsAdmin,
  publishManualNewsFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
const WEEK = "2026-10-12T00:00:00.000Z",
  BEFORE = new Date("2026-10-14T11:59:59.999Z"),
  START = new Date("2026-10-14T12:00:00.000Z"),
  END = new Date("2026-10-14T12:06:00.000Z");
const folder = fileURLToPath(new URL("./migrations", import.meta.url));
describe("MANUAL-NEWS-001 PostgreSQL publication authority", () => {
  let db: IsolatedTestDatabase,
    calendar: ManualNewsCalendar,
    admin: string,
    funded: string,
    evaluation: string,
    event: NewsEvent;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
    calendar = new ManualNewsCalendar(db.client);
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
  async function account(purpose: string) {
    const user = randomUUID(),
      id = randomUUID();
    await db.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,(SELECT COALESCE(max(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
      [user, user + "@manual-news.test", BEFORE],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1::uuid,$2,$1::text,$3,'USD',100000,100000,100000,0,0,'ACTIVE','{}',1,$4,$4)`,
      [id, user, purpose, BEFORE],
    );
    return id;
  }
  async function pending(id = funded, createdAt = BEFORE) {
    const order = randomUUID();
    await db.client.query(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version) VALUES($1::uuid,$2,$1::text,'STOP','BUY','EURGBP',1,1.2,'PENDING',$3,0)`,
      [order, id, createdAt],
    );
    return order;
  }
  async function position(id = funded, openedAt = BEFORE) {
    const p = randomUUID();
    await db.client.query(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'NAS100','BUY',1,1,100,$3,'OPEN',0)`,
      [p, id, openedAt],
    );
    return p;
  }
  async function publish(events = [event], week = WEEK) {
    return publishManualNewsFixture(db, admin, events, week);
  }
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await clock(BEFORE);
    admin = await seedManualNewsAdmin(db);
    funded = await account("FUNDED");
    evaluation = await account("CHALLENGE");
    event = {
      id: randomUUID(),
      title: "Synthetic JPY announcement",
      currency: "JPY",
      impact: "HIGH",
      scheduledAt: "2026-10-14T12:03:00.000Z",
      status: "SCHEDULED",
    };
  });
  it("missing weeks and external freshness produce neither trading blocks nor missing-schedule alerts", async () => {
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    expect((await readOperationalBacklogs(db.client)).funded_news_calendar_unavailable).toBe(false);
    await position();
    await pending();
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
  });
  it("a draft has no trading authority; an explicitly empty publication is nonblocking", async () => {
    await calendar.save(
      { weekStart: WEEK, version: null, events: [event], reason: "Test draft" },
      admin,
    );
    await clock(START);
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    await publish([]);
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
  });
  it.each([
    [START.getTime() - 1, null],
    [START.getTime(), "NEWS_RESTRICTED"],
    [START.getTime() + 180000, "NEWS_RESTRICTED"],
    [END.getTime() - 1, "NEWS_RESTRICTED"],
    [END.getTime(), null],
  ])("global half-open UTC boundary at %s", async (at, code) => {
    await publish();
    await clock(new Date(at));
    expect(await fundedNewsEntryCode(db.client, funded)).toBe(code);
    expect(await fundedNewsEntryCode(db.client, evaluation)).toBeNull();
  });
  it.each([
    [2, "NEWS_RESTRICTED"],
    [6, "NEWS_RESTRICTED"],
    [7, null],
  ])(
    "unions overlapping/touching windows but preserves a real gap (%s minutes)",
    async (offset, code) => {
      await publish([
        event,
        {
          ...event,
          id: randomUUID(),
          scheduledAt: new Date(Date.parse(event.scheduledAt) + offset * 60000).toISOString(),
        },
      ]);
      await clock(END);
      expect(await fundedNewsEntryCode(db.client, funded)).toBe(code);
    },
  );
  it("samples the database clock after waiting for the account lock", async () => {
    await publish();
    const held = await db.client.pool.connect();
    try {
      await held.query("BEGIN");
      await held.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [funded]);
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
    await publish();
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
  it.each(["LOW", "MEDIUM"] as const)(
    "published %s events do not restrict funded exposure",
    async (impact) => {
      await publish([{ ...event, impact }]);
      await clock(START);
      await pending();
      expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    },
  );
  it("onset fences both order and position writers globally while allowing risk reduction", async () => {
    const o = await pending(),
      p = await position();
    await publish();
    await clock(START);
    await expect(pending()).rejects.toThrow("NEWS_RESTRICTED");
    await expect(position()).rejects.toThrow("NEWS_RESTRICTED");
    await expect(
      db.client.query("UPDATE orders SET status='TRIGGERED' WHERE id=$1", [o]),
    ).rejects.toThrow("NEWS_RESTRICTED");
    await db.client.query("UPDATE orders SET status='CANCELLED' WHERE id=$1", [o]);
    await db.client.query("UPDATE positions SET open_volume=0.5 WHERE id=$1", [p]);
    await pending(evaluation);
  });
  it.each(["reschedule", "cancel", "omit", "downgrade"])(
    "after-onset %s preserves missed obligations without an existing planner restriction",
    async (kind) => {
      await pending();
      await position();
      await publish();
      await clock(END);
      await publish(
        kind === "omit"
          ? []
          : [
              {
                ...event,
                ...(kind === "reschedule"
                  ? { scheduledAt: "2026-10-14T13:03:00.000Z" }
                  : kind === "cancel"
                    ? { status: "CANCELLED" as const }
                    : { impact: "LOW" as const }),
              },
            ],
      );
      expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
      await Promise.all([
        planFundedNewsAccount(db.client, funded),
        planFundedNewsAccount(db.client, funded),
      ]);
      expect(
        (await db.client.query("SELECT * FROM funded_news_restrictions", [])).rows,
      ).toHaveLength(1);
      expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(2);
      expect((await db.client.query("SELECT * FROM news_rule_events", [])).rows).toHaveLength(0);
    },
  );
  it.each(["cancellation", "reschedule"])(
    "does not bind newly admitted post-%s exposure to the retired interval",
    async (kind) => {
      event = { ...event, id: "A0000000-0000-4000-8000-000000000001" };
      await publish();
      await clock(START);
      await publish([
        kind === "cancellation"
          ? { ...event, status: "CANCELLED" }
          : { ...event, scheduledAt: "2026-10-14T13:03:00.000Z" },
      ]);
      expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
      const after = START;
      await clock(after);
      expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
      await pending(funded, after);
      await position(funded, after);
      expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
      expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
      await planFundedNewsAccount(db.client, funded);
      expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toEqual([]);
    },
  );
  it("captures genuine old exposure IDs despite equal or slightly future application timestamps", async () => {
    const ahead = new Date(START.getTime() + 1000);
    await pending(funded, ahead);
    await position(funded, ahead);
    await publish();
    await clock(START);
    await publish([{ ...event, status: "CANCELLED" }]);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
    await planFundedNewsAccount(db.client, funded);
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(2);
  });
  it("reintroduced same-clock schedules bind exposure admitted during a cancellation gap", async () => {
    await publish();
    await clock(START);
    await publish([{ ...event, status: "CANCELLED" }]);
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    await pending(funded, START);
    await position(funded, START);
    await publish();
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_RESTRICTED");
    await planFundedNewsAccount(db.client, funded);
    expect((await db.client.query("SELECT * FROM funded_news_restrictions", [])).rows).toHaveLength(
      1,
    );
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(2);
    await publish([{ ...event, status: "CANCELLED" }]);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_LIQUIDATION_PENDING");
    await planFundedNewsAccount(db.client, funded);
    expect((await db.client.query("SELECT * FROM funded_news_restrictions", [])).rows).toHaveLength(
      1,
    );
    expect((await db.client.query("SELECT * FROM funded_news_intents", [])).rows).toHaveLength(2);
  });
  it("pre-onset cancellation releases the future window without creating recovery", async () => {
    await pending();
    await publish();
    await publish([{ ...event, status: "CANCELLED" }]);
    await clock(END);
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    expect(await discoverFundedNewsAccounts(db.client)).toEqual([]);
  });
  it("a first-discovered elapsed event is audit-only, while an in-window late publication is immediately binding", async () => {
    await pending();
    await position();
    await clock(END);
    await publish();
    expect(await fundedNewsEntryCode(db.client, funded)).toBeNull();
    expect(
      (
        await db.client.query<{ evidence: Record<string, unknown> }>(
          "SELECT evidence FROM economic_event_revisions",
          [],
        )
      ).rows[0]!.evidence["elapsedAtDiscovery"],
    ).toBe(true);
    await publish([{ ...event, id: randomUUID(), scheduledAt: "2026-10-14T12:09:00.000Z" }]);
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_RESTRICTED");
  });
  it("a Monday event fences the preceding Sunday across a missing previous week", async () => {
    await publish(
      [{ ...event, scheduledAt: "2026-10-19T00:01:00.000Z" }],
      "2026-10-19T00:00:00.000Z",
    );
    await clock(new Date("2026-10-18T23:58:00Z"));
    expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_RESTRICTED");
  });
  it("rejects stale draft versions, stale review hashes and duplicate publication", async () => {
    const r = await calendar.save(
      { weekStart: WEEK, version: null, events: [event], reason: "Draft race" },
      admin,
    );
    await expect(
      calendar.save({ weekStart: WEEK, version: null, events: [], reason: "Stale writer" }, admin),
    ).rejects.toThrow("NEWS_VERSION_CONFLICT");
    await expect(
      calendar.publish(
        WEEK,
        { version: r.version, contentHash: "a".repeat(64), confirm: true, reason: "Wrong hash" },
        admin,
      ),
    ).rejects.toThrow("NEWS_VERSION_CONFLICT");
    await calendar.publish(
      WEEK,
      {
        version: r.version,
        contentHash: r.contentHash,
        confirm: true,
        reason: "Reviewed exact schedule",
      },
      admin,
    );
    await expect(
      calendar.publish(
        WEEK,
        {
          version: r.version,
          contentHash: r.contentHash,
          confirm: true,
          reason: "Duplicate retry",
        },
        admin,
      ),
    ).rejects.toThrow("NEWS_VERSION_CONFLICT");
    expect((await db.client.query("SELECT * FROM manual_news_publications", [])).rows).toHaveLength(
      1,
    );
  });
  it("serializes two concurrent publishers and two absent-week creators", async () => {
    const creates = await Promise.allSettled([
      calendar.save({ weekStart: WEEK, version: null, events: [event], reason: "Create A" }, admin),
      calendar.save({ weekStart: WEEK, version: null, events: [event], reason: "Create B" }, admin),
    ]);
    expect(creates.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const r = await calendar.review(WEEK);
    const publishes = await Promise.allSettled([
      calendar.publish(
        WEEK,
        { version: r.version, contentHash: r.contentHash, confirm: true, reason: "Publisher A" },
        admin,
      ),
      calendar.publish(
        WEEK,
        { version: r.version, contentHash: r.contentHash, confirm: true, reason: "Publisher B" },
        admin,
      ),
    ]);
    expect(publishes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });
  it("publication waits for a concurrent exposure writer's shared fence, then recovers that committed order", async () => {
    const draft = await calendar.save(
      { weekStart: WEEK, version: null, events: [event], reason: "Concurrent publication review" },
      admin,
    );
    const writer = await db.client.pool.connect();
    try {
      await writer.query("BEGIN");
      await writer.query("SELECT public.funded_news_entry_code($1)", [funded]);
      await clock(START);
      const publishing = calendar.publish(
        WEEK,
        {
          version: draft.version,
          contentHash: draft.contentHash,
          confirm: true,
          reason: "Concurrent publication",
        },
        admin,
      );
      await expect
        .poll(
          async () =>
            (
              await db.client.query<{ waiting: boolean }>(
                `SELECT EXISTS(SELECT 1 FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND locktype='advisory' AND objid=hashtext('funded-news-calendar')::oid AND NOT granted) AS waiting`,
                [],
              )
            ).rows[0]?.waiting,
          { timeout: 3000, interval: 10 },
        )
        .toBe(true);
      const o = randomUUID();
      await writer.query(
        `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version) VALUES($1::uuid,$2,$1::text,'STOP','BUY','EURGBP',1,1.2,'PENDING',$3,0)`,
        [o, funded, START],
      );
      await writer.query("COMMIT");
      await publishing;
      expect(await fundedNewsEntryCode(db.client, funded)).toBe("NEWS_RESTRICTED");
      await planFundedNewsAccount(db.client, funded);
      expect((await db.client.query("SELECT order_id FROM funded_news_intents", [])).rows).toEqual([
        { order_id: o },
      ]);
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
    }
  });
  it("calendar authority corruption fails closed and is never an empty-calendar success", async () => {
    await db.client.query(
      "ALTER TABLE manual_news_control DISABLE TRIGGER manual_news_control_immutable",
      [],
    );
    try {
      await db.client.query("DELETE FROM manual_news_control", []);
      await expect(fundedNewsEntryCode(db.client, funded)).rejects.toThrow(
        "NEWS_CALENDAR_UNAVAILABLE",
      );
      expect(await fundedNewsEntryCode(db.client, evaluation)).toBeNull();
      await expect(calendar.list()).rejects.toThrow("NEWS_CALENDAR_UNAVAILABLE");
      await expect(calendar.upcoming()).rejects.toThrow("NEWS_CALENDAR_UNAVAILABLE");
      await expect(discoverFundedNewsAccounts(db.client)).rejects.toThrow(
        "NEWS_CALENDAR_UNAVAILABLE",
      );
    } finally {
      await db.client.query(
        `INSERT INTO manual_news_control VALUES('MANUAL_ADMIN',public.prop_venturas_risk_now(),'{"positionIds":[],"orderIds":[]}'::jsonb) ON CONFLICT DO NOTHING`,
        [],
      );
      await db.client.query(
        "ALTER TABLE manual_news_control ENABLE TRIGGER manual_news_control_immutable",
        [],
      );
    }
  });
  it("retains immutable publication, audit, revision and original-principal evidence", async () => {
    await publish();
    await expect(db.client.query("DELETE FROM manual_news_publications", [])).rejects.toThrow(
      "NEWS_HISTORY_IMMUTABLE",
    );
    await expect(
      db.client.query("UPDATE manual_news_audit SET reason='changed'", []),
    ).rejects.toThrow("NEWS_HISTORY_IMMUTABLE");
    await expect(
      db.client.query(
        "UPDATE economic_event_revisions SET scheduled_at=scheduled_at+interval '1 hour'",
        [],
      ),
    ).rejects.toThrow("NEWS_HISTORY_IMMUTABLE");
    expect(
      (
        await db.client.query(
          "SELECT starting_balance*0.98 AS floor FROM trading_accounts WHERE id=$1",
          [funded],
        )
      ).rows[0]?.["floor"],
    ).toBe("98000.0000000000");
    expect((await db.client.query("SELECT * FROM ledger_transactions", [])).rows).toEqual([]);
    await db.client.query("UPDATE economic_events SET impact='LOW' WHERE id=$1", [event.id]);
    await expect(fundedNewsEntryCode(db.client, funded)).rejects.toThrow(
      "NEWS_CALENDAR_UNAVAILABLE",
    );
    await expect(calendar.upcoming()).rejects.toThrow("NEWS_CALENDAR_UNAVAILABLE");
  });
});
