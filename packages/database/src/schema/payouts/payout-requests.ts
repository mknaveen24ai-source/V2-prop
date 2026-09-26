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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { fundedAccounts } from "../funded/funded-accounts.js";
import { scalingCycles } from "../funded/scaling-cycles.js";
import { users } from "../identity/users.js";
import { competitionPrizeAwards } from "../competitions/competitions.js";

export const PAYOUT_TYPES = [
  "FUNDED_NON_SCALING",
  "FUNDED_SCALING",
  "FUNDED_UNIVERSAL",
  "COMPETITION_PRIZE",
] as const;
export const PAYOUT_STATUSES = [
  "REQUESTED",
  "UNDER_REVIEW",
  "APPROVED",
  "PROCESSING",
  "PAID",
  "REJECTED",
  "CANCELLED",
] as const;
export const PAYOUT_ASSETS = ["BTC", "USDT"] as const;

export type PayoutType = (typeof PAYOUT_TYPES)[number];
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];
export type PayoutAsset = (typeof PAYOUT_ASSETS)[number];

export const payoutRequests = pgTable(
  "payout_requests",
  {
    id: uuid("id").primaryKey(),
    publicPayoutId: text("public_payout_id").notNull().unique(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    payoutType: text("payout_type").$type<PayoutType>().notNull(),
    fundedAccountId: uuid("funded_account_id").references(() => fundedAccounts.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    scalingCycleId: uuid("scaling_cycle_id").references(() => scalingCycles.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    competitionPrizeAwardId: uuid("competition_prize_award_id").references(
      () => competitionPrizeAwards.id,
      { onDelete: "no action", onUpdate: "no action" },
    ),
    requestedGrossAmount: numeric("requested_gross_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    eligibleGrossAmountSnapshot: numeric("eligible_gross_amount_snapshot", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    eligibilitySnapshot: jsonb("eligibility_snapshot").notNull(),
    reservedGrossAmount: numeric("reserved_gross_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    approvedGrossAmount: numeric("approved_gross_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    traderNetAmount: numeric("trader_net_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    firmShare: numeric("firm_share", { precision: 24, scale: 8, mode: "string" }),
    forfeitedAmount: numeric("forfeited_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    amountCurrency: text("amount_currency").notNull(),
    splitTraderPct: numeric("split_trader_pct", {
      precision: 12,
      scale: 8,
      mode: "string",
    }),
    splitFirmPct: numeric("split_firm_pct", { precision: 12, scale: 8, mode: "string" }),
    asset: text("asset").$type<PayoutAsset>().notNull(),
    network: text("network").notNull(),
    walletAddressEncrypted: text("wallet_address_encrypted").notNull(),
    walletNormalizedHash: text("wallet_normalized_hash").notNull(),
    status: text("status").$type<PayoutStatus>().notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull(),
    reviewStartedAt: timestamp("review_started_at", { withTimezone: true }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    processingAt: timestamp("processing_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    rejectedAt: timestamp("rejected_at", { withTimezone: true }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("payout_requests_active_funded_account_unique")
      .on(table.fundedAccountId)
      .where(
        sql`${table.payoutType} IN ('FUNDED_NON_SCALING', 'FUNDED_SCALING', 'FUNDED_UNIVERSAL') AND ${table.status} IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING')`,
      ),
    uniqueIndex("payout_requests_active_paid_scaling_cycle_unique")
      .on(table.scalingCycleId)
      .where(
        sql`${table.scalingCycleId} IS NOT NULL AND ${table.status} IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID')`,
      ),
    uniqueIndex("payout_requests_competition_prize_award_unique")
      .on(table.competitionPrizeAwardId)
      .where(sql`${table.competitionPrizeAwardId} IS NOT NULL`),
    index("payout_requests_user_requested_idx").on(table.userId, table.requestedAt.desc()),
    index("payout_requests_status_requested_idx").on(table.status, table.requestedAt),
    index("payout_requests_funded_requested_idx").on(
      table.fundedAccountId,
      table.requestedAt.desc(),
    ),
    index("payout_requests_scaling_cycle_idx").on(table.scalingCycleId),
    check(
      "payout_requests_payout_type_check",
      sql`${table.payoutType} IN ('FUNDED_NON_SCALING', 'FUNDED_SCALING', 'FUNDED_UNIVERSAL', 'COMPETITION_PRIZE')`,
    ),
    check(
      "payout_requests_relation_check",
      sql`(${table.payoutType} IN ('FUNDED_NON_SCALING', 'FUNDED_UNIVERSAL') AND ${table.fundedAccountId} IS NOT NULL AND ${table.scalingCycleId} IS NULL AND ${table.competitionPrizeAwardId} IS NULL) OR (${table.payoutType} = 'FUNDED_SCALING' AND ${table.fundedAccountId} IS NOT NULL AND ${table.scalingCycleId} IS NOT NULL AND ${table.competitionPrizeAwardId} IS NULL) OR (${table.payoutType} = 'COMPETITION_PRIZE' AND ${table.fundedAccountId} IS NULL AND ${table.scalingCycleId} IS NULL AND ${table.competitionPrizeAwardId} IS NOT NULL)`,
    ),
    check(
      "payout_requests_status_check",
      sql`${table.status} IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')`,
    ),
    check("payout_requests_amount_currency_check", sql`${table.amountCurrency} = 'USD'`),
    check("payout_requests_asset_check", sql`${table.asset} IN ('BTC', 'USDT')`),
    check("payout_requests_requested_gross_amount_check", sql`${table.requestedGrossAmount} > 0`),
    check(
      "payout_requests_eligible_gross_amount_snapshot_check",
      sql`${table.eligibleGrossAmountSnapshot} >= 0`,
    ),
    check(
      "payout_requests_requested_not_above_eligible_check",
      sql`${table.requestedGrossAmount} <= ${table.eligibleGrossAmountSnapshot}`,
    ),
    check(
      "payout_requests_reserved_gross_amount_check",
      sql`${table.reservedGrossAmount} >= 0 AND ${table.reservedGrossAmount} <= ${table.requestedGrossAmount}`,
    ),
    check(
      "payout_requests_approved_gross_amount_check",
      sql`${table.approvedGrossAmount} IS NULL OR (${table.approvedGrossAmount} >= 0 AND ${table.approvedGrossAmount} <= ${table.requestedGrossAmount} AND ${table.approvedGrossAmount} <= ${table.eligibleGrossAmountSnapshot})`,
    ),
    check(
      "payout_requests_trader_net_amount_check",
      sql`${table.traderNetAmount} IS NULL OR ${table.traderNetAmount} >= 0`,
    ),
    check(
      "payout_requests_firm_share_check",
      sql`${table.firmShare} IS NULL OR ${table.firmShare} >= 0`,
    ),
    check(
      "payout_requests_forfeited_amount_check",
      sql`${table.forfeitedAmount} >= 0 AND ${table.forfeitedAmount} <= ${table.requestedGrossAmount}`,
    ),
    check(
      "payout_requests_split_trader_pct_check",
      sql`${table.splitTraderPct} IS NULL OR ${table.splitTraderPct} BETWEEN 0 AND 100`,
    ),
    check(
      "payout_requests_split_firm_pct_check",
      sql`${table.splitFirmPct} IS NULL OR ${table.splitFirmPct} BETWEEN 0 AND 100`,
    ),
    check("payout_requests_version_check", sql`${table.version} >= 0`),
  ],
);

export type PayoutRequest = typeof payoutRequests.$inferSelect;
export type NewPayoutRequest = typeof payoutRequests.$inferInsert;
