import { describe, expect, it } from "vitest";
import { ConfiguredBrokerCalendar, UtcEvaluationCalendar } from "./configured-broker-calendar.js";

describe("ConfiguredBrokerCalendar", () => {
  it("requires explicit configuration and follows configured DST semantics", () => {
    expect(() => new ConfiguredBrokerCalendar("")).toThrow("timezone is required");
    const calendar = new ConfiguredBrokerCalendar("America/New_York");
    expect(calendar.brokerTradingDay(new Date("2026-03-08T04:30:00.000Z"))).toBe("2026-03-07");
    expect(calendar.brokerTradingDay(new Date("2026-03-08T05:30:00.000Z"))).toBe("2026-03-08");
  });
  it.each(["2026-03-08", "2026-11-01", "2026-10-06"])(
    "resets at UTC midnight on %s with no DST shift",
    (day) => {
      const calendar = new UtcEvaluationCalendar();
      const midnight = new Date(`${day}T00:00:00.000Z`);
      expect(calendar.brokerTradingDay(new Date(midnight.getTime() - 1))).toBe(
        new Date(midnight.getTime() - 1).toISOString().slice(0, 10),
      );
      expect(calendar.brokerTradingDay(midnight)).toBe(day);
    },
  );
});
