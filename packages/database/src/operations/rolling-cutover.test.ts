import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { numericTextEquals, ROLLING_ADOPTION_RUNNER_APPLICATION_NAME } from "./rolling-cutover.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, review R1 H1: the cutover session fence only protects the database if every
 * runtime pool can be told apart from "nobody". This guard fails when a pool is added without a stable
 * `prop-venturas-*` application name, or when the main API, Worker or Engine pool loses its name.
 */

const appsRoot = fileURLToPath(new URL("../../../../apps", import.meta.url));

function sourceFiles(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (entry === "node_modules" || entry === "dist") continue;
    if (statSync(path).isDirectory()) files.push(...sourceFiles(path));
    else if (
      path.endsWith(".ts") &&
      !/\.(test|spec)\.ts$/.test(path) &&
      !path.includes("/testing/") &&
      !path.includes("fixture")
    )
      files.push(path);
  }
  return files;
}

/** The text of every createDatabaseClient({ ... }) call in a file (balanced braces). */
function clientCalls(text: string): string[] {
  const calls: string[] = [];
  let from = 0;
  for (;;) {
    const start = text.indexOf("createDatabaseClient(", from);
    if (start < 0) return calls;
    let depth = 0;
    let end = start + "createDatabaseClient(".length;
    for (; end < text.length; end += 1) {
      const char = text[end];
      if (char === "(" || char === "{") depth += 1;
      if (char === ")" || char === "}") {
        if (depth === 0) break;
        depth -= 1;
      }
    }
    calls.push(text.slice(start, end));
    from = end;
  }
}

// Operator tools that run on a developer machine, never beside the runtime binaries being fenced.
const DEVELOPER_TOOLS = new Set([
  "apps/api/src/scripts/seed-local-admin.ts",
  "apps/engine/src/benchmarks/utc-boundary.ts",
]);

describe("runtime pool application names (fence visibility)", () => {
  const calls: { file: string; call: string; text: string }[] = [];
  for (const app of ["api", "worker", "engine"])
    for (const path of sourceFiles(join(appsRoot, app, "src"))) {
      const relative = `apps/${path.slice(appsRoot.length + 1)}`;
      if (DEVELOPER_TOOLS.has(relative)) continue;
      const text = readFileSync(path, "utf8");
      for (const call of clientCalls(text)) calls.push({ file: relative, call, text });
    }

  it("finds the runtime pools", () => {
    expect(calls.length).toBeGreaterThanOrEqual(6);
  });

  it("gives every runtime pool a prop-venturas application name", () => {
    const named = /application_name:\s*"prop-venturas-[a-z-]+"/;
    // A pool may spread a frozen options constant of the same file that carries the name.
    const spreadNamed = (call: string, text: string): boolean =>
      [...call.matchAll(/\.\.\.([A-Z][A-Z_]+)/g)].some((match) =>
        new RegExp(
          `const ${match[1]} = [\\s\\S]*?application_name:\\s*"prop-venturas-[a-z-]+"`,
        ).test(text),
      );
    const unnamed = calls
      .filter(({ call, text }) => !named.test(call) && !spreadNamed(call, text))
      .map(({ file }) => file);
    expect(unnamed).toEqual([]);
  });

  it.each([
    ["apps/api/src/platform/infrastructure/runtime-clients.ts", "prop-venturas-api"],
    ["apps/worker/src/main.ts", "prop-venturas-worker"],
    ["apps/engine/src/main.ts", "prop-venturas-engine"],
  ])("%s runs its main pool as %s", (file, name) => {
    const named = calls.filter((entry) => entry.file === file);
    expect(named.some(({ call }) => call.includes(`application_name: "${name}"`))).toBe(true);
  });

  it("keeps the runner name distinct from every runtime name", () => {
    expect(ROLLING_ADOPTION_RUNNER_APPLICATION_NAME).toBe("rolling-adoption-cli");
    for (const { call } of calls)
      expect(call).not.toContain(ROLLING_ADOPTION_RUNNER_APPLICATION_NAME);
  });
});

describe("numericTextEquals (XR1 L1: no float comparison of prices)", () => {
  it("compares PostgreSQL numeric texts exactly", () => {
    expect(numericTextEquals("10000.00000000", "10000")).toBe(true);
    expect(numericTextEquals("0049.50", "49.5")).toBe(true);
    expect(numericTextEquals("0.000", "-0")).toBe(true);
    expect(numericTextEquals("99.00000001", "99")).toBe(false);
    expect(numericTextEquals("9007199254740993", "9007199254740992")).toBe(false);
    expect(numericTextEquals("-5", "5")).toBe(false);
  });
  it("refuses non-numeric text", () => {
    expect(() => numericTextEquals("1e3", "1000")).toThrow(RangeError);
    expect(() => numericTextEquals("", "0")).toThrow(RangeError);
  });
});
