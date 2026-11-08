import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTHORITY_GENERATION_MISMATCH,
  AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS,
  requireAuthorityLive,
  startAuthorityWatchdog,
} from "./authority-generation-gate.js";

const mismatch = () =>
  Object.assign(new Error("AUTHORITY_GENERATION_MISMATCH: expected LIVE"), {
    code: AUTHORITY_GENERATION_MISMATCH,
  });
const unreadable = () =>
  Object.assign(new Error("AUTHORITY_STATE_UNREADABLE"), { code: "AUTHORITY_STATE_UNREADABLE" });

describe("requireAuthorityLive", () => {
  it("resolves without reporting a failure when the generation is LIVE", async () => {
    const onFailure = vi.fn();
    await requireAuthorityLive({ assertLive: () => Promise.resolve({}), onFailure });
    expect(onFailure).not.toHaveBeenCalled();
  });

  it.each([
    ["a generation mismatch", mismatch(), "MISMATCH"],
    ["an unreadable row", unreadable(), "UNREADABLE"],
    ["a plain connection error", new Error("ECONNREFUSED"), "UNREADABLE"],
  ] as const)("reports %s and never lets the caller proceed", async (_name, error, reason) => {
    const onFailure = vi.fn();
    let proceeded = false;
    void requireAuthorityLive({ assertLive: () => Promise.reject(error), onFailure }).then(() => {
      proceeded = true;
    });
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledExactlyOnceWith(reason));
    await Promise.resolve();
    expect(proceeded).toBe(false);
  });
});

describe("startAuthorityWatchdog", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("checks every 30 seconds and stays LIVE while the database is LIVE", async () => {
    const assertLive = vi.fn(() => Promise.resolve({}));
    const onFailure = vi.fn();
    const gate = startAuthorityWatchdog({ assertLive, onFailure });
    expect(gate.state()).toBe("LIVE");
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS - 1);
    expect(assertLive).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(assertLive).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS);
    expect(assertLive).toHaveBeenCalledTimes(2);
    expect(gate.state()).toBe("LIVE");
    expect(onFailure).not.toHaveBeenCalled();
    gate.stop();
  });

  it("fails closed on the first mismatch, once, and stops checking", async () => {
    const assertLive = vi.fn(() => Promise.reject(mismatch()));
    const onFailure = vi.fn();
    const gate = startAuthorityWatchdog({ assertLive, onFailure });
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS * 3);
    expect(gate.state()).toBe("MISMATCH");
    expect(onFailure).toHaveBeenCalledExactlyOnceWith("MISMATCH");
    expect(assertLive).toHaveBeenCalledTimes(1);
  });

  it("tolerates one unreadable check, recovers, and fails closed on two in a row", async () => {
    const assertLive = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(unreadable())
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(unreadable())
      .mockRejectedValueOnce(new Error("ECONNRESET"));
    const onFailure = vi.fn();
    const gate = startAuthorityWatchdog({ assertLive, onFailure });
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS);
    expect(gate.state()).toBe("UNKNOWN");
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS);
    expect(gate.state()).toBe("LIVE");
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS);
    expect(gate.state()).toBe("UNKNOWN");
    expect(onFailure).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith("UNREADABLE");
  });

  it("does not overlap checks and stops on request", async () => {
    let release: (() => void) | undefined;
    const assertLive = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          release = () => resolve({});
        }),
    );
    const gate = startAuthorityWatchdog({ assertLive, onFailure: vi.fn() });
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS * 3);
    expect(assertLive).toHaveBeenCalledTimes(1);
    release?.();
    gate.stop();
    await vi.advanceTimersByTimeAsync(AUTHORITY_WATCHDOG_INTERVAL_MILLISECONDS * 3);
    expect(assertLive).toHaveBeenCalledTimes(1);
  });
});
