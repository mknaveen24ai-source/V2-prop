import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { fundedAccounts } from "./funded-accounts.js";
import { scalingGenerations } from "./scaling-generations.js";

export const SCALING_REVIEW_DECISIONS = [
  "APPROVE",
  "HOLD",
  "REJECT_CONTINUE",
  "REJECT_BREACH",
] as const;

export type ScalingReviewDecision = (typeof SCALING_REVIEW_DECISIONS)[number];

export const scalingReviews = pgTable(
  "scaling_reviews",
  {
    id: uuid("id").primaryKey(),
    fundedAccountId: uuid("funded_account_id")
      .notNull()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    generationId: uuid("generation_id")
      .notNull()
      .references(() => scalingGenerations.id, { onDelete: "no action", onUpdate: "no action" }),
    fromLevel: smallint("from_level").notNull(),
    fromSize: numeric("from_size", { precision: 24, scale: 8, mode: "string" }).notNull(),
    proposedLevel: smallint("proposed_level").notNull(),
    proposedSize: numeric("proposed_size", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    decision: text("decision").$type<ScalingReviewDecision>().notNull(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    reason: text("reason").notNull(),
    riskSnapshot: jsonb("risk_snapshot").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("scaling_reviews_funded_created_idx").on(table.fundedAccountId, table.createdAt.desc()),
    check("scaling_reviews_from_level_check", sql`${table.fromLevel} BETWEEN 0 AND 4`),
    check("scaling_reviews_proposed_level_check", sql`${table.proposedLevel} BETWEEN 1 AND 5`),
    check("scaling_reviews_from_size_check", sql`${table.fromSize} > 0`),
    check("scaling_reviews_proposed_size_check", sql`${table.proposedSize} > 0`),
    check(
      "scaling_reviews_decision_check",
      sql`${table.decision} IN ('APPROVE', 'HOLD', 'REJECT_CONTINUE', 'REJECT_BREACH')`,
    ),
  ],
);

export type ScalingReview = typeof scalingReviews.$inferSelect;
export type NewScalingReview = typeof scalingReviews.$inferInsert;
