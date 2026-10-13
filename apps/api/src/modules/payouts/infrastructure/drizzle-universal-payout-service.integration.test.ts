import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decimalFromString } from "@propfirm/shared/decimal";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";

const USER_ID = "55000000-0000-4000-8000-000000000001";
const ADMIN_ID = "55000000-0000-4000-8000-000000000002";
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const FIRST_REQUEST_AT = new Date("2026-09-12T09:00:00.000Z");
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
  }, 30_000);

  beforeEach(async () => {
    // Each policy scenario has a fresh authority; capital containment from a
    // previous paid test cannot authorize synthetic trading profit in this one.
    await resetDatabaseTables(database);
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
       VALUES ('FUNDED',5501,$1),('PAYOUT',5501,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
      VALUES($1,1,'ONE_STEP',5000,10,'USD','ACTIVE',$2,$2)`,
      [randomUUID(), ACTIVATED_AT],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=5000 AND billing_kind='ONE_TIME' ORDER BY id LIMIT 1",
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
    await queryBalanceFixture(
      database,
      tradingAccountId,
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

  function request(
    idempotencyKey: string,
    requestedAt = FIRST_REQUEST_AT,
    requestedAmount = "100.00000000",
  ) {
    return payouts.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount,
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
      splitTraderPct: "60.00000000",
      traderNetAmount: "60.00000000",
      firmShare: "40.00000000",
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
    expect(
      (
        await database.client.query(
          `SELECT before_balance::text,delta::text,after_balance::text,source_event_id
         FROM balance_mutations WHERE trading_account_id=$1 AND source_type='FUNDED_PAYOUT'`,
          [tradingAccountId],
        )
      ).rows,
    ).toEqual([
      {
        before_balance: "5300.00000000",
        delta: "-100.00000000",
        after_balance: "5200.00000000",
        source_event_id: first.id,
      },
    ]);
    expect(settled.rows[0]).toMatchObject({
      balance: "5200.00000000",
      paid_count: 1,
      debit_count: 1,
    });
  });

  it("keeps the next cycle anchored to activation after a late payout", async () => {
    await pay(await request("late-payout-anchor"), new Date("2026-09-19T09:00:00.000Z"));
    const eligible = await payouts.eligibility(
      USER_ID,
      fundedAccountId,
      new Date("2026-09-19T09:00:00.000Z"),
    );
    expect(eligible).toMatchObject({
      cycleOpen: true,
      cycleStartedAt: "2026-09-08T09:00:00.000Z",
      eligibleAt: "2026-09-15T09:00:00.000Z",
      nextTraderSplitPct: "70.00000000",
    });
    const second = await request("payout-request-2", new Date("2026-09-19T09:00:00.000Z"));
    expect(second).toMatchObject({
      splitTraderPct: "70.00000000",
      traderNetAmount: "70.00000000",
      firmShare: "30.00000000",
    });
  });

  it("enforces all six original-size minimums under the account lock", async () => {
    await request("minimum-boundary-setup");
    const active = (await payouts.listForTrader(USER_ID)).find(
      (payout) => payout.status === "REQUESTED",
    )!;
    await payouts.transition({
      payoutId: active.id,
      expectedVersion: BigInt(active.version),
      adminId: ADMIN_ID,
      action: "CANCEL",
      reason: "Minimum boundary test",
      at: FIRST_REQUEST_AT,
    });
    const now = new Date("2026-11-01T00:00:00Z");
    for (const [size, minimum] of [
      ["5000", "100"],
      ["10000", "200"],
      ["25000", "500"],
      ["50000", "1000"],
      ["100000", "2000"],
      ["200000", "4000"],
    ] as const) {
      await database.client.query(
        "UPDATE funded_accounts SET original_funded_size=$2 WHERE id=$1",
        [fundedAccountId, size],
      );
      // Deliberately keep trading principal at 5K: the minimum must use original funded size.
      await queryBalanceFixture(
        database,
        tradingAccountId,
        "UPDATE trading_accounts SET balance=$2,equity_snapshot=$2 WHERE id=$1",
        [tradingAccountId, decimalFromString("5000").plus(minimum).toFixed(8)],
      );
      const eligible = await payouts.eligibility(USER_ID, fundedAccountId, now);
      expect(eligible.minimumGrossAmount).toBe(decimalFromString(minimum).toFixed(8));
      expect(eligible.minimumMet).toBe(true);
      await expect(
        request(`below-${size}`, now, decimalFromString(minimum).minus("0.00000001").toFixed(8)),
      ).rejects.toThrow("Minimum gross payout");
      const exact = await request(`exact-${size}`, now, decimalFromString(minimum).toFixed(8));
      expect(exact.eligibility["minimumGrossAmount"]).toBe(eligible.minimumGrossAmount);
      await payouts.transition({
        payoutId: exact.id,
        expectedVersion: BigInt(exact.version),
        adminId: ADMIN_ID,
        action: "CANCEL",
        reason: "Minimum boundary test",
        at: now,
      });
      await queryBalanceFixture(
        database,
        tradingAccountId,
        "UPDATE trading_accounts SET balance=balance-0.00000001,equity_snapshot=balance-0.00000001 WHERE id=$1",
        [tradingAccountId],
      );
      expect((await payouts.eligibility(USER_ID, fundedAccountId, now)).minimumMet).toBe(false);
      await expect(request(`profit-below-${size}`, now, minimum)).rejects.toThrow(
        "Minimum gross payout",
      );
    }
    await database.client.query(
      "UPDATE funded_accounts SET original_funded_size=5000 WHERE id=$1",
      [fundedAccountId],
    );
    await queryBalanceFixture(
      database,
      tradingAccountId,
      "UPDATE trading_accounts SET balance=6000,equity_snapshot=6000 WHERE id=$1",
      [tradingAccountId],
    );
  });

  it("protects concurrent requests, advances approved PAID tiers, and preserves static risk", async () => {
    await queryBalanceFixture(
      database,
      tradingAccountId,
      "UPDATE trading_accounts SET balance=6000,equity_snapshot=6000 WHERE id=$1",
      [tradingAccountId],
    );
    await pay(await request("paid-tier-anchor"), FIRST_REQUEST_AT);
    const now = new Date("2026-11-01T00:00:00Z");
    const competing = await Promise.allSettled([
      request("competing-a", now),
      request("competing-b", now),
    ]);
    expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(competing.filter((result) => result.status === "rejected")).toHaveLength(1);
    const first = competing.find((result) => result.status === "fulfilled");
    if (first?.status !== "fulfilled") throw new Error("Expected one successful request");
    let current = first.value;
    for (const split of ["70", "80", "90", "100", "100", "100"]) {
      expect(current.splitTraderPct).toBe(decimalFromString(split).toFixed(8));
      const beforePaid = await payouts.eligibility(USER_ID, fundedAccountId, now);
      expect(beforePaid.nextTraderSplitPct).toBe(current.splitTraderPct);
      await pay(current, now);
      const accounting = await database.client.query<{
        debit: string;
        credit: string;
        baseline: string;
        floor: string;
      }>(
        `SELECT SUM(e.amount) FILTER (WHERE e.direction='DEBIT')::text AS debit,
                SUM(e.amount) FILTER (WHERE e.direction='CREDIT')::text AS credit,
                t.starting_balance::text AS baseline,d.current_floor::text AS floor
         FROM ledger_entries e JOIN ledger_transactions l ON l.id=e.ledger_transaction_id
         JOIN trading_accounts t ON t.id=$2 JOIN drawdown_states d ON d.trading_account_id=t.id
         WHERE l.source_id=$1 GROUP BY t.starting_balance,d.current_floor`,
        [current.id, tradingAccountId],
      );
      expect(accounting.rows[0]).toEqual({
        debit: "100.00000000",
        credit: "100.00000000",
        baseline: "5000.00000000",
        floor: "4900.00000000",
      });
      if (split !== "100" || beforePaid.paidPayoutCount < 6)
        current = await request(`tier-${beforePaid.paidPayoutCount + 2}`, now);
    }
  });
});
