import { describe, expect, it } from "vitest";
import type { Clock } from "./index.js";

class FixedClock implements Clock {
  constructor(private readonly instant: Date) {}

  now(): Date {
    return new Date(this.instant.getTime());
  }
}

function timestampFor(clock: Clock): string {
  return clock.now().toISOString();
}

describe("Clock", () => {
  it("supports deterministic injected time", () => {
    const clock = new FixedClock(new Date("2026-08-29T10:30:45.123Z"));

    expect(timestampFor(clock)).toBe("2026-08-29T10:30:45.123Z");
    expect(timestampFor(clock)).toBe("2026-08-29T10:30:45.123Z");
  });
});
