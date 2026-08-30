import { sql } from "drizzle-orm";
import {
  check,
  integer,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { fundedAccounts } from "./funded-accounts.js";

export const scalingGenerations = pgTable(
  "scaling_generations",
  {
    id: uuid("id").primaryKey(),
    fundedAccountId: uuid("funded_account_id")
      .notNull()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    scaleLevel: smallint("scale_level").notNull(),
    generationNumber: integer("generation_number").notNull(),
    baseline: numeric("baseline", { precision: 24, scale: 8, mode: "string" }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
  },
  (table) => [
    unique("scaling_generations_funded_account_id_scale_level_generation_number_unique").on(
      table.fundedAccountId,
      table.scaleLevel,
      table.generationNumber,
    ),
    check("scaling_generations_scale_level_check", sql`${table.scaleLevel} BETWEEN 0 AND 5`),
    check("scaling_generations_generation_number_check", sql`${table.generationNumber} >= 1`),
    check("scaling_generations_baseline_check", sql`${table.baseline} > 0`),
  ],
);

export type ScalingGeneration = typeof scalingGenerations.$inferSelect;
export type NewScalingGeneration = typeof scalingGenerations.$inferInsert;
