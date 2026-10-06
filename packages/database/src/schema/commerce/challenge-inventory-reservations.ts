import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { challengeModels } from "../challenges/challenge-models.js";
import { users } from "../identity/users.js";
import { challengeInventoryWindows } from "./challenge-inventory-windows.js";

export const INVENTORY_RESERVATION_STATUSES = [
  "ACTIVE",
  "CONSUMED",
  "EXPIRED",
  "RELEASED",
] as const;
export type InventoryReservationStatus = (typeof INVENTORY_RESERVATION_STATUSES)[number];

export const challengeInventoryReservations = pgTable(
  "challenge_inventory_reservations",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    status: text("status").$type<InventoryReservationStatus>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    unique("challenge_inventory_reservations_user_idempotency_unique").on(
      table.userId,
      table.idempotencyKey,
    ),
    index("challenge_inventory_reservations_reaper_idx").on(table.status, table.expiresAt),
    check(
      "challenge_inventory_reservations_status_check",
      sql`${table.status} IN ('ACTIVE','CONSUMED','EXPIRED','RELEASED')`,
    ),
    check(
      "challenge_inventory_reservations_terminal_time_check",
      sql`(${table.status}='ACTIVE' AND ${table.consumedAt} IS NULL AND ${table.releasedAt} IS NULL) OR (${table.status}='CONSUMED' AND ${table.consumedAt} IS NOT NULL AND ${table.releasedAt} IS NULL) OR (${table.status} IN ('EXPIRED','RELEASED') AND ${table.consumedAt} IS NULL AND ${table.releasedAt} IS NOT NULL)`,
    ),
  ],
);

export const challengeInventoryReservationItems = pgTable(
  "challenge_inventory_reservation_items",
  {
    id: uuid("id").primaryKey(),
    reservationId: uuid("reservation_id")
      .notNull()
      .references(() => challengeInventoryReservations.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    windowId: uuid("window_id")
      .notNull()
      .references(() => challengeInventoryWindows.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    modelId: uuid("model_id")
      .notNull()
      .references(() => challengeModels.id, { onDelete: "no action", onUpdate: "no action" }),
    accountSize: numeric("account_size", { precision: 24, scale: 8, mode: "string" }).notNull(),
    quantity: integer("quantity").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("challenge_inventory_reservation_items_window_unique").on(
      table.reservationId,
      table.windowId,
    ),
    index("challenge_inventory_reservation_items_reservation_idx").on(table.reservationId),
    check(
      "challenge_inventory_reservation_items_size_check",
      sql`${table.accountSize} IN (5000,10000,25000,50000,100000,200000)`,
    ),
    check("challenge_inventory_reservation_items_quantity_check", sql`${table.quantity} > 0`),
  ],
);

export type ChallengeInventoryReservation = typeof challengeInventoryReservations.$inferSelect;
export type NewChallengeInventoryReservation = typeof challengeInventoryReservations.$inferInsert;
export type ChallengeInventoryReservationItem =
  typeof challengeInventoryReservationItems.$inferSelect;
export type NewChallengeInventoryReservationItem =
  typeof challengeInventoryReservationItems.$inferInsert;
