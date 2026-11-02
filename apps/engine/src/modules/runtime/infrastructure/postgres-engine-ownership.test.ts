import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import { PostgresSingleEngineOwnership } from "./postgres-engine-ownership.js";

afterEach(() => vi.useRealTimers());

describe("PostgresSingleEngineOwnership", () => {
  it("reports ownership loss when the dedicated-session heartbeat fails", async () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const on = vi.fn();
    const off = vi.fn();
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockRejectedValueOnce(new Error("connection lost"));
    const database = {
      pool: {
        connect: vi.fn().mockResolvedValue({ query, on, off, release }),
      },
    } as unknown as DatabaseClient;
    const ownership = new PostgresSingleEngineOwnership(database, 250);
    const loss = vi.fn();
    ownership.onLoss(loss);

    await expect(ownership.acquire()).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(250);

    expect(loss).toHaveBeenCalledWith(expect.objectContaining({ message: "connection lost" }));
    expect(off).toHaveBeenCalledWith("error", expect.any(Function));
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ message: "connection lost" }));
    await expect(ownership.release()).resolves.toBeUndefined();
  });

  // R-01 (b) / D1 F9: a half-open TCP session (partition, host power loss) never errors, so a
  // heartbeat without a deadline would hold a dead tenure open forever.
  function hungHeartbeat() {
    const release = vi.fn();
    const on = vi.fn();
    const off = vi.fn();
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ acquired: true }] })
      .mockReturnValue(new Promise(() => undefined));
    const database = {
      pool: { connect: vi.fn().mockResolvedValue({ query, on, off, release }) },
    } as unknown as DatabaseClient;
    return { database, release, query };
  }

  it("reports ownership loss when the heartbeat query never answers", async () => {
    vi.useFakeTimers();
    const { database, release } = hungHeartbeat();
    const ownership = new PostgresSingleEngineOwnership(database, 250, 2_000);
    const loss = vi.fn();
    ownership.onLoss(loss);

    await expect(ownership.acquire()).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(250 + 1_999);
    expect(loss).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(loss).toHaveBeenCalledTimes(1);
    expect(loss).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Engine ownership heartbeat timed out" }),
    );
    // The hung session is destroyed (release with an error) so PG can drop the advisory lock.
    expect(release).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Engine ownership heartbeat timed out" }),
    );
    await expect(ownership.release()).resolves.toBeUndefined();
  });

  it("does not report loss for a heartbeat that answers within the timeout", async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ acquired: true }] });
    query.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ rows: [] }), 1_500)),
    );
    const database = {
      pool: {
        connect: vi.fn().mockResolvedValue({ query, on: vi.fn(), off: vi.fn(), release: vi.fn() }),
      },
    } as unknown as DatabaseClient;
    // First call (the lock) was consumed by mockResolvedValueOnce.
    const ownership = new PostgresSingleEngineOwnership(database, 250, 2_000);
    const loss = vi.fn();
    ownership.onLoss(loss);

    await ownership.acquire();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(loss).not.toHaveBeenCalled();
    query.mockReset();
    query.mockResolvedValue({ rows: [{ released: true }] });
    await ownership.release();
  });

  it("rejects a heartbeat timeout below 250 ms or not a whole number", () => {
    const { database } = hungHeartbeat();
    expect(() => new PostgresSingleEngineOwnership(database, 1_000, 249)).toThrow(RangeError);
    expect(() => new PostgresSingleEngineOwnership(database, 1_000, 2_000.5)).toThrow(RangeError);
  });
});
