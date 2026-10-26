import { z } from "zod";
import { POLICY_DOCUMENT_TYPES } from "../domain/index.js";

export const policyTypeParamSchema = z.enum(POLICY_DOCUMENT_TYPES);
export const policyVersionParamSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);

export const acceptPoliciesSchema = z
  .object({ documentIds: z.array(z.string().uuid()).min(1).max(3) })
  .strict();

export const createPolicyDraftSchema = z
  .object({
    documentType: policyTypeParamSchema,
    version: policyVersionParamSchema,
    title: z.string().trim().min(1).max(200),
    content: z.string().min(1).max(200_000),
  })
  .strict();

export const publishPolicySchema = z.object({ effectiveAt: z.coerce.date().optional() }).strict();

export const adminPolicyQuerySchema = z.object({ type: policyTypeParamSchema.optional() }).strict();

export type AcceptPoliciesRequest = z.infer<typeof acceptPoliciesSchema>;
export type CreatePolicyDraftRequest = z.infer<typeof createPolicyDraftSchema>;
export type PublishPolicyRequest = z.infer<typeof publishPolicySchema>;
export type AdminPolicyQuery = z.infer<typeof adminPolicyQuerySchema>;
