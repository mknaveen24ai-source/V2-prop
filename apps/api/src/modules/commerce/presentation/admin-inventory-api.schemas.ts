import { z } from "zod";
import { postgresUuidSchema } from "./postgres-uuid.schema.js";

const decimalPercent = z.string().regex(/^(?:0|[1-9]\d?)(?:\.\d{1,2})?$|^100(?:\.0{1,2})?$/);

export const createInventoryWindowSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    modelId: postgresUuidSchema,
    accountSize: z.enum(["5000", "10000", "25000", "50000", "100000", "200000"]),
    mode: z.enum(["LIMITED", "UNLIMITED"]),
    overlapMode: z.enum(["ADDITIVE", "EXCLUSIVE"]),
    priorityRank: z.number().int().min(0).nullable().default(null),
    allocatedQuantity: z.number().int().min(0).nullable().default(null),
    startAt: z.coerce.date(),
    endAt: z.coerce.date().nullable().default(null),
    reservationDurationMinutes: z.number().int().min(5).max(60).default(10),
    lowStockThresholdPercent: decimalPercent.default("10"),
    visibility: z.enum(["DISPLAYED", "HIDDEN"]).default("DISPLAYED"),
    reason: z.string().trim().min(3).max(500),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.mode === "LIMITED" && value.allocatedQuantity === null) {
      context.addIssue({ code: "custom", path: ["allocatedQuantity"], message: "Required" });
    }
    if (value.mode === "UNLIMITED" && value.allocatedQuantity !== null) {
      context.addIssue({ code: "custom", path: ["allocatedQuantity"], message: "Must be null" });
    }
    if (value.overlapMode === "EXCLUSIVE" && value.priorityRank === null) {
      context.addIssue({ code: "custom", path: ["priorityRank"], message: "Required" });
    }
    if (value.overlapMode === "ADDITIVE" && value.priorityRank !== null) {
      context.addIssue({ code: "custom", path: ["priorityRank"], message: "Must be null" });
    }
    if (value.endAt !== null && value.endAt <= value.startAt) {
      context.addIssue({ code: "custom", path: ["endAt"], message: "Must be after startAt" });
    }
  });

export const updateInventoryWindowSchema = z
  .object({
    expectedVersion: z.string().regex(/^\d+$/),
    reason: z.string().trim().min(3).max(500),
    patch: z
      .object({
        name: z.string().trim().min(1).max(160).optional(),
        mode: z.enum(["LIMITED", "UNLIMITED"]).optional(),
        overlapMode: z.enum(["ADDITIVE", "EXCLUSIVE"]).optional(),
        priorityRank: z.number().int().min(0).nullable().optional(),
        allocatedQuantity: z.number().int().min(0).nullable().optional(),
        endAt: z.coerce.date().nullable().optional(),
        reservationDurationMinutes: z.number().int().min(5).max(60).optional(),
        lowStockThresholdPercent: decimalPercent.optional(),
        status: z.enum(["ACTIVE", "PAUSED", "ENDED"]).optional(),
        visibility: z.enum(["DISPLAYED", "HIDDEN"]).optional(),
      })
      .strict()
      .refine((patch) => Object.keys(patch).length > 0, "At least one change is required"),
  })
  .strict();

export type CreateInventoryWindowRequest = z.infer<typeof createInventoryWindowSchema>;
export type UpdateInventoryWindowRequest = z.infer<typeof updateInventoryWindowSchema>;
