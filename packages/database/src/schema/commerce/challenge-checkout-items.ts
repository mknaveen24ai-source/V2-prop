import { sql } from "drizzle-orm";
import { check, index, integer, jsonb, numeric, pgTable, unique, uuid } from "drizzle-orm/pg-core";
import { challengeProducts } from "../challenges/challenge-products.js";
import { challengeCheckouts } from "./challenge-checkouts.js";

export const challengeCheckoutItems = pgTable(
  "challenge_checkout_items",
  {
    id: uuid("id").primaryKey(),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => challengeCheckouts.id, { onDelete: "no action", onUpdate: "no action" }),
    lineIndex: integer("line_index").notNull(),
    challengeProductId: uuid("challenge_product_id")
      .notNull()
      .references(() => challengeProducts.id, { onDelete: "no action", onUpdate: "no action" }),
    productSnapshot: jsonb("product_snapshot").notNull(),
    quantity: integer("quantity").notNull(),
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
    lineBaseAmount: numeric("line_base_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    lineDiscountAmount: numeric("line_discount_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    lineFinalAmount: numeric("line_final_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
  },
  (table) => [
    unique("challenge_checkout_items_line_unique").on(table.checkoutId, table.lineIndex),
    unique("challenge_checkout_items_product_unique").on(
      table.checkoutId,
      table.challengeProductId,
    ),
    index("challenge_checkout_items_checkout_idx").on(table.checkoutId),
    check("challenge_checkout_items_line_index_check", sql`${table.lineIndex} >= 1`),
    check("challenge_checkout_items_quantity_check", sql`${table.quantity} BETWEEN 1 AND 10`),
    check(
      "challenge_checkout_items_unit_amount_check",
      sql`${table.unitBaseAmount} >= 0 AND ${table.unitDiscountAmount} >= 0 AND ${table.unitFinalAmount} = ${table.unitBaseAmount} - ${table.unitDiscountAmount}`,
    ),
    check(
      "challenge_checkout_items_line_amount_check",
      sql`${table.lineBaseAmount} = ${table.unitBaseAmount} * ${table.quantity} AND ${table.lineDiscountAmount} = ${table.unitDiscountAmount} * ${table.quantity} AND ${table.lineFinalAmount} = ${table.unitFinalAmount} * ${table.quantity}`,
    ),
  ],
);

export type ChallengeCheckoutItem = typeof challengeCheckoutItems.$inferSelect;
export type NewChallengeCheckoutItem = typeof challengeCheckoutItems.$inferInsert;
