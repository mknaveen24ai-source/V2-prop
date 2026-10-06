import { sql } from "drizzle-orm";
import {
  bigint,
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

export const INVENTORY_WINDOW_MODES = ["LIMITED", "UNLIMITED"] as const;
export const INVENTORY_OVERLAP_MODES = ["ADDITIVE", "EXCLUSIVE"] as const;
export const INVENTORY_WINDOW_STATUSES = [
  "SCHEDULED",
  "ACTIVE",
  "PAUSED",
  "ENDED",
  "SOLD_OUT",
] as const;
export const INVENTORY_VISIBILITIES = ["DISPLAYED", "HIDDEN"] as const;

export type InventoryWindowMode = (typeof INVENTORY_WINDOW_MODES)[number];
export type InventoryOverlapMode = (typeof INVENTORY_OVERLAP_MODES)[number];
export type InventoryWindowStatus = (typeof INVENTORY_WINDOW_STATUSES)[number];
export type InventoryVisibility = (typeof INVENTORY_VISIBILITIES)[number];

export const challengeInventoryWindows = pgTable(
  "challenge_inventory_windows",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    modelId: uuid("model_id")
      .notNull()
      .references(() => challengeModels.id, { onDelete: "no action", onUpdate: "no action" }),
    accountSize: numeric("account_size", { precision: 24, scale: 8, mode: "string" }).notNull(),
    mode: text("mode").$type<InventoryWindowMode>().notNull(),
    overlapMode: text("overlap_mode").$type<InventoryOverlapMode>().notNull(),
    priorityRank: integer("priority_rank"),
    allocatedQuantity: integer("allocated_quantity"),
    soldQuantity: integer("sold_quantity").default(0).notNull(),
    reservedQuantity: integer("reserved_quantity").default(0).notNull(),
    startAt: timestamp("start_at", { withTimezone: true }).notNull(),
    endAt: timestamp("end_at", { withTimezone: true }),
    reservationDurationMinutes: integer("reservation_duration_minutes").default(10).notNull(),
    lowStockThresholdPercent: numeric("low_stock_threshold_percent", {
      precision: 5,
      scale: 2,
      mode: "string",
    })
      .default("10")
      .notNull(),
    status: text("status").$type<InventoryWindowStatus>().notNull(),
    visibility: text("visibility").$type<InventoryVisibility>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("challenge_inventory_windows_lookup_idx").on(
      table.modelId,
      table.accountSize,
      table.status,
      table.startAt,
    ),
    index("challenge_inventory_windows_expiry_idx").on(table.status, table.endAt),
    unique("challenge_inventory_windows_id_model_size_unique").on(
      table.id,
      table.modelId,
      table.accountSize,
    ),
    check(
      "challenge_inventory_windows_name_check",
      sql`length(trim(${table.name})) BETWEEN 1 AND 160`,
    ),
    check(
      "challenge_inventory_windows_size_check",
      sql`${table.accountSize} IN (5000,10000,25000,50000,100000,200000)`,
    ),
    check("challenge_inventory_windows_mode_check", sql`${table.mode} IN ('LIMITED','UNLIMITED')`),
    check(
      "challenge_inventory_windows_overlap_check",
      sql`${table.overlapMode} IN ('ADDITIVE','EXCLUSIVE')`,
    ),
    check(
      "challenge_inventory_windows_priority_check",
      sql`(${table.overlapMode}='EXCLUSIVE' AND ${table.priorityRank} IS NOT NULL AND ${table.priorityRank} >= 0) OR (${table.overlapMode}='ADDITIVE' AND ${table.priorityRank} IS NULL)`,
    ),
    check(
      "challenge_inventory_windows_allocation_check",
      sql`(${table.mode}='LIMITED' AND ${table.allocatedQuantity} IS NOT NULL AND ${table.allocatedQuantity} >= 0 AND ${table.soldQuantity}+${table.reservedQuantity} <= ${table.allocatedQuantity}) OR (${table.mode}='UNLIMITED' AND ${table.allocatedQuantity} IS NULL)`,
    ),
    check(
      "challenge_inventory_windows_counters_check",
      sql`${table.soldQuantity} >= 0 AND ${table.reservedQuantity} >= 0`,
    ),
    check(
      "challenge_inventory_windows_time_check",
      sql`${table.endAt} IS NULL OR ${table.endAt} > ${table.startAt}`,
    ),
    check(
      "challenge_inventory_windows_reservation_duration_check",
      sql`${table.reservationDurationMinutes} BETWEEN 5 AND 60`,
    ),
    check(
      "challenge_inventory_windows_low_stock_check",
      sql`${table.lowStockThresholdPercent} BETWEEN 0 AND 100`,
    ),
    check(
      "challenge_inventory_windows_status_check",
      sql`${table.status} IN ('SCHEDULED','ACTIVE','PAUSED','ENDED','SOLD_OUT')`,
    ),
    check(
      "challenge_inventory_windows_visibility_check",
      sql`${table.visibility} IN ('DISPLAYED','HIDDEN')`,
    ),
    check("challenge_inventory_windows_version_check", sql`${table.version} >= 0`),
  ],
);

export type ChallengeInventoryWindow = typeof challengeInventoryWindows.$inferSelect;
export type NewChallengeInventoryWindow = typeof challengeInventoryWindows.$inferInsert;
