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
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { payoutRequests } from "./payout-requests.js";

export const PAYOUT_PROVIDER_OUTCOME_STATES = [
  "CONFIRMED",
  "REJECTED",
  "UNKNOWN",
  "PENDING",
] as const;

export type PayoutProviderOutcomeState = (typeof PAYOUT_PROVIDER_OUTCOME_STATES)[number];

/** P-02 (D-44): the chain's verdict on the operator's claim. MATCHED and RECONCILIATION_MISMATCH
 * are final (migration 0055); the payout stays PAID either way. */
export const PAYOUT_RECONCILIATION_STATUSES = [
  "PENDING",
  "SOURCE_UNAVAILABLE",
  "MATCHED",
  "RECONCILIATION_MISMATCH",
] as const;

export type PayoutReconciliationStatus = (typeof PAYOUT_RECONCILIATION_STATUSES)[number];

export const payoutProviderTransfers = pgTable(
  "payout_provider_transfers",
  {
    id: uuid("id").primaryKey(),
    payoutId: uuid("payout_id")
      .notNull()
      .unique()
      .references(() => payoutRequests.id, { onDelete: "no action", onUpdate: "no action" }),
    provider: text("provider").notNull(),
    providerIdempotencyKey: text("provider_idempotency_key").notNull().unique(),
    providerReference: text("provider_reference"),
    status: text("status").notNull(),
    outcomeState: text("outcome_state").$type<PayoutProviderOutcomeState>().notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    assetQuantity: numeric("asset_quantity", { precision: 24, scale: 8, mode: "string" }).notNull(),
    asset: text("asset").notNull(),
    network: text("network").notNull(),
    networkFeeQuantity: numeric("network_fee_quantity", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    networkFeeAsset: text("network_fee_asset"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    /** The Admin who marked the payout paid. Not a foreign key (like payout_status_events.actor_id). */
    markedPaidByAdminId: uuid("marked_paid_by_admin_id"),
    /** D-48: BTC/USD rate the admin used when recording a BTC quantity (evidence only). */
    btcUsdRate: numeric("btc_usd_rate", { precision: 24, scale: 8, mode: "string" }),
    reconciliationStatus: text("reconciliation_status")
      .$type<PayoutReconciliationStatus>()
      .default("PENDING")
      .notNull(),
    reconciliationEvidence: jsonb("reconciliation_evidence")
      .default(sql`'{}'::jsonb`)
      .notNull(),
    reconciliationAttempts: integer("reconciliation_attempts").default(0).notNull(),
    reconciliationNextAttemptAt: timestamp("reconciliation_next_attempt_at", {
      withTimezone: true,
    }),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("payout_provider_transfers_outcome_reconcile_idx").on(
      table.outcomeState,
      table.lastReconciledAt,
    ),
    // One on-chain transaction settles at most one payout: per network, case-insensitive (0055).
    uniqueIndex("payout_provider_transfers_network_reference_unique")
      .on(table.network, sql`lower(${table.providerReference})`)
      .where(sql`${table.providerReference} IS NOT NULL`),
    check("payout_provider_transfers_asset_quantity_check", sql`${table.assetQuantity} > 0`),
    check("payout_provider_transfers_asset_check", sql`${table.asset} IN ('BTC', 'USDT')`),
    check(
      "payout_provider_transfers_outcome_state_check",
      sql`${table.outcomeState} IN ('CONFIRMED', 'REJECTED', 'UNKNOWN', 'PENDING')`,
    ),
    check(
      "payout_provider_transfers_network_fee_quantity_check",
      sql`${table.networkFeeQuantity} IS NULL OR ${table.networkFeeQuantity} >= 0`,
    ),
    check(
      "payout_provider_transfers_network_fee_asset_check",
      sql`${table.networkFeeAsset} IS NULL OR ${table.networkFeeAsset} IN ('BTC', 'USDT')`,
    ),
    check(
      "payout_provider_transfers_network_fee_pair_check",
      sql`(${table.networkFeeQuantity} IS NULL AND ${table.networkFeeAsset} IS NULL) OR (${table.networkFeeQuantity} IS NOT NULL AND ${table.networkFeeAsset} IS NOT NULL)`,
    ),
    check("payout_provider_transfers_version_check", sql`${table.version} >= 0`),
    check(
      "payout_provider_transfers_btc_usd_rate_check",
      sql`${table.btcUsdRate} IS NULL OR (${table.btcUsdRate} > 0 AND ${table.asset} = 'BTC')`,
    ),
    check(
      "payout_provider_transfers_reconciliation_status_check",
      sql`${table.reconciliationStatus} IN ('PENDING', 'MATCHED', 'RECONCILIATION_MISMATCH', 'SOURCE_UNAVAILABLE')`,
    ),
    check(
      "payout_provider_transfers_reconciliation_evidence_check",
      sql`jsonb_typeof(${table.reconciliationEvidence}) = 'object'`,
    ),
    check(
      "payout_provider_transfers_reconciliation_attempts_check",
      sql`${table.reconciliationAttempts} >= 0`,
    ),
    check(
      "payout_provider_transfers_reconciliation_final_check",
      sql`(${table.reconciliationStatus} IN ('MATCHED', 'RECONCILIATION_MISMATCH')) = (${table.reconciledAt} IS NOT NULL) AND (${table.reconciliationStatus} NOT IN ('MATCHED', 'RECONCILIATION_MISMATCH') OR ${table.reconciliationNextAttemptAt} IS NULL)`,
    ),
  ],
);

export type PayoutProviderTransfer = typeof payoutProviderTransfers.$inferSelect;
export type NewPayoutProviderTransfer = typeof payoutProviderTransfers.$inferInsert;
