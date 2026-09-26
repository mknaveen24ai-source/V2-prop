import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { challengeProducts } from "../challenges/challenge-products.js";
import { challengeCheckoutItems } from "./challenge-checkout-items.js";
import { challengeOrders } from "./challenge-orders.js";

export const CHALLENGE_ORDER_ITEM_STATUSES = ["PENDING", "FULFILLED"] as const;
export type ChallengeOrderItemStatus = (typeof CHALLENGE_ORDER_ITEM_STATUSES)[number];

export const challengeOrderItems = pgTable(
  "challenge_order_items",
  {
    id: uuid("id").primaryKey(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => challengeOrders.id, { onDelete: "no action", onUpdate: "no action" }),
    checkoutItemId: uuid("checkout_item_id")
      .notNull()
      .references(() => challengeCheckoutItems.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    itemIndex: integer("item_index").notNull(),
    challengeProductId: uuid("challenge_product_id")
      .notNull()
      .references(() => challengeProducts.id, { onDelete: "no action", onUpdate: "no action" }),
    productSnapshot: jsonb("product_snapshot").notNull(),
    unitBaseAmount: numeric("unit_base_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    unitDiscountAmount: numeric("unit_discount_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    unitFinalAmount: numeric("unit_final_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    status: text("status").$type<ChallengeOrderItemStatus>().notNull(),
  },
  (table) => [
    unique("challenge_order_items_index_unique").on(table.orderId, table.itemIndex),
    index("challenge_order_items_order_status_idx").on(table.orderId, table.status),
    check("challenge_order_items_index_check", sql`${table.itemIndex} >= 1`),
    check(
      "challenge_order_items_amount_check",
      sql`${table.unitBaseAmount} >= 0 AND ${table.unitDiscountAmount} >= 0 AND ${table.unitFinalAmount} = ${table.unitBaseAmount} - ${table.unitDiscountAmount}`,
    ),
    check("challenge_order_items_status_check", sql`${table.status} IN ('PENDING','FULFILLED')`),
  ],
);

export type ChallengeOrderItem = typeof challengeOrderItems.$inferSelect;
export type NewChallengeOrderItem = typeof challengeOrderItems.$inferInsert;
