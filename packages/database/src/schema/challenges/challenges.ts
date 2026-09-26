import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  numeric,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { challengeOrderItems } from "../commerce/challenge-order-items.js";
import { challengeOrders } from "../commerce/challenge-orders.js";
import { users } from "../identity/users.js";
import type { ChallengeType } from "./challenge-products.js";
import { challengeModels } from "./challenge-models.js";
import { challengeModelRuleVersions } from "./challenge-model-rule-versions.js";

export const CHALLENGE_STATUSES = [
  "PENDING_ACTIVATION",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;

export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

export const challenges = pgTable(
  "challenges",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    challengeOrderId: uuid("challenge_order_id")
      .notNull()
      .references(() => challengeOrders.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    challengeOrderItemId: uuid("challenge_order_item_id").references(() => challengeOrderItems.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    challengeType: text("challenge_type").$type<ChallengeType>().notNull(),
    challengeModelId: uuid("challenge_model_id").references(() => challengeModels.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    modelRuleVersionId: uuid("model_rule_version_id").references(
      () => challengeModelRuleVersions.id,
      {
        onDelete: "no action",
        onUpdate: "no action",
      },
    ),
    originalAccountSize: numeric("original_account_size", {
      precision: 24,
      scale: 8,
      mode: "string",
    }).notNull(),
    productVersion: integer("product_version").notNull(),
    currentPhaseNumber: smallint("current_phase_number").notNull(),
    status: text("status").$type<ChallengeStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    uniqueIndex("challenges_legacy_order_unique")
      .on(table.challengeOrderId)
      .where(sql`${table.challengeOrderItemId} IS NULL`),
    uniqueIndex("challenges_order_item_unique")
      .on(table.challengeOrderItemId)
      .where(sql`${table.challengeOrderItemId} IS NOT NULL`),
    index("challenges_user_status_idx").on(table.userId, table.status),
    check(
      "challenges_challenge_type_check",
      sql`${table.challengeType} IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')`,
    ),
    check("challenges_product_version_check", sql`${table.productVersion} >= 1`),
    check(
      "challenges_model_links_check",
      sql`(${table.challengeModelId} IS NULL AND ${table.modelRuleVersionId} IS NULL) OR (${table.challengeModelId} IS NOT NULL AND ${table.modelRuleVersionId} IS NOT NULL)`,
    ),
    check(
      "challenges_current_phase_number_check",
      sql`${table.currentPhaseNumber} BETWEEN 1 AND 3`,
    ),
    check(
      "challenges_status_check",
      sql`${table.status} IN ('PENDING_ACTIVATION', 'ACTIVE', 'PENDING_ADMIN_REVIEW', 'HELD', 'RESET_PENDING', 'PASSED', 'FAILED', 'EXPIRED')`,
    ),
  ],
);

export type Challenge = typeof challenges.$inferSelect;
export type NewChallenge = typeof challenges.$inferInsert;
