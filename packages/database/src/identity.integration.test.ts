import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const USER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa1001";
const SECOND_USER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa1002";
const MISSING_USER_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa1099";
const SESSION_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa2001";
const SECOND_SESSION_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa2002";
const MISSING_USER_SESSION_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa2003";
const REFRESH_FAMILY_ID = "018f47a4-7f2c-7b10-9f3b-62bba1aa3001";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

describe("PostgreSQL identity persistence", () => {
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

  async function insertUser(
    id: string = USER_ID,
    displayNumber: string = "1",
    emailNormalized: string = "trader.one@example.test",
  ): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, 'ACTIVE', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [id, displayNumber, emailNormalized, emailNormalized],
    );
  }

  async function insertProfile(userId: string = USER_ID): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trader_profiles (
         user_id,
         first_name,
         last_name,
         country_code,
         terms_accepted_at,
         privacy_accepted_at,
         risk_disclosure_accepted_at,
         created_at,
         updated_at
       ) VALUES (
         $1, 'Test', 'Trader', 'IN', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
         CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
       )`,
      [userId],
    );
  }

  async function insertCredential(userId: string = USER_ID): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trader_credentials (
         user_id, password_hash, password_changed_at, created_at, updated_at
       ) VALUES ($1, 'fake-hash-for-schema-testing', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [userId],
    );
  }

  async function insertSession(userId: string = USER_ID, id: string = SESSION_ID): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO trader_sessions (
         id,
         user_id,
         refresh_family_id,
         refresh_secret_hash,
         token_version,
         created_at,
         last_active_at,
         expires_at
       ) VALUES (
         $1, $2, $3, 'fake-refresh-hash-for-schema-testing', 1,
         CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '7 days'
       )`,
      [id, userId, REFRESH_FAMILY_ID],
    );
  }

  it("creates exactly the four canonical Day 4 tables with the expected foreign-key actions", async () => {
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('users', 'trader_profiles', 'trader_credentials', 'trader_sessions')
        ORDER BY table_name`,
      [],
    );
    const foreignKeys = await testDatabase.client.query<{
      conname: string;
      confdeltype: string;
      confupdtype: string;
    }>(
      `SELECT constraint_row.conname,
              constraint_row.confdeltype::text,
              constraint_row.confupdtype::text
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS table_row ON table_row.oid = constraint_row.conrelid
        WHERE constraint_row.contype = 'f'
          AND table_row.relname IN ('trader_profiles', 'trader_credentials', 'trader_sessions')
        ORDER BY constraint_row.conname`,
      [],
    );

    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "trader_credentials",
      "trader_profiles",
      "trader_sessions",
      "users",
    ]);
    expect(foreignKeys.rows).toEqual([
      {
        conname: "trader_credentials_user_id_users_id_fk",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        conname: "trader_profiles_user_id_users_id_fk",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        conname: "trader_sessions_user_id_users_id_fk",
        confdeltype: "a",
        confupdtype: "a",
      },
    ]);
  });

  it("persists a user and applies the documented token and row version defaults", async () => {
    await insertUser();

    const saved = await testDatabase.client.query<{
      token_version: string;
      version: string;
    }>("SELECT token_version, version FROM users WHERE id = $1", [USER_ID]);

    expect(saved.rows[0]).toEqual({ token_version: "1", version: "0" });
  });

  it("rejects duplicate normalized email and display number values", async () => {
    await insertUser();

    await expect(insertUser(SECOND_USER_ID, "2", "trader.one@example.test")).rejects.toMatchObject({
      code: "23505",
    });
    await expect(insertUser(SECOND_USER_ID, "1", "trader.two@example.test")).rejects.toMatchObject({
      code: "23505",
    });
  });

  it("rejects an invalid user status and missing required user timestamp", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO users (
           id, display_number, email_normalized, email_original, status, created_at, updated_at
         ) VALUES ($1, 1, 'invalid-status@example.test', 'invalid-status@example.test',
                   'UNKNOWN', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [USER_ID],
      ),
    ).rejects.toMatchObject({ code: "23514" });

    await expect(
      testDatabase.client.query(
        `INSERT INTO users (
           id, display_number, email_normalized, email_original, status, updated_at
         ) VALUES ($1, 2, 'missing-time@example.test', 'missing-time@example.test',
                   'ACTIVE', CURRENT_TIMESTAMP)`,
        [SECOND_USER_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("enforces trader profile ownership, one-to-one cardinality, required fields, and defaults", async () => {
    await insertUser();
    await insertProfile();

    const saved = await testDatabase.client.query<{ marketing_consent: boolean }>(
      "SELECT marketing_consent FROM trader_profiles WHERE user_id = $1",
      [USER_ID],
    );
    expect(saved.rows[0]?.marketing_consent).toBe(false);
    await expect(insertProfile()).rejects.toMatchObject({ code: "23505" });
    await expect(insertProfile(MISSING_USER_ID)).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO trader_profiles (
           user_id,
           last_name,
           country_code,
           terms_accepted_at,
           privacy_accepted_at,
           risk_disclosure_accepted_at,
           created_at,
           updated_at
         ) VALUES (
           $1, 'Trader', 'IN', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP,
           CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
         )`,
        [SECOND_USER_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query("DELETE FROM users WHERE id = $1", [USER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("enforces trader credential ownership, one-to-one cardinality, and required hash storage", async () => {
    await insertUser();
    await insertCredential();

    await expect(insertCredential()).rejects.toMatchObject({ code: "23505" });
    await expect(insertCredential(MISSING_USER_ID)).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO trader_credentials (
           user_id, password_changed_at, created_at, updated_at
         ) VALUES ($1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [SECOND_USER_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query("DELETE FROM users WHERE id = $1", [USER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("persists session expiry and applies rotation and row version defaults", async () => {
    await insertUser();
    await insertSession();

    const saved = await testDatabase.client.query<{
      expires_after_creation: boolean;
      rotation_counter: string;
      version: string;
    }>(
      `SELECT expires_at > created_at AS expires_after_creation, rotation_counter, version
         FROM trader_sessions
        WHERE id = $1`,
      [SESSION_ID],
    );

    expect(saved.rows[0]).toEqual({
      expires_after_creation: true,
      rotation_counter: "0",
      version: "0",
    });
  });

  it("enforces session ownership and required expiry without making refresh families unique", async () => {
    await insertUser();
    await insertUser(SECOND_USER_ID, "2", "trader.two@example.test");
    await insertSession();
    await insertSession(SECOND_USER_ID, SECOND_SESSION_ID);

    await expect(insertSession(MISSING_USER_ID, MISSING_USER_SESSION_ID)).rejects.toMatchObject({
      code: "23503",
    });
    await expect(
      testDatabase.client.query(
        `INSERT INTO trader_sessions (
           id,
           user_id,
           refresh_family_id,
           refresh_secret_hash,
           token_version,
           created_at,
           last_active_at
         ) VALUES ($1, $2, $3, 'fake-missing-expiry-hash', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        ["018f47a4-7f2c-7b10-9f3b-62bba1aa2004", USER_ID, REFRESH_FAMILY_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query("DELETE FROM users WHERE id = $1", [USER_ID]),
    ).rejects.toMatchObject({ code: "23503" });
  });

  it("creates all canonical trader session indexes including descending last activity", async () => {
    const indexes = await testDatabase.client.query<{ indexdef: string; indexname: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname LIKE 'trader_sessions_%_idx'
        ORDER BY indexname`,
      [],
    );

    expect(indexes.rows.map((row) => row.indexname)).toEqual([
      "trader_sessions_created_ip_idx",
      "trader_sessions_device_idx",
      "trader_sessions_last_active_idx",
      "trader_sessions_last_ip_idx",
      "trader_sessions_refresh_family_idx",
      "trader_sessions_user_revoked_expires_idx",
    ]);
    expect(
      indexes.rows.find((row) => row.indexname === "trader_sessions_last_active_idx")?.indexdef,
    ).toContain("last_active_at DESC NULLS LAST");
  });
});
