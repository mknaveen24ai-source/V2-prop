import type { DataKeyring } from "@propfirm/config/server";
import type { DatabaseTransaction } from "@propfirm/database";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import {
  assertCountriesAllowed,
  assessDateOfBirth,
  kycDateOfBirthInvalid,
  kycEvidenceMissing,
  underMinimumAge,
  type CountryClaim,
} from "../domain/index.js";
import { NoneGeoIpResolver, type GeoIpResolver } from "../domain/geo-ip-resolver.js";
import type { SanctionsScreener } from "./sanctions-screener.js";

type Executor = Pick<DatabaseTransaction, "query">;

export const COMPLIANCE_GATES = Symbol("COMPLIANCE_GATES");

export interface PayoutComplianceInput {
  readonly payoutId: string;
  readonly userId: string;
}

export interface PayoutRequestComplianceInput {
  readonly userId: string;
  /** The funded account being paid out, or null for a competition prize (COMPETITION KYC case). */
  readonly fundedAccountId: string | null;
  readonly clientIp?: string | undefined;
}

/** F-03 payout-time compliance (restricted jurisdiction, age, sanctions/PEP screening). */
export interface PayoutComplianceCheck {
  /** Called by the release gate at APPROVE, MARK_PROCESSING and PAID, inside the payout's lock. */
  assertPayoutCompliant(
    transaction: DatabaseTransaction,
    input: PayoutComplianceInput,
  ): Promise<void>;
}

/** Called when a trader requests a payout (country sources, IP and age; screening is a release step). */
export interface PayoutRequestComplianceCheck {
  assertRequestCompliant(
    transaction: DatabaseTransaction,
    input: PayoutRequestComplianceInput,
  ): Promise<void>;
}

export interface ComplianceGatesOptions {
  readonly kycKeyring: DataKeyring;
  readonly screener: SanctionsScreener;
  readonly geoIp?: GeoIpResolver;
  readonly now?: () => Date;
}

interface KycSubmissionEvidence {
  readonly kycCaseId: string;
  readonly country: string;
  readonly dateOfBirthEncrypted: string;
}

/**
 * F-03 server-side gates (DECISIONS.md D-08, D-41, D-42, D-43). Each gate reads every country source
 * it has (declared, profile, latest KYC, IP when a resolver answers) and checks them independently.
 * KYC timing is unchanged: KYC is still required before funding/payout, not before purchase.
 */
export class ComplianceGates implements PayoutComplianceCheck, PayoutRequestComplianceCheck {
  readonly #cipher: FieldCipher;
  readonly #screener: SanctionsScreener;
  readonly #geoIp: GeoIpResolver;
  readonly #now: () => Date;

  constructor(options: ComplianceGatesOptions) {
    this.#cipher = new FieldCipher(options.kycKeyring, "base64");
    this.#screener = options.screener;
    this.#geoIp = options.geoIp ?? new NoneGeoIpResolver();
    this.#now = options.now ?? (() => new Date());
  }

