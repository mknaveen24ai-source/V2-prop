import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { riskBreaches } from "./schema/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const USER_ID = "018f47a4-7f2c-7b10-9f3b-800000000001";
const ACCOUNT_ID = "018f47a4-7f2c-7b10-9f3b-800000000002";
const ECONOMIC_EVENT_ID = "018f47a4-7f2c-7b10-9f3b-800000000003";
const ORDER_ID = "018f47a4-7f2c-7b10-9f3b-800000000004";
const EXECUTION_ID = "018f47a4-7f2c-7b10-9f3b-800000000005";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("Day 8 challenge risk enforcement evidence persistence", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  afterEach(async () => {
    if (testDatabase !== undefined) {
      await resetDatabaseTables(testDatabase);
    }
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  async function insertParents(): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, 8001, 'day8@example.test', 'day8@example.test', 'ACTIVE',
                 '2026-08-30T08:00:00Z', '2026-08-30T08:00:00Z')`,
      [USER_ID],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
         rule_snapshot_version, created_at, updated_at
       ) VALUES ($1, $2, '1S1P000801', 'CHALLENGE', 'USD', '100000.00000000',
                 '100000.00000000', '100000.00000000', '0.00000000', '0.00000000',
                 'ACTIVE', '{"version":1}'::jsonb, 1, '2026-08-30T08:00:00Z',
                 '2026-08-30T08:00:00Z')`,
      [ACCOUNT_ID, USER_ID],
    );
  }

  async function insertEconomicEvent(
    id = ECONOMIC_EVENT_ID,
    providerEventId = "provider-event-1",
  ): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO economic_events (
         id, provider, provider_event_id, title, currency, impact, scheduled_at, status,
         source_payload_hash, created_at, updated_at
       ) VALUES ($1, 'FUTURE_PROVIDER', $2, 'Rate decision', 'XYZ', 'FUTURE_IMPACT',
                 '2026-08-30T09:00:00Z', 'FUTURE_STATUS', 'sha256:event-1',
                 '2026-08-30T08:01:00Z', '2026-08-30T08:01:00Z')`,
      [id, providerEventId],
    );
  }

  async function insertWarning(id: string, warningKey: string): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO risk_warnings (
         id, trading_account_id, warning_type, warning_key, evidence, occurred_at
       ) VALUES ($1, $2, 'FUTURE_WARNING_TYPE', $3, '{"version":1}'::jsonb,
                 '2026-08-30T09:00:01Z')`,
      [id, ACCOUNT_ID, warningKey],
    );
  }

  async function insertNewsEvent(input: {
    id: string;
    eventKey: string;
    violationNumber: number;
    disposition: string;
    relatedOrderId?: string | null;
    relatedExecutionId?: string | null;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO news_rule_events (
         id, trading_account_id, economic_event_id, action_type, related_order_id,
         related_execution_id, violation_number, disposition, evidence, occurred_at, event_key
       ) VALUES ($1, $2, $3, 'FUTURE_ACTION_TYPE', $4, $5, $6, $7,
                 '{"version":1}'::jsonb, '2026-08-30T09:00:02Z', $8)`,
      [
        input.id,
        ACCOUNT_ID,
        ECONOMIC_EVENT_ID,
        input.relatedOrderId ?? null,
        input.relatedExecutionId ?? null,
        input.violationNumber,
        input.disposition,
        input.eventKey,
      ],
    );
  }

  async function insertBreach(input: {
    id: string;
    breachKey: string;
    lifecycleVersion?: string;
    profileType?: string;
    status?: string;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO risk_breaches (
         id, trading_account_id, lifecycle_version, breach_key, profile_type, rule_type,
         threshold, reference_value, observed_balance, observed_equity, previous_equity,
         evidence, status, detected_at, created_at
       ) VALUES ($1, $2, $3, $4, $5, 'FUTURE_RULE_TYPE', '-100.00000000',
                 '-200.00000000', '-300.00000000', '-400.00000000', '-500.00000000',
                 '{"version":1}'::jsonb, $6, '2026-08-30T09:00:03Z',
                 '2026-08-30T09:00:03Z')`,
      [
        input.id,
        ACCOUNT_ID,
        input.lifecycleVersion ?? "1",
        input.breachKey,
        input.profileType ?? "CHALLENGE",
        input.status ?? "CLAIMED",
      ],
    );
  }

  it("creates exactly four Day 8 tables with exact columns, nullability, and no defaults", async () => {
    const tableNames = ["economic_events", "news_rule_events", "risk_breaches", "risk_warnings"];
    const columns = await testDatabase.client.query<{ table_name: string; signature: string }>(
      `SELECT table_name,
              string_agg(column_name || ':' || data_type || ':' || is_nullable, ','
                         ORDER BY ordinal_position) AS signature
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
        GROUP BY table_name ORDER BY table_name`,
      [tableNames],
    );

    expect(columns.rows).toEqual([
      {
        table_name: "economic_events",
        signature:
          "id:uuid:NO,provider:text:NO,provider_event_id:text:NO,title:text:NO,currency:text:NO,impact:text:NO,scheduled_at:timestamp with time zone:NO,status:text:NO,source_payload_hash:text:NO,created_at:timestamp with time zone:NO,updated_at:timestamp with time zone:NO",
      },
      {
        table_name: "news_rule_events",
        signature:
          "id:uuid:NO,trading_account_id:uuid:NO,economic_event_id:uuid:NO,action_type:text:NO,related_order_id:uuid:YES,related_execution_id:uuid:YES,violation_number:integer:NO,disposition:text:NO,evidence:jsonb:NO,occurred_at:timestamp with time zone:NO,event_key:text:NO",
      },
      {
        table_name: "risk_breaches",
        signature:
          "id:uuid:NO,trading_account_id:uuid:NO,lifecycle_version:bigint:NO,breach_key:text:NO,profile_type:text:NO,rule_type:text:NO,threshold:numeric:YES,reference_value:numeric:YES,observed_balance:numeric:NO,observed_equity:numeric:NO,previous_equity:numeric:YES,evidence:jsonb:NO,status:text:NO,detected_at:timestamp with time zone:NO,finalized_at:timestamp with time zone:YES,created_at:timestamp with time zone:NO",
      },
      {
        table_name: "risk_warnings",
        signature:
          "id:uuid:NO,trading_account_id:uuid:NO,warning_type:text:NO,warning_key:text:NO,evidence:jsonb:NO,occurred_at:timestamp with time zone:NO,cleared_at:timestamp with time zone:YES",
      },
    ]);

    const defaults = await testDatabase.client.query<{ key: string }>(
      `SELECT table_name || '.' || column_name AS key
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1::text[])
          AND column_default IS NOT NULL ORDER BY key`,
      [tableNames],
    );
    expect(defaults.rows).toEqual([]);
  });

  it("uses NUMERIC(24,8) and all six locked NO ACTION foreign keys", async () => {
    const numeric = await testDatabase.client.query<{
      key: string;
      numeric_precision: number;
      numeric_scale: number;
    }>(
      `SELECT table_name || '.' || column_name AS key, numeric_precision, numeric_scale
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'risk_breaches'
          AND data_type = 'numeric' ORDER BY key`,
      [],
    );
    expect(numeric.rows).toEqual([
      { key: "risk_breaches.observed_balance", numeric_precision: 24, numeric_scale: 8 },
      { key: "risk_breaches.observed_equity", numeric_precision: 24, numeric_scale: 8 },
      { key: "risk_breaches.previous_equity", numeric_precision: 24, numeric_scale: 8 },
      { key: "risk_breaches.reference_value", numeric_precision: 24, numeric_scale: 8 },
      { key: "risk_breaches.threshold", numeric_precision: 24, numeric_scale: 8 },
    ]);

    const foreignKeys = await testDatabase.client.query<{
      key: string;
      foreign_table: string;
      delete_rule: string;
      update_rule: string;
      is_nullable: string;
    }>(
      `SELECT tc.table_name || '.' || kcu.column_name AS key,
              ccu.table_name AS foreign_table, rc.delete_rule, rc.update_rule, col.is_nullable
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON kcu.constraint_schema = tc.constraint_schema AND kcu.constraint_name = tc.constraint_name
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_schema = tc.constraint_schema AND ccu.constraint_name = tc.constraint_name
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema = tc.constraint_schema AND rc.constraint_name = tc.constraint_name
         JOIN information_schema.columns col
           ON col.table_schema = tc.table_schema AND col.table_name = tc.table_name
          AND col.column_name = kcu.column_name
        WHERE tc.constraint_schema = 'public' AND tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_name = ANY($1::text[]) ORDER BY key`,
      [["news_rule_events", "risk_breaches", "risk_warnings"]],
    );
    expect(foreignKeys.rows).toEqual([
      {
        key: "news_rule_events.economic_event_id",
        foreign_table: "economic_events",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "news_rule_events.related_execution_id",
        foreign_table: "trade_executions",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "YES",
      },
      {
        key: "news_rule_events.related_order_id",
        foreign_table: "orders",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "YES",
      },
      {
        key: "news_rule_events.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "risk_breaches.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
      {
        key: "risk_warnings.trading_account_id",
        foreign_table: "trading_accounts",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
        is_nullable: "NO",
      },
    ]);
  });

  it("has only the exact Day 8 physical index set", async () => {
    const indexes = await testDatabase.client.query<{ key: string; indexdef: string }>(
      `SELECT tablename || '.' || indexname AS key, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = ANY($1::text[]) ORDER BY key`,
      [["economic_events", "news_rule_events", "risk_breaches", "risk_warnings"]],
    );
    expect(indexes.rows.map((row) => row.key)).toEqual([
      "economic_events.economic_events_currency_scheduled_idx",
      "economic_events.economic_events_impact_scheduled_idx",
      "economic_events.economic_events_pkey",
      "economic_events.economic_events_provider_event_unique",
      "economic_events.economic_events_status_scheduled_idx",
      "news_rule_events.news_rule_events_account_occurred_idx",
      "news_rule_events.news_rule_events_event_key_unique",
      "news_rule_events.news_rule_events_pkey",
      "risk_breaches.risk_breaches_account_detected_idx",
      "risk_breaches.risk_breaches_breach_key_unique",
      "risk_breaches.risk_breaches_pkey",
      "risk_breaches.risk_breaches_status_detected_idx",
      "risk_warnings.risk_warnings_account_occurred_idx",
      "risk_warnings.risk_warnings_pkey",
      "risk_warnings.risk_warnings_warning_key_unique",
    ]);
    const descendingIndexes = indexes.rows.filter((row) => row.indexdef.includes("DESC"));
    expect(descendingIndexes).toHaveLength(4);
    expect(descendingIndexes.every((row) => row.indexdef.includes("DESC NULLS LAST"))).toBe(true);
  });

  it("keeps extensible registries open while enforcing locked structural vocabularies", async () => {
    await insertParents();
    await insertEconomicEvent();
    await insertWarning(testId(100), "warning:1");
    await insertNewsEvent({
      id: testId(101),
      eventKey: "news:1",
      violationNumber: 1,
      disposition: "WARNING",
    });
    await insertNewsEvent({
      id: testId(102),
      eventKey: "news:2",
      violationNumber: 2,
      disposition: "BREACH",
    });
    await insertBreach({ id: testId(103), breachKey: "breach:1" });

    await insertNewsEvent({
      id: testId(104),
      eventKey: "news:3",
      violationNumber: 3,
      disposition: "BREACH",
    });
    await expect(
      insertNewsEvent({
        id: testId(109),
        eventKey: "news:11",
        violationNumber: 11,
        disposition: "BREACH",
      }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertNewsEvent({
        id: testId(105),
        eventKey: "news:5",
        violationNumber: 1,
        disposition: "UNKNOWN",
      }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertBreach({ id: testId(106), breachKey: "breach:2", lifecycleVersion: "0" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertBreach({ id: testId(107), breachKey: "breach:3", profileType: "UNKNOWN" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertBreach({ id: testId(108), breachKey: "breach:4", status: "UNKNOWN" }),
    ).rejects.toMatchObject({ code: "23514" });

    const signed = await testDatabase.client.query<{
      threshold: string;
      reference_value: string;
      observed_balance: string;
      observed_equity: string;
      previous_equity: string;
    }>(
      `SELECT threshold, reference_value, observed_balance, observed_equity, previous_equity
         FROM risk_breaches WHERE breach_key = 'breach:1'`,
      [],
    );
    expect(signed.rows[0]).toEqual({
      threshold: "-100.00000000",
      reference_value: "-200.00000000",
      observed_balance: "-300.00000000",
      observed_equity: "-400.00000000",
      previous_equity: "-500.00000000",
    });
  });

  it.each([
    { violationNumber: 1, disposition: "BREACH" },
    { violationNumber: 2, disposition: "WARNING" },
  ])(
    "allows strike $violationNumber with $disposition under a mutable news limit",
    async ({ violationNumber, disposition }) => {
      await insertParents();
      await insertEconomicEvent();

      await insertNewsEvent({
        id: testId(110),
        eventKey: `mutable-news:${violationNumber}:${disposition}`,
        violationNumber,
        disposition,
      });
    },
  );

  it.each(["CHALLENGE", "FUNDED", "COMPETITION"])(
    "accepts the locked %s risk breach profile type",
    async (profileType) => {
      await insertParents();

      await expect(
        insertBreach({
          id: testId(120),
          breachKey: `profile:${profileType}`,
          profileType,
        }),
      ).resolves.toBeUndefined();
    },
  );

  it.each(["CLAIMED", "PROCESSING", "FINALIZED", "CORRECTED"])(
    "accepts the locked %s risk breach status",
    async (status) => {
      await insertParents();

      await expect(
        insertBreach({
          id: testId(130),
          breachKey: `status:${status}`,
          status,
        }),
      ).resolves.toBeUndefined();
    },
  );

  it("round-trips every signed high-precision breach numeric as an exact Drizzle string", async () => {
    await insertParents();
    const expected = {
      threshold: "-9999999999999999.12345678",
      referenceValue: "-8888888888888888.23456789",
      observedBalance: "-7777777777777777.34567891",
      observedEquity: "-6666666666666666.45678912",
      previousEquity: "-5555555555555555.56789123",
    };
    const id = testId(140);

    await testDatabase.client.db.insert(riskBreaches).values({
      id,
      tradingAccountId: ACCOUNT_ID,
      lifecycleVersion: 1n,
      breachKey: "breach:drizzle-high-precision",
      profileType: "CHALLENGE",
      ruleType: "FUTURE_RULE_TYPE",
      ...expected,
      evidence: { version: 1 },
      status: "CLAIMED",
      detectedAt: new Date("2026-08-30T09:00:03Z"),
      createdAt: new Date("2026-08-30T09:00:03Z"),
    });

    const [actual] = await testDatabase.client.db
      .select({
        threshold: riskBreaches.threshold,
        referenceValue: riskBreaches.referenceValue,
        observedBalance: riskBreaches.observedBalance,
        observedEquity: riskBreaches.observedEquity,
        previousEquity: riskBreaches.previousEquity,
      })
      .from(riskBreaches)
      .where(eq(riskBreaches.id, id));

    expect(actual).toBeDefined();
    for (const value of Object.values(actual ?? {})) {
      expect(typeof value).toBe("string");
    }
    expect(actual).toEqual(expected);
  });

  it("enforces opaque idempotency-key uniqueness without parsing key format", async () => {
    await insertParents();
    await insertEconomicEvent();
    await insertWarning(testId(200), "opaque warning key !@#");
    await insertNewsEvent({
      id: testId(201),
      eventKey: "opaque news key !@#",
      violationNumber: 1,
      disposition: "WARNING",
    });
    await insertBreach({ id: testId(202), breachKey: "opaque breach key !@#" });

    await expect(insertEconomicEvent(testId(203))).rejects.toMatchObject({ code: "23505" });
    await expect(insertWarning(testId(204), "opaque warning key !@#")).rejects.toMatchObject({
      code: "23505",
    });
    await expect(
      insertNewsEvent({
        id: testId(205),
        eventKey: "opaque news key !@#",
        violationNumber: 1,
        disposition: "WARNING",
      }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertBreach({ id: testId(206), breachKey: "opaque breach key !@#" }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("supports nullable links, mutable projection/clear fields, and immutable news evidence", async () => {
    await insertParents();
    await insertEconomicEvent();
    await insertWarning(testId(300), "warning:mutable-clear");
    await insertNewsEvent({
      id: testId(301),
      eventKey: "news:stable-evidence",
      violationNumber: 1,
      disposition: "WARNING",
    });
    await insertBreach({ id: testId(302), breachKey: "breach:nullable", status: "PROCESSING" });

    await testDatabase.client.query(
      `UPDATE risk_warnings SET cleared_at = '2026-08-30T10:00:00Z'
        WHERE warning_key = 'warning:mutable-clear'`,
      [],
    );
    await testDatabase.client.query(
      `UPDATE economic_events
          SET title = 'Corrected rate decision', scheduled_at = '2026-08-30T09:30:00Z',
              updated_at = '2026-08-30T08:30:00Z'
        WHERE id = $1`,
      [ECONOMIC_EVENT_ID],
    );
    await testDatabase.client.query(
      `UPDATE risk_breaches
          SET status = 'FINALIZED', finalized_at = '2026-08-30T10:01:00Z'
        WHERE breach_key = 'breach:nullable'`,
      [],
    );

    const result = await testDatabase.client.query<{
      title: string;
      evidence: { version: number };
      cleared_at: Date;
      status: string;
      finalized_at: Date;
    }>(
      `SELECT economic_events.title, news_rule_events.evidence, risk_warnings.cleared_at,
              risk_breaches.status, risk_breaches.finalized_at
         FROM news_rule_events
         JOIN economic_events ON economic_events.id = news_rule_events.economic_event_id
         JOIN risk_warnings ON risk_warnings.warning_key = 'warning:mutable-clear'
         JOIN risk_breaches ON risk_breaches.breach_key = 'breach:nullable'
        WHERE news_rule_events.event_key = 'news:stable-evidence'`,
      [],
    );
    expect(result.rows[0]).toMatchObject({
      title: "Corrected rate decision",
      evidence: { version: 1 },
      status: "FINALIZED",
    });
    expect(result.rows[0]?.cleared_at).toBeInstanceOf(Date);
    expect(result.rows[0]?.finalized_at).toBeInstanceOf(Date);
  });

  it("enforces nullable related entity FKs with NO ACTION deletion protection", async () => {
    await insertParents();
    await insertEconomicEvent();
    await testDatabase.client.query(
      `INSERT INTO orders (
         id, trading_account_id, client_command_id, order_type, side, symbol,
         requested_volume, status, created_at
       ) VALUES ($1, $2, 'day8-command-1', 'MARKET', 'BUY', 'EURUSD', '1.00000000',
                 'FILLED', '2026-08-30T08:55:00Z')`,
      [ORDER_ID, ACCOUNT_ID],
    );
    await testDatabase.client.query(
      `INSERT INTO trade_executions (
         id, trading_account_id, order_id, execution_type, symbol, side, volume,
         execution_price, executed_at, created_at
       ) VALUES ($1, $2, $3, 'OPEN', 'EURUSD', 'BUY', '1.00000000', '1.10000000',
                 '2026-08-30T09:00:00Z', '2026-08-30T09:00:00Z')`,
      [EXECUTION_ID, ACCOUNT_ID, ORDER_ID],
    );
    await insertNewsEvent({
      id: testId(400),
      eventKey: "news:linked",
      violationNumber: 1,
      disposition: "WARNING",
      relatedOrderId: ORDER_ID,
      relatedExecutionId: EXECUTION_ID,
    });

    await expect(
      testDatabase.client.query("DELETE FROM economic_events WHERE id = $1", [ECONOMIC_EVENT_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM trade_executions WHERE id = $1", [EXECUTION_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM orders WHERE id = $1", [ORDER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });
});
