import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

// Minimal rows that satisfy NOT NULL and CHECK constraints. Foreign keys are skipped by the
// replica session role below, so each fixture proves only the guard trigger, not the domain.
const id = () => randomUUID();
const uuid = (value: string) => `'${value}'::uuid`;
const AUDIT_FIXTURES: Readonly<Record<string, () => string>> = {
  admin_operational_actions: () =>
    `INSERT INTO admin_operational_actions VALUES ('key-${id()}','TEST','{}','{}',now())`,
  rule_audit_history: () =>
    `INSERT INTO rule_audit_history(id,admin_id,target_entity,attribute_name,old_value,new_value,reason,effective_timestamp,affected_scope,rule_version,created_at)
     VALUES (${uuid(id())},${uuid(id())},'entity','attr','1','2','reason',now(),'FUTURE_ONLY',1,now())`,
  payout_reviews: () =>
    `INSERT INTO payout_reviews(id,payout_id,admin_id,decision,original_requested_amount,eligible_amount_snapshot,internal_reason,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'APPROVE_EXACT',10,10,'reason',now())`,
  competition_audit_events: () =>
    `INSERT INTO competition_audit_events(id,competition_id,event_type,actor_type,created_at)
     VALUES (${uuid(id())},${uuid(id())},'TEST','ADMIN',now())`,
  competition_corrections: () =>
    `INSERT INTO competition_corrections(id,competition_id,entry_id,correction_type,before_snapshot,after_snapshot,impact_assessment,reason,created_by_admin_id,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'TEST','{}','{}','impact','reason',${uuid(id())},now())`,
  competition_disqualifications: () =>
    `INSERT INTO competition_disqualifications(id,competition_id,entry_id,source,rule_code,reason,actor_type,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'ADMIN','RULE','reason','ADMIN',now())`,
  security_events: () =>
    `INSERT INTO security_events(id,principal_type,event_type,created_at)
     VALUES (${uuid(id())},'ADMIN','TEST',now())`,
  account_events: () =>
    `INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
     VALUES (${uuid(id())},${uuid(id())},1,'TEST','{}',now(),now())`,
  kyc_reviews: () =>
    `INSERT INTO kyc_reviews(id,kyc_case_id,submission_id,admin_id,decision,reason,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},${uuid(id())},'APPROVE','reason',now())`,
  challenge_reviews: () =>
    `INSERT INTO challenge_reviews(id,challenge_phase_attempt_id,admin_id,decision,reason,eligibility_snapshot,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'APPROVE','reason','{}',now())`,
  ticket_status_events: () =>
    `INSERT INTO ticket_status_events(id,ticket_id,to_status,actor_type,created_at)
     VALUES (${uuid(id())},${uuid(id())},'OPEN','SYSTEM',now())`,
  ticket_assignments: () =>
    `INSERT INTO ticket_assignments(id,ticket_id,action,created_at)
     VALUES (${uuid(id())},${uuid(id())},'CLAIM',now())`,
  payment_mismatch_reviews: () =>
    `INSERT INTO payment_mismatch_reviews(id,payment_id,admin_id,decision,reason,asset,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'ACCEPT','reason','BTC',now())`,
  balance_adjustments: () =>
    `INSERT INTO balance_adjustments(id,trading_account_id,ledger_transaction_id,direction,amount,before_balance,after_balance,reason,admin_id,created_at)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'CREDIT',1,10,11,'reason',${uuid(id())},now())`,
  news_rule_events: () =>
    `INSERT INTO news_rule_events(id,trading_account_id,economic_event_id,action_type,violation_number,disposition,evidence,occurred_at,event_key)
     VALUES (${uuid(id())},${uuid(id())},${uuid(id())},'TEST',1,'WARNING','{}',now(),'key-${id()}')`,
};

// G-01: audit/history tables that are insert-only in every code path (api, engine, worker, the
// database package, test-harness seed). Tables legitimately updated by code (state machines and
// status columns) are intentionally absent; see migration 0051.
const GUARDED_BY_0051 = Object.keys(AUDIT_FIXTURES);
// Already guarded by earlier migrations; verified here so the whole audit sweep is in one place.
const GUARDED_EARLIER = [
  "coupon_campaign_audit",
  "payout_status_events",
  "manual_news_audit",
  "balance_mutations",
  "account_risk_holds",
];

function insertAdminAudit(database: IsolatedTestDatabase, overrides: Record<string, unknown> = {}) {
  const row = {
    id: randomUUID(),
    surface: "ADMIN",
    actor_id: randomUUID(),
    actor_role: "SUPER_ADMIN",
    action: "TEST_ACTION",
    target_type: "TEST_TARGET",
    target_id: "target-1",
    request_id: `request-${randomUUID()}`,
    recorded_in_transaction: true,
    ...overrides,
  };
  const columns = Object.keys(row);
  return database.client.query(
    `INSERT INTO admin_audit_events(${columns.join(",")})
     VALUES (${columns.map((_, index) => `$${index + 1}`).join(",")}) RETURNING id`,
    Object.values(row),
  );
}

