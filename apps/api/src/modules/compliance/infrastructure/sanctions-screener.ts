import type { ApiConfig } from "@propfirm/config/server";
import type { DatabaseTransaction } from "@propfirm/database";
import {
  screeningMatch,
  screeningNotConfigured,
  screeningRequired,
} from "../domain/compliance-errors.js";

type Executor = Pick<DatabaseTransaction, "query">;

export interface SanctionsScreeningSubject {
  /** The approved KYC case that covers the payout (funded account case or COMPETITION case). */
  readonly kycCaseId: string;
}

/**
 * F-03 sanctions / PEP screening (DECISIONS.md D-17, D-42).
 *
 * `assertScreened` returns when the applicant is cleared and throws a `ComplianceGateError` (code
 * prefix `SANCTIONS_`) otherwise; its message is for the Admin who is releasing the payout and holds
 * no personal data. A vendor adapter (ComplyAdvantage, Sumsub, ...) is a further implementation of
 * this interface selected in `createSanctionsScreener`; nothing else changes.
 */
export interface SanctionsScreener {
  readonly adapter: string;
  assertScreened(executor: Executor, subject: SanctionsScreeningSubject): Promise<void>;
}

/**
 * Production default (D-42): the founder screens applicants manually during KYC review and records
 * "screened against sanctions and PEP lists: no match" when approving. Payout release is blocked
 * until the latest recorded attestation of the case is NO_MATCH.
 */
export class ManualAttestationScreener implements SanctionsScreener {
  readonly adapter = "manual";

  async assertScreened(executor: Executor, subject: SanctionsScreeningSubject): Promise<void> {
    const latest = await executor.query<{ outcome: string }>(
      `SELECT outcome FROM kyc_screening_attestations
        WHERE kyc_case_id=$1 ORDER BY attested_at DESC, id DESC LIMIT 1`,
      [subject.kycCaseId],
    );
    const outcome = latest.rows[0]?.outcome;
    if (outcome === undefined) {
      throw screeningRequired(
        "Sanctions/PEP screening is not recorded for this KYC case; record the screening result before releasing the payout.",
      );
    }
    if (outcome !== "NO_MATCH") {
      throw screeningMatch(
        "The recorded sanctions/PEP screening for this KYC case is not a clear no-match; payout release is blocked pending compliance review.",
      );
    }
  }
}

/**
 * Pass-through for local development and tests. It fails closed everywhere else: in staging and
 * production it blocks payout release with a clear admin message until a real adapter is chosen.
 */
export class StubSanctionsScreener implements SanctionsScreener {
  readonly adapter = "stub";

  constructor(private readonly appEnv: ApiConfig["appEnv"]) {}

  assertScreened(): Promise<void> {
    if (this.appEnv === "local" || this.appEnv === "test") return Promise.resolve();
    return Promise.reject(
      screeningNotConfigured(
        "Sanctions/PEP screening is not configured; payout approval is blocked. Set SANCTIONS_SCREENING_ADAPTER=manual or wire a screening vendor.",
      ),
    );
  }
}

export function createSanctionsScreener(
  config: Pick<ApiConfig, "appEnv" | "compliance">,
): SanctionsScreener {
  switch (config.compliance.sanctionsScreening.adapter) {
    case "manual":
      return new ManualAttestationScreener();
    case "stub":
      return new StubSanctionsScreener(config.appEnv);
  }
}
