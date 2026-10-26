import { randomUUID } from "node:crypto";
import { loadApiConfig } from "@propfirm/config/server";
import type { DatabaseClient } from "@propfirm/database";
import { FieldCipher } from "../../../platform/security/field-encryption.js";

export interface KycEvidenceFixtureInput {
  readonly kycCaseId: string;
  /** ISO 3166-1 alpha-2; defaults to an allowed country. */
  readonly countryCode?: string;
  /** `YYYY-MM-DD`; defaults to an adult applicant. */
  readonly dateOfBirth?: string;
  readonly submissionNumber?: number;
  readonly submittedAt?: Date;
}

/**
 * Test fixture: the identity evidence an approved KYC case carries in production (F-03 gates read the
 * latest submission's country and decrypt its date of birth). Encrypts with the real KYC `FieldCipher`
 * and keyring, so the fixtures exercise the same decryption path as the gates.
 */
export async function seedKycEvidence(
  database: Pick<DatabaseClient, "query">,
  input: KycEvidenceFixtureInput,
): Promise<string> {
  const cipher = new FieldCipher(loadApiConfig().dataProtection.kyc.keyring, "base64");
  const id = randomUUID();
  await database.query(
    `INSERT INTO kyc_submissions
       (id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
        date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,
        submitted_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      id,
      input.kycCaseId,
      input.submissionNumber ?? 1,
      cipher.encrypt("Test"),
      cipher.encrypt("Trader"),
      cipher.encrypt(input.dateOfBirth ?? "1990-01-02"),
      cipher.encrypt("1 Test Street, Zurich"),
      input.countryCode ?? "CH",
      cipher.encrypt("+41000000000"),
      input.submittedAt ?? new Date(),
    ],
  );
  return id;
}
