import { sql } from "drizzle-orm";
import {
  check,
  bigint,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { riskBoundaryCaptures } from "./account-day-authorities.js";

export const DAILY_RISK_REFERENCE_SOURCES = [
  "STARTING_BALANCE",
  "EOD_MAX",
  "BROKER_DAY_START_BALANCE",
] as const;

export type DailyRiskReferenceSource = (typeof DAILY_RISK_REFERENCE_SOURCES)[number];

export const dailyRiskStates = pgTable(
  "daily_risk_states",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    brokerTradingDay: date("broker_trading_day").notNull(),
    referenceBalance: numeric("reference_balance", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    referenceEquity: numeric("reference_equity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    dailyReference: numeric("daily_reference", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    dailyFloor: numeric("daily_floor", { precision: 24, scale: 8, mode: "string" }).notNull(),
    referenceSource: text("reference_source").$type<DailyRiskReferenceSource>().notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
    ruleSnapshotVersion: integer("rule_snapshot_version").notNull(),
    provenance: text("provenance").default("LEGACY_UNVERIFIED").notNull(),
    balanceVersion: bigint("balance_version", { mode: "bigint" }),
    boundaryCaptureId: uuid("boundary_capture_id").references(() => riskBoundaryCaptures.id),
    equityEvidence: text("equity_evidence").default("UNAVAILABLE").notNull(),
    quoteEvidence: jsonb("quote_evidence"),
  },
  (table) => [
    unique("daily_risk_states_account_broker_day_unique").on(
      table.tradingAccountId,
      table.brokerTradingDay,
    ),
    check(
      "daily_risk_states_reference_source_check",
      sql`${table.referenceSource} IN ('STARTING_BALANCE', 'EOD_MAX', 'BROKER_DAY_START_BALANCE')`,
    ),
    check("daily_risk_states_rule_snapshot_version_check", sql`${table.ruleSnapshotVersion} >= 1`),
    check(
      "daily_risk_states_provenance_check",
      sql`${table.provenance} IN ('LEGACY_UNVERIFIED','PROVISIONING_VERIFIED','UTC_FENCE_VERIFIED')`,
    ),
    check(
      "daily_risk_states_evidence_check",
      sql`(${table.provenance} = 'LEGACY_UNVERIFIED' AND ${table.balanceVersion} IS NULL AND ${table.boundaryCaptureId} IS NULL AND ${table.equityEvidence} = 'UNAVAILABLE' AND ${table.quoteEvidence} IS NULL) OR (${table.provenance} <> 'LEGACY_UNVERIFIED' AND ${table.balanceVersion} IS NOT NULL AND ${table.balanceVersion} >= 0 AND ${table.referenceBalance} <> 'NaN'::numeric AND ${table.referenceEquity} IS NOT NULL AND ${table.referenceEquity} <> 'NaN'::numeric AND ${table.dailyReference} <> 'NaN'::numeric AND ${table.dailyFloor} <> 'NaN'::numeric AND ((${table.provenance} = 'PROVISIONING_VERIFIED' AND ${table.balanceVersion} = 0 AND ${table.boundaryCaptureId} IS NULL) OR (${table.provenance} = 'UTC_FENCE_VERIFIED' AND ${table.boundaryCaptureId} IS NOT NULL)) AND ((${table.equityEvidence} = 'VERIFIED_FLAT' AND ${table.referenceEquity} = ${table.referenceBalance} AND ${table.quoteEvidence} IS NULL) OR (${table.equityEvidence} = 'VERIFIED_MARKET' AND ${table.referenceEquity} IS NOT NULL AND ${table.quoteEvidence} IS NOT NULL AND ${table.provenance} = 'UTC_FENCE_VERIFIED')))`,
    ),
  ],
);

export type DailyRiskState = typeof dailyRiskStates.$inferSelect;
export type NewDailyRiskState = typeof dailyRiskStates.$inferInsert;
