import { z } from "zod";

const accountPurpose = z.enum(["CHALLENGE", "FUNDED", "COMPETITION"] as const);
const accountStatus = z.enum([
  "PENDING",
  "ACTIVE",
  "LOCKED",
  "BREACH_PROCESSING",
  "FAILED",
  "CLOSED",
  "ARCHIVED",
] as const);

export const accountListFiltersSchema = z
  .object({
    query: z.string().trim().min(1).max(200).optional(),
    ownerId: z.string().uuid().optional(),
    purpose: accountPurpose.optional(),
    status: accountStatus.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const accountDeletionPreviewSchema = z
  .object({
    reason: z.string().trim().min(3).max(2_000),
  })
  .strict();

export type AccountListFilters = z.infer<typeof accountListFiltersSchema>;
export type AccountDeletionPreviewInput = z.infer<typeof accountDeletionPreviewSchema>;

export const accountStatusMutationSchema = z
  .object({ reason: z.string().trim().min(3).max(2000), idempotencyKey: z.string().uuid() })
  .strict();
export type AccountStatusMutationInput = z.infer<typeof accountStatusMutationSchema>;
