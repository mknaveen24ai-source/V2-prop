import { act, renderHook, waitFor, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountLifecycleBatch } from "@propfirm/contracts/account-lifecycle";
import { useAccountLifecycles } from "../hooks/use-account-lifecycles";
import {
  formatLifecycleRemaining,
  inactivitySeverity,
  lifecycleClockAnchor,
  lifecycleDisplayNow,
  lifecycleRemainingSeconds,
  parseLifecycleInstant,
  subscriptionSeverity,
} from "../lib/lifecycle-clock";
import { readAccountLifecycles } from "../lib/account-lifecycle-api";
import { AccountLifecyclePanel } from "../components/account-lifecycle-panel";
vi.mock("../lib/account-lifecycle-api", () => ({ readAccountLifecycles: vi.fn() }));
const read = vi.mocked(readAccountLifecycles);
const server = "2026-11-05T12:00:00.000Z";
function batch(id = "PV-ONE", deadline = "2026-11-12T12:00:00.000Z"): AccountLifecycleBatch {
  return {
    asOf: server,
    accounts: [
      {
        publicAccountId: id,
        result: {
          model: "ROLLING",
          lifecycle: {
            accountId: "11111111-1111-4111-8111-111111111111",
            lifecycleId: "22222222-2222-4222-8222-222222222222",
            version: "4",
            serverNow: server,
            activatedAt: server,
            state: "OPEN",
            subscription: {
              id: "33333333-3333-4333-8333-333333333333",
              paidThrough: deadline,
              unpaidTerminationAt: "2026-11-22T12:00:00.000Z",
              coverage: "ACTIVE",
              weeklyPrice: "14.99000000",
              currency: "USD",
              purchasableWeeks: [],
              canRenew: false,
              blockedReasons: [],
            },
            inactivity: {
              lastQualifyingActivityAt: null,
              lastQualifyingActivityKind: null,
              deadlineAt: "2026-11-15T12:00:00.000Z",
              durationSeconds: 864000,
            },
            holds: [],
            liquidation: { required: false, state: null, reason: null },
            permissions: { canOpenExposure: false, canRequestPayout: false },
            terminal: null,
          },
        },
      },
    ],
  };
}
beforeEach(() => {
  read.mockReset();
  read.mockResolvedValue(batch());
});
afterEach(() => {
  vi.useRealTimers();
});
describe("authoritative display clock", () => {
  it("uses monotonic elapsed time, bounds zero and preserves 168-hour display", () => {
    const anchor = lifecycleClockAnchor(server, 100, 100);
    expect(lifecycleDisplayNow(anchor, 1100)).toBe(Date.parse(server) + 1000);
    expect(lifecycleDisplayNow(anchor, -100)).toBe(Date.parse(server));
    expect(lifecycleRemainingSeconds("2026-11-12T12:00:00Z", Date.parse(server))).toBe(604800);
    expect(formatLifecycleRemaining(604800)).toBe("07:00:00:00");
    expect(formatLifecycleRemaining(90061)).toBe("01:01:01:01");
    expect(lifecycleRemainingSeconds(server, Date.parse(server) + 1)).toBe(0);
    expect(lifecycleRemainingSeconds(null, Date.parse(server))).toBeNull();
  });
  it("never adds network latency to the remaining time and reports it as uncertainty", () => {
    // The server instant was produced between request start (t=100) and receipt (t=700).
    const anchor = lifecycleClockAnchor(server, 100, 700);
    expect(anchor.uncertaintyMilliseconds).toBe(600);
    // Conservative: measured from request start, so remaining time is never overstated.
    expect(lifecycleDisplayNow(anchor, 700)).toBe(Date.parse(server) + 600);
  });
  it("parses every contract instant form without using the device zone", () => {
    const expected = Date.parse("2026-11-05T12:00:00.123Z");
    expect(parseLifecycleInstant("2026-11-05T12:00:00.123Z")).toBe(expected);
    expect(parseLifecycleInstant("2026-11-05 12:00:00.123456789+00")).toBe(expected);
    expect(parseLifecycleInstant("2026-11-05T14:00:00.123+02:00")).toBe(expected);
    expect(parseLifecycleInstant("2026-11-05T12:00:00")).toBeNaN();
  });
  it("uses the specified warning thresholds", () => {
    expect(subscriptionSeverity(24 * 3600)).toBe("normal");
    expect(subscriptionSeverity(24 * 3600 - 1)).toBe("warning");
    expect(subscriptionSeverity(0)).toBe("reached");
    expect(inactivitySeverity(48 * 3600)).toBe("normal");
    expect(inactivitySeverity(48 * 3600 - 1)).toBe("warning");
    expect(inactivitySeverity(24 * 3600 - 1)).toBe("urgent");
    expect(inactivitySeverity(null)).toBe("none");
  });
  it("rejects an invalid anchor instead of inventing the device time", () => {
    expect(() => lifecycleClockAnchor("invalid", 1, 1)).toThrow(
      "ACCOUNT_LIFECYCLE_CLOCK_UNAVAILABLE",
    );
  });
});
describe("batched lifecycle timer refresh", () => {
  it("batches selected account IDs and makes no per-second requests", async () => {
    const hook = renderHook(() => useAccountLifecycles(["PV-TWO", "PV-ONE", "PV-ONE"]));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    expect(read.mock.calls[0]?.[0]).toEqual(["PV-ONE", "PV-TWO"]);
    expect(read).toHaveBeenCalledTimes(1);
    hook.unmount();
  });
  it("does not move its display after the device wall clock jumps", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance", "setInterval", "clearInterval"] });
    const hook = renderHook(() => useAccountLifecycles(["PV-ONE"]));
    await act(async () => {
      await Promise.resolve();
    });
    const initial = hook.result.current.serverNow;
    act(() => {
      vi.setSystemTime(new Date("2036-01-01"));
      vi.advanceTimersByTime(1000);
    });
    expect(hook.result.current.serverNow).toBe(initial! + 1000);
    expect(read).toHaveBeenCalledTimes(1);
    hook.unmount();
  });
  it("refetches once when a deadline reaches zero without a repeating zero loop", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
    read.mockResolvedValue(batch("PV-ONE", "2026-11-05T12:00:02Z"));
    const hook = renderHook(() => useAccountLifecycles(["PV-ONE"]));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(2000);
      await Promise.resolve();
    });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(read).toHaveBeenCalledTimes(2);
    hook.unmount();
  });
  it("ignores an older account response even if abort is ignored by transport", async () => {
    let resolveOld: (value: AccountLifecycleBatch) => void = () => undefined;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const hook = renderHook(({ id }) => useAccountLifecycles([id]), {
      initialProps: { id: "PV-ONE" },
    });
    read.mockResolvedValue(batch("PV-TWO"));
    hook.rerender({ id: "PV-TWO" });
    await waitFor(() =>
      expect(hook.result.current.batch?.accounts[0]?.publicAccountId).toBe("PV-TWO"),
    );
    await act(async () => {
      resolveOld(batch("PV-ONE"));
      await Promise.resolve();
    });
    expect(hook.result.current.batch?.accounts[0]?.publicAccountId).toBe("PV-TWO");
    expect(read.mock.calls[0]?.[1].aborted).toBe(true);
    hook.unmount();
  });
  it("refreshes on reconnect and marks a failed refresh stale", async () => {
    const hook = renderHook(() => useAccountLifecycles(["PV-ONE"]));
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    read.mockRejectedValueOnce(new Error("unavailable"));
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(hook.result.current.stale).toBe(true));
    expect(hook.result.current.batch?.accounts[0]?.publicAccountId).toBe("PV-ONE");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(hook.result.current.status).toBe("ready"));
    hook.unmount();
  });
  it("pauses hidden-page refreshes and rechecks when visible", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
    const hook = renderHook(() => useAccountLifecycles(["PV-ONE"]));
    await act(async () => {
      await Promise.resolve();
    });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      vi.advanceTimersByTime(65_000);
      await Promise.resolve();
    });
    expect(read).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(read).toHaveBeenCalledTimes(2);
    hook.unmount();
  });
});
describe("account deadline panel", () => {
  it("shows both clocks with no per-second live announcements", async () => {
    render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    await screen.findByRole("region", { name: "Account subscription and inactivity" });
    expect(screen.getByText("07:00:00:00")).toHaveAttribute("aria-live", "off");
    expect(screen.getByText("10:00:00:00")).toHaveAttribute("aria-live", "off");
    expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();
  });
  it("shows terminal reason and cannot offer a payment to reopen", async () => {
    const data = batch();
    const result = data.accounts[0]!.result;
    if (result.model !== "ROLLING") throw new Error("fixture");
    result.lifecycle.state = "PERMANENTLY_CLOSED";
    result.lifecycle.terminal = {
      effectiveAt: server,
      reason: "INACTIVITY",
      reasons: ["INACTIVITY"],
    };
    read.mockResolvedValue(data);
    render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Account permanently closed: inactivity/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /pay|renew/i })).not.toBeInTheDocument();
  });
});

