import { jsonb, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { challengePhaseAttempts } from "./challenge-phase-attempts.js";

export const challengeReviewRequests = pgTable("challenge_review_requests", {
  challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
    .primaryKey()
    .references(() => challengePhaseAttempts.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
  eligibilitySnapshot: jsonb("eligibility_snapshot").notNull(),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
});

export type ChallengeReviewRequest = typeof challengeReviewRequests.$inferSelect;
export type NewChallengeReviewRequest = typeof challengeReviewRequests.$inferInsert;
