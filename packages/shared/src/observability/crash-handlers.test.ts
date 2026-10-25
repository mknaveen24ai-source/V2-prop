import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { installCrashHandlers } from "./crash-handlers.js";

const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const fixture = fileURLToPath(new URL("../../test-fixtures/crash-child.mjs", import.meta.url));

interface ChildResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly milliseconds: number;
}

function runChild(scenario: string, flushTimeout = 2_000): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(
      process.execPath,
      ["--import", "tsx", fixture, scenario, String(flushTimeout)],
      { cwd: repositoryRoot, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const guard = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`child hung: ${scenario}`));
    }, 20_000);
    child.once("close", (code) => {
      clearTimeout(guard);
      resolve({ code, stdout, stderr, milliseconds: Date.now() - started });
    });
  });
}

function jsonLines(text: string): Record<string, unknown>[] {
  return text
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("crash handlers (R-02), in a child process", () => {
  it("an uncaught exception logs one structured line, reports, flushes and exits 1", async () => {
    const result = await runChild("uncaught-exception");
    expect(result.code).toBe(1);
    const lines = jsonLines(result.stderr);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      event: "process_crash",
      service: "fixture",
      kind: "uncaughtException",
      error: { name: "Error" },
    });
    // The report ran before the flush, and the flush got the configured bound.
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      expect.stringMatching(/^report:uncaughtException:fixture:sync failure/),
      "flush:2000",
    ]);
  }, 25_000);

  it("an unhandled rejection takes the same path with its own kind", async () => {
    const result = await runChild("unhandled-rejection");
    expect(result.code).toBe(1);
    const lines = jsonLines(result.stderr);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: "process_crash", kind: "unhandledRejection" });
    expect(result.stdout).toContain("report:unhandledRejection:fixture:");
    expect(result.stdout).toContain("flush:2000");
  }, 25_000);

  it("the log line carries no email or token from the error message", async () => {
    const jwt = await runChild("uncaught-exception");
    expect(jwt.stderr).not.toMatch(/eyJhbGci/);
    const rejection = await runChild("unhandled-rejection");
    expect(rejection.stderr).not.toContain("a@example.com");
  }, 40_000);

  it("a flush that never finishes cannot keep the process alive", async () => {
    const result = await runChild("flush-hangs", 300);
    expect(result.code).toBe(1);
    expect(result.milliseconds).toBeLessThan(15_000);
    expect(jsonLines(result.stderr)).toHaveLength(1);
  }, 25_000);

  it("a reporter that throws still ends in exit 1", async () => {
    const result = await runChild("report-throws");
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("flush:");
  }, 25_000);

  it("a reporter that never settles cannot keep the process alive", async () => {
    const result = await runChild("report-hangs", 300);
    expect(result.code).toBe(1);
    expect(result.milliseconds).toBeLessThan(15_000);
    expect(result.stdout).not.toContain("flush:");
  }, 25_000);

  it("a second failure while shutting down is logged but does not cut the first report's flush short", async () => {
    const result = await runChild("second-failure", 3_000);
    expect(result.code).toBe(1);
    expect(jsonLines(result.stderr).map((line) => line["event"])).toEqual([
      "process_crash",
      "process_crash_secondary",
    ]);
    expect(result.stdout).toContain("report:uncaughtException:fixture:first failure");
    expect(result.stdout).not.toContain("second failure");
    // The flush hangs, so the exit comes from the 3 s deadline, not from the second failure.
    expect(result.milliseconds).toBeGreaterThanOrEqual(2_900);
    expect(result.milliseconds).toBeLessThan(15_000);
  }, 25_000);
});

describe("installCrashHandlers", () => {
  function harness(overrides: Partial<Parameters<typeof installCrashHandlers>[0]> = {}) {
    const target = new EventEmitter();
    const exit = vi.fn();
    const log = vi.fn();
    const report = vi.fn();
    const flush = vi.fn(() => Promise.resolve(true));
    const uninstall = installCrashHandlers({
      service: "unit",
      target,
      exit,
      log,
      report,
      flush,
      flushTimeoutMilliseconds: 50,
      ...overrides,
    });
    return { target, exit, log, report, flush, uninstall };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 120));

  it("registers exactly one listener per event and removes both on uninstall", () => {
    const { target, uninstall } = harness();
    expect(target.listenerCount("uncaughtException")).toBe(1);
    expect(target.listenerCount("unhandledRejection")).toBe(1);
    uninstall();
    expect(target.listenerCount("uncaughtException")).toBe(0);
    expect(target.listenerCount("unhandledRejection")).toBe(0);
  });

  it("reports, flushes and exits 1 for a non-Error rejection reason", async () => {
    const { target, report, flush, exit, log } = harness();
    target.emit("unhandledRejection", "plain string reason");
    await settle();
    expect(report).toHaveBeenCalledWith("plain string reason", {
      service: "unit",
      kind: "unhandledRejection",
    });
    expect(flush).toHaveBeenCalledWith(50);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(JSON.parse(log.mock.calls[0]![0] as string)).toMatchObject({
      error: { name: "NonErrorThrown", message: "plain string reason" },
    });
  });

  it("still exits when logging and flushing both throw", async () => {
    const { target, exit } = harness({
      log: () => {
        throw new Error("stderr closed");
      },
      flush: () => {
        throw new Error("flush exploded");
      },
    });
    target.emit("uncaughtException", new Error("boom"));
    await settle();
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });
});
