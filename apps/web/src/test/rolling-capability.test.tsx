import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readBillingCapabilities } from "../lib/billing-capabilities-api";
import {
  ROLLING_CAPABILITY_REUSE_MILLISECONDS,
  markRollingCapability,
  resetRollingCapability,
  setRollingServerCapabilityForTest,
  useRollingCapability,
  type RollingAction,
} from "../lib/rolling-capability";

const BASE = {
  model: "ROLLING",
  generation: "1",
  rollingSale: true,
  fundedActivation: true,
  affiliateWithdrawals: true,
  payoutProceed: true,
  twoStepSale: true,
  asOf: "2026-11-08T12:00:00.000000Z",
} as const;
const answer = (data: Record<string, unknown>) =>
  new Response(JSON.stringify({ data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const ACTIONS: readonly RollingAction[] = [
  "rollingSale",
  "fundedActivation",
  "affiliateWithdrawals",
];

function stub(handler: () => Response | Promise<Response>) {
  const spy = vi.fn<typeof fetch>(() => Promise.resolve(handler()));
  vi.stubGlobal("fetch", spy);
  return spy;
}

beforeEach(() => resetRollingCapability());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("trader capability client", () => {
  it("reads GET /billing/capabilities with the strict contract", async () => {
    const spy = stub(() => answer({ ...BASE, phase: "LIVE" }));
    await expect(readBillingCapabilities()).resolves.toMatchObject({
      phase: "LIVE",
      generation: "1",
    });
    const [url, init] = spy.mock.calls[0]!;
    expect(typeof url === "string" ? url : "").toMatch(/\/api\/v1\/billing\/capabilities$/);
    expect(init?.method).toBe("GET");
  });

  it.each([
    ["an unknown phase", { ...BASE, phase: "ARMED" }],
    ["an extra key", { ...BASE, phase: "LIVE", enabled: true }],
    ["a string boolean", { ...BASE, phase: "LIVE", rollingSale: "true" }],
    ["a missing boolean", { ...BASE, phase: "LIVE", payoutProceed: undefined }],
  ])("rejects %s", async (_name, data) => {
    stub(() => answer(data));
    await expect(readBillingCapabilities()).rejects.toThrow();
  });
});

describe("useRollingCapability server gate", () => {
  it.each(["PREPARING", "FROZEN"] as const)(
    "keeps every rolling action unavailable in %s even though the booleans are sent as true",
    async (phase) => {
      const spy = stub(() =>
        answer({ ...BASE, phase, generation: phase === "FROZEN" ? "0" : "0" }),
      );
      for (const action of ACTIONS) {
        resetRollingCapability();
        const { result } = renderHook(() => useRollingCapability(action));
        await waitFor(() => expect(result.current).toBe("UNAVAILABLE"));
      }
      expect(spy).toHaveBeenCalled();
    },
  );

  it("is available per action only at LIVE with that boolean true", async () => {
    stub(() => answer({ ...BASE, phase: "LIVE", fundedActivation: false }));
    const sale = renderHook(() => useRollingCapability("rollingSale"));
    const funded = renderHook(() => useRollingCapability("fundedActivation"));
    const withdrawals = renderHook(() => useRollingCapability("affiliateWithdrawals"));
    await waitFor(() => expect(sale.result.current).toBe("AVAILABLE"));
    expect(funded.result.current).toBe("UNAVAILABLE");
    expect(withdrawals.result.current).toBe("AVAILABLE");
  });

  it("is UNKNOWN (not available) while the first read is pending, then follows the answer", async () => {
    let release: (() => void) | undefined;
    stub(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(answer({ ...BASE, phase: "LIVE" }));
        }),
    );
    const { result } = renderHook(() => useRollingCapability());
    expect(result.current).toBe("UNKNOWN");
    await waitFor(() => expect(release).toBeDefined());
    await act(() => {
      release?.();
      return Promise.resolve();
    });
    await waitFor(() => expect(result.current).toBe("AVAILABLE"));
  });

  it.each([
    ["a 500", () => new Response("{}", { status: 500 })],
    ["a 404", () => new Response("{}", { status: 404 })],
    ["an invalid body", () => answer({ phase: "LIVE" })],
  ])("fails closed on %s and never falls back to enabled", async (_name, handler) => {
    stub(handler);
    const { result } = renderHook(() => useRollingCapability());
    await waitFor(() => expect(result.current).toBe("UNAVAILABLE"));
  });

  it("fails closed on a network error", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline")));
    const { result } = renderHook(() => useRollingCapability("affiliateWithdrawals"));
    await waitFor(() => expect(result.current).toBe("UNAVAILABLE"));
  });

  it("reuses a fresh answer without another request and refetches once it is older than 30 s", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const spy = stub(() => answer({ ...BASE, phase: "LIVE" }));
    const first = renderHook(() => useRollingCapability());
    await vi.waitFor(() => expect(first.result.current).toBe("AVAILABLE"));
    expect(spy).toHaveBeenCalledTimes(1);
    renderHook(() => useRollingCapability());
    expect(spy).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + ROLLING_CAPABILITY_REUSE_MILLISECONDS + 1);
    renderHook(() => useRollingCapability());
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  });

  it("an error after the reuse window withdraws the capability instead of keeping a stale yes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    let healthy = true;
    stub(() =>
      healthy ? answer({ ...BASE, phase: "LIVE" }) : new Response("{}", { status: 503 }),
    );
    const first = renderHook(() => useRollingCapability());
    await vi.waitFor(() => expect(first.result.current).toBe("AVAILABLE"));
    healthy = false;
    vi.setSystemTime(Date.now() + ROLLING_CAPABILITY_REUSE_MILLISECONDS + 1);
    const second = renderHook(() => useRollingCapability());
    await vi.waitFor(() => expect(second.result.current).toBe("UNAVAILABLE"));
  });

  it("an action refusal learned from the server still withdraws a LIVE capability", () => {
    setRollingServerCapabilityForTest({ ...BASE, phase: "LIVE" });
    const { result } = renderHook(() => useRollingCapability());
    expect(result.current).toBe("AVAILABLE");
    act(() => markRollingCapability("UNAVAILABLE"));
    expect(result.current).toBe("UNAVAILABLE");
  });
});
