import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { affiliateProfiles } from "./affiliate-profiles.js";

export const AFFILIATE_CODE_SOURCES = ["SYSTEM_GENERATED", "CUSTOM"] as const;
export const AFFILIATE_CODE_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type AffiliateCodeSource = (typeof AFFILIATE_CODE_SOURCES)[number];
export type AffiliateCodeStatus = (typeof AFFILIATE_CODE_STATUSES)[number];

export const affiliateCodes = pgTable(
  "affiliate_codes",
  {
    id: uuid("id").primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id, { onDelete: "no action", onUpdate: "no action" }),
    codeNormalized: text("code_normalized").notNull().unique(),
    codeDisplay: text("code_display").notNull(),
    codeSource: text("code_source").$type<AffiliateCodeSource>().notNull(),
    status: text("status").$type<AffiliateCodeStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("affiliate_codes_affiliate_idx").on(table.affiliateId),
    check(
      "affiliate_codes_code_source_check",
      sql`${table.codeSource} IN ('SYSTEM_GENERATED', 'CUSTOM')`,
    ),
    check("affiliate_codes_status_check", sql`${table.status} IN ('ACTIVE', 'INACTIVE')`),
    check("affiliate_codes_version_check", sql`${table.version} >= 0`),
  ],
);

export type AffiliateCode = typeof affiliateCodes.$inferSelect;
export type NewAffiliateCode = typeof affiliateCodes.$inferInsert;
