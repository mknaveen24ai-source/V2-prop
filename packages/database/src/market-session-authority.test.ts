import { describe, it, expect } from "vitest";
import {
  instrumentSessionStatus,
  validateInstrumentSchedule,
  type InstrumentSessionSchedule,
} from "./operations/market-session-authority.js";
const schedule = (patch: Partial<InstrumentSessionSchedule> = {}): InstrumentSessionSchedule => ({
  symbol: "EURUSD",
  timeZone: "America/New_York",
  authority: "TEST FIXTURE",
  reference: "dated broker fixture",
  approvedBy: "test",
  verifiedAt: "2026-10-12T00:00:00Z",
  validFrom: "2026-10-12T00:00:00Z",
  validUntil: "2026-10-19T00:00:00Z",
  suspended: false,
  sessions: [
    { opensAt: "2026-10-12T01:00:00Z", closesAt: "2026-10-16T20:00:00Z", fridayClose: true },
  ],
  ...patch,
});
describe("authoritative dated instrument sessions", () => {
  it.each([
    ["2026-10-12T00:59:59Z", "MARKET_CLOSED", false],
    ["2026-10-12T01:00:00Z", "MARKET_OPEN", true],
    ["2026-10-16T19:44:59.999Z", "MARKET_OPEN", true],
    ["2026-10-16T19:45:00Z", "FRIDAY_CUTOFF", true],
    ["2026-10-16T20:00:00Z", "FRIDAY_CUTOFF", false],
    ["2026-10-17T00:00:00Z", "TRADING_WEEKEND_CLOSED", false],
    ["2026-10-18T23:59:59Z", "TRADING_WEEKEND_CLOSED", false],
  ])("enforces %s", (at, code, executable) => {
    const s = instrumentSessionStatus(schedule(), new Date(at));
    expect(s).toMatchObject({
      code,
      executable,
      exposureAllowed: code === "MARKET_OPEN",
      mandatoryCloseAt: "2026-10-16T19:45:00.000Z",
    });
  });
  it("uses an explicit authorized holiday exception for the actual earlier weekly close", () => {
    const s = schedule({
      sessions: [
        {
          opensAt: "2026-10-12T01:00:00Z",
          closesAt: "2026-10-15T20:00:00Z",
          fridayClose: true,
          exceptionReason: "Friday full holiday; authorized Thursday weekly close",
        },
      ],
    });
    expect(instrumentSessionStatus(s, new Date("2026-10-15T19:45Z"))).toMatchObject({
      code: "FRIDAY_CUTOFF",
      mandatoryCloseAt: "2026-10-15T19:45:00.000Z",
      executable: true,
    });
  });
  it("a weekday session without known weekly closing evidence permits safety closing but blocks new exposure", () => {
    const s = schedule({
      sessions: [
        { opensAt: "2026-10-12T01:00:00Z", closesAt: "2026-10-13T20:00:00Z", fridayClose: false },
      ],
    });
    expect(instrumentSessionStatus(s, new Date("2026-10-13T12:00Z"))).toMatchObject({
      code: "MARKET_SCHEDULE_UNAVAILABLE",
      exposureAllowed: false,
      executable: true,
    });
  });
  it("uses distinct instrument closes and early closures", () => {
    const a = schedule(),
      b = schedule({
        symbol: "NAS100",
        sessions: [
          { opensAt: "2026-10-12T13:00:00Z", closesAt: "2026-10-16T17:00:00Z", fridayClose: true },
        ],
      });
    expect(instrumentSessionStatus(a, new Date("2026-10-16T17:00Z")).exposureAllowed).toBe(true);
    expect(instrumentSessionStatus(b, new Date("2026-10-16T17:00Z")).executable).toBe(false);
    expect(instrumentSessionStatus(b, new Date("2026-10-16T16:45Z")).code).toBe("FRIDAY_CUTOFF");
  });
  it("accepts DST-specific explicit instants without assuming a universal UTC close", () => {
    const winter = schedule({
      verifiedAt: "2026-11-02T00:00:00Z",
      validFrom: "2026-11-02T00:00:00Z",
      validUntil: "2026-11-09T00:00:00Z",
      sessions: [
        {
          opensAt: "2026-11-02T09:00:00-05:00",
          closesAt: "2026-11-06T16:00:00-05:00",
          fridayClose: true,
        },
      ],
    });
    expect(() => validateInstrumentSchedule(winter)).not.toThrow();
    expect(instrumentSessionStatus(winter, new Date("2026-11-06T20:45Z")).mandatoryCloseAt).toBe(
      "2026-11-06T20:45:00.000Z",
    );
  });
  it("omitted holiday sessions are closed, and suspensions reject execution", () => {
    expect(
      instrumentSessionStatus(schedule({ sessions: [] }), new Date("2026-10-16T12:00Z")),
    ).toMatchObject({ code: "MARKET_CLOSED", executable: false });
    expect(
      instrumentSessionStatus(schedule({ suspended: true }), new Date("2026-10-13T12:00Z")),
    ).toMatchObject({ code: "MARKET_SUSPENDED", executable: false });
  });
  it.each([
    null,
    schedule({ timeZone: "invented/zone" }),
    schedule({ validUntil: "2026-10-12T00:00:00Z" }),
  ])("missing or invalid authority fails closed", (s) =>
    expect(instrumentSessionStatus(s, new Date("2026-10-13T12:00Z"))).toMatchObject({
      code: "MARKET_SCHEDULE_UNAVAILABLE",
      exposureAllowed: false,
      executable: false,
    }),
  );
  it("stale and future verification fail closed", () => {
    expect(instrumentSessionStatus(schedule(), new Date("2026-10-19T00:00Z")).code).toBe(
      "MARKET_SCHEDULE_STALE",
    );
    expect(
      instrumentSessionStatus(
        schedule({ verifiedAt: "2026-10-14T00:00:00Z" }),
        new Date("2026-10-13T12:00Z"),
      ).code,
    ).toBe("MARKET_SCHEDULE_STALE");
  });
  it.each([
    { timeZone: "" },
    { authority: "" },
    {
      sessions: [
        { opensAt: "2026-10-12T00:00:00", closesAt: "2026-10-16T20:00:00Z", fridayClose: true },
      ],
    },
    {
      sessions: [
        { opensAt: "2026-10-12T01:00:00Z", closesAt: "2026-10-16T20:00:00Z", fridayClose: false },
      ],
    },
    {
      sessions: [
        { opensAt: "2026-10-12T01:00:00Z", closesAt: "2026-10-15T20:00:00Z", fridayClose: true },
      ],
    },
    {
      sessions: [
        { opensAt: "2026-10-16T19:55:00Z", closesAt: "2026-10-16T20:00:00Z", fridayClose: true },
      ],
    },
  ])("rejects malformed schedule %#", (patch) =>
    expect(() => validateInstrumentSchedule(schedule(patch))).toThrow("MARKET_SCHEDULE_INVALID"),
  );
});
