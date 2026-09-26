import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "./admin-identities.js";

export const adminPermissions = pgTable(
  "admin_permissions",
  {
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    permissionKey: text("permission_key").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
    grantedByAdminId: uuid("granted_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
  },
  (table) => [
    primaryKey({
      columns: [table.adminId, table.permissionKey],
      name: "admin_permissions_admin_id_permission_key_pk",
    }),
  ],
);

export type AdminPermission = typeof adminPermissions.$inferSelect;
export type NewAdminPermission = typeof adminPermissions.$inferInsert;
