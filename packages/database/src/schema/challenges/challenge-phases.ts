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
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { challenges } from "./challenges.js";

export const CHALLENGE_PHASE_STATUSES = [
  "PENDING",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;

export type ChallengePhaseStatus = (typeof CHALLENGE_PHASE_STATUSES)[number];

export const challengePhases = pgTable(
  "challenge_phases",
  {
    id: uuid("id").primaryKey(),
    challengeId: uuid("challenge_id")
      .notNull()
      .references(() => challenges.id, { onDelete: "no action", onUpdate: "no action" }),
    phaseNumber: smallint("phase_number").notNull(),
    ruleSnapshot: jsonb("rule_snapshot").notNull(),
    profitTargetPct: numeric("profit_target_pct", {
      precision: 12,
      scale: 8,
      mode: "string",
    }).notNull(),
    status: text("status").$type<ChallengePhaseStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    unique("challenge_phases_challenge_phase_unique").on(table.challengeId, table.phaseNumber),
    index("challenge_phases_challenge_phase_idx").on(table.challengeId, table.phaseNumber),
    check("challenge_phases_phase_number_check", sql`${table.phaseNumber} BETWEEN 1 AND 3`),
    check(
      "challenge_phases_status_check",
      sql`${table.status} IN ('PENDING', 'ACTIVE', 'PENDING_ADMIN_REVIEW', 'HELD', 'RESET_PENDING', 'PASSED', 'FAILED', 'EXPIRED')`,
    ),
  ],
);

export type ChallengePhase = typeof challengePhases.$inferSelect;
export type NewChallengePhase = typeof challengePhases.$inferInsert;
