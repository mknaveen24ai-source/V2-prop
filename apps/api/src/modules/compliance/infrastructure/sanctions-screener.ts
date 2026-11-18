import type { ApiConfig } from "@propfirm/config/server";
import type { DatabaseTransaction } from "@propfirm/database";
import {
  screeningMatch,
  screeningNotConfigured,
  screeningRequired,
} from "../domain/compliance-errors.js";
import {
  effectiveScreeningState,
  type ScreeningAttestationFact,
} from "../domain/screening-state.js";

type Executor = Pick<DatabaseTransaction, "query">;

export interface SanctionsScreeningSubject {
  /** The approved KYC case that covers the payout (funded account case or COMPETITION case). */
  readonly kycCaseId: string;
  /** F-04 (D-90): the case's owner. A match on any of the person's KYC cases blocks the payout. */
  readonly userId: string;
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
 * until the covering case has an attestation and the person's effective screening state is clear
 * (F-04, D-90): a match recorded on any of the person's cases stays in force until a strictly later
 * NO_MATCH with FALSE_POSITIVE_CLEARED, and a CONFIRMED_HIT match never clears. This read side is
 * the enforcement, so a row inserted outside the KYC service cannot release money either.
 */
export class ManualAttestationScreener implements SanctionsScreener {
  readonly adapter = "manual";

  async assertScreened(executor: Executor, subject: SanctionsScreeningSubject): Promise<void> {
    const attestations = await executor.query<{
      id: string;
      kyc_case_id: string;
      outcome: string;
      reason_codes: string[];
      attested_at_micros: string;
    }>(
      `SELECT attestation.id::text,attestation.kyc_case_id::text,attestation.outcome,
              attestation.reason_codes,
              (extract(epoch FROM attestation.attested_at)*1000000)::bigint::text AS attested_at_micros
         FROM kyc_screening_attestations attestation
         JOIN kyc_cases kyc ON kyc.id=attestation.kyc_case_id
        WHERE kyc.user_id=$1`,
      [subject.userId],
    );
    if (!attestations.rows.some((row) => row.kyc_case_id === subject.kycCaseId)) {
      throw screeningRequired(
        "Sanctions/PEP screening is not recorded for this KYC case; record the screening result before releasing the payout.",
      );
    }
    const state = effectiveScreeningState(attestations.rows.map(screeningFact));
    if (state.state !== "CLEAR") {
      throw screeningMatch(
        state.state === "MATCH" && !state.clearable
          ? "A sanctions/PEP match recorded as a confirmed hit is on file for this person; payout release is blocked."
          : "A sanctions/PEP match or possible match is recorded for this person and has not been cleared with FALSE_POSITIVE_CLEARED; payout release is blocked pending compliance review.",
      );
    }
  }
}

/** A database attestation row as the pure screening-state input. */
export function screeningFact(row: {
  readonly id: string;
  readonly outcome: string;
  readonly reason_codes: readonly string[];
  readonly attested_at_micros: string;
}): ScreeningAttestationFact {
  return {
    id: row.id,
    outcome: row.outcome,
    reasonCodes: row.reason_codes,
    attestedAtMicros: BigInt(row.attested_at_micros),
  };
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
