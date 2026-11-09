import { randomUUID } from "node:crypto";
import type { JsonObject } from "@propfirm/contracts/api";
import type { ChallengeOrderId, UserId } from "@propfirm/contracts/ids";
import {
  createAccountLifecycleForActivation,
  openAccountLifecycle,
  withTransaction,
} from "@propfirm/database";
import {
  insertChallengeCheckoutFixture,
  queryBalanceFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { CreateChallengeUseCase } from "../application/index.js";
import type { ChallengeLifecycleResult } from "../application/index.js";
import type { ChallengeType } from "../domain/index.js";
import { DrizzleChallengeLifecyclePersistence } from "./drizzle-challenge-lifecycle.persistence.js";
import { DrizzleChallengeRiskBootstrap } from "./drizzle-challenge-risk-bootstrap.js";

/**
 * Test fixtures for lifecycle-mapped (rolling) evaluations. Real creation through
 * `CreateChallengeUseCase`, then the Phase 5 activation primitives; evidence rows are written with
 * the same kind of SQL the legacy qualification tests use. No trigger is disabled.
 */

export interface MappedEvaluation extends ChallengeLifecycleResult {
  readonly userId: string;
  readonly lifecycleId: string;
  readonly subscriptionId: string;
}

interface RuleRow extends Record<string, unknown> {
  id: string;
  model_id: string;
  model_code: string;
  challenge_type: ChallengeType;
  rule_version: number;
  duration_days: number | null;
  consistency_percent: string | null;
  daily_loss_percent: string;
  overall_loss_percent: string;
  phases: JsonObject[];
}

export async function ruleFor(
  database: IsolatedTestDatabase,
  type: ChallengeType,
  version = 4,
): Promise<RuleRow> {
  const result = await database.client.query<RuleRow>(
    `SELECT rv.id,rv.model_id,m.model_code,m.challenge_type,rv.rule_version,
            rv.duration_days,rv.consistency_percent::text,rv.daily_loss_percent::text,rv.overall_loss_percent::text,
            jsonb_agg(jsonb_build_object('phaseNumber',pr.phase_number,'profitTargetPercent',pr.profit_target_percent::text,
              'minimumTradingDays',pr.minimum_trading_days,'requiredProfitableDays',pr.required_profitable_days,
              'requiredGreenDays',pr.required_green_days,'requiredProfitableWeeks',pr.required_profitable_weeks)
              ORDER BY pr.phase_number) AS phases
       FROM challenge_model_rule_versions rv JOIN challenge_models m ON m.id=rv.model_id
       JOIN challenge_model_phase_rules pr ON pr.rule_version_id=rv.id
      WHERE m.challenge_type=$1 AND rv.rule_version=$2
        AND rv.special_rule_type='NONE' AND rv.consistency_percent IS NOT NULL
      GROUP BY rv.id,m.id ORDER BY m.model_code LIMIT 1`,
    [type, version],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error(`Purchased rule missing: ${type} v${version.toString()}`);
  return row;
}

export interface MappedEvaluationOptions {
  readonly label: string;
  readonly type: ChallengeType;
  readonly at: Date;
  readonly paidThrough?: Date;
  readonly mode?: string;
  /** false: legacy unmapped evaluation (no subscription, no lifecycle). */
  readonly mapped?: boolean;
}

/** Creates the evaluation, its weekly subscription, lifecycle row, ordinal-1 mapping and opens it. */
export async function createMappedEvaluation(
  database: IsolatedTestDatabase,
  options: MappedEvaluationOptions,
): Promise<MappedEvaluation> {
  await setDatabaseRiskClock(database, options.at);
  const db = database.client;
  const namespace = options.type === "TWO_STEP" ? "CHALLENGE_2S" : "CHALLENGE_1S";
  await db.query(
    "INSERT INTO display_id_counters (namespace,next_value,updated_at) VALUES ($1,1,$2) ON CONFLICT (namespace) DO NOTHING",
    [namespace, options.at],
  );
  const purchased = await ruleFor(database, options.type);
  const userId = randomUUID();
  const orderId = randomUUID();
  const snapshot: JsonObject = {
    schemaVersion: 2,
    challengeType: purchased.challenge_type,
    modelId: purchased.model_code,
    challengeModelId: purchased.model_id,
    modelRuleVersionId: purchased.id,
    ruleVersion: purchased.rule_version,
    durationDays: purchased.duration_days,
    dailyLossPercent: purchased.daily_loss_percent,
    overallLossPercent: purchased.overall_loss_percent,
    consistencyPercent: purchased.consistency_percent,
    dailyReferenceMode: options.mode ?? "EOD_EQUITY",
    maxDrawdownLock: false,
    ...(purchased.challenge_type === "ONE_STEP" ? { businessModel: "ONE_STEP_2026_10" } : {}),
    phases: purchased.phases,
  };
  await db.query(
    `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES ($1,(SELECT COALESCE(MAX(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${options.label}@evaluation.test`, options.at],
  );
  const existing = await db.query<{ id: string; product_version: number }>(
    `SELECT id,product_version FROM challenge_products
      WHERE model_id=$1 AND model_rule_version_id=$2 AND account_size=100000 ORDER BY product_version LIMIT 1`,
    [purchased.model_id, purchased.id],
  );
  let productId = existing.rows[0]?.id ?? randomUUID();
  let productVersion = existing.rows[0]?.product_version;
  if (productVersion === undefined) {
    const inserted = await db.query<{ product_version: number }>(
      `INSERT INTO challenge_products
         (id,model_id,model_rule_version_id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,$2,$3,(SELECT COALESCE(MAX(product_version),0)+1 FROM challenge_products WHERE model_id=$2 AND account_size=100000),
               $4,100000,200,'USD','RETIRED',$5,$5) RETURNING product_version`,
      [productId, purchased.model_id, purchased.id, purchased.challenge_type, options.at],
    );
    productVersion = inserted.rows[0]?.product_version ?? 1;
  } else productId = existing.rows[0]?.id ?? productId;
  const checkoutId = await insertChallengeCheckoutFixture(database, {
    userId,
    challengeProductId: productId,
    productSnapshot: snapshot,
    unitBaseAmount: "200.00000000",
    unitFinalAmount: "200.00000000",
    status: "COMPLETED",
    createdAt: options.at,
  });
  await db.query(
    `INSERT INTO challenge_orders
       (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,200,200,'USD','NONE','COMPLETED',$7,$7,$7)`,
    [orderId, options.label, checkoutId, userId, productId, JSON.stringify(snapshot), options.at],
  );
  const created = await new CreateChallengeUseCase(
    new DrizzleChallengeLifecyclePersistence(db),
    new DrizzleChallengeRiskBootstrap(),
    { forInstant: (at: Date) => Promise.resolve(at.toISOString().slice(0, 10)) },
    { now: () => options.at },
    { generate: randomUUID },
  ).execute({
    orderId: orderId as ChallengeOrderId,
    orderStatus: "COMPLETED",
    userId: userId as UserId,
    challengeType: purchased.challenge_type,
    accountSize: "100000.00000000",
    productVersion,
    ruleSnapshot: snapshot,
    ruleSnapshotVersion: purchased.rule_version,
    challengeModelId: purchased.model_id,
    modelRuleVersionId: purchased.id,
  });

  const subscriptionId = randomUUID();
  if (options.mapped === false) return { ...created, userId, lifecycleId: "", subscriptionId: "" };
  // The weekly calendar CHECK needs Monday 00:00 UTC values.
  const paidThrough = options.paidThrough ?? new Date("2026-11-16T00:00:00.000Z");
  const lifecycleId = await withTransaction(db.pool, async (tx) => {
    const lifecycle = await createAccountLifecycleForActivation(tx, {
      scope: "EVALUATION",
      challengeId: created.challengeId,
      tradingAccountId: created.tradingAccountId,
    });
    // An adopted pre-cutover subscription is history: its calendar-shaped row is planted through the
    // isolated-database seam (the Phase 10 seal refuses such inserts everywhere else). A rolling
    // grant cannot stand in, because it needs the real database clock while these suites pin it.
    await tx.query("SELECT set_config('propfirm.legacy_history_fixture','on',true)", []);
    await tx.query(
      `INSERT INTO weekly_subscriptions
         (id,user_id,initial_checkout_id,evaluation_challenge_id,funded_account_id,account_size,
          weekly_fee,unlock_fee,renewal_anchor,paid_through,billing_state,created_at,updated_at)
       VALUES ($1,$2,$3,$4,NULL,100000,49,147,$5,$6,'PAID',$7,$7)`,
      [
        subscriptionId,
        userId,
        checkoutId,
        created.challengeId,
        new Date("2026-10-19T00:00:00.000Z"),
        paidThrough,
        options.at,
      ],
    );
    await openAccountLifecycle(tx, lifecycle);
    return lifecycle.id;
  });
  await db.query(
    "UPDATE challenge_phase_attempts SET started_at=$2 WHERE id=$1 AND started_at IS NULL",
    [created.attemptId, options.at],
  );
  return { ...created, userId, lifecycleId, subscriptionId };
}

export interface ProfitEvidence {
  /** Realized balance and net profit (the single profit day is the whole profit unless `highest`). */
  readonly balance: string;
  readonly totalNetProfit: string;
  readonly highestProfitableDay?: string;
  readonly consistencyPct?: string;
  readonly at: Date;
}

/**
 * Writes realized-profit evidence the way the legacy qualification tests do (settled execution,
 * aggregates), and keeps the TRAILING state on the EOD-equity formula: H raised to the realized
 * balance, floor `H - S*pct/100` (D3). The daily row keeps its provisioning reference.
 */
export async function recordRealizedProfit(
  database: IsolatedTestDatabase,
  world: MappedEvaluation,
  evidence: ProfitEvidence,
): Promise<string> {
  await queryBalanceFixture(
    database,
    world.tradingAccountId,
    `UPDATE trading_accounts SET balance=$2,equity_snapshot=$2,realized_pnl_snapshot=$3 WHERE id=$1`,
    [world.tradingAccountId, evidence.balance, evidence.totalNetProfit],
  );
  await database.client.query(
    `UPDATE challenge_profit_aggregates
        SET total_net_profit=$2,highest_profitable_day=$3,consistency_pct=$4 WHERE challenge_phase_attempt_id=$1`,
    [
      world.attemptId,
      evidence.totalNetProfit,
      evidence.highestProfitableDay ?? evidence.totalNetProfit,
      evidence.consistencyPct ?? "100",
    ],
  );
  await database.client.query(
    `UPDATE challenge_scalping_aggregates SET total_net_profit=$2,scalping_pct=0 WHERE challenge_phase_attempt_id=$1`,
    [world.attemptId, evidence.totalNetProfit],
  );
  await database.client.query(
    `UPDATE drawdown_states
        SET highest_balance=GREATEST(highest_balance,$2::numeric),
            current_floor=round(GREATEST(highest_balance,$2::numeric)-$3::numeric*rule_percent/100,8),
            version=version+1
      WHERE trading_account_id=$1 AND drawdown_type='TRAILING_BALANCE'`,
    [world.tradingAccountId, evidence.balance, "100000"],
  );
  const execution = randomUUID();
  await database.client.query(
    `INSERT INTO trade_executions (id,trading_account_id,execution_type,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at)
     VALUES ($1,$2,'CLOSE','EURUSD','SELL',1,1.1,$3,$4,$4)`,
    [execution, world.tradingAccountId, evidence.totalNetProfit, evidence.at],
  );
  return execution;
}

/**
 * Drives the qualification duty through the real state machine to RECONCILED, writing a
 * reconciliation proof in the Engine's shape (Phase 4 `reconcile`). `loss` is an optional
 * liquidation-close realized PnL that moves the balance (a genuine loss attributable to the close).
 */
export async function reconcileQualificationDuty(
  database: IsolatedTestDatabase,
  world: MappedEvaluation,
  options: { at: Date; loss?: string; settleExecution?: boolean } = { at: new Date() },
): Promise<{ intentId: string; executionId: string | null }> {
  const db = database.client;
  const intent = (
    await db.query<{ id: string } & Record<string, unknown>>(
      `SELECT id FROM account_liquidation_intents
        WHERE lifecycle_id=$1 AND cause='EVALUATION_QUALIFICATION' AND state<>'RECONCILED'
        ORDER BY required_at DESC, id LIMIT 1`,
      [world.lifecycleId],
    )
  ).rows[0];
  if (intent === undefined) throw new Error("qualification intent missing");
  let executionId: string | null = null;
  if (options.loss !== undefined) {
    // Preserve execution order independently of random UUID ordering at equal timestamps.
    const closeAt = new Date(options.at.getTime() + 1);
    await setDatabaseRiskClock(database, closeAt);
    executionId = randomUUID();
    await queryBalanceFixture(
      database,
      world.tradingAccountId,
      `UPDATE trading_accounts SET balance=balance+$2::numeric,equity_snapshot=balance+$2::numeric WHERE id=$1`,
      [world.tradingAccountId, options.loss],
    );
    await db.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,execution_type,close_reason,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at)
       VALUES ($1,$2,'LIQUIDATION','EVALUATION_QUALIFICATION','EURUSD','SELL',1,1.1,$3,$4,$4)`,
      [executionId, world.tradingAccountId, options.loss, closeAt],
    );
  }
  const lease = randomUUID();
  await db.query(
    `UPDATE account_liquidation_intents
        SET state='CANCELLING', lease_owner='fixture', lease_token=$2::uuid,
            lease_until=public.prop_venturas_risk_now()+interval '1 hour', version=version+1
      WHERE id=$1`,
    [intent.id, lease],
  );
  const proof = {
    kind: "ACCOUNT_LIQUIDATION_RECONCILIATION_PROOF",
    schemaVersion: 1,
    intentId: intent.id,
    attempts:
      executionId === null
        ? []
        : [{ outcome: "SETTLED", tradeExecutionId: executionId, executedVolume: "1" }],
    openPositions: 0,
    workingOrders: 0,
  };
  await db.query(
    `UPDATE account_liquidation_intents
        SET state='RECONCILED', completion_proof=$2::jsonb,
            completion_proof_sha256=encode(sha256(convert_to(($2::jsonb)::text,'UTF8')),'hex'),
            reconciled_at=public.prop_venturas_risk_now(), lease_owner=NULL, lease_token=NULL,
            lease_until=NULL, version=version+1
      WHERE id=$1`,
    [intent.id, JSON.stringify(proof)],
  );
  return { intentId: intent.id, executionId };
}
