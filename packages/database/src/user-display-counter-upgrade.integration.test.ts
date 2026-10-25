import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import { allocateDisplayNumber } from "./operations/allocate-display-number.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
const tag = "0046_initialize_user_display_counter";

describe("USER display counter forward migration", () => {
  let temporary: string;
  let historical: string;
  let migration: string;
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    temporary = await mkdtemp(join(tmpdir(), "prop-venturas-user-counter-"));
    historical = join(temporary, "migrations");
    await mkdir(join(historical, "meta"), { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx < 46);
    for (const entry of journal.entries) {
      await copyFile(join(folder, entry.tag + ".sql"), join(historical, entry.tag + ".sql"));
    }
    await writeFile(join(historical, "meta/_journal.json"), JSON.stringify(journal));
    migration = await readFile(join(folder, tag + ".sql"), "utf8");
  });

  beforeEach(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: historical,
    });
  }, 30_000);

  afterEach(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  });
  afterAll(async () => {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  });

  async function upgrade() {
    await applyMigrations({ database: database.client.db, migrationsFolder: folder });
  }

  async function insertUser(display: string) {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
      [id, display, id + "@counter.test"],
    );
  }

  async function counter() {
    return (
      await database.client.query("SELECT * FROM display_id_counters WHERE namespace='USER'", [])
    ).rows[0];
  }

  it("bootstraps the absent namespace and normal migration replay preserves allocation", async () => {
    expect(await counter()).toBeUndefined();
    await upgrade();
    expect(await counter()).toMatchObject({ next_value: "1" });
    expect(
      await withTransaction(database.client.pool, (tx) => allocateDisplayNumber(tx, "USER")),
    ).toBe(1n);
    const before = await counter();
    await upgrade();
    expect(await counter()).toEqual(before);
    expect(
      (
        await database.client.query(
          "SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: "52" }]);
  });

  it("uses persisted IDs above Number.MAX_SAFE_INTEGER and preserves every user and other namespace", async () => {
    await insertUser("9007199254740993");
    await insertUser("42");
    const users = (await database.client.query("SELECT * FROM users ORDER BY display_number", []))
      .rows;
    const other = (
      await database.client.query("SELECT * FROM display_id_counters ORDER BY namespace", [])
    ).rows;
    await upgrade();
    expect(await counter()).toMatchObject({ next_value: "9007199254740994" });
    expect(
      (await database.client.query("SELECT * FROM users ORDER BY display_number", [])).rows,
    ).toEqual(users);
    expect(
      // 0049 later adds the CHALLENGE_*/FUNDED namespaces; its own upgrade test covers them.
      (
        await database.client.query(
          `SELECT * FROM display_id_counters
            WHERE namespace NOT IN ('USER','CHALLENGE_1S','CHALLENGE_2S','CHALLENGE_3S','FUNDED')
            ORDER BY namespace`,
          [],
        )
      ).rows,
    ).toEqual(other);
    expect(
      await withTransaction(database.client.pool, (tx) => allocateDisplayNumber(tx, "USER")),
    ).toBe(9007199254740994n);
  });

  it("preserves a valid existing counter including its timestamp on upgrade and SQL replay", async () => {
    await insertUser("22");
    await database.client.query(
      "INSERT INTO display_id_counters VALUES ('USER',1000,'2026-01-01T00:00:00Z')",
      [],
    );
    const before = await counter();
    await upgrade();
    await withTransaction(database.client.pool, (tx) => tx.query(migration, []));
    expect(await counter()).toEqual(before);
  });

  it("raises a lagging counter above all existing users without changing their IDs", async () => {
    await insertUser("99");
    await database.client.query(
      "INSERT INTO display_id_counters VALUES ('USER',3,CURRENT_TIMESTAMP)",
      [],
    );
    await upgrade();
    expect(await counter()).toMatchObject({ next_value: "100" });
    expect((await database.client.query("SELECT display_number FROM users", [])).rows).toEqual([
      { display_number: "99" },
    ]);
  });

  it.each([null, "not-an-integer", "9223372036854775808"])(
    "keeps PostgreSQL counter type/range/null rejection for %s",
    async (value) => {
      await upgrade();
      await expect(
        database.client.query(
          "UPDATE display_id_counters SET next_value=$1 WHERE namespace='USER'",
          [value],
        ),
      ).rejects.toThrow();
      expect(await counter()).toMatchObject({ next_value: "1" });
    },
  );

  it("fails closed on exhausted BIGINT space with no partial migration or counter", async () => {
    await insertUser("9223372036854775807");
    await expect(upgrade()).rejects.toThrow();
    expect(await counter()).toBeUndefined();
    expect(
      (
        await database.client.query(
          "SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: "46" }]);
  });

  it("waits for an in-flight allocator before seeding and does not invert counter/user locks", async () => {
    await database.client.query(
      "INSERT INTO display_id_counters VALUES ('USER',50,CURRENT_TIMESTAMP)",
      [],
    );
    const allocator = await database.client.pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await allocator.query("BEGIN");
      await allocator.query(
        "SELECT next_value FROM display_id_counters WHERE namespace='USER' FOR UPDATE",
      );
      pending = upgrade();
      // Inspect the actual ungranted migration lock rather than relying on a sleep.
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const locks = await database.client.query(
          "SELECT 1 FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND relation='display_id_counters'::regclass AND mode='ExclusiveLock' AND NOT granted",
          [],
        );
        if (locks.rows.length) {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waiting).toBe(true);
      await allocator.query("UPDATE display_id_counters SET next_value=51 WHERE namespace='USER'");
      await allocator.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,50,$2,$2,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
        [randomUUID(), "inflight@counter.test"],
      );
      await allocator.query("COMMIT");
      await pending;
      expect(await counter()).toMatchObject({ next_value: "51" });
    } finally {
      await allocator.query("ROLLBACK");
      allocator.release();
      await pending;
    }
  });
});
