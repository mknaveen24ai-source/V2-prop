import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// R-02: the API entry installs the crash handlers as its very first import, before reflect-metadata,
// configuration or any module that could fail while loading.
const read = (file: string): string => readFileSync(new URL(file, import.meta.url), "utf8");

describe("API crash handlers (R-02)", () => {
  it("main.ts imports ./crash-handlers.js before every other import", () => {
    const imports = [
      ...read("./main.ts").matchAll(/^import\s+(?:[^"']*from\s+)?["']([^"']+)["'];/gm),
    ];
    expect(imports[0]?.[1]).toBe("./crash-handlers.js");
  });

  it("crash-handlers.ts installs the shared handlers for the api service", () => {
    expect(read("./crash-handlers.ts")).toMatch(/installProcessCrashHandlers\("api"\)/);
  });
});
