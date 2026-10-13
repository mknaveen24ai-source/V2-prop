import { sql } from "drizzle-orm";
import {
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { challengeModels } from "./challenge-models.js";
import { challengeModelRuleVersions } from "./challenge-model-rule-versions.js";

export const CHALLENGE_TYPES = ["ONE_STEP", "TWO_STEP", "THREE_STEP"] as const;
export const CHALLENGE_PRODUCT_STATUSES = ["ACTIVE", "INACTIVE", "RETIRED"] as const;

export type ChallengeType = (typeof CHALLENGE_TYPES)[number];
export type ChallengeProductStatus = (typeof CHALLENGE_PRODUCT_STATUSES)[number];

export const challengeProducts = pgTable(
  "challenge_products",
  {
    id: uuid("id").primaryKey(),
    modelId: uuid("model_id").references(() => challengeModels.id, {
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
    billingKind: text("billing_kind").$type<"ONE_TIME" | "WEEKLY">().default("ONE_TIME").notNull(),
    productVersion: integer("product_version").notNull(),
    challengeType: text("challenge_type").$type<ChallengeType>().notNull(),
    accountSize: numeric("account_size", { precision: 24, scale: 8, mode: "string" }).notNull(),
    basePrice: numeric("base_price", { precision: 24, scale: 8, mode: "string" }).notNull(),
    currency: text("currency").notNull(),
    status: text("status").$type<ChallengeProductStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("challenge_products_model_size_version_unique").on(
      table.modelId,
      table.accountSize,
      table.productVersion,
    ),
    check(
      "challenge_products_billing_kind_check",
      sql`${table.billingKind} IN ('ONE_TIME', 'WEEKLY')`,
    ),
    check(
      "challenge_products_model_links_check",
      sql`(${table.modelId} IS NULL AND ${table.modelRuleVersionId} IS NULL) OR (${table.modelId} IS NOT NULL AND ${table.modelRuleVersionId} IS NOT NULL)`,
    ),
    check("challenge_products_product_version_check", sql`${table.productVersion} >= 1`),
    check(
      "challenge_products_challenge_type_check",
      sql`${table.challengeType} IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')`,
    ),
    check("challenge_products_account_size_check", sql`${table.accountSize} > 0`),
    check("challenge_products_base_price_check", sql`${table.basePrice} >= 0`),
    check("challenge_products_currency_check", sql`${table.currency} = 'USD'`),
    check(
      "challenge_products_status_check",
      sql`${table.status} IN ('ACTIVE', 'INACTIVE', 'RETIRED')`,
    ),
  ],
);

export type ChallengeProduct = typeof challengeProducts.$inferSelect;
export type NewChallengeProduct = typeof challengeProducts.$inferInsert;
