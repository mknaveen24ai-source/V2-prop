import { describe, expect, it } from "vitest";
import {
  MINIMUM_AGE_YEARS,
  assessDateOfBirth,
  hasReachedAge,
  parseCalendarDate,
  utcCalendarDate,
} from "./minimum-age.js";

const at = (iso: string) => new Date(iso);

describe("F-03 minimum age (D-08: 18)", () => {
  it("uses 18 as the founder-approved minimum", () => {
    expect(MINIMUM_AGE_YEARS).toBe(18);
  });

  it("refuses 17 years 364 days and accepts exactly 18 years", () => {
    const now = at("2026-10-25T12:00:00.000Z");
    expect(assessDateOfBirth("2008-10-26", now)).toBe("UNDER_MINIMUM_AGE");
    expect(assessDateOfBirth("2008-10-25", now)).toBe("OK");
    expect(assessDateOfBirth("2008-10-24", now)).toBe("OK");
  });

  it("decides on the UTC calendar date, never the server or traveller time zone", () => {
    // 23:59:59.999 UTC on the day before the 18th birthday is still 17 whatever TZ is set.
    expect(assessDateOfBirth("2008-10-25", at("2026-10-24T23:59:59.999Z"))).toBe(
      "UNDER_MINIMUM_AGE",
    );
    expect(assessDateOfBirth("2008-10-25", at("2026-10-25T00:00:00.000Z"))).toBe("OK");
    // The same instant written with a +14:00 offset is still the UTC date 2026-10-24.
    expect(assessDateOfBirth("2008-10-25", at("2026-10-25T10:00:00.000+14:00"))).toBe(
      "UNDER_MINIMUM_AGE",
    );
  });

  it("treats a 29 February birth as turning 18 on 1 March in a non-leap year", () => {
    expect(assessDateOfBirth("2008-02-29", at("2026-02-28T12:00:00.000Z"))).toBe(
      "UNDER_MINIMUM_AGE",
    );
    expect(assessDateOfBirth("2008-02-29", at("2026-03-01T00:00:00.000Z"))).toBe("OK");
  });

  it("rejects dates that are not real calendar dates", () => {
    const now = at("2026-10-25T12:00:00.000Z");
    for (const value of [
      "",
      "abc",
      "2026-02-30",
      "2026-13-01",
      "2026-00-10",
      "1899-12-31",
      "90-1-1",
    ])
      expect(assessDateOfBirth(value, now)).toBe("INVALID");
    expect(parseCalendarDate("2008-02-29")).toEqual({ year: 2008, month: 2, day: 29 });
    expect(parseCalendarDate("2007-02-29")).toBeNull();
  });

  it("rejects a date of birth in the future", () => {
    const now = at("2026-10-25T12:00:00.000Z");
    expect(assessDateOfBirth("2026-10-26", now)).toBe("IN_THE_FUTURE");
    expect(assessDateOfBirth("2099-01-01", now)).toBe("IN_THE_FUTURE");
    expect(assessDateOfBirth("2026-10-25", now)).toBe("UNDER_MINIMUM_AGE");
  });

  it("compares calendar dates directly", () => {
    const birth = { year: 2000, month: 6, day: 15 };
    expect(hasReachedAge(birth, utcCalendarDate(at("2018-06-14T00:00:00Z")), 18)).toBe(false);
    expect(hasReachedAge(birth, utcCalendarDate(at("2018-06-15T00:00:00Z")), 18)).toBe(true);
  });
});
