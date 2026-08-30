import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  integer,
  numeric,
  pgTable,
  smallint,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { fundedAccounts } from "./funded-accounts.js";

export const scalingProgress = pgTable(
  "scaling_progress",
  {
    fundedAccountId: uuid("funded_account_id")
      .primaryKey()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    currentScaleLevel: smallint("current_scale_level").notNull(),
    currentBaseline: numeric("current_baseline", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    generationNumber: integer("generation_number").default(1).notNull(),
    paidQualifyingPayoutCount: smallint("paid_qualifying_payout_count").default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check(
      "scaling_progress_current_scale_level_check",
      sql`${table.currentScaleLevel} BETWEEN 0 AND 5`,
    ),
    check("scaling_progress_current_baseline_check", sql`${table.currentBaseline} > 0`),
    check("scaling_progress_generation_number_check", sql`${table.generationNumber} >= 1`),
    check(
      "scaling_progress_paid_qualifying_payout_count_check",
      sql`${table.paidQualifyingPayoutCount} BETWEEN 0 AND 2`,
    ),
    check("scaling_progress_version_check", sql`${table.version} >= 0`),
  ],
);

export type ScalingProgress = typeof scalingProgress.$inferSelect;
export type NewScalingProgress = typeof scalingProgress.$inferInsert;
