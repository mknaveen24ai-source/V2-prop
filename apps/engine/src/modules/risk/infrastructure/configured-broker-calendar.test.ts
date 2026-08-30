import { describe, expect, it } from "vitest";
import { ConfiguredBrokerCalendar } from "./configured-broker-calendar.js";

describe("ConfiguredBrokerCalendar", () => {
  it("requires explicit configuration and follows configured DST semantics", () => {
    expect(() => new ConfiguredBrokerCalendar("")).toThrow("timezone is required");
    const calendar = new ConfiguredBrokerCalendar("America/New_York");
    expect(calendar.brokerTradingDay(new Date("2026-03-08T04:30:00.000Z"))).toBe("2026-03-07");
    expect(calendar.brokerTradingDay(new Date("2026-03-08T05:30:00.000Z"))).toBe("2026-03-08");
  });
});
