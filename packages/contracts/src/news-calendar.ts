import { z } from "zod";
const utc = z.string().datetime({ precision: 3 });
export const newsWeekSchema = utc.refine((value) => {
  const d = new Date(value);
  return (
    d.getUTCDay() === 1 &&
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0
  );
}, "Week must start Monday 00:00:00.000 UTC");
export const newsEventSchema = z
  .object({
    id: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase()),
    title: z.string().trim().min(1).max(200),
    currency: z.string().regex(/^[A-Z]{3}$/),
    impact: z.enum(["HIGH", "MEDIUM", "LOW"]),
    scheduledAt: utc,
    status: z.enum(["SCHEDULED", "CANCELLED"]),
  })
  .strict();
export const newsDraftSchema = z
  .object({
    weekStart: newsWeekSchema,
    version: z
      .string()
      .regex(/^[1-9]\d{0,17}$/)
      .nullable(),
    events: z.array(newsEventSchema).max(250),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict()
  .superRefine((v, ctx) => {
    const start = Date.parse(v.weekStart),
      ids = new Set<string>();
    for (const e of v.events) {
      if (ids.has(e.id)) ctx.addIssue({ code: "custom", message: "Duplicate event ID" });
      ids.add(e.id);
      if (Date.parse(e.scheduledAt) < start || Date.parse(e.scheduledAt) >= start + 7 * 86400000)
        ctx.addIssue({ code: "custom", message: "Event timestamp must fall within its UTC week" });
    }
  });
export const newsPublishSchema = z
  .object({
    version: z.string().regex(/^[1-9]\d{0,17}$/),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    confirm: z.literal(true),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict();
export type NewsEvent = z.infer<typeof newsEventSchema>;
export type NewsDraft = z.infer<typeof newsDraftSchema>;
export type NewsPublish = z.infer<typeof newsPublishSchema>;
export function newsBlackouts(events: readonly NewsEvent[]) {
  return events.map((e) => ({
    ...e,
    windowStart: new Date(Date.parse(e.scheduledAt) - 180000).toISOString(),
    windowEnd: new Date(Date.parse(e.scheduledAt) + 180000).toISOString(),
  }));
}
export const newsBlackoutSchema = newsEventSchema.extend({ windowStart: utc, windowEnd: utc });
export const newsReviewSchema = z.object({
  weekStart: newsWeekSchema,
  version: z.string(),
  publishedVersion: z.string().nullable(),
  contentHash: z.string(),
  events: z.array(newsBlackoutSchema),
});
export type NewsReview = z.infer<typeof newsReviewSchema>;
export const newsAuditSchema = z.object({
  id: z.string(),
  week_start: utc,
  version: z.string(),
  action: z.string(),
  actor_id: z.string(),
  reason: z.string(),
  evidence: z.unknown(),
  created_at: utc,
});
