import { sql } from "drizzle-orm";
import { bigint, boolean, check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export const ADMIN_ROLES = ["ADMIN", "SUPER_ADMIN"] as const;
export const ADMIN_IDENTITY_STATUSES = ["INVITED", "ACTIVE", "SUSPENDED", "DEACTIVATED"] as const;

export type AdminRole = (typeof ADMIN_ROLES)[number];
export type AdminIdentityStatus = (typeof ADMIN_IDENTITY_STATUSES)[number];

export const adminIdentities = pgTable(
  "admin_identities",
  {
    id: uuid("id").primaryKey(),
    emailNormalized: text("email_normalized").notNull().unique(),
    emailOriginal: text("email_original").notNull(),
    displayName: text("display_name").notNull(),
    role: text("role").$type<AdminRole>().notNull(),
    status: text("status").$type<AdminIdentityStatus>().notNull(),
    tokenVersion: bigint("token_version", { mode: "bigint" })
      .default(sql`1`)
      .notNull(),
    twoFactorEnabled: boolean("two_factor_enabled").default(false).notNull(),
    totpSecretEncrypted: text("totp_secret_encrypted"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check("admin_identities_role_check", sql`${table.role} IN ('ADMIN', 'SUPER_ADMIN')`),
    check(
      "admin_identities_status_check",
      sql`${table.status} IN ('INVITED', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED')`,
    ),
  ],
);

export type AdminIdentity = typeof adminIdentities.$inferSelect;
export type NewAdminIdentity = typeof adminIdentities.$inferInsert;
