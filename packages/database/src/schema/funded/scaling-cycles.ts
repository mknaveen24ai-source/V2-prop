import { sql } from "drizzle-orm";
import {
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { scalingGenerations } from "./scaling-generations.js";

export const scalingCycles = pgTable(
  "scaling_cycles",
  {
    id: uuid("id").primaryKey(),
    scalingGenerationId: uuid("scaling_generation_id")
      .notNull()
      .references(() => scalingGenerations.id, { onDelete: "no action", onUpdate: "no action" }),
    cycleNumber: integer("cycle_number").notNull(),
    baseline: numeric("baseline", { precision: 24, scale: 8, mode: "string" }).notNull(),
    targetProfitPct: numeric("target_profit_pct", {
      precision: 12,
      scale: 8,
      mode: "string",
    })
      .default("2")
      .notNull(),
    targetProfitAmount: numeric("target_profit_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    targetEquity: numeric("target_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    status: text("status").notNull(),
    reachedAt: timestamp("reached_at", { withTimezone: true }),
    settledAt: timestamp("settled_at", { withTimezone: true }),
    qualifyingGrossAmount: numeric("qualifying_gross_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("scaling_cycles_scaling_generation_id_cycle_number_unique").on(
      table.scalingGenerationId,
      table.cycleNumber,
    ),
    check("scaling_cycles_cycle_number_check", sql`${table.cycleNumber} >= 1`),
    check("scaling_cycles_baseline_check", sql`${table.baseline} > 0`),
    check("scaling_cycles_target_profit_pct_check", sql`${table.targetProfitPct} > 0`),
    check("scaling_cycles_target_profit_amount_check", sql`${table.targetProfitAmount} > 0`),
    check("scaling_cycles_target_equity_check", sql`${table.targetEquity} > 0`),
    check(
      "scaling_cycles_qualifying_gross_amount_check",
      sql`${table.qualifyingGrossAmount} IS NULL OR ${table.qualifyingGrossAmount} > 0`,
    ),
  ],
);

export type ScalingCycle = typeof scalingCycles.$inferSelect;
export type NewScalingCycle = typeof scalingCycles.$inferInsert;
