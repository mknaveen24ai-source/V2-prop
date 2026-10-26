import { sql } from "drizzle-orm";
import { bigint, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/** ERASED (migration 0056): a pseudonymised account after an approved erasure; never restored. */
export const USER_STATUSES = ["ACTIVE", "SUSPENDED", "DEACTIVATED", "ERASED"] as const;

export type UserStatus = (typeof USER_STATUSES)[number];

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey(),
    displayNumber: bigint("display_number", { mode: "bigint" }).notNull().unique(),
    emailNormalized: text("email_normalized").notNull().unique(),
    emailOriginal: text("email_original").notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    status: text("status").$type<UserStatus>().notNull(),
    tokenVersion: bigint("token_version", { mode: "bigint" })
      .default(sql`1`)
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check(
      "users_status_check",
      sql`${table.status} IN ('ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'ERASED')`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
