import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { SystemClock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CreateChallengeResetOrderUseCase } from "../application/index.js";
import { createChallengeResetOrderSchema } from "../presentation/challenge-api.schemas.js";
import { DrizzleChallengeResetOrderPersistence } from "./drizzle-challenge-reset-order-persistence.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-01T12:00:00.000Z");

interface SeededPhase {
  readonly userId: string;
  readonly phaseId: string;
  readonly attemptId: string;
}

describe("Challenge reset-order persistence", () => {
  let testDatabase: IsolatedTestDatabase;
  let resetOrders: CreateChallengeResetOrderUseCase;
  let displayNumber: number;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    resetOrders = new CreateChallengeResetOrderUseCase(
      new DrizzleChallengeResetOrderPersistence(testDatabase.client),
      new SystemClock(),
      { generate: randomUUID },
    );
  }, 30_000);

  beforeEach(() => {
    displayNumber = 300000;
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedPhase(options?: {
    readonly userId?: string;
    readonly phaseNumber?: 1 | 2 | 3;
    readonly status?: "ACTIVE" | "FAILED";
    readonly netPnl?: string;
  }): Promise<SeededPhase> {
    displayNumber += 1;
    const userId = options?.userId ?? randomUUID();
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const accountId = randomUUID();
    const attemptId = randomUUID();
    const phaseNumber = options?.phaseNumber ?? 1;
    const status = options?.status ?? "FAILED";
    const checkoutId = randomUUID();
    const existingUser = await testDatabase.client.query("SELECT 1 FROM users WHERE id=$1", [
      userId,
    ]);
    if (existingUser.rowCount === 0) {
      await testDatabase.client.query(
        `INSERT INTO users
           (id,display_number,email_normalized,email_original,status,created_at,updated_at,version)
         VALUES ($1,$2,$3,$3,'ACTIVE',$4,$4,0)`,
        [userId, displayNumber, `${userId}@example.test`, NOW],
      );
    }
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,$2,'THREE_STEP',10000,100,'USD','ACTIVE',$3,$3)`,
      [productId, displayNumber, NOW],
    );
    await insertChallengeCheckoutFixture(testDatabase, {
      checkoutId,
      userId,
      challengeProductId: productId,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      status: "COMPLETED",
      createdAt: NOW,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,final_amount,currency,code_application_type,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,100,100,'USD','NONE','COMPLETED',$6,$6)`,
      [orderId, `ORDER-${orderId}`, checkoutId, userId, productId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at,failed_at,version)
       VALUES ($1,$2,$3,'THREE_STEP',10000,1,$4,$5,$6,$7,0)`,
      [challengeId, userId, orderId, phaseNumber, status, NOW, status === "FAILED" ? NOW : null],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at,completed_at)
       VALUES ($1,$2,$3,'{}'::jsonb,6,$4,$5,$6)`,
      [phaseId, challengeId, phaseNumber, status, NOW, status === "FAILED" ? NOW : null],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,
          created_at,updated_at,activated_at,closed_at,version)
       VALUES ($1,$2,$3,'CHALLENGE','USD',10000,10000,10999,999,0,$4,'{}'::jsonb,1,
               $5,$5,$5,$6,0)`,
      [accountId, userId, `ACCOUNT-${accountId}`, status, NOW, status === "FAILED" ? NOW : null],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,status,created_at,completed_at,failed_at,version)
       VALUES ($1,$2,1,$3,$4,$5,$6,$7,$6,$8,$8,0)`,
      [
        attemptId,
        phaseId,
        accountId,
        `ATTEMPT-${attemptId}`,
        displayNumber,
        NOW,
        status,
        status === "FAILED" ? NOW : null,
      ],
    );
    if (options?.netPnl !== undefined) {
      await testDatabase.client.query(
        `INSERT INTO trade_executions
           (id,trading_account_id,execution_type,symbol,side,volume,execution_price,
            commission,swap,gross_realized_pnl,net_realized_pnl,executed_at,created_at)
         VALUES ($1,$2,'CLOSE','EURUSD','BUY',1,1.1,-2,-1,$3,$4,$5,$5)`,
        [randomUUID(), accountId, options.netPnl, options.netPnl, NOW],
      );
    }
    return { userId, phaseId, attemptId };
  }

  it("conceals cross-user ownership and denies a non-failed latest attempt", async () => {
    const failed = await seedPhase();
    const other = await seedPhase();
    await expect(
      resetOrders.execute({
        userId: other.userId,
        phaseId: failed.phaseId,
        idempotencyKey: "cross-user",
      }),
    ).rejects.toMatchObject({ code: "CHALLENGE_NOT_FOUND" });

    const active = await seedPhase({ status: "ACTIVE" });
    await expect(
      resetOrders.execute({
        userId: active.userId,
        phaseId: active.phaseId,
        idempotencyKey: "active-attempt",
      }),
    ).rejects.toMatchObject({ code: "CHALLENGE_RESET_NOT_ALLOWED" });
  });

  it("uses base price when ResetPnl is non-positive and ignores floating P&L", async () => {
    const phase = await seedPhase({ netPnl: "-5.00000000" });
    await expect(
      resetOrders.execute({ ...phase, idempotencyKey: "negative-pnl" }),
    ).resolves.toMatchObject({
      failedAttemptId: phase.attemptId,
      resetPnl: "-5.00000000",
      resetPrice: "100.00000000",
      priceCurrency: "USD",
      status: "AWAITING_PAYMENT",
    });
  });

  it.each([
    [1, "1000.00000000"],
    [2, "2000.00000000"],
    [3, "3000.00000000"],
  ] as const)(
    "prices positive Phase %i ResetPnl at the canonical multiplier",
    async (phase, price) => {
      const seeded = await seedPhase({ phaseNumber: phase, netPnl: "1.00000000" });
      await expect(
        resetOrders.execute({ ...seeded, idempotencyKey: `positive-phase-${phase}` }),
      ).resolves.toMatchObject({ resetPnl: "1.00000000", resetPrice: price });
    },
  );

  it("replays an identical actor/key and rejects the same key for another phase", async () => {
    const userId = randomUUID();
    const firstPhase = await seedPhase({ userId });
    const secondPhase = await seedPhase({ userId, phaseNumber: 2 });
    const first = await resetOrders.execute({
      userId,
      phaseId: firstPhase.phaseId,
      idempotencyKey: "same-key",
    });
    const replay = await resetOrders.execute({
      userId,
      phaseId: firstPhase.phaseId,
      idempotencyKey: "same-key",
    });
    expect(replay).toMatchObject({ id: first.id, replayed: true });
    await expect(
      resetOrders.execute({
        userId,
        phaseId: secondPhase.phaseId,
        idempotencyKey: "same-key",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("serializes concurrent different-key requests to one valid order", async () => {
    const phase = await seedPhase();
    const settled = await Promise.allSettled([
      resetOrders.execute({ ...phase, idempotencyKey: "concurrent-a" }),
      resetOrders.execute({ ...phase, idempotencyKey: "concurrent-b" }),
    ]);
    expect(settled.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    expect(settled.filter((item) => item.status === "rejected")).toHaveLength(1);
    const rows = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM challenge_reset_orders WHERE failed_attempt_id=$1",
      [phase.attemptId],
    );
    expect(rows.rows[0]?.count).toBe("1");
  });

  it("does not mutate the failed attempt or create a new attempt before payment confirmation", async () => {
    const phase = await seedPhase({ netPnl: "2.00000000" });
    const before = await testDatabase.client.query(
      "SELECT * FROM challenge_phase_attempts WHERE id=$1",
      [phase.attemptId],
    );
    await resetOrders.execute({ ...phase, idempotencyKey: "immutable-failure" });
    const after = await testDatabase.client.query(
      "SELECT * FROM challenge_phase_attempts WHERE id=$1",
      [phase.attemptId],
    );
    const attempts = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM challenge_phase_attempts WHERE challenge_phase_id=$1",
      [phase.phaseId],
    );
    const order = await testDatabase.client.query<{ new_attempt_id: string | null }>(
      "SELECT new_attempt_id FROM challenge_reset_orders WHERE failed_attempt_id=$1",
      [phase.attemptId],
    );
    expect(after.rows).toEqual(before.rows);
    expect(attempts.rows[0]?.count).toBe("1");
    expect(order.rows[0]?.new_attempt_id).toBeNull();
  });

  it("rejects client-supplied reset economics", () => {
    expect(createChallengeResetOrderSchema.safeParse({}).success).toBe(true);
    expect(
      createChallengeResetOrderSchema.safeParse({
        resetPnl: "1",
        resetPrice: "1",
        multiplier: 1,
      }).success,
    ).toBe(false);
  });
});
