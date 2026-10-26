import { sql } from "drizzle-orm";
import { check, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
type PropVenturasChallengeType = "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
type PropVenturasModelId = `PROP_VENTURAS_${string}`;

export const CHALLENGE_MODEL_STATUSES = ["ACTIVE", "INACTIVE", "RETIRED"] as const;
export type ChallengeModelStatus = (typeof CHALLENGE_MODEL_STATUSES)[number];

export const challengeModels = pgTable(
  "challenge_models",
  {
    id: uuid("id").primaryKey(),
    modelCode: text("model_code").$type<PropVenturasModelId>().notNull(),
    modelNumber: integer("model_number").notNull(),
    modelName: text("model_name").notNull(),
    challengeType: text("challenge_type").$type<PropVenturasChallengeType>().notNull(),
    status: text("status").$type<ChallengeModelStatus>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("challenge_models_model_code_unique").on(table.modelCode),
    unique("challenge_models_model_number_unique").on(table.modelNumber),
    check("challenge_models_model_number_check", sql`${table.modelNumber} BETWEEN 1 AND 25`),
    check(
      "challenge_models_challenge_type_check",
      sql`${table.challengeType} IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')`,
    ),
    check(
      "challenge_models_status_check",
      sql`${table.status} IN ('ACTIVE', 'INACTIVE', 'RETIRED')`,
    ),
  ],
);

export type ChallengeModel = typeof challengeModels.$inferSelect;
export type NewChallengeModel = typeof challengeModels.$inferInsert;
