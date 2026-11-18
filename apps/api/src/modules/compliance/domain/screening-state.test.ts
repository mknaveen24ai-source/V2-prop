import { describe, expect, it } from "vitest";
import {
  effectiveScreeningState,
  evaluateScreeningCandidate,
  isoFromMicros,
  microsFromDate,
  type ScreeningAttestationFact,
} from "./screening-state.js";

const T0 = 1_788_339_600_000_000n; // 2026-09-02T09:00:00.000000Z in microseconds

function row(
  id: string,
  outcome: string,
  offsetMicros: bigint,
  reasonCodes: readonly string[] = [],
): ScreeningAttestationFact {
  return { id, outcome, reasonCodes, attestedAtMicros: T0 + offsetMicros };
}

const SECOND = 1_000_000n;

/** F-04 (D-90): a recorded match stays until an explicit, strictly later false-positive clearance. */
describe("F-04 effective sanctions/PEP screening state", () => {
  it("requires a screening when nothing is recorded", () => {
    expect(effectiveScreeningState([])).toEqual({ state: "REQUIRED" });
  });

  it("is clear when only no-match results are recorded", () => {
    expect(
      effectiveScreeningState([row("a", "NO_MATCH", 0n), row("b", "NO_MATCH", SECOND, ["NO_HIT"])]),
    ).toEqual({ state: "CLEAR" });
  });

  it.each(["SANCTIONS_MATCH", "PEP_MATCH", "POSSIBLE_MATCH"])(
    "blocks when the newest result is %s",
    (outcome) => {
      expect(
        effectiveScreeningState([row("a", "NO_MATCH", 0n), row("m", outcome, SECOND)]),
      ).toEqual({ state: "MATCH", matchAttestationId: "m", clearable: true });
    },
  );

  it("treats an unknown outcome as a match (fails closed)", () => {
    expect(effectiveScreeningState([row("x", "SOMETHING_NEW", 0n)])).toMatchObject({
      state: "MATCH",
      matchAttestationId: "x",
    });
  });

  it("is not cleared by a later plain no-match (no FALSE_POSITIVE_CLEARED code)", () => {
    expect(
      effectiveScreeningState([
        row("m", "POSSIBLE_MATCH", 0n),
        row("n", "NO_MATCH", SECOND, ["NO_HIT"]),
        row("n2", "NO_MATCH", 2n * SECOND),
      ]),
    ).toEqual({ state: "MATCH", matchAttestationId: "m", clearable: true });
  });

  it("is cleared by a strictly later no-match carrying FALSE_POSITIVE_CLEARED, even 1 microsecond later", () => {
    expect(
      effectiveScreeningState([
        row("m", "SANCTIONS_MATCH", 0n),
        row("c", "NO_MATCH", 1n, ["FALSE_POSITIVE_CLEARED"]),
      ]),
    ).toEqual({ state: "CLEAR" });
  });

  it("stays blocked when the clearance has the same timestamp as the match (tie)", () => {
    expect(
      effectiveScreeningState([
        row("m", "PEP_MATCH", 0n),
        row("zzzz", "NO_MATCH", 0n, ["FALSE_POSITIVE_CLEARED"]),
      ]),
    ).toEqual({ state: "MATCH", matchAttestationId: "m", clearable: true });
  });

  it("stays blocked when the clearance is older than the match", () => {
    expect(
      effectiveScreeningState([
        row("c", "NO_MATCH", 0n, ["FALSE_POSITIVE_CLEARED"]),
        row("m", "POSSIBLE_MATCH", SECOND),
      ]),
    ).toEqual({ state: "MATCH", matchAttestationId: "m", clearable: true });
  });

  it("blocks again when a match is recorded after a clearance, and names the new match", () => {
    expect(
      effectiveScreeningState([
        row("m1", "POSSIBLE_MATCH", 0n),
        row("c", "NO_MATCH", SECOND, ["FALSE_POSITIVE_CLEARED"]),
        row("m2", "PEP_MATCH", 2n * SECOND),
        row("n", "NO_MATCH", 3n * SECOND),
      ]),
    ).toEqual({ state: "MATCH", matchAttestationId: "m2", clearable: true });
  });

  it("clears every earlier match with one later clearance and names the newest uncleared match", () => {
    const rows = [
      row("m1", "POSSIBLE_MATCH", 0n),
      row("m2", "SANCTIONS_MATCH", SECOND),
      row("n", "NO_MATCH", 2n * SECOND),
    ];
    expect(effectiveScreeningState(rows)).toEqual({
      state: "MATCH",
      matchAttestationId: "m2",
      clearable: true,
    });
    expect(
      effectiveScreeningState([
        ...rows,
        row("c", "NO_MATCH", 3n * SECOND, ["NO_HIT", "FALSE_POSITIVE_CLEARED"]),
      ]),
    ).toEqual({ state: "CLEAR" });
  });

  it("never clears a match recorded with CONFIRMED_HIT", () => {
    expect(
      effectiveScreeningState([
        row("hit", "SANCTIONS_MATCH", 0n, ["CONFIRMED_HIT"]),
        row("m", "POSSIBLE_MATCH", SECOND),
        row("c", "NO_MATCH", 2n * SECOND, ["FALSE_POSITIVE_CLEARED"]),
      ]),
    ).toEqual({ state: "MATCH", matchAttestationId: "hit", clearable: false });
  });

  it("does not depend on the order of the input rows", () => {
    const rows = [
      row("c", "NO_MATCH", 2n * SECOND, ["FALSE_POSITIVE_CLEARED"]),
      row("m2", "PEP_MATCH", 3n * SECOND),
      row("m1", "POSSIBLE_MATCH", 0n),
    ];
    expect(effectiveScreeningState(rows)).toEqual(effectiveScreeningState([...rows].reverse()));
    expect(effectiveScreeningState(rows)).toMatchObject({ matchAttestationId: "m2" });
  });

  it("converts a Date to whole microseconds exactly", () => {
    expect(microsFromDate(new Date("2026-09-02T09:00:00.123Z"))).toBe(T0 + 123_000n);
  });

  it("formats microseconds as an ISO time, keeping the usual millisecond form when it is exact", () => {
    expect(isoFromMicros(T0 + 123_000n)).toBe("2026-09-02T09:00:00.123Z");
    expect(isoFromMicros(T0 + 1n)).toBe("2026-09-02T09:00:00.000001Z");
    expect(isoFromMicros(T0 + 123_456n)).toBe("2026-09-02T09:00:00.123456Z");
  });
});

