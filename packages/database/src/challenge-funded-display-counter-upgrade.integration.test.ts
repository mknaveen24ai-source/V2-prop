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
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
const tag = "0049_initialize_challenge_funded_display_counters";
const NAMESPACES = ["CHALLENGE_1S", "CHALLENGE_2S", "CHALLENGE_3S", "FUNDED"] as const;
const CREATED_AT = "2026-09-15T10:00:00.000Z";
type ChallengeType = "ONE_STEP" | "TWO_STEP" | "THREE_STEP";

// DB-05: fresh installs must fulfil the first paid evaluation and first funded account.
describe("CHALLENGE_1S/2S/3S and FUNDED display counter forward migration", () => {
  let temporary: string;
  let historical: string;
  let migration: string;
  let database: IsolatedTestDatabase;
  let userId: string;
  const products = new Map<ChallengeType, string>();

  beforeAll(async () => {
    temporary = await mkdtemp(join(tmpdir(), "prop-venturas-challenge-counter-"));
    historical = join(temporary, "migrations");
    await mkdir(join(historical, "meta"), { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx < 49);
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
    userId = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,1,$2,$2,'ACTIVE',$3,$3)`,
      [userId, userId + "@counter.test", CREATED_AT],
    );
    products.clear();
    for (const [index, type] of (["ONE_STEP", "TWO_STEP", "THREE_STEP"] as const).entries()) {
      const id = randomUUID();
      await database.client.query(
        `INSERT INTO challenge_products
           (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
         VALUES($1,1,$2,$3,'100.00000000','USD','ACTIVE',$4,$4)`,
        [id, type, `${index + 1}0000.00000000`, CREATED_AT],
      );
      products.set(type, id);
    }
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

  async function migrationCount() {
    return (
      await database.client.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations",
        [],
      )
    ).rows[0]?.n;
  }

  async function counters() {
    const rows = (
      await database.client.query<{ namespace: string; next_value: string }>(
        "SELECT namespace,next_value FROM display_id_counters WHERE namespace = ANY($1) ORDER BY namespace",
        [[...NAMESPACES]],
      )
    ).rows;
    return Object.fromEntries(rows.map((row) => [row.namespace, row.next_value]));
  }

  /** A real, FK-valid challenge with one phase attempt holding `base` as its public number. */
  async function insertChallenge(type: ChallengeType, base: string): Promise<string> {
    const productId = products.get(type)!;
    const checkoutId = await insertChallengeCheckoutFixture(database, {
      userId,
      challengeProductId: productId,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: CREATED_AT,
    });
    const [orderId, challengeId, phaseId, accountId] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const publicId = `${type}-${base}`;
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,
          final_amount,currency,code_application_type,status,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,'{"version":1}'::jsonb,'100.00000000','100.00000000','USD','NONE',
              'COMPLETED',$6,$6)`,
      [orderId, `PF-${orderId}`, checkoutId, userId, productId, CREATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at)
       VALUES($1,$2,$3,$4,'10000.00000000',1,1,'PENDING_ADMIN_REVIEW',$5)`,
      [challengeId, userId, orderId, type, CREATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES($1,$2,1,'{"version":1}'::jsonb,'10.00000000','PENDING_ADMIN_REVIEW',$3)`,
      [phaseId, challengeId, CREATED_AT],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,
          created_at,updated_at)
       VALUES($1,$2,$3,'CHALLENGE','USD','10000.00000000','10000.00000000','10000.00000000',
              '0.00000000','0.00000000','LOCKED','{"version":1}'::jsonb,1,$4,$4)`,
      [accountId, userId, publicId, CREATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,deadline_at,status,created_at)
       VALUES($1,$2,1,$3,$4,$5,$6,NULL,'PENDING_ADMIN_REVIEW',$6)`,
      [randomUUID(), phaseId, accountId, publicId, base, CREATED_AT],
    );
    return challengeId;
  }

  async function insertFunded(publicNumber: string) {
    const challengeId = await insertChallenge("ONE_STEP", "1");
    await database.client.query(
      `INSERT INTO funded_accounts
         (id,user_id,source_challenge_id,public_account_id,public_number,mode,original_funded_size,
          current_funded_size,status,created_at,updated_at)
       VALUES($1,$2,$3,$4,$5,NULL,'10000.00000000','10000.00000000','PENDING_MODE_SELECTION',$6,$6)`,
      [randomUUID(), userId, challengeId, `F-${publicNumber}`, publicNumber, CREATED_AT],
    );
  }

  it("bootstraps all four absent namespaces at 1 and replay preserves allocation", async () => {
    expect(await counters()).toEqual({});
    await upgrade();
    expect(await counters()).toEqual({
      CHALLENGE_1S: "1",
      CHALLENGE_2S: "1",
      CHALLENGE_3S: "1",
      FUNDED: "1",
    });
    for (const namespace of NAMESPACES) {
      expect(
        await withTransaction(database.client.pool, (tx) => allocateDisplayNumber(tx, namespace)),
      ).toBe(1n);
    }
    const before = await counters();
    await upgrade();
    await withTransaction(database.client.pool, (tx) => tx.query(migration, []));
    expect(await counters()).toEqual(before);
    expect(await migrationCount()).toBe("58");
  });

  it("starts each namespace above its highest persisted number and preserves every other row", async () => {
    await insertChallenge("ONE_STEP", "140001");
    await insertChallenge("TWO_STEP", "77");
    await insertChallenge("TWO_STEP", "205");
    await insertFunded("9007199254740993");
    const attempts = (
      await database.client.query("SELECT * FROM challenge_phase_attempts ORDER BY id", [])
    ).rows;
    const funded = (await database.client.query("SELECT * FROM funded_accounts", [])).rows;
    const other = (
      await database.client.query(
        "SELECT * FROM display_id_counters WHERE NOT namespace = ANY($1) ORDER BY namespace",
        [[...NAMESPACES]],
      )
    ).rows;
    await upgrade();
    expect(await counters()).toEqual({
      CHALLENGE_1S: "140002",
      CHALLENGE_2S: "206",
      CHALLENGE_3S: "1",
      FUNDED: "9007199254740994",
    });
    expect(
      (await database.client.query("SELECT * FROM challenge_phase_attempts ORDER BY id", [])).rows,
    ).toEqual(attempts);
    expect((await database.client.query("SELECT * FROM funded_accounts", [])).rows).toEqual(funded);
    expect(
      (
        await database.client.query(
          "SELECT * FROM display_id_counters WHERE NOT namespace = ANY($1) ORDER BY namespace",
          [[...NAMESPACES]],
        )
      ).rows,
    ).toEqual(other);
  });

  it("raises a lagging counter and keeps a valid one including its timestamp", async () => {
    await insertChallenge("ONE_STEP", "99");
    await database.client.query(
      `INSERT INTO display_id_counters VALUES ('CHALLENGE_1S',3,CURRENT_TIMESTAMP),
         ('FUNDED',5000,'2026-01-01T00:00:00Z')`,
      [],
    );
    const funded = (
      await database.client.query("SELECT * FROM display_id_counters WHERE namespace='FUNDED'", [])
    ).rows;
    await upgrade();
    expect(await counters()).toMatchObject({ CHALLENGE_1S: "100", FUNDED: "5000" });
    expect(
      (
        await database.client.query(
          "SELECT * FROM display_id_counters WHERE namespace='FUNDED'",
          [],
        )
      ).rows,
    ).toEqual(funded);
  });

  it("fails closed on exhausted BIGINT space with no partial migration or counter", async () => {
    await insertFunded("9223372036854775807");
    await expect(upgrade()).rejects.toThrow();
    expect(await counters()).toEqual({});
    expect(await migrationCount()).toBe("49");
  });
});
