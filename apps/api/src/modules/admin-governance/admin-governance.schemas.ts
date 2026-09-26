import { z } from "zod";
import { ADMIN_PERMISSIONS } from "../auth/admin/index.js";

const reason = z.string().trim().min(3).max(2000);
const permissions = z.array(z.enum(ADMIN_PERMISSIONS)).max(ADMIN_PERMISSIONS.length);

export const auditFiltersSchema = z
  .object({
    actor: z.string().trim().min(1).max(320).optional(),
    action: z.string().trim().min(1).max(120).optional(),
    entityType: z.string().trim().min(1).max(120).optional(),
    entityId: z.string().trim().min(1).max(200).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    requestId: z.string().trim().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict()
  .refine((value) => value.from === undefined || value.to === undefined || value.from <= value.to, {
    message: "from must not be after to",
  });

export const adminListFiltersSchema = z
  .object({
    query: z.string().trim().min(1).max(320).optional(),
    role: z.enum(["ADMIN", "SUPER_ADMIN"]).optional(),
    status: z.enum(["INVITED", "ACTIVE", "SUSPENDED", "DEACTIVATED"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export const createAdminSchema = z
  .object({
    email: z.string().trim().email().max(320),
    displayName: z.string().trim().min(2).max(120),
    role: z.enum(["ADMIN", "SUPER_ADMIN"]),
    permissions: permissions.default([]),
    reason,
  })
  .strict()
  .refine((value) => value.role === "ADMIN" || value.permissions.length === 0, {
    message: "SUPER_ADMIN receives permissions through its role",
    path: ["permissions"],
  });

export const changeAdminAccessSchema = z
  .object({
    role: z.enum(["ADMIN", "SUPER_ADMIN"]),
    permissions: permissions,
    reason,
  })
  .strict()
  .refine((value) => value.role === "ADMIN" || value.permissions.length === 0, {
    message: "SUPER_ADMIN receives permissions through its role",
    path: ["permissions"],
  });

export const adminReasonSchema = z.object({ reason }).strict();
export const breakGlassActivationSchema = z
  .object({
    reason,
    confirmation: z.literal("ACTIVATE BREAK GLASS"),
  })
  .strict();
export const globalOrderHaltSchema = z
  .object({
    reason,
    idempotencyKey: z.string().uuid(),
    confirmation: z.enum(["HALT NEW ORDERS", "RESUME NEW ORDERS"]),
  })
  .strict();
export const balancePreviewSchema = z
  .object({
    targetBalance: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/),
  })
  .strict();
export const forceSetBalanceSchema = z
  .object({
    targetBalance: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/),
    expectedBalance: z.string().regex(/^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/),
    governanceRequestId: z.string().uuid(),
    reason,
    reference: z.string().trim().max(200).optional(),
    idempotencyKey: z.string().uuid(),
    confirmation: z.literal("SET BALANCE"),
    openPositionsAcknowledged: z.literal(true),
  })
  .strict();

export const invitationSetupSchema = z.object({ token: z.string().min(32).max(512) }).strict();
export const invitationCompleteSchema = z
  .object({
    token: z.string().min(32).max(512),
    password: z.string().min(12).max(256),
    totpCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/),
  })
  .strict();

const governanceAdminAccessSchema = z
  .object({
    actionType: z.literal("ADMIN_ACCESS_REVIEW"),
    targetType: z.literal("ADMIN_IDENTITY"),
    targetId: z.string().uuid(),
    reason,
    payload: z
      .object({
        proposedRole: z.enum(["ADMIN", "SUPER_ADMIN"]).optional(),
        proposedPermissions: permissions.optional(),
      })
      .strict(),
  })
  .strict();

const governanceBalanceSchema = z
  .object({
    actionType: z.literal("FORCE_SET_BALANCE"),
    targetType: z.literal("TRADING_ACCOUNT"),
    targetId: z.string().uuid(),
    reason,
    payload: z
      .object({
        targetBalance: z.string().regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/),
      })
      .strict(),
  })
  .strict();

export const governanceRequestSchema = z.union([
  governanceAdminAccessSchema,
  governanceBalanceSchema,
]);

export const governanceDecisionSchema = z
  .object({ decision: z.enum(["APPROVED", "REJECTED"]), reason })
  .strict();

export const governanceFiltersSchema = z
  .object({
    status: z.enum(["REQUESTED", "APPROVED", "REJECTED"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict();

export type AuditFilters = z.infer<typeof auditFiltersSchema>;
export type AdminListFilters = z.infer<typeof adminListFiltersSchema>;
export type CreateAdminInput = z.infer<typeof createAdminSchema>;
export type ChangeAdminAccessInput = z.infer<typeof changeAdminAccessSchema>;
export type AdminReasonInput = z.infer<typeof adminReasonSchema>;
export type InvitationSetupInput = z.infer<typeof invitationSetupSchema>;
export type InvitationCompleteInput = z.infer<typeof invitationCompleteSchema>;
export type GovernanceRequestInput = z.infer<typeof governanceRequestSchema>;
export type GovernanceDecisionInput = z.infer<typeof governanceDecisionSchema>;
export type GovernanceFilters = z.infer<typeof governanceFiltersSchema>;
