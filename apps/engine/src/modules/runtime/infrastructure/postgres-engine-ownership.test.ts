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
  describe("Phase 9 owner-generation gate", () => {
    const mismatch = () =>
      Object.assign(new Error("AUTHORITY_GENERATION_MISMATCH"), {
        code: "AUTHORITY_GENERATION_MISMATCH",
      });

    function lockedSession() {
      const release = vi.fn();
      const on = vi.fn();
      const off = vi.fn();
      const query = vi.fn().mockImplementation((text: string) => {
        if (text.includes("pg_try_advisory_lock"))
          return Promise.resolve({ rows: [{ acquired: true }] });
        if (text.includes("pg_advisory_unlock"))
          return Promise.resolve({ rows: [{ released: true }] });
        return Promise.resolve({ rows: [] });
      });
      const connect = vi.fn().mockResolvedValue({ query, on, off, release });
      return {
        database: { pool: { connect } } as unknown as DatabaseClient,
        connect,
        query,
        release,
      };
    }

    it("refuses to take the lock when the gate rejects, without checking out a connection", async () => {
      const { database, connect, query } = lockedSession();
      const gate = vi.fn().mockRejectedValue(mismatch());
      const ownership = new PostgresSingleEngineOwnership(database, 250, 2_000, {
        generationGate: gate,
      });
      await expect(ownership.acquire()).rejects.toMatchObject({
        code: "AUTHORITY_GENERATION_MISMATCH",
      });
      expect(gate).toHaveBeenCalledTimes(1);
      expect(connect).not.toHaveBeenCalled();
      expect(query).not.toHaveBeenCalled();
      await expect(ownership.release()).resolves.toBeUndefined();
    });

    it("takes the lock after a passing gate and re-checks it every 15 seconds, not every heartbeat", async () => {
      vi.useFakeTimers();
      const { database } = lockedSession();
      const gate = vi.fn().mockResolvedValue({});
      const ownership = new PostgresSingleEngineOwnership(database, 1_000, 2_000, {
        generationGate: gate,
      });
      const loss = vi.fn();
      ownership.onLoss(loss);
      await expect(ownership.acquire()).resolves.toBe(true);
      expect(gate).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(14_000);
      expect(gate).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(gate).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(gate).toHaveBeenCalledTimes(3);
      expect(loss).not.toHaveBeenCalled();
      await ownership.release();
    });

    it("treats a generation mismatch at a heartbeat as ownership loss and destroys the session", async () => {
      vi.useFakeTimers();
      const { database, release } = lockedSession();
      const gate = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(mismatch());
      const ownership = new PostgresSingleEngineOwnership(database, 1_000, 2_000, {
        generationGate: gate,
        generationCheckMilliseconds: 5_000,
      });
      const loss = vi.fn();
      ownership.onLoss(loss);
      await ownership.acquire();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(loss).toHaveBeenCalledTimes(1);
      expect(loss).toHaveBeenCalledWith(
        expect.objectContaining({ code: "AUTHORITY_GENERATION_MISMATCH" }),
      );
      expect(release).toHaveBeenCalledWith(
        expect.objectContaining({ code: "AUTHORITY_GENERATION_MISMATCH" }),
      );
    });

    it("tolerates isolated unreadable generations but declares loss after three in a row", async () => {
      vi.useFakeTimers();
      const { database } = lockedSession();
      const unreadable = () => new Error("AUTHORITY_STATE_UNREADABLE");
      const gate = vi
        .fn()
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(unreadable())
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(unreadable())
        .mockRejectedValueOnce(unreadable())
        .mockRejectedValueOnce(unreadable());
      const ownership = new PostgresSingleEngineOwnership(database, 1_000, 2_000, {
        generationGate: gate,
        generationCheckMilliseconds: 1_000,
      });
      const loss = vi.fn();
      ownership.onLoss(loss);
      await ownership.acquire();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(loss).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(gate).toHaveBeenCalledTimes(6);
      expect(loss).toHaveBeenCalledTimes(1);
    });

    it("runs no gate when none is injected (existing behavior) and validates the options", () => {
      const { database } = lockedSession();
      expect(() => new PostgresSingleEngineOwnership(database, 1_000, 2_000)).not.toThrow();
      expect(
        () =>
          new PostgresSingleEngineOwnership(database, 1_000, 2_000, {
            generationCheckMilliseconds: 100,
          }),
      ).toThrow(RangeError);
      expect(
        () =>
          new PostgresSingleEngineOwnership(database, 1_000, 2_000, {
            unreadableGenerationLimit: 0,
          }),
      ).toThrow(RangeError);
    });
  });
});
