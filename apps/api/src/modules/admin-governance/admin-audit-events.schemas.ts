import { z } from "zod";

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:\-/]*$/, "Use letters, digits and . _ : - / only");

/** Keyset cursor over (occurred_at, id): the exact microsecond timestamp as text plus the row id. */
const cursor = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9_-]+$/)
  .transform((value, context) => {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
      return z
        .object({
          at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
          id: z.string().uuid(),
        })
        .strict()
        .parse(parsed);
    } catch {
      context.addIssue({ code: "custom", message: "Invalid cursor" });
      return z.NEVER;
    }
  });

export const adminAuditEventFiltersSchema = z
  .object({
    actorId: z.string().uuid().optional(),
    action: identifier.optional(),
    targetType: identifier.optional(),
    targetId: z.string().trim().min(1).max(200).optional(),
    requestId: z.string().trim().min(1).max(200).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: cursor.optional(),
  })
  .strict()
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: "from must not be after to",
  });

export type AdminAuditEventFilters = z.infer<typeof adminAuditEventFiltersSchema>;

export function encodeAuditCursor(position: { readonly at: string; readonly id: string }): string {
  return Buffer.from(JSON.stringify({ at: position.at, id: position.id }), "utf8").toString(
    "base64url",
  );
}
