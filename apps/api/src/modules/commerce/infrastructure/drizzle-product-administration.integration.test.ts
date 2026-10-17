import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DrizzleBundleAdministration } from "./drizzle-bundle-administration.js";
import { DrizzleProductAdministration } from "./drizzle-product-administration.js";

const ADMIN_ID = "57000000-0000-4000-8000-000000000001";
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Day 57 product and bundle administration against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let products: DrizzleProductAdministration;
  let modelId: string;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    products = new DrizzleProductAdministration(database.client);
    const selected = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_models WHERE model_number=1",
      [],
    );
    modelId = selected.rows[0]?.id ?? "";
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'product-admin@example.test','product-admin@example.test','Product Admin',
               'SUPER_ADMIN','ACTIVE',now(),now())`,
      [ADMIN_ID],
    );
  }, 30_000);

  afterAll(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("publishes audited legacy rule versions without rewriting retired purchases or account snapshots", async () => {
    const before = await products.list();
    expect(before.models).toHaveLength(25);
    const current = before.models.find((model) => model.id === modelId);
    expect(current).toBeDefined();
    expect(current!.status).toBe("RETIRED");
    expect(current!.products).toHaveLength(2);
    expect(current!.products.every((product) => product.status === "RETIRED")).toBe(true);
    const firstPhase = current!.activeRule.phases[0];
    expect(firstPhase).toBeDefined();
    const originalRuleId = current!.activeRule.id;
    const originalVersion = current!.activeRule.ruleVersion;
    const userId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const accountId = randomUUID();
    const productId = current!.products[0]!.id;
    const ruleSnapshot = {
      dailyLossPercent: current!.activeRule.dailyLossPercent,
      overallLossPercent: current!.activeRule.overallLossPercent,
    };
    const createdAt = new Date("2026-09-21T09:00:00.000Z");
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,570001,'active-model-account@example.test','active-model-account@example.test',
               'ACTIVE',$2,$2)`,
      [userId, createdAt],
    );
    const checkoutId = await insertChallengeCheckoutFixture(database, {
      userId,
      challengeProductId: productId,
      productSnapshot: ruleSnapshot,
      unitBaseAmount: "10.00000000",
      unitFinalAmount: "10.00000000",
      createdAt,
    });
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'10','10','USD','NONE','COMPLETED',$7,$7,$7)`,
      [
        orderId,
        `PF-D57-${orderId.slice(0, 8)}`,
        checkoutId,
        userId,
        productId,
        JSON.stringify(ruleSnapshot),
        createdAt,
      ],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,1,1,'ACTIVE',$8,1)`,
      [
        challengeId,
        userId,
        orderId,
        current!.challengeType,
        modelId,
        originalRuleId,
        current!.products[0]!.accountSize,
        createdAt,
      ],
    );
    await database.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES ($1,$2,1,$3::jsonb,$4,'ACTIVE',$5)`,
      [
        phaseId,
        challengeId,
        JSON.stringify(ruleSnapshot),
        firstPhase!.profitTargetPercent,
        createdAt,
      ],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
          rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES ($1,$2,$3,'CHALLENGE','USD',$4,$4,$4,'0','0','0','ACTIVE',$5::jsonb,$6,$7,$7,$7,1)`,
      [
        accountId,
        userId,
        `D57-${accountId.slice(0, 8)}`,
        current!.products[0]!.accountSize,
        JSON.stringify(ruleSnapshot),
        originalVersion,
        createdAt,
      ],
    );
    await database.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,status,created_at,version)
       VALUES ($1,$2,1,$3,$4,570001,$5,'ACTIVE',$5,1)`,
      [randomUUID(), phaseId, accountId, `D57-${accountId.slice(0, 8)}`, createdAt],
    );
    const published = await products.publish(
      modelId,
      {
        expectedRuleVersion: originalVersion,
        reason: "Tighten daily risk for current and future accounts",
        patch: {
          dailyLossPercent: "2.50000000",
          phases: [{ phaseNumber: 1, profitTargetPercent: firstPhase!.profitTargetPercent }],
        },
      },
      ADMIN_ID,
      new Date("2026-09-21T10:00:00.000Z"),
    );
    expect(published.activeRule.ruleVersion).toBe(originalVersion + 1);
    const after = await products.list();
    const next = after.models.find((model) => model.id === modelId);
    expect(next?.activeRule.dailyLossPercent).toBe("2.50000000");
    expect(next?.activeRule.phases[0]?.profitTargetPercent).toBe(firstPhase!.profitTargetPercent);
    expect(
      after.auditHistory.filter(
        (audit) => audit.targetEntity === `challenge_model:${current!.code}`,
      ),
    ).toHaveLength(2);
    const reevaluation = await database.client.query<
      { aggregate_id: string; payload: Record<string, unknown> } & Record<string, unknown>
    >(
      `SELECT aggregate_id,payload FROM outbox_messages
        WHERE event_type='ChallengeRuleReevaluationRequested'`,
      [],
    );
    expect(reevaluation.rows).toHaveLength(1);
    expect(reevaluation.rows[0]?.aggregate_id).toBe(accountId);
    expect(reevaluation.rows[0]?.payload).toMatchObject({
      tradingAccountId: accountId,
      challengeModelId: modelId,
      ruleVersionId: published.activeRule.id,
      ruleVersion: originalVersion + 1,
    });
    await expect(
      products.publish(
        modelId,
        {
          expectedRuleVersion: originalVersion,
          reason: "Stale concurrent edit",
          patch: { dailyLossPercent: "3.00000000" },
        },
        ADMIN_ID,
        new Date(),
      ),
    ).rejects.toThrow("STALE_CHALLENGE_RULE_VERSION");
    const old = await database.client.query<{ status: string } & Record<string, unknown>>(
      "SELECT status FROM challenge_model_rule_versions WHERE id=$1",
      [originalRuleId],
    );
    expect(old.rows[0]?.status).toBe("SUPERSEDED");
    const snapshots = await database.client.query<{ count: number } & Record<string, unknown>>(
      "SELECT COUNT(*)::int AS count FROM challenge_products WHERE model_id=$1 AND model_rule_version_id=$2",
      [modelId, originalRuleId],
    );
    expect(snapshots.rows[0]?.count).toBe(2);
    const purchased = await database.client.query<{
      order_snapshot: unknown;
      phase_snapshot: unknown;
      account_snapshot: unknown;
      model_rule_version_id: string;
      rule_snapshot_version: number;
    }>(
      `SELECT o.product_snapshot AS order_snapshot,p.rule_snapshot AS phase_snapshot,
              t.rule_snapshot AS account_snapshot,c.model_rule_version_id,t.rule_snapshot_version
         FROM challenge_orders o JOIN challenges c ON c.challenge_order_id=o.id
         JOIN challenge_phases p ON p.challenge_id=c.id
         JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
         JOIN trading_accounts t ON t.id=a.trading_account_id WHERE o.id=$1`,
      [orderId],
    );
    expect(purchased.rows).toEqual([
      {
        order_snapshot: ruleSnapshot,
        phase_snapshot: ruleSnapshot,
        account_snapshot: ruleSnapshot,
        model_rule_version_id: originalRuleId,
        rule_snapshot_version: originalVersion,
      },
    ]);
  });

  it("keeps five active weekly products fixed and six retired One-Step products identifiable", async () => {
    const models = (await products.list()).models;
    const current = models.filter((model) => model.status === "ACTIVE");
    expect(current).toHaveLength(1);
    expect(current[0]?.code).toBe("PIPZORA_ONE_STEP");
    expect(
      current[0]?.products
        .filter((product) => product.status === "ACTIVE")
        .sort((a, b) => Number(a.accountSize) - Number(b.accountSize)),
    ).toMatchObject([
      { accountSize: "10000.00000000", basePrice: "9.00000000", productVersion: 3 },
      { accountSize: "25000.00000000", basePrice: "19.00000000", productVersion: 3 },
      { accountSize: "50000.00000000", basePrice: "29.00000000", productVersion: 3 },
      { accountSize: "100000.00000000", basePrice: "49.00000000", productVersion: 3 },
      { accountSize: "200000.00000000", basePrice: "99.00000000", productVersion: 3 },
    ]);
    const retired = current[0]!.products.filter((product) => product.status === "RETIRED");
    expect(retired).toHaveLength(6);
    expect(
      retired.map((product) => product.accountSize).sort((a, b) => Number(a) - Number(b)),
    ).toEqual([
      "5000.00000000",
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ]);
    expect(models.filter((model) => model.status === "RETIRED")).toHaveLength(24);
    expect(current[0]!.activeRule).toMatchObject({
      ruleVersion: 2,
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      consistencyPercent: "35.00000000",
      phases: [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }],
    });
    await expect(
      products.publish(
        current[0]!.id,
        {
          expectedRuleVersion: 1,
          reason: "Attempt incompatible edit",
          patch: { dailyLossPercent: "3.00000000" },
        },
        ADMIN_ID,
        new Date(),
      ),
    ).rejects.toThrow("ONE_STEP_RULES_FIXED");
  });

  it("can read the empty bundle register without inventing orders", async () => {
    await expect(new DrizzleBundleAdministration(database.client).list()).resolves.toEqual([]);
  });
});