describe("admin audit trail and append-only evidence (O-02, G-01; migration 0051)", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  });

  it("stores an audit event with the database clock and every evidence column", async () => {
    const result = await insertAdminAudit(database, {
      before: JSON.stringify({ status: "A" }),
      after: JSON.stringify({ status: "B" }),
      ip: "203.0.113.9",
      user_agent: "vitest",
    });
    const stored = await database.client.query<{
      occurred_age_ms: number;
      ip: string;
      before: unknown;
      after: unknown;
    }>(
      `SELECT extract(epoch FROM (clock_timestamp() - occurred_at)) * 1000 AS occurred_age_ms,
              host(ip) AS ip, before, after
         FROM admin_audit_events WHERE id = $1`,
      [(result.rows[0] as { id: string }).id],
    );
    expect(stored.rows[0]?.ip).toBe("203.0.113.9");
    expect(stored.rows[0]?.before).toEqual({ status: "A" });
    expect(stored.rows[0]?.after).toEqual({ status: "B" });
    expect(Number(stored.rows[0]?.occurred_age_ms)).toBeLessThan(5_000);
  });

  it.each([
    ["an unknown surface", { surface: "TRADER" }],
    ["an unknown actor role", { actor_role: "ROOT" }],
    ["an anonymous actor that claims a role", { actor_id: null, actor_role: "ADMIN" }],
    ["an empty action", { action: "" }],
    ["an empty target type", { target_type: "" }],
    ["an empty request id", { request_id: "" }],
  ])("rejects %s", async (_name, overrides) => {
    await expect(insertAdminAudit(database, overrides)).rejects.toMatchObject({ code: "23514" });
  });

  it("allows an unauthenticated actor only when it is recorded as such", async () => {
    await expect(
      insertAdminAudit(database, { actor_id: null, actor_role: "UNAUTHENTICATED" }),
    ).resolves.toBeDefined();
  });

  it("refuses UPDATE, DELETE and TRUNCATE on admin_audit_events", async () => {
    const result = await insertAdminAudit(database);
    const auditId = (result.rows[0] as { id: string }).id;
    for (const statement of [
      ["UPDATE admin_audit_events SET action = 'TAMPERED' WHERE id = $1", [auditId]],
      ["UPDATE admin_audit_events SET after = '{}'::jsonb", []],
      ["DELETE FROM admin_audit_events WHERE id = $1", [auditId]],
      ["DELETE FROM admin_audit_events", []],
      ["TRUNCATE TABLE admin_audit_events CASCADE", []],
    ] as const) {
      await expect(database.client.query(statement[0], [...statement[1]])).rejects.toMatchObject({
        code: "23514",
        message: expect.stringContaining("AUDIT_EVIDENCE_IMMUTABLE") as string,
      });
    }
    // Since migration 0063 the audit trail is referenced by foreign keys (admin-authored version
    // rows), so a plain TRUNCATE is refused by PostgreSQL itself before any trigger can fire.
    await expect(
      database.client.query("TRUNCATE TABLE admin_audit_events", []),
    ).rejects.toMatchObject({
      code: "0A000",
      message: expect.stringContaining("referenced in a foreign key constraint") as string,
    });
    const surviving = await database.client.query(
      "SELECT action FROM admin_audit_events WHERE id = $1",
      [auditId],
    );
    expect(surviving.rows).toEqual([{ action: "TEST_ACTION" }]);
  });

  it.each(GUARDED_BY_0051)(
    "G-01: %s rejects UPDATE and DELETE but still accepts INSERT",
    async (table) => {
      const insert = AUDIT_FIXTURES[table];
      expect(insert).toBeDefined();
      const client = await database.client.pool.connect();
      try {
        // Foreign keys are system triggers: the replica role skips them for the fixture INSERT
        // only. It also skips user triggers, so it is switched back before the guarded writes.
        await client.query("SET session_replication_role = replica");
        await client.query(insert!());
        await client.query("SET session_replication_role = origin");
        const column = await client.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position LIMIT 1`,
          [table],
        );
        const first = column.rows[0]?.column_name ?? "";
        for (const statement of [
          `UPDATE ${table} SET ${first} = ${first}`,
          `DELETE FROM ${table}`,
        ]) {
          await expect(client.query(statement)).rejects.toMatchObject({
            code: "23514",
            message: expect.stringContaining(
              `AUDIT_EVIDENCE_IMMUTABLE: ${table} is append-only`,
            ) as string,
          });
        }
      } finally {
        await client.query("SET session_replication_role = origin");
        client.release();
      }
    },
  );

  it("G-01: every table guarded by 0051 or earlier migrations really has a blocking trigger", async () => {
    const result = await database.client.query<{ table_name: string }>(
      `SELECT DISTINCT c.relname AS table_name
         FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
          AND (t.tgtype & 8) = 8 AND (t.tgtype & 16) = 16`,
      [],
    );
    const withUpdateDeleteTrigger = new Set(result.rows.map((row) => row.table_name));
    for (const table of [...GUARDED_BY_0051, ...GUARDED_EARLIER, "admin_audit_events"]) {
      expect(withUpdateDeleteTrigger.has(table), table).toBe(true);
    }
  });
});
