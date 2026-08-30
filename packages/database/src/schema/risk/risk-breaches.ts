import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";

export const RISK_BREACH_PROFILE_TYPES = ["CHALLENGE", "FUNDED", "COMPETITION"] as const;
export const RISK_BREACH_STATUSES = ["CLAIMED", "PROCESSING", "FINALIZED", "CORRECTED"] as const;

export type RiskBreachProfileType = (typeof RISK_BREACH_PROFILE_TYPES)[number];
export type RiskBreachStatus = (typeof RISK_BREACH_STATUSES)[number];

export const riskBreaches = pgTable(
  "risk_breaches",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    lifecycleVersion: bigint("lifecycle_version", { mode: "bigint" }).notNull(),
    breachKey: text("breach_key").notNull(),
    profileType: text("profile_type").$type<RiskBreachProfileType>().notNull(),
    ruleType: text("rule_type").notNull(),
    threshold: numeric("threshold", { precision: 24, scale: 8, mode: "string" }),
    referenceValue: numeric("reference_value", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    observedBalance: numeric("observed_balance", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    observedEquity: numeric("observed_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    previousEquity: numeric("previous_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    evidence: jsonb("evidence").notNull(),
    status: text("status").$type<RiskBreachStatus>().notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull(),
    finalizedAt: timestamp("finalized_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("risk_breaches_breach_key_unique").on(table.breachKey),
    index("risk_breaches_account_detected_idx").on(table.tradingAccountId, table.detectedAt.desc()),
    index("risk_breaches_status_detected_idx").on(table.status, table.detectedAt.desc()),
    check("risk_breaches_lifecycle_version_check", sql`${table.lifecycleVersion} >= 1`),
    check(
      "risk_breaches_profile_type_check",
      sql`${table.profileType} IN ('CHALLENGE', 'FUNDED', 'COMPETITION')`,
    ),
    check(
      "risk_breaches_status_check",
      sql`${table.status} IN ('CLAIMED', 'PROCESSING', 'FINALIZED', 'CORRECTED')`,
    ),
  ],
);

export type RiskBreach = typeof riskBreaches.$inferSelect;
export type NewRiskBreach = typeof riskBreaches.$inferInsert;
