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
import { challengeProducts } from "../challenges/challenge-products.js";
import { users } from "../identity/users.js";
import { challengeInventoryReservations } from "./challenge-inventory-reservations.js";
import type { CodeApplicationType } from "./challenge-orders.js";

export const CHALLENGE_CHECKOUT_STATUSES = [
  "AWAITING_PAYMENT",
  "COMPLETED",
  "CANCELLED",
  "EXPIRED",
  "MANUAL_REVIEW",
  "REFUNDED",
] as const;
export type ChallengeCheckoutStatus = (typeof CHALLENGE_CHECKOUT_STATUSES)[number];

export const challengeCheckouts = pgTable(
  "challenge_checkouts",
  {
    id: uuid("id").primaryKey(),
    publicCheckoutId: text("public_checkout_id").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    challengeProductId: uuid("challenge_product_id")
      .notNull()
      .references(() => challengeProducts.id),
    inventoryReservationId: uuid("inventory_reservation_id").references(
      () => challengeInventoryReservations.id,
      { onDelete: "no action", onUpdate: "no action" },
    ),
    checkoutKind: text("checkout_kind").$type<"SINGLE" | "BUNDLE">().default("SINGLE").notNull(),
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
    totalBaseAmount: numeric("total_base_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    totalDiscountAmount: numeric("total_discount_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    totalFinalAmount: numeric("total_final_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    currency: text("currency").notNull(),
    codeApplicationType: text("code_application_type").$type<CodeApplicationType>().notNull(),
    status: text("status").$type<ChallengeCheckoutStatus>().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("challenge_checkouts_user_idempotency_unique").on(
      table.userId,
      table.idempotencyKey,
    ),
    index("challenge_checkouts_user_status_idx").on(table.userId, table.status),
    check("challenge_checkouts_quantity_check", sql`${table.quantity} BETWEEN 1 AND 10`),
    check("challenge_checkouts_unit_base_amount_check", sql`${table.unitBaseAmount} >= 0`),
    check(
      "challenge_checkouts_unit_discount_amount_check",
      sql`${table.unitDiscountAmount} >= 0 AND ${table.unitDiscountAmount} <= ${table.unitBaseAmount}`,
    ),
    check(
      "challenge_checkouts_unit_amount_equation_check",
      sql`${table.unitFinalAmount} = ${table.unitBaseAmount} - ${table.unitDiscountAmount}`,
    ),
    check(
      "challenge_checkouts_total_amounts_check",
      sql`(${table.checkoutKind}='SINGLE' AND ${table.totalBaseAmount} = ${table.unitBaseAmount} * ${table.quantity} AND ${table.totalDiscountAmount} = ${table.unitDiscountAmount} * ${table.quantity} AND ${table.totalFinalAmount} = ${table.unitFinalAmount} * ${table.quantity}) OR (${table.checkoutKind}='BUNDLE' AND ${table.totalBaseAmount} >= 0 AND ${table.totalDiscountAmount} >= 0 AND ${table.totalFinalAmount} = ${table.totalBaseAmount} - ${table.totalDiscountAmount})`,
    ),
    check("challenge_checkouts_currency_check", sql`${table.currency} = 'USD'`),
    check(
      "challenge_checkouts_code_application_type_check",
      sql`${table.codeApplicationType} IN ('NONE', 'COUPON', 'AFFILIATE')`,
    ),
    check(
      "challenge_checkouts_status_check",
      sql`${table.status} IN ('AWAITING_PAYMENT', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'MANUAL_REVIEW', 'REFUNDED')`,
    ),
    check("challenge_checkouts_kind_check", sql`${table.checkoutKind} IN ('SINGLE','BUNDLE')`),
    check("challenge_checkouts_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengeCheckout = typeof challengeCheckouts.$inferSelect;
export type NewChallengeCheckout = typeof challengeCheckouts.$inferInsert;
