import { z } from "zod";
import { KYC_DOCUMENT_MAX_BASE64_CHARACTERS } from "../domain/kyc-upload-limits.js";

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
    dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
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
  })
  .strict();

export type SubmitKycRequest = z.infer<typeof submitKycSchema>;
export type StartKycReviewRequest = z.infer<typeof startKycReviewSchema>;
export type DecideKycRequest = z.infer<typeof decideKycSchema>;
