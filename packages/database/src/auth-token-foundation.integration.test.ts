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

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-08-31T12:00:00.000Z");

async function createPre0014MigrationsFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "propfirm-pre-0014-"));
  const metaFolder = join(folder, "meta");
  await mkdir(metaFolder);
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as {
    readonly dialect: string;
    readonly entries: readonly { readonly tag: string }[];
    readonly version: string;
  };
  const entries = journal.entries.slice(0, 14);
  await writeFile(
    join(metaFolder, "_journal.json"),
    `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
  );
  await Promise.all(
    entries.map((entry) =>
      copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
    ),
  );
  return folder;
}

describe("auth-token foundation migration", () => {
  let testDatabase: IsolatedTestDatabase;
  let pre0014Folder: string;
  let userId: string;
  let beforeMigrationCount: string | undefined;
  let beforeTableCount: string | undefined;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    pre0014Folder = await createPre0014MigrationsFolder();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder: pre0014Folder,
    });

    const beforeMigrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const beforeTables = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
      [],
    );
    beforeMigrationCount = beforeMigrations.rows[0]?.count;
    beforeTableCount = beforeTables.rows[0]?.count;

    userId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,email_verified_at,
          token_version,created_at,updated_at,version)
       VALUES ($1,22001,'populated@example.test','Populated@example.test','ACTIVE',$2,1,$2,$2,0)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trader_credentials
         (user_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,'argon2id:fixture',$2,$2,$2)`,
      [userId, NOW],
    );

    await applyMigrations({ database: testDatabase.client.db, migrationsFolder });
  }, 30_000);

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
    if (pre0014Folder !== undefined) await rm(pre0014Folder, { recursive: true, force: true });
  });

  it("upgrades populated 0013 to exactly 31 migrations and 114 tables without data loss", async () => {
    expect(beforeMigrationCount).toBe("14");
    expect(beforeTableCount).toBe("71");

    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const tables = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
      [],
    );
    const preserved = await testDatabase.client.query<{ password_hash: string }>(
      "SELECT password_hash FROM trader_credentials WHERE user_id=$1",
      [userId],
    );

    expect(migrations.rows[0]?.count).toBe("31");
    expect(tables.rows[0]?.count).toBe("114");
    expect(preserved.rows[0]?.password_hash).toBe("argon2id:fixture");
  });

  it("uses the required columns, nullability, unique hashes, and NO ACTION user FKs", async () => {
    const columns = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>(
      `SELECT table_name,column_name,is_nullable,data_type
         FROM information_schema.columns
        WHERE table_schema='public'
          AND table_name IN ('email_verification_tokens','password_reset_tokens')
        ORDER BY table_name,ordinal_position`,
      [],
    );
    expect(columns.rows).toEqual([
      {
        table_name: "email_verification_tokens",
        column_name: "id",
        is_nullable: "NO",
        data_type: "uuid",
      },
      {
        table_name: "email_verification_tokens",
        column_name: "user_id",
        is_nullable: "NO",
        data_type: "uuid",
      },
      {
        table_name: "email_verification_tokens",
        column_name: "token_hash",
        is_nullable: "NO",
        data_type: "text",
      },
      {
        table_name: "email_verification_tokens",
        column_name: "created_at",
        is_nullable: "NO",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "email_verification_tokens",
        column_name: "expires_at",
        is_nullable: "NO",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "email_verification_tokens",
        column_name: "consumed_at",
        is_nullable: "YES",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "email_verification_tokens",
        column_name: "superseded_at",
        is_nullable: "YES",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "password_reset_tokens",
        column_name: "id",
        is_nullable: "NO",
        data_type: "uuid",
      },
      {
        table_name: "password_reset_tokens",
        column_name: "user_id",
        is_nullable: "NO",
        data_type: "uuid",
      },
      {
        table_name: "password_reset_tokens",
        column_name: "token_hash",
        is_nullable: "NO",
        data_type: "text",
      },
      {
        table_name: "password_reset_tokens",
        column_name: "created_at",
        is_nullable: "NO",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "password_reset_tokens",
        column_name: "expires_at",
        is_nullable: "NO",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "password_reset_tokens",
        column_name: "consumed_at",
        is_nullable: "YES",
        data_type: "timestamp with time zone",
      },
    ]);

    const foreignKeys = await testDatabase.client.query<{
      table_name: string;
      delete_rule: string;
      update_rule: string;
    }>(
      `SELECT tc.table_name,rc.delete_rule,rc.update_rule
         FROM information_schema.table_constraints tc
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema=tc.constraint_schema AND rc.constraint_name=tc.constraint_name
        WHERE tc.constraint_schema='public' AND tc.constraint_type='FOREIGN KEY'
          AND tc.table_name IN ('email_verification_tokens','password_reset_tokens')
        ORDER BY tc.table_name`,
      [],
    );
    expect(foreignKeys.rows).toEqual([
      {
        table_name: "email_verification_tokens",
        delete_rule: "NO ACTION",
        update_rule: "NO ACTION",
      },
      { table_name: "password_reset_tokens", delete_rule: "NO ACTION", update_rule: "NO ACTION" },
    ]);
  });

  it("adds nullable bounded previous-refresh ordering evidence to all three human surfaces", async () => {
    const columns = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      is_nullable: string;
      data_type: string;
    }>(
      `SELECT table_name,column_name,is_nullable,data_type
         FROM information_schema.columns
        WHERE table_schema='public'
          AND table_name IN ('trader_sessions','admin_sessions','support_sessions')
          AND column_name IN ('previous_refresh_secret_hash','previous_refresh_rotated_at')
        ORDER BY table_name,column_name`,
      [],
    );
    expect(columns.rows).toEqual([
      {
        table_name: "admin_sessions",
        column_name: "previous_refresh_rotated_at",
        is_nullable: "YES",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "admin_sessions",
        column_name: "previous_refresh_secret_hash",
        is_nullable: "YES",
        data_type: "text",
      },
      {
        table_name: "support_sessions",
        column_name: "previous_refresh_rotated_at",
        is_nullable: "YES",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "support_sessions",
        column_name: "previous_refresh_secret_hash",
        is_nullable: "YES",
        data_type: "text",
      },
      {
        table_name: "trader_sessions",
        column_name: "previous_refresh_rotated_at",
        is_nullable: "YES",
        data_type: "timestamp with time zone",
      },
      {
        table_name: "trader_sessions",
        column_name: "previous_refresh_secret_hash",
        is_nullable: "YES",
        data_type: "text",
      },
    ]);
  });

  it.each(["email_verification_tokens", "password_reset_tokens"] as const)(
    "enforces hash uniqueness, required fields, and user ownership for %s",
    async (table) => {
      const firstId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO ${table} (id,user_id,token_hash,created_at,expires_at)
         VALUES ($1,$2,'same-hash',$3,$4)`,
        [firstId, userId, NOW, new Date(NOW.getTime() + 60_000)],
      );
      await expect(
        testDatabase.client.query(
          `INSERT INTO ${table} (id,user_id,token_hash,created_at,expires_at)
           VALUES ($1,$2,'same-hash',$3,$4)`,
          [randomUUID(), userId, NOW, new Date(NOW.getTime() + 60_000)],
        ),
      ).rejects.toMatchObject({ code: "23505" });
      await expect(
        testDatabase.client.query(
          `INSERT INTO ${table} (id,user_id,token_hash,created_at,expires_at)
           VALUES ($1,$2,NULL,$3,$4)`,
          [randomUUID(), userId, NOW, new Date(NOW.getTime() + 60_000)],
        ),
      ).rejects.toMatchObject({ code: "23502" });
      await expect(
        testDatabase.client.query(
          `INSERT INTO ${table} (id,user_id,token_hash,created_at,expires_at)
           VALUES ($1,$2,'foreign-hash',$3,$4)`,
          [randomUUID(), randomUUID(), NOW, new Date(NOW.getTime() + 60_000)],
        ),
      ).rejects.toMatchObject({ code: "23503" });
      await expect(
        testDatabase.client.query("DELETE FROM users WHERE id=$1", [userId]),
      ).rejects.toMatchObject({ code: "23503" });
    },
  );

  it.each(["email_verification_tokens", "password_reset_tokens"] as const)(
    "allows exactly one concurrent single-use consumption for %s",
    async (table) => {
      const tokenId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO ${table} (id,user_id,token_hash,created_at,expires_at)
         VALUES ($1,$2,$3,$4,$5)`,
        [tokenId, userId, `${table}-atomic`, NOW, new Date(NOW.getTime() + 60_000)],
      );
      const attempts = await Promise.all(
        Array.from({ length: 8 }, () =>
          testDatabase.client.query(
            `UPDATE ${table} SET consumed_at=CURRENT_TIMESTAMP
              WHERE id=$1 AND consumed_at IS NULL`,
            [tokenId],
          ),
        ),
      );
      expect(attempts.reduce((total, result) => total + (result.rowCount ?? 0), 0)).toBe(1);
    },
  );
});
