import { sql } from "drizzle-orm";
import { bigint, check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { fundedAccounts } from "./funded-accounts.js";
import { scalingCycles } from "./scaling-cycles.js";

export const SCALING_TARGET_OPERATION_STATUSES = [
  "CLAIMED",
  "CANCELLING_ORDERS",
  "CLOSING_POSITIONS",
  "SETTLING",
  "LOCKED",
  "COMPLETED",
  "FAILED",
] as const;

export type ScalingTargetOperationStatus = (typeof SCALING_TARGET_OPERATION_STATUSES)[number];

export const scalingTargetOperations = pgTable(
  "scaling_target_operations",
  {
    id: uuid("id").primaryKey(),
    fundedAccountId: uuid("funded_account_id")
      .notNull()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    scalingCycleId: uuid("scaling_cycle_id")
      .notNull()
      .unique()
      .references(() => scalingCycles.id, { onDelete: "no action", onUpdate: "no action" }),
    operationKey: text("operation_key").notNull().unique(),
    triggerEquity: numeric("trigger_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    targetEquity: numeric("target_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    status: text("status").$type<ScalingTargetOperationStatus>().notNull(),
    triggeredAt: timestamp("triggered_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    lastErrorCode: text("last_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("scaling_target_operations_status_triggered_idx").on(table.status, table.triggeredAt),
    check("scaling_target_operations_trigger_equity_check", sql`${table.triggerEquity} > 0`),
    check("scaling_target_operations_target_equity_check", sql`${table.targetEquity} > 0`),
    check("scaling_target_operations_version_check", sql`${table.version} >= 0`),
    check(
      "scaling_target_operations_status_check",
      sql`${table.status} IN ('CLAIMED', 'CANCELLING_ORDERS', 'CLOSING_POSITIONS', 'SETTLING', 'LOCKED', 'COMPLETED', 'FAILED')`,
    ),
  ],
);

export type ScalingTargetOperation = typeof scalingTargetOperations.$inferSelect;
export type NewScalingTargetOperation = typeof scalingTargetOperations.$inferInsert;
