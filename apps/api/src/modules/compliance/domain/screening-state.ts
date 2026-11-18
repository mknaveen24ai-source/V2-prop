/**
 * F-04 (DECISIONS.md D-90): the effective sanctions/PEP screening state of a person.
 *
 * The attestation table is append-only, so a recorded match is never deleted. A match stays in
 * force until a later NO_MATCH that carries the reason code FALSE_POSITIVE_CLEARED, recorded
 * strictly after it. A plain NO_MATCH does not clear a match. A match recorded with CONFIRMED_HIT
 * can never be cleared. Pure: the payout release gate and the KYC service both decide with it.
 */

export const SCREENING_CLEARANCE_REASON = "FALSE_POSITIVE_CLEARED";
export const SCREENING_CONFIRMED_HIT_REASON = "CONFIRMED_HIT";

export interface ScreeningAttestationFact {
  readonly id: string;
  readonly outcome: string;
  readonly reasonCodes: readonly string[];
  /**
   * `attested_at` in whole microseconds since the epoch. PostgreSQL keeps microseconds and a JS
   * Date keeps only milliseconds, so "strictly later" is compared on this exact value.
   */
  readonly attestedAtMicros: bigint;
}

export type EffectiveScreeningState =
  | { readonly state: "REQUIRED" }
  | { readonly state: "CLEAR" }
  | {
      readonly state: "MATCH";
      /** The newest match that is still in force (a confirmed hit first, when there is one). */
      readonly matchAttestationId: string;
      /** False when a match in force was recorded with CONFIRMED_HIT. */
      readonly clearable: boolean;
    };

export function microsFromDate(date: Date): bigint {
  return BigInt(date.getTime()) * 1000n;
}

function newestFirst(left: ScreeningAttestationFact, right: ScreeningAttestationFact): number {
  if (left.attestedAtMicros !== right.attestedAtMicros) {
    return left.attestedAtMicros > right.attestedAtMicros ? -1 : 1;
  }
  return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
}

/** Any outcome other than NO_MATCH counts as a match, so an unknown outcome fails closed. */
function isMatch(row: ScreeningAttestationFact): boolean {
  return row.outcome !== "NO_MATCH";
}

/** The matches still in force, newest first: every confirmed hit, and every match that no strictly
 * later FALSE_POSITIVE_CLEARED no-match has cleared. */
function matchesInForce(rows: readonly ScreeningAttestationFact[]): {
  readonly confirmed: ScreeningAttestationFact | undefined;
  readonly inForce: readonly ScreeningAttestationFact[];
} {
  const matches = rows.filter(isMatch).sort(newestFirst);
  let latestClearance: bigint | undefined;
  for (const row of rows) {
    if (isMatch(row) || !row.reasonCodes.includes(SCREENING_CLEARANCE_REASON)) continue;
    if (latestClearance === undefined || row.attestedAtMicros > latestClearance) {
      latestClearance = row.attestedAtMicros;
    }
  }
  const isConfirmed = (row: ScreeningAttestationFact) =>
    row.reasonCodes.includes(SCREENING_CONFIRMED_HIT_REASON);
  return {
    confirmed: matches.find(isConfirmed),
    // A clearance with the same timestamp as a match does not clear it: ties have no order.
    inForce: matches.filter(
      (row) =>
        isConfirmed(row) ||
        latestClearance === undefined ||
        row.attestedAtMicros >= latestClearance,
    ),
  };
}

export function effectiveScreeningState(
  rows: readonly ScreeningAttestationFact[],
): EffectiveScreeningState {
  if (rows.length === 0) return { state: "REQUIRED" };
  const { confirmed, inForce } = matchesInForce(rows);
  if (confirmed !== undefined) {
    return { state: "MATCH", matchAttestationId: confirmed.id, clearable: false };
  }
  const newest = inForce[0];
  if (newest !== undefined) {
    return { state: "MATCH", matchAttestationId: newest.id, clearable: true };
  }
  return { state: "CLEAR" };
}

export interface ScreeningCandidate {
  readonly outcome: string;
  readonly reasonCodes: readonly string[];
  /** The time the request carries (taken before any lock). */
  readonly givenAtMicros: bigint;
}

export interface ScreeningEvaluation {
  readonly before: EffectiveScreeningState;
  readonly after: EffectiveScreeningState;
  /** Every match in force before the candidate that the candidate clears, newest first. */
  readonly clearedAttestationIds: readonly string[];
  /**
   * The exact time to store: the given time, or 1 microsecond after the person's newest row when
   * the given time is not later. Under the person's screening lock this keeps the stored order equal
   * to the commit order, so a match recorded after a clearance can never count as cleared by it.
   */
  readonly attestedAtMicros: bigint;
}

/** F-04 review fix: the person's state before and after recording `candidate`. */
export function evaluateScreeningCandidate(
  rows: readonly ScreeningAttestationFact[],
  candidate: ScreeningCandidate,
): ScreeningEvaluation {
  let attestedAtMicros = candidate.givenAtMicros;
  for (const row of rows) {
    if (row.attestedAtMicros >= attestedAtMicros) attestedAtMicros = row.attestedAtMicros + 1n;
  }
  const before = effectiveScreeningState(rows);
  const after = effectiveScreeningState([
    ...rows,
    {
      id: "candidate",
      outcome: candidate.outcome,
      reasonCodes: candidate.reasonCodes,
      attestedAtMicros,
    },
  ]);
  return {
    before,
    after,
    clearedAttestationIds:
      before.state === "MATCH" && after.state === "CLEAR"
        ? matchesInForce(rows).inForce.map((row) => row.id)
        : [],
    attestedAtMicros,
  };
}

/** ISO 8601 UTC; the usual millisecond form when exact, otherwise six fraction digits. */
export function isoFromMicros(micros: bigint): string {
  const remainder = ((micros % 1000n) + 1000n) % 1000n;
  const iso = new Date(Number((micros - remainder) / 1000n)).toISOString();
  if (remainder === 0n) return iso;
  return `${iso.slice(0, -1)}${remainder.toString().padStart(3, "0")}Z`;
}
