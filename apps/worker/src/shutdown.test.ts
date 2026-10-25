import { describe, expect, it, vi } from "vitest";
import { shutdownWorker, type ShutdownPlan } from "./shutdown.js";

type Entry = Record<string, unknown>;

function plan(overrides: Partial<ShutdownPlan> & Pick<ShutdownPlan, "workers">) {
  const logs: { level: string; entry: Entry }[] = [];
  const closeResources = vi.fn(() => Promise.resolve());
  return {
    logs,
    closeResources,
    plan: {
      timeoutMilliseconds: 500,
      closeResources,
      log: (level: "info" | "warn" | "error", entry: Entry) => logs.push({ level, entry }),
      ...overrides,
    } satisfies ShutdownPlan,
  };
}

describe("shutdownWorker (R-03)", () => {
  it("waits for the running job, then closes the resources, and logs nothing above info", async () => {
    const order: string[] = [];
    let finishJob: () => void = () => undefined;
    const {
      plan: shutdownPlan,
      logs,
      closeResources,
    } = plan({
      workers: [
        {
          name: "slow",
          stop: () =>
            new Promise<void>((resolve) => {
              finishJob = () => {
                order.push("job-finished");
                resolve();
              };
            }),
        },
        { name: "quick", stop: () => undefined },
      ],
    });
    closeResources.mockImplementation(() => {
      order.push("resources-closed");
      return Promise.resolve();
    });
    const running = shutdownWorker(shutdownPlan);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closeResources).not.toHaveBeenCalled();
    finishJob();
    await expect(running).resolves.toBe(true);
    expect(order).toEqual(["job-finished", "resources-closed"]);
    expect(logs.map((log) => log.level)).toEqual(["info", "info"]);
    expect(logs.at(-1)?.entry).toMatchObject({ event: "worker_shutdown_completed", clean: true });
  });

  it("gives up after the timeout, names the jobs still running, and still closes the resources", async () => {
    const {
      plan: shutdownPlan,
      logs,
      closeResources,
    } = plan({
      timeoutMilliseconds: 50,
      workers: [
        { name: "stuck", stop: () => new Promise<void>(() => undefined) },
        { name: "quick", stop: () => Promise.resolve() },
      ],
    });
    await expect(shutdownWorker(shutdownPlan)).resolves.toBe(false);
    expect(closeResources).toHaveBeenCalledOnce();
    expect(logs.find((log) => log.level === "warn")?.entry).toMatchObject({
      event: "worker_shutdown_timeout",
      stillRunning: ["stuck"],
    });
  });

  it("abandons a resource close that never finishes after the close timeout", async () => {
    const {
      plan: shutdownPlan,
      logs,
      closeResources,
    } = plan({
      // A timed-out job still holds a pool client, so pool.end() would wait for it.
      closeTimeoutMilliseconds: 50,
      workers: [{ name: "quick", stop: () => Promise.resolve() }],
    });
    closeResources.mockReturnValue(new Promise<void>(() => undefined));
    await expect(shutdownWorker(shutdownPlan)).resolves.toBe(false);
    expect(logs.find((log) => log.level === "warn")?.entry).toMatchObject({
      event: "worker_shutdown_close_timeout",
      timeoutMilliseconds: 50,
    });
    expect(logs.at(-1)?.entry).toMatchObject({ event: "worker_shutdown_completed", clean: false });
  });

  it("reports an unclean stop when a worker or a resource close fails, but finishes the rest", async () => {
    const {
      plan: shutdownPlan,
      logs,
      closeResources,
    } = plan({
      workers: [
        {
          name: "broken",
          stop: () => {
            throw new Error("boom");
          },
        },
        { name: "fine", stop: () => Promise.resolve() },
      ],
    });
    closeResources.mockRejectedValue(new Error("pool already closed"));
    await expect(shutdownWorker(shutdownPlan)).resolves.toBe(false);
    expect(logs.filter((log) => log.level === "error").map((log) => log.entry["event"])).toEqual([
      "worker_stop_failed",
      "worker_shutdown_close_failed",
    ]);
  });
});
