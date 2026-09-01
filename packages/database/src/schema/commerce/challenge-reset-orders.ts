import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { challengePhaseAttempts } from "../challenges/challenge-phase-attempts.js";

export const CHALLENGE_RESET_ORDER_STATUSES = [
  "CREATED",
  "AWAITING_PAYMENT",
  "PAYMENT_CONFIRMED",
  "MISMATCH_REVIEW",
  "COMPLETED",
  "CANCELLED",
  "EXPIRED",
  "REFUNDED",
] as const;

export type ChallengeResetOrderStatus = (typeof CHALLENGE_RESET_ORDER_STATUSES)[number];

export const challengeResetOrders = pgTable(
  "challenge_reset_orders",
  {
    id: uuid("id").primaryKey(),
    failedAttemptId: uuid("failed_attempt_id")
      .notNull()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    newAttemptId: uuid("new_attempt_id").references(() => challengePhaseAttempts.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    resetPnl: numeric("reset_pnl", { precision: 24, scale: 8, mode: "string" }).notNull(),
    resetPrice: numeric("reset_price", { precision: 24, scale: 8, mode: "string" }).notNull(),
    priceCurrency: text("price_currency").notNull(),
    status: text("status").$type<ChallengeResetOrderStatus>().notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("challenge_reset_orders_attempt_created_idx").on(
      table.failedAttemptId,
      table.createdAt.desc(),
    ),
    uniqueIndex("challenge_reset_orders_valid_attempt_unique")
      .on(table.failedAttemptId)
      .where(
        sql`${table.status} IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'COMPLETED')`,
      ),
    check("challenge_reset_orders_reset_price_check", sql`${table.resetPrice} > 0`),
    check("challenge_reset_orders_price_currency_check", sql`${table.priceCurrency} = 'USD'`),
    check(
      "challenge_reset_orders_status_check",
      sql`${table.status} IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REFUNDED')`,
    ),
    check("challenge_reset_orders_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengeResetOrder = typeof challengeResetOrders.$inferSelect;
export type NewChallengeResetOrder = typeof challengeResetOrders.$inferInsert;
