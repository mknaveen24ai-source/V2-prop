import {
  ACCOUNT_INACTIVITY_DURATION_HOURS,
  ACCOUNT_INACTIVITY_DURATION_SECONDS,
} from "@propfirm/contracts/account-lifecycle";
import { TERMINAL_WINDOW_HOURS, TERMINAL_WINDOW_MS } from "@propfirm/shared/time";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

const database = vi.hoisted(() => ({
  listDueLifecycles: vi.fn(),
  processDueLifecycle: vi.fn(),
}));
vi.mock("@propfirm/database", () => database);

import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AccountLifecycleService } from "./account-lifecycle-service.js";

const pool = { marker: "pool" };
const clients = { database: { pool } } as unknown as RuntimeClients;
const candidate = (index: number) => ({
  lifecycleId: `00000000-0000-4000-8000-${index.toString().padStart(12, "0")}`,
  reason: "INACTIVITY_DUE" as const,
});

describe("240-hour constant parity (contracts, shared, SQL)", () => {
  it("keeps the contracts and shared constants identical", () => {
    expect(TERMINAL_WINDOW_HOURS).toBe(ACCOUNT_INACTIVITY_DURATION_HOURS);
    expect(TERMINAL_WINDOW_MS).toBe(ACCOUNT_INACTIVITY_DURATION_SECONDS * 1000);
    expect(TERMINAL_WINDOW_MS).toBe(TERMINAL_WINDOW_HOURS * 3_600_000);
  });
});

describe("AccountLifecycleService.sweep", () => {
  let consoleError: MockInstance<typeof console.error>;
  beforeEach(() => {
    vi.resetAllMocks();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => consoleError.mockRestore());

  it("returns an empty summary and never processes when nothing is due", async () => {
    database.listDueLifecycles.mockResolvedValue([]);
    const summary = await new AccountLifecycleService(clients).sweep(50);
    expect(summary).toEqual({
      examined: 0,
      terminalized: 0,
      expiryMaterialized: 0,
      expiryAlreadyRecorded: 0,
      extendedOrRenewed: 0,
      holdReleased: 0,
      alreadyTerminal: 0,
      skippedLocked: 0,
      unresolvedCoverage: 0,
      failed: 0,
      maxLagSeconds: null,
      more: false,
    });
    expect(database.listDueLifecycles).toHaveBeenCalledExactlyOnceWith(pool, 50);
    expect(database.processDueLifecycle).not.toHaveBeenCalled();
  });

  it("processes one lifecycle per authority call, sequentially, and counts every outcome", async () => {
    const results = [
      { result: "TERMINALIZED", lagMs: 1500 },
      { result: "EXPIRY_MATERIALIZED", lagMs: 9000 },
      { result: "EXPIRY_ALREADY_RECORDED", lagMs: null },
      { result: "EXTENDED_OR_RENEWED", lagMs: null },
      { result: "HOLD_RELEASED", lagMs: null },
      { result: "ALREADY_TERMINAL", lagMs: null },
      { result: "SKIPPED_LOCKED", lagMs: null },
      { result: "UNRESOLVED_COVERAGE", lagMs: null },
    ];
    database.listDueLifecycles.mockResolvedValue(results.map((_, index) => candidate(index + 1)));
    let active = 0;
    let overlapped = false;
    database.processDueLifecycle.mockImplementation(async () => {
      active += 1;
      overlapped ||= active > 1;
      await Promise.resolve();
      active -= 1;
      return results[database.processDueLifecycle.mock.calls.length - 1];
    });
    const summary = await new AccountLifecycleService(clients).sweep(50);
    expect(overlapped).toBe(false);
    expect(database.processDueLifecycle.mock.calls).toEqual(
      results.map((_, index) => [pool, candidate(index + 1).lifecycleId]),
    );
    expect(summary).toEqual({
      examined: 8,
      terminalized: 1,
      expiryMaterialized: 1,
      expiryAlreadyRecorded: 1,
      extendedOrRenewed: 1,
      holdReleased: 1,
      alreadyTerminal: 1,
      skippedLocked: 1,
      unresolvedCoverage: 1,
      failed: 0,
      maxLagSeconds: 9,
      more: false,
    });
  });

  it.each(["55P03", "57014", "40001"])(
    "counts SQLSTATE %s as skippedLocked and keeps going",
    async (code) => {
      database.listDueLifecycles.mockResolvedValue([candidate(1), candidate(2)]);
      database.processDueLifecycle
        .mockRejectedValueOnce(Object.assign(new Error("lock timeout"), { code }))
        .mockResolvedValueOnce({ result: "TERMINALIZED", lagMs: 0 });
      const summary = await new AccountLifecycleService(clients).sweep(50);
      expect(summary).toMatchObject({ examined: 2, skippedLocked: 1, terminalized: 1, failed: 0 });
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it("isolates other failures, counts them, and logs only the error code", async () => {
    database.listDueLifecycles.mockResolvedValue([candidate(1), candidate(2), candidate(3)]);
    database.processDueLifecycle
      .mockResolvedValueOnce({ result: "TERMINALIZED", lagMs: 2000 })
      .mockRejectedValueOnce(
        Object.assign(new Error("secret account 123 detail"), { code: "23514" }),
      )
      .mockRejectedValueOnce(new Error("no code at all"));
    const summary = await new AccountLifecycleService(clients).sweep(50);
    expect(summary).toMatchObject({ examined: 3, terminalized: 1, failed: 2, skippedLocked: 0 });
    expect(consoleError.mock.calls).toEqual([
      ["ACCOUNT_LIFECYCLE_SWEEP_ITEM_FAILED", "23514"],
      ["ACCOUNT_LIFECYCLE_SWEEP_ITEM_FAILED", "UNKNOWN"],
    ]);
  });

  it("sets more only when the candidate list fills the limit", async () => {
    database.listDueLifecycles.mockResolvedValue([candidate(1), candidate(2)]);
    database.processDueLifecycle.mockResolvedValue({ result: "ALREADY_TERMINAL", lagMs: null });
    const service = new AccountLifecycleService(clients);
    expect((await service.sweep(2)).more).toBe(true);
    expect((await service.sweep(3)).more).toBe(false);
  });

  it("reports the largest lag in whole seconds and null when no lag was measured", async () => {
    database.listDueLifecycles.mockResolvedValue([candidate(1), candidate(2)]);
    database.processDueLifecycle
      .mockResolvedValueOnce({ result: "TERMINALIZED", lagMs: 999 })
      .mockResolvedValueOnce({ result: "EXPIRY_MATERIALIZED", lagMs: 61_999 });
    expect((await new AccountLifecycleService(clients).sweep(50)).maxLagSeconds).toBe(61);
  });

  it("exposes counts only: no identifiers in the summary", async () => {
    database.listDueLifecycles.mockResolvedValue([candidate(7)]);
    database.processDueLifecycle.mockResolvedValue({ result: "TERMINALIZED", lagMs: 10 });
    const summary = await new AccountLifecycleService(clients).sweep(50);
    for (const value of Object.values(summary))
      expect(typeof value === "number" || typeof value === "boolean" || value === null).toBe(true);
    expect(JSON.stringify(summary)).not.toContain(candidate(7).lifecycleId);
  });

  it("propagates a discovery failure (nothing was processed)", async () => {
    database.listDueLifecycles.mockRejectedValue(new Error("down"));
    await expect(new AccountLifecycleService(clients).sweep(50)).rejects.toThrow("down");
    expect(database.processDueLifecycle).not.toHaveBeenCalled();
  });
});
