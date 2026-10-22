import { z } from "zod";

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);

export const riskHoldListFiltersSchema = z
  .object({
    status: z
      .enum(["PENDING_RECONCILIATION", "RESOLVED_CLAIMED", "RESOLVED_NO_CLAIM"] as const)
      .default("PENDING_RECONCILIATION"),
    accountId: z.string().uuid().optional(),
    kind: z.enum(["EPOCH_SUPERSEDED_BREACH", "RISK_INTERVAL_UNCERTAIN"] as const).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    /** Opaque keyset cursor returned as `nextCursor`. */
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,200}$/)
      .optional(),
  })
  .strict();

/** Documented proof only: a known valid captured breach is never waived (the database also
 * restricts EPOCH_SUPERSEDED_BREACH holds to EVIDENCE_INVALID). */
const noClaimSchema = z
  .object({
    decision: z.literal("NO_CLAIM"),
    category: z.enum([
      "EVIDENCE_INVALID",
      "NO_THRESHOLD_CROSSING_PROVEN",
      "NOT_EXPOSED_DURING_INTERVAL",
    ] as const),
    reason: z.string().trim().min(20).max(4000),
    evidence: z
      .object({
        summary: z.string().trim().min(20).max(4000),
        references: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
        documentSha256: sha256.optional(),
      })
      .strict(),
    expectedVersion: z.string().regex(/^\d{1,18}$/),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

const existingBreachSchema = z
  .object({
    decision: z.literal("EXISTING_BREACH"),
    riskBreachId: z.string().uuid(),
    reason: z.string().trim().min(20).max(4000),
    expectedVersion: z.string().regex(/^\d{1,18}$/),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export const riskHoldResolutionSchema = z.discriminatedUnion("decision", [
  noClaimSchema,
  existingBreachSchema,
]);

export type RiskHoldListFilters = z.infer<typeof riskHoldListFiltersSchema>;
export type RiskHoldResolutionInput = z.infer<typeof riskHoldResolutionSchema>;
