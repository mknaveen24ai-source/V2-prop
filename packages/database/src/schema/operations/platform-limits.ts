import { sql } from "drizzle-orm";
import { bigint, check, integer, pgTable, smallint, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";

export const PLATFORM_LIMITS_SINGLETON_ID = 1;
export const ABSOLUTE_ACCOUNT_CAP = 10;

export const platformLimits = pgTable(
  "platform_limits",
  {
    id: smallint("id").primaryKey(),
    maxActiveChallengesPerUser: integer("max_active_challenges_per_user").notNull(),
    maxFundedAccountsPerUser: integer("max_funded_accounts_per_user").notNull(),
    updatedByAdminId: uuid("updated_by_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    check("platform_limits_singleton_check", sql`${table.id} = 1`),
    check(
      "platform_limits_active_challenge_cap_check",
      sql`${table.maxActiveChallengesPerUser} BETWEEN 1 AND 10`,
    ),
    check(
      "platform_limits_funded_account_cap_check",
      sql`${table.maxFundedAccountsPerUser} BETWEEN 1 AND 10`,
    ),
    check("platform_limits_version_check", sql`${table.version} >= 0`),
  ],
);

export type PlatformLimits = typeof platformLimits.$inferSelect;
export type NewPlatformLimits = typeof platformLimits.$inferInsert;
