import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { accountLifecycleAccounts } from "../trading/account-lifecycle-accounts.js";
import { accountLiquidationIntents } from "../trading/account-liquidation-intents.js";
import { tradeExecutions } from "../trading/trade-executions.js";
import { dailyRiskStates } from "../risk/daily-risk-states.js";
import { challengeModelRuleVersions } from "./challenge-model-rule-versions.js";
import { challengePhaseAttempts } from "./challenge-phase-attempts.js";

export const EVALUATION_QUALIFICATION_STATUSES = [
  "QUALIFIED_PENDING_LIQUIDATION",
  "RECONCILED",
  "REVIEW_REQUIRED",
  "RISK_BLOCKED",
] as const;
export type EvaluationQualificationStatus = (typeof EVALUATION_QUALIFICATION_STATUSES)[number];

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "string" });
const rate = (name: string) => numeric(name, { precision: 12, scale: 8, mode: "string" });

/** Immutable qualification snapshot (spec 8.1, 12.1). `qualified_at` is trigger-owned. The floors
 * and target are CHECKed against the exact 4.4 / 22.1 formulas in the migration. */
export const evaluationQualifications = pgTable(
  "evaluation_qualifications",
  {
    id: uuid("id").primaryKey(),
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .notNull()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    lifecycleId: uuid("lifecycle_id").notNull(),
    tradingAccountId: uuid("trading_account_id").notNull(),
    modelRuleVersionId: uuid("model_rule_version_id")
      .notNull()
      .references(() => challengeModelRuleVersions.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    ruleSnapshotVersion: integer("rule_snapshot_version").notNull(),
    accountVersion: bigint("account_version", { mode: "bigint" }).notNull(),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull(),
    baselineBalance: money("baseline_balance").notNull(),
    profitTargetPct: rate("profit_target_pct").notNull(),
    targetBalance: money("target_balance").notNull(),
    realizedBalance: money("realized_balance").notNull(),
    equity: money("equity").notNull(),
    netRealizedProfit: money("net_realized_profit").notNull(),
    highestProfitableDayProfit: money("highest_profitable_day_profit").notNull(),
    consistencyLimitPct: rate("consistency_limit_pct").notNull(),
    dailyRiskStateId: uuid("daily_risk_state_id")
      .notNull()
      .references(() => dailyRiskStates.id, { onDelete: "no action", onUpdate: "no action" }),
    dailyReference: money("daily_reference").notNull(),
    dailyLossPct: rate("daily_loss_pct").notNull(),
    dailyFloor: money("daily_floor").notNull(),
    highestClosedBalance: money("highest_closed_balance").notNull(),
    maxLossPct: rate("max_loss_pct").notNull(),
    maximumFloor: money("maximum_floor").notNull(),
    executionWatermarkExecutionId: uuid("execution_watermark_execution_id")
      .notNull()
      .references(() => tradeExecutions.id, { onDelete: "no action", onUpdate: "no action" }),
    executionWatermarkAt: timestamp("execution_watermark_at", { withTimezone: true }).notNull(),
    provenance: jsonb("provenance").notNull(),
    provenanceSha256: text("provenance_sha256").notNull(),
    qualifiedAt: timestamp("qualified_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    unique("evaluation_qualifications_attempt_unique").on(t.challengePhaseAttemptId),
    index("evaluation_qualifications_lifecycle_idx").on(
      t.lifecycleId,
      t.qualifiedAt.desc(),
      t.id.desc(),
    ),
    foreignKey({
      name: "evaluation_qualifications_account_lifecycle_fk",
      columns: [t.tradingAccountId, t.lifecycleId],
      foreignColumns: [
        accountLifecycleAccounts.tradingAccountId,
        accountLifecycleAccounts.lifecycleId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    check(
      "evaluation_qualifications_versions_check",
      sql`${t.ruleSnapshotVersion} >= 1 AND ${t.accountVersion} >= 0 AND ${t.balanceVersion} >= 0`,
    ),
  ],
);

/** Append-only status progression; sequence 1 is QUALIFIED_PENDING_LIQUIDATION. */
export const evaluationQualificationReconciliations = pgTable(
  "evaluation_qualification_reconciliations",
  {
    id: uuid("id").primaryKey(),
    qualificationId: uuid("qualification_id")
      .notNull()
      .references(() => evaluationQualifications.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    sequence: integer("sequence").notNull(),
    status: text("status").$type<EvaluationQualificationStatus>().notNull(),
    liquidationIntentId: uuid("liquidation_intent_id")
      .notNull()
      .references(() => accountLiquidationIntents.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    reasonCode: text("reason_code"),
    preLiquidationBalance: money("pre_liquidation_balance"),
    postLiquidationBalance: money("post_liquidation_balance"),
    attributionEvidence: jsonb("attribution_evidence"),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    unique("evaluation_qualification_reconciliations_sequence_unique").on(
      t.qualificationId,
      t.sequence,
    ),
    check(
      "evaluation_qualification_reconciliations_status_check",
      sql`${t.status} IN ('QUALIFIED_PENDING_LIQUIDATION', 'RECONCILED', 'REVIEW_REQUIRED', 'RISK_BLOCKED')`,
    ),
  ],
);
export type EvaluationQualification = typeof evaluationQualifications.$inferSelect;
export type NewEvaluationQualification = typeof evaluationQualifications.$inferInsert;
export type EvaluationQualificationReconciliation =
  typeof evaluationQualificationReconciliations.$inferSelect;
export type NewEvaluationQualificationReconciliation =
  typeof evaluationQualificationReconciliations.$inferInsert;
