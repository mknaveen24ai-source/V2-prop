import { z } from "zod";

const canonicalDecimal = z
  .string()
  .regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/)
  .max(80);
const positiveDecimal = canonicalDecimal.refine((value) => Number(value) > 0, {
  message: "Must be greater than zero",
});
const riskPercent = positiveDecimal.refine((value) => /^\d+(?:\.\d{1,2})?$/.test(value), {
  message: "Use at most 2 decimal places",
});
const country = z
  .string()
  .trim()
  .regex(/^[A-Z]{2}$/);

export const competitionRuleSnapshotSchema = z
  .object({
    schema: z.literal("PROP_VENTURAS_COMPETITION_RULES"),
    version: z.number().int().min(1),
    startingBalance: positiveDecimal,
    currency: z.literal("USD"),
    leverageByAssetClass: z
      .object({ FOREX: positiveDecimal, METAL: positiveDecimal, INDEX: positiveDecimal })
      .strict(),
    allowedSymbols: z
      .array(z.string().regex(/^[A-Z0-9._-]{3,24}$/))
      .min(1)
      .max(30),
    maxOpenPositions: z.number().int().min(1).max(100),
    maxLotSize: positiveDecimal,
    hedgingAllowed: z.boolean(),
    ranking: z
      .object({
        method: z.enum(["PROFIT_PERCENT", "NET_PNL"]),
        version: z.literal(1),
        liveBasis: z.enum(["EQUITY", "SETTLED_BALANCE"]),
        finalBasis: z.literal("SETTLED_BALANCE"),
        tieBreakers: z
          .array(
            z.enum([
              "LOWER_MAX_DRAWDOWN",
              "EARLIER_SCORE_REACHED",
              "EARLIER_REGISTRATION",
              "ENTRY_PUBLIC_ID",
            ]),
          )
          .min(1)
          .max(4),
      })
      .strict(),
    risk: z
      .object({
        maxDailyLossPercent: riskPercent.nullable(),
        maxDrawdownPercent: riskPercent.nullable(),
        dailyReference: z.literal("BROKER_DAY_START_BALANCE"),
        maximumDrawdownReference: z.literal("STARTING_BALANCE"),
        consequence: z.literal("DISQUALIFY"),
      })
      .strict(),
    endPolicy: z
      .object({
        positionHandling: z.literal("FORCE_CLOSE"),
        stalePricePolicy: z.literal("HOLD_FINALIZATION"),
      })
      .strict(),
  })
  .strict();

export const competitionEligibilitySchema = z
  .object({
    excludedCountries: z.array(country).max(250).default([]),
    minimumAccountAgeDays: z.number().int().min(0).max(3650).default(0),
    requireKycAtEntry: z.boolean().default(false),
  })
  .strict();

const rewardDefinitionSchema = z
  .object({
    placementFrom: z.number().int().min(1).max(100_000),
    placementTo: z.number().int().min(1).max(100_000),
    rewardType: z.enum(["CASH", "FREE_CHALLENGE", "CERTIFICATE", "BADGE"]),
    config: z.record(z.string(), z.unknown()),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.placementTo < value.placementFrom) {
      context.addIssue({ code: "custom", message: "placementTo must be at least placementFrom" });
    }
    const config = value.config;
    if (
      value.rewardType === "CASH" &&
      (config["currency"] !== "USD" ||
        typeof config["amount"] !== "string" ||
        !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(config["amount"]) ||
        Number(config["amount"]) <= 0)
    ) {
      context.addIssue({ code: "custom", message: "Cash reward requires a positive USD amount" });
    }
    if (
      value.rewardType === "FREE_CHALLENGE" &&
      (typeof config["challengeProductId"] !== "string" ||
        !z.string().uuid().safeParse(config["challengeProductId"]).success)
    ) {
      context.addIssue({
        code: "custom",
        message: "Free Challenge reward requires challengeProductId",
      });
    }
    if (
      value.rewardType === "CERTIFICATE" &&
      (typeof config["title"] !== "string" || config["title"].trim().length < 3)
    ) {
      context.addIssue({ code: "custom", message: "Certificate reward requires a title" });
    }
    if (
      value.rewardType === "BADGE" &&
      (typeof config["key"] !== "string" || !/^[a-z0-9-]{3,80}$/.test(config["key"]))
    ) {
      context.addIssue({ code: "custom", message: "Badge reward requires a canonical key" });
    }
  });

