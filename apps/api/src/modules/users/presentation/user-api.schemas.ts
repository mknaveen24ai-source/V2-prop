import { z } from "zod";

const nonblank = z.string().trim().min(1);
const optionalBooleanQuery = z
  .enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

export const updateProfileSchema = z
  .object({
    firstName: nonblank.max(100).optional(),
    lastName: nonblank.max(100).optional(),
    countryCode: z
      .string()
      .trim()
      .length(2)
      .transform((value) => value.toUpperCase())
      .optional(),
    marketingConsent: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "At least one profile field is required");

export const adminUserFiltersSchema = z
  .object({
    status: z.enum(["ACTIVE", "SUSPENDED", "DEACTIVATED", "ERASED"] as const).optional(),
    country: z
      .string()
      .trim()
      .length(2)
      .transform((value) => value.toUpperCase())
      .optional(),
    createdFrom: z.coerce.date().optional(),
    createdTo: z.coerce.date().optional(),
    funded: optionalBooleanQuery,
    affiliate: optionalBooleanQuery,
    openSupportTicket: optionalBooleanQuery,
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const adminUserSearchSchema = z
  .object({
    query: nonblank.max(200).optional(),
    statuses: z
      .array(z.enum(["ACTIVE", "SUSPENDED", "DEACTIVATED", "ERASED"] as const))
      .max(3)
      .optional(),
    country: z
      .string()
      .trim()
      .length(2)
      .transform((value) => value.toUpperCase())
      .optional(),
    createdFrom: z.coerce.date().optional(),
    createdTo: z.coerce.date().optional(),
    funded: z.boolean().optional(),
    affiliate: z.boolean().optional(),
    openSupportTicket: z.boolean().optional(),
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();

export const adminReasonSchema = z.object({ reason: nonblank.max(2_000) }).strict();

export type UpdateProfileRequest = z.infer<typeof updateProfileSchema>;
export type AdminUserFilters = z.infer<typeof adminUserFiltersSchema>;
export type AdminUserSearch = z.infer<typeof adminUserSearchSchema>;
export type AdminReasonRequest = z.infer<typeof adminReasonSchema>;
