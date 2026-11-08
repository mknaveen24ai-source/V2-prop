import { z } from "zod";

export const ADMIN_REAUTH_SCOPES = [
  "EMERGENCY_CLOSE_ALL_POSITIONS",
  "GLOBAL_TRADING_DISABLE",
  "PLATFORM_MODE_CHANGE",
  "BALANCE_ADJUSTMENT",
  "RISK_HOLD_RESOLUTION",
  "PAYOUT_PROVIDER_SEND",
  "PAYOUT_MARK_PAID",
  "PAYOUT_PROCEED",
  "CERTIFICATE_REVOKE",
  "SECURITY_CONFIG_CHANGE",
  "PROVIDER_CREDENTIAL_CHANGE",
  "SESSION_SECURITY_ADMINISTRATION",
  "ADMIN_IDENTITY_MANAGEMENT",
  "ADMIN_GOVERNANCE_DECISION",
  "BREAK_GLASS_ACTIVATION",
  "BREAK_GLASS_ACTION",
  "COMPETITION_GOVERNANCE",
  "NEWS_CALENDAR_PUBLISH",
  "COUPON_FREE_GRANT",
  "COUPON_FUNDED_UNLOCK",
  // L-02: executing an approved data-subject erasure is irreversible.
  "PRIVACY_ERASURE",
  // PV-ROLLING-MODEL-002 Phase 5: single-use proofs for money-affecting configuration and finance.
  "AFFILIATE_COMMISSION_CHANGE",
  "AFFILIATE_DISCOUNT_CHANGE",
  "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
  "AFFILIATE_WITHDRAWAL_DECISION",
  "BILLING_RECEIPT_RELEASE",
  // PV-ROLLING-MODEL-002 Phase 8: narrowly named single-use proofs for guarded Admin adapters.
  "RISK_BOUNDARY_DAY_RELEASE",
  "EVALUATION_RECONCILIATION_RESOLVE",
  "SUBSCRIPTION_PRICE_PUBLISH",
] as const;

const email = z.string().trim().email().max(320);

export const adminLoginSchema = z
  .object({
    email,
    password: z.string().min(1).max(256),
    deviceId: z.string().max(200).optional(),
  })
  .strict();

export const adminSecondFactorSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().trim().min(16).max(256).optional(),
  })
  .strict()
  .refine((value) => (value.code === undefined) !== (value.recoveryCode === undefined), {
    message: "Provide exactly one second factor",
  });

export const adminReauthSchema = z
  .object({
    password: z.string().min(1).max(256),
    totpCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/),
    scope: z.enum(ADMIN_REAUTH_SCOPES),
  })
  .strict();

export type AdminLoginInput = z.infer<typeof adminLoginSchema>;
export type AdminSecondFactorInput = z.infer<typeof adminSecondFactorSchema>;
export type AdminReauthInput = z.infer<typeof adminReauthSchema>;
export type AdminReauthScope = (typeof ADMIN_REAUTH_SCOPES)[number];
