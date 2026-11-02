import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { challenges } from "../challenges/challenges.js";
import { fundedAccounts } from "../funded/funded-accounts.js";

export const ACCOUNT_LIFECYCLE_SCOPES = ["EVALUATION", "FUNDED"] as const;
export const ACCOUNT_LIFECYCLE_STATES = [
  "PENDING_ACTIVATION",
  "OPEN",
  "COMPLETED",
  "PERMANENTLY_CLOSED",
] as const;
export const ACCOUNT_LIFECYCLE_TERMINAL_REASONS = [
  "INACTIVITY",
  "UNPAID_EXPIRY",
  "RISK_BREACH",
] as const;
export type AccountLifecycleScope = (typeof ACCOUNT_LIFECYCLE_SCOPES)[number];
export type AccountLifecycleState = (typeof ACCOUNT_LIFECYCLE_STATES)[number];
export type AccountLifecycleTerminalReason = (typeof ACCOUNT_LIFECYCLE_TERMINAL_REASONS)[number];

/** Canonical lifecycle authority (migration 0061). One row per evaluation journey or funded account.
 * Holds no subscription expiry (spec 8.1). Trigger-owned: created_at, updated_at, terminal_recorded_at.
 * Multi-column state CHECKs and the guard triggers exist in the migration only. */
export const accountLifecycles = pgTable(
  "account_lifecycles",
  {
    id: uuid("id").primaryKey(),
    scope: text("scope").$type<AccountLifecycleScope>().notNull(),
    challengeId: uuid("challenge_id").references(() => challenges.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    fundedAccountId: uuid("funded_account_id").references(() => fundedAccounts.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    state: text("state").$type<AccountLifecycleState>().notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    lastQualifyingActivityAt: timestamp("last_qualifying_activity_at", { withTimezone: true }),
    // FK account_lifecycles_last_activity_event_id_fk -> account_activity_events(id) exists in SQL;
    // it is omitted here to avoid a schema-file import cycle (DD-25).
    lastQualifyingActivityEventId: uuid("last_qualifying_activity_event_id"),
    inactivityDeadlineAt: timestamp("inactivity_deadline_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    terminalEffectiveAt: timestamp("terminal_effective_at", { withTimezone: true }),
    terminalRecordedAt: timestamp("terminal_recorded_at", { withTimezone: true }),
    terminalReasons: text("terminal_reasons").$type<AccountLifecycleTerminalReason>().array(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    unique("account_lifecycles_challenge_unique").on(t.challengeId),
    unique("account_lifecycles_funded_account_unique").on(t.fundedAccountId),
    index("account_lifecycles_inactivity_due_idx")
      .on(t.inactivityDeadlineAt, t.id)
      .where(sql`${t.state} = 'OPEN'`),
    check("account_lifecycles_scope_check", sql`${t.scope} IN ('EVALUATION', 'FUNDED')`),
    check(
      "account_lifecycles_state_check",
      sql`${t.state} IN ('PENDING_ACTIVATION', 'OPEN', 'COMPLETED', 'PERMANENTLY_CLOSED')`,
    ),
    check("account_lifecycles_version_check", sql`${t.version} >= 0`),
  ],
);
export type AccountLifecycle = typeof accountLifecycles.$inferSelect;
export type NewAccountLifecycle = typeof accountLifecycles.$inferInsert;
