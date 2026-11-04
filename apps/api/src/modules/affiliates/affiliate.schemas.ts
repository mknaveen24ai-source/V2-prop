/**
 * Request schemas of the affiliate Admin API and the own-account withdrawal routes
 * (PV-ROLLING-MODEL-002 design 6). Every schema is `.strict()`: an unknown field is a refusal.
 * Configuration fields have no defaults (D10/D18): an absent field stays unset in a draft and the
 * activation gate names what is missing.
 */
import { z } from "zod";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";

export const adminReason = z.string().trim().min(3).max(1000);
/** `Idempotency-Key` header value: 1..128 characters of a conservative alphabet. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const versionNumber = z.number().int().min(0).max(2_147_483_647);
const decimalText = z
  .string()
  .trim()
  .regex(/^-?\d{1,16}(\.\d{1,16})?$/);
const nonNegativeDecimalText = z
  .string()
  .trim()
  .regex(/^\d{1,16}(\.\d{1,16})?$/);
const instant = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));

// ---------------------------------------------------------------- code commission settings

export const commissionSettingsSchema = z
  .object({
    /** Percent 0..100 (8 dp), or `null` to disable the override (the tier default applies). */
    ratePct: decimalText.nullable(),
    reason: adminReason,
    /** The override's current version number (0 when the code has none). */
    expectedVersion: versionNumber,
  })
  .strict();
export type CommissionSettingsInput = z.infer<typeof commissionSettingsSchema>;

// ---------------------------------------------------------------- D10 discount configuration

export const discountFieldsSchema = z
  .object({
    discountType: z.enum(["PERCENTAGE", "FIXED"]).nullable().optional(),
    value: nonNegativeDecimalText.nullable().optional(),
    capKind: z.enum(["NONE", "USD_MAX"]).nullable().optional(),
    capUsd: nonNegativeDecimalText.nullable().optional(),
    validFrom: instant.nullable().optional(),
    validUntil: instant.nullable().optional(),
    eligiblePlans: z
      .array(z.enum(["ONE_STEP", "TWO_STEP"]))
      .max(2)
      .nullable()
      .optional(),
    eligibleSizes: z
      .array(
        z
          .string()
          .trim()
          .regex(/^\d{1,12}$/),
      )
      .max(5)
      .nullable()
      .optional(),
    eligiblePurposes: z
      .array(z.enum(["PURCHASE", "RENEWAL", "REACTIVATION"]))
      .max(3)
      .nullable()
      .optional(),
  })
  .strict();
export type DiscountFieldsInput = z.infer<typeof discountFieldsSchema>;

export const discountDraftSchema = z
  .object({
    fields: discountFieldsSchema,
    reason: adminReason,
    /** The highest version number of the scope so far (0 when none). */
    expectedLatestVersion: versionNumber,
  })
  .strict();
export type DiscountDraftInput = z.infer<typeof discountDraftSchema>;

export const discountDraftPatchSchema = z
  .object({ fields: discountFieldsSchema, reason: adminReason.optional() })
  .strict();
export type DiscountDraftPatchInput = z.infer<typeof discountDraftPatchSchema>;

export const draftReferenceSchema = z.object({ id: postgresUuidSchema }).strict();
export type DraftReferenceInput = z.infer<typeof draftReferenceSchema>;

export const activationSchema = z
  .object({
    reason: adminReason,
    /** The version number being replaced, or `null` when nothing is active. */
    expectedActiveVersion: versionNumber.nullable(),
  })
  .strict();
export type ActivationInput = z.infer<typeof activationSchema>;

export const disableSchema = z.object({ reason: adminReason }).strict();
export type DisableInput = z.infer<typeof disableSchema>;

// ---------------------------------------------------------------- D18 category policy

const allocationPart = z
  .object({
    category: z.enum(["FIRST_PURCHASE", "ORDINARY_RENEWAL"]),
    weeks: z.number().int().min(1).max(52),
  })
  .strict();

