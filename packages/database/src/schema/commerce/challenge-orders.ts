import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { challengeProducts } from "../challenges/challenge-products.js";
import { competitionPrizeAwards } from "../competitions/competitions.js";
import { users } from "../identity/users.js";
import { challengeCheckouts } from "./challenge-checkouts.js";

export const CHALLENGE_ORDER_STATUSES = [
  "CREATED",
  "AWAITING_PAYMENT",
  "PAYMENT_CONFIRMED",
  "MISMATCH_REVIEW",
  "MANUAL_REVIEW",
  "COMPLETED",
  "CANCELLED",
  "EXPIRED",
  "REFUNDED",
] as const;
export const CODE_APPLICATION_TYPES = ["NONE", "COUPON", "AFFILIATE"] as const;
export const CHALLENGE_ORDER_SOURCES = ["PURCHASE", "COMPETITION"] as const;

export type ChallengeOrderStatus = (typeof CHALLENGE_ORDER_STATUSES)[number];
export type CodeApplicationType = (typeof CODE_APPLICATION_TYPES)[number];
export type ChallengeOrderSource = (typeof CHALLENGE_ORDER_SOURCES)[number];

export const challengeOrders = pgTable(
  "challenge_orders",
  {
    id: uuid("id").primaryKey(),
    publicOrderId: text("public_order_id").notNull().unique(),
    checkoutId: uuid("checkout_id").references(() => challengeCheckouts.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    source: text("source").$type<ChallengeOrderSource>().default("PURCHASE").notNull(),
    competitionPrizeAwardId: uuid("competition_prize_award_id").references(
      () => competitionPrizeAwards.id,
      { onDelete: "no action", onUpdate: "no action" },
    ),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    challengeProductId: uuid("challenge_product_id")
      .notNull()
      .references(() => challengeProducts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    productSnapshot: jsonb("product_snapshot").notNull(),
    baseAmount: numeric("base_amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    discountAmount: numeric("discount_amount", {
      precision: 24,
      scale: 8,
      mode: "string",
    })
      .default(sql`0`)
      .notNull(),
    finalAmount: numeric("final_amount", { precision: 24, scale: 8, mode: "string" }).notNull(),
    currency: text("currency").notNull(),
    codeApplicationType: text("code_application_type").$type<CodeApplicationType>().notNull(),
    status: text("status").$type<ChallengeOrderStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("challenge_orders_competition_prize_award_unique")
      .on(table.competitionPrizeAwardId)
      .where(sql`${table.competitionPrizeAwardId} IS NOT NULL`),
    check("challenge_orders_base_amount_check", sql`${table.baseAmount} >= 0`),
    check("challenge_orders_discount_amount_check", sql`${table.discountAmount} >= 0`),
    check("challenge_orders_final_amount_check", sql`${table.finalAmount} >= 0`),
    check(
      "challenge_orders_discount_not_above_base_check",
      sql`${table.discountAmount} <= ${table.baseAmount}`,
    ),
    check(
      "challenge_orders_amount_equation_check",
      sql`${table.finalAmount} = ${table.baseAmount} - ${table.discountAmount}`,
    ),
    check("challenge_orders_currency_check", sql`${table.currency} = 'USD'`),
    check(
      "challenge_orders_code_application_type_check",
      sql`${table.codeApplicationType} IN ('NONE', 'COUPON', 'AFFILIATE')`,
    ),
    check(
      "challenge_orders_status_check",
      sql`${table.status} IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'MANUAL_REVIEW', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REFUNDED')`,
    ),
    check("challenge_orders_source_check", sql`${table.source} IN ('PURCHASE','COMPETITION')`),
    check(
      "challenge_orders_source_relation_check",
      sql`(${table.source} = 'PURCHASE' AND ${table.checkoutId} IS NOT NULL AND ${table.competitionPrizeAwardId} IS NULL) OR (${table.source} = 'COMPETITION' AND ${table.checkoutId} IS NULL AND ${table.competitionPrizeAwardId} IS NOT NULL AND ${table.finalAmount} = 0 AND ${table.codeApplicationType} = 'NONE')`,
    ),
  ],
);

export type ChallengeOrder = typeof challengeOrders.$inferSelect;
export type NewChallengeOrder = typeof challengeOrders.$inferInsert;
