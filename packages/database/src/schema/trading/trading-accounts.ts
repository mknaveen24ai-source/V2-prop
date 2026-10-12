import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";

export const TRADING_ACCOUNT_PURPOSES = ["CHALLENGE", "FUNDED", "COMPETITION"] as const;
export const TRADING_ACCOUNT_STATUSES = [
  "PENDING",
  "ACTIVE",
  "LOCKED",
  "BREACH_PROCESSING",
  "FAILED",
  "CLOSED",
  "ARCHIVED",
] as const;

export type TradingAccountPurpose = (typeof TRADING_ACCOUNT_PURPOSES)[number];
export type TradingAccountStatus = (typeof TRADING_ACCOUNT_STATUSES)[number];

export const tradingAccounts = pgTable(
  "trading_accounts",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    publicAccountId: text("public_account_id").notNull().unique(),
    purpose: text("purpose").$type<TradingAccountPurpose>().notNull(),
    currency: text("currency").notNull(),
    startingBalance: numeric("starting_balance", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    balance: numeric("balance", { precision: 24, scale: 8, mode: "string" }).notNull(),
    // Maintained only by the balance-evidence row trigger, independently of version.
    balanceVersion: bigint("balance_version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    balanceHistoryStatus: text("balance_history_status")
      .$type<"ANCHORED" | "LEGACY_UNANCHORED">()
      .default("ANCHORED")
      .notNull(),
    equitySnapshot: numeric("equity_snapshot", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    floatingPnlSnapshot: numeric("floating_pnl_snapshot", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    realizedPnlSnapshot: numeric("realized_pnl_snapshot", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    usedMarginSnapshot: numeric("used_margin_snapshot", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    status: text("status").$type<TradingAccountStatus>().notNull(),
    lockReason: text("lock_reason"),
    ruleSnapshot: jsonb("rule_snapshot").notNull(),
    ruleSnapshotVersion: integer("rule_snapshot_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    activatedAt: timestamp("activated_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("trading_accounts_user_status_idx").on(table.userId, table.status),
    index("trading_accounts_purpose_status_idx").on(table.purpose, table.status),
    index("trading_accounts_status_updated_at_idx").on(table.status, table.updatedAt),
    check(
      "trading_accounts_purpose_check",
      sql`${table.purpose} IN ('CHALLENGE', 'FUNDED', 'COMPETITION')`,
    ),
    check("trading_accounts_currency_check", sql`${table.currency} = 'USD'`),
    check("trading_accounts_starting_balance_check", sql`${table.startingBalance} > 0`),
    check("trading_accounts_used_margin_snapshot_check", sql`${table.usedMarginSnapshot} >= 0`),
    check(
      "trading_accounts_status_check",
      sql`${table.status} IN ('PENDING', 'ACTIVE', 'LOCKED', 'BREACH_PROCESSING', 'FAILED', 'CLOSED', 'ARCHIVED')`,
    ),
    check("trading_accounts_rule_snapshot_version_check", sql`${table.ruleSnapshotVersion} >= 1`),
    check("trading_accounts_version_check", sql`${table.version} >= 0`),
    check("trading_accounts_balance_version_check", sql`${table.balanceVersion} >= 0`),
    check(
      "trading_accounts_balance_history_status_check",
      sql`${table.balanceHistoryStatus} IN ('ANCHORED', 'LEGACY_UNANCHORED')`,
    ),
  ],
);

export type TradingAccount = typeof tradingAccounts.$inferSelect;
export type NewTradingAccount = typeof tradingAccounts.$inferInsert;
