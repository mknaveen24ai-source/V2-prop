// R-02 test fixture: a tiny service entry that installs the shared crash handlers first and then
// fails the way the scenario in argv[2] says. stdout carries what the report/flush hooks saw,
// stderr carries the structured log line, the exit status is what the supervisor sees.
import { installCrashHandlers } from "../src/observability/crash-handlers.ts";

const scenario = process.argv[2];
const flushTimeoutMilliseconds = Number(process.argv[3] ?? "2000");

installCrashHandlers({
  service: "fixture",
  flushTimeoutMilliseconds,
  report: (error, context) => {
    process.stdout.write(`report:${context.kind}:${context.service}:${error.message}\n`);
    if (scenario === "report-throws") throw new Error("reporter is broken");
    if (scenario === "report-hangs") return new Promise(() => undefined);
  },
  flush: (timeout) => {
    process.stdout.write(`flush:${timeout}\n`);
    if (scenario === "flush-hangs" || scenario === "second-failure")
      return new Promise(() => undefined);
    return new Promise((resolve) => setTimeout(() => resolve(true), 50));
  },
});

setInterval(() => undefined, 60_000); // a live process: only the crash handler may end it
if (scenario === "unhandled-rejection") {
  void Promise.reject(new Error("async failure for a@example.com"));
} else if (scenario === "second-failure") {
  setTimeout(() => {
    throw new Error("second failure");
  }, 10);
  setTimeout(() => {
    throw new Error("first failure");
  }, 0);
} else {
  setTimeout(() => {
    throw new Error(
      "sync failure with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl token",
    );
  }, 0);
}
