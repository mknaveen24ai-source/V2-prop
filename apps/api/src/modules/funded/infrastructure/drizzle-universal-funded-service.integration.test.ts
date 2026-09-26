import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DrizzleUniversalFundedService } from "./drizzle-universal-funded-service.js";

const USER_ID = "53000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-09-21T09:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Days 53-54 Universal Funded runtime", () => {
  let database: IsolatedTestDatabase;
  let service: DrizzleUniversalFundedService;
  let productId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    service = new DrizzleUniversalFundedService(database.client);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,530001,'funded@example.test','funded@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=5000 AND status='ACTIVE' ORDER BY id LIMIT 1",
      [],
    );
    productId = product.rows[0]?.id ?? "";
    if (productId.length === 0) throw new Error("Canonical 5K product missing");
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5301,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [NOW],
    );
    await database.client.query(
      "UPDATE platform_limits SET max_funded_accounts_per_user=1 WHERE id=1",
      [],
    );
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  async function seedPassedChallenge(): Promise<string> {
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), NOW],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, NOW],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,5000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, NOW],
    );
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [randomUUID(), USER_ID, challengeId, NOW],
    );
    return challengeId;
  }

  it("activates once with static 2% floor and queues overflow without discarding it", async () => {
    const firstChallenge = await seedPassedChallenge();
    const first = await service.ensureForApprovedChallenge(firstChallenge, NOW);
    const replay = await service.ensureForApprovedChallenge(firstChallenge, NOW);
    expect(first).toMatchObject({
      mode: "UNIVERSAL",
      status: "ACTIVE",
      originalFundedSize: "5000.00000000",
    });
    expect(replay).toEqual(first);
    const firstRuntime = await database.client.query<
      {
        accounts: number;
        instances: number;
        floor: string;
        rule_snapshot: Record<string, unknown>;
      } & Record<string, unknown>
    >(
      `SELECT
         (SELECT COUNT(*)::int FROM trading_accounts WHERE purpose='FUNDED') AS accounts,
         (SELECT COUNT(*)::int FROM funded_account_instances) AS instances,
         (SELECT current_floor::text FROM drawdown_states WHERE trading_account_id=$1) AS floor,
         (SELECT rule_snapshot FROM trading_accounts WHERE id=$1) AS rule_snapshot`,
      [first.tradingAccountId],
    );
    expect(firstRuntime.rows[0]).toMatchObject({
      accounts: 1,
      instances: 1,
      floor: "4900.00000000",
    });
    expect(firstRuntime.rows[0]?.rule_snapshot).toMatchObject({
      fundedMode: "UNIVERSAL",
      staticDrawdownPct: "2.00000000",
      eaBotsAllowed: false,
      inactivityDays: 30,
      payoutSchedule: "ROLLING_7_DAY",
    });

    const secondChallenge = await seedPassedChallenge();
    const second = await service.ensureForApprovedChallenge(secondChallenge, NOW);
    expect(second).toMatchObject({
      mode: "UNIVERSAL",
      status: "FUNDED_ACTIVATION_PENDING",
      tradingAccountId: null,
    });
    await database.client.query("UPDATE funded_accounts SET status='CLOSED' WHERE id=$1", [
      first.fundedAccountId,
    ]);
    await database.client.query(
      "UPDATE funded_account_instances SET status='CLOSED',ended_at=$2 WHERE funded_account_id=$1",
      [first.fundedAccountId, NOW],
    );
    await database.client.query(
      "UPDATE trading_accounts SET status='CLOSED',closed_at=$2 WHERE id=$1",
      [first.tradingAccountId, NOW],
    );
    const activated = await service.activatePending(second.fundedAccountId, NOW);
    expect(activated.status).toBe("ACTIVE");
    expect(typeof activated.tradingAccountId).toBe("string");
    const count = await database.client.query<{ count: number } & Record<string, unknown>>(
      "SELECT COUNT(*)::int AS count FROM funded_accounts WHERE status='ACTIVE'",
      [],
    );
    expect(count.rows[0]?.count).toBe(1);
  });
});
