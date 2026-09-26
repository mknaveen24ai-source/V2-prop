import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";

const USER_ID = "55000000-0000-4000-8000-000000000001";
const ADMIN_ID = "55000000-0000-4000-8000-000000000002";
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const FIRST_REQUEST_AT = new Date("2026-09-08T09:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Day 55 Universal Funded payout persistence", () => {
  let database: IsolatedTestDatabase;
  let payouts: DrizzleUniversalPayoutService;
  let fundedAccountId: string;
  let tradingAccountId: string;

  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.alloc(32, 11).toString(
      "base64",
    );
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    payouts = new DrizzleUniversalPayoutService(database.client);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,550001,'payout@example.test','payout@example.test','ACTIVE',$2,$2)`,
      [USER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'payout-admin@example.test','payout-admin@example.test','Payout Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5501,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=5000 AND status='ACTIVE' ORDER BY id LIMIT 1",
      [],
    );
    const productId = product.rows[0]?.id;
    if (productId === undefined) throw new Error("Canonical 5K product missing");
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
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,5000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [randomUUID(), USER_ID, challengeId, ACTIVATED_AT],
    );
    const funded = await new DrizzleUniversalFundedService(
      database.client,
    ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
    fundedAccountId = funded.fundedAccountId;
    tradingAccountId = funded.tradingAccountId ?? "";
    await database.client.query(
      `UPDATE trading_accounts SET balance='5300.00000000',equity_snapshot='5300.00000000',
              realized_pnl_snapshot='300.00000000' WHERE id=$1`,
      [tradingAccountId],
    );
  }, 30_000);

  afterAll(async () => {
    delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  function request(idempotencyKey: string, requestedAt = FIRST_REQUEST_AT) {
    return payouts.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount: "100.00000000",
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TWallet_Universal_123",
        confirmWallet: "TWallet_Universal_123",
      },
      idempotencyKey,
      passwordReentryVerified: true,
      requestedAt,
    });
  }

  async function pay(payout: Awaited<ReturnType<typeof request>>, at: Date) {
    let current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(payout.version),
      adminId: ADMIN_ID,
      action: "START_REVIEW",
      reason: "Evidence review started",
      at,
    });
    current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: ADMIN_ID,
      action: "APPROVE",
      reason: "Evidence verified",
      at,
    });
    current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: ADMIN_ID,
      action: "MARK_PROCESSING",
      reason: "Provider transfer accepted",
      at,
    });
    return payouts.markPaid({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: ADMIN_ID,
      provider: "TEST_PROVIDER",
      providerReference: `provider-${payout.id}`,
      providerIdempotencyKey: `provider-key-${payout.id}`,
      assetQuantity: "100.00000000",
      at,
    });
  }

  it("coalesces duplicate creation and advances the paid tier exactly once", async () => {
    const [first, replay] = await Promise.all([
      request("payout-request-1"),
      request("payout-request-1"),
    ]);
    expect(replay.id).toBe(first.id);
    expect(first).toMatchObject({
      status: "REQUESTED",
      splitTraderPct: "70.00000000",
      traderNetAmount: "70.00000000",
      firmShare: "30.00000000",
    });
    const paid = await pay(first, new Date("2026-09-16T09:00:00.000Z"));
    expect(paid.status).toBe("PAID");
    await expect(
      payouts.markPaid({
        payoutId: first.id,
        expectedVersion: 3n,
        adminId: ADMIN_ID,
        provider: "TEST_PROVIDER",
        providerReference: `provider-${first.id}`,
        providerIdempotencyKey: `provider-key-${first.id}`,
        assetQuantity: "100.00000000",
        at: FIRST_REQUEST_AT,
      }),
    ).resolves.toEqual(paid);
    const conflictingReplays = [
      { provider: "OTHER_PROVIDER" },
      { providerReference: "other-provider-reference" },
      { providerIdempotencyKey: "other-provider-key" },
      { assetQuantity: "99.00000000" },
    ];
    for (const conflict of conflictingReplays) {
      await expect(
        payouts.markPaid({
          payoutId: first.id,
          expectedVersion: 3n,
          adminId: ADMIN_ID,
          provider: "TEST_PROVIDER",
          providerReference: `provider-${first.id}`,
          providerIdempotencyKey: `provider-key-${first.id}`,
          assetQuantity: "100.00000000",
          at: FIRST_REQUEST_AT,
          ...conflict,
        }),
      ).rejects.toThrow("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
    }
    const settled = await database.client.query<
      { balance: string; paid_count: number; debit_count: number } & Record<string, unknown>
    >(
      `SELECT balance::text,
              (SELECT COUNT(*)::int FROM payout_requests WHERE status='PAID') AS paid_count,
              (SELECT COUNT(*)::int FROM ledger_transactions WHERE transaction_type='PAYOUT_DEBIT') AS debit_count
         FROM trading_accounts WHERE id=$1`,
      [tradingAccountId],
    );
    expect(settled.rows[0]).toMatchObject({
      balance: "5200.00000000",
      paid_count: 1,
      debit_count: 1,
    });
  });

  it("keeps the next cycle anchored to activation after a late payout", async () => {
    const eligible = await payouts.eligibility(
      USER_ID,
      fundedAccountId,
      new Date("2026-09-16T09:00:00.000Z"),
    );
    expect(eligible).toMatchObject({
      cycleOpen: true,
      cycleStartedAt: "2026-09-08T09:00:00.000Z",
      eligibleAt: "2026-09-15T09:00:00.000Z",
      nextTraderSplitPct: "80.00000000",
    });
    const second = await request("payout-request-2", new Date("2026-09-16T09:00:00.000Z"));
    expect(second).toMatchObject({
      splitTraderPct: "80.00000000",
      traderNetAmount: "80.00000000",
      firmShare: "20.00000000",
    });
  });
});
