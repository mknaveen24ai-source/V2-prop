import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "./trading-accounts.js";

export const BALANCE_MUTATION_SOURCE_TYPES = [
  "INITIAL_ACCOUNT",
  "TRADE_SETTLEMENT",
  "ADMIN_BALANCE_ADJUSTMENT",
  "FUNDED_PAYOUT",
  "CHALLENGE_BREACH_FINALIZATION",
  "COMPETITION_BREACH_FINALIZATION",
] as const;
export type BalanceMutationSourceType = (typeof BALANCE_MUTATION_SOURCE_TYPES)[number];

// This is transition evidence for simulated closed balances, not a second cash ledger.
// INSERT is trigger-owned; ordinary INSERT/UPDATE/DELETE are rejected by migration 0035.
export const balanceMutations = pgTable(
  "balance_mutations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull(),
    sourceType: text("source_type").$type<BalanceMutationSourceType>().notNull(),
    sourceEventId: uuid("source_event_id").notNull(),
    beforeBalance: numeric("before_balance", { precision: 24, scale: 8, mode: "string" }).notNull(),
    delta: numeric("delta", { precision: 24, scale: 8, mode: "string" }).notNull(),
    afterBalance: numeric("after_balance", { precision: 24, scale: 8, mode: "string" }).notNull(),
    historyStatus: text("history_status").$type<"ANCHORED" | "LEGACY_UNANCHORED">().notNull(),
    // Diagnostic observation time only. It does not order commits or prove midnight state.
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (table) => [
    unique("balance_mutations_account_version_unique").on(
      table.tradingAccountId,
      table.balanceVersion,
    ),
    unique("balance_mutations_account_source_unique").on(
      table.tradingAccountId,
      table.sourceType,
      table.sourceEventId,
    ),
    check(
      "balance_mutations_reconciliation_check",
      sql`${table.beforeBalance} + ${table.delta} = ${table.afterBalance}`,
    ),
    check(
      "balance_mutations_history_status_check",
      sql`${table.historyStatus} IN ('ANCHORED', 'LEGACY_UNANCHORED')`,
    ),
    check(
      "balance_mutations_source_type_check",
      sql`${table.sourceType} IN ('INITIAL_ACCOUNT', 'TRADE_SETTLEMENT', 'ADMIN_BALANCE_ADJUSTMENT', 'FUNDED_PAYOUT', 'CHALLENGE_BREACH_FINALIZATION', 'COMPETITION_BREACH_FINALIZATION')`,
    ),
    check(
      "balance_mutations_kind_check",
      sql`(${table.sourceType} = 'INITIAL_ACCOUNT' AND ${table.balanceVersion} = 0 AND ${table.beforeBalance} = 0 AND ${table.historyStatus} = 'ANCHORED' AND ${table.sourceEventId} = ${table.tradingAccountId}) OR (${table.sourceType} <> 'INITIAL_ACCOUNT' AND ${table.balanceVersion} > 0 AND ${table.delta} <> 0)`,
    ),
  ],
);
