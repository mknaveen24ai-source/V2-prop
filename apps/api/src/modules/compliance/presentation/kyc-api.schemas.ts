import { z } from "zod";
import { KYC_SCREENING_LISTS, KYC_SCREENING_OUTCOMES } from "@propfirm/database";
import { assessDateOfBirth } from "../domain/minimum-age.js";
import { KYC_DOCUMENT_MAX_BASE64_CHARACTERS } from "../domain/kyc-upload-limits.js";

/** Reason codes the reviewer can attach to a screening record: codes only, never names or free text. */
export const KYC_SCREENING_REASON_CODES = [
  "NO_HIT",
  "FALSE_POSITIVE_CLEARED",
  "ESCALATED_FOR_REVIEW",
  "CONFIRMED_HIT",
] as const;

/** D-17 / D-42: the founder's recorded sanctions and PEP screening of the applicant. */
export const kycScreeningSchema = z
  .object({
    outcome: z.enum(KYC_SCREENING_OUTCOMES),
    listsChecked: z
      .array(z.enum(KYC_SCREENING_LISTS))
      .min(1)
      .max(KYC_SCREENING_LISTS.length)
      .refine((lists) => new Set(lists).size === lists.length, "Lists must be unique"),
    reasonCodes: z.array(z.enum(KYC_SCREENING_REASON_CODES)).max(4).default([]),
  })
  .strict()
  .refine(
    (screening) =>
      screening.outcome !== "NO_MATCH" ||
      (screening.listsChecked.includes("PEP") &&
        screening.listsChecked.some((list) => list.startsWith("SANCTIONS_"))),
    {
      message: "A no-match result must cover a sanctions list and the PEP list",
      path: ["listsChecked"],
    },
  );

const kycDocumentSchema = z
  .object({
    kind: z.enum(["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"]),
    contentType: z.enum(["image/jpeg", "image/png", "application/pdf"]),
    base64: z.string().min(4).max(KYC_DOCUMENT_MAX_BASE64_CHARACTERS),
  })
  .strict();

export const submitKycSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    // F-03: a real calendar date that is not in the future. The 18+ rule is enforced by the service,
    // which answers with its own stable code (KYC_UNDER_MINIMUM_AGE).
    dateOfBirth: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((value) => {
        const verdict = assessDateOfBirth(value, new Date());
        return verdict !== "INVALID" && verdict !== "IN_THE_FUTURE";
      }, "Date of birth is not valid"),
    residentialAddress: z.string().trim().min(5).max(500),
    countryCode: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{2}$/),
    phone: z
      .string()
      .trim()
      .regex(/^\+[1-9]\d{6,14}$/),
    documents: z.array(kycDocumentSchema).length(3),
  })
  .strict();

export const startKycReviewSchema = z
  .object({ expectedVersion: z.string().regex(/^\d+$/) })
  .strict();

export const decideKycSchema = z
  .object({
    expectedVersion: z.string().regex(/^\d+$/),
    action: z.enum(["APPROVE", "REJECT", "REQUEST_RESUBMISSION"]),
    internalReason: z.string().trim().min(3).max(1000),
    customerSafeReason: z.string().trim().min(3).max(500).nullable().default(null),
    requiredCorrections: z.array(z.string().trim().min(1).max(300)).max(20).default([]),
    // Required to approve; optional on the other decisions (a match found while rejecting is recorded).
    screening: kycScreeningSchema.optional(),
  })
  .strict();

export const recordKycScreeningSchema = z.object({ screening: kycScreeningSchema }).strict();

export type SubmitKycRequest = z.infer<typeof submitKycSchema>;
export type StartKycReviewRequest = z.infer<typeof startKycReviewSchema>;
export type DecideKycRequest = z.infer<typeof decideKycSchema>;
export type KycScreeningRequest = z.infer<typeof kycScreeningSchema>;
export type RecordKycScreeningRequest = z.infer<typeof recordKycScreeningSchema>;
