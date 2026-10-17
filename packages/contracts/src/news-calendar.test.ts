import { describe, it, expect } from "vitest";
import { newsDraftSchema, newsBlackouts } from "./news-calendar.js";
const event = {
  id: "a0000000-0000-4000-8000-000000000001",
  title: "Synthetic event",
  currency: "USD",
  impact: "HIGH" as const,
  scheduledAt: "2026-10-19T00:01:00.000Z",
  status: "SCHEDULED" as const,
};
const draft = {
  weekStart: "2026-10-19T00:00:00.000Z",
  version: null,
  events: [event],
  reason: "Synthetic test",
};
describe("manual weekly UTC contracts", () => {
  it("shows exact cross-week blackout bounds", () => {
    expect(newsBlackouts([event])[0]).toMatchObject({
      windowStart: "2026-10-18T23:58:00.000Z",
      windowEnd: "2026-10-19T00:04:00.000Z",
    });
    expect(newsDraftSchema.safeParse(draft).success).toBe(true);
    expect(
      newsDraftSchema.parse({ ...draft, events: [{ ...event, id: event.id.toUpperCase() }] })
        .events[0]?.id,
    ).toBe(event.id);
  });
  it.each(["2026-10-18T00:00:00.000Z", "2026-10-19T00:00:00.000+00:00", "2026-10-19T00:00:00.000"])(
    "rejects invalid week or implicit timezone %s",
    (weekStart) => {
      expect(newsDraftSchema.safeParse({ ...draft, weekStart }).success).toBe(false);
    },
  );
  it.each(["2026-10-18T23:59:59.999Z", "2026-10-26T00:00:00.000Z"])(
    "rejects event outside week: %s",
    (scheduledAt) => {
      expect(
        newsDraftSchema.safeParse({ ...draft, events: [{ ...event, scheduledAt }] }).success,
      ).toBe(false);
    },
  );
  it("rejects duplicate event identities", () => {
    expect(
      newsDraftSchema.safeParse({
        ...draft,
        events: [event, { ...event, id: event.id.toUpperCase() }],
      }).success,
    ).toBe(false);
  });
});
