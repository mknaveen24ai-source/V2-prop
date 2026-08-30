import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { challengePhases } from "./challenge-phases.js";

export const CHALLENGE_PHASE_ATTEMPT_STATUSES = [
  "PENDING",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;

export type ChallengePhaseAttemptStatus = (typeof CHALLENGE_PHASE_ATTEMPT_STATUSES)[number];

export const challengePhaseAttempts = pgTable(
  "challenge_phase_attempts",
  {
    id: uuid("id").primaryKey(),
    challengePhaseId: uuid("challenge_phase_id")
      .notNull()
      .references(() => challengePhases.id, { onDelete: "no action", onUpdate: "no action" }),
    attemptNumber: integer("attempt_number").notNull(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" })
      .unique(),
    publicAccountId: text("public_account_id").notNull().unique(),
    basePublicNumber: bigint("base_public_number", { mode: "bigint" }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    status: text("status").$type<ChallengePhaseAttemptStatus>().notNull(),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("challenge_phase_attempts_phase_attempt_unique").on(
      table.challengePhaseId,
      table.attemptNumber,
    ),
    index("challenge_phase_attempts_status_deadline_idx").on(table.status, table.deadlineAt),
    check("challenge_phase_attempts_attempt_number_check", sql`${table.attemptNumber} >= 1`),
    check("challenge_phase_attempts_base_public_number_check", sql`${table.basePublicNumber} > 0`),
    check(
      "challenge_phase_attempts_status_check",
      sql`${table.status} IN ('PENDING', 'ACTIVE', 'PENDING_ADMIN_REVIEW', 'HELD', 'RESET_PENDING', 'PASSED', 'FAILED', 'EXPIRED')`,
    ),
    check("challenge_phase_attempts_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengePhaseAttempt = typeof challengePhaseAttempts.$inferSelect;
export type NewChallengePhaseAttempt = typeof challengePhaseAttempts.$inferInsert;