function nearDeadline(
  subscriptionSeconds: number,
  inactivitySeconds: number,
): AccountLifecycleBatch {
  const data = batch();
  const result = data.accounts[0]!.result;
  if (result.model !== "ROLLING") throw new Error("fixture");
  const at = (seconds: number) => new Date(Date.parse(server) + seconds * 1000).toISOString();
  result.lifecycle.subscription.paidThrough = at(subscriptionSeconds);
  result.lifecycle.inactivity.deadlineAt = at(inactivitySeconds);
  result.lifecycle.subscription.canRenew = true;
  return data;
}
describe("timer presentation", () => {
  it("warns visually and announces severity only, never seconds", async () => {
    read.mockResolvedValue(nearDeadline(23 * 3600, 40 * 3600));
    render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    await screen.findByRole("region", { name: "Account subscription and inactivity" });
    const status = screen
      .getAllByRole("status")
      .find((node) => node.className.includes("sr-only"))!;
    expect(status).toHaveTextContent(
      "Subscription: less than 24 hours remain. Inactivity: less than 48 hours remain.",
    );
    expect(status.textContent).not.toMatch(/\d{2}:\d{2}/);
    expect(screen.getAllByText(/^Warning$/)).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Renew this account" })).toHaveAttribute(
      "href",
      "/app/subscriptions",
    );
    expect(screen.getByText("2026-11-06 11:00:00 UTC")).toBeInTheDocument();
  });
  it("shows an unavailable result without a timer and keeps the page usable", async () => {
    read.mockResolvedValue({
      asOf: server,
      accounts: [{ publicAccountId: "PV-ONE", result: { model: "UNAVAILABLE", lifecycle: null } }],
    });
    render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Account deadlines are unavailable/)).toBeVisible();
    expect(screen.queryByText(/Subscription time remaining/)).not.toBeInTheDocument();
  });
  it("renders nothing for a legacy account", async () => {
    read.mockResolvedValue({
      asOf: server,
      accounts: [{ publicAccountId: "PV-ONE", result: { model: "LEGACY", lifecycle: null } }],
    });
    const view = render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(read).toHaveBeenCalled());
    await waitFor(() => expect(view.container).toBeEmptyDOMElement());
  });
  it("clamps at zero, says confirming and shows no renewal for a terminal account", async () => {
    read.mockResolvedValue(nearDeadline(0, 40 * 3600));
    const view = render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/A deadline has been reached/)).toBeVisible();
    expect(screen.getAllByText("00:00:00:00").length).toBeGreaterThan(0);
    view.unmount();
    const data = batch();
    const result = data.accounts[0]!.result;
    if (result.model !== "ROLLING") throw new Error("fixture");
    result.lifecycle.state = "PERMANENTLY_CLOSED";
    result.lifecycle.terminal = {
      effectiveAt: server,
      reason: "UNPAID_EXPIRY",
      reasons: ["UNPAID_EXPIRY"],
    };
    result.lifecycle.subscription.canRenew = true;
    read.mockResolvedValue(data);
    render(
      <MemoryRouter>
        <AccountLifecyclePanel publicAccountId="PV-ONE" />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Payment cannot reopen it/)).toBeVisible();
    expect(screen.queryByRole("link", { name: /renew/i })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Billing history" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Support" })).toBeVisible();
  });
  it("stops the display tick while hidden and marks the display stale until re-anchored", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
    const hook = renderHook(() => useAccountLifecycles(["PV-ONE"]));
    await act(async () => {
      await Promise.resolve();
    });
    const before = hook.result.current.serverNow;
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(hook.result.current.serverNow).toBe(before);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockImplementationOnce(() => new Promise(() => undefined));
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(hook.result.current.stale).toBe(true);
    hook.unmount();
  });
  it("makes at most one fallback refresh per minute", async () => {
    vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
    const hook = renderHook(() => useAccountLifecycles(["PV-ONE"]));
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(59_000);
      await Promise.resolve();
    });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(read).toHaveBeenCalledTimes(2);
    hook.unmount();
  });
});
