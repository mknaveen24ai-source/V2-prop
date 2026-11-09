import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  adminCredentials,
  adminIdentities,
  adminSessions,
  adminTotpRecoveryCodes,
} from "./schema/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const ADMIN_ID = "018f47a4-7f2c-7b10-9f3b-900000000001";
const MISSING_ADMIN_ID = "018f47a4-7f2c-7b10-9f3b-900000000099";
const SESSION_ID = "018f47a4-7f2c-7b10-9f3b-900000000101";
const RECOVERY_CODE_ID = "018f47a4-7f2c-7b10-9f3b-900000000201";
const REFRESH_FAMILY_ID = "018f47a4-7f2c-7b10-9f3b-900000000301";
const CREATED_AT = "2026-08-30T08:00:00.000Z";
const LAST_ACTIVE_AT = "2026-08-30T08:05:00.000Z";
const EXPIRES_AT = "2026-08-30T16:00:00.000Z";
const IDLE_EXPIRES_AT = "2026-08-30T08:20:00.000Z";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("PostgreSQL admin identity persistence", () => {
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

  async function insertAdmin(options?: {
    readonly id?: string;
    readonly emailNormalized?: string;
    readonly emailOriginal?: string;
    readonly role?: string;
    readonly status?: string;
  }): Promise<void> {
    const id = options?.id ?? ADMIN_ID;
    const emailNormalized = options?.emailNormalized ?? "owner@example.test";

    await testDatabase.client.query(
      `INSERT INTO admin_identities (
         id, email_normalized, email_original, display_name, role, status, created_at, updated_at
       ) VALUES ($1, $2, $3, 'Platform Owner', $4, $5, $6, $6)`,
      [
        id,
        emailNormalized,
        options?.emailOriginal ?? emailNormalized,
        options?.role ?? "SUPER_ADMIN",
        options?.status ?? "ACTIVE",
        CREATED_AT,
      ],
    );
  }

  async function insertCredential(adminId: string = ADMIN_ID): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO admin_credentials (
         admin_id, password_hash, password_changed_at, created_at, updated_at
       ) VALUES ($1, 'argon2id-schema-test-hash', $2, $2, $2)`,
      [adminId, CREATED_AT],
    );
  }

  async function insertSession(adminId: string = ADMIN_ID, id: string = SESSION_ID): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO admin_sessions (
         id, admin_id, refresh_family_id, refresh_secret_hash, token_version,
         created_at, last_active_at, expires_at, idle_expires_at
       ) VALUES ($1, $2, $3, 'sha256-schema-test-hash', 1, $4, $5, $6, $7)`,
      [id, adminId, REFRESH_FAMILY_ID, CREATED_AT, LAST_ACTIVE_AT, EXPIRES_AT, IDLE_EXPIRES_AT],
    );
  }

  async function insertRecoveryCode(
    adminId: string = ADMIN_ID,
    id: string = RECOVERY_CODE_ID,
    codeHash: string = "recovery-code-hash-1",
  ): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO admin_totp_recovery_codes (id, admin_id, code_hash, created_at)
       VALUES ($1, $2, $3, $4)`,
      [id, adminId, codeHash, CREATED_AT],
    );
  }

  it("preserves exactly the four Day 9 tables through the current migration chain", async () => {
    const dayNineTables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name`,
      [["admin_identities", "admin_credentials", "admin_sessions", "admin_totp_recovery_codes"]],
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

    expect(dayNineTables.rows.map((row) => row.table_name)).toEqual([
      "admin_credentials",
      "admin_identities",
      "admin_sessions",
      "admin_totp_recovery_codes",
    ]);
    expect(applicationTables.rows[0]?.count).toBe("180");
    expect(migrations.rows[0]?.count).toBe("68");
  });

  it("matches the exact Day 9 column types, nullability, and defaults", async () => {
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
      [["admin_identities", "admin_credentials", "admin_sessions", "admin_totp_recovery_codes"]],
    );
    const signatures = columns.rows.map(
      (column) =>
        `${column.table_name}.${column.column_name}:${column.udt_name}:${column.is_nullable}:${column.column_default ?? "-"}`,
    );

    expect(signatures).toEqual([
      "admin_credentials.admin_id:uuid:NO:-",
      "admin_credentials.password_hash:text:NO:-",
      "admin_credentials.password_changed_at:timestamptz:NO:-",
      "admin_credentials.created_at:timestamptz:NO:-",
      "admin_credentials.updated_at:timestamptz:NO:-",
      "admin_identities.id:uuid:NO:-",
      "admin_identities.email_normalized:text:NO:-",
      "admin_identities.email_original:text:NO:-",
      "admin_identities.display_name:text:NO:-",
      "admin_identities.role:text:NO:-",
      "admin_identities.status:text:NO:-",
      "admin_identities.token_version:int8:NO:1",
      "admin_identities.two_factor_enabled:bool:NO:false",
      "admin_identities.totp_secret_encrypted:text:YES:-",
      "admin_identities.created_at:timestamptz:NO:-",
      "admin_identities.updated_at:timestamptz:NO:-",
      "admin_identities.version:int8:NO:0",
      "admin_sessions.id:uuid:NO:-",
      "admin_sessions.admin_id:uuid:NO:-",
      "admin_sessions.device_id:text:YES:-",
      "admin_sessions.refresh_family_id:uuid:NO:-",
      "admin_sessions.refresh_secret_hash:text:NO:-",
      "admin_sessions.rotation_counter:int8:NO:0",
      "admin_sessions.token_version:int8:NO:-",
      "admin_sessions.created_ip:inet:YES:-",
      "admin_sessions.last_ip:inet:YES:-",
      "admin_sessions.user_agent:text:YES:-",
      "admin_sessions.created_at:timestamptz:NO:-",
      "admin_sessions.last_active_at:timestamptz:NO:-",
      "admin_sessions.last_refresh_at:timestamptz:YES:-",
      "admin_sessions.expires_at:timestamptz:NO:-",
      "admin_sessions.idle_expires_at:timestamptz:NO:-",
      "admin_sessions.revoked_at:timestamptz:YES:-",
      "admin_sessions.revoke_reason:text:YES:-",
      "admin_sessions.version:int8:NO:0",
      "admin_sessions.previous_refresh_secret_hash:text:YES:-",
      "admin_sessions.previous_refresh_rotated_at:timestamptz:YES:-",
      "admin_totp_recovery_codes.id:uuid:NO:-",
      "admin_totp_recovery_codes.admin_id:uuid:NO:-",
      "admin_totp_recovery_codes.code_hash:text:NO:-",
      "admin_totp_recovery_codes.created_at:timestamptz:NO:-",
      "admin_totp_recovery_codes.used_at:timestamptz:YES:-",
      "admin_totp_recovery_codes.revoked_at:timestamptz:YES:-",
    ]);
  });

  it("requires every application-supplied primary UUID and gives none a database default", async () => {
    const primaryUuidColumns = await testDatabase.client.query<{
      column_default: string | null;
      column_name: string;
      table_name: string;
    }>(
      `SELECT columns.table_name, columns.column_name, columns.column_default
         FROM information_schema.columns AS columns
         JOIN information_schema.key_column_usage AS keys
           ON keys.table_schema = columns.table_schema
          AND keys.table_name = columns.table_name
          AND keys.column_name = columns.column_name
         JOIN information_schema.table_constraints AS constraints
           ON constraints.constraint_schema = keys.constraint_schema
          AND constraints.constraint_name = keys.constraint_name
        WHERE columns.table_schema = 'public'
          AND columns.table_name = ANY($1::text[])
          AND columns.udt_name = 'uuid'
          AND constraints.constraint_type = 'PRIMARY KEY'
        ORDER BY columns.table_name`,
      [["admin_identities", "admin_credentials", "admin_sessions", "admin_totp_recovery_codes"]],
    );

    expect(primaryUuidColumns.rows).toEqual([
      { table_name: "admin_credentials", column_name: "admin_id", column_default: null },
      { table_name: "admin_identities", column_name: "id", column_default: null },
      { table_name: "admin_sessions", column_name: "id", column_default: null },
      { table_name: "admin_totp_recovery_codes", column_name: "id", column_default: null },
    ]);

    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_identities (
           email_normalized, email_original, display_name, role, status, created_at, updated_at
         ) VALUES ('missing-id@example.test', 'missing-id@example.test', 'Owner',
                   'SUPER_ADMIN', 'ACTIVE', $1, $1)`,
        [CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });

    await insertAdmin();
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_credentials (
           password_hash, password_changed_at, created_at, updated_at
         ) VALUES ('hash', $1, $1, $1)`,
        [CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_sessions (
           admin_id, refresh_family_id, refresh_secret_hash, token_version,
           created_at, last_active_at, expires_at, idle_expires_at
         ) VALUES ($1, $2, 'hash', 1, $3, $3, $4, $5)`,
        [ADMIN_ID, REFRESH_FAMILY_ID, CREATED_AT, EXPIRES_AT, IDLE_EXPIRES_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_totp_recovery_codes (admin_id, code_hash, created_at)
         VALUES ($1, 'hash', $2)`,
        [ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("requires application-supplied timestamps, including admin idle expiry", async () => {
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_identities (
           id, email_normalized, email_original, display_name, role, status, updated_at
         ) VALUES ($1, 'missing-time@example.test', 'missing-time@example.test', 'Owner',
                   'SUPER_ADMIN', 'ACTIVE', $2)`,
        [ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });

    await insertAdmin();
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_credentials (admin_id, password_hash, created_at, updated_at)
         VALUES ($1, 'hash', $2, $2)`,
        [ADMIN_ID, CREATED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_sessions (
           id, admin_id, refresh_family_id, refresh_secret_hash, token_version,
           created_at, last_active_at, expires_at
         ) VALUES ($1, $2, $3, 'hash', 1, $4, $4, $5)`,
        [SESSION_ID, ADMIN_ID, REFRESH_FAMILY_ID, CREATED_AT, EXPIRES_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO admin_totp_recovery_codes (id, admin_id, code_hash)
         VALUES ($1, $2, 'hash')`,
        [RECOVERY_CODE_ID, ADMIN_ID],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it.each(["ADMIN", "SUPER_ADMIN"])("accepts the canonical %s admin role", async (role) => {
    await expect(insertAdmin({ role })).resolves.toBeUndefined();
  });

  it.each(["TRADER", "SUPPORT_AGENT", "KYC_ADMIN", "INVALID_ROLE"])(
    "rejects the non-canonical %s admin role",
    async (role) => {
      await expect(insertAdmin({ role })).rejects.toMatchObject({ code: "23514" });
    },
  );

  it.each(["INVITED", "ACTIVE", "SUSPENDED", "DEACTIVATED"])(
    "accepts the canonical %s admin status",
    async (status) => {
      await expect(insertAdmin({ status })).resolves.toBeUndefined();
    },
  );

  it("rejects an invalid admin status", async () => {
    await expect(insertAdmin({ status: "UNKNOWN" })).rejects.toMatchObject({ code: "23514" });
  });

  it("enforces normalized email uniqueness without making original email unique", async () => {
    await insertAdmin({ emailOriginal: "Owner@Example.test" });

    await expect(
      insertAdmin({
        id: testId(2),
        emailNormalized: "owner@example.test",
        emailOriginal: "different@example.test",
      }),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertAdmin({
        id: testId(3),
        emailNormalized: "owner.two@example.test",
        emailOriginal: "Owner@Example.test",
      }),
    ).resolves.toBeUndefined();
  });

  it("uses exactly three Day 9 NO ACTION foreign keys and rejects missing parents", async () => {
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
          AND table_row.relname = ANY($1::text[])
        ORDER BY constraint_row.conname`,
      [["admin_credentials", "admin_sessions", "admin_totp_recovery_codes"]],
    );

    expect(foreignKeys.rows).toEqual([
      {
        conname: "admin_credentials_admin_id_admin_identities_id_fk",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        conname: "admin_sessions_admin_id_admin_identities_id_fk",
        confdeltype: "a",
        confupdtype: "a",
      },
      {
        conname: "admin_totp_recovery_codes_admin_id_admin_identities_id_fk",
        confdeltype: "a",
        confupdtype: "a",
      },
    ]);
    await expect(insertCredential(MISSING_ADMIN_ID)).rejects.toMatchObject({ code: "23503" });
    await expect(insertSession(MISSING_ADMIN_ID)).rejects.toMatchObject({ code: "23503" });
    await expect(insertRecoveryCode(MISSING_ADMIN_ID)).rejects.toMatchObject({ code: "23503" });
  });

  it("enforces unique recovery-code hashes", async () => {
    await insertAdmin();
    await insertRecoveryCode();

    await expect(
      insertRecoveryCode(ADMIN_ID, testId(4), "recovery-code-hash-1"),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("applies only the locked identity and session defaults", async () => {
    await insertAdmin();
    await insertSession();

    const identity = await testDatabase.client.query<{
      token_version: string;
      two_factor_enabled: boolean;
      version: string;
    }>("SELECT token_version, two_factor_enabled, version FROM admin_identities WHERE id = $1", [
      ADMIN_ID,
    ]);
    const session = await testDatabase.client.query<{
      rotation_counter: string;
      version: string;
    }>("SELECT rotation_counter, version FROM admin_sessions WHERE id = $1", [SESSION_ID]);

    expect(identity.rows[0]).toEqual({
      token_version: "1",
      two_factor_enabled: false,
      version: "0",
    });
    expect(session.rows[0]).toEqual({ rotation_counter: "0", version: "0" });
  });

  it("creates exactly the ten locked Day 9 physical indexes", async () => {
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
      [["admin_identities", "admin_credentials", "admin_sessions", "admin_totp_recovery_codes"]],
    );

    expect(indexes.rows.map((row) => row.index_name)).toEqual([
      "admin_credentials_pkey",
      "admin_identities_email_normalized_unique",
      "admin_identities_pkey",
      "admin_sessions_admin_last_active_idx",
      "admin_sessions_admin_revoked_expires_idx",
      "admin_sessions_pkey",
      "admin_sessions_refresh_family_idx",
      "admin_totp_recovery_codes_admin_used_revoked_idx",
      "admin_totp_recovery_codes_code_hash_unique",
      "admin_totp_recovery_codes_pkey",
    ]);
    expect(indexes.rows).toHaveLength(10);
    expect(indexes.rows).toEqual([
      {
        table_name: "admin_credentials",
        index_name: "admin_credentials_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "admin_id", direction: "ASC" }],
      },
      {
        table_name: "admin_identities",
        index_name: "admin_identities_email_normalized_unique",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "email_normalized", direction: "ASC" }],
      },
      {
        table_name: "admin_identities",
        index_name: "admin_identities_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
      {
        table_name: "admin_sessions",
        index_name: "admin_sessions_admin_last_active_idx",
        key_count: 2,
        attribute_count: 2,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "admin_id", direction: "ASC" },
          { column_name: "last_active_at", direction: "DESC" },
        ],
      },
      {
        table_name: "admin_sessions",
        index_name: "admin_sessions_admin_revoked_expires_idx",
        key_count: 3,
        attribute_count: 3,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "admin_id", direction: "ASC" },
          { column_name: "revoked_at", direction: "ASC" },
          { column_name: "expires_at", direction: "ASC" },
        ],
      },
      {
        table_name: "admin_sessions",
        index_name: "admin_sessions_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
      {
        table_name: "admin_sessions",
        index_name: "admin_sessions_refresh_family_idx",
        key_count: 1,
        attribute_count: 1,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "refresh_family_id", direction: "ASC" }],
      },
      {
        table_name: "admin_totp_recovery_codes",
        index_name: "admin_totp_recovery_codes_admin_used_revoked_idx",
        key_count: 3,
        attribute_count: 3,
        is_unique: false,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [
          { column_name: "admin_id", direction: "ASC" },
          { column_name: "used_at", direction: "ASC" },
          { column_name: "revoked_at", direction: "ASC" },
        ],
      },
      {
        table_name: "admin_totp_recovery_codes",
        index_name: "admin_totp_recovery_codes_code_hash_unique",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "code_hash", direction: "ASC" }],
      },
      {
        table_name: "admin_totp_recovery_codes",
        index_name: "admin_totp_recovery_codes_pkey",
        key_count: 1,
        attribute_count: 1,
        is_unique: true,
        method: "btree",
        predicate: null,
        has_expressions: false,
        keys: [{ column_name: "id", direction: "ASC" }],
      },
    ]);
  });

  it("prevents deleting an admin identity with credential, session, or recovery-code history", async () => {
    await insertAdmin();
    await insertCredential();
    await insertSession();
    await insertRecoveryCode();

    await expect(
      testDatabase.client.query("DELETE FROM admin_identities WHERE id = $1", [ADMIN_ID]),
    ).rejects.toMatchObject({ code: "23503" });

    for (const tableName of [
      "admin_identities",
      "admin_credentials",
      "admin_sessions",
      "admin_totp_recovery_codes",
    ]) {
      const result = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*) AS count FROM ${tableName}`,
        [],
      );
      expect(result.rows[0]?.count).toBe("1");
    }
  });

  it("round-trips Admin identity, credential, session, and recovery metadata through Drizzle", async () => {
    const createdAt = new Date(CREATED_AT);
    const lastActiveAt = new Date(LAST_ACTIVE_AT);
    const expiresAt = new Date(EXPIRES_AT);
    const idleExpiresAt = new Date(IDLE_EXPIRES_AT);

    await testDatabase.client.db.insert(adminIdentities).values({
      id: ADMIN_ID,
      emailNormalized: "owner@example.test",
      emailOriginal: "Owner@Example.test",
      displayName: "Platform Owner",
      role: "SUPER_ADMIN",
      status: "ACTIVE",
      totpSecretEncrypted: "encrypted-totp-secret",
      createdAt,
      updatedAt: createdAt,
    });
    await testDatabase.client.db.insert(adminCredentials).values({
      adminId: ADMIN_ID,
      passwordHash: "argon2id-schema-test-hash",
      passwordChangedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    });
    await testDatabase.client.db.insert(adminSessions).values({
      id: SESSION_ID,
      adminId: ADMIN_ID,
      deviceId: "admin-browser-1",
      refreshFamilyId: REFRESH_FAMILY_ID,
      refreshSecretHash: "sha256-schema-test-hash",
      previousRefreshSecretHash: null,
      previousRefreshRotatedAt: null,
      tokenVersion: 1n,
      createdIp: "203.0.113.10",
      lastIp: "2001:db8::10",
      userAgent: "Admin Browser",
      createdAt,
      lastActiveAt,
      expiresAt,
      idleExpiresAt,
    });
    await testDatabase.client.db.insert(adminTotpRecoveryCodes).values({
      id: RECOVERY_CODE_ID,
      adminId: ADMIN_ID,
      codeHash: "recovery-code-hash-1",
      createdAt,
    });

    const [identity] = await testDatabase.client.db
      .select()
      .from(adminIdentities)
      .where(eq(adminIdentities.id, ADMIN_ID));
    const [credential] = await testDatabase.client.db
      .select()
      .from(adminCredentials)
      .where(eq(adminCredentials.adminId, ADMIN_ID));
    const [session] = await testDatabase.client.db
      .select()
      .from(adminSessions)
      .where(eq(adminSessions.id, SESSION_ID));
    const [recoveryCode] = await testDatabase.client.db
      .select()
      .from(adminTotpRecoveryCodes)
      .where(eq(adminTotpRecoveryCodes.id, RECOVERY_CODE_ID));

    expect(identity).toEqual({
      id: ADMIN_ID,
      emailNormalized: "owner@example.test",
      emailOriginal: "Owner@Example.test",
      displayName: "Platform Owner",
      role: "SUPER_ADMIN",
      status: "ACTIVE",
      tokenVersion: 1n,
      twoFactorEnabled: false,
      totpSecretEncrypted: "encrypted-totp-secret",
      createdAt,
      updatedAt: createdAt,
      version: 0n,
    });
    expect(credential).toEqual({
      adminId: ADMIN_ID,
      passwordHash: "argon2id-schema-test-hash",
      passwordChangedAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    });
    expect(session).toEqual({
      id: SESSION_ID,
      adminId: ADMIN_ID,
      deviceId: "admin-browser-1",
      refreshFamilyId: REFRESH_FAMILY_ID,
      refreshSecretHash: "sha256-schema-test-hash",
      previousRefreshSecretHash: null,
      previousRefreshRotatedAt: null,
      rotationCounter: 0n,
      tokenVersion: 1n,
      createdIp: "203.0.113.10",
      lastIp: "2001:db8::10",
      userAgent: "Admin Browser",
      createdAt,
      lastActiveAt,
      lastRefreshAt: null,
      expiresAt,
      idleExpiresAt,
      revokedAt: null,
      revokeReason: null,
      version: 0n,
    });
    expect(recoveryCode).toEqual({
      id: RECOVERY_CODE_ID,
      adminId: ADMIN_ID,
      codeHash: "recovery-code-hash-1",
      createdAt,
      usedAt: null,
      revokedAt: null,
    });
  });
});
