import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantFundedAccount,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FundedInactivityWorker } from "./funded-inactivity.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);
const STARTED = new Date("2026-10-01T00:00:00.000Z");
const NOW = new Date("2026-11-04T12:00:00.000Z");
const OVERDUE = new Date("2026-11-03T00:00:00.000Z");

/** WK-LEG-1: the legacy 30-day funded inactivity worker skips lifecycle-mapped accounts (OI-10). */
describe("FundedInactivityWorker lifecycle-mapped skip against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let serial = 700000;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 60_000);
  beforeEach(async () => resetDatabaseTables(database));
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function seedFunded(mapped: boolean): Promise<string> {
    const userId = randomUUID();
    const accountId = randomUUID();
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)`,
      [userId, ++serial, `${userId}@wk-leg.test`, STARTED],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
          rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES($1,$2,$3,'FUNDED','USD',100000,100000,100000,0,0,0,'ACTIVE','{}'::jsonb,1,$4,$4,$4,0)`,
      [accountId, userId, `PF-WK-${accountId}`, STARTED],
    );
    const fundedId = await plantFundedAccount(
      database.client,
      { userId, size: "100000.00000000" },
      STARTED,
    );
    await database.client.query(
      "UPDATE funded_accounts SET inactivity_deadline_at=$2 WHERE id=$1",
      [fundedId, OVERDUE],
    );
    await database.client.query(
      `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at)
       VALUES($1,$2,$3,1,'ACTIVE',$4)`,
      [randomUUID(), fundedId, accountId, STARTED],
    );
    if (mapped) {
      const lifecycleId = randomUUID();
      await database.client.query(
        `INSERT INTO account_lifecycles(id,scope,funded_account_id,state,version)
         VALUES($1,'FUNDED',$2,'PENDING_ACTIVATION',0)`,
        [lifecycleId, fundedId],
      );
      await database.client.query(
        "INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal) VALUES($1,$2,1)",
        [accountId, lifecycleId],
      );
    }
    return accountId;
  }

  async function status(accountId: string) {
    return (
      await database.client.query<{ status: string }>(
        "SELECT status FROM trading_accounts WHERE id=$1",
        [accountId],
      )
    ).rows[0]?.status;
  }

  it("WK-LEG-1 claims an overdue unmapped funded account and leaves a mapped one alone", async () => {
    const unmapped = await seedFunded(false);
    const mapped = await seedFunded(true);
    const worker = new FundedInactivityWorker(database.client);
    expect(await worker.runOnce(NOW)).toBe(1);
    expect(await status(unmapped)).toBe("BREACH_PROCESSING");
    expect(await status(mapped)).toBe("ACTIVE");
    const claims = await database.client.query(
      "SELECT 1 FROM risk_breaches WHERE trading_account_id=$1",
      [mapped],
    );
    expect(claims.rows).toHaveLength(0);
    // A second pass cannot claim the mapped account either.
    expect(await worker.runOnce(NOW)).toBe(0);
    expect(await status(mapped)).toBe("ACTIVE");
  });
});
