import { z } from "zod";

const password = z.string().min(1).max(256);

/** Exports and erasure requests re-check the password, as payout requests do. */
export const requestExportSchema = z.object({ password }).strict();
export const requestErasureSchema = z
  .object({ password, note: z.string().trim().min(1).max(2000).optional() })
  .strict();

export const adminRequestErasureSchema = z
  .object({ userId: z.string().uuid(), note: z.string().trim().min(1).max(2000).optional() })
  .strict();
export const reviewErasureSchema = z
  .object({
    decision: z.enum(["APPROVE", "REJECT"]),
    reason: z.string().trim().min(20).max(4000),
  })
  .strict();
export const erasureListQuerySchema = z
  .object({ status: z.enum(["REQUESTED", "APPROVED", "REJECTED", "COMPLETED"]).optional() })
  .strict();

export type RequestExport = z.infer<typeof requestExportSchema>;
export type RequestErasure = z.infer<typeof requestErasureSchema>;
export type AdminRequestErasure = z.infer<typeof adminRequestErasureSchema>;
export type ReviewErasure = z.infer<typeof reviewErasureSchema>;
export type ErasureListQuery = z.infer<typeof erasureListQuerySchema>;