export const createCompetitionSchema = z
  .object({
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
      .max(100),
    title: z.string().trim().min(3).max(160),
    description: z.string().trim().min(10).max(5000),
    startMode: z.enum(["FIXED_SCHEDULE", "PARTICIPANT_THRESHOLD"]),
    registrationOpensAt: z.coerce.date(),
    registrationClosesAt: z.coerce.date(),
    scheduledStartAt: z.coerce.date().nullable(),
    participantThreshold: z.number().int().min(2).max(1_000_000).nullable(),
    durationSeconds: z.number().int().min(60).max(31_536_000),
    maxRealParticipants: z.number().int().min(1).max(1_000_000).nullable(),
    eligibility: competitionEligibilitySchema,
    ruleSnapshot: competitionRuleSnapshotSchema,
    rewards: z.array(rewardDefinitionSchema).max(500),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.registrationClosesAt <= value.registrationOpensAt) {
      context.addIssue({ code: "custom", message: "Registration must close after it opens" });
    }
    if (
      (value.startMode === "FIXED_SCHEDULE" &&
        (value.scheduledStartAt === null || value.participantThreshold !== null)) ||
      (value.startMode === "PARTICIPANT_THRESHOLD" &&
        (value.participantThreshold === null || value.scheduledStartAt !== null))
    ) {
      context.addIssue({ code: "custom", message: "Start mode configuration is inconsistent" });
    }
    if (
      value.startMode === "FIXED_SCHEDULE" &&
      value.scheduledStartAt !== null &&
      value.scheduledStartAt < value.registrationClosesAt
    ) {
      context.addIssue({
        code: "custom",
        message: "Scheduled start cannot precede registration close",
      });
    }
    if (
      value.participantThreshold !== null &&
      value.maxRealParticipants !== null &&
      value.participantThreshold > value.maxRealParticipants
    ) {
      context.addIssue({ code: "custom", message: "Participant threshold exceeds capacity" });
    }
  });

export const updateCompetitionSchema = z
  .object({
    title: z.string().trim().min(3).max(160).optional(),
    description: z.string().trim().min(10).max(5000).optional(),
    registrationOpensAt: z.coerce.date().optional(),
    registrationClosesAt: z.coerce.date().optional(),
    maxRealParticipants: z.number().int().min(1).max(1_000_000).nullable().optional(),
    eligibility: competitionEligibilitySchema.optional(),
    ruleSnapshot: competitionRuleSnapshotSchema.optional(),
    changeSummary: z.string().trim().min(3).max(1000),
  })
  .strict();

export const competitionListQuerySchema = z
  .object({
    status: z
      .enum([
        "DRAFT",
        "REGISTRATION_OPEN",
        "WAITING_FOR_START",
        "ACTIVE",
        "ENDED",
        "FINALIZING",
        "COMPLETED",
        "CANCELLED",
      ])
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(30),
    cursor: z.string().uuid().optional(),
  })
  .strict();

export const leaderboardQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
    afterRank: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export const joinCompetitionSchema = z.object({}).strict();

export const adminActionSchema = z
  .object({
    reason: z.string().trim().min(3).max(2000),
    confirmation: z.string().trim().min(3).max(160),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

export const disqualifyEntrySchema = z
  .object({
    reason: z.string().trim().min(3).max(2000),
    ruleCode: z
      .string()
      .trim()
      .regex(/^[A-Z][A-Z0-9_]{2,79}$/),
    evidence: z.record(z.string(), z.unknown()).default({}),
    confirmation: z.literal("DISQUALIFY ENTRY"),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

export const correctEntrySchema = z
  .object({
    correctionType: z.enum(["EXECUTION_ERROR", "FEE_ERROR", "DATA_ERROR", "DQ_REVERSAL"]),
    correctedBalance: canonicalDecimal,
    correctedEquity: canonicalDecimal,
    correctedMaximumDrawdownPercent: canonicalDecimal,
    reason: z.string().trim().min(3).max(2000),
    impactAssessment: z.string().trim().min(3).max(4000),
    confirmation: z.literal("APPLY RANK CORRECTION"),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

export const createTestParticipantSchema = z
  .object({
    userId: z.string().uuid(),
    participantType: z.enum(["TEST", "DEMO", "SIMULATION"]),
    publicAlias: z.string().trim().min(3).max(80),
    reason: z.string().trim().min(3).max(2000),
    confirmation: z.literal("CREATE TEST PARTICIPANT"),
    idempotencyKey: z.string().trim().min(8).max(200),
  })
  .strict();

export const supportCompetitionQuerySchema = z
  .object({
    competitionId: z.string().uuid().optional(),
    entryId: z.string().uuid().optional(),
    publicId: z.string().trim().min(3).max(100).optional(),
  })
  .strict()
  .refine((value) => Object.values(value).filter((item) => item !== undefined).length === 1, {
    message: "Provide exactly one competition lookup field",
  });

export type CreateCompetitionInput = z.infer<typeof createCompetitionSchema>;
export type UpdateCompetitionInput = z.infer<typeof updateCompetitionSchema>;
export type CompetitionListQuery = z.infer<typeof competitionListQuerySchema>;
export type LeaderboardQuery = z.infer<typeof leaderboardQuerySchema>;
export type AdminCompetitionAction = z.infer<typeof adminActionSchema>;
export type DisqualifyEntryInput = z.infer<typeof disqualifyEntrySchema>;
export type CorrectEntryInput = z.infer<typeof correctEntrySchema>;
export type CreateTestParticipantInput = z.infer<typeof createTestParticipantSchema>;
export type SupportCompetitionQuery = z.infer<typeof supportCompetitionQuerySchema>;
