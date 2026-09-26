import { sql } from "drizzle-orm";
import { bigint, check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { challenges } from "../challenges/challenges.js";
import { users } from "../identity/users.js";

export const FUNDED_MODES = ["NON_SCALING", "SCALING", "UNIVERSAL"] as const;
export const FUNDED_ACCOUNT_STATUSES = [
  "PENDING_MODE_SELECTION",
  "PENDING_ACTIVATION",
  "FUNDED_ACTIVATION_PENDING",
  "ACTIVE",
  "PAYOUT_LOCKED",
  "SCALING_REVIEW",
  "HELD",
  "FAILED",
  "RESET_PENDING",
  "CLOSED",
] as const;

export type FundedMode = (typeof FUNDED_MODES)[number];
export type FundedAccountStatus = (typeof FUNDED_ACCOUNT_STATUSES)[number];

export const fundedAccounts = pgTable(
  "funded_accounts",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    sourceChallengeId: uuid("source_challenge_id")
      .notNull()
      .unique()
      .references(() => challenges.id, { onDelete: "no action", onUpdate: "no action" }),
    publicAccountId: text("public_account_id").notNull().unique(),
    publicNumber: bigint("public_number", { mode: "bigint" }).notNull().unique(),
    mode: text("mode").$type<FundedMode>(),
    originalFundedSize: numeric("original_funded_size", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    currentFundedSize: numeric("current_funded_size", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    status: text("status").$type<FundedAccountStatus>().notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    lastClosedTradeAt: timestamp("last_closed_trade_at", { withTimezone: true }),
    inactivityDeadlineAt: timestamp("inactivity_deadline_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("funded_accounts_user_status_idx").on(table.userId, table.status),
    index("funded_accounts_mode_status_idx").on(table.mode, table.status),
    check("funded_accounts_public_number_check", sql`${table.publicNumber} > 0`),
    check("funded_accounts_original_funded_size_check", sql`${table.originalFundedSize} > 0`),
    check("funded_accounts_current_funded_size_check", sql`${table.currentFundedSize} > 0`),
    check("funded_accounts_version_check", sql`${table.version} >= 0`),
    check(
      "funded_accounts_mode_check",
      sql`${table.mode} IS NULL OR ${table.mode} IN ('NON_SCALING', 'SCALING', 'UNIVERSAL')`,
    ),
    check(
      "funded_accounts_status_check",
      sql`${table.status} IN ('PENDING_MODE_SELECTION', 'PENDING_ACTIVATION', 'FUNDED_ACTIVATION_PENDING', 'ACTIVE', 'PAYOUT_LOCKED', 'SCALING_REVIEW', 'HELD', 'FAILED', 'RESET_PENDING', 'CLOSED')`,
    ),
  ],
);

export type FundedAccount = typeof fundedAccounts.$inferSelect;
export type NewFundedAccount = typeof fundedAccounts.$inferInsert;
