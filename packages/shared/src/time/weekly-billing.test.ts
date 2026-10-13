import { describe, expect, it } from "vitest";
import { WeeklyBillingCalendar } from "./weekly-billing.js";
const calendar = new WeeklyBillingCalendar({ now: () => new Date("2026-10-17T12:00Z") });
describe("authoritative UTC weekly billing calendar", () => {
  it.each([
    ["2026-10-16T23:59:59.999Z", false],
    ["2026-10-17T00:00:00.000Z", true],
    ["2026-10-18T23:59:59.999Z", true],
    ["2026-10-19T00:00:00.000Z", false],
    ["2026-10-17T05:30:00+05:30", true],
  ])("window at %s is %s", (instant, open) =>
    expect(calendar.paymentWindowOpen(new Date(instant))).toBe(open),
  );
  it("starts new subscriptions on the next Monday and activates with a half-open paid week", () => {
    const period = calendar.upcomingPeriod();
    expect(period.start.toISOString()).toBe("2026-10-19T00:00:00.000Z");
    expect(period.end.toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(calendar.renewalEligible(period.end, new Date("2026-10-24T00:00Z"))).toBe(true);
    expect(calendar.renewalEligible(period.end, new Date("2026-10-17T12:00Z"))).toBe(false);
    expect(calendar.renewalEligible(period.end, new Date("2026-10-26T00:00Z"))).toBe(false);
  });
  it("does not depend on local timezone, DST or a scattered date calculation", () => {
    expect(calendar.upcomingPeriod(new Date("2026-10-31T23:59Z")).start.toISOString()).toBe(
      "2026-11-02T00:00:00.000Z",
    );
    expect(() => calendar.upcomingPeriod(new Date("2026-10-19T01:00Z"))).toThrow();
    expect(() => calendar.periodEnd(new Date("2026-10-19T01:00Z"))).toThrow();
  });
});
