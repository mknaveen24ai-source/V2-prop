import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "./admin-identities.js";

export const adminInvitations = pgTable(
  "admin_invitations",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    tokenHash: text("token_hash").notNull().unique(),
    totpSecretEncrypted: text("totp_secret_encrypted"),
    createdByAdminId: uuid("created_by_admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (table) => [
    index("admin_invitations_admin_created_idx").on(table.adminId, table.createdAt.desc()),
  ],
);

export type AdminInvitation = typeof adminInvitations.$inferSelect;
export type NewAdminInvitation = typeof adminInvitations.$inferInsert;
