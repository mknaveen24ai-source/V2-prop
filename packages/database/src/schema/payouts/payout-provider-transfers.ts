import { sql } from "drizzle-orm";
import { bigint, check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { payoutRequests } from "./payout-requests.js";

export const PAYOUT_PROVIDER_OUTCOME_STATES = [
  "CONFIRMED",
  "REJECTED",
  "UNKNOWN",
  "PENDING",
] as const;

export type PayoutProviderOutcomeState = (typeof PAYOUT_PROVIDER_OUTCOME_STATES)[number];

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
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("payout_provider_transfers_outcome_reconcile_idx").on(
      table.outcomeState,
      table.lastReconciledAt,
    ),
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
  ],
);

export type PayoutProviderTransfer = typeof payoutProviderTransfers.$inferSelect;
export type NewPayoutProviderTransfer = typeof payoutProviderTransfers.$inferInsert;
