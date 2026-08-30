import { index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";

export const riskWarnings = pgTable(
  "risk_warnings",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    warningType: text("warning_type").notNull(),
    warningKey: text("warning_key").notNull(),
    evidence: jsonb("evidence").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    clearedAt: timestamp("cleared_at", { withTimezone: true }),
  },
  (table) => [
    unique("risk_warnings_warning_key_unique").on(table.warningKey),
    index("risk_warnings_account_occurred_idx").on(table.tradingAccountId, table.occurredAt.desc()),
  ],
);

export type RiskWarning = typeof riskWarnings.$inferSelect;
export type NewRiskWarning = typeof riskWarnings.$inferInsert;
