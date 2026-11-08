import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const USER_ID = "018f47a4-7f2c-7b10-9f3b-a00000000001";
const PRODUCT_ID = "018f47a4-7f2c-7b10-9f3b-a00000000002";
const ORDER_ID = "018f47a4-7f2c-7b10-9f3b-a00000000003";
const CHALLENGE_ID = "018f47a4-7f2c-7b10-9f3b-a00000000004";
const PHASE_ID = "018f47a4-7f2c-7b10-9f3b-a00000000005";
const ACCOUNT_ID = "018f47a4-7f2c-7b10-9f3b-a00000000006";
const ATTEMPT_ID = "018f47a4-7f2c-7b10-9f3b-a00000000007";
const ADMIN_ID = "018f47a4-7f2c-7b10-9f3b-a00000000008";
const SUPPORT_AGENT_ID = "018f47a4-7f2c-7b10-9f3b-a00000000009";
const CREATED_AT = "2026-08-30T10:00:00.000Z";
const LAST_ACTIVE_AT = "2026-08-30T10:05:00.000Z";
const EXPIRES_AT = "2026-08-30T18:00:00.000Z";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("PostgreSQL Day 10 challenge review and internal identity persistence", () => {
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

  async function insertAdmin(): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO admin_identities (
         id, email_normalized, email_original, display_name, role, status, created_at, updated_at
       ) VALUES ($1, 'day10-owner@example.test', 'Day10-Owner@Example.test', 'Day 10 Owner',
                 'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, CREATED_AT],
    );
  }

  async function insertChallengeReviewParents(): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, 100001, 'day10-trader@example.test', 'Day10-Trader@Example.test',
                 'ACTIVE', $2, $2)`,
      [USER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products (
         id, product_version, challenge_type, account_size, base_price, currency, status,
         created_at, updated_at
       ) VALUES ($1, 1, 'ONE_STEP', '10000.00000000', '100.00000000', 'USD', 'ACTIVE',
                 $2, $2)`,
      [PRODUCT_ID, CREATED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: PRODUCT_ID,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: CREATED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
         final_amount, currency, code_application_type, status, created_at, updated_at
       ) VALUES ($1, 'PF-D10-ORDER', $2, $3, $4, '{"version":1}'::jsonb, '100.00000000',
                 '100.00000000', 'USD', 'NONE', 'COMPLETED', $5, $5)`,
      [ORDER_ID, checkoutId, USER_ID, PRODUCT_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges (
         id, user_id, challenge_order_id, challenge_type, original_account_size,
         product_version, current_phase_number, status, created_at
       ) VALUES ($1, $2, $3, 'ONE_STEP', '10000.00000000', 1, 1,
                 'PENDING_ADMIN_REVIEW', $4)`,
      [CHALLENGE_ID, USER_ID, ORDER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases (
         id, challenge_id, phase_number, rule_snapshot, profit_target_pct, status, created_at
       ) VALUES ($1, $2, 1, '{"version":1}'::jsonb, '10.00000000',
                 'PENDING_ADMIN_REVIEW', $3)`,
      [PHASE_ID, CHALLENGE_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts (
         id, user_id, public_account_id, purpose, currency, starting_balance, balance,
         equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
         rule_snapshot_version, created_at, updated_at
       ) VALUES ($1, $2, 'PF-D10-100001', 'CHALLENGE', 'USD', '10000.00000000',
                 '11000.00000000', '11000.00000000', '0.00000000', '1000.00000000',
                 'LOCKED', '{"version":1}'::jsonb, 1, $3, $3)`,
      [ACCOUNT_ID, USER_ID, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts (
         id, challenge_phase_id, attempt_number, trading_account_id, public_account_id,
         base_public_number, started_at, deadline_at, status, created_at
       ) VALUES ($1, $2, 1, $3, 'PF-D10-100001', 100001, $4,
                 '2026-09-29T10:00:00.000Z', 'PENDING_ADMIN_REVIEW', $4)`,
      [ATTEMPT_ID, PHASE_ID, ACCOUNT_ID, CREATED_AT],
    );
    await insertAdmin();
  }

  async function insertReview(
    decision: string,
    options?: { readonly id?: string; readonly reason?: string; readonly notes?: string | null },
  ): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO challenge_reviews (
         id, challenge_phase_attempt_id, admin_id, decision, reason, notes,
         eligibility_snapshot, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        options?.id ?? testId(100),
        ATTEMPT_ID,
        ADMIN_ID,
        decision,
        options?.reason ?? "Evidence reviewed",
        options?.notes ?? null,
        JSON.stringify({ targetReached: true, warnings: [] }),
        CREATED_AT,
      ],
    );
  }

  async function insertSupportAgent(options?: {
    readonly emailNormalized?: string;
    readonly emailOriginal?: string;
    readonly id?: string;
    readonly status?: string;
    readonly teamId?: string | null;
  }): Promise<void> {
    const emailNormalized = options?.emailNormalized ?? "agent@example.test";
    await testDatabase.client.query(
      `INSERT INTO support_agents (
         id, email_normalized, email_original, display_name, team_id, status, created_at, updated_at
       ) VALUES ($1, $2, $3, 'Support Agent', $4, $5, $6, $6)`,
      [
        options?.id ?? SUPPORT_AGENT_ID,
        emailNormalized,
        options?.emailOriginal ?? emailNormalized,
        options?.teamId ?? null,
        options?.status ?? "ACTIVE",
        CREATED_AT,
      ],
    );
  }

  async function insertSupportSession(options?: {
    readonly id?: string;
    readonly idleExpiresAt?: string | null;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO support_sessions (
         id, support_agent_id, refresh_family_id, refresh_secret_hash, token_version,
         created_at, last_active_at, expires_at, idle_expires_at
       ) VALUES ($1, $2, $3, 'sha256-day10-session', 1, $4, $5, $6, $7)`,
      [
        options?.id ?? testId(200),
        SUPPORT_AGENT_ID,
        testId(201),
        CREATED_AT,
        LAST_ACTIVE_AT,
        EXPIRES_AT,
        options?.idleExpiresAt ?? null,
      ],
    );
  }

  it("preserves exactly six Day 10 tables through the current migration chain", async () => {
    const dayTenTables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name`,
      [
        [
          "challenge_reviews",
          "support_agents",
          "support_credentials",
          "support_sessions",
          "support_agent_permissions",
          "security_events",
        ],
      ],
    );
    const applicationTables = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'`,
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );

    expect(dayTenTables.rows.map((row) => row.table_name)).toEqual([
      "challenge_reviews",
      "security_events",
      "support_agent_permissions",
      "support_agents",
      "support_credentials",
      "support_sessions",
    ]);
    expect(dayTenTables.rows).toHaveLength(6);
    expect(applicationTables.rows[0]?.count).toBe("179");
    expect(migrations.rows[0]?.count).toBe("67");
  });

  it("matches the exact Day 10 column types, nullability, and defaults", async () => {
    const columns = await testDatabase.client.query<{
      column_default: string | null;
      column_name: string;
      is_nullable: "NO" | "YES";
      table_name: string;
      udt_name: string;
    }>(
      `SELECT table_name, column_name, udt_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name, ordinal_position`,
      [
        [
          "challenge_reviews",
          "security_events",
          "support_agent_permissions",
          "support_agents",
          "support_credentials",
          "support_sessions",
        ],
      ],
    );

    expect(
      columns.rows.map(
        (column) =>
          `${column.table_name}.${column.column_name}:${column.udt_name}:${column.is_nullable}:${column.column_default ?? "-"}`,
      ),
    ).toEqual([
      "challenge_reviews.id:uuid:NO:-",
      "challenge_reviews.challenge_phase_attempt_id:uuid:NO:-",
      "challenge_reviews.admin_id:uuid:NO:-",
      "challenge_reviews.decision:text:NO:-",
      "challenge_reviews.reason:text:NO:-",
      "challenge_reviews.notes:text:YES:-",
      "challenge_reviews.eligibility_snapshot:jsonb:NO:-",
      "challenge_reviews.created_at:timestamptz:NO:-",
      "security_events.id:uuid:NO:-",
      "security_events.principal_type:text:NO:-",
      "security_events.principal_id:uuid:YES:-",
      "security_events.session_id:uuid:YES:-",
      "security_events.event_type:text:NO:-",
      "security_events.ip:inet:YES:-",
      "security_events.device_id:text:YES:-",
      "security_events.user_agent:text:YES:-",
      "security_events.success:bool:YES:-",
      "security_events.metadata:jsonb:NO:'{}'::jsonb",
      "security_events.created_at:timestamptz:NO:-",
      "support_agent_permissions.support_agent_id:uuid:NO:-",
      "support_agent_permissions.permission_key:text:NO:-",
      "support_agent_permissions.granted_at:timestamptz:NO:-",
      "support_agent_permissions.granted_by_admin_id:uuid:YES:-",
      "support_agents.id:uuid:NO:-",
      "support_agents.email_normalized:text:NO:-",
      "support_agents.email_original:text:NO:-",
      "support_agents.display_name:text:NO:-",
      "support_agents.team_id:uuid:YES:-",
      "support_agents.status:text:NO:-",
      "support_agents.token_version:int8:NO:1",
      "support_agents.created_at:timestamptz:NO:-",
      "support_agents.updated_at:timestamptz:NO:-",
      "support_agents.version:int8:NO:0",
      "support_credentials.support_agent_id:uuid:NO:-",
      "support_credentials.password_hash:text:NO:-",
      "support_credentials.password_changed_at:timestamptz:NO:-",
      "support_credentials.created_at:timestamptz:NO:-",
      "support_credentials.updated_at:timestamptz:NO:-",
      "support_sessions.id:uuid:NO:-",
      "support_sessions.support_agent_id:uuid:NO:-",
      "support_sessions.device_id:text:YES:-",
      "support_sessions.refresh_family_id:uuid:NO:-",
      "support_sessions.refresh_secret_hash:text:NO:-",
      "support_sessions.rotation_counter:int8:NO:0",
      "support_sessions.token_version:int8:NO:-",
      "support_sessions.created_ip:inet:YES:-",
      "support_sessions.last_ip:inet:YES:-",
      "support_sessions.user_agent:text:YES:-",
      "support_sessions.created_at:timestamptz:NO:-",
      "support_sessions.last_active_at:timestamptz:NO:-",
      "support_sessions.last_refresh_at:timestamptz:YES:-",
      "support_sessions.expires_at:timestamptz:NO:-",
      "support_sessions.idle_expires_at:timestamptz:YES:-",
      "support_sessions.revoked_at:timestamptz:YES:-",
      "support_sessions.revoke_reason:text:YES:-",
      "support_sessions.version:int8:NO:0",
      "support_sessions.previous_refresh_secret_hash:text:YES:-",
      "support_sessions.previous_refresh_rotated_at:timestamptz:YES:-",
    ]);
  });

  it("retains the six Day 10 NO ACTION foreign keys plus the later Support team foreign key", async () => {
    const foreignKeys = await testDatabase.client.query<{
      child_column: string;
      child_table: string;
      confdeltype: string;
      confupdtype: string;
      parent_table: string;
    }>(
      `SELECT child_table.relname AS child_table,
              child_column.attname AS child_column,
              parent_table.relname AS parent_table,
              constraint_row.confdeltype::text,
              constraint_row.confupdtype::text
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS child_table ON child_table.oid = constraint_row.conrelid
         JOIN pg_class AS parent_table ON parent_table.oid = constraint_row.confrelid
         JOIN pg_attribute AS child_column
           ON child_column.attrelid = child_table.oid
          AND child_column.attnum = constraint_row.conkey[1]
        WHERE constraint_row.contype = 'f'
          AND child_table.relname = ANY($1::text[])
        ORDER BY child_table.relname, child_column.attname`,
      [
        [
          "challenge_reviews",
          "security_events",
          "support_agent_permissions",
          "support_agents",
          "support_credentials",
          "support_sessions",
        ],
      ],
    );

    expect(foreignKeys.rows).toEqual([
      {
        child_table: "challenge_reviews",
        child_column: "admin_id",
        parent_table: "admin_identities",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        child_table: "challenge_reviews",
        child_column: "challenge_phase_attempt_id",
        parent_table: "challenge_phase_attempts",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        child_table: "support_agent_permissions",
        child_column: "granted_by_admin_id",
        parent_table: "admin_identities",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        child_table: "support_agent_permissions",
        child_column: "support_agent_id",
        parent_table: "support_agents",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        child_table: "support_agents",
        child_column: "team_id",
        parent_table: "support_teams",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        child_table: "support_credentials",
        child_column: "support_agent_id",
        parent_table: "support_agents",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        child_table: "support_sessions",
        child_column: "support_agent_id",
        parent_table: "support_agents",
        confdeltype: "a",
        confupdtype: "a",
      },
    ]);
  });

  it.each(["APPROVE", "HOLD", "REJECT"])(
    "accepts the canonical %s challenge review decision",
    async (decision) => {
      await insertChallengeReviewParents();
      await expect(insertReview(decision)).resolves.toBeUndefined();
    },
  );

  it("rejects invalid or structurally incomplete reviews without inventing nonblank reason checks", async () => {
    await insertChallengeReviewParents();
    await expect(insertReview("INVALID")).rejects.toMatchObject({ code: "23514" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_reviews (
           id, challenge_phase_attempt_id, admin_id, decision, eligibility_snapshot, created_at
         ) VALUES ($1, $2, $3, 'HOLD', '{}'::jsonb, $4)`,
        [testId(101), ATTEMPT_ID, ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_reviews (
           id, challenge_phase_attempt_id, admin_id, decision, reason, created_at
         ) VALUES ($1, $2, $3, 'HOLD', 'Missing eligibility snapshot', $4)`,
        [testId(103), ATTEMPT_ID, ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(insertReview("HOLD", { id: testId(102), reason: "" })).resolves.toBeUndefined();
  });

  it("round-trips nullable notes and JSONB and permits multiple reviews for one attempt", async () => {
    await insertChallengeReviewParents();
    await insertReview("HOLD", { id: testId(110), notes: null });
    await insertReview("APPROVE", { id: testId(111), notes: "Hold evidence resolved" });

    const reviews = await testDatabase.client.query<{
      decision: string;
      eligibility_snapshot: Record<string, unknown>;
      notes: string | null;
    }>(
      `SELECT decision, notes, eligibility_snapshot
         FROM challenge_reviews
        WHERE challenge_phase_attempt_id = $1
        ORDER BY id`,
      [ATTEMPT_ID],
    );
    expect(reviews.rows).toEqual([
      {
        decision: "HOLD",
        notes: null,
        eligibility_snapshot: { targetReached: true, warnings: [] },
      },
      {
        decision: "APPROVE",
        notes: "Hold evidence resolved",
        eligibility_snapshot: { targetReached: true, warnings: [] },
      },
    ]);
  });

  it("requires application-supplied review UUID and created_at and protects both parents", async () => {
    await insertChallengeReviewParents();
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_reviews (
           challenge_phase_attempt_id, admin_id, decision, reason, eligibility_snapshot, created_at
         ) VALUES ($1, $2, 'HOLD', 'Missing id', '{}'::jsonb, $3)`,
        [ATTEMPT_ID, ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO challenge_reviews (
           id, challenge_phase_attempt_id, admin_id, decision, reason, eligibility_snapshot
         ) VALUES ($1, $2, $3, 'HOLD', 'Missing time', '{}'::jsonb)`,
        [testId(120), ATTEMPT_ID, ADMIN_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await insertReview("HOLD", { id: testId(121) });
    await expect(
      testDatabase.client.query("DELETE FROM challenge_phase_attempts WHERE id = $1", [ATTEMPT_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM admin_identities WHERE id = $1", [ADMIN_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it.each(["ACTIVE", "SUSPENDED", "DEACTIVATED"])(
    "accepts the canonical %s support status",
    async (status) => {
      await expect(insertSupportAgent({ status })).resolves.toBeUndefined();
    },
  );

  it("enforces support status and normalized email uniqueness but not original email uniqueness", async () => {
    await insertSupportAgent({ emailOriginal: "Agent@Example.test" });
    await expect(
      insertSupportAgent({
        id: testId(130),
        emailNormalized: "agent@example.test",
        emailOriginal: "different@example.test",
      }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertSupportAgent({
        id: testId(131),
        emailNormalized: "agent.two@example.test",
        emailOriginal: "Agent@Example.test",
      }),
    ).resolves.toBeUndefined();
    await expect(
      insertSupportAgent({
        id: testId(132),
        emailNormalized: "invalid@example.test",
        status: "INVALID",
      }),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("keeps team_id nullable, adds the later NO ACTION team relation, and retains agent defaults", async () => {
    await testDatabase.client.query(
      `INSERT INTO support_teams (id,name,active,created_at,updated_at)
       VALUES ($1,'Day 27 Team',true,$2,$2)`,
      [testId(140), CREATED_AT],
    );
    await insertSupportAgent({ teamId: testId(140) });
    const agent = await testDatabase.client.query<{
      team_id: string | null;
      token_version: string;
      version: string;
    }>("SELECT team_id, token_version, version FROM support_agents WHERE id = $1", [
      SUPPORT_AGENT_ID,
    ]);
    expect(agent.rows[0]).toEqual({ team_id: testId(140), token_version: "1", version: "0" });
    await expect(
      insertSupportAgent({
        id: testId(141),
        emailNormalized: "missing-team@example.test",
        teamId: testId(142),
      }),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("requires application-supplied Support UUID and timestamps and has no role column", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agents (
           email_normalized, email_original, display_name, status, created_at, updated_at
         ) VALUES ('missing-id@example.test', 'missing-id@example.test', 'Agent', 'ACTIVE', $1, $1)`,
        [CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agents (
           id, email_normalized, email_original, display_name, status, updated_at
         ) VALUES ($1, 'missing-time@example.test', 'missing-time@example.test', 'Agent',
                   'ACTIVE', $2)`,
        [SUPPORT_AGENT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agents (
           id, email_normalized, email_original, display_name, role, status, created_at, updated_at
         ) VALUES ($1, 'role@example.test', 'role@example.test', 'Agent', 'SUPPORT_AGENT',
                   'ACTIVE', $2, $2)`,
        [SUPPORT_AGENT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "42703" });
  });

  it("enforces the Support credential one-to-one NO ACTION parent and required timestamps", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_credentials (
           support_agent_id, password_hash, password_changed_at, created_at, updated_at
         ) VALUES ($1, 'argon2id-day10', $2, $2, $2)`,
        [SUPPORT_AGENT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await insertSupportAgent();
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_credentials (support_agent_id, password_hash, created_at, updated_at)
         VALUES ($1, 'argon2id-day10', $2, $2)`,
        [SUPPORT_AGENT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await testDatabase.client.query(
      `INSERT INTO support_credentials (
         support_agent_id, password_hash, password_changed_at, created_at, updated_at
       ) VALUES ($1, 'argon2id-day10', $2, $2, $2)`,
      [SUPPORT_AGENT_ID, CREATED_AT],
    );
    await expect(
      testDatabase.client.query("DELETE FROM support_agents WHERE id = $1", [SUPPORT_AGENT_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_credentials (
           support_agent_id, password_hash, password_changed_at, created_at, updated_at
         ) VALUES ($1, 'second-hash', $2, $2, $2)`,
        [SUPPORT_AGENT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("accepts nullable and supplied Support idle expiry and applies session defaults", async () => {
    await insertSupportAgent();
    await insertSupportSession();
    await insertSupportSession({ id: testId(210), idleExpiresAt: "2026-08-30T10:20:00.000Z" });
    const sessions = await testDatabase.client.query<{
      idle_expires_at: Date | null;
      rotation_counter: string;
      version: string;
    }>("SELECT idle_expires_at, rotation_counter, version FROM support_sessions ORDER BY id", []);
    expect(sessions.rows).toEqual([
      { idle_expires_at: null, rotation_counter: "0", version: "0" },
      {
        idle_expires_at: new Date("2026-08-30T10:20:00.000Z"),
        rotation_counter: "0",
        version: "0",
      },
    ]);
  });

  it("rejects missing Support session parents and application-supplied timestamps", async () => {
    await expect(insertSupportSession()).rejects.toMatchObject({ code: "23503" });
    await insertSupportAgent();
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_sessions (
           id, support_agent_id, refresh_family_id, refresh_secret_hash, token_version,
           last_active_at, expires_at
         ) VALUES ($1, $2, $3, 'hash', 1, $4, $5)`,
        [testId(220), SUPPORT_AGENT_ID, testId(221), LAST_ACTIVE_AT, EXPIRES_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("enforces current Support permission assignment semantics without a closed key vocabulary", async () => {
    await insertAdmin();
    await insertSupportAgent();
    await testDatabase.client.query(
      `INSERT INTO support_agent_permissions (
         support_agent_id, permission_key, granted_at, granted_by_admin_id
       ) VALUES ($1, 'future.permission.key', $2, NULL)`,
      [SUPPORT_AGENT_ID, CREATED_AT],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agent_permissions (
           support_agent_id, permission_key, granted_at, granted_by_admin_id
         ) VALUES ($1, 'future.permission.key', $2, $3)`,
        [SUPPORT_AGENT_ID, CREATED_AT, ADMIN_ID],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await insertSupportAgent({
      id: testId(230),
      emailNormalized: "agent.other@example.test",
    });
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agent_permissions (
           support_agent_id, permission_key, granted_at, granted_by_admin_id
         ) VALUES ($1, 'future.permission.key', $2, $3)`,
        [testId(230), CREATED_AT, ADMIN_ID],
      ),
    ).resolves.toBeDefined();

    const checks = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
        WHERE table_row.relname = 'support_agent_permissions'
          AND constraint_row.contype = 'c'`,
      [],
    );
    expect(checks.rows[0]?.count).toBe("0");
  });

  it("rejects missing Support/Admin permission parents and protects both parents", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agent_permissions (support_agent_id, permission_key, granted_at)
         VALUES ($1, 'ticket.read', $2)`,
        [SUPPORT_AGENT_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await insertSupportAgent();
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_agent_permissions (
           support_agent_id, permission_key, granted_at, granted_by_admin_id
         ) VALUES ($1, 'ticket.read', $2, $3)`,
        [SUPPORT_AGENT_ID, CREATED_AT, ADMIN_ID],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await insertAdmin();
    await testDatabase.client.query(
      `INSERT INTO support_agent_permissions (
         support_agent_id, permission_key, granted_at, granted_by_admin_id
       ) VALUES ($1, 'ticket.read', $2, $3)`,
      [SUPPORT_AGENT_ID, CREATED_AT, ADMIN_ID],
    );
    await expect(
      testDatabase.client.query("DELETE FROM support_agents WHERE id = $1", [SUPPORT_AGENT_ID]),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM admin_identities WHERE id = $1", [ADMIN_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it.each(["TRADER", "ADMIN", "SUPPORT"])(
    "accepts the canonical %s security principal type",
    async (principalType) => {
      await expect(
        testDatabase.client.query(
          `INSERT INTO security_events (
             id, principal_type, event_type, metadata, created_at
           ) VALUES ($1, $2, 'LOGIN_SUCCESS', '{}'::jsonb, $3)`,
          [testId(300), principalType, CREATED_AT],
        ),
      ).resolves.toBeDefined();
    },
  );

  it("rejects invalid security principal types and requires application time and UUID", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO security_events (id, principal_type, event_type, created_at)
         VALUES ($1, 'INVALID', 'LOGIN_FAILURE', $2)`,
        [testId(310), CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO security_events (principal_type, event_type, created_at)
         VALUES ('SUPPORT', 'LOGIN_FAILURE', $1)`,
        [CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO security_events (id, principal_type, event_type)
         VALUES ($1, 'SUPPORT', 'LOGIN_FAILURE')`,
        [testId(311)],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("allows polymorphic or NULL IDs and round-trips default and supplied JSON metadata", async () => {
    const arbitraryPrincipal = testId(320);
    const arbitrarySession = testId(321);
    await testDatabase.client.query(
      `INSERT INTO security_events (
         id, principal_type, principal_id, session_id, event_type, created_at
       ) VALUES ($1, 'SUPPORT', $2, $3, 'LOGIN_FAILURE', $4)`,
      [testId(322), arbitraryPrincipal, arbitrarySession, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO security_events (
         id, principal_type, principal_id, session_id, event_type, metadata, created_at
       ) VALUES ($1, 'TRADER', NULL, NULL, 'LOGIN_RATE_LIMITED', $2::jsonb, $3)`,
      [testId(323), JSON.stringify({ attempts: 5, window: "login" }), CREATED_AT],
    );
    const events = await testDatabase.client.query<{
      metadata: Record<string, unknown>;
      principal_id: string | null;
      session_id: string | null;
    }>("SELECT principal_id, session_id, metadata FROM security_events ORDER BY id", []);
    expect(events.rows).toEqual([
      { principal_id: arbitraryPrincipal, session_id: arbitrarySession, metadata: {} },
      {
        principal_id: null,
        session_id: null,
        metadata: { attempts: 5, window: "login" },
      },
    ]);
  });

  it("creates exactly the 14 locked Day 10 physical indexes", async () => {
    const indexes = await testDatabase.client.query<{
      attribute_count: number;
      has_expressions: boolean;
      index_name: string;
      is_unique: boolean;
      key_count: number;
      keys: Array<{ column_name: string | null; direction: "ASC" | "DESC" | "UNORDERED" }>;
      method: string;
      predicate: string | null;
      table_name: string;
    }>(
      `SELECT table_row.relname AS table_name,
              index_row.relname AS index_name,
              index_metadata.indnkeyatts::integer AS key_count,
              index_metadata.indnatts::integer AS attribute_count,
              index_metadata.indisunique AS is_unique,
              access_method.amname AS method,
              pg_get_expr(index_metadata.indpred, index_metadata.indrelid) AS predicate,
              index_metadata.indexprs IS NOT NULL AS has_expressions,
              jsonb_agg(
                jsonb_build_object(
                  'column_name', attribute_row.attname,
                  'direction',
                    CASE
                      WHEN pg_index_column_has_property(
                        index_metadata.indexrelid,
                        key_column.ordinality::integer,
                        'desc'
                      ) THEN 'DESC'
                      WHEN pg_index_column_has_property(
                        index_metadata.indexrelid,
                        key_column.ordinality::integer,
                        'asc'
                      ) THEN 'ASC'
                      ELSE 'UNORDERED'
                    END
                )
                ORDER BY key_column.ordinality
              ) AS keys
         FROM pg_index AS index_metadata
         JOIN pg_class AS table_row ON table_row.oid = index_metadata.indrelid
         JOIN pg_namespace AS table_namespace ON table_namespace.oid = table_row.relnamespace
         JOIN pg_class AS index_row ON index_row.oid = index_metadata.indexrelid
         JOIN pg_am AS access_method ON access_method.oid = index_row.relam
        CROSS JOIN LATERAL unnest(index_metadata.indkey::smallint[])
          WITH ORDINALITY AS key_column(attribute_number, ordinality)
         LEFT JOIN pg_attribute AS attribute_row
           ON attribute_row.attrelid = table_row.oid
          AND attribute_row.attnum = key_column.attribute_number
        WHERE table_namespace.nspname = 'public'
          AND table_row.relname = ANY($1::text[])
        GROUP BY table_row.relname,
                 index_row.relname,
                 index_metadata.indnkeyatts,
                 index_metadata.indnatts,
                 index_metadata.indisunique,
                 access_method.amname,
                 index_metadata.indpred,
                 index_metadata.indrelid,
                 index_metadata.indexprs
        ORDER BY index_row.relname`,
      [
        [
          "challenge_reviews",
          "security_events",
          "support_agent_permissions",
          "support_agents",
          "support_credentials",
          "support_sessions",
        ],
      ],
    );

    expect(indexes.rows).toHaveLength(14);
    expect(indexes.rows).toEqual([
      {
        table_name: "challenge_reviews",
        index_name: "challenge_reviews_attempt_created_idx",
        key_count: 2,
        attribute_count: 2,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "challenge_phase_attempt_id", direction: "ASC" },
          { column_name: "created_at", direction: "DESC" },
        ],
      },
      {
        table_name: "challenge_reviews",
        index_name: "challenge_reviews_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
      {
        table_name: "security_events",
        index_name: "security_events_device_created_idx",
        key_count: 2,
        attribute_count: 2,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "device_id", direction: "ASC" },
          { column_name: "created_at", direction: "DESC" },
        ],
      },
      {
        table_name: "security_events",
        index_name: "security_events_ip_created_idx",
        key_count: 2,
        attribute_count: 2,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "ip", direction: "ASC" },
          { column_name: "created_at", direction: "DESC" },
        ],
      },
      {
        table_name: "security_events",
        index_name: "security_events_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
      {
        table_name: "security_events",
        index_name: "security_events_principal_created_idx",
        key_count: 3,
        attribute_count: 3,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "principal_type", direction: "ASC" },
          { column_name: "principal_id", direction: "ASC" },
          { column_name: "created_at", direction: "DESC" },
        ],
      },
      {
        table_name: "support_agent_permissions",
        index_name: "support_agent_permissions_support_agent_id_permission_key_pk",
        key_count: 2,
        attribute_count: 2,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "support_agent_id", direction: "ASC" },
          { column_name: "permission_key", direction: "ASC" },
        ],
      },
      {
        table_name: "support_agents",
        index_name: "support_agents_email_normalized_unique",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "email_normalized", direction: "ASC" }],
      },
      {
        table_name: "support_agents",
        index_name: "support_agents_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
      {
        table_name: "support_credentials",
        index_name: "support_credentials_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "support_agent_id", direction: "ASC" }],
      },
      {
        table_name: "support_sessions",
        index_name: "support_sessions_agent_last_active_idx",
        key_count: 2,
        attribute_count: 2,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "support_agent_id", direction: "ASC" },
          { column_name: "last_active_at", direction: "DESC" },
        ],
      },
      {
        table_name: "support_sessions",
        index_name: "support_sessions_agent_revoked_expires_idx",
        key_count: 3,
        attribute_count: 3,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "support_agent_id", direction: "ASC" },
          { column_name: "revoked_at", direction: "ASC" },
          { column_name: "expires_at", direction: "ASC" },
        ],
      },
      {
        table_name: "support_sessions",
        index_name: "support_sessions_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
      {
        table_name: "support_sessions",
        index_name: "support_sessions_refresh_family_idx",
        key_count: 1,
        attribute_count: 1,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "refresh_family_id", direction: "ASC" }],
      },
    ]);
  });
});
