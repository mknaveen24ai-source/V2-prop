import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MIGRATION_LOCK } from "./migrations/historical-retention.js";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import type { PoolClient } from "pg";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));

// DB-03: the deploy `migrate` job applies migrations only while it holds the migration advisory
// lock. A concurrent runner waits a bounded time, then refuses before touching the schema.
describe("migration runner advisory lock", () => {
  let emptyFolder: string;
  let database: IsolatedTestDatabase;
  let holder: PoolClient | undefined;

  beforeAll(async () => {
    emptyFolder = await mkdtemp(join(tmpdir(), "prop-venturas-migration-lock-"));
    await mkdir(join(emptyFolder, "meta"));
    await writeFile(
      join(emptyFolder, "meta/_journal.json"),
      JSON.stringify({ version: "7", dialect: "postgresql", entries: [] }),
    );
  });

  beforeEach(async () => {
    // A brand-new database with no schema: what a first deploy migrates.
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: emptyFolder,
    });
  }, 30_000);

  afterEach(async () => {
    holder?.release();
    holder = undefined;
    await database.close();
    await database.destroy();
  });

  afterAll(async () => {
    await rm(emptyFolder, { recursive: true, force: true });
  });

  async function holdLock(): Promise<void> {
    holder = await database.client.pool.connect();
    await holder.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
  }

  async function schemaState() {
    const result = await database.client.query<{ users: string | null; applied: string }>(
      `SELECT to_regclass('public.users')::text AS users,
              (SELECT count(*) FROM drizzle.__drizzle_migrations)::text AS applied`,
      [],
    );
    return result.rows[0];
  }

  it("refuses to run while another runner holds the lock, leaving the schema untouched", async () => {
    await holdLock();
    const started = Date.now();

    await expect(
      applyMigrations({
        database: database.client.db,
        migrationsFolder: folder,
        lockTimeoutMilliseconds: 1_500,
      }),
    ).rejects.toThrow("MIGRATION_LOCK_UNAVAILABLE");

    expect(Date.now() - started).toBeGreaterThanOrEqual(1_400);
    expect(await schemaState()).toEqual({ users: null, applied: "0" });
  });

  it("runs once the other runner releases the lock within the wait", async () => {
    await holdLock();
    const run = applyMigrations({
      database: database.client.db,
      migrationsFolder: folder,
      lockTimeoutMilliseconds: 20_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(await schemaState()).toEqual({ users: null, applied: "0" });

    await holder!.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]);
    await run;

    const state = await schemaState();
    expect(state?.users).toBe("users");
    expect(Number(state?.applied)).toBeGreaterThan(50);
  }, 60_000);

  it("serializes two concurrent deploy jobs: one applies, the other finds nothing to do", async () => {
    await Promise.all([
      applyMigrations({ database: database.client.db, migrationsFolder: folder }),
      applyMigrations({ database: database.client.db, migrationsFolder: folder }),
    ]);

    const state = await schemaState();
    expect(state?.users).toBe("users");
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: unknown[];
    };
    expect(Number(state?.applied)).toBe(journal.entries.length);
  }, 60_000);
});