/** F-04 review fix: the attestation about to be recorded, against the person's recorded rows. */
describe("F-04 evaluating a new screening attestation", () => {
  const candidate = (
    outcome: string,
    givenAtMicros: bigint,
    reasonCodes: readonly string[] = [],
  ) => ({
    outcome,
    reasonCodes,
    givenAtMicros,
  });

  it("records a new row strictly after the person's newest row when the given time is not later", () => {
    const rows = [
      row("m", "POSSIBLE_MATCH", 0n),
      row("c", "NO_MATCH", 120n * SECOND, ["FALSE_POSITIVE_CLEARED"]),
    ];
    // A match whose time was taken before an already committed clearance stays in force.
    const late = evaluateScreeningCandidate(rows, candidate("PEP_MATCH", T0 + 100n * SECOND));
    expect(late.attestedAtMicros).toBe(T0 + 120n * SECOND + 1n);
    expect(late.before).toEqual({ state: "CLEAR" });
    expect(late.after).toMatchObject({ state: "MATCH", clearable: true });
    expect(
      evaluateScreeningCandidate(rows, candidate("NO_MATCH", T0 + 200n * SECOND)).attestedAtMicros,
    ).toBe(T0 + 200n * SECOND);
    expect(evaluateScreeningCandidate([], candidate("NO_MATCH", T0)).attestedAtMicros).toBe(T0);
  });

  it("names every match in force that a clearance clears, newest first", () => {
    const rows = [
      row("m1", "POSSIBLE_MATCH", 0n),
      row("m2", "SANCTIONS_MATCH", SECOND),
      row("n", "NO_MATCH", 2n * SECOND),
    ];
    const cleared = evaluateScreeningCandidate(
      rows,
      candidate("NO_MATCH", T0 + 3n * SECOND, ["FALSE_POSITIVE_CLEARED"]),
    );
    expect(cleared.after).toEqual({ state: "CLEAR" });
    expect(cleared.clearedAttestationIds).toEqual(["m2", "m1"]);
    // A match cleared earlier is not named again by a later clearance.
    const again = evaluateScreeningCandidate(
      [
        ...rows,
        row("c", "NO_MATCH", 3n * SECOND, ["FALSE_POSITIVE_CLEARED"]),
        row("m3", "PEP_MATCH", 4n * SECOND),
      ],
      candidate("NO_MATCH", T0 + 5n * SECOND, ["FALSE_POSITIVE_CLEARED"]),
    );
    expect(again.clearedAttestationIds).toEqual(["m3"]);
  });

  it("clears nothing with a plain no-match, and nothing when a confirmed hit is on file", () => {
    const plain = evaluateScreeningCandidate(
      [row("m", "POSSIBLE_MATCH", 0n)],
      candidate("NO_MATCH", T0 + SECOND, ["NO_HIT"]),
    );
    expect(plain.after).toMatchObject({ state: "MATCH", matchAttestationId: "m" });
    expect(plain.clearedAttestationIds).toEqual([]);
    const confirmed = evaluateScreeningCandidate(
      [row("hit", "PEP_MATCH", 0n, ["CONFIRMED_HIT"])],
      candidate("NO_MATCH", T0 + SECOND, ["FALSE_POSITIVE_CLEARED"]),
    );
    expect(confirmed.before).toEqual({
      state: "MATCH",
      matchAttestationId: "hit",
      clearable: false,
    });
    expect(confirmed.after).toMatchObject({ state: "MATCH", clearable: false });
    expect(confirmed.clearedAttestationIds).toEqual([]);
  });
});
