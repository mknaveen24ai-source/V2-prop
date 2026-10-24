import { describe, expect, it } from "vitest";
import { InFlightTracker } from "./in-flight.js";

describe("InFlightTracker (R-03)", () => {
  it("drain() waits for every tracked job, including one that starts while draining", async () => {
    const tracker = new InFlightTracker();
    let releaseFirst: () => void = () => undefined;
    let releaseSecond: () => void = () => undefined;
    void tracker.track(new Promise<void>((resolve) => (releaseFirst = resolve)));
    let drained = false;
    const draining = tracker.drain().then(() => {
      drained = true;
    });
    void tracker.track(new Promise<void>((resolve) => (releaseSecond = resolve)));
    releaseFirst();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(drained).toBe(false);
    releaseSecond();
    await draining;
    expect(drained).toBe(true);
    expect(tracker.size).toBe(0);
  });

  it("never rejects, whatever the jobs did, and forgets a failed job", async () => {
    const tracker = new InFlightTracker();
    const failing = tracker.track(Promise.reject(new Error("job failed")));
    await expect(failing).rejects.toThrow("job failed");
    await expect(tracker.drain()).resolves.toBeUndefined();
    expect(tracker.size).toBe(0);
  });
});
