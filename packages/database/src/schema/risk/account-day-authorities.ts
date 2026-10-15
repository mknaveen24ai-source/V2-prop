import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";

/** Serialization is per trading account. These are cutover records, not a second ledger. */
export const accountDayAuthorities = pgTable(
  "account_day_authorities",
  {
    tradingAccountId: uuid("trading_account_id")
      .primaryKey()
      .references(() => tradingAccounts.id),
    startingDay: date("starting_day"),
    effectiveDay: date("effective_day"),
    status: text("status").notNull(),
    exposureVersion: bigint("exposure_version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    provisioningBalance: numeric("provisioning_balance", { precision: 24, scale: 8 }),
    provisionedAt: timestamp("provisioned_at", { withTimezone: true }),
    fenceId: uuid("fence_id"),
    fenceBoundary: timestamp("fence_boundary", { withTimezone: true }),
    fenceTransaction: text("fence_transaction"),
    witnessedAt: timestamp("witnessed_at", { withTimezone: true }),
    witnessTransaction: text("witness_transaction"),
    frozenBalanceVersion: bigint("frozen_balance_version", { mode: "bigint" }),
    frozenExposureVersion: bigint("frozen_exposure_version", { mode: "bigint" }),
    frozenBalance: numeric("frozen_balance", { precision: 24, scale: 8 }),
    frozenExposure: jsonb("frozen_exposure"),
    frozenRules: jsonb("frozen_rules"),
    blockedReason: text("blocked_reason"),
    diagnostic: jsonb("diagnostic").default({}).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("account_day_authorities_status_check", sql`${t.status} IN ('OPEN','FROZEN','BLOCKED')`),
    check("account_day_authorities_exposure_version_check", sql`${t.exposureVersion} >= 0`),
    check(
      "account_day_authorities_blocked_check",
      sql`${t.status} <> 'BLOCKED' OR ${t.blockedReason} IS NOT NULL`,
    ),
    check(
      "account_day_authorities_witness_check",
      sql`${t.witnessedAt} IS NULL OR (${t.fenceId} IS NOT NULL AND ${t.fenceBoundary} IS NOT NULL AND ${t.fenceTransaction} IS NOT NULL AND ${t.witnessTransaction} IS NOT NULL AND ${t.witnessedAt} < ${t.fenceBoundary} AND ${t.fenceTransaction} <> ${t.witnessTransaction})`,
    ),
  ],
);

export const riskBoundaryCaptures = pgTable(
  "risk_boundary_captures",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id),
    tradingDay: date("trading_day").notNull(),
    boundaryAt: timestamp("boundary_at", { withTimezone: true }).notNull(),
    fenceId: uuid("fence_id").notNull(),
    witnessedAt: timestamp("witnessed_at", { withTimezone: true }).notNull(),
    fenceTransaction: text("fence_transaction").notNull(),
    witnessTransaction: text("witness_transaction").notNull(),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull(),
    exposureVersion: bigint("exposure_version", { mode: "bigint" }).notNull(),
    closedBalance: numeric("closed_balance", { precision: 24, scale: 8 }).notNull(),
    exposure: jsonb("exposure").notNull(),
    rules: jsonb("rules").notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("risk_boundary_captures_account_day_unique").on(t.tradingAccountId, t.tradingDay),
    check(
      "risk_boundary_captures_utc_check",
      sql`${t.boundaryAt} = (${t.tradingDay}::timestamp AT TIME ZONE 'UTC') AND ${t.witnessedAt} < ${t.boundaryAt} AND ${t.capturedAt} >= ${t.boundaryAt} AND ${t.fenceTransaction} <> ${t.witnessTransaction}`,
    ),
    check(
      "risk_boundary_captures_version_check",
      sql`${t.balanceVersion} >= 0 AND ${t.exposureVersion} >= 0`,
    ),
  ],
);

/** Only quality-accepted, genuine pre-boundary provider observations enter this immutable evidence. */
export const riskBoundaryQuotes = pgTable(
  "risk_boundary_quotes",
  {
    id: uuid("id").primaryKey(),
    boundaryAt: timestamp("boundary_at", { withTimezone: true }).notNull(),
    symbol: text("symbol").notNull(),
    bid: numeric("bid", { precision: 24, scale: 8 }).notNull(),
    ask: numeric("ask", { precision: 24, scale: 8 }).notNull(),
    provider: text("provider").notNull(),
    feedInstanceId: text("feed_instance_id").notNull(),
    providerTimestamp: timestamp("provider_timestamp", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull(),
    conflicted: boolean("conflicted").default(false).notNull(),
  },
  (t) => [
    unique("risk_boundary_quotes_boundary_symbol_timestamp_unique").on(
      t.boundaryAt,
      t.symbol,
      t.providerTimestamp,
    ),
    check(
      "risk_boundary_quotes_window_check",
      sql`${t.providerTimestamp} BETWEEN ${t.boundaryAt}-interval '30 seconds' AND ${t.boundaryAt} AND ${t.boundaryAt} = date_trunc('day', ${t.boundaryAt} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AND ${t.bid} <> 'NaN'::numeric AND ${t.ask} <> 'NaN'::numeric AND ${t.bid} > 0 AND ${t.ask} >= ${t.bid} AND ${t.acceptedAt} >= ${t.providerTimestamp} AND ${t.receivedAt} >= ${t.providerTimestamp} AND ${t.receivedAt} <= ${t.acceptedAt}`,
    ),
  ],
);
