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
});
