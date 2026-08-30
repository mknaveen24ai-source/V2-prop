import { pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "./admin-identities.js";

export const adminCredentials = pgTable("admin_credentials", {
  adminId: uuid("admin_id")
    .primaryKey()
    .references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
  passwordHash: text("password_hash").notNull(),
  passwordChangedAt: timestamp("password_changed_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export type AdminCredential = typeof adminCredentials.$inferSelect;
export type NewAdminCredential = typeof adminCredentials.$inferInsert;