  /** Signup: the declared country and the IP country. */
  async assertRegistrationAllowed(input: {
    readonly declaredCountry: string;
    readonly ip: string | undefined;
  }): Promise<void> {
    assertCountriesAllowed([
      ["DECLARED", input.declaredCountry],
      ["IP", await this.#geoIp.countryOf(input.ip)],
    ]);
  }

  /** Checkout: profile country, the user's latest KYC country and the IP country. */
  async assertCheckoutAllowed(
    executor: Executor,
    input: { readonly userId: string; readonly ip: string | undefined },
  ): Promise<void> {
    assertCountriesAllowed([
      ...(await this.#storedCountries(executor, input.userId)),
      ["IP", await this.#geoIp.countryOf(input.ip)],
    ]);
  }

  /** Payout request: KYC (approved case and latest submission), profile country, IP and age. */
  async assertRequestCompliant(
    executor: Executor,
    input: PayoutRequestComplianceInput,
  ): Promise<void> {
    const evidence = await this.#approvedKycEvidence(executor, input.userId, input.fundedAccountId);
    assertCountriesAllowed([
      ...(await this.#storedCountries(executor, input.userId)),
      ["KYC", evidence.country],
      ["IP", await this.#geoIp.countryOf(input.clientIp)],
    ]);
    this.#assertAdult(evidence);
  }

  /**
   * Payout release (APPROVE, MARK_PROCESSING, PAID), called inside the payout's locked transaction:
   * restricted country, age from the decrypted KYC date of birth, then sanctions/PEP screening.
   * There is no request IP at release time, so the IP source is not consulted.
   */
  async assertPayoutCompliant(executor: Executor, input: PayoutComplianceInput): Promise<void> {
    const payout = await executor.query<{
      payout_type: string;
      funded_account_id: string | null;
    }>("SELECT payout_type,funded_account_id FROM payout_requests WHERE id=$1", [input.payoutId]);
    const row = payout.rows[0];
    if (row === undefined) throw new Error("PAYOUT_NOT_FOUND");
    const evidence = await this.#approvedKycEvidence(
      executor,
      input.userId,
      row.payout_type === "COMPETITION_PRIZE" ? null : row.funded_account_id,
    );
    assertCountriesAllowed([
      ...(await this.#storedCountries(executor, input.userId)),
      ["KYC", evidence.country],
    ]);
    this.#assertAdult(evidence);
    await this.#screener.assertScreened(executor, {
      kycCaseId: evidence.kycCaseId,
      userId: input.userId,
    });
  }

  #assertAdult(evidence: KycSubmissionEvidence): void {
    let dateOfBirth: string;
    try {
      dateOfBirth = this.#cipher.decrypt(evidence.dateOfBirthEncrypted);
    } catch {
      throw kycEvidenceMissing("date of birth cannot be decrypted");
    }
    switch (assessDateOfBirth(dateOfBirth, this.#now())) {
      case "OK":
        return;
      case "UNDER_MINIMUM_AGE":
        throw underMinimumAge();
      default:
        throw kycDateOfBirthInvalid();
    }
  }

  /** Profile country plus the country of the user's most recent KYC submission of any case. */
  async #storedCountries(executor: Executor, userId: string): Promise<CountryClaim[]> {
    const [profile, latestKyc] = await Promise.all([
      executor.query<{ country_code: string }>(
        "SELECT country_code FROM trader_profiles WHERE user_id=$1",
        [userId],
      ),
      executor.query<{ country_code: string }>(
        `SELECT submission.country_code FROM kyc_submissions submission
           JOIN kyc_cases kyc ON kyc.id=submission.kyc_case_id
          WHERE kyc.user_id=$1 ORDER BY submission.submitted_at DESC, submission.id DESC LIMIT 1`,
        [userId],
      ),
    ]);
    return [
      ["PROFILE", profile.rows[0]?.country_code],
      ["KYC", latestKyc.rows[0]?.country_code],
    ];
  }

  /**
   * The latest submission of the approved KYC case that covers the payout: the funded account's
   * source-challenge case, or the COMPETITION case for a prize.
   */
  async #approvedKycEvidence(
    executor: Executor,
    userId: string,
    fundedAccountId: string | null,
  ): Promise<KycSubmissionEvidence> {
    const kycCase =
      fundedAccountId === null
        ? await executor.query<{ id: string }>(
            `SELECT id FROM kyc_cases
              WHERE user_id=$1 AND trigger_type='COMPETITION' AND status='APPROVED'
              ORDER BY reviewed_at DESC NULLS LAST, id DESC LIMIT 1`,
            [userId],
          )
        : await executor.query<{ id: string }>(
            `SELECT kyc.id FROM kyc_cases kyc
               JOIN funded_accounts funded ON funded.source_challenge_id=kyc.source_challenge_id
              WHERE funded.id=$1 AND kyc.user_id=$2 AND kyc.status='APPROVED'
              ORDER BY kyc.reviewed_at DESC NULLS LAST, kyc.id DESC LIMIT 1`,
            [fundedAccountId, userId],
          );
    const caseId = kycCase.rows[0]?.id;
    if (caseId === undefined) throw new Error("PAYOUT_KYC_REQUIRED");
    const submission = await executor.query<{
      country_code: string;
      date_of_birth_encrypted: string;
    }>(
      `SELECT country_code,date_of_birth_encrypted FROM kyc_submissions
        WHERE kyc_case_id=$1 ORDER BY submission_number DESC LIMIT 1`,
      [caseId],
    );
    const row = submission.rows[0];
    if (row === undefined) throw kycEvidenceMissing("approved KYC case has no submission");
    return {
      kycCaseId: caseId,
      country: row.country_code,
      dateOfBirthEncrypted: row.date_of_birth_encrypted,
    };
  }
}
