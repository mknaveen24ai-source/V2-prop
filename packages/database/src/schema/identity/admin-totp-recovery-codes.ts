import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "./admin-identities.js";

export const adminTotpRecoveryCodes = pgTable(
  "admin_totp_recovery_codes",
  {
    id: uuid("id").primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    codeHash: text("code_hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("admin_totp_recovery_codes_admin_used_revoked_idx").on(
      table.adminId,
      table.usedAt,
      table.revokedAt,
    ),
  ],
);

export type AdminTotpRecoveryCode = typeof adminTotpRecoveryCodes.$inferSelect;
export type NewAdminTotpRecoveryCode = typeof adminTotpRecoveryCodes.$inferInsert;
