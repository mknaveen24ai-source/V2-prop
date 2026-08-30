import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { challengePhaseAttempts } from "./challenge-phase-attempts.js";

export const CHALLENGE_REVIEW_DECISIONS = ["APPROVE", "HOLD", "REJECT"] as const;

export type ChallengeReviewDecision = (typeof CHALLENGE_REVIEW_DECISIONS)[number];

export const challengeReviews = pgTable(
  "challenge_reviews",
  {
    id: uuid("id").primaryKey(),
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .notNull()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    decision: text("decision").$type<ChallengeReviewDecision>().notNull(),
    reason: text("reason").notNull(),
    notes: text("notes"),
    eligibilitySnapshot: jsonb("eligibility_snapshot").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("challenge_reviews_attempt_created_idx").on(
      table.challengePhaseAttemptId,
      table.createdAt.desc(),
    ),
    check(
      "challenge_reviews_decision_check",
      sql`${table.decision} IN ('APPROVE', 'HOLD', 'REJECT')`,
    ),
  ],
);

export type ChallengeReview = typeof challengeReviews.$inferSelect;
export type NewChallengeReview = typeof challengeReviews.$inferInsert;
