import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const LIFECYCLE_AUTHORITY_PHASES = ["PREPARING", "FROZEN", "LIVE"] as const;
export type LifecycleAuthorityPhase = (typeof LIFECYCLE_AUTHORITY_PHASES)[number];

/** Migration 0066: singleton owner generation row. PREPARING(0) to FROZEN(0) to LIVE(1); FROZEN may abort back to
 * PREPARING; LIVE is final. Transition fields (frozen_at, switched_at, version, updated_at) are trigger-owned.
 * Seeded PREPARING by the migration, so the schema is inert until the coordinator-run activation. */
export const lifecycleAuthorityState = pgTable(
  "lifecycle_authority_state",
  {
    singleton: boolean("singleton").primaryKey().default(true).notNull(),
    generation: smallint("generation").notNull(),
    phase: text("phase").$type<LifecycleAuthorityPhase>().notNull(),
    manifestSha256: text("manifest_sha256"),
    watermark: jsonb("watermark"),
    frozenAt: timestamp("frozen_at", { withTimezone: true }),
    switchedAt: timestamp("switched_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    check("lifecycle_authority_state_singleton_check", sql`${t.singleton}`),
    check("lifecycle_authority_state_version_check", sql`${t.version} >= 0`),
    check(
      "lifecycle_authority_state_phase_vocabulary_check",
      sql`${t.phase} IN ('PREPARING', 'FROZEN', 'LIVE')`,
    ),
    check(
      "lifecycle_authority_state_phase_check",
      sql`(${t.phase} = 'PREPARING' AND ${t.generation} = 0 AND ${t.manifestSha256} IS NULL AND ${t.watermark} IS NULL AND ${t.frozenAt} IS NULL AND ${t.switchedAt} IS NULL) OR (${t.phase} = 'FROZEN' AND ${t.generation} = 0 AND ${t.frozenAt} IS NOT NULL AND ${t.switchedAt} IS NULL AND (${t.manifestSha256} IS NULL OR ${t.manifestSha256} ~ '^[0-9a-f]{64}$') AND (${t.watermark} IS NULL OR jsonb_typeof(${t.watermark}) = 'object')) OR (${t.phase} = 'LIVE' AND ${t.generation} = 1 AND ${t.frozenAt} IS NOT NULL AND ${t.switchedAt} IS NOT NULL AND ${t.manifestSha256} IS NOT NULL AND ${t.manifestSha256} ~ '^[0-9a-f]{64}$' AND ${t.watermark} IS NOT NULL AND jsonb_typeof(${t.watermark}) = 'object')`,
    ),
  ],
);
export type LifecycleAuthorityStateRow = typeof lifecycleAuthorityState.$inferSelect;
