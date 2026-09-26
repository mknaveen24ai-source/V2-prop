import { z } from "zod";

const utcDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use an ISO calendar date (YYYY-MM-DD)");

export const adminAnalyticsFiltersSchema = z
  .object({
    from: utcDate.optional(),
    to: utcDate.optional(),
  })
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: "The analytics start date must not be after the end date",
    path: ["from"],
  });

export type AdminAnalyticsFilters = z.infer<typeof adminAnalyticsFiltersSchema>;