export const categoryPolicyValuesSchema = z
  .object({
    /** `{ "2": [{category, weeks}, ...], "3": [...], "4": [...] }`; each key may stay absent. */
    multiweekFirstPurchaseAllocation: z
      .record(z.string().regex(/^[1-9]\d?$/), z.array(allocationPart).min(1).max(8))
      .nullable()
      .optional(),
    firstFundedActivationCategory: z
      .enum(["FIRST_PURCHASE", "ORDINARY_RENEWAL", "REACTIVATION"])
      .nullable()
      .optional(),
    reactivationCountsTowardRenewals: z.boolean().nullable().optional(),
  })
  .strict();
export type CategoryPolicyValuesInput = z.infer<typeof categoryPolicyValuesSchema>;

export const categoryPolicyDraftSchema = z
  .object({
    values: categoryPolicyValuesSchema,
    reason: adminReason,
    expectedLatestVersion: versionNumber,
  })
  .strict();
export type CategoryPolicyDraftInput = z.infer<typeof categoryPolicyDraftSchema>;

export const categoryPolicyPatchSchema = z
  .object({ values: categoryPolicyValuesSchema, reason: adminReason.optional() })
  .strict();
export type CategoryPolicyPatchInput = z.infer<typeof categoryPolicyPatchSchema>;

// ---------------------------------------------------------------- withdrawals (Admin)

export const withdrawalDecisionSchema = z
  .object({
    action: z.enum(["APPROVE", "REJECT"]),
    reason: adminReason,
    expectedVersion: versionNumber,
  })
  .strict();
export type WithdrawalDecisionInput = z.infer<typeof withdrawalDecisionSchema>;

export const withdrawalAttemptSchema = z
  .object({
    outcome: z.enum(["SENT_UNCONFIRMED", "CONFIRMED", "NOT_SENT_PROVEN"]),
    providerReference: z.string().trim().min(1).max(256).optional(),
    evidenceFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    safeNote: z.string().trim().min(1).max(500).optional(),
  })
  .strict();
export type WithdrawalAttemptInput = z.infer<typeof withdrawalAttemptSchema>;

export const withdrawalListSchema = z
  .object({
    status: z.enum(["REQUESTED", "APPROVED", "REJECTED", "PAYMENT_UNKNOWN", "PAID"]).optional(),
  })
  .strict();
export type WithdrawalListInput = z.infer<typeof withdrawalListSchema>;

// ---------------------------------------------------------------- pricing preview (Admin read)

export const pricingPreviewQuerySchema = z
  .object({
    plan: z.enum(["ONE_STEP", "TWO_STEP"]),
    size: z.string().regex(/^\d{1,12}$/),
    weeks: z.coerce.number().int().min(1).max(52),
    purpose: z.enum(["PURCHASE", "RENEWAL", "REACTIVATION"]),
    affiliateCodeId: postgresUuidSchema.optional(),
  })
  .strict();
export type PricingPreviewQuery = z.infer<typeof pricingPreviewQuerySchema>;

export const directoryQuerySchema = z
  .object({ limit: z.coerce.number().int().min(1).max(200).default(100) })
  .strict();
export type DirectoryQuery = z.infer<typeof directoryQuerySchema>;

// ---------------------------------------------------------------- own-account withdrawal

const withdrawalAmount = z.string().regex(/^(?:0|[1-9]\d*)\.\d{8}$/);

export const ownWithdrawalSchema = z
  .object({
    amount: withdrawalAmount,
    /** Password re-entry, as for every other payout request. */
    password: z.string().min(1).max(256),
    destination: z
      .object({
        asset: z.enum(["BTC", "USDT"]),
        network: z.string().trim().min(1).max(64),
        wallet: z.string().trim().min(8).max(256),
        confirmWallet: z.string().trim().min(8).max(256),
      })
      .strict(),
  })
  .strict();
export type OwnWithdrawalInput = z.infer<typeof ownWithdrawalSchema>;
