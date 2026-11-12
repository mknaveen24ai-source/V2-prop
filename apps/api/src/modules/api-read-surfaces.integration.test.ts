import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CreateChallengeUseCase } from "./challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeReadPersistence,
  DrizzleChallengeRiskBootstrap,
} from "./challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "./commerce/application/index.js";
import {
  DrizzleActiveChallengeRuleResolver,
  DrizzleCommercePersistence,
  DrizzleCommerceReadPersistence,
} from "./commerce/infrastructure/index.js";
import { deployRollingCatalog } from "./commerce/testing/payment-test-database.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-01T12:00:00.000Z");

describe("Commerce and Challenge owned read surfaces", () => {
  let testDatabase: IsolatedTestDatabase;
  let commerce: DrizzleCommerceReadPersistence;
  let challenges: DrizzleChallengeReadPersistence;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    // The deployed catalog (P0-7): production never sells from the pre-flip 9..99 rows.
    await deployRollingCatalog(testDatabase);
    commerce = new DrizzleCommerceReadPersistence(testDatabase.client);
    // D-04/D-61 (FI-02): the progress view reads the current-UTC-day floors, so the clock is
    // pinned to the day of the seeded daily_risk_states row.
    challenges = new DrizzleChallengeReadPersistence(testDatabase.client, { now: () => NOW });
  }, 30_000);

  afterEach(async () => {
    await resetDatabaseTables(testDatabase);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function seedUser(email: string): Promise<string> {
    const userId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,token_version,
          created_at,updated_at,version)
       VALUES ($1,(SELECT COALESCE(MAX(display_number),0)+1 FROM users),$2,$2,'ACTIVE',1,$3,$3,0)`,
      [userId, email, NOW],
    );
    return userId;
  }

  async function seedProduct(): Promise<string> {
    const productId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP',128000,100,'USD','ACTIVE',$2,$2)`,
      [productId, NOW],
    );
    return productId;
  }

  async function canonicalProduct(): Promise<string> {
    const result = await testDatabase.client.query<{ id: string } & Record<string, unknown>>(
      `SELECT product.id FROM challenge_products product
         JOIN challenge_models model ON model.id = product.model_id
        WHERE model.model_code = 'PROP_VENTURAS_ONE_STEP' AND product.account_size = 10000
          AND product.status = 'ACTIVE'`,
      [],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Canonical one-step product is missing");
    return id;
  }

  async function seedOrder(userId: string, productId: string) {
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId,
      challengeProductId: productId,
      productSnapshot: { schemaVersion: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      status: "COMPLETED",
      createdAt: NOW,
    });
    const orderId = randomUUID();
    const publicOrderId = `ORDER-${orderId}`;
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}'::jsonb,100,0,100,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, publicOrderId, checkoutId, userId, productId, NOW],
    );
    const checkout = await testDatabase.client.query<
      { public_checkout_id: string } & Record<string, unknown>
    >("SELECT public_checkout_id FROM challenge_checkouts WHERE id=$1", [checkoutId]);
    return Object.freeze({
      checkoutId,
      orderId,
      publicOrderId,
      publicCheckoutId: checkout.rows[0]?.public_checkout_id,
    });
  }

  it("returns active catalog, authoritative promotion validation, and owned orders only", async () => {
    const ownerId = await seedUser("owner@example.test");
    const otherId = await seedUser("other@example.test");
    const productId = await canonicalProduct();
    const owned = await seedOrder(ownerId, productId);
    const foreign = await seedOrder(otherId, productId);
    const adminId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Coupon Admin','SUPER_ADMIN','ACTIVE',1,false,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    const couponId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO coupons
         (id,code_normalized,code_display,discount_type,discount_value,active,usage_count,
          reuse_policy,created_by_admin_id,created_at,updated_at,version)
       VALUES ($1,'SAVE25','Save25','PERCENTAGE',25,true,0,'REUSABLE',$2,$3,$3,0)`,
      [couponId, adminId, NOW],
    );
    await testDatabase.client.query(
      "INSERT INTO coupon_challenge_types (coupon_id,challenge_type) VALUES ($1,'ONE_STEP')",
      [couponId],
    );
    await testDatabase.client.query(
      "INSERT INTO coupon_account_sizes (coupon_id,account_size) VALUES ($1,10000)",
      [couponId],
    );
    const affiliateId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO affiliate_profiles
         (id,user_id,status,qualifying_purchase_count_projection,created_at,updated_at,version)
       VALUES ($1,$2,'ACTIVE',0,$3,$3,0)`,
      [affiliateId, ownerId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO affiliate_codes
         (id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at,version)
       VALUES ($1,$2,'ALPHA','Alpha','CUSTOM','ACTIVE',$3,$3,0)`,
      [randomUUID(), affiliateId, NOW],
    );

    const catalog = await commerce.listProducts();
    expect(catalog).toHaveLength(5);
    expect(catalog).toContainEqual(
      expect.objectContaining({
        id: productId,
        accountSize: "10000.00000000",
        basePrice: "14.99000000",
      }),
    );
    await expect(
      commerce.validateCoupon({
        userId: ownerId,
        productId,
        couponCode: " save25 ",
        evaluatedAt: NOW,
      }),
    ).resolves.toEqual({
      valid: true,
      code: "SAVE25",
      baseAmount: "14.99000000",
      discountAmount: "3.74750000",
      finalAmount: "11.24250000",
    });
    await expect(
      commerce.validateAffiliate({ productId, affiliateCode: " alpha " }),
    ).resolves.toEqual({ valid: true, code: "ALPHA" });
    await expect(commerce.listOrders({ userId: ownerId })).resolves.toMatchObject([
      { id: owned.orderId, publicOrderId: owned.publicOrderId },
    ]);
    await expect(commerce.getOrder(ownerId, foreign.orderId)).rejects.toMatchObject({
      code: "CHALLENGE_ORDER_NOT_FOUND",
    });

    const activeRules = new DrizzleActiveChallengeRuleResolver(testDatabase.client);
    expect(await activeRules.current(productId)).toMatchObject({
      ruleSnapshotVersion: 4,
      ruleSnapshot: { ruleVersion: 4, durationDays: null },
    });
    const originalRule = (await commerce.getProduct(productId)).modelRuleVersionId;
    const nextRule = randomUUID();
    await testDatabase.client.query(
      "UPDATE challenge_model_rule_versions SET status='SUPERSEDED' WHERE id=$1",
      [originalRule],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_model_rule_versions
         (id,model_id,rule_version,status,effective_at,daily_loss_percent,
          overall_loss_percent,consistency_percent,duration_days,journey_minimum_trading_days,
          special_rule_type,precision_required_score,precision_average_planned_risk_percent,
          precision_max_best_day_percent,precision_max_single_day_loss_percent,
          axis_max_combined_planned_risk_percent,ea_bots_allowed,scalping_allowed,
          swing_allowed,overnight_allowed,weekend_allowed,copy_trading_allowed,
          maximum_open_positions,news_provider,news_impact,news_window_minutes,
          news_strike_limit,created_at)
       SELECT $2,model_id,rule_version+1,'ACTIVE',effective_at,3,
              overall_loss_percent,consistency_percent,duration_days,journey_minimum_trading_days,
              special_rule_type,precision_required_score,precision_average_planned_risk_percent,
              precision_max_best_day_percent,precision_max_single_day_loss_percent,
              axis_max_combined_planned_risk_percent,ea_bots_allowed,scalping_allowed,
              swing_allowed,overnight_allowed,weekend_allowed,copy_trading_allowed,
              maximum_open_positions,news_provider,news_impact,news_window_minutes,
              news_strike_limit,$3
         FROM challenge_model_rule_versions WHERE id=$1`,
      [originalRule, nextRule, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_model_phase_rules
         (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,
          required_profitable_days,required_green_days,qualifying_day_percent,
          required_profitable_weeks,qualifying_week_percent)
       SELECT md5(id::text || $2::text)::uuid,$2::uuid,phase_number,profit_target_percent,
              minimum_trading_days,required_profitable_days,required_green_days,
              qualifying_day_percent,required_profitable_weeks,qualifying_week_percent
         FROM challenge_model_phase_rules WHERE rule_version_id=$1`,
      [originalRule, nextRule],
    );
    await expect(activeRules.current(productId)).rejects.toMatchObject({
      code: "CHALLENGE_RULE_CONFIGURATION_INVALID",
    });
    await testDatabase.client.query(
      "UPDATE challenge_model_rule_versions SET status='SUPERSEDED' WHERE id=$1",
      [nextRule],
    );
    await testDatabase.client.query(
      "UPDATE challenge_model_rule_versions SET status='ACTIVE' WHERE id=$1",
      [originalRule],
    );
    expect(await activeRules.current(productId)).toMatchObject({
      ruleSnapshotVersion: 4,
      ruleSnapshot: {
        durationDays: null,
        dailyLossPercent: "2.00000000",
        overallLossPercent: "4.00000000",
        consistencyPercent: "35.00000000",
      },
    });
    const effectiveAt = (
      await testDatabase.client.query<{ effective_at: Date }>(
        "SELECT effective_at FROM challenge_model_rule_versions WHERE id=$1",
        [originalRule],
      )
    ).rows[0]!.effective_at;
    let checkoutAt = new Date(effectiveAt.getTime() - 1);
    const checkoutClock = { now: () => new Date(checkoutAt) };
    const challengeCreation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(testDatabase.client),
      new DrizzleChallengeRiskBootstrap(),
      { forInstant: (at) => Promise.resolve(at.toISOString().slice(0, 10)) },
      checkoutClock,
      { generate: randomUUID },
    );
    const checkout = new CreateChallengeOrderUseCase(
      new DrizzleCommercePersistence(testDatabase.client),
      challengeCreation,
      activeRules,
      checkoutClock,
      { generate: randomUUID },
    );
    const beforeRejectedPurchase = (
      await testDatabase.client.query(
        "SELECT id,product_snapshot FROM challenge_checkouts ORDER BY id",
        [],
      )
    ).rows;
    await expect(
      checkout.execute({
        userId: ownerId as UserId,
        challengeProductId: productId as ChallengeProductId,
        idempotencyKey: "before-v3-effective",
      }),
    ).rejects.toMatchObject({ code: "CHALLENGE_RULE_CONFIGURATION_INVALID" });
    expect(
      (
        await testDatabase.client.query(
          "SELECT id,product_snapshot FROM challenge_checkouts ORDER BY id",
          [],
        )
      ).rows,
    ).toEqual(beforeRejectedPurchase);
    checkoutAt = new Date(effectiveAt.getTime() + 1000);
    const created = await checkout.execute({
      userId: ownerId as UserId,
      challengeProductId: productId as ChallengeProductId,
      idempotencyKey: "active-rule-after-mutation",
    });
    expect(created.status).toBe("AWAITING_PAYMENT");
  });

  it("returns complete owned Challenge detail/progress data without internal review evidence", async () => {
    const ownerId = await seedUser("challenge-owner@example.test");
    const otherId = await seedUser("challenge-other@example.test");
    const productId = await seedProduct();
    const order = await seedOrder(ownerId, productId);
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const accountId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4,0)`,
      [challengeId, ownerId, order.orderId, NOW],
    );
    // FI-02 (commit 28cb4b2) fails closed without a snapshot consistency limit (no default %), so
    // the legacy snapshot carries the approved inclusive 35% limit (DECISIONS.md D-73/D-74 plan values).
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES ($1,$2,1,'{"internal":"not-public","consistencyPercent":"35.00000000"}'::jsonb,7.5,'ACTIVE',$3)`,
      [phaseId, challengeId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
          rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES ($1,$2,'1S000001','CHALLENGE','USD',100000,108000,108000,0,8000,0,'ACTIVE',
               '{}'::jsonb,1,$3,$3,$3,0)`,
      [accountId, ownerId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,deadline_at,status,created_at,version)
       VALUES ($1,$2,1,$3,'1S000001',1,$4,$5,'ACTIVE',$4,0)`,
      [attemptId, phaseId, accountId, NOW, new Date("2026-10-01T12:00:00.000Z")],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_profit_aggregates
         (challenge_phase_attempt_id,total_net_profit,highest_profitable_day,consistency_pct,updated_at,version)
       VALUES ($1,8000,1000,12.5,$2,0)`,
      [attemptId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_scalping_aggregates
         (challenge_phase_attempt_id,scalping_realized_net_profit,total_net_profit,scalping_pct,
          completion_hold,updated_at,version)
       VALUES ($1,800,8000,10,false,$2,0)`,
      [attemptId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
          daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES ($1,$2,'2026-09-01',100000,100000,100000,98000,'STARTING_BALANCE',$3,1)`,
      [randomUUID(), accountId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id,drawdown_type,highest_balance,current_floor,rule_percent,updated_at,version)
       VALUES ($1,'TRAILING_BALANCE',108000,103680,4,$2,0)`,
      [accountId, NOW],
    );

    await expect(challenges.progress(ownerId, phaseId)).resolves.toMatchObject({
      completion: { eligibleForAdminReview: false },
    });
    await testDatabase.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,execution_type,symbol,side,volume,execution_price,
          net_realized_pnl,executed_at,created_at)
       VALUES ($1,$2,'CLOSE','EURUSD','BUY',1,1.1,8000,$3,$3)`,
      [randomUUID(), accountId, NOW],
    );

    const eligibleProgress = await challenges.progress(ownerId, phaseId);
    expect(eligibleProgress).toMatchObject({
      target: {
        requiredNetProfit: "7500.00000000",
        currentNetProfit: "8000.00000000",
        reached: true,
      },
      consistency: { currentPercent: "12.50000000", compliant: true },
      scalping: { currentPercent: "10.00000000", completionHold: false },
      dailyLoss: { remainingBuffer: "10000.00000000" },
      maximumDrawdown: { remainingBuffer: "4320.00000000" },
      completion: { eligibleForAdminReview: true },
    });

    for (const attemptStatus of [
      "FAILED",
      "EXPIRED",
      "PENDING",
      "PENDING_ADMIN_REVIEW",
      "HELD",
      "RESET_PENDING",
      "PASSED",
    ]) {
      await testDatabase.client.query("UPDATE challenge_phase_attempts SET status=$2 WHERE id=$1", [
        attemptId,
        attemptStatus,
      ]);
      await expect(challenges.progress(ownerId, phaseId)).resolves.toMatchObject({
        status: attemptStatus,
        completion: { eligibleForAdminReview: false },
      });
    }
    await testDatabase.client.query(
      "UPDATE challenge_phase_attempts SET status='ACTIVE' WHERE id=$1",
      [attemptId],
    );

    await testDatabase.client.query(
      "UPDATE challenge_profit_aggregates SET consistency_pct=40,highest_profitable_day=3200 WHERE challenge_phase_attempt_id=$1",
      [attemptId],
    );
    await expect(challenges.progress(ownerId, phaseId)).resolves.toMatchObject({
      consistency: { currentPercent: "40.00000000", compliant: false },
      completion: {
        eligibleForAdminReview: false,
        holdReasons: ["CONSISTENCY_ABOVE_LIMIT"],
      },
    });
    await testDatabase.client.query(
      "UPDATE challenge_profit_aggregates SET consistency_pct=12.5,highest_profitable_day=1000 WHERE challenge_phase_attempt_id=$1",
      [attemptId],
    );

    const adminId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Review Admin','SUPER_ADMIN','ACTIVE',1,false,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_review_requests
         (challenge_phase_attempt_id,eligibility_snapshot,requested_at)
       VALUES ($1,'{"fraudEvidence":"fraud-proof-secret"}'::jsonb,$2)`,
      [attemptId, NOW],
    );
    const reviewedAt = new Date(NOW.getTime() + 1_000);
    await testDatabase.client.query(
      `INSERT INTO challenge_reviews
         (id,challenge_phase_attempt_id,admin_id,decision,reason,notes,
          eligibility_snapshot,created_at)
       VALUES ($1,$2,$3,'REJECT','INTERNAL_REASON','admin-note-secret',
               '{"securityAudit":"security-audit-secret"}'::jsonb,$4)`,
      [randomUUID(), attemptId, adminId, reviewedAt],
    );
    await testDatabase.client.query(
      "UPDATE challenges SET status='FAILED',failed_at=$2 WHERE id=$1",
      [challengeId, reviewedAt],
    );
    await testDatabase.client.query("UPDATE challenge_phases SET status='FAILED' WHERE id=$1", [
      phaseId,
    ]);
    await testDatabase.client.query(
      "UPDATE challenge_phase_attempts SET status='FAILED',failed_at=$2 WHERE id=$1",
      [attemptId, reviewedAt],
    );
    await testDatabase.client.query("UPDATE trading_accounts SET status='FAILED' WHERE id=$1", [
      accountId,
    ]);

    const detail = await challenges.detail(ownerId, challengeId);
    expect(detail).toMatchObject({
      id: challengeId,
      displayId: "1S000001",
      status: "FAILED",
      purchaseSource: {
        type: "CHALLENGE_PURCHASE",
        publicOrderId: order.publicOrderId,
        publicCheckoutId: order.publicCheckoutId,
        promotionType: "NONE",
      },
      progressSummary: {
        phaseId,
        attemptId,
        status: "FAILED",
        target: { reached: true },
        completion: { eligibleForAdminReview: false },
      },
      reviewStatus: {
        status: "REJECT",
        requestedAt: NOW.toISOString(),
        decision: "REJECT",
        reviewedAt: reviewedAt.toISOString(),
      },
      resetAvailability: { available: false, activeOrderStatus: null },
    });
    expect(JSON.stringify(detail)).not.toMatch(
      /ruleSnapshot|eligibilitySnapshot|fraud-proof-secret|admin-note-secret|security-audit-secret/i,
    );

    await testDatabase.client.query(
      `INSERT INTO challenge_reset_orders
         (id,failed_attempt_id,reset_pnl,reset_price,price_currency,status,idempotency_key,
          created_at,updated_at,version)
       VALUES ($1,$2,8000,1000,'USD','AWAITING_PAYMENT',$3,$4,$4,0)`,
      [randomUUID(), attemptId, randomUUID(), reviewedAt],
    );
    await expect(challenges.detail(ownerId, challengeId)).resolves.toMatchObject({
      resetAvailability: { available: false, activeOrderStatus: "AWAITING_PAYMENT" },
    });

    await expect(challenges.detail(otherId, challengeId)).rejects.toMatchObject({
      code: "CHALLENGE_NOT_FOUND",
    });
    await expect(challenges.phase(otherId, phaseId)).rejects.toMatchObject({
      code: "CHALLENGE_NOT_FOUND",
    });
  });
});
