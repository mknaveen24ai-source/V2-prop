import { sql } from "drizzle-orm";
import { check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { payoutRequests } from "./payout-requests.js";

export const PAYOUT_REVIEW_DECISIONS = [
  "APPROVE_EXACT",
  "APPROVE_REDUCED",
  "REJECT_KEEP",
  "REJECT_FORFEIT",
  "CANCEL",
] as const;
export const PAYOUT_PROFIT_TREATMENTS = ["KEEP", "FORFEIT"] as const;

export type PayoutReviewDecision = (typeof PAYOUT_REVIEW_DECISIONS)[number];
export type PayoutProfitTreatment = (typeof PAYOUT_PROFIT_TREATMENTS)[number];

export const payoutReviews = pgTable(
  "payout_reviews",
  {
    id: uuid("id").primaryKey(),
    payoutId: uuid("payout_id")
      .notNull()
      .references(() => payoutRequests.id, { onDelete: "no action", onUpdate: "no action" }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    decision: text("decision").$type<PayoutReviewDecision>().notNull(),
    originalRequestedAmount: numeric("original_requested_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    eligibleAmountSnapshot: numeric("eligible_amount_snapshot", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    approvedAmount: numeric("approved_amount", { precision: 24, scale: 8, mode: "string" }),
    forfeitedAmount: numeric("forfeited_amount", { precision: 24, scale: 8, mode: "string" }),
    profitTreatment: text("profit_treatment").$type<PayoutProfitTreatment>(),
    internalReason: text("internal_reason").notNull(),
    customerSafeReason: text("customer_safe_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("payout_reviews_payout_created_idx").on(table.payoutId, table.createdAt.desc()),
    check(
      "payout_reviews_decision_check",
      sql`${table.decision} IN ('APPROVE_EXACT', 'APPROVE_REDUCED', 'REJECT_KEEP', 'REJECT_FORFEIT', 'CANCEL')`,
    ),
    check(
      "payout_reviews_profit_treatment_check",
      sql`${table.profitTreatment} IS NULL OR ${table.profitTreatment} IN ('KEEP', 'FORFEIT')`,
    ),
    check(
      "payout_reviews_original_requested_amount_check",
      sql`${table.originalRequestedAmount} > 0`,
    ),
    check(
      "payout_reviews_eligible_amount_snapshot_check",
      sql`${table.eligibleAmountSnapshot} >= 0`,
    ),
    check(
      "payout_reviews_approved_amount_check",
      sql`${table.approvedAmount} IS NULL OR ${table.approvedAmount} >= 0`,
    ),
    check(
      "payout_reviews_forfeited_amount_check",
      sql`${table.forfeitedAmount} IS NULL OR ${table.forfeitedAmount} >= 0`,
    ),
  ],
);

export type PayoutReview = typeof payoutReviews.$inferSelect;
export type NewPayoutReview = typeof payoutReviews.$inferInsert;
