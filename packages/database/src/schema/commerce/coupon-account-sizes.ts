import { sql } from "drizzle-orm";
import { check, numeric, pgTable, primaryKey, uuid } from "drizzle-orm/pg-core";
import { coupons } from "./coupons.js";

export const couponAccountSizes = pgTable(
  "coupon_account_sizes",
  {
    couponId: uuid("coupon_id")
      .notNull()
      .references(() => coupons.id, { onDelete: "no action", onUpdate: "no action" }),
    accountSize: numeric("account_size", { precision: 24, scale: 8, mode: "string" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.couponId, table.accountSize] }),
    check(
      "coupon_account_sizes_account_size_check",
      sql`${table.accountSize} IN (1000, 2000, 4000, 5000, 8000, 10000, 16000, 32000, 25000, 50000, 100000, 200000, 64000, 128000, 256000, 512000)`,
    ),
  ],
);

export type CouponAccountSize = typeof couponAccountSizes.$inferSelect;
export type NewCouponAccountSize = typeof couponAccountSizes.$inferInsert;
