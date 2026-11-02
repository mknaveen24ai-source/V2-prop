import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { accountLiquidationIntents } from "./account-liquidation-intents.js";
import { positions } from "./positions.js";
import { tradeExecutions } from "./trade-executions.js";

export const ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES = [
  "PENDING",
  "SETTLED",
  "PARTIALLY_SETTLED",
  "FAILED",
] as const;
export type AccountLiquidationAttemptOutcome =
  (typeof ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES)[number];

/** One stable close command per (intent, position, position version); `close_command_id` is also
 * the execution's provider_reference (Phase 4) and is unique across all attempts. */
export const accountLiquidationAttempts = pgTable(
  "account_liquidation_attempts",
  {
    id: uuid("id").primaryKey(),
    intentId: uuid("intent_id")
      .notNull()
      .references(() => accountLiquidationIntents.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    positionId: uuid("position_id")
      .notNull()
      .references(() => positions.id, { onDelete: "no action", onUpdate: "no action" }),
    positionVersion: bigint("position_version", { mode: "bigint" }).notNull(),
    requestedVolume: numeric("requested_volume", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    closeCommandId: text("close_command_id").notNull(),
    outcome: text("outcome").$type<AccountLiquidationAttemptOutcome>().default("PENDING").notNull(),
    tradeExecutionId: uuid("trade_execution_id").references(() => tradeExecutions.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    executedVolume: numeric("executed_volume", { precision: 24, scale: 8, mode: "string" }),
    errorCode: text("error_code"),
    evidence: jsonb("evidence"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    unique("account_liquidation_attempts_position_unique").on(
      t.intentId,
      t.positionId,
      t.positionVersion,
    ),
    unique("account_liquidation_attempts_command_unique").on(t.closeCommandId),
    uniqueIndex("account_liquidation_attempts_execution_unique")
      .on(t.tradeExecutionId)
      .where(sql`${t.tradeExecutionId} IS NOT NULL`),
    check("account_liquidation_attempts_position_version_check", sql`${t.positionVersion} >= 0`),
    check(
      "account_liquidation_attempts_outcome_check",
      sql`${t.outcome} IN ('PENDING', 'SETTLED', 'PARTIALLY_SETTLED', 'FAILED')`,
    ),
  ],
);
export type AccountLiquidationAttempt = typeof accountLiquidationAttempts.$inferSelect;
export type NewAccountLiquidationAttempt = typeof accountLiquidationAttempts.$inferInsert;
