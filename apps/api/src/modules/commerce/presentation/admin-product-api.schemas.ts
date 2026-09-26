import { z } from "zod";

const decimalPercent = z.string().regex(/^(?:0|[1-9]\d?)(?:\.\d{1,8})?$|^100(?:\.0{1,8})?$/);
const positiveInteger = z.number().int().min(0);

const phaseRulePatch = z
  .object({
    phaseNumber: z.number().int().min(1).max(3),
    profitTargetPercent: decimalPercent.optional(),
    minimumTradingDays: positiveInteger.optional(),
    requiredProfitableDays: positiveInteger.optional(),
    requiredGreenDays: positiveInteger.optional(),
    qualifyingDayPercent: decimalPercent.nullable().optional(),
    requiredProfitableWeeks: positiveInteger.optional(),
    qualifyingWeekPercent: decimalPercent.nullable().optional(),
  })
  .strict();

export const publishChallengeRuleSchema = z
  .object({
    expectedRuleVersion: z.number().int().min(1),
    reason: z.string().trim().min(3).max(1000),
    patch: z
      .object({
        dailyLossPercent: decimalPercent.optional(),
        overallLossPercent: decimalPercent.optional(),
        consistencyPercent: decimalPercent.nullable().optional(),
        durationDays: z.number().int().positive().nullable().optional(),
        journeyMinimumTradingDays: positiveInteger.optional(),
        eaBotsAllowed: z.boolean().optional(),
        scalpingAllowed: z.boolean().optional(),
        swingAllowed: z.boolean().optional(),
        overnightAllowed: z.boolean().optional(),
        weekendAllowed: z.boolean().optional(),
        copyTradingAllowed: z.boolean().optional(),
        maximumOpenPositions: z.number().int().positive().nullable().optional(),
        newsWindowMinutes: z.number().int().min(1).max(60).optional(),
        newsStrikeLimit: z.number().int().min(1).max(10).optional(),
        phases: z.array(phaseRulePatch).min(1).max(3).optional(),
      })
      .strict()
      .refine((patch) => Object.keys(patch).length > 0, "At least one rule change is required"),
  })
  .strict();

export type PublishChallengeRuleRequest = z.infer<typeof publishChallengeRuleSchema>;
