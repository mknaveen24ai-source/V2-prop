import { pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "./admin-identities.js";
import { supportAgents } from "./support-agents.js";

export const supportAgentPermissions = pgTable(
  "support_agent_permissions",
  {
    supportAgentId: uuid("support_agent_id")
      .notNull()
      .references(() => supportAgents.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    permissionKey: text("permission_key").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull(),
    grantedByAdminId: uuid("granted_by_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
  },
  (table) => [
    primaryKey({
      columns: [table.supportAgentId, table.permissionKey],
      name: "support_agent_permissions_support_agent_id_permission_key_pk",
    }),
  ],
);

export type SupportAgentPermission = typeof supportAgentPermissions.$inferSelect;
export type NewSupportAgentPermission = typeof supportAgentPermissions.$inferInsert;
