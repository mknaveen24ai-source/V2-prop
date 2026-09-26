import { sql } from "drizzle-orm";
import { check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { payments } from "./payments.js";

export const paymentMismatchReviews = pgTable(
  "payment_mismatch_reviews",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "no action", onUpdate: "no action" }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    decision: text("decision").notNull(),
    reason: text("reason").notNull(),
    expectedAssetQuantity: numeric("expected_asset_quantity", {
      precision: 38,
      scale: 18,
      mode: "string",
    }),
    receivedAssetQuantity: numeric("received_asset_quantity", {
      precision: 38,
      scale: 18,
      mode: "string",
    }),
    asset: text("asset").notNull(),
    network: text("network"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("payment_mismatch_reviews_payment_created_idx").on(
      table.paymentId,
      table.createdAt.desc(),
    ),
    check(
      "payment_mismatch_reviews_expected_asset_quantity_check",
      sql`${table.expectedAssetQuantity} IS NULL OR ${table.expectedAssetQuantity} > 0`,
    ),
    check(
      "payment_mismatch_reviews_received_asset_quantity_check",
      sql`${table.receivedAssetQuantity} IS NULL OR ${table.receivedAssetQuantity} >= 0`,
    ),
    check("payment_mismatch_reviews_asset_check", sql`${table.asset} IN ('CRYPTO', 'BTC', 'USDT')`),
  ],
);

export type PaymentMismatchReview = typeof paymentMismatchReviews.$inferSelect;
export type NewPaymentMismatchReview = typeof paymentMismatchReviews.$inferInsert;
