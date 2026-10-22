import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const ENGINE_RISK_CONTINUITY_STATUSES = [
  "OPEN",
  "CLOSED_CLEAN",
  "UNCLEAN_RECONCILED",
] as const;
export const ENGINE_RISK_CONTINUITY_PREDECESSOR_STATES = [
  "NONE_BOOTSTRAP",
  "CLEAN",
  "UNCLEAN",
] as const;

export type EngineRiskContinuityStatus = (typeof ENGINE_RISK_CONTINUITY_STATUSES)[number];
export type EngineRiskContinuityPredecessorState =
  (typeof ENGINE_RISK_CONTINUITY_PREDECESSOR_STATES)[number];

/** One row per Engine ownership tenure (migration 0048). Opened before any risk-bearing
 * observation; only a proven clean stop closes it CLOSED_CLEAN. Guard triggers make ended
 * epochs final and keep `evidence_complete_through` monotonic. */
export const engineRiskContinuityEpochs = pgTable(
  "engine_risk_continuity_epochs",
  {
    id: uuid("id").primaryKey(),
    engineInstanceId: text("engine_instance_id").notNull(),
    status: text("status").$type<EngineRiskContinuityStatus>().notNull(),
    predecessorEpochId: uuid("predecessor_epoch_id"),
    predecessorState: text("predecessor_state")
      .$type<EngineRiskContinuityPredecessorState>()
      .notNull(),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    evidenceCompleteThrough: timestamp("evidence_complete_through", {
      withTimezone: true,
    }).notNull(),
    checkpointedAt: timestamp("checkpointed_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    cleanCloseProof: jsonb("clean_close_proof"),
    reconciledByEpochId: uuid("reconciled_by_epoch_id"),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    uncertainFrom: timestamp("uncertain_from", { withTimezone: true }),
    uncertainUntil: timestamp("uncertain_until", { withTimezone: true }),
    containmentScope: text("containment_scope").$type<"EXPOSED_ACCOUNTS">(),
    heldAccountCount: integer("held_account_count"),
    bootstrapHeldAccountCount: integer("bootstrap_held_account_count"),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("engine_risk_continuity_epochs_predecessor_unique").on(table.predecessorEpochId),
    foreignKey({
      name: "engine_risk_continuity_epochs_predecessor_fk",
      columns: [table.predecessorEpochId],
      foreignColumns: [table.id],
    }),
    foreignKey({
      name: "engine_risk_continuity_epochs_reconciled_by_fk",
      columns: [table.reconciledByEpochId],
      foreignColumns: [table.id],
    }),
    uniqueIndex("engine_risk_continuity_epochs_single_open")
      .on(sql`(true)`)
      .where(sql`${table.status} = 'OPEN'`),
    index("engine_risk_continuity_epochs_opened_idx").on(table.openedAt.desc(), table.id.desc()),
    check(
      "engine_risk_continuity_epochs_status_check",
      sql`${table.status} IN ('OPEN', 'CLOSED_CLEAN', 'UNCLEAN_RECONCILED')`,
    ),
    check(
      "engine_risk_continuity_epochs_checkpoint_check",
      sql`${table.evidenceCompleteThrough} >= ${table.openedAt}`,
    ),
    check("engine_risk_continuity_epochs_version_check", sql`${table.version} >= 0`),
  ],
);

export type EngineRiskContinuityEpoch = typeof engineRiskContinuityEpochs.$inferSelect;
export type NewEngineRiskContinuityEpoch = typeof engineRiskContinuityEpochs.$inferInsert;
